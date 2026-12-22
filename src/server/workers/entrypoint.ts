import 'dotenv/config';
import fs from 'node:fs';
import { createSqliteAppDb } from '../db/app_db';
import { getAppDb, getDb, initPostgresSchema, setActiveAppDbEngine } from '../db/database';
import { closePgPool, getPgPool, isPostgresConfigured } from '../../db/index.ts';
import {
  claimDuePublishJobs,
  claimPendingRenderJobs,
  markPublishJobFailedPg,
  markPublishJobPublishedPg,
  markRenderJobFailedPg,
  recordPublishAttemptPg,
  recoverExpiredPgLeases,
  releasePublishLeasePg,
  reschedulePublishJobPg,
} from '../../db/pg_queue.ts';
import { publishVideoToPlatform } from '../engines/social_publisher';
import { processAutopilotQueue } from '../services/autopilot_service';
import { getDatabaseBackendPreference } from '../services/database_backend_service';
import { recoverStaleQueueLeases } from '../services/worker_pool_service';

/**
 * Dedicated standalone worker entrypoint for decoupled production deployments.
 * Supports PostgreSQL-only `FOR UPDATE SKIP LOCKED` leasing (zero Redis).
 * Usage:
 *   WORKER_ROLE=publish npx tsx src/server/workers/entrypoint.ts
 *   WORKER_ROLE=render  npx tsx src/server/workers/entrypoint.ts
 *   WORKER_ROLE=all     npx tsx src/server/workers/entrypoint.ts
 */
const role = (process.env.WORKER_ROLE || 'publish').toLowerCase();
const pollMs = Math.max(5_000, Number(process.env.WORKER_POLL_MS || 20_000));
const workerId = `${role}_${process.pid}_${Math.random().toString(36).slice(2, 6)}`;
let lastUsePgQueue: boolean | null = null;
async function shouldUsePgQueue(): Promise<boolean> {
  const pref = await getDatabaseBackendPreference(createSqliteAppDb(getDb()));
  const active = pref.mode === 'postgres' && isPostgresConfigured();
  if (active && lastUsePgQueue !== true) {
    const pgDb = setActiveAppDbEngine('postgres');
    await initPostgresSchema(pgDb).catch(() => undefined);
    if (lastUsePgQueue === false) {
      console.log(`[worker:${workerId}] switched App DB & queue engine to PostgreSQL (SKIP LOCKED)`);
    }
  } else if (!active && lastUsePgQueue !== false) {
    setActiveAppDbEngine('sqlite');
    if (lastUsePgQueue === true) {
      await closePgPool().catch(() => undefined);
      console.log(`[worker:${workerId}] switched App DB & queue engine to local SQLite`);
    }
  }
  lastUsePgQueue = active;
  return active;
}

let shuttingDown = false;
let publishBusy = false;
let renderBusy = false;

