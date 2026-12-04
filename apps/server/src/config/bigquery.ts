// apps/server/src/config/bigquery.ts
import { Storage } from '@google-cloud/storage';

/**
 * Search Term Grader's Cloud Storage client and BigQuery locations. Its BigQuery client is
 * argosBigQuery() in services/bigquery.
 */

export const storage = new Storage({
  projectId: "argos-31415",
});

export const STG_DATASET = 'search_term_grader';
export const STG_FACT_TABLE = 'search_terms_daily';
export const STG_FACT_FQN = `${"argos-31415"}.${STG_DATASET}.${STG_FACT_TABLE}`;

export const STG_BUCKET = 'search-term-grader-staging';
export const STG_STAGING_PREFIX = 'staging';
export const STG_EXPORTS_PREFIX = 'exports';