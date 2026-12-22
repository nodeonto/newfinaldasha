import type Database from 'better-sqlite3';
import {
  BrandExpansionSlug,
  getBrandExpansionTemplateIdsBySlug,
  isBrandExpansionTemplateId,
} from '../../shared/brandDesignExpansion';
import { KEPT_LORD_KEY_SET } from '../../shared/templateRotation';
import { TEMPLATE_LIST } from '../../shared/videoDesignSystem';
import { buildAllBrandExpansionHooks } from './brandExpansionHooks';
import { buildDoshUpayCatalog } from './doshUpayCatalog';
import { buildDoshUpayHooks } from './doshUpayHooks';
import { buildVastuCatalog } from './vastuCatalog';
import { buildVastuHooks } from './vastuHooks';
import { buildPalmistryCatalog } from './palmistryCatalog';
import { buildPalmistryHooks } from './palmistryHooks';

function ensureCategoryAndLinkBrand(
  db: Database.Database,
  slug: string,
  name: string,
  description: string,
  brandId: number
): number | null {
  db.prepare(
    `INSERT OR IGNORE INTO content_categories (slug, name, content_source, description, is_active)
     VALUES (?, ?, ?, ?, 1)`
  ).run(slug, name, slug, description);

  const catRow = db
    .prepare(`SELECT id, assigned_brand_id FROM content_categories WHERE slug = ? LIMIT 1`)
    .get(slug) as { id: number; assigned_brand_id: number | null } | undefined;

  if (!catRow) return null;

  if (catRow.assigned_brand_id === null || catRow.assigned_brand_id === brandId) {
    db.prepare(`UPDATE content_categories SET assigned_brand_id = ?, updated_at = datetime('now') WHERE id = ?`).run(
      brandId,
      catRow.id
    );
    db.prepare(`UPDATE brand_groups SET category_id = ?, updated_at = datetime('now') WHERE id = ? AND category_id IS NULL`).run(
      catRow.id,
      brandId
    );
  }
  return catRow.id;
}

function seedBase72Templates(db: Database.Database, brandId: number, brandName: string): void {
  const existsPair = db.prepare(
    `SELECT design_key FROM brand_designs WHERE brand_group_id = ? AND template_id = ? LIMIT 1`
  );
  const insertBase = db.prepare(
    `INSERT OR IGNORE INTO brand_designs (
      design_key, brand_group_id, template_id, display_name, deity_key, is_light_theme, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, 1)`
  );
  const baseTemplates = TEMPLATE_LIST.filter(
    (t) => KEPT_LORD_KEY_SET.has(t.deityKey) && !isBrandExpansionTemplateId(t.id)
  );
  const tx = db.transaction(() => {
    for (const tpl of baseTemplates) {
      if (existsPair.get(brandId, tpl.id)) continue;
      insertBase.run(
        `b${brandId}:${tpl.id}`,
        brandId,
        tpl.id,
        `${tpl.name} (${brandName})`,
        tpl.deityKey,
        tpl.colors.isLightTheme ? 1 : 0
      );
    }
  });
  tx();
}