async function runPublishCycle(): Promise<void> {
  if (publishBusy || shuttingDown) return;
  publishBusy = true;
  try {
    if (await shouldUsePgQueue()) {
      const recovered = await recoverExpiredPgLeases();
      if (recovered.publishRecovered > 0) {
        console.log(`[worker:${workerId}] recovered ${recovered.publishRecovered} stale Postgres publish lease(s)`);
      }
      const claimed = await claimDuePublishJobs({
        workerId,
        limit: Math.min(40, Math.max(4, Number(process.env.PUBLISH_BATCH_LIMIT || 20))),
        leaseSeconds: 300,
      });
      if (claimed.length > 0) {
        console.log(`[worker:${workerId}] claimed ${claimed.length} due publish job(s) via SKIP LOCKED`);
        const pgPool = getPgPool();
        for (const job of claimed) {
          const correlationId = `pgw_${job.id}_${Date.now()}`;
          try {
            // Belt-and-suspenders anti-duplicate check in PostgreSQL before any upload
            const dupCheck = await pgPool.query<{ id: string }>(
              `SELECT id::text FROM social_publish_queue
               WHERE platform = $1
                 AND job_id = $2
                 AND status = 'PUBLISHED'
                 AND ($3::bigint IS NULL AND account_id IS NULL OR account_id = $3)
               LIMIT 1`,
              [job.platform, job.job_id, job.account_id]
            );
            if (dupCheck.rows.length > 0) {
              const reason = 'Duplicate blocked: matching job_id is already PUBLISHED on this platform/account.';
              await markPublishJobFailedPg({ queueId: job.id, errorClass: 'DUPLICATE_RISK', errorMessage: reason });
              await recordPublishAttemptPg({
                correlationId,
                mode: job.dry_run ? 'dry_run' : 'live',
                queueId: job.id,
                jobId: job.job_id,
                accountId: job.account_id,
                platform: job.platform,
                mediaType: job.media_type,
                contentType: job.content_type,
                language: job.language_scope,
                contentHash: job.content_hash,
                title: job.title,
                status: 'SKIPPED',
                retryNumber: job.attempts,
                errorClass: 'DUPLICATE_RISK',
                errorMessage: reason,
              });
              continue;
            }

            if (job.dry_run) {
              await recordPublishAttemptPg({
                correlationId,
                mode: 'dry_run',
                queueId: job.id,
                jobId: job.job_id,
                accountId: job.account_id,
                platform: job.platform,
                mediaType: job.media_type,
                contentType: job.content_type,
                language: job.language_scope,
                contentHash: job.content_hash,
                title: job.title,
                status: 'SIMULATED_OK',
                retryNumber: job.attempts,
                errorMessage: 'Dry-run verified by PostgreSQL worker.',
              });
              await releasePublishLeasePg(job.id);
              continue;
            }

            if (!job.media_path || !fs.existsSync(job.media_path)) {
              const reason = `Media file missing on worker disk: ${job.media_path || '(empty path)'}`;
              await markPublishJobFailedPg({ queueId: job.id, errorClass: 'MEDIA_MISSING', errorMessage: reason });
              await recordPublishAttemptPg({
                correlationId,
                mode: 'live',
                queueId: job.id,
                jobId: job.job_id,
                accountId: job.account_id,
                platform: job.platform,
                mediaType: job.media_type,
                contentType: job.content_type,
                language: job.language_scope,
                contentHash: job.content_hash,
                title: job.title,
                status: 'FAILED',
                retryNumber: job.attempts,
                errorClass: 'MEDIA_MISSING',
                errorMessage: reason,
              });
              continue;
            }

            if (job.media_type !== 'video') {
              const reason = `PostgreSQL standalone worker currently executes video jobs; handle ${job.media_type} jobs via in-process queue.`;
              await markPublishJobFailedPg({ queueId: job.id, errorClass: 'CONFIG_ERROR', errorMessage: reason });
              await recordPublishAttemptPg({
                correlationId,
                mode: 'live',
                queueId: job.id,
                jobId: job.job_id,
                accountId: job.account_id,
                platform: job.platform,
                mediaType: job.media_type,
                contentType: job.content_type,
                language: job.language_scope,
                contentHash: job.content_hash,
                title: job.title,
                status: 'FAILED',
                retryNumber: job.attempts,
                errorClass: 'CONFIG_ERROR',
                errorMessage: reason,
              });
              continue;
            }

            const result = await publishVideoToPlatform(getAppDb(), {
              platform: job.platform,
              accountId: job.account_id,
              jobId: job.job_id,
              title: job.title,
              caption: job.caption,
              hashtags: job.hashtags,
              mediaPath: job.media_path,
              format: job.format,
            });
            await markPublishJobPublishedPg({
              queueId: job.id,
              remotePostId: result.remotePostId,
              remoteUrl: result.remoteUrl,
            });
            await recordPublishAttemptPg({
              correlationId,
              mode: 'live',
              queueId: job.id,
              jobId: job.job_id,
              accountId: job.account_id,
              platform: job.platform,
              mediaType: job.media_type,
              contentType: job.content_type,
              language: job.language_scope,
              contentHash: job.content_hash,
              title: job.title,
              status: 'PUBLISHED',
              retryNumber: job.attempts,
              remotePostId: result.remotePostId,
              remoteUrl: result.remoteUrl,
            });
          } catch (jobErr) {
            const msg = jobErr instanceof Error ? jobErr.message : String(jobErr);
            const isRateLimit = /429|rate limit|quota/i.test(msg);
            const isAmbiguousUpload = /timeout|econnreset|socket hang up|fetch failed|502|503|504/i.test(msg);

            if (isAmbiguousUpload) {
              await markPublishJobFailedPg({ queueId: job.id, errorClass: 'DUPLICATE_RISK', errorMessage: msg });
            } else if (isRateLimit && job.attempts < 3) {
              await reschedulePublishJobPg({
                queueId: job.id,
                delaySeconds: 900 * job.attempts,
                errorClass: 'RATE_LIMIT',
                errorMessage: msg,
              });
            } else {
              await markPublishJobFailedPg({
                queueId: job.id,
                errorClass: isRateLimit ? 'RATE_LIMIT' : 'UPLOAD_ERROR',
                errorMessage: msg,
              });
            }
            await recordPublishAttemptPg({
              correlationId,
              mode: job.dry_run ? 'dry_run' : 'live',
              queueId: job.id,
              jobId: job.job_id,
              accountId: job.account_id,
              platform: job.platform,
              mediaType: job.media_type,
              contentType: job.content_type,
              language: job.language_scope,
              contentHash: job.content_hash,
              title: job.title,
              status: isRateLimit && job.attempts < 3 ? 'RETRYING' : 'FAILED',
              retryNumber: job.attempts,
              errorClass: isAmbiguousUpload ? 'DUPLICATE_RISK' : isRateLimit ? 'RATE_LIMIT' : 'UPLOAD_ERROR',
              errorMessage: msg,
            }).catch(() => undefined);
          }
        }
      }
      return;
    }

    const db = getAppDb();
    const recovered = await recoverStaleQueueLeases(db);
    if (recovered > 0) {
      console.log(`[worker:${workerId}] recovered ${recovered} stale queue lease(s)`);
    }
    const result = await processAutopilotQueue(db, { limit: 20 });
    if (result.processed > 0) {
      console.log(
        `[worker:${workerId}] processed=${result.processed} published=${result.published} dry=${result.dryRunSimulated} retry=${result.rescheduled} failed=${result.failed}`
      );
    }
  } catch (err) {
    console.error(`[worker:${workerId}] publish cycle error:`, err instanceof Error ? err.message : String(err));
  } finally {
    publishBusy = false;
  }
}

