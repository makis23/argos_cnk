// packages/types/src/checks/elevated-spend.ts
//
// Elevated Spend: a reporting label on course to finish the month spending more than its
// cost-of-sale target allows. Google Ads only; the Microsoft half of the legacy alert is dropped.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/964296714

import type { GoogleAdsAccountTarget } from './account-health';

/**
 * One Google Ads account paired with ONE of its websites. Unlike every other Google check, which
 * pins a shared account to a single website, this check runs once per account and website: the
 * cost-of-sale target is read per site_id and the spec makes website_id part of the grain, so a
 * shared account's two websites are two runs with two sets of issues.
 *
 * `sharedAccount` is what turns the site_<websiteId> campaign-label filter on. An account serving
 * one website ignores site_ labels, because every campaign in it belongs to that website.
 */
export interface ElevatedSpendTarget extends GoogleAdsAccountTarget {
  sharedAccount: boolean;
}

/** One day of a label's pooled spend and revenue. Days with no activity are absent, not zero. */
export interface ElevatedSpendDay {
  /** 'YYYY-MM-DD'. */
  date: string;
  spend: number;
  /** Grossed up by the conversion_lag_automation factor for the day's age. */
  revenue: number;
}

export interface ElevatedSpendCampaign {
  campaignId: string;
  name: string;
  /** Numeric AdvertisingChannelType. Compared as a number, never as a string. */
  channelType: number;
  /** Month to date. */
  spend: number;
  /** Month to date, lag-adjusted. */
  revenue: number;
  /** The same days of last month. Mature data, so it carries no lag adjustment. */
  priorSpend: number;
  priorRevenue: number;
}

/** A reporting label with its campaigns pooled. One of these becomes one issue. */
export interface ElevatedSpendLabel {
  /** The label name with the `reporting_` prefix stripped. The key into reporting_targets. */
  tierName: string;
  /** The platform identifier, customers/{customer_id}/labels/{label_id}. Never a name. */
  resourceName: string;
  labelId: string;
  /** Month-to-date totals, the sum of `days`. */
  spend: number;
  revenue: number;
  days: ElevatedSpendDay[];
  campaigns: ElevatedSpendCampaign[];
}

export interface ElevatedSpendTierTarget {
  tierName: string;
  /** A fraction: 0.05 is a 5% cost-of-sale target. */
  target: number;
}

/** The multipliers that were applied, so the issue's revenue can be reconciled with the UI. */
export interface ElevatedSpendLagFactor {
  daysAgo: number;
  search: number;
  shopping: number;
}

/** A campaign under the label, carried in the payload so the reader can start somewhere. */
export interface ElevatedSpendCampaignShare {
  campaignId: string;
  name: string;
  spend: number;
  revenue: number;
  priorSpend: number;
  priorRevenue: number;
}

/** Why a label that was evaluated produced no issue. */
export type ElevatedSpendSkipReason = 'no_target' | 'under_threshold';

export interface ElevatedSpendSkipped {
  tierName: string;
  reason: ElevatedSpendSkipReason;
  spend: number;
  detail: string;
}

export interface ElevatedSpendFinding {
  label: ElevatedSpendLabel;
  targetCos: number;
  /** Month-to-date cost of sale: spend divided by revenue. Null when there is no revenue. */
  cos: number | null;
  /** cos divided by targetCos. Null when there is no revenue. */
  cosRatio: number | null;
  /** Days the run rate averaged over: 7, or every day so far when fewer have elapsed. */
  runRateDays: number;
  runRateSpendPerDay: number;
  runRateRevenuePerDay: number;
  projectedSpend: number;
  projectedRevenue: number;
  /** Projected spend minus what the target would allow. Always above the threshold. */
  atRisk: number;
  /** At risk as a share of projected spend. 1 when there is no revenue. Sets severity. */
  overspendShare: number;
  /** The greater of $500 and 20% of projected spend. */
  threshold: number;
  daysElapsed: number;
  daysRemaining: number;
  daysInMonth: number;
}

