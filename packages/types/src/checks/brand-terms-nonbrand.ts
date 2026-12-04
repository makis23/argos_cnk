// packages/types/src/checks/brand-terms-nonbrand.ts
//
// Brand Terms In Non-Brand Campaigns: brand searches being served by a website's non-brand
// campaigns, so brand conversions are credited to non-brand.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/969146373

import type { GoogleAdsAccountTarget } from './account-health';

/**
 * One Google Ads account paired with ONE of its websites. The grain is the website, and in a
 * shared account the campaigns are divided by the site_<websiteId> label, so the two websites
 * are two runs with two issues.
 */
export interface BrandTermsTarget extends GoogleAdsAccountTarget {
  sharedAccount: boolean;
}

/** Where a brand term came from. Recorded per hit so the payload can explain the match. */
export type BrandTermSource = 'brand_keyword' | 'sb_list';

export interface BrandTerm {
  /** Lower-cased. */
  text: string;
  source: BrandTermSource;
  /** For sb_list terms, the shared set the term came from. */
  listName?: string;
}

/** Where a leaked search came from. A Performance Max hit is a category, not a query. */
export type BrandTermHitSource = 'search' | 'pmax_category';

/** One search term, as read from the API, before the rule looks at it. */
export interface BrandTermsSearchRow {
  campaignId: string;
  campaignName: string;
  adGroupName: string;
  searchTerm: string;
  /**
   * search_term_view.status as the enum NUMBER the library returns: 2 ADDED, 3 EXCLUDED,
   * 4 ADDED_EXCLUDED, 5 NONE. Null for a Performance Max category, which carries no status.
   */
  status: number | null;
  source: BrandTermHitSource;
  cost: number;
  clicks: number;
  impressions: number;
  conversions: number;
  convValue: number;
}

export interface BrandTermsHit {
  searchTerm: string;
  matchedBrandTerm: string;
  matchedSource: BrandTermSource;
  /** The shared set the brand term came from, when it came from one. */
  matchedListName: string | null;
  source: BrandTermHitSource;
  campaign: string;
  campaignId: string;
  adGroup: string;
  cost: number;
  clicks: number;
  impressions: number;
  conversions: number;
  convValue: number;
}

/** The SB branded lists one leaking campaign has attached. */
export interface BrandTermsCampaignAttachment {
  campaignId: string;
  campaignName: string;
  /** Names of the SB branded negation lists attached to the campaign. Empty means none. */
  attachedLists: string[];
}

/** A campaign classified as non-brand, with what classified it, for the payload. */
export interface BrandTermsCampaignClassification {
  campaignId: string;
  name: string;
  labels: string[];
}

export interface BrandTermsDetection {
  hits: BrandTermsHit[];
  /** Terms skipped because they are already negated (status 3 or 4). */
  alreadyNegated: number;
  /** Their conversion value, which is what the legacy alert kept reporting as live leakage. */
  alreadyNegatedValue: number;
}

/** Stored as the brand_terms_nonbrand issue payload. */
export interface BrandTermsPayload {
  accountId: string;
  clientName: string;
  websiteId: number;
  websiteName: string;
  platform: 'google_ads';
  windowStart: string;
  windowEnd: string;
  /** Every leaked term, largest conversion value first. */
  hits: BrandTermsHit[];
  leakedTermCount: number;
  campaignCount: number;
  /** Lag-free 30-day totals over the hits. */
  brandConvValue30d: number;
  brandSpend30d: number;
  brandConversions30d: number;
  /** The website's 30-day non-brand conversion value. Null when the read failed. */
  nonBrandConvValue30d: number | null;
  /** Leaked value over that total. Null when the denominator is missing or zero. */
  brandValueShare: number | null;
  /** Which SB branded lists each leaking campaign has attached. */
  campaignAttachments: BrandTermsCampaignAttachment[];
  /** False when the account holds no SB branded list at all: the next step's first branch. */
  accountHasSbList: boolean;
  /** True when the campaign_shared_set read failed, so the attachments above are unknown. */
  attachmentsUnavailable: boolean;
  /** The brand terms in use, and the token that produced source A. */
  brandTerms: BrandTerm[];
  brandToken: string;
  /**
   * Source-A terms that may be a competitor's brand rather than the client's: the brand-token
   * gate cannot separate a competitor whose name contains the token. Flagged, never excluded;
   * gating on the full website name instead was measured and drops genuine terms on most of the
   * portfolio. Misspellings kept as brand terms also appear here.
   */
  suspectBrandTerms: string[];
  /** Every campaign classified non-brand, with the labels that classified it. */
  nonBrandCampaigns: BrandTermsCampaignClassification[];
  /** Already-negated terms the legacy alert would have reported. */
  alreadyNegated: number;
  alreadyNegatedValue: number;
  /** Shared account only: campaigns dropped for carrying no site_ label. */
  campaignsWithoutSiteLabel: number;
  /** Set when a read failed and the issue rests on partial data. */
  partialReason: string | null;
}

/** The account's ENABLED campaigns, sorted into the three classes the rule uses. */
export interface BrandTermsClassifiedCampaigns {
  brandIds: Set<string>;
  nonBrand: BrandTermsCampaignClassification[];
  nonBrandIds: Set<string>;
  /** The non-brand Performance Max campaigns, which are read one at a time. */
  pmaxNonBrand: { id: string; name: string }[];
  /** Campaigns excluded as intentionally open to brand terms. */
  brandIncluded: number;
  /** Shared account only: campaigns dropped for carrying no site_ label. */
  campaignsWithoutSiteLabel: number;
}

/** Source B: the account's SB branded negation lists and every term in them. */
export interface BrandTermsSbLists {
  terms: BrandTerm[];
  /** The matching lists on the account, by shared set id. Empty means the account has none. */
  listNames: Map<string, string>;
}
