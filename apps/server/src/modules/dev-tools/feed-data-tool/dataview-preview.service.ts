// apps/server/src/modules/dev-tools/feed-data-tool/dataview-preview.service.ts
//
// The web server's side of the Data View preview snapshots: whether a view's
// stored build is current, and asking the feed worker for a new one when it is
// not. The build itself is pipelines/preview-build.service.ts.

import { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { PREVIEW_ALL_TRANSFORMERS_EXPORT_ID, type DataViewPreviewStatus } from '@argos/types';
import { argosPool } from '../../../config/database';
import env from '../../../config/env';
import { log } from '../../../utils/log';
import { enqueuePreviewBuild } from './pipelines/cloud-tasks-client';
import { loadPreviewInputs, previewBuildService } from './pipelines/preview-build.service';

/** A queued build the worker never picked up is queued again after this long. */
const QUEUED_TIMEOUT_MINUTES = 15;

/** A build that failed is retried after this long, unless its inputs change first. */
const FAILED_RETRY_MINUTES = 10;

export class FeedDataViewPreviewService {
  /**
   * Where a view's preview stands. Queues a build when the stored one is
   * missing or out of date and none is already on its way.
   */
  async ensure(collectionId: number, viewKey: number): Promise<DataViewPreviewStatus> {
    // The view comes off the query string, and each one queues real work.
    if (!Number.isInteger(viewKey) || viewKey < PREVIEW_ALL_TRANSFORMERS_EXPORT_ID) {
      throw new Error('Invalid export');
    }
    if (viewKey > 0) {
      const [exportRows] = await argosPool.query<RowDataPacket[]>(
        `SELECT 1 FROM feed_export WHERE id = ? AND data_collection_id = ?`,
        [viewKey, collectionId]
      );
      if (exportRows.length === 0) throw new Error('Export not found in this collection');
    }

    const { fingerprint } = await loadPreviewInputs(collectionId, viewKey);

    await argosPool.query(
      `INSERT IGNORE INTO feed_data_view_preview (data_collection_id, view_key) VALUES (?, ?)`,
      [collectionId, viewKey]
    );

    // One statement decides, so two instances answering the same view at the
    // same moment cannot both queue a build. COALESCE because a row that has
    // never been queued has NULL timestamps.
    const [queued] = await argosPool.query<ResultSetHeader>(
      `UPDATE feed_data_view_preview
          SET status = 'queued', queued_at = NOW()
        WHERE data_collection_id = ? AND view_key = ?
          AND (built_fingerprint IS NULL OR built_fingerprint <> ?)
          AND NOT COALESCE(status = 'building' AND build_expires_at > NOW(), FALSE)
          AND NOT COALESCE(status = 'queued' AND queued_at > NOW() - INTERVAL ? MINUTE, FALSE)
          AND NOT COALESCE(
            status = 'failed' AND attempted_fingerprint = ? AND updated_at > NOW() - INTERVAL ? MINUTE,
            FALSE
          )`,
      [collectionId, viewKey, fingerprint, QUEUED_TIMEOUT_MINUTES, fingerprint, FAILED_RETRY_MINUTES]
    );
    if (queued.affectedRows > 0) await this.startBuild(collectionId, viewKey, fingerprint);

    const [rows] = await argosPool.query<RowDataPacket[]>(
      `SELECT status, built_fingerprint, built_at, last_error,
              (status = 'building' AND build_expires_at > NOW()) AS build_live
         FROM feed_data_view_preview
        WHERE data_collection_id = ? AND view_key = ?`,
      [collectionId, viewKey]
    );
    const row = rows[0];
    const builtAt = row?.built_at;

    return {
      available: !!row?.built_fingerprint,
      upToDate: row?.built_fingerprint === fingerprint,
      building: row?.status === 'queued' || Number(row?.build_live) === 1,
      builtAt: builtAt ? (builtAt instanceof Date ? builtAt.toISOString() : String(builtAt)) : null,
      error: row?.status === 'failed' ? (row.last_error ?? 'The preview build failed') : null,
    };
  }

  private async startBuild(collectionId: number, viewKey: number, fingerprint: string): Promise<void> {
    // Outside production nothing pushes Cloud Tasks to localhost, so the build
    // runs in-process instead, through the same code the worker runs.
    if (env.NODE_ENV !== 'production') {
      previewBuildService
        .run({ collectionId, viewKey })
        .catch((error: unknown) =>
          log.error('feed-data-view-preview', `Local build failed for collection ${collectionId} view ${viewKey}`, undefined, error)
        );
      return;
    }

    try {
      await enqueuePreviewBuild({ collectionId, viewKey });
    } catch (error) {
      // Recorded as a failure so the Data View says so, and so the next look
      // after FAILED_RETRY_MINUTES tries again instead of waiting out the
      // queued timeout.
      log.error('feed-data-view-preview', `Could not queue a build for collection ${collectionId} view ${viewKey}`, undefined, error);
      await argosPool.query(
        `UPDATE feed_data_view_preview
            SET status = 'failed', attempted_fingerprint = ?, last_error = ?
          WHERE data_collection_id = ? AND view_key = ?`,
        [fingerprint, 'Could not queue the preview build', collectionId, viewKey]
      );
    }
  }
}

export const feedDataViewPreviewService = new FeedDataViewPreviewService();
