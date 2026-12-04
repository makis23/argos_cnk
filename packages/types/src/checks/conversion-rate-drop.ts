// packages/types/src/checks/conversion-rate-drop.ts
//
// Conversion Rate Drop: a campaign whose conversion rate has fallen sharply against its own
// 30-day baseline, while spend continues at the old rate.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/983105545

export interface ConversionRateDropDay {
  date: string;
  cost: number;
  clicks: number;
  /** Grossed up by the conversion_lag_automation factor for the day's age. */
  conversions: number;
  /** Grossed up by the same factor. */
  revenue: number;
}

export interface ConversionRateDropCampaign {
  campaignId: string;
  resourceName: string;
  name: string;
  /** Numeric AdvertisingChannelType. Compared as a number, never as a string. */
  channelType: number;
  channelTypeName: string;
  /** reporting_ tier names with the prefix stripped, in the order the campaign carries them. */
  tiers: string[];
  /** Oldest first. Only days the campaign spent: the query filters on cost above zero. */
  days: ConversionRateDropDay[];
}

/** Why a campaign that cleared the drop threshold was not raised. */
/**
 * 'insufficient_power': the drop is real-looking but the window has too few clicks to tell it
 * from noise. 'recovering': the drop is there over the window, but the latest day is already back
 * at three-quarters of baseline or better, so there is nothing to act on today.
 */
export type ConversionRateDropSkipReason = 'insufficient_power' | 'recovering';

export interface ConversionRateDropSkipped {
  campaignName: string;
  reason: ConversionRateDropSkipReason;
  cvrChangePct: number;
  recentClicks: number;
  /** Clicks the power gate wanted. Only for 'insufficient_power'. */
  clicksNeeded?: number;
}

/** days-ago -> the multipliers that gross up conversions and value for that day's age. */
export interface ConversionRateDropLagFactor {
  search: number;
  shopping: number;
}

export interface ConversionRateDropTierTarget {
  tierName: string;
  target: number;
}

export interface ConversionRateDropFinding {
  campaign: ConversionRateDropCampaign;
  baselineCvr: number;
  currentCvr: number;
  /** Negative. -52.3 means the conversion rate fell by 52.3%. */
  cvrChangePct: number;
  recentClicks: number;
  spend: number;
  revenue: number;
  /** Null when the campaign earned nothing in the window. */
  cos: number | null;
  /** Null when there is no target or no revenue. */
  cosRatio: number | null;
  tierName: string | null;
  targetCos: number | null;
  consecutiveDaysDown: number;
  /** Conversions fell to zero on enough clicks to mean it. Skips the statistical-power gate. */
  brokenTracking: boolean;
  /** Recent daily spend under 70% of baseline, so the drop may just be a promotion ending. */
  likelyPromotionEnd: boolean;
}

export interface ConversionRateDropDetection {
  findings: ConversionRateDropFinding[];
  skipped: ConversionRateDropSkipped[];
}

/** Stored as the conversion_rate_drop issue payload. */
export interface ConversionRateDropPayload {
  accountId: string;
  clientName: string;
  websiteName: string;
  campaignId: string;
  campaignName: string;
  channelType: string;
  campaignUrl: string;
  windowStart: string;
  windowEnd: string;
  baselineStart: string;
  baselineCvr: number;
  currentCvr: number;
  cvrChangePct: number;
  recentClicks: number;
  spend: number;
  cos: number | null;
  targetCos: number | null;
  cosRatio: number | null;
  tierName: string | null;
  consecutiveDaysDown: number;
  brokenTracking: boolean;
  likelyPromotionEnd: boolean;
  /** True when conversion_lag_automation had rows, so the figures are grossed up. */
  lagAdjusted: boolean;
  skipped: ConversionRateDropSkipped[];
}
