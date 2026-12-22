import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { config, ensureStorageDirectories } from '../config';
import { INITIAL_PHRASE_BANK } from './seed_phrases';
import { INITIAL_KNOWLEDGE_LIBRARY } from './seed_knowledge';
import { DEFAULT_SCORING_WEIGHTS } from '../rules/astrology_rules';
import { isBrandExpansionTemplateId } from '../../shared/brandDesignExpansion';
import { TEMPLATE_LIST } from '../../shared/videoDesignSystem';
import { createPostgresAppDb, createSqliteAppDb, type AppDb, type DbEngineKind } from './app_db';
import { getPgPool, isPostgresConfigured } from '../../db/index.ts';
import {
  ensureDoshUpayBrandAndBaseDesigns,
  ensureNumerologyBrandAndBaseDesigns,
  ensurePalmistryBrandAndBaseDesigns,
  ensurePanchangBrandAndBaseDesigns,
  ensureRashifalBrandAndBaseDesigns,
  ensureVastuBrandAndBaseDesigns,
  seedBrandExpansionPacks,
} from './brandExpansionSeed';

let dbInstance: Database.Database | null = null;
let activeAppDb: AppDb | null = null;
let activeAppDbKind: DbEngineKind = 'sqlite';

export function getDb(): Database.Database {
  if (dbInstance) return dbInstance;
  ensureStorageDirectories();
  fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });
  const db = new Database(config.databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 8000');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  seedInitialData(db);
  dbInstance = db;
  return db;
}

export function getActiveAppDbKind(): DbEngineKind {
  return activeAppDbKind;
}

export function getAppDb(): AppDb {
  if (activeAppDb) return activeAppDb;
  if (activeAppDbKind === 'postgres' && isPostgresConfigured()) {
    activeAppDb = createPostgresAppDb(getPgPool());
    return activeAppDb;
  }
  activeAppDbKind = 'sqlite';
  activeAppDb = createSqliteAppDb(getDb());
  return activeAppDb;
}

export function setActiveAppDbEngine(kind: DbEngineKind): AppDb {
  if (kind === 'postgres' && isPostgresConfigured()) {
    activeAppDbKind = 'postgres';
    activeAppDb = createPostgresAppDb(getPgPool());
    return activeAppDb;
  }
  activeAppDbKind = 'sqlite';
  activeAppDb = createSqliteAppDb(getDb());
  return activeAppDb;
}

export async function initPostgresSchema(pgDb: AppDb): Promise<void> {
  const schemaPath = path.resolve(process.cwd(), 'deployment/postgres/schema.sql');
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`PostgreSQL schema file not found: ${schemaPath}`);
  }
  const sql = fs.readFileSync(schemaPath, 'utf-8');
  await pgDb.exec(sql);
}

