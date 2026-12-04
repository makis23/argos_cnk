// packages/types/src/checks/inefficient-pmax-spend.ts
//
// Inefficient PMax Spend: a Performance Max campaign spending without returning, judged over a
// three-day window against its own preceding eleven days.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/983465994

export interface InefficientPmaxDay {
  date: string;
  cost: number;
  clicks: number;
  conversions: number;
  /** Grossed up by the conversion_lag_automation search factor for the day's age. */
  revenue: number;
}

export interface InefficientPmaxCampaign {
  campaignId: string;
  resourceName: string;
  name: string;
  /** reporting_ tier names with the prefix stripped, in the order the campaign carries them. */
  tiers: string[];
  /** Oldest first. Only days the campaign spent: the query filters on cost above zero. */
  days: InefficientPmaxDay[];
}

/**
 * Which branch fired. Kept as the issue discriminator: one campaign can satisfy more than one in
 * principle, and an active hangover followed later by a stop loss is two problems with two fixes,
 * not one issue that changes meaning.
 *
 * reach_expansion is declared because it is part of the check's vocabulary, but nothing emits it.
 * See detect.ts.
 */
export type InefficientPmaxIssueType = 'active_hangover' | 'stop_loss' | 'reach_expansion';

export interface InefficientPmaxTierTarget {
  tierName: string;
  target: number;
}

export interface InefficientPmaxFinding {
  campaign: InefficientPmaxCampaign;
  issueType: InefficientPmaxIssueType;
  spend3d: number;
  conversions3d: number;
  /** Three-day cost of sale. Null when the campaign earned nothing in the window. */
  cos: number | null;
  /** Null when the campaign's tier carries no usable target. */
  targetCos: number | null;
  /** Null when either of the two above is null. */
  cosRatio: number | null;
  tierName: string | null;
  cpcRecent: number;
  cpcBaseline: number;
  /** Trailing days with spend and no conversions, counted back over all fourteen days. */
  consecutiveDaysNoConversion: number;
  /** Baseline conversions, the evidence that the campaign is known to convert. */
  baselineConversions: number;
}

/** A campaign that spent enough to be judged but whose tier carries no usable target. */
export interface InefficientPmaxNoTarget {
  campaignName: string;
  spend3d: number;
  /** The reporting_ tiers the campaign carries, whether or not any names a target. */
  tiers: string[];
}

/**
 * A campaign whose zero run was too short to mean anything, given how rarely it converts.
 * Recorded rather than raised (Andrew, 13 October 2026).
 */
export interface InefficientPmaxWeakZeroRun {
  campaignName: string;
  spend3d: number;
  baselineConversions: number;
  consecutiveDaysNoConversion: number;
  /** baselineConversions / 11 x days in the run, rounded to one place. */
  expectedConversions: number;
}

export interface InefficientPmaxDetection {
  findings: InefficientPmaxFinding[];
  noTarget: InefficientPmaxNoTarget[];
  weakZeroRun: InefficientPmaxWeakZeroRun[];
}

/** Stored as the inefficient_pmax_spend issue payload. */
export interface InefficientPmaxPayload {
  accountId: string;
  clientName: string;
  websiteName: string;
  campaignId: string;
  campaignName: string;
  campaignUrl: string;
  issueType: InefficientPmaxIssueType;
  windowStart: string;
  windowEnd: string;
  baselineStart: string;
  spend3d: number;
  conversions3d: number;
  cos: number | null;
  targetCos: number | null;
  cosRatio: number | null;
  tierName: string | null;
  cpcRecent: number;
  cpcBaseline: number;
  consecutiveDaysNoConversion: number;
  baselineConversions: number;
  /** True when conversion_lag_automation had rows, so conversion value is grossed up. */
  lagAdjusted: boolean;
  /** Campaigns on this account that spent enough to judge but have no usable target. */
  noTarget: InefficientPmaxNoTarget[];
  /** Campaigns whose zero run was too short to mean anything, given how rarely they convert. */
  weakZeroRun: InefficientPmaxWeakZeroRun[];
}
