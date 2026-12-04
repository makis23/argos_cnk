// apps/server/src/modules/checks/checks/conversion-tracking-data-quality/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).
// No shared sources: the fault is in the campaign's own tracking, and the payload carries the
// totals plus the account context that separates "this campaign" from "this whole account".

import type { IssueAnalysisCheckProfile } from '@argos/types';

export const conversionTrackingDataQualityProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    "One issue per ENABLED Google Ads campaign that spent at least $50 over the last 37 days and recorded no conversion value. Either the tracking is broken or the spend is wasted. Until that is settled, every cost-of-sale figure that includes this campaign is wrong, which is why this check is the first thing to look at when another check's numbers seem off.",
    'payload.flagType is the issue discriminator and has two values. no_revenue means nothing was recorded at all: no conversions and no value. pixel_without_value means conversions were counted but carried no value, so the tag fires and reports a conversion with no number attached. They have different fixes, and a campaign can move from one to the other while the problem is being worked on, which is why they are separate issues rather than one.',
    'Measured 9 October 2026: pixel_without_value has no live example in the portfolio. Both current issues are no_revenue. The branch is written and tested but unproven against real data.',
    'payload.campaignsWithValueOnAccount is how many other campaigns on the same account did record conversion value over the same window. Above zero points at this campaign rather than at the whole property, which is the first thing to establish: a sitewide tag break looks completely different from one campaign with a broken destination.',
    "payload.skipped: campaigns that also recorded no conversion value but were not raised, and why. below_spend_floor (under $50 over 37 days); too_few_expected_conversions (the account's own conversion rate expected under 3 conversions from this campaign's clicks, so a zero says nothing); too_few_clicks (only on the account-wide break, where there is no rate and 50 clicks is the floor instead).",
    "No conversion-lag adjustment is applied, and that is deliberate. The question is whether conversion value is exactly zero, and multiplying nothing by a lag factor still gives nothing. It also means this check's answer does not drift between runs the way a lag-adjusted figure does.",
    'Performance Max is in scope. A PMax campaign that has never converted was covered by no check, because Inefficient PMax Spend needs a baseline to compare against and a campaign that never converted has none.',
    'Conversion Rate Drop Check and Brand Search Underperforming Check both hand their zero-conversion case here. This check is a backstop, not a substitute: it needs 37 days of zero where they need 7, so a drop they catch is caught weeks earlier, and a campaign that falls to zero and recovers inside a month is seen by neither.',
    'Severity: high at $1,000 or more of spend, medium between $50 and $1,000. Never critical: a data-trust problem caps at high. Spend is what is at risk while the tracking is unresolved.',
    "Measures: spend_37d (primary), clicks_37d, conversions_37d, expected_conversions_37d. The last is how many conversions the account's own rate expected from this campaign's clicks, and it is what decides a no_revenue issue: 3 or more. It is absent on a pixel_without_value issue and on the account-wide break. payload.accountConversionRate is the rate it was judged against, and payload.accountWideBreak means the account recorded nothing at all, so the 50-click test was used instead.",
    'Conversion tracking changes do not appear in Google Ads change history as campaign edits, so change history is usually silent on the cause. Look at the conversion actions and the site tag rather than the campaign.',
  ].join('\n'),
  changeResourceTypes: ['CAMPAIGN', 'AD'],
  products: null,
};