export function ensureRashifalBrandAndBaseDesigns(db: Database.Database): number {
  const existingBrand = db
    .prepare(
      `SELECT id FROM brand_groups WHERE group_key = 'brand_rashifal' OR LOWER(name) = 'rashifal' OR content_types_json = '["rashifal"]' LIMIT 1`
    )
    .get() as { id: number } | undefined;

  let brandId = existingBrand?.id;
  if (!brandId) {
    db.prepare(
      `INSERT OR IGNORE INTO content_categories (slug, name, content_source, description, is_active)
       VALUES ('rashifal', 'Rashifal', 'rashifal', 'Daily zodiac forecasts, videos, carousels, images, and 3-Rashi hooks.', 1)`
    ).run();
    const catRow = db
      .prepare(`SELECT id FROM content_categories WHERE slug = 'rashifal' LIMIT 1`)
      .get() as { id: number } | undefined;

    const info = db
      .prepare(
        `INSERT INTO brand_groups (
          group_key, name, language_scope, content_types_json, sign_mode, video_format,
          voice_provider, include_videos, include_carousels, include_images, is_enabled,
          notes, category_id, auto_generate_enabled, auto_post_enabled,
          brand_wordmark, handle_label, website_label, cta_tagline, cta_subscribe_label,
          cta_subscribe_sub, hashtag_base, rotation_pool, rotation_lord_key,
          avoid_same_day_repeats, avoid_prev_day_streak
        ) VALUES (
          'brand_rashifal', 'Rashifal', 'common', '["rashifal"]', 'triple4', 'vertical',
          'edge_neural_swara', 1, 1, 1, 1,
          'Daily 12 Rashi Forecasts & 3-Rashi Reel Broadcasts.', ?, 0, 0,
          'Rashifal', '@rashifal', 'rashifal.com', 'दैनिक सटीक राशिफल · 12 राशियां', 'FOLLOW',
          'Daily Rashifal', '#Rashifal', 'all', 'all', 1, 1
        )`
      )
      .run(catRow?.id ?? null);
    brandId = Number(info.lastInsertRowid);
  }

  ensureCategoryAndLinkBrand(
    db,
    'rashifal',
    'Rashifal',
    'Daily zodiac forecasts, videos, carousels, images, and 3-Rashi hooks.',
    brandId
  );
  seedBase72Templates(db, brandId, 'Rashifal');

  return brandId;
}

export function ensurePanchangBrandAndBaseDesigns(db: Database.Database): number {
  const existingBrand = db
    .prepare(
      `SELECT id FROM brand_groups WHERE group_key = 'brand_panchang' OR LOWER(name) = 'panchang' OR content_types_json = '["panchang"]' LIMIT 1`
    )
    .get() as { id: number } | undefined;

  let brandId = existingBrand?.id;
  if (!brandId) {
    db.prepare(
      `INSERT OR IGNORE INTO content_categories (slug, name, content_source, description, is_active)
       VALUES ('panchang', 'Panchang', 'panchang', 'Daily Vedic Panchang, Tithi, Nakshatra, Rahu Kaal, and sunrise timings.', 1)`
    ).run();
    const catRow = db
      .prepare(`SELECT id FROM content_categories WHERE slug = 'panchang' LIMIT 1`)
      .get() as { id: number } | undefined;

    const info = db
      .prepare(
        `INSERT INTO brand_groups (
          group_key, name, language_scope, content_types_json, sign_mode, video_format,
          voice_provider, include_videos, include_carousels, include_images, is_enabled,
          notes, category_id, auto_generate_enabled, auto_post_enabled,
          brand_wordmark, handle_label, website_label, cta_tagline, cta_subscribe_label,
          cta_subscribe_sub, hashtag_base, rotation_pool, rotation_lord_key,
          avoid_same_day_repeats, avoid_prev_day_streak
        ) VALUES (
          'brand_panchang', 'Panchang', 'common', '["panchang"]', 'none', 'vertical',
          'edge_neural_swara', 1, 1, 1, 1,
          'City-Exact Daily Vedic Panchang, Tithi, Nakshatra, and Shubh Muhurat.', ?, 0, 0,
          'Panchang', '@panchang', 'panchang.com', 'दैनिक वैदिक पंचांग · शुभ मुहूर्त', 'FOLLOW',
          'Daily Panchang', '#Panchang', 'all', 'all', 1, 1
        )`
      )
      .run(catRow?.id ?? null);
    brandId = Number(info.lastInsertRowid);
  }

  ensureCategoryAndLinkBrand(
    db,
    'panchang',
    'Panchang',
    'Daily Vedic Panchang, Tithi, Nakshatra, Rahu Kaal, and sunrise timings.',
    brandId
  );
  seedBase72Templates(db, brandId, 'Panchang');

  return brandId;
}

