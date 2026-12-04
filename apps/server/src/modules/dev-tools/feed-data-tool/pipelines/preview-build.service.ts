// apps/server/src/modules/dev-tools/feed-data-tool/pipelines/preview-build.service.ts
//
// Builds a Data View preview snapshot: every materialized row run through one
// view's rule chain and exclusion filter, plus per-column stats and most
// frequent values, written to the feed_data_view_preview* tables.
//
// The Data View used to do this on every request, in the web server. With a
// large rule set that is minutes of CPU per request (collection 82: 26k rows ×
// 1,789 rules), and it took the whole app down with it. The worker now does it
// once per change of rows, rules or view config, and the Data View reads the
// result with plain SQL.
//
// A view is 0 for the stored rows, -1 for "every rule", or a feed_export.id.
// View 0 stores no rows (feed_materialized_row already holds them), only stats.

import { v4 as uuidv4 } from 'uuid';
import { createHash } from 'crypto';
import { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { argosPool } from '../../../../config/database';
import { transformerExecutorService } from '../transformer-executor.service';
import { feedExportsService } from '../exports.service';
import {
  DATA_VIEW_NUMERIC_VALUE_PATTERN,
  createEvalContext,
  type DataViewColumnStats,
  type DataViewColumnStatsResult,
  type DataViewConfig,
} from '@argos/types';
import { log } from '../../../../utils/log';

/** The stored rows, untransformed. */
export const PREVIEW_VIEW_RAW = 0;

/**
 * Bumped when this file changes what a build produces, so builds made by the
 * previous code are rebuilt rather than served.
 */
const PREVIEW_BUILD_VERSION = 1;

/** Distinct non-empty values a column's stats count before reporting a floor. */
export const DISTINCT_CAP = 2000;

/** Distinct values tallied per column. Past this the tally is a floor. */
const TALLY_CAP = 5000;

/** Most frequent values kept per column for the values panel. */
export const TOP_VALUES_KEPT = 1000;

/** Materialized rows read and transformed per round trip. */
const READ_BATCH = 500;

/** Preview rows written per INSERT, and the byte budget that also ends one. */
const WRITE_BATCH_ROWS = 200;
const WRITE_BATCH_BYTES = 4 * 1024 * 1024;

/**
 * How long a build holds its claim without renewing it. Renewed every read
 * batch, so it only runs out when the worker died mid-build.
 */
const LEASE_SECONDS = 300;

const NUMERIC_RE = new RegExp(DATA_VIEW_NUMERIC_VALUE_PATTERN);

/** Text as the payload holds it. Missing, null and "" are all the empty value. */
const valueText = (raw: unknown): string => {
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'object') return JSON.stringify(raw);
  return String(raw);
};

/** One feed row: column name to value. */
type Payload = Record<string, unknown>;

const parsePayload = (value: unknown): Payload | null => {
  try {
    return typeof value === 'string' ? JSON.parse(value) : (value as Payload);
  } catch {
    return null;
  }
};

type RowTransform = (raw: Payload) => { payload: Payload; excluded: boolean };

interface PreviewInputs {
  /** Changes whenever the rows, the rule chain, the filter or the view config do. */
  fingerprint: string;
  transform: RowTransform;
  configuredColumns: string[];
}

/**
 * Everything a build depends on, and its fingerprint. The web server calls
 * this too, to tell whether the stored build is still current.
 */
