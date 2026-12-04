// apps/server/src/modules/checks/checks/budget-constrained/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).
// No shared sources: the cause is the campaign's own budget, which the payload already carries.

import type { IssueAnalysisCheckProfile } from '@argos/types';

export const budgetConstrainedProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per ENABLED Search, Shopping or Performance Max Google Ads campaign that is losing impressions to its own budget while converting better than its cost-of-sale target.',
    'Two windows. Cost and conversion value (payload.currentCos) are read over 30 days. Lost share and average daily spend are read only over payload.daysInWindow spend days since payload.windowStart, which is the day after payload.lastBudgetChange when the budget changed inside the 30 days. A campaign whose budget changed under 7 days ago is not judged at all.',
    'payload.avgLostImpressionShare: search impression share lost to budget, averaged over the window days Google reported a value (payload.daysWithShare of payload.daysInWindow; days without a value are not counted as zero). It must reach 5% for brand campaigns and 10% for non-brand and Performance Max.',
    "payload.currentCos / targetCos are fractions (0.05 = 5%). targetCos comes from reporting_targets for the campaign's reporting_ tier (payload.tierName). A campaign is only raised when it converts inside its target.",
    'payload.currentDailyBudget / avgDailySpend; payload.suggestedDailyBudget is the window average daily spend divided by the share it is not losing: what to raise towards. It is always above the current budget, because a campaign that does not spend the budget it has cannot be helped by more of it and is recorded as budget_not_binding instead. payload.budgetIsShared means the budget is attached to more than one campaign, so a raise moves them all. payload.campaignUrl opens the campaign settings.',
    "payload.monthlyBudget is the account ceiling the raise was checked against, from payload.monthlyBudgetSource: google_ads is a finite account budget, argos is the Client Management budget for this month, none means no ceiling is recorded and the check could not test it. payload.accountDailyPace is the account's last 7 days, and payload.projectedMonthSpend is what the month reaches with this raise on top.",
    'payload.skipped: other campaigns on the account past the share threshold that were not raised, and why (budget_changed_recently, no_target, excluded_tier_marker, no_revenue, cos_near_target, under_floor, budget_not_binding, account_budget). A tier with no target or an ExCOS marker drops out here instead of raising. budget_not_binding means the campaign reports losing share while spending under the budget it already has, so something other than the budget is holding its impressions back.',
    'Budget changes appear in change history as CAMPAIGN_BUDGET; a recent cut there is a likely cause.',
    'Severity: high when the implied extra daily spend is 200 or more, medium below. Never critical: this is revenue not captured, not damage done.',
    'Measures: implied_extra_daily_spend (primary, always 10 or more), budget_lost_impression_share, cos_headroom (target minus current cost of sale, as a fraction).',
    'issue.firstSeen is when this check first found the constraint; the check is new, so it may be older.',
  ].join('\n'),
  changeResourceTypes: ['CAMPAIGN_BUDGET', 'CAMPAIGN', 'CAMPAIGN_CRITERION'],
  products: null,
};
