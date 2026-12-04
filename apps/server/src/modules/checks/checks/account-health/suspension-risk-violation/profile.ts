// apps/server/src/modules/checks/checks/account-health/suspension-risk-violation/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).

import type { IssueAnalysisCheckProfile, SuspensionRiskPayload } from '@argos/types';

/** Sampled ads read for policy evidence. */
const MAX_ADS = 20;

export const suspensionRiskViolationProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per Google Ads account (and website) where a live ad or asset carries a policy topic Google issues strikes or suspensions for. Five surfaces are read: ads, Performance Max assets, and account-, campaign- and ad group-linked assets.',
    'payload.topics: each listed topic found, with its tier — "three_strikes" (Google\'s strike system: warning, then strikes, three strikes suspend the account) or "egregious" (suspension on detection, without warning) — the published policy and how many live items carry it.',
    'payload.samples: up to 20 rows, one per item and topic (surface, campaign, group, item id, approval status); payload.rowsBeyondSample counts the rest.',
    'payload.unlistedTopics: topics on live items that are not on the strike list; recorded for review, never flagged.',
    'payload.failedSurfaces: surfaces that failed on a partial run; the counts cover only the others, so they are a floor.',
    'Policy Manager cannot be deep-linked; payload.customerId (formatted) is how a specialist finds the account.',
    'Severity: high for any egregious topic or two or more items; medium for one item with three-strikes topics only.',
    'Measures: live_items_affected (primary), strike_eligible_topics_affected.',
    'sources.google_ads_policy adds Google\'s evidence for the sampled ads (assets are not read there yet).',
  ].join('\n'),
  changeResourceTypes: ['AD', 'AD_GROUP_AD', 'ASSET', 'ASSET_GROUP_ASSET', 'CAMPAIGN_ASSET', 'AD_GROUP_ASSET', 'CUSTOMER_ASSET', 'CAMPAIGN'],
  products: null,
  sources: [
    {
      // Ads only: the shared source reads ad_group_ad, and an ad sample's itemId is the ad id.
      source: 'google_ads_policy',
      params: (issue) => {
        const p = issue.payload as SuspensionRiskPayload;
        const adIds = [...new Set((p?.samples ?? []).filter((s) => s.surface === 'ad').map((s) => s.itemId))].slice(0, MAX_ADS);
        return p?.customerId && adIds.length ? { customerId: p.customerId, adIds } : null;
      },
    },
  ],
};
