import 'dotenv/config';
import { getDb } from '../db/database';
import { closePgPool, isPostgresConfigured } from '../../db/index.ts';
import {
  claimDuePublishJobs,
  claimPendingRenderJobs,
  recoverExpiredPgLeases,
} from '../../db/pg_queue.ts';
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
  const pref = getDatabaseBackendPreference(getDb());
  const active = pref.mode === 'postgres' && isPostgresConfigured();
  if (lastUsePgQueue === true && !active) {
    await closePgPool().catch(() => undefined);
    console.log(`[worker:${workerId}] switched queue engine to local SQLite`);
  } else if (lastUsePgQueue === false && active) {
    console.log(`[worker:${workerId}] switched queue engine to PostgreSQL (SKIP LOCKED)`);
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
      }
      return;
    }

    const db = getDb();
    const recovered = recoverStaleQueueLeases(db);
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
      }
      return;
    }

    const db = getDb();
    const pending = db
      .prepare(`SELECT COUNT(*) AS c FROM render_jobs WHERE status IN ('PENDING', 'QUEUED', 'RETRYING')`)
      .get() as { c: number };
    if (pending.c > 0) {
      console.log(`[worker:${workerId}] ${pending.c} render job(s) queued in local SQLite`);
    }
  } catch (err) {
    console.error(`[worker:${workerId}] render cycle error:`, err instanceof Error ? err.message : String(err));
  } finally {
    renderBusy = false;
  }
}

const initialUsePgQueue = getDatabaseBackendPreference(getDb()).mode === 'postgres' && isPostgresConfigured();
console.log(`[worker:${workerId}] started (role=${role}, queue=${initialUsePgQueue ? 'postgres_skip_locked' : 'local_sqlite'}, poll=${pollMs}ms)`);

const tick = () => {
  if (role === 'publish' || role === 'all') {
    void runPublishCycle();
  }
  if (role === 'render' || role === 'all') {
    void runRenderCycle();
  }
};

const timer = setInterval(tick, pollMs);
tick();

const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(timer);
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
