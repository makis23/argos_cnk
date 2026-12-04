// packages/types/src/checks/high-budget-ratio.ts
//
// Types for the high-budget-ratio check (paid_search.high_budget_ratio): one target per Google Ads
// account (GoogleAdsAccountTarget), one issue per ENABLED campaign whose daily budget is more than
// five times what it spends on a day it runs, or which holds a budget and spends nothing at all.

export interface HighBudgetRatioDay {
  date: string;
  cost: number;
  /** Conversion value on the day, for the cost-of-sale context in the payload. */
  conversionValue: number;
}

export interface HighBudgetRatioCampaign {
  campaignId: string;
  /** customers/{customer_id}/campaigns/{campaign_id} — the issue's entity id. */
  resourceName: string;
  name: string;
  /** 'SEARCH' | 'SHOPPING' | 'PERFORMANCE_MAX' | … */
  channelType: string;
  dailyBudget: number;
  /** A campaign on a shared budget is dropped: no single campaign owns the budget. */
  sharedBudget: boolean;
  /** Google returns 2037-12-30 for "no end date", which is not a passed end date. */
  endDate: string | null;
  /** reporting_ tier names with the prefix stripped, the reporting_targets key. Context only. */
  tierLabels: string[];
  /** When the campaign started serving, which bounds the window for a campaign with no spend. */
  startDate: string | null;
  /** Last day the budget amount changed ('YYYY-MM-DD'), or null if it did not in the window. */
  lastBudgetChange: string | null;
  /**
   * Only days with spend: the spend query filters on cost_micros > 0. Empty for a campaign that
   * spent nothing, which the campaign list still carries because it is read unsegmented.
   */
  days: HighBudgetRatioDay[];
}

/** Why a campaign was not raised. Recorded so the gaps are visible rather than silent. */
export type HighBudgetRatioSkipReason =
  | 'shared_budget'
  | 'budget_below_floor'
  | 'end_date_passed'
  | 'budget_changed_recently'
  | 'too_few_spending_days'
  | 'window_too_short'
  | 'under_floor';

/**
 * A campaign's cost of sale over the window against its tier target (spec, step 7 of the
 * Implementation Specification). Context only: it never changes whether or how an issue raises.
 * Null throughout when the campaign has no target, no revenue, or reporting_targets could not be
 * read, all of which leave the run itself untouched.
 */
/** A usable cost-of-sale target: a tier name on one of the account's websites. */
export interface HighBudgetRatioTierTarget {
  tierName: string;
  /** A fraction, e.g. 0.11 for an 11% target. Never 0, and never 1 or more. */
  target: number;
}

export interface HighBudgetRatioCostOfSale {
  /** Window cost divided by window conversion value, as a fraction. */
  currentCos: number;
  /** The tier's target, a fraction below 1. */
  targetCos: number;
  /** The reporting_ label the target was matched on. */
  tierName: string;
}

export interface HighBudgetRatioSkipped {
  campaignName: string;
  reason: HighBudgetRatioSkipReason;
  /** Why in numbers, when a number is what decided it. */
  detail?: string;
}

export interface HighBudgetRatioFinding {
  campaign: HighBudgetRatioCampaign;
  /**
   * True when the campaign spent nothing across the whole window. The excess is then the whole
   * budget, and there is no ratio or suggested budget to give.
   */
  noSpend: boolean;
  /** First day judged: the day after the last budget change, the start date, or the window start. */
  windowStart: string;
  /** Days in that window, however many the campaign spent on. */
  windowDays: number;
  /** Total cost over the number of days the campaign SPENT, not over the window. 0 with no spend. */
  avgDailySpend: number;
  daysWithSpend: number;
  /** Daily budget divided by average daily spend. Always above 5. Null with no spend. */
  budgetRatio: number | null;
  /** Daily budget minus three times average daily spend, or the whole budget with no spend. */
  excessDailyBudget: number;
  /** Three times average daily spend, rounded. Null with no spend: there is nothing to scale. */
  suggestedDailyBudget: number | null;
  /** Cost of sale against target, when both are known. Context only. */
  costOfSale: HighBudgetRatioCostOfSale | null;
}

/** Stored as the high_budget_ratio issue payload. */
export interface HighBudgetRatioPayload {
  accountId: string;
  clientName: string;
  websiteName: string;
  campaignId: string;
  campaignName: string;
  channelType: string;
  campaignUrl: string;
  currentDailyBudget: number;
  avgDailySpend: number;
  daysWithSpend: number;
  daysInWindow: number;
  windowStart: string;
  /** The budget change that opened the window, or null when there was none in the window. */
  lastBudgetChange: string | null;
  noSpend: boolean;
  budgetRatio: number | null;
  suggestedDailyBudget: number | null;
  /**
   * The parked budget is also losing money, the one signal the retired High Spend Risk Non-Brand
   * check carried. Context only, and absent when the campaign has no target or no revenue.
   */
  currentCos: number | null;
  targetCos: number | null;
  tierName: string | null;
  skipped: HighBudgetRatioSkipped[];
}

export interface HighBudgetRatioDetection {
  findings: HighBudgetRatioFinding[];
  skipped: HighBudgetRatioSkipped[];
}
