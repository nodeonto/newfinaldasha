import { createSqliteAppDb, type AppDb } from '../db/app_db';
import { getDb } from '../db/database';
import { config } from '../config';
import { isPostgresConfigured } from '../../db/index.ts';
import {
  getDatabaseBackendPreference,
  probePostgresConnection,
  resolveEffectiveDatabaseStatus,
  type DatabaseBackendPreference,
  type EffectiveDatabaseStatus,
  type PostgresProbeResult,
} from './database_backend_service';
import { probeMithiHealth } from '../engines/voice_engine';
import {
  listPublicSocialAccounts,
  verifySocialAccountConnection,
  type SocialPlatform,
} from '../engines/social_publisher';
import { listSocialProfiles, verifySocialProfileConnection } from './autopilot_service';

export interface DbDiagnosticSqlite {
  ok: boolean;
  latencyMs: number;
  journalMode: string;
  tableCount: number;
  idempotencyUniqueIndexPresent: boolean;
  counts: {
    users: number;
    brandGroups: number;
    socialAccounts: number;
    socialProfiles: number;
    publishQueue: number;
    renderJobs: number;
  };
  error?: string;
}

export type DbDiagnosticPostgres = PostgresProbeResult;

export interface TokenCheckItem {
  scope: 'tts' | 'social_account' | 'social_profile';
  id: string;
  platform: string;
  label: string;
  configured: boolean;
  enabled: boolean;
  liveChecked: boolean;
  valid: boolean | null;
  statusText: string;
  lastVerifiedAt: string | null;
  tokenExpiresAt: string | null;
  pausedReason: string | null;
}

export interface SecretHealthItem {
  key: string;
  label: string;
  configured: boolean;
  requiredForProduction: boolean;
  note: string;
}

export interface SystemDiagnosticsReport {
  checkedAtUtc: string;
  liveCheckPerformed: boolean;
  databaseBackend: {
    preference: DatabaseBackendPreference;
    effective: EffectiveDatabaseStatus;
  };
  databases: {
    sqlite: DbDiagnosticSqlite;
    postgres: DbDiagnosticPostgres;
  };
  tokens: TokenCheckItem[];
  secrets: SecretHealthItem[];
}

