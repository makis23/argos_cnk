// packages/types/src/checks/cpc-spike.ts
//
// Types for the CPC spike check (paid_search.cpc_spike): one target per Google Ads account
// (GoogleAdsAccountTarget), one issue per enabled non-Performance Max campaign whose cost per
// click over the last 7 days has risen sharply against its prior 30-day baseline.

/** One campaign-day row from the Google Ads daily pull (cost > 0 only). */
export interface CpcSpikeDay {
  /** 'YYYY-MM-DD'. */
  date: string;
  /** Account currency. */
  cost: number;
  clicks: number;
  /** Conversion value, lag-adjusted when the account has a conversion_lag_automation row for that day. */
  revenue: number;
}

/** One campaign with its daily rows, oldest first. */
export interface CpcSpikeCampaign {
  campaignId: string;
  /** customers/{customer_id}/campaigns/{campaign_id}, the key a seasonality adjustment lists. */
  resourceName: string;
  name: string;
  /** enums.AdvertisingChannelType value. */
  channelType: number;
  /** The campaign's reporting_ labels with the prefix stripped, in the order Google returns them. */
  tiers: string[];
  days: CpcSpikeDay[];
}

/** One usable reporting_targets row (target parsed to a positive fraction, e.g. 0.05 = 5%). */
export interface CpcSpikeTierTarget {
  websiteId: number;
  tierName: string;
  target: number;
}

/** conversion_lag_automation multipliers for one days-ago value. */
export interface CpcSpikeLagFactor {
  search: number;
  shopping: number;
}

export type CpcSpikeTrend = 'rising' | 'recovering' | 'stable';

/**
 * How the target was found. Only 'label' now: a reporting_ label matched a tier_name.
 *
 * The blended site average was removed on 13 October 2026. It averaged every tier on the website
 * when no label matched, which invented a target for a campaign that has none and raised low
 * issues off it. No label match now means no target.
 */
export type CpcSpikeTargetSource = 'label';

/** A bidding seasonality adjustment that overlaps the detection window. */
export interface CpcSpikeSeasonality {
  resourceName: string;
  name: string;
  /** 'YYYY-MM-DD', inclusive of both ends as the adjustment reports them. */
  startDate: string;
  endDate: string;
  /** Campaign resource names, for a CAMPAIGN-scoped adjustment. */
  campaigns: string[];
  /** enums.AdvertisingChannelType values, for a CHANNEL-scoped one. -1 for an unrecognised name. */
  channelTypes: number[];
}

/** The last bidding change on a campaign, from change_event. */
export interface CpcSpikeBiddingChange {
  /** 'YYYY-MM-DD'. */
  date: string;
  /** The bidding fields that changed, e.g. target_roas. */
  changedFields: string[];
}

/** Why a campaign that looked like a spike was not raised. */
export type CpcSpikeSkipReason =
  | 'seasonality_adjustment'
  | 'baseline_too_sparse'
  | 'cos_under_target';

export interface CpcSpikeSkipped {
  campaignName: string;
  reason: CpcSpikeSkipReason;
  /** Why in numbers or names, when that is what decided it. */
  detail?: string;
}

/** Stored as the cpc_spike issue payload. Money in the account currency; COS values are fractions. */
export interface CpcSpikePayload {
  customerId: string;
  campaignId: string;
  campaignName: string;
  /** enums.AdvertisingChannelType name, e.g. 'SHOPPING'. */
  channelType: string;
  /** 'YYYY-MM-DD' first and last day of the 7-day detection window. */
  windowStart: string;
  windowEnd: string;
  /** 'YYYY-MM-DD' first day of the 30-day baseline. */
  baselineStart: string;
  cpcCurrent: number;
  cpcBaseline: number;
  cpcChangePct: number;
  clicks7d: number;
  spend7d: number;
  /** What the detection clicks would have cost at the baseline CPC. */
  spendAtBaselineCpc: number;
  extraSpend7d: number;
  /** Standard deviations above the baseline daily-CPC mean; 999 for a flat baseline; null when the baseline has fewer than 7 days with clicks (gate skipped). */
  zScore: number | null;
  baselineDaysWithClicks: number;
  /** Revenue per click; null when that window earned nothing. */
  vpcCurrent: number | null;
  vpcBaseline: number | null;
  vpcChangePct: number | null;
  /** First two days of the detection window against the last two; null with fewer than 4 days. */
  trend: CpcSpikeTrend | null;
  /** Trailing days of the window with CPC more than 30% above baseline. */
  consecutiveDaysElevated: number;
  /** Detection-window cost of sale; null when the window earned nothing. */
  cos: number | null;
  targetCos: number | null;
  targetSource: CpcSpikeTargetSource | null;
  /** The matched reporting_targets tier, or null when no label matched. */
  tierName: string | null;
  cosRatio: number | null;
  /** The account has conversion_lag_automation rows, so recent revenue was grossed up. */
  lagAdjusted: boolean;
  /** Set when the targets or lag table could not be read: cost of sale is not judged and severity is low. */
  cosUnavailableReason: string | null;
  isBrandCampaign: boolean;
  /**
   * The last bidding change on this campaign in the last 28 days, so a self-inflicted spike is
   * visible without opening Google Ads. Null when there was none.
   */
  lastBiddingChange: CpcSpikeBiddingChange | null;
  /** False when the change_event read failed, which leaves the run otherwise untouched. */
  biddingChangeKnown: boolean;
  /**
   * Campaigns on this account that looked like a spike and were not raised. Only those past the
   * CPC-change gate: every campaign under it would be most of the account and tell nobody
   * anything.
   */
  skipped: CpcSpikeSkipped[];
}

/** What detection needs besides the campaign itself. */
export interface CpcSpikeDetectContext {
  customerId: string;
  windowStart: string;
  windowEnd: string;
  baselineStart: string;
  /** Usable tier targets for the account's websites, pinned website first; null when reporting_targets could not be read. */
  tiers: CpcSpikeTierTarget[] | null;
  lagAdjusted: boolean;
  /** Adjustments overlapping the detection window, already filtered by date. */
  seasonality: CpcSpikeSeasonality[];
  /** Last bidding change per campaign resource name; empty when the read failed. */
  biddingChanges: ReadonlyMap<string, CpcSpikeBiddingChange>;
  biddingChangeKnown: boolean;
  /** Set when targets or lag could not be read: cost of sale is not judged (severity low). */
  cosUnavailableReason: string | null;
}

/** A campaign that cleared every gate. */
export interface CpcSpikeDetection {
  severity: 'high' | 'medium' | 'low';
  payload: CpcSpikePayload;
}

/** One campaign's verdict: raised, recorded as not raised, or neither. */
export interface CpcSpikeResult {
  detection: CpcSpikeDetection | null;
  skipped: CpcSpikeSkipped | null;
}
