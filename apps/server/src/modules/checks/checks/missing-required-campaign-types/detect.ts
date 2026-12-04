// apps/server/src/modules/checks/checks/missing-required-campaign-types/detect.ts
//
// The rule, pure. Spec 968818706, "Presence tests".
//
// Two tests, both on the current structure rather than on a window:
//   Brand Search          an ENABLED SEARCH campaign classified Brand
//   non-brand PMax        an ENABLED PERFORMANCE_MAX campaign NOT classified Brand
//
// A Brand-Included campaign satisfies the Performance Max test. It is a non-brand campaign that
// also takes brand terms, which is why it has its own class rather than being folded into Brand:
// Dungarees' 13 Performance Max campaigns are named (Brand-Included) and are the whole of its
// non-brand Performance Max coverage.
//
// The classification is the one Brand Terms In Non-Brand Campaigns uses — name and labels joined,
// /brand/i and not /non.?brand/i, with Brand-Included taken out first — and it replaces the
// legacy /brand:/i colon rule (change 4). Measured 3 October 2026, the colon rule matched 86
// Search campaigns while 149 more contained "brand" without a colon and 5 matched only through a
// Non-Brand spelling. Biddy Murphy's "[SB] Branded Search" was a false positive under it.
//
// The legacy Performance Max test did not look at the classification at all: any Performance Max
// campaign satisfied it, brand or not.

import type {
  MissingCampaignType,
  MissingCampaignTypesCampaign,
  MissingCampaignTypesClass,
  MissingCampaignTypesDetection,
} from '@argos/types';

/** AdvertisingChannelType, as the NUMBERS google-ads-api 24.1.0 returns. */
export const SEARCH = 2;
export const PERFORMANCE_MAX = 10;

/**
 * Campaigns explicitly marked Brand-Included are intentionally open to brand terms. The marker is
 * tested first, so it wins over both "brand" and "non-brand" elsewhere in the name.
 */
export function classify(name: string, labelNames: readonly string[]): MissingCampaignTypesClass {
  const combined = [name, ...labelNames].join(' ');
  if (/brand[\s_-]*included/i.test(combined)) return 'brand_included';
  if (/brand/i.test(combined) && !/non.?brand/i.test(combined)) return 'brand';
  return 'non_brand';
}

export function detect(
  campaigns: readonly MissingCampaignTypesCampaign[],
): MissingCampaignTypesDetection {
  const hasBrandSearch = campaigns.some(
    (campaign) => campaign.channelType === SEARCH && campaign.classification === 'brand',
  );
  const hasNonBrandPmax = campaigns.some(
    (campaign) => campaign.channelType === PERFORMANCE_MAX && campaign.classification !== 'brand',
  );

  const missing: MissingCampaignType[] = [];
  if (!hasBrandSearch) missing.push('brand_search');
  if (!hasNonBrandPmax) missing.push('nonbrand_pmax');

  return { hasBrandSearch, hasNonBrandPmax, missing };
}

/** Spec, Severity Rule. Both absent is high, one is medium. Capped at high: coverage, not outage. */
export function severityFor(missingTypeCount: number): 'high' | 'medium' {
  return missingTypeCount >= 2 ? 'high' : 'medium';
}

export const TYPE_LABEL: Record<MissingCampaignType, string> = {
  brand_search: 'brand Search campaign',
  nonbrand_pmax: 'non-brand Performance Max campaign',
};
