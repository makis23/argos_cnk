// apps/server/src/modules/checks/checks/feed-quality/product-type-delimiters/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).
// No shared sources: Google does not flag an empty product_type tier, so it has nothing to explain.

import type { IssueAnalysisCheckProfile } from '@argos/types';

export const feedProductTypeDelimitersProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per Merchant Center account while any product has a product_type starting or ending with ">" (Feed Quality Check rule "product-type-delimiters"), from the BigQuery export snapshot on payload.snapshotDate. A leading or trailing ">" means an empty tier: the value was built by joining fields and one of them was empty.',
    'payload.patterns: affected values grouped by where the empty tier is and the first real tier, e.g. \'starts with ">" · first tier "Other"\'. One dominant pattern usually means one template or transformer builds them all.',
    'payload.samples: up to 50 affected products with the product_type value as sent (value) and title.',
    'Where product_type is built matters: the source platform (e.g. a Shopify category path), a feed file, or a Feed Data Tool transformer that concatenates fields — feedPipeline.transformersChanged shows the rules, including ones that set product_type.',
    'Impact: product_type drives Shopping / PMax product groups and custom segmentation; a broken tier puts products in the wrong group. Google does not flag it itself.',
    'Measures: affected_products, total_products, affected_pct.',
    'issue.firstSeen is when this check first found the problem; the check is new, so the problem may be much older.',
  ].join('\n'),
  changeResourceTypes: [],
  products: 'listed',
};