export function ensureNumerologyBrandAndBaseDesigns(db: Database.Database): number {
  const existingBrand = db
    .prepare(
      `SELECT id FROM brand_groups WHERE group_key = 'brand_numerology' OR LOWER(name) = 'numerology' OR content_types_json = '["numerology"]' LIMIT 1`
    )
    .get() as { id: number } | undefined;

  let brandId = existingBrand?.id;
  if (!brandId) {
    db.prepare(
      `INSERT OR IGNORE INTO content_categories (slug, name, content_source, description, is_active)
       VALUES ('numerology', 'Numerology', 'numerology', 'Daily Mulank predictions, lucky numbers, colors, and remedies.', 1)`
    ).run();
    const catRow = db
      .prepare(`SELECT id FROM content_categories WHERE slug = 'numerology' LIMIT 1`)
      .get() as { id: number } | undefined;

    const info = db
      .prepare(
        `INSERT INTO brand_groups (
          group_key, name, language_scope, content_types_json, sign_mode, video_format,
          voice_provider, include_videos, include_carousels, include_images, is_enabled,
          notes, category_id, auto_generate_enabled, auto_post_enabled,
          brand_wordmark, handle_label, website_label, cta_tagline, cta_subscribe_label,
          cta_subscribe_sub, hashtag_base, rotation_pool, rotation_lord_key,
          avoid_same_day_repeats, avoid_prev_day_streak
        ) VALUES (
          'brand_numerology', 'Numerology', 'common', '["numerology"]', 'none', 'vertical',
          'edge_neural_swara', 1, 1, 1, 1,
          'Vedic Numerology Mulank 1 to 9 Daily Guidance & Planetary Harmonies.', ?, 0, 0,
          'Numerology', '@numerology', 'numerology.com', 'दैनिक अंक ज्योतिष · मूलांक 1-9', 'FOLLOW',
          'Daily Numerology', '#Numerology', 'all', 'all', 1, 1
        )`
      )
      .run(catRow?.id ?? null);
    brandId = Number(info.lastInsertRowid);
  }

  ensureCategoryAndLinkBrand(
    db,
    'numerology',
    'Numerology',
    'Daily Mulank predictions, lucky numbers, colors, and remedies.',
    brandId
  );
  seedBase72Templates(db, brandId, 'Numerology');

  return brandId;
}

export function ensureDoshUpayBrandAndBaseDesigns(db: Database.Database): number {
  const existingBrand = db
    .prepare(
      `SELECT id FROM brand_groups WHERE group_key = 'brand_dosh_upay' OR LOWER(name) = 'dosh & upay' LIMIT 1`
    )
    .get() as { id: number } | undefined;

  let brandId = existingBrand?.id;
  if (!brandId) {
    db.prepare(
      `INSERT OR IGNORE INTO content_categories (slug, name, content_source, description, is_active)
       VALUES ('dosh_upay', 'Dosh & Upay', 'dosh_upay', 'Astrology & Numerology Dosh analysis and calm Vedic remedies (zero Vastu).', 1)`
    ).run();
    const catRow = db
      .prepare(`SELECT id FROM content_categories WHERE slug = 'dosh_upay' LIMIT 1`)
      .get() as { id: number } | undefined;

    const info = db
      .prepare(
        `INSERT INTO brand_groups (
          group_key, name, language_scope, content_types_json, sign_mode, video_format,
          voice_provider, include_videos, include_carousels, include_images, is_enabled,
          notes, category_id, auto_generate_enabled, auto_post_enabled,
          brand_wordmark, handle_label, website_label, cta_tagline, cta_subscribe_label,
          cta_subscribe_sub, hashtag_base, rotation_pool, rotation_lord_key,
          avoid_same_day_repeats, avoid_prev_day_streak
        ) VALUES (
          'brand_dosh_upay', 'Dosh & Upay', 'common', '["dosh_upay"]', 'none', 'vertical',
          'edge_neural_swara', 1, 1, 1, 1,
          'Strictly Astrology & Numerology Dosh and Vedic Remedies (zero Vastu).', ?, 0, 0,
          'Dosh & Upay', '@doshupay', 'doshupay.com', 'सही समझ · शांत वैदिक समाधान', 'FOLLOW',
          'Daily Dosh & Upay', '#DoshUpay', 'all', 'all', 1, 1
        )`
      )
      .run(catRow?.id ?? null);
    brandId = Number(info.lastInsertRowid);
  }

  ensureCategoryAndLinkBrand(
    db,
    'dosh_upay',
    'Dosh & Upay',
    'Astrology & Numerology Dosh analysis and calm Vedic remedies (zero Vastu).',
    brandId
  );
  seedBase72Templates(db, brandId, 'Dosh & Upay');

  return brandId;
}

