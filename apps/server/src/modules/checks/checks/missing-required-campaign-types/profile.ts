// apps/server/src/modules/checks/checks/missing-required-campaign-types/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).

import type { IssueAnalysisCheckProfile } from '@argos/types';

export const missingCampaignTypesProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per website: the website is not running a campaign type the Standard Account Structure requires. Two types are required — a brand Search campaign, which keeps competitors off the client’s own brand terms, and a non-brand Performance Max campaign, which gives broad product coverage. Nothing is broken; the account simply never bids where it should, so the risk is money not earned.',
    'This is an onboarding check. It applies from day one with no grace period and no waiver, so a new client’s missing types sit on the board as persistent issues and close as the campaigns are built. A type that is deliberately absent still stays open until the campaign exists.',
    'payload.missing lists which types are absent, and payload.missingTypeCount drives severity: both absent is high, one is medium. Never critical — this is coverage that was not built, not an outage.',
    'payload.searchCampaigns and payload.pmaxCampaigns list every ENABLED campaign of each type with its classification, so a reader can tell a genuinely absent brand campaign from one named outside the convention. Classification is on name and labels joined: brand_included matches /brand[\\s_-]*included/i and is tested first; brand is /brand/i and not /non.?brand/i; everything else is non_brand.',
    'The Performance Max test accepts a brand_included campaign. It is a non-brand campaign that also takes brand terms — Dungarees’ 13 Performance Max campaigns are named (Brand-Included) and are the whole of its non-brand Performance Max coverage. The Brand Search test requires classification brand exactly.',
    'Only ENABLED campaigns count. The legacy alert read status != REMOVED, so paused campaigns satisfied a requirement: LocalMonkey passed on 52 paused campaigns.',
    'payload.accountCost30d is the primary measure and ranks the board by what is at stake. An account with $0 over 30 days is skipped rather than raised, because a dormant account is not a structure problem. Null here means the cost query failed: the run is partial, the presence tests still ran, and the title drops the amount.',
    'payload.merchantCenterLinked is context for a missing Performance Max campaign — with no product feed there is nothing for one to run on. It never suppresses the issue. Null means the link could not be read, which does not change the run status either.',
    'payload.campaignsWithoutSiteLabel counts campaigns on a shared account carrying no site_<websiteId> label, so they belong to neither website. 0 on an account serving one website, where site_ labels are ignored.',
    'There is no spend-weighted threshold and no exclusion label. The legacy exclude_ filter dropped campaigns BEFORE the presence tests, so it could only ever make a type more missing; it never satisfied a requirement.',
    'Measures: account_cost_30d (primary, dollars; absent on a partial run), missing_type_count (1 or 2, drives severity), enabled_campaign_count.',
    'Standard Shopping (Manual CPC catch-all) is recommended by the SOP but not required, and this check does not test for it.',
  ].join('\n'),
  changeResourceTypes: ['CAMPAIGN'],
  products: null,
};
