// packages/types/src/shared/data-sources.ts
//
// Shared data sources (apps/server/src/modules/shared/data/<source>/): external reads any
// feature can use — the issue detail page, checks, reports. Each read returns its data in a
// DataSourceResult, so a caller always knows when and how fresh the data is.

/** Every shared source. Add the key here when you add a source folder. */
export type DataSourceKey =
  | 'merchant_issue_resolution'
  | 'google_ads_policy'
  | 'google_ads_auction_insights'
  | 'google_ads_search_terms'
  | 'pagespeed';

/** 'live': read from the API now (or from a cache of minutes). 'snapshot': read from stored data. */
export type DataSourceFreshness = 'live' | 'snapshot';

export interface DataSourceResult<T> {
  source: DataSourceKey;
  freshness: DataSourceFreshness;
  /** ISO 8601 UTC: when the API was read (a cached result keeps its original time). */
  fetchedAt: string;
  data: T;
}

/** Inclusive 'YYYY-MM-DD' dates. */
export interface SourceDateRange {
  from: string;
  to: string;
}

// ── Merchant Center issue resolution (Merchant API issueresolution/v1) ──────

export type MerchantIssueSeverity = 'ERROR' | 'WARNING' | 'INFO' | 'SEVERITY_UNSPECIFIED';

/** One step Google offers for an issue: a link to Merchant Center, a help page or an appeal. */
export interface MerchantIssueAction {
  label: string;
  /** Null for actions that only exist inside Merchant Center's own UI. */
  url: string | null;
  /** ExternalAction type or built-in action type, e.g. 'REVIEW_PRODUCT_ISSUE_IN_MERCHANT_CENTER', 'EDIT_ITEM_ATTRIBUTE'. */
  type: string | null;
  isAvailable: boolean;
  /** Why the action is unavailable, as Google words it. */
  unavailableReasons: string[];
}

/** One issue as Google explains it to the merchant. */
export interface MerchantRenderedIssue {
  title: string;
  severity: MerchantIssueSeverity;
  /** e.g. "Limits visibility in United States". */
  impact: string | null;
  /** Per-region detail of the impact, e.g. "Free listings" / "Shopping ads" in a list of countries. */
  impactBreakdowns: Array<{ regions: string[]; details: string[] }>;
  /** Google's explanation and fix steps, as plain text (the API returns HTML; tags are stripped). */
  detail: string | null;
  actions: MerchantIssueAction[];
}

export interface MerchantProductIssues {
  /** Merchant API v1 product id: `{contentLanguage}~{feedLabel}~{offerId}`. */
  productId: string;
  issues: MerchantRenderedIssue[];
}

// ── Google Ads policy (ad_group_ad.policy_summary) ──────────────────────────

/** One policy topic on an ad, with the evidence Google attached. */
export interface GoogleAdsPolicyTopic {
  /** e.g. 'DESTINATION_NOT_WORKING'. */
  topic: string;
  /** PolicyTopicEntryType name, e.g. 'PROHIBITED', 'LIMITED'. */
  type: string;
  /** Evidence flattened to readable lines, e.g. 'Destination not working: https://… (HTTP 404, mobile)'. */
  evidence: string[];
  /** Where the topic applies, e.g. 'Restricted in 3 of 12 targeted countries'. */
  constraints: string[];
}

export interface AdPolicyOptions {
  campaignIds?: string[];
  adIds?: string[];
  /** Most rows returned; default 100. */
  limit?: number;
}

export interface GoogleAdsAdPolicy {
  campaignId: string;
  campaignName: string;
  adGroupId: string;
  adGroupName: string;
  adId: string;
  /** AdType name, e.g. 'RESPONSIVE_SEARCH_AD'. */
  adType: string;
  /** PolicyApprovalStatus name, e.g. 'DISAPPROVED'. */
  approvalStatus: string;
  /** PolicyReviewStatus name, e.g. 'REVIEWED', 'UNDER_APPEAL'. */
  reviewStatus: string;
  finalUrls: string[];
  topics: GoogleAdsPolicyTopic[];
}

// ── Google Ads auction insights ─────────────────────────────────────────────

/** One competitor domain (or 'You') in a campaign's auctions. Rates are fractions (0.25 = 25%); null when Google withheld the value. */
export interface AuctionInsightRow {
  domain: string;
  impressionShare: number | null;
  overlapRate: number | null;
  outrankingShare: number | null;
  positionAboveRate: number | null;
  topOfPageRate: number | null;
  absoluteTopOfPageRate: number | null;
}

export interface AuctionInsights {
  campaignId: string;
  range: SourceDateRange;
  rows: AuctionInsightRow[];
}

// ── Google Ads search terms (search_term_view) ──────────────────────────────

export interface SearchTermOptions {
  campaignIds?: string[];
  adGroupIds?: string[];
  /** Most rows returned, by cost; default 50. */
  limit?: number;
}

export interface SearchTermRow {
  searchTerm: string;
  /** SearchTermTargetingStatus name: 'ADDED', 'EXCLUDED', 'ADDED_EXCLUDED', 'NONE'. */
  status: string;
  campaignId: string;
  campaignName: string;
  adGroupId: string;
  adGroupName: string;
  impressions: number;
  clicks: number;
  /** Account currency, not micros. */
  cost: number;
  conversions: number;
  conversionValue: number;
}

export interface SearchTerms {
  range: SourceDateRange;
  /** Sorted by cost, highest first; at most the requested limit. */
  rows: SearchTermRow[];
  /** True when there were more rows than the limit. */
  truncated: boolean;
}

// ── PageSpeed Insights (Lighthouse lab data + Chrome UX Report field data) ──

export type PageSpeedStrategy = 'mobile' | 'desktop';

/** A field (real user) metric at the 75th percentile, with Google's FAST / AVERAGE / SLOW verdict. */
export interface PageSpeedFieldMetric {
  p75: number;
  category: string;
}

export interface PageSpeedReport {
  url: string;
  /** The URL Lighthouse ended on, after redirects. */
  finalUrl: string;
  strategy: PageSpeedStrategy;
  /** Lighthouse performance score, 0–100. */
  performanceScore: number | null;
  /** Lab metrics from one Lighthouse run, in ms (cls is unitless). */
  lab: {
    lcpMs: number | null;
    fcpMs: number | null;
    tbtMs: number | null;
    cls: number | null;
    speedIndexMs: number | null;
    serverResponseMs: number | null;
  };
  /**
   * Real-user data for this URL from the Chrome UX Report (28 days). Null when the page has too
   * little traffic; originFallback means the numbers are for the whole site instead.
   */
  field: {
    overallCategory: string | null;
    lcpMs: PageSpeedFieldMetric | null;
    inpMs: PageSpeedFieldMetric | null;
    cls: PageSpeedFieldMetric | null;
    originFallback: boolean;
  } | null;
  /** Lighthouse's biggest savings opportunities, largest first. */
  opportunities: Array<{ id: string; title: string; savingsMs: number }>;
}
