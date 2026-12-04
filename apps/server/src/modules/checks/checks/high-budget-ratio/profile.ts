// apps/server/src/modules/checks/checks/high-budget-ratio/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).
// No shared sources: the cause is the campaign's own budget against its own spend, and the
// payload already carries both.

import type { IssueAnalysisCheckProfile } from '@argos/types';

export const highBudgetRatioProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per ENABLED Google Ads campaign holding a daily budget more than 5 times its average daily spend, or holding a budget and spending nothing at all. Nothing is broken: the budget is not describing what the campaign does, which makes account-level budget planning read wrong.',
    'The window is 28 days ending yesterday, four whole weeks so every weekday appears the same number of times. It is cut short at payload.windowStart when the budget changed (payload.lastBudgetChange) or the campaign started inside it, and payload.daysInWindow is what is left. A campaign whose budget changed under 7 days ago is not judged at all.',
    'payload.noSpend true means the campaign spent nothing across the window. The excess is then the whole budget, and payload.budgetRatio and payload.suggestedDailyBudget are null because there is no spend to scale them from. The budget_to_spend_ratio measure is not written for these.',
    'payload.avgDailySpend is averaged over payload.daysWithSpend, the days the campaign actually SPENT, not over payload.daysInWindow. The spend query filters on cost > 0, so a day with no spend is absent rather than zero; averaging over the window would understate a campaign that runs intermittently and inflate its ratio.',
    'payload.budgetRatio = currentDailyBudget / avgDailySpend, always above 5. payload.suggestedDailyBudget is three times average daily spend, rounded, NOT five: a suggestion at the threshold would re-raise on the next normal week, so the advice leaves a 40% margin.',
    "payload.currentCos / targetCos are fractions (0.05 = 5%), the campaign's cost of sale over the window against the target for its reporting_ tier (payload.tierName). Context only: it never changes whether or how an issue raises. It is there to say whether the parked budget is also losing money, which is the signal the retired High Spend Risk Non-Brand check carried. All three are null when the campaign matched no tier with a usable target, earned nothing in the window, or reporting_targets could not be read.",
    'payload.campaignUrl opens the campaign settings.',
    'payload.skipped: campaigns excluded before the ratio test, and why. shared_budget (the budget is shared, so one campaign does not own it), budget_below_floor (under $10 a day, where the ratio is noise), end_date_passed, budget_changed_recently, too_few_spending_days (fewer than 2 days with spend, too little to average), window_too_short (under 7 judgeable days, so "spent nothing" means nothing yet), under_floor (under $10 a day of excess).',
    'Performance Max is in scope. Inefficient PMax Spend does not look at budgets, so this is the only check covering parked PMax budget.',
    'Budget changes appear in change history as CAMPAIGN_BUDGET. A budget set for a seasonal peak and never brought back down is the usual cause.',
    'Severity: high when the excess daily budget is 200 or more, medium below. Never critical: this is exposure, not damage.',
    'Measures: excess_daily_budget (primary; daily budget minus three times average daily spend, or the whole budget with no spend; always 10 or more), budget_to_spend_ratio, days_with_spend.',
    'issue.firstSeen is when this check first found the gap, not when the budget was set; the check is new, so the budget is usually older.',
  ].join('\n'),
  changeResourceTypes: ['CAMPAIGN_BUDGET', 'CAMPAIGN'],
  products: null,
};
