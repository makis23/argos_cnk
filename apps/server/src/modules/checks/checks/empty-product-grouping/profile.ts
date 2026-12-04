// apps/server/src/modules/checks/checks/empty-product-grouping/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).

import type { EpgItemGroupPayload, EpgPayload, IssueAnalysisCheckProfile } from '@argos/types';
import { SHOPPING_STRUCTURE } from '../../services/profile';

const MAX_PRODUCTS = 6;

export const emptyProductGroupingProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per Shopping / Performance Max listing group (product group) that matches no eligible products.',
    'payload.kind: "listing_group" for one node, or "item_id_group" for all dead item-ID nodes under one split.',
    'payload.cause: "no_products_matched" (no product in the feed has this value) or "all_products_not_eligible" (products match but none can serve).',
    'payload.path: the listing-group tree path, e.g. custom label and product type values.',
    'payload.isCatchAll: the "everything else" node of a split.',
    'payload.conversionShare: node conversions / account conversions over 180 days (null when metrics were unavailable).',
    'payload.samples / payload.itemIds: products under the node with their status and top item-level issue; products.examples has their Merchant Center history.',
    'payload.source: "shopping" (Standard Shopping ad group) or "pmax" (Performance Max asset group).',
    'Severity reads 180 days of conversions: high at 5% or more of the account total, medium if the grouping converted at all, low otherwise. Most low issues are leftover structure or backup groupings that are empty on purpose; removing the grouping closes the issue.',
    'issue.firstSeen is when this check first found the problem; the check is new, so the problem may be older.',
  ].join('\n'),
  changeResourceTypes: SHOPPING_STRUCTURE,
  products: 'listed',
  sources: [
    {
      // Only when products match but can't serve: Google explains why each one is held back.
      source: 'merchant_issue_resolution',
      params: (issue) => {
        const p = issue.payload as EpgPayload | EpgItemGroupPayload | null;
        const notEligible = p?.kind === 'listing_group'
          ? p.cause === 'all_products_not_eligible'
          : (p?.causes?.all_products_not_eligible ?? 0) > 0;
        if (!notEligible || !issue.productsMerchantId) return null;
        return { merchantId: issue.productsMerchantId, includeAccount: false, productIds: issue.exampleProductIds.slice(0, MAX_PRODUCTS) };
      },
    },
  ],
};