export interface ElevatedSpendDetection {
  findings: ElevatedSpendFinding[];
  skipped: ElevatedSpendSkipped[];
}

/** Stored as the elevated_spend issue payload. */
export interface ElevatedSpendPayload {
  accountId: string;
  clientName: string;
  websiteId: number;
  websiteName: string;
  platform: 'google_ads';
  tierName: string;
  labelId: string;
  monthStart: string;
  windowEnd: string;
  /** The same days of last month, the comparison the campaign figures are against. */
  priorMonthStart: string;
  priorMonthEnd: string;
  daysElapsed: number;
  daysRemaining: number;
  daysInMonth: number;
  spendToDate: number;
  revenueToDate: number;
  runRateDays: number;
  runRateSpendPerDay: number;
  runRateRevenuePerDay: number;
  projectedSpend: number;
  projectedRevenue: number;
  atRisk: number;
  overspendShare: number;
  threshold: number;
  /** Null when the label earned nothing this month. */
  cos: number | null;
  targetCos: number;
  cosRatio: number | null;
  /** The campaigns carrying the label, largest spend first, this month against last. */
  campaigns: ElevatedSpendCampaignShare[];
  /** True when conversion_lag_automation had rows, so revenue is grossed up. */
  lagAdjusted: boolean;
  /** The multipliers used, most recent day first. Empty when nothing was adjusted. */
  lagFactors: ElevatedSpendLagFactor[];
  /** Capped at medium: the lag table could not be read and revenue is understated. */
  partialRun: boolean;
  /** Shared account only: campaigns with a reporting_ label but no site_ label. */
  campaignsWithoutSiteLabel: number;
  /** Their month-to-date spend, which is what says whether the count matters. */
  spendWithoutSiteLabel: number;
  /** The account's other labels that were evaluated and raised nothing. */
  skipped: ElevatedSpendSkipped[];
}

/** The month window a run judges against. */
export interface ElevatedSpendWindow {
  /** Yesterday, 'YYYY-MM-DD'. The last day with complete data. */
  windowEnd: string;
  /** Days of the month completed, the 1st through windowEnd. */
  daysElapsed: number;
  daysInMonth: number;
}

/**
 * An account's labels, keyed by label id. Label NAMES are not unique in Google Ads — Weaver's
 * account carries ten labels all named site_4609 — so a name resolves to a set of ids, never one.
 */
export interface ElevatedSpendAccountLabels {
  /** label id -> tier name, the `reporting_` prefix stripped. */
  reporting: Map<string, string>;
  /** label id -> website id, parsed out of `site_<websiteId>`. */
  site: Map<string, number>;
  /** tier name -> the first label id carrying it, for the issue's entity id. */
  tierLabelId: Map<string, string>;
}

export interface ElevatedSpendPoolOptions {
  customerId: string;
  labels: ElevatedSpendAccountLabels;
  /** Set when the account serves more than one website: campaigns must carry its site_ label. */
  websiteId: number | null;
  lag: ReadonlyMap<number, { search: number; shopping: number }>;
  /** Midnight UTC of the run day, for each row's age. */
  today: number;
  prior: ReadonlyMap<string, { spend: number; revenue: number }>;
}

export interface ElevatedSpendPooledLabels {
  labels: ElevatedSpendLabel[];
  /**
   * Shared account only: campaigns that carry a reporting_ label but no site_ label, so they
   * belong to neither website. Campaigns with no reporting_ label are out of scope everywhere and
   * are not counted here. A campaign with no activity in the window is not returned by a
   * segmented query at all, which is why the spend below is the figure to read.
   */
  campaignsWithoutSiteLabel: number;
  /** The month-to-date spend on those campaigns: what the site_ convention failed to place. */
  spendWithoutSiteLabel: number;
  /** The multipliers that were actually applied, most recent day first. */
  lagFactors: ElevatedSpendLagFactor[];
}