export async function loadPreviewInputs(
  dataCollectionId: number,
  viewKey: number
): Promise<PreviewInputs> {
  const [lockRows] = await argosPool.query<RowDataPacket[]>(
    `SELECT content_version FROM feed_collection_lock WHERE data_collection_id = ?`,
    [dataCollectionId]
  );
  const contentVersion = lockRows[0] ? Number(lockRows[0].content_version) : null;

  const [configRows] = await argosPool.query<RowDataPacket[]>(
    `SELECT config FROM feed_data_view_config WHERE data_collection_id = ?`,
    [dataCollectionId]
  );
  const config = configRows[0] ? (parsePayload(configRows[0].config) as DataViewConfig | null) : null;
  const configuredColumns = (config?.selectedColumns ?? []).flatMap(s => s.columns);

  const chain = viewKey === PREVIEW_VIEW_RAW
    ? []
    : await transformerExecutorService.loadScopedTransformers(dataCollectionId, viewKey);
  const exportFilter = viewKey > 0 ? await feedExportsService.getExportFilter(viewKey) : null;

  // One "today" for the whole build, as the export path does. It is part of the
  // fingerprint only when there are rules, since only rules read it.
  const evalContext = createEvalContext();
  const usesRules = chain.length > 0 || exportFilter !== null;

  const fingerprint = createHash('sha256')
    .update(JSON.stringify({
      v: PREVIEW_BUILD_VERSION,
      c: dataCollectionId,
      k: viewKey,
      cv: contentVersion,
      cols: configuredColumns,
      chain,
      exportFilter,
      day: usesRules ? evalContext.todayUtc : null,
    }))
    .digest('hex');

  // Same semantics the preview has always had: a row the chain deletes is
  // shown as it was, marked excluded; a row the export filter matches is shown
  // transformed, marked excluded.
  const transform: RowTransform = viewKey === PREVIEW_VIEW_RAW
    ? (raw) => ({ payload: raw, excluded: false })
    : (raw) => {
        const result = transformerExecutorService.applyTransformersToRowForPreview(raw, chain, evalContext);
        if (result.deleted) return { payload: raw, excluded: true };
        return {
          payload: result.row,
          excluded: transformerExecutorService.isExcludedByFilter(result.row, exportFilter, evalContext),
        };
      };

  return { fingerprint, transform, configuredColumns };
}

/** Running profile for one column while a build is in flight. */
interface ColumnProfile {
  filled: number;
  tally: Map<string, number>;
  tallyCapped: boolean;
  nonNumeric: number;
  numericCount: number;
  min: number;
  max: number;
  sum: number;
}

const newProfile = (): ColumnProfile => ({
  filled: 0,
  tally: new Map<string, number>(),
  tallyCapped: false,
  nonNumeric: 0,
  numericCount: 0,
  min: Number.POSITIVE_INFINITY,
  max: Number.NEGATIVE_INFINITY,
  sum: 0,
});

interface PreviewBuildOutcome {
  status: 'built' | 'current' | 'busy' | 'failed';
  message?: string;
}

