// apps/server/src/services/bigquery/client.ts
//
// BigQuery access. Argos reads two projects, each with its own identity:
//   - argos-31415: Argos' own datasets (Search Term Grader), with the server's default credentials.
//   - feed-storage: the Merchant Center exports (Products_<merchantId>…), with the feed-downloader
//     service account in GMC_CREDENTIALS.
import { BigQuery } from '@google-cloud/bigquery';
import env from '../../config/env';

export const ARGOS_BIGQUERY_PROJECT = 'argos-31415';
export const FEED_STORAGE_BIGQUERY_PROJECT = 'feed-storage';

let argos: BigQuery | null = null;
let feedStorage: BigQuery | null = null;

/** BigQuery on argos-31415. */
export function argosBigQuery(): BigQuery {
  argos ??= new BigQuery({ projectId: ARGOS_BIGQUERY_PROJECT });
  return argos;
}

/** BigQuery on feed-storage, where the Merchant Center exports land. */
export function feedStorageBigQuery(): BigQuery {
  feedStorage ??= new BigQuery({ projectId: FEED_STORAGE_BIGQUERY_PROJECT, credentials: JSON.parse(env.GMC_CREDENTIALS) });
  return feedStorage;
}
