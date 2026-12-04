// apps/server/src/modules/checks/checks/conversion-rate-drop/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).
// No shared sources: the payload carries the baseline, the window and the cost-of-sale context,
// which is what separates a tracking break from a performance fall.

import type { IssueAnalysisCheckProfile } from '@argos/types';

export const conversionRateDropProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per ENABLED non-Performance Max Google Ads campaign whose conversion rate fell at least 40% over the last seven days against its own preceding 30 days. The same clicks produce far fewer orders while spend carries on at the old rate.',
    'Tracking first, bids last. If conversions are being lost rather than not happening, every downstream number is wrong and changing bids makes it worse. payload.brokenTracking is set when conversions fell to exactly zero on 300 clicks or more, which is the clearest tracking signal this check has.',
    'payload.cvrChangePct is negative and is the primary measure: -52.3 means the rate fell by 52.3%. payload.baselineCvr and currentCvr are fractions, so 0.0579 is 5.79%.',
    'payload.consecutiveDaysDown counts trailing days whose CVR was under three-quarters of baseline. When the account has conversion-lag rows the most recent day is excluded, because its conversions are the least complete, so the streak runs over 6 days rather than 7. A streak of 6 or 7 is a sustained fall; a streak of 1 is often one bad day inside an otherwise normal week.',
    'payload.lagAdjusted says whether conversions and conversion value were grossed up by conversion_lag_automation. When true the figures already allow for conversions that have not landed yet, so re-applying any further lag adjustment double-counts.',
    'payload.likelyPromotionEnd is set when recent daily spend is under 70% of baseline. It changes the wording, not the severity: confirm a promotion ended before treating the drop as a fault.',
    "payload.cos and targetCos are fractions. targetCos comes from reporting_targets for the campaign's reporting_ tier (payload.tierName). A target of 1 or more is the ExCOS marker, meaning the tier is kept out of cost-of-sale reporting, and is read as no target rather than a 100% one.",
    'payload.skipped lists campaigns that cleared the 40% drop but were not raised. reason "insufficient_power" means the window had too few clicks to tell the drop from noise, with the clicks it had and the clicks the test wanted; measured 9 October 2026, six campaigns were dropped this way and three had fallen more than 60%. reason "recovering" means the drop is there across the window but the latest day is already back at three-quarters of baseline, so there is nothing to act on today.',
    'Severity: high when conversions fell to zero on 300 clicks or more, when the drop is 50% or worse, or when cost of sale is more than three times target. Medium otherwise. A campaign whose cost-of-sale ratio is still under 1 caps at medium however far its conversion rate fell, because it is still making money at target; a tracking break is never capped, since with no conversions there is no cost of sale to be inside. Never critical: that is reserved for outages. Every level came down one on 13 October 2026, after the first three days of production opened 13 issues, 7 of them critical.',
    'Measures: cvr_change_pct (primary), recent_clicks, consecutive_days_down, and cos_ratio when the campaign earned something and has a target.',
    'The query filters on spend above zero, so a day with no spend is absent rather than zero. A campaign that pauses mid-window loses those days from both the day count and the streak, and the days either side read as consecutive.',
    'Conversion Tracking Data Quality Check is the backstop for a campaign that has gone fully to zero and stayed there. It needs 37 days of zero where this check needs 7, so a drop caught here is caught weeks earlier, and a campaign that falls to zero and recovers inside a month is seen by neither.',
  ].join('\n'),
  changeResourceTypes: ['CAMPAIGN', 'AD_GROUP', 'AD', 'CAMPAIGN_CRITERION'],
  products: null,
};