export function initSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'editor')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_login TEXT
    );

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS locations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      state TEXT NOT NULL,
      country TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      elevation REAL NOT NULL DEFAULT 0,
      timezone TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS daily_astronomy (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      location_id TEXT NOT NULL REFERENCES locations(id),
      calculation_backend TEXT NOT NULL,
      ephemeris_version TEXT NOT NULL,
      ayanamsa REAL NOT NULL,
      node_mode TEXT NOT NULL,
      calculation_metadata TEXT NOT NULL,
      astronomy_data TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(date, location_id, node_mode)
    );

    CREATE TABLE IF NOT EXISTS daily_content (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      location_id TEXT NOT NULL REFERENCES locations(id),
      content_type TEXT NOT NULL CHECK(content_type IN ('panchang', 'rashifal', 'numerology', 'article')),
      zodiac_or_number TEXT NOT NULL,
      language TEXT NOT NULL CHECK(language IN ('hi', 'en')),
      title TEXT NOT NULL,
      script TEXT NOT NULL,
      captions_json TEXT NOT NULL DEFAULT '{}',
      article_json TEXT NOT NULL DEFAULT '{}',
      content_hash TEXT NOT NULL,
      ruleset_version TEXT NOT NULL,
      generation_manifest TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'draft' CHECK(approval_status IN ('draft', 'approved', 'published', 'rejected')),
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(date, location_id, content_type, zodiac_or_number, language)
    );

    CREATE TABLE IF NOT EXISTS content_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content_id INTEGER NOT NULL REFERENCES daily_content(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      script TEXT NOT NULL,
      edited_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS phrases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phrase_key TEXT NOT NULL UNIQUE,
      language TEXT NOT NULL CHECK(language IN ('hi', 'en')),
      category TEXT NOT NULL,
      sentiment TEXT NOT NULL CHECK(sentiment IN ('positive', 'neutral', 'cautious')),
      planet TEXT,
      house INTEGER,
      text TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      cooldown_days INTEGER NOT NULL DEFAULT 14,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS phrase_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phrase_id INTEGER NOT NULL REFERENCES phrases(id) ON DELETE CASCADE,
      phrase_hash TEXT NOT NULL,
      content_id INTEGER REFERENCES daily_content(id) ON DELETE SET NULL,
      platform TEXT NOT NULL DEFAULT 'script',
      used_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS prediction_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      prediction_fingerprint TEXT NOT NULL,
      hook_fingerprint TEXT NOT NULL,
      cta_fingerprint TEXT NOT NULL,
      remedy_fingerprint TEXT NOT NULL,
      template_id TEXT NOT NULL,
      content_id INTEGER REFERENCES daily_content(id) ON DELETE CASCADE,
      used_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS render_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL UNIQUE,
      job_type TEXT NOT NULL DEFAULT 'video_render',
      status TEXT NOT NULL CHECK(status IN ('PENDING', 'QUEUED', 'RUNNING', 'RETRYING', 'COMPLETED', 'FAILED', 'CANCELLED')),
      progress INTEGER NOT NULL DEFAULT 0,
      format TEXT NOT NULL DEFAULT 'vertical',
      theme TEXT NOT NULL DEFAULT 'Royal Saffron',
      input_manifest TEXT NOT NULL,
      output_path TEXT,
      validation_report TEXT,
      error_message TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS media_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_type TEXT NOT NULL,
      title TEXT NOT NULL,
      file_path TEXT NOT NULL,
      file_hash TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS social_accounts (
      platform TEXT PRIMARY KEY CHECK(platform IN ('youtube', 'instagram', 'facebook', 'twitter')),
      account_label TEXT NOT NULL DEFAULT '',
      is_enabled INTEGER NOT NULL DEFAULT 0,
      encrypted_credentials TEXT NOT NULL DEFAULT '{}',
      masked_hint TEXT NOT NULL DEFAULT '',
      daily_cap INTEGER NOT NULL DEFAULT 6,
      min_interval_minutes INTEGER NOT NULL DEFAULT 45,
      default_format TEXT NOT NULL DEFAULT 'vertical',
      tos_compliance_ack INTEGER NOT NULL DEFAULT 1,
      last_verified_at TEXT,
      last_error TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS social_publish_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL,
      platform TEXT NOT NULL CHECK(platform IN ('youtube', 'instagram', 'facebook', 'twitter')),
      content_type TEXT NOT NULL,
      zodiac_or_number TEXT NOT NULL,
      title TEXT NOT NULL,
      caption TEXT NOT NULL,
      hashtags TEXT NOT NULL DEFAULT '',
      media_path TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'vertical',
      scheduled_for_utc TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK(status IN ('SCHEDULED', 'UPLOADING', 'PUBLISHED', 'FAILED', 'CANCELLED', 'SKIPPED_CAP')),
      remote_post_id TEXT,
      remote_url TEXT,
      error_message TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      published_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS social_account_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_key TEXT NOT NULL UNIQUE,
      platform TEXT NOT NULL CHECK(platform IN ('youtube', 'instagram', 'facebook', 'twitter')),
      account_label TEXT NOT NULL DEFAULT '',
      handle TEXT NOT NULL DEFAULT '',
      language_scope TEXT NOT NULL DEFAULT 'hi' CHECK(language_scope IN ('hi', 'en', 'common')),
      content_types_json TEXT NOT NULL DEFAULT '["panchang","rashifal","numerology","knowledge"]',
      allowed_formats_json TEXT NOT NULL DEFAULT '["video","carousel","image"]',
      encrypted_credentials TEXT NOT NULL DEFAULT '{}',
      masked_hint TEXT NOT NULL DEFAULT '',
      daily_cap INTEGER NOT NULL DEFAULT 5,
      min_interval_minutes INTEGER NOT NULL DEFAULT 60,
      window_start_ist TEXT NOT NULL DEFAULT '06:00',
      window_end_ist TEXT NOT NULL DEFAULT '20:00',
      jitter_minutes INTEGER NOT NULL DEFAULT 8,
      default_format TEXT NOT NULL DEFAULT 'vertical',
      is_enabled INTEGER NOT NULL DEFAULT 0,
      is_paused_by_health INTEGER NOT NULL DEFAULT 0,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      tos_compliance_ack INTEGER NOT NULL DEFAULT 1,
      token_expires_at TEXT,
      last_verified_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS image_carousels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deck_key TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      location_id TEXT NOT NULL DEFAULT 'ludhiana-in',
      media_type TEXT NOT NULL CHECK(media_type IN ('image', 'carousel')),
      content_type TEXT NOT NULL CHECK(content_type IN ('panchang', 'rashifal', 'numerology', 'knowledge', 'dosh_upay', 'vastu')),
      sign_or_number TEXT NOT NULL,
      language TEXT NOT NULL CHECK(language IN ('hi', 'en', 'common')),
      format TEXT NOT NULL DEFAULT '4:5',
      template_theme TEXT NOT NULL DEFAULT 'royal_gold',
      title TEXT NOT NULL,
      caption TEXT NOT NULL DEFAULT '',
      hashtags TEXT NOT NULL DEFAULT '',
      slide_count INTEGER NOT NULL DEFAULT 1,
      slides_json TEXT NOT NULL DEFAULT '[]',
      file_paths_json TEXT NOT NULL DEFAULT '[]',
      content_hash TEXT NOT NULL,
      approval_status TEXT NOT NULL DEFAULT 'pending_review' CHECK(approval_status IN ('pending_review', 'approved', 'rejected')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS knowledge_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_key TEXT NOT NULL UNIQUE,
      topic_category TEXT NOT NULL,
      language TEXT NOT NULL CHECK(language IN ('hi', 'en', 'common')),
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      slides_json TEXT NOT NULL,
      caption TEXT NOT NULL DEFAULT '',
      hashtags_json TEXT NOT NULL DEFAULT '[]',
      is_active INTEGER NOT NULL DEFAULT 1,
      last_used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS automation_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_key TEXT NOT NULL UNIQUE,
      run_type TEXT NOT NULL,
      date_ist TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('RUNNING', 'COMPLETED', 'DRY_RUN', 'FAILED', 'SKIPPED')),
      summary_json TEXT NOT NULL DEFAULT '{}',
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS automation_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT NOT NULL CHECK(level IN ('info', 'warn', 'error')),
      category TEXT NOT NULL,
      account_id INTEGER,
      platform TEXT,
      message TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS youtube_quota_usage (
      date_utc TEXT NOT NULL,
      account_id INTEGER NOT NULL DEFAULT 0,
      units_used INTEGER NOT NULL DEFAULT 0,
      uploads_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (date_utc, account_id)
    );

    CREATE INDEX IF NOT EXISTS idx_daily_content_lookup ON daily_content(date, location_id, content_type);
    CREATE INDEX IF NOT EXISTS idx_phrase_history_phrase_used ON phrase_history(phrase_id, used_at);
    CREATE INDEX IF NOT EXISTS idx_render_jobs_status ON render_jobs(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_social_queue_due ON social_publish_queue(status, scheduled_for_utc);
    CREATE INDEX IF NOT EXISTS idx_social_queue_platform_pub ON social_publish_queue(platform, published_at);
    CREATE INDEX IF NOT EXISTS idx_social_profiles_platform ON social_account_profiles(platform, is_enabled);
    CREATE INDEX IF NOT EXISTS idx_carousels_date ON image_carousels(date, content_type, language);
    CREATE INDEX IF NOT EXISTS idx_automation_logs_created ON automation_logs(created_at);
  `);

  // Non-destructive column additions on existing social_publish_queue
  const queueCols = (db.prepare('PRAGMA table_info(social_publish_queue)').all() as Array<{ name: string }>).map((c) => c.name);
  const addColIfMissing = (name: string, def: string) => {
    if (!queueCols.includes(name)) {
      db.exec(`ALTER TABLE social_publish_queue ADD COLUMN ${name} ${def}`);
    }
  };
  addColIfMissing('account_id', 'INTEGER');
  addColIfMissing('media_type', "TEXT NOT NULL DEFAULT 'video'");
  addColIfMissing('media_paths_json', "TEXT NOT NULL DEFAULT '[]'");
  addColIfMissing('language_scope', "TEXT NOT NULL DEFAULT 'hi'");
  addColIfMissing('content_hash', "TEXT NOT NULL DEFAULT ''");
  addColIfMissing('approval_status', "TEXT NOT NULL DEFAULT 'approved'");
  addColIfMissing('dry_run', 'INTEGER NOT NULL DEFAULT 0');
  addColIfMissing('scheduled_date_ist', "TEXT NOT NULL DEFAULT ''");
  addColIfMissing('next_retry_at', 'TEXT');
  addColIfMissing('idempotency_key', 'TEXT');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_social_queue_account_pub ON social_publish_queue(account_id, published_at);
    CREATE INDEX IF NOT EXISTS idx_social_queue_approval ON social_publish_queue(approval_status, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_social_queue_idempotency_unique
      ON social_publish_queue(idempotency_key)
      WHERE idempotency_key IS NOT NULL AND idempotency_key != '';
  `);

  // Phase 1 queue leasing & tracing columns
  addColIfMissing('correlation_id', 'TEXT');
  addColIfMissing('locked_by', 'TEXT');
  addColIfMissing('locked_until', 'TEXT');
  addColIfMissing('error_class', "TEXT NOT NULL DEFAULT 'NONE'");

  // Phase 1 anti-ban & per-account identity columns on social_account_profiles
  const profileCols = (db.prepare('PRAGMA table_info(social_account_profiles)').all() as Array<{ name: string }>).map((c) => c.name);
  const addProfileColIfMissing = (name: string, def: string) => {
    if (!profileCols.includes(name)) {
      db.exec(`ALTER TABLE social_account_profiles ADD COLUMN ${name} ${def}`);
    }
  };
  addProfileColIfMissing('gcp_project_id', "TEXT NOT NULL DEFAULT 'default'");
  addProfileColIfMissing('warmup_enabled', 'INTEGER NOT NULL DEFAULT 1');
  addProfileColIfMissing('warmup_started_at', 'TEXT');
  addProfileColIfMissing('account_niche', "TEXT NOT NULL DEFAULT ''");
  addProfileColIfMissing('watermark_label', "TEXT NOT NULL DEFAULT ''");
  addProfileColIfMissing('rest_days_json', "TEXT NOT NULL DEFAULT '[]'");
  addProfileColIfMissing('hashtag_pack_json', "TEXT NOT NULL DEFAULT '[]'");
  addProfileColIfMissing('cta_variant', "TEXT NOT NULL DEFAULT ''");
  addProfileColIfMissing('policy_paused', 'INTEGER NOT NULL DEFAULT 0');
  addProfileColIfMissing('rate_limit_usage_pct', 'INTEGER NOT NULL DEFAULT 0');
  addProfileColIfMissing('rate_limit_reset_at', 'TEXT');
  addProfileColIfMissing('brand_group_id', 'INTEGER');

  // Brand Sets (Main IDs): group 1 YT + 1 IG + 1 FB + 1 X under a single Brand ID with exclusive 1-to-1 category lock & independent toggles
  db.exec(`
    CREATE TABLE IF NOT EXISTS content_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      content_source TEXT NOT NULL DEFAULT 'custom' CHECK(content_source IN ('panchang', 'rashifal', 'numerology', 'knowledge', 'dosh_upay', 'vastu', 'custom')),
      description TEXT NOT NULL DEFAULT '',
      assigned_brand_id INTEGER UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`);

  // Idempotent migration for existing DBs whose content_categories CHECK constraint lacks 'dosh_upay' / 'vastu' / 'palmistry'
  const catTableRow = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'content_categories'`)
    .get() as { sql?: string } | undefined;
  if (catTableRow?.sql && (!catTableRow.sql.includes("'dosh_upay'") || !catTableRow.sql.includes("'vastu'") || !catTableRow.sql.includes("'palmistry'"))) {
    const fkWasOn = Number(db.pragma('foreign_keys', { simple: true })) === 1;
    if (fkWasOn) db.pragma('foreign_keys = OFF');
    try {
      const migrateCatsTx = db.transaction(() => {
        db.exec(`
          CREATE TABLE content_categories_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            slug TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            content_source TEXT NOT NULL DEFAULT 'custom' CHECK(content_source IN ('panchang', 'rashifal', 'numerology', 'knowledge', 'dosh_upay', 'vastu', 'palmistry', 'custom')),
            description TEXT NOT NULL DEFAULT '',
            assigned_brand_id INTEGER UNIQUE,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
          );
          INSERT INTO content_categories_new (
            id, slug, name, content_source, description, assigned_brand_id, is_active, created_at, updated_at
          )
          SELECT id, slug, name, content_source, description, assigned_brand_id, is_active, created_at, updated_at
          FROM content_categories;
          DROP TABLE content_categories;
          ALTER TABLE content_categories_new RENAME TO content_categories;
        `);
      });
      migrateCatsTx();
    } finally {
      if (fkWasOn) db.pragma('foreign_keys = ON');
    }
  }

  db.exec(`

    CREATE TABLE IF NOT EXISTS category_designs (
      design_key TEXT PRIMARY KEY,
      category_id INTEGER NOT NULL REFERENCES content_categories(id) ON DELETE CASCADE,
      template_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      deity_key TEXT NOT NULL DEFAULT '',
      is_light_theme INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_category_designs_cat ON category_designs(category_id, is_active);

    CREATE TABLE IF NOT EXISTS brand_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      language_scope TEXT NOT NULL DEFAULT 'hi' CHECK(language_scope IN ('hi', 'en', 'common')),
      content_types_json TEXT NOT NULL DEFAULT '["panchang","rashifal","numerology","knowledge"]',
      sign_mode TEXT NOT NULL DEFAULT 'triple4' CHECK(sign_mode IN ('top3', 'all12', 'triple4', 'none')),
      video_format TEXT NOT NULL DEFAULT 'vertical' CHECK(video_format IN ('vertical', 'landscape', 'square')),
      voice_provider TEXT NOT NULL DEFAULT '',
      include_videos INTEGER NOT NULL DEFAULT 1,
      include_carousels INTEGER NOT NULL DEFAULT 1,
      include_images INTEGER NOT NULL DEFAULT 1,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      auto_generate_enabled INTEGER NOT NULL DEFAULT 1,
      auto_post_enabled INTEGER NOT NULL DEFAULT 1,
      category_id INTEGER,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_social_profiles_brand_group ON social_account_profiles(brand_group_id);
  `);

  // Non-destructive column additions on existing brand_groups
  const brandCols = (db.prepare('PRAGMA table_info(brand_groups)').all() as Array<{ name: string }>).map((c) => c.name);
  const addBrandColIfMissing = (name: string, def: string) => {
    if (!brandCols.includes(name)) {
      db.exec(`ALTER TABLE brand_groups ADD COLUMN ${name} ${def}`);
    }
  };
  addBrandColIfMissing('category_id', 'INTEGER');
  addBrandColIfMissing('auto_generate_enabled', 'INTEGER NOT NULL DEFAULT 1');
  addBrandColIfMissing('auto_post_enabled', 'INTEGER NOT NULL DEFAULT 1');
  addBrandColIfMissing('brand_wordmark', "TEXT NOT NULL DEFAULT ''");
  addBrandColIfMissing('handle_label', "TEXT NOT NULL DEFAULT ''");
  addBrandColIfMissing('website_label', "TEXT NOT NULL DEFAULT ''");
  addBrandColIfMissing('cta_tagline', "TEXT NOT NULL DEFAULT ''");
  addBrandColIfMissing('cta_subscribe_label', "TEXT NOT NULL DEFAULT ''");
  addBrandColIfMissing('cta_subscribe_sub', "TEXT NOT NULL DEFAULT ''");
  addBrandColIfMissing('hashtag_base', "TEXT NOT NULL DEFAULT ''");
  addBrandColIfMissing('rotation_pool', "TEXT NOT NULL DEFAULT 'all'");
  addBrandColIfMissing('rotation_lord_key', "TEXT NOT NULL DEFAULT 'all'");
  addBrandColIfMissing('avoid_same_day_repeats', 'INTEGER NOT NULL DEFAULT 1');
  addBrandColIfMissing('avoid_prev_day_streak', 'INTEGER NOT NULL DEFAULT 1');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_brand_groups_category_unique ON brand_groups(category_id) WHERE category_id IS NOT NULL`);

  // 100% isolated per-brand design pool
  db.exec(`
    CREATE TABLE IF NOT EXISTS brand_designs (
      design_key TEXT PRIMARY KEY,
      brand_group_id INTEGER NOT NULL REFERENCES brand_groups(id) ON DELETE CASCADE,
      template_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      deity_key TEXT NOT NULL DEFAULT '',
      is_light_theme INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_brand_designs_group ON brand_designs(brand_group_id, is_active);
  `);

  // Dedicated bilingual catalog for Brand 10: Dosh & Upay (Astrology & Numerology ONLY)
  db.exec(`
    CREATE TABLE IF NOT EXISTS dosh_upay_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_key TEXT UNIQUE NOT NULL,
      brand_group_id INTEGER,
      discipline TEXT NOT NULL CHECK(discipline IN ('astrology', 'numerology')),
      category TEXT NOT NULL,
      sub_topic TEXT NOT NULL DEFAULT '',
      severity_label TEXT NOT NULL DEFAULT 'moderate',
      planet_or_number TEXT NOT NULL,
      name_hi TEXT NOT NULL,
      name_en TEXT NOT NULL,
      summary_hi TEXT NOT NULL,
      summary_en TEXT NOT NULL,
      symptom_hi TEXT NOT NULL,
      symptom_en TEXT NOT NULL,
      remedy_1_hi TEXT NOT NULL,
      remedy_1_en TEXT NOT NULL,
      remedy_2_hi TEXT NOT NULL,
      remedy_2_en TEXT NOT NULL,
      mantra_hi TEXT NOT NULL,
      mantra_en TEXT NOT NULL,
      best_day_hi TEXT NOT NULL,
      best_day_en TEXT NOT NULL,
      caution_hi TEXT NOT NULL,
      caution_en TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      cooldown_days INTEGER NOT NULL DEFAULT 45,
      last_used_at TEXT,
      use_count INTEGER NOT NULL DEFAULT 0,
      is_verified INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_dosh_upay_brand_disc ON dosh_upay_entries(brand_group_id, discipline, is_active);
    CREATE INDEX IF NOT EXISTS idx_dosh_upay_cat ON dosh_upay_entries(category, is_active);
  `);

  // Non-destructive column additions on existing dosh_upay_entries
  const doshCols = (db.prepare('PRAGMA table_info(dosh_upay_entries)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!doshCols.includes('sub_topic')) {
    db.exec(`ALTER TABLE dosh_upay_entries ADD COLUMN sub_topic TEXT NOT NULL DEFAULT ''`);
  }
  if (!doshCols.includes('is_verified')) {
    db.exec(`ALTER TABLE dosh_upay_entries ADD COLUMN is_verified INTEGER NOT NULL DEFAULT 1`);
  }

  // Dedicated bilingual catalog for Brand 11: Vastu & Daily Life Rules (Vastu ONLY)
  db.exec(`
    CREATE TABLE IF NOT EXISTS vastu_rules_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_key TEXT UNIQUE NOT NULL,
      brand_group_id INTEGER,
      zone TEXT NOT NULL,
      element TEXT NOT NULL,
      category TEXT NOT NULL,
      sub_topic TEXT NOT NULL DEFAULT '',
      rule_type TEXT NOT NULL CHECK(rule_type IN ('do', 'dont', 'tip', 'correction')),
      title_hi TEXT NOT NULL,
      title_en TEXT NOT NULL,
      rule_hi TEXT NOT NULL,
      rule_en TEXT NOT NULL,
      why_hi TEXT NOT NULL,
      why_en TEXT NOT NULL,
      correction_hi TEXT NOT NULL,
      correction_en TEXT NOT NULL,
      best_direction_hi TEXT NOT NULL,
      best_direction_en TEXT NOT NULL,
      avoid_note_hi TEXT NOT NULL,
      avoid_note_en TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      cooldown_days INTEGER NOT NULL DEFAULT 45,
      last_used_at TEXT,
      use_count INTEGER NOT NULL DEFAULT 0,
      is_verified INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_vastu_rules_brand_zone ON vastu_rules_entries(brand_group_id, zone, is_active);
    CREATE INDEX IF NOT EXISTS idx_vastu_rules_cat ON vastu_rules_entries(category, is_active);
  `);

  // Non-destructive column additions on existing vastu_rules_entries
  const vastuCols = (db.prepare('PRAGMA table_info(vastu_rules_entries)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!vastuCols.includes('sub_topic')) {
    db.exec(`ALTER TABLE vastu_rules_entries ADD COLUMN sub_topic TEXT NOT NULL DEFAULT ''`);
  }
  if (!vastuCols.includes('is_verified')) {
    db.exec(`ALTER TABLE vastu_rules_entries ADD COLUMN is_verified INTEGER NOT NULL DEFAULT 1`);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS palmistry_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_key TEXT NOT NULL UNIQUE,
      brand_group_id INTEGER NOT NULL,
      language TEXT NOT NULL CHECK(language IN ('en', 'hi')),
      pillar TEXT NOT NULL CHECK(pillar IN ('lines', 'mounts', 'marks', 'digits', 'shapes_nails', 'dual_combos')),
      category TEXT NOT NULL,
      sub_topic TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      palm_feature_key TEXT NOT NULL,
      target_mount_key TEXT,
      mark_key TEXT,
      hand_side TEXT NOT NULL DEFAULT 'right' CHECK(hand_side IN ('right', 'left', 'dual')),
      zoom_mode TEXT NOT NULL DEFAULT 'full' CHECK(zoom_mode IN ('full', 'closeup')),
      where_to_look TEXT NOT NULL DEFAULT '',
      meaning TEXT NOT NULL DEFAULT '',
      variation_note TEXT NOT NULL DEFAULT '',
      dominant_check TEXT NOT NULL DEFAULT '',
      takeaway TEXT NOT NULL DEFAULT '',
      caution TEXT NOT NULL DEFAULT '',
      short_caption TEXT NOT NULL DEFAULT '',
      hashtags TEXT NOT NULL DEFAULT '',
      cooldown_days INTEGER NOT NULL DEFAULT 45,
      last_used_at TEXT,
      is_verified INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_palmistry_brand_pillar ON palmistry_entries(brand_group_id, pillar, language, is_active);
    CREATE INDEX IF NOT EXISTS idx_palmistry_feature ON palmistry_entries(palm_feature_key, is_active);
  `);

  // Non-destructive column additions on phrases & uniqueness history for 100% per-brand hook isolation
  const phraseCols = (db.prepare('PRAGMA table_info(phrases)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!phraseCols.includes('brand_category_id')) {
    db.exec(`ALTER TABLE phrases ADD COLUMN brand_category_id INTEGER`);
  }
  if (!phraseCols.includes('brand_group_id')) {
    db.exec(`ALTER TABLE phrases ADD COLUMN brand_group_id INTEGER`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_phrases_brand_category ON phrases(brand_category_id, language, is_active)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_phrases_brand_group ON phrases(brand_group_id, language, is_active)`);

  const phraseHistCols = (db.prepare('PRAGMA table_info(phrase_history)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!phraseHistCols.includes('brand_group_id')) {
    db.exec(`ALTER TABLE phrase_history ADD COLUMN brand_group_id INTEGER`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_phrase_history_brand ON phrase_history(brand_group_id, phrase_id, used_at)`);

  const predHistCols = (db.prepare('PRAGMA table_info(prediction_history)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!predHistCols.includes('brand_group_id')) {
    db.exec(`ALTER TABLE prediction_history ADD COLUMN brand_group_id INTEGER`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_prediction_history_brand ON prediction_history(brand_group_id, id DESC)`);

  addColIfMissing('brand_group_id', 'INTEGER');
  addColIfMissing('category_id', 'INTEGER');
  const carouselCols = (db.prepare('PRAGMA table_info(image_carousels)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!carouselCols.includes('brand_group_id')) {
    db.exec(`ALTER TABLE image_carousels ADD COLUMN brand_group_id INTEGER`);
  }
  if (!carouselCols.includes('category_id')) {
    db.exec(`ALTER TABLE image_carousels ADD COLUMN category_id INTEGER`);
  }
  // Idempotent migration for existing DBs whose image_carousels CHECK constraint lacks 'dosh_upay' / 'vastu' / 'palmistry'
  const carouselTableRow = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'image_carousels'`)
    .get() as { sql?: string } | undefined;
  if (carouselTableRow?.sql && (!carouselTableRow.sql.includes("'dosh_upay'") || !carouselTableRow.sql.includes("'vastu'") || !carouselTableRow.sql.includes("'palmistry'"))) {
    const fkWasOn = Number(db.pragma('foreign_keys', { simple: true })) === 1;
    if (fkWasOn) db.pragma('foreign_keys = OFF');
    try {
      const migrateCarouselsTx = db.transaction(() => {
        db.exec(`
          CREATE TABLE image_carousels_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            deck_key TEXT NOT NULL UNIQUE,
            date TEXT NOT NULL,
            location_id TEXT NOT NULL DEFAULT 'ludhiana-in',
            media_type TEXT NOT NULL CHECK(media_type IN ('image', 'carousel')),
            content_type TEXT NOT NULL CHECK(content_type IN ('panchang', 'rashifal', 'numerology', 'knowledge', 'dosh_upay', 'vastu', 'palmistry')),
            sign_or_number TEXT NOT NULL,
            language TEXT NOT NULL CHECK(language IN ('hi', 'en', 'common')),
            format TEXT NOT NULL DEFAULT '4:5',
            template_theme TEXT NOT NULL DEFAULT 'royal_gold',
            title TEXT NOT NULL,
            caption TEXT NOT NULL DEFAULT '',
            hashtags TEXT NOT NULL DEFAULT '',
            slide_count INTEGER NOT NULL DEFAULT 1,
            slides_json TEXT NOT NULL DEFAULT '[]',
            file_paths_json TEXT NOT NULL DEFAULT '[]',
            content_hash TEXT NOT NULL,
            approval_status TEXT NOT NULL DEFAULT 'pending_review' CHECK(approval_status IN ('pending_review', 'approved', 'rejected')),
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            brand_group_id INTEGER,
            category_id INTEGER
          );
          INSERT INTO image_carousels_new (
            id, deck_key, date, location_id, media_type, content_type, sign_or_number, language,
            format, template_theme, title, caption, hashtags, slide_count, slides_json,
            file_paths_json, content_hash, approval_status, created_at, brand_group_id, category_id
          )
          SELECT
            id, deck_key, date, location_id, media_type, content_type, sign_or_number, language,
            format, template_theme, title, caption, hashtags, slide_count, slides_json,
            file_paths_json, content_hash, approval_status, created_at, brand_group_id, category_id
          FROM image_carousels;
          DROP TABLE image_carousels;
          ALTER TABLE image_carousels_new RENAME TO image_carousels;
          CREATE INDEX IF NOT EXISTS idx_carousels_date ON image_carousels(date, content_type, language);
        `);
      });
      migrateCarouselsTx();
    } finally {
      if (fkWasOn) db.pragma('foreign_keys = ON');
    }
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_carousels_brand_group ON image_carousels(brand_group_id, date)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_carousels_category ON image_carousels(category_id, date)`);

  // Phase 1 per-GCP-project YouTube quota tracking
  const ytQuotaCols = (db.prepare('PRAGMA table_info(youtube_quota_usage)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!ytQuotaCols.includes('gcp_project_id')) {
    db.exec(`ALTER TABLE youtube_quota_usage ADD COLUMN gcp_project_id TEXT NOT NULL DEFAULT 'default'`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_yt_quota_project ON youtube_quota_usage(date_utc, gcp_project_id)`);

  // Phase 1 structured execution audit tables (shared across live, dry_run, and 1:1 simulation)
  db.exec(`
    CREATE TABLE IF NOT EXISTS publish_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      correlation_id TEXT NOT NULL,
      run_id TEXT,
      mode TEXT NOT NULL CHECK(mode IN ('live', 'dry_run', 'simulation')),
      queue_id INTEGER,
      job_id TEXT NOT NULL,
      account_id INTEGER,
      account_label TEXT NOT NULL DEFAULT '',
      account_handle TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'video',
      content_type TEXT NOT NULL DEFAULT 'panchang',
      language TEXT NOT NULL DEFAULT 'hi',
      template_id TEXT NOT NULL DEFAULT '',
      deity_key TEXT NOT NULL DEFAULT '',
      content_hash TEXT NOT NULL DEFAULT '',
      similarity_score REAL NOT NULL DEFAULT 0,
      title TEXT NOT NULL DEFAULT '',
      caption_preview TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('RUNNING', 'PUBLISHED', 'SIMULATED_OK', 'SKIPPED', 'RETRYING', 'FAILED', 'POLICY_STOPPED')),
      api_endpoint TEXT NOT NULL DEFAULT '',
      http_method TEXT NOT NULL DEFAULT '',
      http_status INTEGER,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      rate_limit_headers_json TEXT NOT NULL DEFAULT '{}',
      remote_post_id TEXT,
      remote_url TEXT,
      error_class TEXT NOT NULL DEFAULT 'NONE',
      error_code TEXT,
      error_message TEXT,
      retry_number INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS publish_step_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attempt_id INTEGER NOT NULL REFERENCES publish_attempts(id) ON DELETE CASCADE,
      correlation_id TEXT NOT NULL,
      step_name TEXT NOT NULL,
      step_status TEXT NOT NULL CHECK(step_status IN ('ok', 'warn', 'error', 'skipped')),
      message TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_publish_attempts_mode_created ON publish_attempts(mode, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_publish_attempts_platform ON publish_attempts(platform, status);
    CREATE INDEX IF NOT EXISTS idx_publish_attempts_account ON publish_attempts(account_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_publish_attempts_corr ON publish_attempts(correlation_id);
    CREATE INDEX IF NOT EXISTS idx_publish_attempts_run ON publish_attempts(run_id);
    CREATE INDEX IF NOT EXISTS idx_publish_steps_attempt ON publish_step_events(attempt_id, id ASC);
  `);

  // One-time safe migration of any legacy single-account rows into social_account_profiles
  const legacyRows = db.prepare('SELECT * FROM social_accounts').all() as Array<{
    platform: string;
    account_label: string;
    is_enabled: number;
    encrypted_credentials: string;
    masked_hint: string;
    daily_cap: number;
    min_interval_minutes: number;
    default_format: string;
    tos_compliance_ack: number;
    last_verified_at: string | null;
    last_error: string | null;
  }>;
  const insertProfile = db.prepare(`
    INSERT OR IGNORE INTO social_account_profiles (
      profile_key, platform, account_label, encrypted_credentials, masked_hint,
      daily_cap, min_interval_minutes, default_format, is_enabled, tos_compliance_ack,
      last_verified_at, last_error
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const row of legacyRows) {
    insertProfile.run(
      `legacy_${row.platform}`,
      row.platform,
      row.account_label || `${row.platform.toUpperCase()} Main`,
      row.encrypted_credentials,
      row.masked_hint,
      row.daily_cap,
      row.min_interval_minutes,
      row.default_format,
      row.is_enabled,
      row.tos_compliance_ack,
      row.last_verified_at,
      row.last_error
    );
  }
}

export function seedInitialData(db: Database.Database): void {
  // 1. Default Locations (Ludhiana primary default)
  const locCount = db.prepare('SELECT COUNT(*) as c FROM locations').get() as { c: number };
  if (locCount.c === 0) {
    const insertLoc = db.prepare(`
      INSERT INTO locations (id, name, state, country, latitude, longitude, elevation, timezone, is_default)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const locs = [
      ['ludhiana-in', 'Ludhiana', 'Punjab', 'India', 30.900965, 75.857277, 247, 'Asia/Kolkata', 1],
      ['new-delhi-in', 'New Delhi', 'Delhi', 'India', 28.613939, 77.209021, 216, 'Asia/Kolkata', 0],
      ['varanasi-in', 'Varanasi', 'Uttar Pradesh', 'India', 25.317645, 82.973914, 81, 'Asia/Kolkata', 0],
      ['mumbai-in', 'Mumbai', 'Maharashtra', 'India', 19.075984, 72.877656, 14, 'Asia/Kolkata', 0],
      ['jaipur-in', 'Jaipur', 'Rajasthan', 'India', 26.912434, 75.787271, 431, 'Asia/Kolkata', 0],
      ['bengaluru-in', 'Bengaluru', 'Karnataka', 'India', 12.971599, 77.594563, 920, 'Asia/Kolkata', 0],
      ['london-uk', 'London', 'England', 'United Kingdom', 51.507351, -0.127758, 11, 'Europe/London', 0],
      ['new-york-us', 'New York', 'New York', 'United States', 40.712775, -74.005973, 10, 'America/New_York', 0],
    ];
    for (const l of locs) insertLoc.run(...l);
  }

  // 2. Default App Settings
  const insertSetting = db.prepare(`INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)`);
  const defaultSettings: Record<string, unknown> = {
    brand: {
      name: 'Dashamarg',
      website: 'https://dashamarg.com',
      tagline: 'Vedic Astronomy & Daily Content Studio',
      defaultLanguage: 'hi',
      logoAssetId: null,
      watermarkEnabled: false,
      watermarkPosition: 'top_right',
      watermarkOpacity: 0.85,
      watermarkScale: 'medium',
      frameStyle: 'temple_toran',
    },
    astronomy: {
      ayanamsa: 'LAHIRI',
      nodeMode: 'true',
      defaultLocationId: 'ludhiana-in',
      timezone: 'Asia/Kolkata',
    },
    video: {
      defaultFormat: 'vertical',
      defaultTheme: 'Vedic Broadcast Reel',
      defaultAnimation: 'cinematic',
      fps: 30,
      bitrate: '4M',
      slideDurationSec: 4,
      subtitlesEnabled: true,
    },
    videoDesign: {
      defaultTemplateId: 'vedic_broadcast_reel',
      defaultVerticalTemplateId: 'vedic_broadcast_reel',
      defaultAnimationId: 'cinematic',
      currentTemplateId: 'vedic_broadcast_reel',
      currentAnimationId: 'cinematic',
      presenterEnabled: true,
      presenterAssetId: null,
      ctaTagline: 'अपने दिन को सकारात्मक बनाएं... सही जानकारी के साथ!',
      ctaSubscribeLabel: 'SUBSCRIBE',
      ctaSubscribeSub: 'for Daily Horoscope',
      showSubscribeCta: true,
    },
    voice: {
      provider: 'edge_neural_swara',
      mithiVoiceHi: 'vaidehi',
      mithiVoiceEn: 'vaidehi',
      tone: 'energetic_hook',
      language: 'hi',
      speed: 1.15,
      pitch: 0,
      volume: 1.0,
      pronunciationDictionary: {
        'दशमार्ग': 'दशा मार्ग',
        'राहुकाल': 'राहु-काल',
        'अभिजीत': 'अभि-जीत',
        'पंचांग': 'पंचांग',
      },
    },
    automation: {
      enabled: false,
      scheduleTimeLocal: '05:30',
      timezone: 'Asia/Kolkata',
      autoApprove: true,
      autoGenerateVideos: true,
      autoScheduleSocial: false,
      autoExportZip: true,
      retentionDays: 30,
      enabledTypes: ['panchang', 'rashifal', 'numerology', 'captions', 'articles'],
    },
    autopilot: {
      enabled: false,
      emergencyStop: false,
      dryRun: true,
      requireManualApproval: true,
      windowStartIst: '06:00',
      windowEndIst: '20:00',
      generationLeadTimeIst: '05:15',
      autoGenerateVideos: true,
      autoGenerateCarousels: true,
      autoGenerateImages: true,
      enabledLanguages: ['hi', 'en', 'common'],
      enabledContentTypes: ['panchang', 'rashifal', 'numerology', 'knowledge'],
      signMode: 'all12',
      ttsMode: 'hybrid',
      youtubeDailyQuotaLimit: 10000,
    },
    uniqueness: {
      defaultCooldownDays: 14,
      similarityWarnThreshold: 0.45,
      protectApprovedFromOverwrite: true,
    },
    scoringWeights: DEFAULT_SCORING_WEIGHTS,
  };
  for (const [k, v] of Object.entries(defaultSettings)) {
    insertSetting.run(k, JSON.stringify(v));
  }

  // 3. Phrase Bank Seed (non-destructive + normalized-text deduplication so expanded banks apply cleanly without duplicates)
  const existingRows = db
    .prepare('SELECT language, category, text FROM phrases')
    .all() as Array<{ language: string; category: string; text: string }>;
  const normalizeSeedText = (t: string) =>
    t
      .normalize('NFC')
      .toLowerCase()
      .replace(/[।.,!?;:'"()\-–—]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const existingFingerprints = new Set(
    existingRows.map((r) => `${r.language}::${r.category}::${normalizeSeedText(r.text)}`)
  );
  const insertPhrase = db.prepare(`
    INSERT OR IGNORE INTO phrases (phrase_key, language, category, sentiment, planet, house, text, tags, cooldown_days, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const tx = db.transaction(() => {
    for (const p of INITIAL_PHRASE_BANK) {
      const fp = `${p.language}::${p.category}::${normalizeSeedText(p.text)}`;
      if (existingFingerprints.has(fp)) continue;
      existingFingerprints.add(fp);
      insertPhrase.run(
        p.phraseKey,
        p.language,
        p.category,
        p.sentiment,
        p.planet,
        p.house,
        p.text,
        JSON.stringify(p.tags),
        p.cooldownDays
      );
    }
  });
  tx();

  // 4. Curated Deterministic Knowledge Library Seed
  const insertKnowledge = db.prepare(`
    INSERT OR IGNORE INTO knowledge_entries (
      entry_key, topic_category, language, title, subtitle, slides_json, caption, hashtags_json, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const kTx = db.transaction(() => {
    for (const k of INITIAL_KNOWLEDGE_LIBRARY) {
      insertKnowledge.run(
        k.entryKey,
        k.topicCategory,
        k.language,
        k.title,
        k.subtitle,
        JSON.stringify(k.slides),
        k.caption,
        JSON.stringify(k.hashtags)
      );
    }
  });
  kTx();

  // 5. One-time idempotent starter seed for Exclusive Content Categories:
  //    - 4 categories: Rashifal, Panchang, Numerology, Knowledge
  //    - Assign all 248 Rashifal hooks (category = 'reel_hook_3rashi') to Rashifal
  //    - Copy all 72 existing designs to Panchang and Numerology ONLY (leaving Rashifal & Knowledge at 0)
  const catSeedMarker = db.prepare(`SELECT value FROM app_settings WHERE key = 'starter_categories_seeded_v1'`).get();
  if (!catSeedMarker) {
    const seedCatTx = db.transaction(() => {
      const insertCat = db.prepare(`
        INSERT OR IGNORE INTO content_categories (slug, name, content_source, description, is_active)
        VALUES (?, ?, ?, ?, 1)
      `);
      insertCat.run('rashifal', 'Rashifal', 'rashifal', 'Daily zodiac forecasts, videos, carousels, images, and 3-Rashi hooks.');
      insertCat.run('panchang', 'Panchang', 'panchang', 'Daily Vedic Panchang, Tithi, Nakshatra, Rahu Kaal, and sunrise timings.');
      insertCat.run('numerology', 'Numerology', 'numerology', 'Daily Mulank predictions, lucky numbers, colors, and remedies.');
      insertCat.run('knowledge', 'Knowledge', 'knowledge', 'Educational Vedic astrology guides, myths, and planet facts.');

      const rashifalCat = db.prepare(`SELECT id FROM content_categories WHERE slug = 'rashifal'`).get() as { id: number } | undefined;
      const panchangCat = db.prepare(`SELECT id FROM content_categories WHERE slug = 'panchang'`).get() as { id: number } | undefined;
      const numerologyCat = db.prepare(`SELECT id FROM content_categories WHERE slug = 'numerology'`).get() as { id: number } | undefined;

      if (rashifalCat) {
        db.prepare(
          `UPDATE phrases
           SET brand_category_id = ?
           WHERE category = 'reel_hook_3rashi' AND brand_category_id IS NULL`
        ).run(rashifalCat.id);
      }

      const insertDesign = db.prepare(`
        INSERT OR IGNORE INTO category_designs (design_key, category_id, template_id, display_name, deity_key, is_light_theme, is_active)
        VALUES (?, ?, ?, ?, ?, ?, 1)
      `);

      const baseStarterTemplates = TEMPLATE_LIST.filter((tpl) => !isBrandExpansionTemplateId(tpl.id));

      if (panchangCat) {
        for (const tpl of baseStarterTemplates) {
          insertDesign.run(
            `panchang:${tpl.id}`,
            panchangCat.id,
            tpl.id,
            `${tpl.name} (Panchang)`,
            tpl.deityKey,
            tpl.colors.isLightTheme ? 1 : 0
          );
        }
      }

      if (numerologyCat) {
        for (const tpl of baseStarterTemplates) {
          insertDesign.run(
            `numerology:${tpl.id}`,
            numerologyCat.id,
            tpl.id,
            `${tpl.name} (Numerology)`,
            tpl.deityKey,
            tpl.colors.isLightTheme ? 1 : 0
          );
        }
      }

      db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('starter_categories_seeded_v1', ?)`).run(
        JSON.stringify({ seededAt: new Date().toISOString() })
      );
    });
    seedCatTx();
  }

  // 6. Assign all existing opening hooks (`category = 'hook'`) to Panchang and Rashifal-scoped copies to Rashifal,
  //    keeping all 248 `reel_hook_3rashi` hooks assigned exclusively to Rashifal (0 unassigned hooks remaining).
  const hooksSeedMarker = db.prepare(`SELECT value FROM app_settings WHERE key = 'starter_hooks_rashifal_panchang_v1'`).get();
  if (!hooksSeedMarker) {
    const seedHooksTx = db.transaction(() => {
      const rashifalCat = db.prepare(`SELECT id FROM content_categories WHERE slug = 'rashifal'`).get() as { id: number } | undefined;
      const panchangCat = db.prepare(`SELECT id FROM content_categories WHERE slug = 'panchang'`).get() as { id: number } | undefined;

      if (rashifalCat) {
        db.prepare(
          `UPDATE phrases
           SET brand_category_id = ?
           WHERE category = 'reel_hook_3rashi' AND brand_category_id IS NULL`
        ).run(rashifalCat.id);
      }

      if (panchangCat) {
        db.prepare(
          `UPDATE phrases
           SET brand_category_id = ?
           WHERE category = 'hook' AND brand_category_id IS NULL`
        ).run(panchangCat.id);
      }

      if (rashifalCat && panchangCat) {
        const panchangHooks = db
          .prepare(
            `SELECT phrase_key, language, sentiment, planet, house, text, tags, cooldown_days, is_active
             FROM phrases
             WHERE category = 'hook' AND brand_category_id = ? AND phrase_key NOT LIKE 'RASHIFAL_%'`
          )
          .all(panchangCat.id) as Array<{
          phrase_key: string;
          language: string;
          sentiment: string;
          planet: string | null;
          house: number | null;
          text: string;
          tags: string;
          cooldown_days: number;
          is_active: number;
        }>;

        const insertRashifalHook = db.prepare(`
          INSERT OR IGNORE INTO phrases (
            phrase_key, language, category, sentiment, planet, house, text, tags, cooldown_days, brand_category_id, is_active
          ) VALUES (?, ?, 'hook', ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const h of panchangHooks) {
          insertRashifalHook.run(
            `RASHIFAL_${h.phrase_key}`,
            h.language,
            h.sentiment,
            h.planet,
            h.house,
            h.text,
            h.tags,
            h.cooldown_days,
            rashifalCat.id,
            h.is_active
          );
        }
      }

      db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('starter_hooks_rashifal_panchang_v1', ?)`).run(
        JSON.stringify({ seededAt: new Date().toISOString() })
      );
    });
    seedHooksTx();
  }

  // 7. Brand groups + expansion packs are seeded via async ensureAllBrandsAndExpansionSeeded(appDb).

  // 8. One-time alignment: update stale saved video.fps=30 default to 24 fps to match engine default.
  const fpsMigrated = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'video_fps_24_migrated_v1'`)
    .get();
  if (!fpsMigrated) {
    const videoRow = db.prepare(`SELECT value FROM app_settings WHERE key = 'video'`).get() as
      | { value: string }
      | undefined;
    if (videoRow) {
      try {
        const parsed = JSON.parse(videoRow.value) as Record<string, unknown>;
        if (parsed.fps === 30) {
          parsed.fps = 24;
          db.prepare(`UPDATE app_settings SET value = ? WHERE key = 'video'`).run(
            JSON.stringify(parsed)
          );
        }
      } catch {
        // Leave malformed settings untouched.
      }
    }
    db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('video_fps_24_migrated_v1', ?)`).run(
      JSON.stringify({ migratedAt: new Date().toISOString(), fps: 24 })
    );
  }
}

export async function ensureAllBrandsAndExpansionSeeded(appDb: AppDb): Promise<void> {
  await ensureRashifalBrandAndBaseDesigns(appDb);
  await ensurePanchangBrandAndBaseDesigns(appDb);
  await ensureNumerologyBrandAndBaseDesigns(appDb);
  await ensureDoshUpayBrandAndBaseDesigns(appDb);
  await ensureVastuBrandAndBaseDesigns(appDb);
  await ensurePalmistryBrandAndBaseDesigns(appDb);
  await seedBrandExpansionPacks(appDb);
}
