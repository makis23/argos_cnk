// apps/server/src/services/feed-data-tool-worker/routes/run-preview.ts

import { Request, Response } from 'express';
import { previewBuildService } from '../../../modules/dev-tools/feed-data-tool/pipelines/preview-build.service';
import { classifyError, httpStatusFor } from '../lib/error-classifier';
import { log } from '../../../utils/log';

// Cloud Tasks pushes: { collectionId, viewKey }
// The build records its own success or failure on feed_data_view_preview, and
// the Data View re-queues it when it next looks, so a failed build answers 200:
// a Cloud Tasks retry would only repeat the same work against the same input.
export async function runPreviewHandler(req: Request, res: Response): Promise<void> {
  const { collectionId, viewKey } = req.body ?? {};

  if (!Number.isInteger(collectionId) || !Number.isInteger(viewKey)) {
    res.status(200).json({ error: 'Invalid task body: expected { collectionId, viewKey }', dropped: true });
    return;
  }

  try {
    const outcome = await previewBuildService.run({ collectionId, viewKey });
    res.status(200).json(outcome);
  } catch (error) {
    // Infrastructure failures before the build could record anything (e.g. the
    // DB was down while claiming it) are worth a retry.
    const classified = classifyError(error);
    log.error('feed-data-view-preview', `/run/preview unhandled error (collection ${collectionId}, view ${viewKey})`, undefined, error);
    res.status(httpStatusFor(classified.category)).json({ status: 'failed', message: classified.message });
  }
}
