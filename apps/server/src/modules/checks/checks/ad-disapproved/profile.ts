// apps/server/src/modules/checks/checks/ad-disapproved/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).

import type { AdDisapprovedPayload, IssueAnalysisCheckProfile } from '@argos/types';

export const adDisapprovedProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per live (enabled all the way up) Google Ads ad or Performance Max asset that is DISAPPROVED — not in review, not under appeal — and either served 100+ impressions in the 30 days before it was first seen, or is an ad whose ad group has no approved ad left.',
    'payload.kind: "ad" or "asset"; payload.surface: ad_group_ad or asset_group_asset; payload.resourceName / itemId / itemType / itemLabel identify it.',
    'payload.topics: the policy topics Google gave (topic, PolicyTopicEntryType). payload.approvalStatus / reviewStatus as Google returned them.',
    'payload.raisedBy: "impressions" (100+ in the window) and/or "no_approved_ad" (the ad group has nothing approved left, so it stopped serving).',
    'payload.windowStart / windowEnd: the 30 days before first seen. payload.metrics: impressions, conversions, conversion value in that window; null when the metrics query failed (metricsUnavailableReason).',
    'payload.adGroupEnabledAds / adGroupApprovedAds (ads only): how many enabled ads the ad group has and how many are approved.',
    'payload.siteLabelWebsiteId: the website from the campaign\'s site_<id> label, when it has one. On an account shared by several websites the issue is filed under the account\'s pinned website.',
    'Policy Manager cannot be deep-linked; payload.accountId (formatted) is how a specialist finds the account.',
    'Severity: high when the ad group has no approved ad or the item earned conversion value in the window; medium otherwise.',
    'Measures: impressions_30d_before (primary), conversions_30d_before, conversion_value_30d_before (absent when metrics were unavailable).',
    'sources.google_ads_policy (ads only) adds the evidence Google attached to each topic, e.g. the broken URL and HTTP code for DESTINATION_NOT_WORKING, and where the topic applies.',
  ].join('\n'),
  changeResourceTypes: ['AD', 'AD_GROUP_AD', 'AD_GROUP', 'ASSET', 'ASSET_GROUP_ASSET', 'CAMPAIGN'],
  products: null,
  sources: [
    {
      // The evidence behind the topics. Performance Max assets are not read by the shared source yet.
      source: 'google_ads_policy',
      params: (issue) => {
        const p = issue.payload as AdDisapprovedPayload;
        if (p?.kind !== 'ad' || !p.itemId) return null;
        return { customerId: p.accountId, campaignIds: [p.campaignId], adIds: [p.itemId] };
      },
    },
  ],
};
