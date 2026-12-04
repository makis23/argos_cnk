// packages/types/src/checks/budget-constrained.ts
//
// Types for the budget-constrained check (paid_search.budget_constrained): one target per Google
// Ads account (GoogleAdsAccountTarget), one issue per ENABLED campaign that is losing impressions
// to its own budget while converting better than its cost-of-sale target.
//
// Two windows are in play and they are deliberately different (spec, Lookback Period). Cost and
// conversion value are read over 30 days, because efficiency needs the volume. Lost share and
// average daily spend are read only over the days since the campaign's last budget change,
// because a budget raised three days ago did not cause the share lost twenty days ago.

/** A campaign's daily row, after the API's `metrics.cost_micros > 0` filter. */
export interface BudgetConstrainedDay {
  date: string;
  cost: number;
  conversionValue: number;
  /** Null on days Google reports no value, especially recent ones and on Shopping. */
  budgetLostImpressionShare: number | null;
}

/** One ENABLED SEARCH / SHOPPING / PERFORMANCE_MAX campaign over the window. */
export interface BudgetConstrainedCampaign {
  campaignId: string;
  /** customers/{customer_id}/campaigns/{campaign_id} — the issue's entity id. */
  resourceName: string;
  name: string;
  /** 'SEARCH' | 'SHOPPING' | 'PERFORMANCE_MAX'. */
  channelType: string;
  dailyBudget: number;
  /** True when the budget is attached to more than one campaign, so a raise moves them all. */
  explicitlyShared: boolean;
  /** reporting_ tier names with the prefix stripped — the reporting_targets key. */
  tierLabels: string[];
  /** Last day the budget amount changed ('YYYY-MM-DD'), or null if it did not in 30 days. */
  lastBudgetChange: string | null;
  days: BudgetConstrainedDay[];
}

/** A usable cost-of-sale target: a tier name on a website, with the website it came from. */
export interface BudgetConstrainedTierTarget {
  websiteId: number;
  tierName: string;
  /** A fraction, e.g. 0.11 for an 11% target. Never 0, and never 1 or more. */
  target: number;
}

/**
 * The account's monthly ceiling and how fast it is spending towards it (spec, step 10).
 *
 * `source` records which ceiling was used, because the three cases are different facts for
 * whoever reads the issue: Google Ads holds a finite cap, Argos holds a budget the specialists
 * set, or nobody has recorded one and the gate did not run.
 */
export interface BudgetConstrainedAccountBudget {
  monthlyBudget: number | null;
  source: 'google_ads' | 'argos' | 'none';
  /** Account-wide cost over the last 7 days, divided by 7. */
  dailyPace: number;
  /** Days in the current calendar month, the multiplier for the projection. */
  daysInMonth: number;
}

/** Why a campaign past the threshold was not raised. Recorded, never flagged. */
export type BudgetConstrainedSkipReason =
  | 'budget_changed_recently'
  | 'no_target'
  | 'excluded_tier_marker'
  | 'no_revenue'
  | 'cos_near_target'
  | 'under_floor'
  | 'budget_not_binding'
  | 'account_budget';

export interface BudgetConstrainedSkipped {
  campaignName: string;
  reason: BudgetConstrainedSkipReason;
  /** The tier the target came from, when one matched. */
  tierName: string | null;
  /** Why in numbers, when a number is what decided it. */
  detail?: string;
}

/** A campaign that qualifies, with everything the title, measures and payload need. */
export interface BudgetConstrainedFinding {
  campaign: BudgetConstrainedCampaign;
  /** Mean over window days where Google reported a value; null days are not counted as zero. */
  avgLostImpressionShare: number;
  /** 0.05 for brand, 0.10 for non-brand and PMax. */
  threshold: number;
  isBrand: boolean;
  /** First day judged: the day after the last budget change, or the start of the 30 days. */
  windowStart: string;
  /** Spend days inside that window. */
  windowDays: number;
  /** Mean daily spend over the window, not over the 30 days. */
  avgDailySpend: number;
  /** Cost of sale over the full 30 days. */
  currentCos: number;
  targetCos: number;
  tierName: string;
  websiteId: number;
  /** Window average daily spend x (clamped share / (1 - clamped share)). The primary measure. */
  impliedExtraDailySpend: number;
  /** Window average daily spend / (1 - clamped share) — what to raise the budget towards. */
  suggestedDailyBudget: number;
  /** Target minus current cost of sale, as a fraction. */
  cosHeadroom: number;
  /** (account daily pace + implied extra) x days in month, or null with no budget known. */
  projectedMonthSpend: number | null;
  daysWithShare: number;
}

/** Stored as the budget_constrained issue payload. */
export interface BudgetConstrainedPayload {
  accountId: string;
  clientName: string;
  websiteName: string;
  campaignId: string;
  campaignName: string;
  channelType: string;
  /** Deep link to the campaign's settings in Google Ads. */
  campaignUrl: string;
  avgLostImpressionShare: number;
  daysWithShare: number;
  /** Spend days judged: since the last budget change, or the whole 30 days. */
  daysInWindow: number;
  windowStart: string;
  /** The budget change that opened the window, or null when there was none in 30 days. */
  lastBudgetChange: string | null;
  currentDailyBudget: number;
  /** True when the budget is shared, so raising it moves every campaign on it. */
  budgetIsShared: boolean;
  avgDailySpend: number;
  /** Window average daily spend / (1 - clamped share), rounded — what to raise towards. */
  suggestedDailyBudget: number;
  currentCos: number;
  targetCos: number;
  /** The reporting_ label the target was matched on. */
  tierName: string;
  monthlyBudget: number | null;
  monthlyBudgetSource: BudgetConstrainedAccountBudget['source'];
  accountDailyPace: number;
  projectedMonthSpend: number | null;
  /**
   * Campaigns past the threshold on this account that were not raised, and why. Without this the
   * gaps are silent: a tier whose target is missing or marked ExCOS simply vanishes.
   */
  skipped: BudgetConstrainedSkipped[];
}

/** What `detect` concluded for one account. */
export interface BudgetConstrainedDetection {
  findings: BudgetConstrainedFinding[];
  /** Campaigns past the share threshold that were not raised, and why. */
  skipped: BudgetConstrainedSkipped[];
}

/** The account's cost-of-sale targets, as the check reads them. */
export interface BudgetConstrainedTierTargets {
  /** Usable targets, pinned website first so a shared account resolves to the pinned one. */
  usable: BudgetConstrainedTierTarget[];
  /** Every tier name to its raw numeric target, including the >= 1 markers that are rejected. */
  raw: Map<string, number>;
  /** False when the website has no rows at all, which the caller records as a partial run. */
  anyRows: boolean;
}
