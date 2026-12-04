// apps/server/src/modules/checks/checks/cpc-spike/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).

import type { CpcSpikePayload, IssueAnalysisCheckProfile } from '@argos/types';
import { daysBefore } from '../../services/profile';

export const cpcSpikeProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per enabled non-Performance Max Google Ads campaign whose cost per click over the last 7 days (payload.windowStart–windowEnd, ending yesterday UTC) is at least 30% above its prior 30-day baseline (from payload.baselineStart), on at least 100 clicks, and at least 1.645 standard deviations above the baseline daily CPC (payload.zScore; 999 = flat baseline). A campaign whose baseline has fewer than 7 days with clicks is never raised: there is nothing to measure its volatility against.',
    'payload.cpcCurrent / cpcBaseline / cpcChangePct; payload.extraSpend7d = what the detection clicks cost above the baseline price.',
    'payload.vpcCurrent / vpcBaseline / vpcChangePct: revenue per click. Steady VPC with rising CPC = auction/bid story; falling VPC = revenue side (landing page, pricing, tracking) — do not recommend a bid change then.',
    'payload.trend: first two days vs last two of the window (rising / recovering / stable); payload.consecutiveDaysElevated: trailing days more than 30% above baseline.',
    'payload.cos / targetCos / cosRatio are fractions (0.05 = 5%). targetSource "label" = matched reporting_ label tier (payload.tierName); null = no reporting_ label matched a tier, so the campaign has no target and lands on the low row. There is no blended site average: it invented a target nobody set.',
    'payload.lagAdjusted: recent revenue was grossed up by conversion_lag_automation factors; false = unadjusted, which overstates cost of sale. payload.cosUnavailableReason set = targets or lag unreadable, severity forced low.',
    'payload.isBrandCampaign (by name): a brand CPC rise often means a competitor bidding on the brand.',
    'payload.lastBiddingChange is the most recent bidding change on the campaign in the last 28 days, with the fields that changed, so a self-inflicted spike is visible without opening Google Ads. Null means there was none. payload.biddingChangeKnown false means the change_event read failed, so none was looked up: absence is not evidence there was no change. Changes to a PORTFOLIO bidding strategy are not visible, only campaign-level ones.',
    'payload.skipped: campaigns on the account that looked like a spike and were not raised. seasonality_adjustment (a bidding seasonality adjustment overlapping the window covers it, so the bidding is deliberate), baseline_too_sparse (fewer than 7 baseline days with clicks), cos_under_target (the CPC rose but efficiency is not at risk). Campaigns below the 30% CPC gate are not listed: that is most of the account on any day.',
    'Severity: high = CPC ≥ +50% and COS ≥ 1.5× target; medium = COS above target; low = COS ≥ 0.8× target or no target/revenue.',
    'Measures: extra_spend_7d, cpc_change_pct, cos_ratio (absent without revenue/target), vpc_change_pct (absent when a window earned nothing).',
    'The baseline rolls: a persisting spike is absorbed and the issue closes with nothing fixed. issue.firstSeen is when this check first saw it; the check is new.',
  ].join('\n'),
  changeResourceTypes: [
    'CAMPAIGN',
    'CAMPAIGN_BUDGET',
    'AD_GROUP',
    'AD_GROUP_CRITERION',
    'AD_GROUP_BID_MODIFIER',
    'CAMPAIGN_CRITERION',
  ],
  products: null,
  sources: [
    {
      // Did a competitor enter or bid harder? Detection window against the baseline before it.
      // The API only has Search auction insights.
      source: 'google_ads_auction_insights',
      params: (issue) => {
        const p = issue.payload as CpcSpikePayload;
        if (p?.channelType !== 'SEARCH' || !p.campaignId) return null;
        return {
          customerId: p.customerId,
          campaignId: p.campaignId,
          current: { from: p.windowStart, to: p.windowEnd },
          baseline: { from: p.baselineStart, to: daysBefore(p.windowStart, 1) },
        };
      },
    },
    {
      // Which searches the expensive clicks came from in the detection window.
      source: 'google_ads_search_terms',
      params: (issue) => {
        const p = issue.payload as CpcSpikePayload;
        if (!p?.campaignId) return null;
        return {
          customerId: p.customerId,
          campaignIds: [p.campaignId],
          range: { from: p.windowStart, to: p.windowEnd },
        };
      },
    },
  ],
};
