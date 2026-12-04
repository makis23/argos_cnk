// apps/server/src/modules/dev-tools/feed-data-tool/dataview.service.ts
//

import { transformerExecutorService } from './transformer-executor.service';
import { getTransformerTargetFields } from './transformers.service';
import { feedExportsService } from './exports.service';
import type {
  DataViewColumnFilters,
  DataViewPreviewStatus,
  DataViewSort,
  TransformerConditionConfig,
  TransformerTraceEntry,
  DataViewConfig,
} from '@argos/types';
import { createEvalContext } from '@argos/types';
import {
  buildFilterPredicate,
  buildGlobalSearchPredicate,
  buildOrderClause,
  normalizeFilters,
  stripImportPrefix,
  type PayloadColumn,
} from './dataview-query';
import { feedDataViewPreviewService } from './dataview-preview.service';

import { argosPool } from '../../../config/database';
import { RowDataPacket } from 'mysql2/promise';
import { log } from '../../../utils/log';


/** The download asked for an export whose preview build is not current yet. */
export class PreviewNotReadyError extends Error {
  constructor() {
    super('This preview is still being prepared. Try the download again in a few minutes.');
    this.name = 'PreviewNotReadyError';
  }
}

export interface FeedDataViewConfigRow extends RowDataPacket {
  id: number;
  data_collection_id: number;
  config: string;
  created_at: Date;
  updated_at: Date;
}
interface FeedDataViewMergeReportRow extends RowDataPacket {
  id: number;
  data_collection_id: number;
  import_id: number;
  import_name: string;
  unmatched_keys: string;
  created_at: Date;
}

interface DataViewQueryParams {
  page?: number;
  pageSize?: number;
  sortColumn?: string | null;
  sortDirection?: 'asc' | 'desc';
  filters?: Record<string, string>;
  type?: 'transformed' | 'original';
}

// ─── Matched-row count cache ──────────────────────────────────────────────────
// The merge report's matched count reads `contributing_imports` off every row
// in the collection — ~45s on a 140k-row collection, because each row read
// drags its payload page along. It only changes when the collection is
// re-materialized, so paging, sorting and filtering should not recount it.
//
// Keyed on the collection's row count and highest id, both read off the
// collection index without touching a payload. That catches rows being added
// or removed immediately; an in-place rewrite of existing rows (same keys) is
// picked up when the TTL lapses.

interface MatchedCountEntry {
  signature: string;
  matched: number;
  expiresAt: number;
}

const MATCHED_COUNT_TTL_MS = 5 * 60_000;
const MATCHED_COUNT_MAX_ENTRIES = 64;

const matchedCountCache = new Map<number, MatchedCountEntry>();