export class PreviewBuildService {
  async run(params: { collectionId: number; viewKey: number }): Promise<PreviewBuildOutcome> {
    const { collectionId, viewKey } = params;
    const startedAt = Date.now();
    const token = uuidv4();

    const inputs = await loadPreviewInputs(collectionId, viewKey);

    await argosPool.query(
      `INSERT IGNORE INTO feed_data_view_preview (data_collection_id, view_key) VALUES (?, ?)`,
      [collectionId, viewKey]
    );
    const [claim] = await argosPool.query<ResultSetHeader>(
      `UPDATE feed_data_view_preview
          SET status = 'building', build_token = ?, attempted_fingerprint = ?,
              build_started_at = NOW(), build_expires_at = NOW() + INTERVAL ? SECOND,
              last_error = NULL
        WHERE data_collection_id = ? AND view_key = ?
          AND NOT (status = 'building' AND build_expires_at > NOW())`,
      [token, inputs.fingerprint, LEASE_SECONDS, collectionId, viewKey]
    );
    if (claim.affectedRows === 0) {
      return { status: 'busy', message: 'Another build of this view is running' };
    }

    try {
      const [current] = await argosPool.query<RowDataPacket[]>(
        `SELECT built_fingerprint FROM feed_data_view_preview
          WHERE data_collection_id = ? AND view_key = ?`,
        [collectionId, viewKey]
      );
      if (current[0]?.built_fingerprint === inputs.fingerprint) {
        await argosPool.query(
          `UPDATE feed_data_view_preview
              SET status = 'ready', build_token = NULL, build_expires_at = NULL
            WHERE data_collection_id = ? AND view_key = ? AND build_token = ?`,
          [collectionId, viewKey, token]
        );
        return { status: 'current' };
      }

      const result = await this.build(collectionId, viewKey, inputs, token);

      await argosPool.query(
        `UPDATE feed_data_view_preview
            SET status = 'ready', built_fingerprint = ?, built_at = NOW(),
                build_duration_ms = ?, row_count = ?, excluded_count = ?, column_stats = ?,
                build_token = NULL, build_expires_at = NULL
          WHERE data_collection_id = ? AND view_key = ? AND build_token = ?`,
        [
          inputs.fingerprint, Date.now() - startedAt, result.rowCount, result.excludedCount,
          JSON.stringify(result.stats), collectionId, viewKey, token,
        ]
      );
      log.info('feed-data-view-preview', `Built collection ${collectionId} view ${viewKey}`, {
        rows: result.rowCount,
        rowsWritten: result.rowsWritten,
        rowsDeleted: result.rowsDeleted,
        durationMs: Date.now() - startedAt,
      });
      return { status: 'built' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error('feed-data-view-preview', `Build failed for collection ${collectionId} view ${viewKey}`, undefined, error);
      await argosPool.query(
        `UPDATE feed_data_view_preview
            SET status = 'failed', last_error = ?, build_token = NULL, build_expires_at = NULL
          WHERE data_collection_id = ? AND view_key = ? AND build_token = ?`,
        [message.slice(0, 2000), collectionId, viewKey, token]
      );
      return { status: 'failed', message };
    }
  }

  private async build(
    collectionId: number,
    viewKey: number,
    inputs: PreviewInputs,
    token: string
  ): Promise<{
    rowCount: number;
    excludedCount: number;
    rowsWritten: number;
    rowsDeleted: number;
    stats: DataViewColumnStatsResult;
  }> {
    const storesRows = viewKey !== PREVIEW_VIEW_RAW;

    // What is stored now, so only rows whose output changed are rewritten. A
    // rule edit that touches a few fields still rewrites only the rows it changed.
    const storedHashes = new Map<number, string>();
    if (storesRows) {
      const [hashRows] = await argosPool.query<RowDataPacket[]>(
        `SELECT materialized_id, payload_hash FROM feed_data_view_preview_row
          WHERE data_collection_id = ? AND view_key = ?`,
        [collectionId, viewKey]
      );
      for (const r of hashRows) storedHashes.set(Number(r.materialized_id), r.payload_hash);
    }

    let pending: unknown[][] = [];
    let pendingBytes = 0;
    let rowsWritten = 0;
    const flush = async (): Promise<void> => {
      if (pending.length === 0) return;
      await argosPool.query(
        `INSERT INTO feed_data_view_preview_row
           (data_collection_id, view_key, materialized_id, payload, payload_hash, is_excluded)
         VALUES ?
         ON DUPLICATE KEY UPDATE
           payload = VALUES(payload),
           payload_hash = VALUES(payload_hash),
           is_excluded = VALUES(is_excluded)`,
        [pending]
      );
      rowsWritten += pending.length;
      pending = [];
      pendingBytes = 0;
    };

    const profiles = new Map<string, ColumnProfile>();
    let columns: string[] | null = null;
    let rowCount = 0;
    let excludedCount = 0;
    let included = 0;
    let lastId = 0;

    for (;;) {
      const [batch] = await argosPool.query<RowDataPacket[]>(
        `SELECT materialized_id, mapped_payload
           FROM feed_materialized_row
          WHERE data_collection_id = ? AND materialized_id > ?
          ORDER BY materialized_id ASC LIMIT ?`,
        [collectionId, lastId, READ_BATCH]
      );
      if (batch.length === 0) break;

      for (const row of batch) {
        const id = Number(row.materialized_id);
        lastId = id;
        const raw = parsePayload(row.mapped_payload);
        if (!raw) continue;

        const { payload, excluded } = inputs.transform(raw);
        rowCount++;

        if (storesRows) {
          const json = JSON.stringify(payload);
          const hash = createHash('sha1').update(excluded ? '1|' : '0|').update(json).digest('hex');
          if (storedHashes.get(id) !== hash) {
            pending.push([collectionId, viewKey, id, json, hash, excluded ? 1 : 0]);
            pendingBytes += json.length;
            if (pending.length >= WRITE_BATCH_ROWS || pendingBytes >= WRITE_BATCH_BYTES) await flush();
          }
          storedHashes.delete(id);
        }

        // Stats describe the feed that would ship, so excluded rows are left out.
        if (excluded) {
          excludedCount++;
          continue;
        }
        included++;

        if (columns === null) {
          columns = resolveColumns(inputs.configuredColumns, payload);
          for (const column of columns) profiles.set(column, newProfile());
        }

        for (const column of columns) {
          const profile = profiles.get(column)!;
          const text = valueText(payload[column]);

          const seen = profile.tally.get(text);
          if (seen !== undefined) profile.tally.set(text, seen + 1);
          else if (profile.tally.size < TALLY_CAP) profile.tally.set(text, 1);
          else profile.tallyCapped = true;

          if (text === '') continue;
          profile.filled++;
          if (NUMERIC_RE.test(text)) {
            const n = Number(text.trim());
            profile.numericCount++;
            profile.sum += n;
            if (n < profile.min) profile.min = n;
            if (n > profile.max) profile.max = n;
          } else {
            profile.nonNumeric++;
          }
        }
      }

      await argosPool.query(
        `UPDATE feed_data_view_preview SET build_expires_at = NOW() + INTERVAL ? SECOND
          WHERE data_collection_id = ? AND view_key = ? AND build_token = ?`,
        [LEASE_SECONDS, collectionId, viewKey, token]
      );

      if (batch.length < READ_BATCH) break;
    }
    await flush();

    // Whatever is still in the map was not seen: those rows left the collection.
    const vanished = [...storedHashes.keys()];
    for (let i = 0; i < vanished.length; i += 1000) {
      await argosPool.query(
        `DELETE FROM feed_data_view_preview_row
          WHERE data_collection_id = ? AND view_key = ? AND materialized_id IN (?)`,
        [collectionId, viewKey, vanished.slice(i, i + 1000)]
      );
    }

    if (columns === null) {
      columns = resolveColumns(inputs.configuredColumns, null);
      for (const column of columns) profiles.set(column, newProfile());
    }

    const stats: DataViewColumnStats[] = columns.map((column) => {
      const profile = profiles.get(column)!;
      const distinctNonEmpty = profile.tally.size - (profile.tally.has('') ? 1 : 0);
      // A column is reported as numeric only when nothing non-numeric appeared
      // in it. A single "N/A" among the prices makes min/max meaningless, and a
      // misleading range is worse than none.
      const numeric = profile.numericCount > 0 && profile.nonNumeric === 0
        ? { min: profile.min, max: profile.max, avg: profile.sum / profile.numericCount }
        : null;
      return {
        column,
        total: included,
        filled: profile.filled,
        distinct: Math.min(distinctNonEmpty, DISTINCT_CAP),
        distinctCapped: distinctNonEmpty >= DISTINCT_CAP,
        numeric,
      };
    });

    await this.writeColumnValues(collectionId, viewKey, columns, profiles);

    return {
      rowCount,
      excludedCount,
      rowsWritten,
      rowsDeleted: vanished.length,
      stats: { total: included, distinctCap: DISTINCT_CAP, stats },
    };
  }

  /** Replaces the view's per-column value lists in one transaction. */
  private async writeColumnValues(
    collectionId: number,
    viewKey: number,
    columns: string[],
    profiles: Map<string, ColumnProfile>
  ): Promise<void> {
    const rows = columns.map((column) => {
      const profile = profiles.get(column)!;
      const top = [...profile.tally.entries()]
        .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
        .slice(0, TOP_VALUES_KEPT);
      const json = JSON.stringify(top);
      return {
        values: [collectionId, viewKey, column, profile.tally.size,
          profile.tallyCapped || profile.tally.size > TOP_VALUES_KEPT ? 1 : 0, json] as unknown[],
        bytes: json.length,
      };
    });

    const connection = await argosPool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query(
        `DELETE FROM feed_data_view_preview_column WHERE data_collection_id = ? AND view_key = ?`,
        [collectionId, viewKey]
      );
      let chunk: unknown[][] = [];
      let chunkBytes = 0;
      const insert = async (): Promise<void> => {
        if (chunk.length === 0) return;
        await connection.query(
          `INSERT INTO feed_data_view_preview_column
             (data_collection_id, view_key, column_name, distinct_count, values_capped, top_values)
           VALUES ?`,
          [chunk]
        );
        chunk = [];
        chunkBytes = 0;
      };
      for (const row of rows) {
        chunk.push(row.values);
        chunkBytes += row.bytes;
        if (chunkBytes >= WRITE_BATCH_BYTES) await insert();
      }
      await insert();
      await connection.commit();
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        // Intentionally ignored — the error being thrown is the useful one.
      }
      throw error;
    } finally {
      connection.release();
    }
  }
}

/**
 * Which columns to profile: the saved view config, which is what the table
 * renders, plus any field the rules invent, read off the first included row.
 */
function resolveColumns(configured: string[], sample: Payload | null): string[] {
  // Two imports can select the same column name; it is one column here.
  const seen = new Set(configured);
  const extras = sample ? Object.keys(sample).filter(k => !seen.has(k)) : [];
  return [...seen, ...extras.sort()];
}

export const previewBuildService = new PreviewBuildService();
