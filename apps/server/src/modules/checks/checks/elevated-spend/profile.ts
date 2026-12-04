// apps/server/src/modules/checks/checks/elevated-spend/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).

import type { IssueAnalysisCheckProfile } from '@argos/types';

export const elevatedSpendProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per reporting label per website: a label on course to finish the month spending more than its cost-of-sale target allows. The grain is the label, not the campaign — the target is set per label, spend is pooled across every campaign carrying it, and the specialist acts on the group.',
    'payload.projectedSpend is month-to-date spend plus payload.runRateSpendPerDay times payload.daysRemaining, NOT the month-to-date average scaled up. The run rate averages the last payload.runRateDays days (7, or every day so far when fewer have elapsed) over calendar days, so a label that spends on 2 days in 7 projects at two sevenths of its spending-day rate. Projected revenue is built the same way.',
    'payload.atRisk = projectedSpend − projectedRevenue × targetCos: the money the group is on course to spend above what its target allows. It is the primary measure and always above payload.threshold, which is the greater of $500 and 20% of projected spend.',
    'payload.overspendShare = atRisk ÷ projectedSpend, and it sets severity: 0.40 or more is high, below it is medium. A share of 0.40 is a cost of sale 1.67 times target. Because share ranks like the cost-of-sale ratio, the largest dollar exposures are often medium; at_risk_amount sorts the board within a tier.',
    'payload.cos and payload.cosRatio are null when the label earned nothing this month. That is the worst case the check finds, not an absence of one: the whole projection is at risk, overspendShare is 1, severity is high, and the title takes its second form. The legacy alert excluded these by accident through a cost-of-sale condition that has been removed.',
    'payload.revenueToDate is grossed up for conversion lag before anything else: about 1.48× for the most recent day, approaching 1 as the window ages. payload.lagFactors lists the multipliers applied, so the figure can be reconciled with the Google Ads interface, which will read lower. payload.lagAdjusted false means conversion_lag_automation had no rows for the account.',
    'payload.campaigns carries each campaign under the label with spend and revenue month to date (spend, revenue) against the same days of last month (priorSpend, priorRevenue, over payload.priorMonthStart to priorMonthEnd). That pair is what separates the two causes: spend up, revenue down, or both. Last month carries no lag adjustment because its conversions have matured.',
    'payload.partialRun true means conversion_lag_automation could not be read, revenue is understated, the overspend reads worse than it is, and severity is capped at medium.',
    'payload.campaignsWithoutSiteLabel and payload.spendWithoutSiteLabel are the campaigns on a shared account that carry a reporting_ label but no site_<websiteId> label, and the month-to-date spend on them. They belong to neither website, so neither website’s labels include them — the spend is what says whether the gap matters. Campaigns with no reporting_ label are out of scope on every account and are not counted here. Both are 0 on an account serving one website, where site_ labels are ignored.',
    'payload.skipped: the account’s other labels on this website that raised nothing. no_target means reporting_targets holds no usable cost-of-sale target for the label name (a target of 1 or more is the ExCOS marker, not a 100% target); the label-to-target match is by name and nothing keeps the two sides in step, so a rename drops a label silently and this count is the only symptom. under_threshold means it is at or under target, or the at-risk amount is under the threshold.',
    'The check does not run on days 1 to 6 of the month: too little data to project from, and those runs are recorded as skipped so they close nothing. A month boundary still resets the measure — on the 7th the projection restarts from a few days of data, so an issue can close without anything being fixed.',
    'Measures: at_risk_amount (primary, dollars), overspend_share (sets severity), cos_ratio (absent with no revenue), projected_monthly_spend.',
    'There is no mute and no exception for planned overspend: a deliberate push stays open until month end. If the overspend is intended, the label’s target is what should change.',
  ].join('\n'),
  changeResourceTypes: ['CAMPAIGN', 'CAMPAIGN_BUDGET', 'AD_GROUP'],
  products: null,
};
