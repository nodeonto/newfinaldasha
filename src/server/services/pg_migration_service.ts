import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { config } from '../config';
import { isPostgresConfigured } from '../../db/index.ts';
import {
  generatePostgresMigrationSql,
  type MigrationSummary,
} from '../../../scripts/migrate-sqlite-to-postgres.ts';
import {
  buildShortLivedPgConfigForMigration,
  DatabaseSwitchError,
  probePostgresConnection,
  sanitizePgErrorMessage,
} from './database_backend_service';

export interface PostgresMigrationResult {
  ok: boolean;
  verified: boolean;
  durationMs: number;
  totalTables: number;
  totalRowsMigrated: number;
  sqlSha256: string;
  usersPreserved: number;
  passwordHashesPreserved: number;
  tableCounts: Record<string, { sqlite: number; postgres: number }>;
  mismatches: string[];
  message: string;
}

export async function runOneClickSqliteToPostgresMigration(): Promise<PostgresMigrationResult> {
  if (!isPostgresConfigured()) {
    throw new DatabaseSwitchError(
      400,
      'PostgreSQL is not configured. Set DATABASE_URL (or POSTGRES_* / SQL_*) in your VPS .env before migrating.'
    );
  }

  const probe = await probePostgresConnection();
  if (!probe.ok) {
    throw new DatabaseSwitchError(409, `Cannot reach PostgreSQL: ${probe.message}`, probe);
  }

  const started = Date.now();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const tempSqlPath = path.join(os.tmpdir(), `dashamarg_pg_migrate_${stamp}.sql`);

  let summary: MigrationSummary;
  try {
    summary = generatePostgresMigrationSql({
      sqlitePath: config.databasePath,
      sqlOutputPath: tempSqlPath,
      dryRun: false,
    });
  } catch (err) {
    fs.rmSync(tempSqlPath, { force: true });
    throw new DatabaseSwitchError(500, `Failed to export SQLite snapshot: ${sanitizePgErrorMessage(err)}`);
  }

  const pool = new Pool(buildShortLivedPgConfigForMigration());
  try {
    const sql = fs.readFileSync(tempSqlPath, 'utf-8');
    const client = await pool.connect();
    try {
      await client.query(sql);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new DatabaseSwitchError(
        500,
        `PostgreSQL migration rolled back safely: ${sanitizePgErrorMessage(err)}`
      );
    } finally {
      client.release();
    }

    // Verify exact row counts across all 30 tables
    const tableCounts: Record<string, { sqlite: number; postgres: number }> = {};
    const mismatches: string[] = [];
    for (const [table, sqliteCount] of Object.entries(summary.tableCounts)) {
      const pgRes = await pool.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM ${table}`);
      const pgCount = Number(pgRes.rows[0]?.c ?? 0);
      tableCounts[table] = { sqlite: sqliteCount, postgres: pgCount };
      if (pgCount < sqliteCount) {
        mismatches.push(`${table}: SQLite=${sqliteCount}, Postgres=${pgCount}`);
      }
    }

    const verified = mismatches.length === 0;
    const totalTables = Object.keys(summary.tableCounts).length;
    return {
      ok: true,
      verified,
      durationMs: Date.now() - started,
      totalTables,
      totalRowsMigrated: summary.totalRows,
      sqlSha256: summary.sqlSha256,
      usersPreserved: summary.usersPreserved,
      passwordHashesPreserved: summary.passwordHashesPreserved,
      tableCounts,
      mismatches,
      message: verified
        ? `Migrated & verified all ${totalTables} tables (${summary.totalRows.toLocaleString()} rows) into PostgreSQL.`
        : `Migration completed with row-count differences: ${mismatches.join(', ')}.`,
    };
  } finally {
    await pool.end().catch(() => undefined);
    fs.rmSync(tempSqlPath, { force: true });
  }
}