async function runRenderCycle(): Promise<void> {
  if (renderBusy || shuttingDown) return;
  renderBusy = true;
  try {
    if (await shouldUsePgQueue()) {
      const recovered = await recoverExpiredPgLeases();
      if (recovered.renderRecovered > 0) {
        console.log(`[worker:${workerId}] recovered ${recovered.renderRecovered} stale Postgres render lease(s)`);
      }
      const claimed = await claimPendingRenderJobs({
        workerId,
        limit: Math.min(4, Math.max(1, Number(process.env.RENDER_WORKER_CONCURRENCY || 1))),
        leaseSeconds: 600,
      });
      if (claimed.length > 0) {
        console.log(`[worker:${workerId}] claimed ${claimed.length} pending render job(s) via SKIP LOCKED`);
        for (const rjob of claimed) {
          // Do not leave render jobs stranded indefinitely in RUNNING until standalone PG FFmpeg runner is enabled
          await markRenderJobFailedPg({
            renderJobId: rjob.id,
            errorMessage:
              'Standalone PostgreSQL render execution is not enabled for this worker role yet; run renders via the main app worker.',
            retryable: false,
          }).catch(() => undefined);
        }
      }
      return;
    }

    const db = getAppDb();
    const pending = await db.get<{ c: number }>(
      `SELECT COUNT(*) AS c FROM render_jobs WHERE status IN ('PENDING', 'QUEUED', 'RETRYING')`
    );
    const pendingCount = Number(pending?.c ?? 0);
    if (pendingCount > 0) {
      console.log(`[worker:${workerId}] ${pendingCount} render job(s) queued in local SQLite`);
    }
  } catch (err) {
    console.error(`[worker:${workerId}] render cycle error:`, err instanceof Error ? err.message : String(err));
  } finally {
    renderBusy = false;
  }
}

const tick = () => {
  if (role === 'publish' || role === 'all') {
    void runPublishCycle();
  }
  if (role === 'render' || role === 'all') {
    void runRenderCycle();
  }
};

let timer: ReturnType<typeof setInterval> | null = null;
(async () => {
  const initialUsePgQueue = await shouldUsePgQueue();
  console.log(`[worker:${workerId}] started (role=${role}, queue=${initialUsePgQueue ? 'postgres_skip_locked' : 'local_sqlite'}, poll=${pollMs}ms)`);
  timer = setInterval(tick, pollMs);
  tick();
})().catch((err) => {
  console.error(`[worker:${workerId}] bootstrap error:`, err instanceof Error ? err.message : String(err));
  process.exit(1);
});

const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  if (timer) clearInterval(timer);
  console.log(`[worker:${workerId}] shutting down gracefully`);
  try {
    if (lastUsePgQueue) {
      await closePgPool();
    }
  } catch {
    // ignore pool close error on exit
  }
  process.exit(0);
};

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