export function ensureVastuBrandAndBaseDesigns(db: Database.Database): number {
  const existingBrand = db
    .prepare(
      `SELECT id FROM brand_groups WHERE group_key = 'brand_vastu' OR LOWER(name) = 'vastu & daily life rules' LIMIT 1`
    )
    .get() as { id: number } | undefined;

  let brandId = existingBrand?.id;
  if (!brandId) {
    db.prepare(
      `INSERT OR IGNORE INTO content_categories (slug, name, content_source, description, is_active)
       VALUES ('vastu', 'Vastu & Daily Life Rules', 'vastu', 'Vastu Shastra zones, room placements, zero-demolition fixes, and daily habits (zero Astrology/Numerology).', 1)`
    ).run();
    const catRow = db
      .prepare(`SELECT id FROM content_categories WHERE slug = 'vastu' LIMIT 1`)
      .get() as { id: number } | undefined;

    const info = db
      .prepare(
        `INSERT INTO brand_groups (
          group_key, name, language_scope, content_types_json, sign_mode, video_format,
          voice_provider, include_videos, include_carousels, include_images, is_enabled,
          notes, category_id, auto_generate_enabled, auto_post_enabled,
          brand_wordmark, handle_label, website_label, cta_tagline, cta_subscribe_label,
          cta_subscribe_sub, hashtag_base, rotation_pool, rotation_lord_key,
          avoid_same_day_repeats, avoid_prev_day_streak
        ) VALUES (
          'brand_vastu', 'Vastu & Daily Life Rules', 'common', '["vastu"]', 'none', 'vertical',
          'edge_neural_swara', 1, 1, 1, 1,
          'Strictly Vastu Shastra & Daily Life Rules (zero Astrology/Numerology). Rental-friendly zero-demolition fixes prioritized.', ?, 0, 0,
          'Vastu & Rules', '@vasturules', 'vasturules.com', 'संतुलित घर · शांत ऊर्जा', 'FOLLOW',
          'Daily Vastu Rules', '#VastuRules', 'all', 'all', 1, 1
        )`
      )
      .run(catRow?.id ?? null);
    brandId = Number(info.lastInsertRowid);
  }

  ensureCategoryAndLinkBrand(
    db,
    'vastu',
    'Vastu & Daily Life Rules',
    'Vastu Shastra zones, room placements, zero-demolition fixes, and daily habits (zero Astrology/Numerology).',
    brandId
  );
  seedBase72Templates(db, brandId, 'Vastu & Daily Life Rules');

  return brandId;
}

export function ensurePalmistryBrandAndBaseDesigns(db: Database.Database): number {
  const existingBrand = db
    .prepare(
      `SELECT id FROM brand_groups WHERE group_key = 'brand_palmistry' OR LOWER(name) = 'palmistry & hand secrets' LIMIT 1`
    )
    .get() as { id: number } | undefined;

  let brandId = existingBrand?.id;
  if (!brandId) {
    db.prepare(
      `INSERT OR IGNORE INTO content_categories (slug, name, content_source, description, is_active)
       VALUES ('palmistry', 'Palmistry & Hand Secrets', 'palmistry', 'Classical Samudrika Shastra palm lines, mounts, rare marks, fingers, nails, and left/right hand guides with calibrated overlays.', 1)`
    ).run();
    const catRow = db
      .prepare(`SELECT id FROM content_categories WHERE slug = 'palmistry' LIMIT 1`)
      .get() as { id: number } | undefined;

    const info = db
      .prepare(
        `INSERT INTO brand_groups (
          group_key, name, language_scope, content_types_json, sign_mode, video_format,
          voice_provider, include_videos, include_carousels, include_images, is_enabled,
          notes, category_id, auto_generate_enabled, auto_post_enabled,
          brand_wordmark, handle_label, website_label, cta_tagline, cta_subscribe_label,
          cta_subscribe_sub, hashtag_base, rotation_pool, rotation_lord_key,
          avoid_same_day_repeats, avoid_prev_day_streak
        ) VALUES (
          'brand_palmistry', 'Palmistry & Hand Secrets', 'common', '["palmistry"]', 'none', 'vertical',
          'edge_neural_swara', 1, 1, 1, 1,
          'Classical Samudrika Shastra Palmistry with single calibrated master palm & deterministic SVG vector overlays.', ?, 0, 0,
          'Hand Secrets', '@handsecrets', 'handsecrets.com', 'हस्तरेखा · स्पष्ट सामुद्रिक ज्ञान', 'FOLLOW',
          'Daily Hand Secrets', '#HandSecrets', 'all', 'all', 1, 1
        )`
      )
      .run(catRow?.id ?? null);
    brandId = Number(info.lastInsertRowid);
  }

  ensureCategoryAndLinkBrand(
    db,
    'palmistry',
    'Palmistry & Hand Secrets',
    'Classical Samudrika Shastra palm lines, mounts, rare marks, fingers, nails, and left/right hand guides with calibrated overlays.',
    brandId
  );

  return brandId;
}

