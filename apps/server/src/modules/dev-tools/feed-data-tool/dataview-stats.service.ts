// apps/server/src/modules/dev-tools/feed-data-tool/dataview-stats.service.ts
//
// Column profiling for the Data View preview: fill rate, cardinality and
// numeric range per column, plus the distinct-value list behind a column's
// values panel.
//
// Both need every row, after the previewed rules when one is selected, so they
// are computed by the preview build on the feed worker
// (pipelines/preview-build.service.ts) and only read here. Computing them per
// request meant running the whole rule chain over the whole collection in the
// web server, which is what took the app down.

import { RowDataPacket } from 'mysql2/promise';
import type {
  DataViewColumnStatsResult,
  DataViewColumnValue,
  DataViewColumnValuesResult,
  DataViewPreviewStatus,
} from '@argos/types';
import { argosPool } from '../../../config/database';
import { stripImportPrefix } from './dataview-query';
import { feedDataViewPreviewService } from './dataview-preview.service';
import { PREVIEW_VIEW_RAW, TOP_VALUES_KEPT } from './pipelines/preview-build.service';

/** mysql2 hands JSON columns back parsed; a string is parsed here. */
const parseJson = <T>(value: unknown): T | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
};

export class FeedDataViewStatsService {
  /**
   * Fill rate, cardinality and numeric range for every column in the view.
   * Rows the previewed export would exclude are left out: the stats describe
   * the feed that would ship. `stats` is null until the first build lands.
   */
  async getColumnStats(
    dataCollectionId: number,
    previewExportId?: number
  ): Promise<{ stats: DataViewColumnStatsResult | null; preview: DataViewPreviewStatus }> {
    const viewKey = previewExportId ?? PREVIEW_VIEW_RAW;
    const preview = await feedDataViewPreviewService.ensure(dataCollectionId, viewKey);
    if (!preview.available) return { stats: null, preview };

    const [rows] = await argosPool.query<RowDataPacket[]>(
      `SELECT column_stats FROM feed_data_view_preview
        WHERE data_collection_id = ? AND view_key = ?`,
      [dataCollectionId, viewKey]
    );
    return { stats: parseJson<DataViewColumnStatsResult>(rows[0]?.column_stats), preview };
  }

  /**
   * Most frequent values of one column with their row counts. `search` narrows
   * within the kept values; a column with more distinct values than are kept
   * comes back `capped`.
   */
  async getColumnValues(
    dataCollectionId: number,
    column: string,
    options: { search?: string; limit?: number; previewExportId?: number } = {}
  ): Promise<{ values: DataViewColumnValuesResult | null; preview: DataViewPreviewStatus }> {
    const viewKey = options.previewExportId ?? PREVIEW_VIEW_RAW;
    const preview = await feedDataViewPreviewService.ensure(dataCollectionId, viewKey);
    if (!preview.available) return { values: null, preview };

    const key = stripImportPrefix(column);
    const limit = Math.min(Math.max(options.limit ?? 200, 1), TOP_VALUES_KEPT);
    const search = (options.search ?? '').trim().toLowerCase();

    const [rows] = await argosPool.query<RowDataPacket[]>(
      `SELECT p.column_stats->>'$.total' AS total,
              c.distinct_count, c.values_capped, c.top_values
         FROM feed_data_view_preview p
         LEFT JOIN feed_data_view_preview_column c
           ON c.data_collection_id = p.data_collection_id
          AND c.view_key = p.view_key
          AND c.column_name = ?
        WHERE p.data_collection_id = ? AND p.view_key = ?`,
      [key, dataCollectionId, viewKey]
    );
    const row = rows[0];
    // Already most frequent first: the build sorts before it keeps the top.
    const kept = parseJson<[string, number][]>(row?.top_values) ?? [];

    const matching = search === ''
      ? kept
      : kept.filter(([value]) => value.toLowerCase().includes(search));

    const values: DataViewColumnValue[] = matching
      .slice(0, limit)
      .map(([value, count]) => ({ value, count }));

    return {
      values: {
        column,
        total: Number(row?.total ?? 0),
        distinctTotal: search === '' ? Number(row?.distinct_count ?? 0) : matching.length,
        capped: Number(row?.values_capped ?? 0) === 1,
        values,
      },
      preview,
    };
  }
}

export const feedDataViewStatsService = new FeedDataViewStatsService();