export class FeedDataViewService {
  /**
   * Rows whose payload merged in more than one import. Cached — see
   * `matchedCountCache` above.
   */
  private async getMatchedRowCount(dataCollectionId: number): Promise<number> {
    const [sigRows] = await argosPool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS n, MAX(materialized_id) AS hi
         FROM feed_materialized_row FORCE INDEX (uq_materialized_collection_key)
        WHERE data_collection_id = ?`,
      [dataCollectionId]
    );
    const signature = `${sigRows[0]?.n ?? 0}:${sigRows[0]?.hi ?? 0}`;

    const hit = matchedCountCache.get(dataCollectionId);
    if (hit && hit.signature === signature && hit.expiresAt > Date.now()) {
      return hit.matched;
    }

    const [matchedCount] = await argosPool.query<RowDataPacket[]>(
      `SELECT COUNT(*) as matched
         FROM feed_materialized_row
        WHERE data_collection_id = ?
          AND JSON_LENGTH(COALESCE(contributing_imports, '[]')) > 1`,
      [dataCollectionId]
    );
    const matched = Number(matchedCount[0]?.matched ?? 0);

    matchedCountCache.delete(dataCollectionId);
    while (matchedCountCache.size >= MATCHED_COUNT_MAX_ENTRIES) {
      const oldest = matchedCountCache.keys().next();
      if (oldest.done) break;
      matchedCountCache.delete(oldest.value);
    }
    matchedCountCache.set(dataCollectionId, {
      signature,
      matched,
      expiresAt: Date.now() + MATCHED_COUNT_TTL_MS,
    });
    return matched;
  }

  async getDataViewConfig(dataCollectionId: number): Promise<DataViewConfig | null> {
    log.info('getDataViewConfig', 'Fetching for collection:', dataCollectionId);

    const [rows] = await argosPool.query<FeedDataViewConfigRow[]>(
      `SELECT * FROM feed_data_view_config WHERE data_collection_id = ?`,
      [dataCollectionId]
    );

    log.info('getDataViewConfig', 'Rows found:', rows.length);

    if (rows.length === 0) return null;

    const row = rows[0]!;
    log.info('getDataViewConfig', 'Raw config value:', row.config);
    log.info('getDataViewConfig', 'Type of config:', typeof row.config);

    try {
      let parsed: DataViewConfig;

      if (typeof row.config === 'string') {
        log.info('getDataViewConfig', 'Parsing string config');
        parsed = JSON.parse(row.config);
      } else if (typeof row.config === 'object' && row.config !== null) {
        log.info('getDataViewConfig', 'Config is already an object');
        parsed = row.config as unknown as DataViewConfig;
      } else {
        log.info('getDataViewConfig', 'Config is null or unexpected type');
        return null;
      }

      log.info('getDataViewConfig', 'Parsed config:', JSON.stringify(parsed, null, 2));
      return parsed;
    } catch (e) {
      log.error('getDataViewConfig', 'Parse error:', e);
      return null;
    }
  }

  async saveDataViewConfig(dataCollectionId: number, config: DataViewConfig): Promise<void> {
    const configJson = JSON.stringify(config);
    await argosPool.query(
      `INSERT INTO feed_data_view_config (data_collection_id, config) 
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE config = ?, updated_at = NOW()`,
      [dataCollectionId, configJson, configJson]
    );
  }


  async getMergedDataView(dataCollectionId: number, limit: number = 100): Promise<{
    rows: any[];
    mergeReport: {
      totalPrimaryRows: number;
      matchedRows: number;
      unmatchedSupplementary: { importId: number; importName: string; unmatchedKeys: string[] }[];
    };
  }> {
    const [countResult] = await argosPool.query<RowDataPacket[]>(
      `SELECT COUNT(*) as total, SUM(CASE WHEN JSON_LENGTH(COALESCE(contributing_imports, '[]')) > 1 THEN 1 ELSE 0 END) as matched FROM feed_materialized_row WHERE data_collection_id = ?`,
      [dataCollectionId]
    );
    const totalRows = Number(countResult[0]?.total || 0);
    const matchedRows = Number(countResult[0]?.matched || 0);

    if (totalRows === 0) {
      return { rows: [], mergeReport: { totalPrimaryRows: 0, matchedRows: 0, unmatchedSupplementary: [] } };
    }

    const [rows] = await argosPool.query<any[]>(
      `SELECT mapped_payload FROM feed_materialized_row WHERE data_collection_id = ? ORDER BY materialized_id ASC LIMIT ?`,
      [dataCollectionId, limit]
    );

    const parsedRows = rows.map(row => {
      try {
        return typeof row.mapped_payload === 'string' ? JSON.parse(row.mapped_payload) : row.mapped_payload;
      } catch {
        return row.mapped_payload;
      }
    });

    const [reportRows] = await argosPool.query<FeedDataViewMergeReportRow[]>(
      `SELECT * FROM feed_data_view_merge_report WHERE data_collection_id = ?`,
      [dataCollectionId]
    );

    const unmatchedSupplementary = reportRows.map(r => ({
      importId: r.import_id,
      importName: r.import_name,
      unmatchedKeys: typeof r.unmatched_keys === 'string' ? JSON.parse(r.unmatched_keys) : r.unmatched_keys
    }));

    return {
      rows: parsedRows,
      mergeReport: {
        totalPrimaryRows: totalRows,
        matchedRows,
        unmatchedSupplementary
      }
    };
  }





  async cleanupDeletedImport(dataCollectionId: number, deletedImportId: number): Promise<void> {
    const config = await this.getDataViewConfig(dataCollectionId);
    
    if (!config) return;
    
    const updatedSelectedColumns = config.selectedColumns.filter(
      s => s.importId !== deletedImportId
    );
    
    const updatedJoins = config.joins.filter(
      j => j.sourceImportId !== deletedImportId && j.targetImportId !== deletedImportId
    );
    
    let updatedPrimaryImportId = config.primaryImportId;
    if (config.primaryImportId === deletedImportId) {
      updatedPrimaryImportId = updatedSelectedColumns.length > 0 
        ? updatedSelectedColumns[0]!.importId 
        : null;
    }
    
    const updatedConfig: DataViewConfig = {
      primaryImportId: updatedPrimaryImportId,
      selectedColumns: updatedSelectedColumns,
      joins: updatedJoins,
    };
    
    await this.saveDataViewConfig(dataCollectionId, updatedConfig);
  }



  /**
   * Streams the materialized view for download.
   * type 'original'    → raw mapped payloads.
   * type 'transformed' → payloads after the given export's transformer chain
   *                      AND its exclusion filter (requires exportId).
   */
  async getDataViewForDownload(
    dataCollectionId: number,
    type: 'original' | 'transformed',
    exportId?: number
  ): Promise<any[]> {
    const transformers = type === 'transformed' && exportId
      ? await transformerExecutorService.loadScopedTransformers(dataCollectionId, exportId)
      : [];
  
    // Exclusions behave like a delete_row transformer scoped to this export:
    // a row that MATCHES the filter is dropped from the transformed output.
    const exportFilter = type === 'transformed' && exportId
      ? await feedExportsService.getExportFilter(exportId)
      : null;

    // One "today" for the whole scan, like the export path. Per-row would let a
    // download of a large collection cross midnight UTC and answer a date rule
    // one way at the top of the file and the other way at the bottom.
    const evalContext = createEvalContext();

    const out: Record<string, any>[] = [];
    const BATCH = 2000;
    let lastId = 0;
  
    while (true) {
      const [rows] = await argosPool.query<RowDataPacket[]>(
        `SELECT materialized_id, mapped_payload
           FROM feed_materialized_row
          WHERE data_collection_id = ? AND materialized_id > ?
          ORDER BY materialized_id ASC LIMIT ?`,
        [dataCollectionId, lastId, BATCH]
      );
      if (rows.length === 0) break;
  
      for (const row of rows) {
        lastId = row.materialized_id;
  
        let payload: Record<string, any>;
        try {
          payload = typeof row.mapped_payload === 'string'
            ? JSON.parse(row.mapped_payload)
            : row.mapped_payload;
        } catch {
          continue;
        }
  
        const variants = transformers.length > 0
          ? transformerExecutorService
              .applyTransformersToRowMulti(payload, transformers, evalContext)
              .rows.map(v => v.row)
          : [payload];

        for (const variant of variants) {
          if (transformerExecutorService.isExcludedByFilter(variant, exportFilter, evalContext)) continue;
          out.push(variant);
        }
      }
  
      if (rows.length < BATCH) break;
    }
  
    return out;
  }
 



  
  /**
   * The Data View download, one row at a time (read from the DB in batches), so
   * a full collection stays bounded in memory.
   *   - With an export: the rows of that export's preview build, the same rows
   *     the table shows, excluded rows kept. Read, never computed: running the
   *     rule chain over a whole collection here is what took the web server
   *     down. Throws PreviewNotReadyError until the build is current.
   *   - Without one: the stored rows as they are.
   */
  async *streamDataViewForDownload(
    dataCollectionId: number,
    _type: 'original' | 'transformed' = 'transformed',
    exportId?: number
  ): AsyncGenerator<Record<string, any>, void, undefined> {
    const config = await this.getDataViewConfig(dataCollectionId);
    const selections = config?.selectedColumns ?? [];

    if (exportId) {
      const preview = await feedDataViewPreviewService.ensure(dataCollectionId, exportId);
      // A stale build is fine on screen, under a banner saying so. A file has
      // no banner, so it waits for the current one.
      if (!preview.upToDate) throw new PreviewNotReadyError();
    }

    const BATCH = 2000;
    let lastId = 0;

    while (true) {
      const [rows] = await argosPool.query<RowDataPacket[]>(
        exportId
          ? `SELECT materialized_id, payload
               FROM feed_data_view_preview_row
              WHERE data_collection_id = ? AND view_key = ? AND materialized_id > ?
              ORDER BY materialized_id ASC LIMIT ?`
          : `SELECT materialized_id, mapped_payload AS payload
               FROM feed_materialized_row
              WHERE data_collection_id = ? AND materialized_id > ?
              ORDER BY materialized_id ASC LIMIT ?`,
        exportId
          ? [dataCollectionId, exportId, lastId, BATCH]
          : [dataCollectionId, lastId, BATCH]
      );
      if (rows.length === 0) break;

      for (const r of rows) {
        lastId = Number(r.materialized_id);

        let payload: Record<string, any>;
        try {
          payload = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
        } catch {
          continue;
        }

        // Re-key to the same columns the table renders: config selections become
        // import_<id>_<col>, and any extra transformer fields are surfaced clean.
        const shaped: Record<string, any> = {};
        if (selections.length > 0) {
          const covered = new Set<string>();
          for (const selection of selections) {
            for (const col of selection.columns) {
              shaped[`import_${selection.importId}_${col}`] = payload[col] ?? null;
              covered.add(col);
            }
          }
          for (const [key, value] of Object.entries(payload)) {
            if (covered.has(key)) continue;
            shaped[key] = value;
          }
        } else {
          Object.assign(shaped, payload);
        }

        yield shaped;
      }

      if (rows.length < BATCH) break;
    }
  }
 






  /**
   * Whether this collection has any transformer that could change a row. Gates
   * the Data View's Original/Transformed toggle and the per-row compare drawer,
   * which is the only place a user can see *which* rules fired for a row.
   */
  async hasTransformations(dataCollectionId: number): Promise<boolean> {
    const [rows] = await argosPool.query<RowDataPacket[]>(
      `SELECT 1 FROM feed_transformer
        WHERE data_collection_id = ? AND is_enabled = 1
        LIMIT 1`,
      [dataCollectionId]
    );
    return rows.length > 0;
  }













 
  async getDataViewRowsPaginated(
    dataCollectionId: number,
    page: number = 1,
    pageSize: number = 100,
    sorts: DataViewSort[] = [],
    filters?: DataViewColumnFilters,
    globalSearch: string = '',
    previewExportId?: number
  ): Promise<{
    rows: any[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
    mergeReport: {
      totalPrimaryRows: number;
      matchedRows: number;
      unmatchedSupplementary: { importId: number; importName: string; unmatchedKeys: string[] }[];
    } | null;
    excludedOnPage: number;
    preview: DataViewPreviewStatus | null;
  }> {
    const config = await this.getDataViewConfig(dataCollectionId);
    const selections = config?.selectedColumns ?? [];

    // ── Previewed rules ─────────────────────────────────────────────────────────
    // An export's rules are previewed from the snapshot the feed worker builds
    // (pipelines/preview-build.service.ts): every row already transformed, so
    // filters, sorts and search are plain SQL whatever columns they name. Until
    // the first build lands, the page is transformed here, which is cheap; only
    // a request that needs every row transformed waits for the build.
    const preview = previewExportId
      ? await feedDataViewPreviewService.ensure(dataCollectionId, previewExportId)
      : null;
    const fromSnapshot = preview?.available === true;

    let previewTransformers: any[] = [];
    let previewExportFilter: TransformerConditionConfig | null = null;
    if (previewExportId && !fromSnapshot) {
      previewTransformers = await transformerExecutorService.loadScopedTransformers(
        dataCollectionId,
        previewExportId
      );
      // Exclusions run like a delete_row transformer for this export: a row that
      // MATCHES the filter is marked excluded (struck out in the preview).
      previewExportFilter = await feedExportsService.getExportFilter(previewExportId);
    }

    // Resolved with the chain, not per row: the chain and the exclusion filter
    // must agree about what day it is for any single row.
    const evalContext = createEvalContext();

    /** Runs the chain over one raw payload, mirroring the preview's semantics. */
    const transformRow = (raw: Record<string, any>): { payload: Record<string, any>; excluded: boolean } => {
      if (!previewExportId) return { payload: raw, excluded: false };
      const result = transformerExecutorService.applyTransformersToRowForPreview(raw, previewTransformers, evalContext);
      if (result.deleted) return { payload: raw, excluded: true };
      const payload = result.row;
      return {
        payload,
        excluded: transformerExecutorService.isExcludedByFilter(payload, previewExportFilter, evalContext),
      };
    };

    /**
     * Re-prefixes payload keys per the saved config for the wire response, and
     * tags the row with its materialized id.
     *
     * The id is what the row-comparison lookup keys on. Its position on the
     * page cannot serve: as soon as a sort or filter is applied, "the 40th row
     * you can see" and "the 40th row by materialized_id" are different rows,
     * and comparing the wrong one is worse than not offering the comparison.
     */
    const prefixRow = (
      payload: Record<string, any>,
      excluded: boolean,
      materializedId: number
    ): Record<string, any> => {
      const prefixed: Record<string, any> = {};
      if (selections.length > 0) {
        const covered = new Set<string>();
        for (const selection of selections) {
          for (const col of selection.columns) {
            prefixed[`import_${selection.importId}_${col}`] = payload[col] ?? null;
            covered.add(col);
          }
        }
        // Fields transformers created that aren't in the view config (custom
        // fields, set/copy targets) — surface them as extra clean-named columns.
        for (const [key, value] of Object.entries(payload)) {
          if (covered.has(key)) continue;
          prefixed[key] = value;
        }
      } else {
        Object.assign(prefixed, payload);
      }
      if (excluded) prefixed.__excluded_by_transformer = true;
      prefixed.__materialized_id = materializedId;
      return prefixed;
    };

    const parsePayload = (value: unknown): Record<string, any> | null => {
      try {
        return typeof value === 'string' ? JSON.parse(value) : (value as Record<string, any>);
      } catch {
        return null;
      }
    };

    // ── Filters, search and sort ────────────────────────────────────────────────
    // Keys arrive prefixed. `dataview-query` owns what each operator means.
    const searchTerm = (globalSearch ?? '').trim();
    const activeFilters = normalizeFilters(filters);

    // Global search spans the columns the view shows. A collection with no saved
    // view config has no column list to enumerate, and SQL cannot search "every
    // key" — so the keys are read off a sample row instead.
    let searchColumns = selections.flatMap(s => s.columns);
    if (searchTerm !== '' && searchColumns.length === 0) {
      const [sampleRows] = await argosPool.query<RowDataPacket[]>(
        `SELECT mapped_payload
           FROM feed_materialized_row
          WHERE data_collection_id = ?
          ORDER BY materialized_id ASC
          LIMIT 1`,
        [dataCollectionId]
      );
      const sample = sampleRows.length > 0 ? parsePayload(sampleRows[0]!.mapped_payload) : null;
      searchColumns = sample ? Object.keys(sample) : [];
    }

    // Without a snapshot, a filter, sort or search on a column the chain
    // rewrites cannot be answered in SQL: those values exist only after the
    // chain runs over every row. That full pass is what the build does, so the
    // request waits for it rather than repeating it here.
    const transformedFields = new Set<string>();
    for (const t of previewTransformers) {
      for (const field of getTransformerTargetFields(t)) transformedFields.add(field);
    }
    const isTransformed = (col?: string | null): boolean =>
      !!col && transformedFields.has(stripImportPrefix(col));

    // Global search reads every shown column, so any rewritten column at all
    // needs every row transformed.
    const needsEveryRowTransformed =
      previewTransformers.length > 0 &&
      (activeFilters.some(f => transformedFields.has(f.key)) ||
        sorts.some(s => isTransformed(s.column)) ||
        (searchTerm !== '' && searchColumns.some(c => transformedFields.has(stripImportPrefix(c)))));

    let total = 0;
    let safePage = 1;
    let totalPages = 1;
    let rows: Record<string, any>[] = [];
    let excludedOnPage = 0;

    if (!needsEveryRowTransformed) {
      // The snapshot and the stored rows share a shape — a JSON payload per
      // materialized_id — so one query serves both. Table and column names are
      // fixed here, never request input.
      const payloadColumn: PayloadColumn = fromSnapshot ? 'payload' : 'mapped_payload';
      const source = fromSnapshot
        ? 'feed_data_view_preview_row'
        // MySQL left to itself answers `ORDER BY materialized_id LIMIT 100` by
        // walking the primary key across every collection in the table —
        // minutes on a large collection whose ids sit late in the table.
        // Forcing the collection index keeps the scan inside this collection.
        : 'feed_materialized_row FORCE INDEX (uq_materialized_collection_key)';
      const scope = fromSnapshot ? 'data_collection_id = ? AND view_key = ?' : 'data_collection_id = ?';
      const scopeParams = fromSnapshot ? [dataCollectionId, previewExportId] : [dataCollectionId];

      const whereParts: string[] = [];
      const whereParams: any[] = [];

      for (const { key, filter } of activeFilters) {
        const predicate = buildFilterPredicate(key, filter, payloadColumn);
        if (!predicate) continue;
        whereParts.push(predicate.sql);
        whereParams.push(...predicate.params);
      }

      const searchPredicate = buildGlobalSearchPredicate(searchColumns, searchTerm, payloadColumn);
      if (searchPredicate) {
        whereParts.push(searchPredicate.sql);
        whereParams.push(...searchPredicate.params);
      }

      const filterClause = whereParts.length > 0 ? 'AND ' + whereParts.join(' AND ') : '';

      const [countRows] = await argosPool.query<any[]>(
        `SELECT COUNT(*) as total
           FROM ${source}
          WHERE ${scope} ${filterClause}`,
        [...scopeParams, ...whereParams]
      );
      total = Number(countRows[0]?.total ?? 0);
      totalPages = Math.max(1, Math.ceil(total / pageSize));
      safePage = Math.min(Math.max(1, page), totalPages);
      const offset = (safePage - 1) * pageSize;

      const order = buildOrderClause(sorts, payloadColumn);

      // The page's ids first, then its payloads, so the sort reads only what it
      // needs and the payloads are fetched for one page.
      const [idRows] = await argosPool.query<RowDataPacket[]>(
        `SELECT materialized_id
           FROM ${source}
          WHERE ${scope} ${filterClause}
          ${order.sql}
          LIMIT ? OFFSET ?`,
        [...scopeParams, ...whereParams, ...order.params, pageSize, offset]
      );
      const pageIds = idRows.map(r => Number(r.materialized_id));

      if (pageIds.length > 0) {
        const [pageRows] = await argosPool.query<RowDataPacket[]>(
          fromSnapshot
            ? `SELECT materialized_id, payload, is_excluded
                 FROM feed_data_view_preview_row
                WHERE data_collection_id = ? AND view_key = ? AND materialized_id IN (?)`
            : `SELECT materialized_id, mapped_payload
                 FROM feed_materialized_row
                WHERE data_collection_id = ? AND materialized_id IN (?)`,
          [...scopeParams, pageIds]
        );
        const byId = new Map<number, RowDataPacket>(pageRows.map(r => [Number(r.materialized_id), r]));

        rows = pageIds.flatMap((id) => {
          const row = byId.get(id);
          if (fromSnapshot) {
            const payload = parsePayload(row?.payload);
            if (!payload) return [];
            const excluded = Number(row!.is_excluded) === 1;
            if (excluded) excludedOnPage++;
            return [prefixRow(payload, excluded, id)];
          }
          const raw = parsePayload(row?.mapped_payload);
          if (!raw) return [];
          const { payload, excluded } = transformRow(raw);
          if (excluded) excludedOnPage++;
          return [prefixRow(payload, excluded, id)];
        });
      }
    }


    // ── Merge report (materialize keeps this table current) ─────────────────────
    const matchedRows = await this.getMatchedRowCount(dataCollectionId);

    const [reportRows] = await argosPool.query<any[]>(
      `SELECT import_id, import_name, unmatched_keys
         FROM feed_data_view_merge_report
        WHERE data_collection_id = ?`,
      [dataCollectionId]
    );
    const mergeReport = {
      totalPrimaryRows: total,
      matchedRows,
      unmatchedSupplementary: reportRows.map((r) => ({
        importId: r.import_id,
        importName: r.import_name,
        unmatchedKeys: typeof r.unmatched_keys === 'string'
          ? JSON.parse(r.unmatched_keys)
          : (r.unmatched_keys ?? []),
      })),
    };
  
    return {
      rows,
      total,
      page: safePage,
      pageSize,
      totalPages,
      mergeReport,
      excludedOnPage,
      preview,
    };
  }



 
  /**
   * Side-by-side comparison for one materialized row: the raw mapped payload
   * vs. what the given export's transformer chain + exclusion filter would
   * produce. A row dropped by the exclusion filter reports isDeleted: true.
   */
  async getRowComparison(
    dataCollectionId: number,
    rowIndex: number,
    exportId?: number,
    materializedId?: number
  ): Promise<{
    original: Record<string, any>;
    transformed: Record<string, any>;
    isDeleted: boolean;
    hasOriginalData: boolean;
    transformLog: TransformerTraceEntry[];
  } | null> {
    // Prefer the id the table handed back with the row. Falling back to the
    // offset keeps older callers working, but that lookup only agrees with what
    // is on screen when the table is unsorted and unfiltered.
    const [rows] = materializedId !== undefined
      ? await argosPool.query<RowDataPacket[]>(
          `SELECT mapped_payload
             FROM feed_materialized_row
            WHERE data_collection_id = ? AND materialized_id = ?`,
          [dataCollectionId, materializedId]
        )
      : await argosPool.query<RowDataPacket[]>(
          `SELECT mapped_payload
             FROM feed_materialized_row
            WHERE data_collection_id = ?
            ORDER BY materialized_id ASC
            LIMIT 1 OFFSET ?`,
          [dataCollectionId, rowIndex]
        );
    if (rows.length === 0) return null;
  
    let original: Record<string, any>;
    try {
      original = typeof rows[0]!.mapped_payload === 'string'
        ? JSON.parse(rows[0]!.mapped_payload)
        : rows[0]!.mapped_payload;
    } catch {
      return null;
    }
  
    if (!exportId) {
      return {
        original,
        transformed: original,
        isDeleted: false,
        hasOriginalData: true,
        transformLog: [],
      };
    }
  
    const chain = await transformerExecutorService.loadScopedTransformers(dataCollectionId, exportId);
    const exportFilter = await feedExportsService.getExportFilter(exportId);
    const evalContext = createEvalContext();
    const result = transformerExecutorService.traceTransformersForRow(original, chain, evalContext);

    if (result.deleted) {
      return {
        original,
        transformed: result.row,
        isDeleted: true,
        hasOriginalData: true,
        transformLog: result.log,
      };
    }

    // Exclusion filter: a row that matches is dropped from this export.
    const excluded = transformerExecutorService.isExcludedByFilter(result.row, exportFilter, evalContext);

    return {
      original,
      transformed: result.row,
      isDeleted: excluded,
      hasOriginalData: true,
      transformLog: result.log,
    };
  }

}

export const feedDataViewService = new FeedDataViewService();