export function resolveBrandExpansionSlug(
  brandName?: string | null,
  contentTypesJson?: string | null
): BrandExpansionSlug | null {
  const nameLower = (brandName || '').trim().toLowerCase();
  if (nameLower.includes('rashifal')) return 'rashifal';
  if (nameLower.includes('panchang')) return 'panchang';
  if (nameLower.includes('numerology')) return 'numerology';
  if (nameLower.includes('dosh') || nameLower.includes('upay')) return 'dosh_upay';
  if (nameLower.includes('vastu')) return 'vastu';
  if (nameLower.includes('palmistry') || nameLower.includes('hand secret')) return 'palmistry';

  if (contentTypesJson) {
    try {
      const types = JSON.parse(contentTypesJson) as unknown;
      if (Array.isArray(types)) {
        const lower = types.map((t) => String(t).toLowerCase());
        if (lower.length === 1) {
          if (lower[0] === 'rashifal') return 'rashifal';
          if (lower[0] === 'panchang') return 'panchang';
          if (lower[0] === 'numerology') return 'numerology';
          if (lower[0] === 'dosh_upay') return 'dosh_upay';
          if (lower[0] === 'vastu') return 'vastu';
          if (lower[0] === 'palmistry') return 'palmistry';
        }
      }
    } catch {
      // Ignore malformed JSON; return null safely.
    }
  }
  return null;
}

/**
 * Idempotently seeds the 300 brand-exclusive designs, bilingual hooks, and domain catalogs
 * (1,500 Dosh & Upay entries + 2,000 hooks for Dosh & Upay; 1,520 Vastu entries + 2,000 hooks for Vastu;
 * 600 hooks each for Rashifal/Panchang/Numerology).
 *
 * Safe to call on every server boot (zero duplicates, zero cross-brand leakage).
 */
