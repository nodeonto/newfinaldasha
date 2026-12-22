import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { config } from '../src/server/config';
import { closePgPool, getPgPool, isPostgresConfigured } from '../src/db/index.ts';

/**
 * Dependency-ordered list covering ALL 30 tables in Dashamarg's database.
 */
const TABLES_IN_ORDER = [
  'users',
  'refresh_tokens',
  'locations',
  'content_categories',
  'brand_groups',
  'brand_designs',
  'category_designs',
  'daily_astronomy',
  'daily_content',
  'content_versions',
  'phrases',
  'phrase_history',
  'prediction_history',
  'render_jobs',
  'media_assets',
  'app_settings',
  'audit_logs',
  'social_accounts',
  'social_account_profiles',
  'social_publish_queue',
  'image_carousels',
  'knowledge_entries',
  'dosh_upay_entries',
  'vastu_rules_entries',
  'palmistry_entries',
  'automation_runs',
  'automation_logs',
  'youtube_quota_usage',
  'publish_attempts',
  'publish_step_events',
] as const;

const SERIAL_TABLES = [
  'users',
  'refresh_tokens',
  'content_categories',
  'brand_groups',
  'daily_astronomy',
  'daily_content',
  'content_versions',
  'phrases',
  'phrase_history',
  'prediction_history',
  'render_jobs',
  'media_assets',
  'audit_logs',
  'social_account_profiles',
  'social_publish_queue',
  'image_carousels',
  'knowledge_entries',
  'dosh_upay_entries',
  'vastu_rules_entries',
  'palmistry_entries',
  'automation_runs',
  'automation_logs',
  'publish_attempts',
  'publish_step_events',
] as const;

const BOOL_COLS = new Set([
  'is_active',
  'is_default',
  'is_enabled',
  'is_paused_by_health',
  'tos_compliance_ack',
  'dry_run',
  'warmup_enabled',
  'policy_paused',
  'include_videos',
  'include_carousels',
  'include_images',
  'auto_generate_enabled',
  'auto_post_enabled',
  'avoid_same_day_repeats',
  'avoid_prev_day_streak',
  'is_light_theme',
  'is_verified',
]);

const JSON_COLS = new Set([
  'calculation_metadata',
  'astronomy_data',
  'captions_json',
  'article_json',
  'generation_manifest',
  'tags',
  'tags_json',
  'input_manifest',
  'validation_report',
  'metadata',
  'value',
  'encrypted_credentials',
  'content_types_json',
  'allowed_formats_json',
  'rest_days_json',
  'hashtag_pack_json',
  'media_paths_json',
  'slides_json',
  'file_paths_json',
  'hashtags_json',
  'summary_json',
  'details_json',
  'rate_limit_headers_json',
]);

const TIMESTAMPTZ_COLS = new Set([
  'created_at',
  'updated_at',
  'last_login',
  'expires_at',
  'revoked_at',
  'used_at',
  'started_at',
  'completed_at',
  'last_verified_at',
  'scheduled_for_utc',
  'published_at',
  'token_expires_at',
  'warmup_started_at',
  'rate_limit_reset_at',
  'next_retry_at',
  'locked_until',
  'last_used_at',
]);

function normalizeJsonValue(val: unknown): string {
  if (val === null || val === undefined || val === '') return '{}';
  if (typeof val === 'string') {
    try {
      return JSON.stringify(JSON.parse(val));
    } catch {
      return JSON.stringify(val);
    }
  }
  return JSON.stringify(val);
}

function normalizeTimestamp(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null;
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
    return `${s.replace(' ', 'T')}Z`;
  }
  return s;
}