async function safeTableCount(db: AppDb, table: string): Promise<number> {
  try {
    const row = await db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM ${table}`);
    return Number(row?.c ?? 0);
  } catch {
    return 0;
  }
}

async function checkSqlite(db: AppDb): Promise<DbDiagnosticSqlite> {
  const started = Date.now();
  try {
    await db.get('SELECT 1 AS ok');
    const journalRow = await db.get<{ journal_mode?: string }>('PRAGMA journal_mode');
    const tableRow = await db.get<{ c: number }>(
      "SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    );
    const indexes = await db.all<{ name: string; unique: number }>('PRAGMA index_list(social_publish_queue)');
    const idempotencyUniqueIndexPresent = indexes.some(
      (i) => i.name === 'idx_social_queue_idempotency_unique' && i.unique === 1
    );
    const [users, brandGroups, socialAccounts, socialProfiles, publishQueue, renderJobs] = await Promise.all([
      safeTableCount(db, 'users'),
      safeTableCount(db, 'brand_groups'),
      safeTableCount(db, 'social_accounts'),
      safeTableCount(db, 'social_account_profiles'),
      safeTableCount(db, 'social_publish_queue'),
      safeTableCount(db, 'render_jobs'),
    ]);
    return {
      ok: true,
      latencyMs: Date.now() - started,
      journalMode: String(journalRow?.journal_mode || 'unknown').toUpperCase(),
      tableCount: Number(tableRow?.c ?? 0),
      idempotencyUniqueIndexPresent,
      counts: {
        users,
        brandGroups,
        socialAccounts,
        socialProfiles,
        publishQueue,
        renderJobs,
      },
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      journalMode: 'unknown',
      tableCount: 0,
      idempotencyUniqueIndexPresent: false,
      counts: { users: 0, brandGroups: 0, socialAccounts: 0, socialProfiles: 0, publishQueue: 0, renderJobs: 0 },
      error: err instanceof Error ? err.message : 'SQLite check failed.',
    };
  }
}

function buildSecretChecks(): SecretHealthItem[] {
  const hasPersistentJwt = Boolean(process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16);
  const hasPersistentRefresh = Boolean(
    process.env.JWT_REFRESH_SECRET && process.env.JWT_REFRESH_SECRET.trim().length >= 16
  );
  const hasPersistentSocialKey = !config.socialEncryptionKeyIsEphemeral;
  const appUrl = (config.appUrl || '').trim();
  const isPublicHttps = appUrl.startsWith('https://') && !appUrl.includes('localhost') && !appUrl.includes('127.0.0.1');
  const hasAllowedOrigins = config.allowedOrigins.length > 0;
  const hasMithiKey = Boolean(config.mithiTtsApiKey);
  const hasPg = isPostgresConfigured();
  const hasAdminSeed = Boolean((process.env.ADMIN_EMAIL || '').trim() && (process.env.ADMIN_PASSWORD || '').trim());

  return [
    {
      key: 'JWT_SECRET',
      label: 'JWT Access Signing Secret',
      configured: hasPersistentJwt,
      requiredForProduction: true,
      note: hasPersistentJwt ? 'Persistent secret set (>= 16 chars).' : 'Using ephemeral in-memory key; sessions reset on restart.',
    },
    {
      key: 'JWT_REFRESH_SECRET',
      label: 'JWT Refresh Signing Secret',
      configured: hasPersistentRefresh,
      requiredForProduction: true,
      note: hasPersistentRefresh ? 'Persistent refresh secret set.' : 'Using ephemeral key; refresh tokens reset on restart.',
    },
    {
      key: 'SOCIAL_CREDENTIALS_ENCRYPTION_KEY',
      label: 'Social Vault Encryption Key',
      configured: hasPersistentSocialKey,
      requiredForProduction: true,
      note: hasPersistentSocialKey
        ? 'Persistent encryption key protects saved social tokens.'
        : 'Ephemeral key active — saved tokens can break on restart!',
    },
    {
      key: 'APP_URL',
      label: 'Public HTTPS APP_URL',
      configured: isPublicHttps,
      requiredForProduction: true,
      note: appUrl
        ? isPublicHttps
          ? (() => {
              try {
                return `HTTPS configured (${new URL(appUrl).hostname}).`;
              } catch {
                return 'APP_URL is malformed; check HTTPS URL format.';
              }
            })()
          : 'Must be a public HTTPS URL for Meta Reels/Carousel ingestion & OAuth.'
        : 'APP_URL is unset.',
    },
    {
      key: 'ALLOWED_ORIGINS',
      label: 'CORS Allowed Origins',
      configured: hasAllowedOrigins,
      requiredForProduction: true,
      note: hasAllowedOrigins ? `${config.allowedOrigins.length} origin(s) allowlisted.` : 'Unset — add your production domain.',
    },
    {
      key: 'MITHI_TTS_API_KEY',
      label: 'Mithi v2 Flash API Key',
      configured: hasMithiKey,
      requiredForProduction: false,
      note: hasMithiKey ? 'Configured server-side (sent via X-API-Key).' : 'Unset — default Swara/Madhur voice remains active.',
    },
    {
      key: 'DATABASE_URL',
      label: 'PostgreSQL Connection',
      configured: hasPg,
      requiredForProduction: false,
      note: hasPg ? 'PostgreSQL env vars detected.' : 'Running local SQLite WAL mode (optional VPS Postgres unset).',
    },
    {
      key: 'ADMIN_CREDENTIALS',
      label: 'Initial Admin Provisioning Env',
      configured: hasAdminSeed,
      requiredForProduction: false,
      note: hasAdminSeed ? 'ADMIN_EMAIL & ADMIN_PASSWORD present.' : 'Optional if admin account already exists in DB.',
    },
  ];
}

export async function runSystemDiagnostics(
  db: AppDb,
  options?: { live?: boolean }
): Promise<SystemDiagnosticsReport> {
  const live = Boolean(options?.live);
  const sqliteBootstrap = createSqliteAppDb(getDb());
  const [sqlite, preference, postgres, mithiHealth] = await Promise.all([
    checkSqlite(sqliteBootstrap),
    getDatabaseBackendPreference(sqliteBootstrap),
    probePostgresConnection(),
    probeMithiHealth(live),
  ]);
  const effective = resolveEffectiveDatabaseStatus(preference, postgres);

  const tokens: TokenCheckItem[] = [];

  // 1. Mithi v2 Flash TTS endpoint + key presence
  tokens.push({
    scope: 'tts',
    id: 'mithi_v2_flash',
    platform: 'tts',
    label: 'Mithi v2 Flash API',
    configured: Boolean(config.mithiTtsApiKey),
    enabled: Boolean(config.mithiTtsUrl),
    liveChecked: true,
    valid: mithiHealth.ok && Boolean(config.mithiTtsApiKey),
    statusText: !config.mithiTtsApiKey
      ? mithiHealth.ok
        ? 'Health OK, MITHI_TTS_API_KEY unset (Swara default active)'
        : `${mithiHealth.note} (MITHI_TTS_API_KEY unset; Swara default active)`
      : mithiHealth.ok
        ? 'Connected & API key configured (X-API-Key)'
        : mithiHealth.note,
    lastVerifiedAt: new Date().toISOString(),
    tokenExpiresAt: null,
    pausedReason: null,
  });

  // 2. Legacy single-platform accounts
  const socialAccounts = await listPublicSocialAccounts(db);
  for (const acc of socialAccounts) {
    let valid: boolean | null = acc.configured ? (acc.lastError ? false : true) : null;
    let statusText = !acc.configured
      ? 'Not configured'
      : acc.lastError
        ? acc.lastError
        : 'Saved (click Run Live Check to verify token)';
    let lastVerifiedAt = acc.lastVerifiedAt;

    if (live && acc.configured) {
      const check = await verifySocialAccountConnection(db, acc.platform as SocialPlatform);
      valid = check.ok;
      statusText = check.ok ? check.details || 'Token valid' : check.details || 'Token verification failed';
      lastVerifiedAt = new Date().toISOString();
    }

    tokens.push({
      scope: 'social_account',
      id: `account:${acc.platform}`,
      platform: acc.platform,
      label: acc.accountLabel || `${acc.platform.toUpperCase()} Default Account`,
      configured: acc.configured,
      enabled: acc.isEnabled,
      liveChecked: live && acc.configured,
      valid,
      statusText,
      lastVerifiedAt,
      tokenExpiresAt: null,
      pausedReason: null,
    });
  }

  // 3. Multi-account profiles
  const profiles = await listSocialProfiles(db);
  for (const prof of profiles) {
    const expired =
      prof.tokenExpiresAt && !Number.isNaN(new Date(prof.tokenExpiresAt).getTime())
        ? new Date(prof.tokenExpiresAt).getTime() <= Date.now()
        : false;
    let valid: boolean | null = !prof.configured ? null : expired ? false : prof.lastError ? false : true;
    let statusText = !prof.configured
      ? 'No credentials saved'
      : expired
        ? 'Token expired'
        : prof.lastError
          ? prof.lastError
          : 'Saved (click Run Live Check to verify token)';
    let lastVerifiedAt = prof.lastVerifiedAt;

    if (live && prof.configured) {
      const check = await verifySocialProfileConnection(db, prof.id);
      valid = check.ok;
      statusText = check.ok ? check.details || 'Token valid' : check.details || 'Token verification failed';
      lastVerifiedAt = new Date().toISOString();
    }

    tokens.push({
      scope: 'social_profile',
      id: `profile:${prof.id}`,
      platform: prof.platform,
      label: prof.accountLabel || prof.handle || `${prof.platform.toUpperCase()} #${prof.id}`,
      configured: prof.configured,
      enabled: prof.isEnabled,
      liveChecked: live && prof.configured,
      valid,
      statusText,
      lastVerifiedAt,
      tokenExpiresAt: prof.tokenExpiresAt,
      pausedReason: prof.policyPaused
        ? 'Policy lock active'
        : prof.isPausedByHealth
          ? 'Auto-paused by health circuit breaker'
          : null,
    });
  }

  return {
    checkedAtUtc: new Date().toISOString(),
    liveCheckPerformed: live,
    databaseBackend: {
      preference,
      effective,
    },
    databases: {
      sqlite,
      postgres,
    },
    tokens,
    secrets: buildSecretChecks(),
  };
}