export function seedBrandExpansionPacks(
  db: Database.Database,
  options?: { brandGroupId?: number; reactivateExisting?: boolean }
): { designsInserted: number; hooksInserted: number; entriesInserted: number; brandsProcessed: number } {
  const rows = options?.brandGroupId
    ? (db
        .prepare(
          `SELECT id, name, content_types_json FROM brand_groups WHERE id = ?`
        )
        .all(options.brandGroupId) as Array<{
        id: number;
        name: string;
        content_types_json: string | null;
      }>)
    : (db
        .prepare(`SELECT id, name, content_types_json FROM brand_groups ORDER BY id`)
        .all() as Array<{
        id: number;
        name: string;
        content_types_json: string | null;
      }>);

  if (rows.length === 0) {
    return { designsInserted: 0, hooksInserted: 0, entriesInserted: 0, brandsProcessed: 0 };
  }

  const templateMap = new Map<string, (typeof TEMPLATE_LIST)[number]>(
    TEMPLATE_LIST.map((t) => [t.id, t])
  );
  const allHooks = buildAllBrandExpansionHooks();

  const insertDesignIgnore = db.prepare(`
    INSERT OR IGNORE INTO brand_designs (
      design_key, brand_group_id, template_id, display_name, deity_key, is_light_theme, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, 1)
  `);
  const insertDesignRestore = db.prepare(`
    INSERT INTO brand_designs (
      design_key, brand_group_id, template_id, display_name, deity_key, is_light_theme, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(design_key) DO UPDATE SET is_active = 1, updated_at = datetime('now')
  `);

  const existsDesignByPair = db.prepare(`
    SELECT design_key FROM brand_designs WHERE brand_group_id = ? AND template_id = ? LIMIT 1
  `);

  const insertHookIgnore = db.prepare(`
    INSERT OR IGNORE INTO phrases (
      phrase_key, language, category, sentiment, planet, house, text, tags, cooldown_days, brand_group_id, is_active
    ) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, 1)
  `);

  const updateHookTags = db.prepare(`
    UPDATE phrases SET tags = ? WHERE phrase_key = ? AND brand_group_id = ?
  `);

  const insertDoshEntryIgnore = db.prepare(`
    INSERT OR IGNORE INTO dosh_upay_entries (
      entry_key, brand_group_id, discipline, category, sub_topic, severity_label, planet_or_number,
      name_hi, name_en, summary_hi, summary_en, symptom_hi, symptom_en,
      remedy_1_hi, remedy_1_en, remedy_2_hi, remedy_2_en,
      mantra_hi, mantra_en, best_day_hi, best_day_en, caution_hi, caution_en,
      tags_json, cooldown_days, is_verified, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);

  const upsertDoshEntryV2 = db.prepare(`
    INSERT INTO dosh_upay_entries (
      entry_key, brand_group_id, discipline, category, sub_topic, severity_label, planet_or_number,
      name_hi, name_en, summary_hi, summary_en, symptom_hi, symptom_en,
      remedy_1_hi, remedy_1_en, remedy_2_hi, remedy_2_en,
      mantra_hi, mantra_en, best_day_hi, best_day_en, caution_hi, caution_en,
      tags_json, cooldown_days, is_verified, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(entry_key) DO UPDATE SET
      sub_topic = excluded.sub_topic,
      summary_hi = excluded.summary_hi,
      summary_en = excluded.summary_en,
      symptom_hi = excluded.symptom_hi,
      symptom_en = excluded.symptom_en,
      remedy_1_hi = excluded.remedy_1_hi,
      remedy_1_en = excluded.remedy_1_en,
      remedy_2_hi = excluded.remedy_2_hi,
      remedy_2_en = excluded.remedy_2_en,
      mantra_hi = excluded.mantra_hi,
      mantra_en = excluded.mantra_en,
      best_day_hi = excluded.best_day_hi,
      best_day_en = excluded.best_day_en,
      caution_hi = excluded.caution_hi,
      caution_en = excluded.caution_en,
      tags_json = excluded.tags_json,
      is_verified = excluded.is_verified
  `);

  const insertVastuEntryIgnore = db.prepare(`
    INSERT OR IGNORE INTO vastu_rules_entries (
      entry_key, brand_group_id, zone, element, category, sub_topic, rule_type,
      title_hi, title_en, rule_hi, rule_en, why_hi, why_en,
      correction_hi, correction_en, best_direction_hi, best_direction_en,
      avoid_note_hi, avoid_note_en, tags_json, cooldown_days, is_verified, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);

  const upsertVastuEntryV2 = db.prepare(`
    INSERT INTO vastu_rules_entries (
      entry_key, brand_group_id, zone, element, category, sub_topic, rule_type,
      title_hi, title_en, rule_hi, rule_en, why_hi, why_en,
      correction_hi, correction_en, best_direction_hi, best_direction_en,
      avoid_note_hi, avoid_note_en, tags_json, cooldown_days, is_verified, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(entry_key) DO UPDATE SET
      zone = excluded.zone,
      element = excluded.element,
      sub_topic = excluded.sub_topic,
      rule_hi = excluded.rule_hi,
      rule_en = excluded.rule_en,
      why_hi = excluded.why_hi,
      why_en = excluded.why_en,
      correction_hi = excluded.correction_hi,
      correction_en = excluded.correction_en,
      best_direction_hi = excluded.best_direction_hi,
      best_direction_en = excluded.best_direction_en,
      avoid_note_hi = excluded.avoid_note_hi,
      avoid_note_en = excluded.avoid_note_en,
      tags_json = excluded.tags_json,
      is_verified = excluded.is_verified
  `);

  const insertPalmistryEntryIgnore = db.prepare(`
    INSERT OR IGNORE INTO palmistry_entries (
      entry_key, brand_group_id, language, pillar, category, sub_topic, title,
      palm_feature_key, target_mount_key, mark_key, hand_side, zoom_mode,
      where_to_look, meaning, variation_note, dominant_check, takeaway, caution,
      short_caption, hashtags, cooldown_days, is_verified, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)
  `);

  const doshV4Done = Boolean(
    db.prepare(`SELECT value FROM app_settings WHERE key = 'dosh_upay_v4_sanskrit_v1'`).get()
  );
  const vastuV3Done = Boolean(
    db.prepare(`SELECT value FROM app_settings WHERE key = 'vastu_v3_zoning_v1'`).get()
  );
  const vastuDesignNamesDone = Boolean(
    db.prepare(`SELECT value FROM app_settings WHERE key = 'vastu_design_names_v1'`).get()
  );

  let designsInserted = 0;
  let hooksInserted = 0;
  let entriesInserted = 0;
  let brandsProcessed = 0;

  const tx = db.transaction(() => {
    for (const brand of rows) {
      const slug = resolveBrandExpansionSlug(brand.name, brand.content_types_json);
      if (!slug) continue;
      brandsProcessed += 1;

      const templateIds = getBrandExpansionTemplateIdsBySlug(slug);
      for (const tplId of templateIds) {
        const tpl = templateMap.get(tplId);
        if (!tpl) continue;
        const designKey = `b${brand.id}:${tpl.id}`;
        if (options?.reactivateExisting) {
          const prev = db
            .prepare(`SELECT design_key, is_active FROM brand_designs WHERE brand_group_id = ? AND template_id = ? LIMIT 1`)
            .get(brand.id, tpl.id) as { design_key: string; is_active: number } | undefined;
          if (prev) {
            db.prepare(`UPDATE brand_designs SET is_active = 1, updated_at = datetime('now') WHERE design_key = ?`).run(
              prev.design_key
            );
            if (!prev.is_active) designsInserted += 1;
          } else {
            insertDesignRestore.run(
              designKey,
              brand.id,
              tpl.id,
              `${tpl.name} (${brand.name})`,
              tpl.deityKey,
              tpl.colors.isLightTheme ? 1 : 0
            );
            designsInserted += 1;
          }
        } else {
          if (slug === 'vastu' && !vastuDesignNamesDone) {
            db.prepare(
              `UPDATE brand_designs SET display_name = ?, updated_at = datetime('now') WHERE brand_group_id = ? AND template_id = ?`
            ).run(`${tpl.name} (${brand.name})`, brand.id, tpl.id);
          }
          if (existsDesignByPair.get(brand.id, tpl.id)) continue;
          const r = insertDesignIgnore.run(
            designKey,
            brand.id,
            tpl.id,
            `${tpl.name} (${brand.name})`,
            tpl.deityKey,
            tpl.colors.isLightTheme ? 1 : 0
          );
          designsInserted += r.changes;
        }
      }

      if (slug === 'dosh_upay') {
        const doshHooks = buildDoshUpayHooks();
        for (const h of doshHooks) {
          const r = insertHookIgnore.run(
            h.phrase_key,
            h.language,
            h.category,
            h.sentiment,
            h.text,
            JSON.stringify(h.tags),
            h.cooldown_days,
            brand.id
          );
          hooksInserted += r.changes;
          if (!doshV4Done && r.changes === 0) {
            updateHookTags.run(JSON.stringify(h.tags), h.phrase_key, brand.id);
          }
        }
        const doshEntries = buildDoshUpayCatalog();
        const stmt = doshV4Done ? insertDoshEntryIgnore : upsertDoshEntryV2;
        for (const e of doshEntries) {
          const r = stmt.run(
            e.entry_key,
            brand.id,
            e.discipline,
            e.category,
            e.sub_topic,
            e.severity_label,
            e.planet_or_number,
            e.name_hi,
            e.name_en,
            e.summary_hi,
            e.summary_en,
            e.symptom_hi,
            e.symptom_en,
            e.remedy_1_hi,
            e.remedy_1_en,
            e.remedy_2_hi,
            e.remedy_2_en,
            e.mantra_hi,
            e.mantra_en,
            e.best_day_hi,
            e.best_day_en,
            e.caution_hi,
            e.caution_en,
            JSON.stringify(e.tags),
            e.cooldown_days,
            e.is_verified
          );
          entriesInserted += r.changes;
        }
        if (!doshV4Done) {
          db.prepare(
            `INSERT OR REPLACE INTO app_settings (key, value) VALUES ('dosh_upay_v4_sanskrit_v1', ?)`
          ).run(JSON.stringify({ migratedAt: new Date().toISOString() }));
        }
      } else if (slug === 'vastu') {
        if (!vastuDesignNamesDone) {
          db.prepare(
            `INSERT OR REPLACE INTO app_settings (key, value) VALUES ('vastu_design_names_v1', ?)`
          ).run(JSON.stringify({ migratedAt: new Date().toISOString() }));
        }
        const vastuHooks = buildVastuHooks();
        for (const h of vastuHooks) {
          const r = insertHookIgnore.run(
            h.phrase_key,
            h.language,
            h.category,
            h.sentiment,
            h.text,
            JSON.stringify(h.tags),
            h.cooldown_days,
            brand.id
          );
          hooksInserted += r.changes;
        }
        const vastuEntries = buildVastuCatalog();
        const vStmt = vastuV3Done ? insertVastuEntryIgnore : upsertVastuEntryV2;
        for (const e of vastuEntries) {
          const r = vStmt.run(
            e.entry_key,
            brand.id,
            e.zone,
            e.element,
            e.category,
            e.sub_topic,
            e.rule_type,
            e.title_hi,
            e.title_en,
            e.rule_hi,
            e.rule_en,
            e.why_hi,
            e.why_en,
            e.correction_hi,
            e.correction_en,
            e.best_direction_hi,
            e.best_direction_en,
            e.avoid_note_hi,
            e.avoid_note_en,
            JSON.stringify(e.tags),
            e.cooldown_days,
            e.is_verified
          );
          entriesInserted += r.changes;
        }
        if (!vastuV3Done) {
          db.prepare(
            `INSERT OR REPLACE INTO app_settings (key, value) VALUES ('vastu_v3_zoning_v1', ?)`
          ).run(JSON.stringify({ migratedAt: new Date().toISOString() }));
        }
      } else if (slug === 'palmistry') {
        const palmHooks = buildPalmistryHooks();
        for (let i = 0; i < palmHooks.length; i++) {
          const h = palmHooks[i];
          const r = insertHookIgnore.run(
            `pm_hook_${h.language}_${String(i + 1).padStart(4, '0')}`,
            h.language,
            'opening_hook',
            'neutral',
            h.text,
            JSON.stringify([h.tag, h.pillar]),
            45,
            brand.id
          );
          hooksInserted += r.changes;
        }
        const palmEntries = buildPalmistryCatalog();
        for (const e of palmEntries) {
          const r = insertPalmistryEntryIgnore.run(
            e.entry_key,
            brand.id,
            e.language,
            e.pillar,
            e.category,
            e.sub_topic,
            e.title,
            e.palm_feature_key,
            e.target_mount_key,
            e.mark_key,
            e.hand_side,
            e.zoom_mode,
            e.where_to_look,
            e.meaning,
            e.variation_note,
            e.dominant_check,
            e.takeaway,
            e.caution,
            e.short_caption,
            e.hashtags,
            e.cooldown_days
          );
          entriesInserted += r.changes;
        }
      } else {
        const brandHooks = allHooks.filter((h) => h.brandSlug === slug);
        for (const h of brandHooks) {
          const r = insertHookIgnore.run(
            h.phrase_key,
            h.language,
            h.category,
            h.sentiment,
            h.text,
            JSON.stringify(h.tags),
            h.cooldown_days,
            brand.id
          );
          hooksInserted += r.changes;
        }
      }
    }
  });
  tx();

  return { designsInserted, hooksInserted, entriesInserted, brandsProcessed };
}