function sqlLiteral(val: unknown, col: string): string {
  if (val === null || val === undefined) return 'NULL';
  if (BOOL_COLS.has(col)) return val ? 'TRUE' : 'FALSE';
  if (JSON_COLS.has(col)) {
    const escaped = normalizeJsonValue(val).replace(/'/g, "''");
    return `'${escaped}'::jsonb`;
  }
  if (TIMESTAMPTZ_COLS.has(col)) {
    const ts = normalizeTimestamp(val);
    if (!ts) return 'NULL';
    return `'${ts.replace(/'/g, "''")}'::timestamptz`;
  }
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  const escaped = String(val).replace(/'/g, "''");
  return `'${escaped}'`;
}

export interface MigrationSummary {
  sqlitePath: string;
  sqlOutputPath: string | null;
  dryRun: boolean;
  appliedToPostgres: boolean;
  tableCounts: Record<string, number>;
  sqlSha256: string;
  usersPreserved: number;
  passwordHashesPreserved: number;
  totalRows: number;
}

export function generatePostgresMigrationSql(params: {
  sqlitePath: string;
  sqlOutputPath?: string | null;
  dryRun?: boolean;
}): MigrationSummary {
  if (!fs.existsSync(params.sqlitePath)) {
    throw new Error(`SQLite database not found: ${params.sqlitePath}`);
  }
  const db = new Database(params.sqlitePath, { readonly: true });
  const existingTables = new Set(
    (
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
        .all() as Array<{ name: string }>
    ).map((r) => r.name)
  );

  const tableCounts: Record<string, number> = {};
  const lines: string[] = [];
  const schemaSqlPath = path.resolve(process.cwd(), 'deployment/postgres/schema.sql');

  lines.push('-- Dashamarg Non-Destructive SQLite -> PostgreSQL 16 Full Migration Bundle');
  lines.push(`-- Generated UTC: ${new Date().toISOString()}`);
  lines.push('BEGIN;');
  if (fs.existsSync(schemaSqlPath)) {
    lines.push(fs.readFileSync(schemaSqlPath, 'utf-8'));
  }

  let usersPreserved = 0;
  let passwordHashesPreserved = 0;
  let totalRows = 0;

  for (const table of TABLES_IN_ORDER) {
    if (!existingTables.has(table)) {
      tableCounts[table] = 0;
      continue;
    }
    const rows = db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
    tableCounts[table] = rows.length;
    totalRows += rows.length;
    if (rows.length === 0) continue;

    lines.push(`\n-- Table: ${table} (${rows.length} rows)`);
    const cols = Object.keys(rows[0]);
    for (const row of rows) {
      if (table === 'users') {
        usersPreserved++;
        if (typeof row.password_hash === 'string' && row.password_hash.startsWith('$2')) {
          passwordHashesPreserved++;
        }
      }
      const values = cols.map((c) => sqlLiteral(row[c], c));
      lines.push(
        `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${values.join(', ')}) ON CONFLICT DO NOTHING;`
      );
    }
  }

  lines.push('\n-- Synchronize PostgreSQL BIGSERIAL sequences safely');
  for (const seqTable of SERIAL_TABLES) {
    lines.push(
      `SELECT setval(pg_get_serial_sequence('${seqTable}', 'id'), COALESCE((SELECT MAX(id) FROM ${seqTable}), 1), (SELECT COUNT(*) > 0 FROM ${seqTable}));`
    );
  }
  lines.push('COMMIT;\n');
  db.close();

  const fullSql = lines.join('\n');
  const sqlSha256 = crypto.createHash('sha256').update(fullSql, 'utf-8').digest('hex');

  if (!params.dryRun && params.sqlOutputPath) {
    fs.mkdirSync(path.dirname(params.sqlOutputPath), { recursive: true });
    fs.writeFileSync(params.sqlOutputPath, fullSql, 'utf-8');
  }

  return {
    sqlitePath: params.sqlitePath,
    sqlOutputPath: params.dryRun ? null : params.sqlOutputPath || null,
    dryRun: Boolean(params.dryRun),
    appliedToPostgres: false,
    tableCounts,
    sqlSha256,
    usersPreserved,
    passwordHashesPreserved,
    totalRows,
  };
}

async function applySqlToPostgres(sqlPath: string): Promise<void> {
  if (!isPostgresConfigured()) {
    throw new Error(
      'PostgreSQL is not configured. Set DATABASE_URL or SQL_HOST/SQL_USER/SQL_PASSWORD/SQL_DB_NAME before running with --apply.'
    );
  }
  const sql = fs.readFileSync(sqlPath, 'utf-8');
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query(sql);
  } finally {
    client.release();
    await closePgPool();
  }
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const apply = process.argv.includes('--apply');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outPath = path.join(config.backupsDir, `postgres_migration_${stamp}.sql`);

  const summary = generatePostgresMigrationSql({
    sqlitePath: config.databasePath,
    sqlOutputPath: outPath,
    dryRun: dryRun && !apply,
  });

  if (apply && summary.sqlOutputPath) {
    await applySqlToPostgres(summary.sqlOutputPath);
    summary.appliedToPostgres = true;
  }

  console.log(JSON.stringify(summary, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[migrate-sqlite-to-postgres] failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
