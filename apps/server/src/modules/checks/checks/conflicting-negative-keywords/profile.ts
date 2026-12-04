// apps/server/src/modules/checks/checks/conflicting-negative-keywords/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).

import type { ConflictingNegativeKeywordPayload, IssueAnalysisCheckProfile } from '@argos/types';
import { last30Days } from '../../services/profile';

export const conflictingNegativeKeywordsProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per enabled keyword in an [SB] campaign × each negative keyword in scope whose text matches it (ad group negative, campaign negative, or a shared negative list attached to the campaign).',
    'payload.positive: the keyword — text, matchType (EXACT/PHRASE/BROAD), ad group and campaign ids and names, resourceName (= entityId).',
    'payload.negative: the matching negative — text, matchType, level ("ad_group" | "campaign" | "shared_set"), sharedSetId/sharedSetName for lists, resourceName (= discriminator).',
    'The rule compares keyword text to keyword text, never search queries. It does NOT prove the keyword is blocked: negatives do not match close variants, so many matched keywords keep serving.',
    'payload.impressions30d / servedLastDay / windowLastDay: the keyword’s own traffic over LAST_30_DAYS and whether it served on the window’s last day. Serving means the overlap is not stopping it; zero means tidy-up.',
    'A negative from a shared list applies to every campaign the list is attached to; a broad single-word list negative catching a long-tail keyword is usually fixed on the keyword, not the list.',
    'Query sculpting is NOT reported: an EXACT negative against a BROAD or PHRASE keyword of the same text removes one literal query and leaves the keyword serving everything else, which is deliberate. An EXACT negative against an EXACT keyword IS reported, because nothing is left. On 14 October 2026 this skip dropped 7 of 12 conflicts.',
    'payload.conflictsWithoutSiteLabel: on a shared account, conflicts in campaigns carrying no site_ label. They belong to neither website and are excluded from both runs, so a non-zero count means the account has work nobody is being shown.',
    'Two of the three issue types have never been observed live. Measured 19 October 2026: across the portfolio there are 39,143 enabled campaign-level negatives and ZERO campaign-level conflicts, so campaign_negative has no instance anywhere; of 2,401 ad-group negatives there are 4 conflicts, all on one account and all sculpting pairs, so ad_group_negative raises nothing once the skip applies. Every live issue so far is shared_list_negative. Both types are kept deliberately (Andrew, 20 October 2026) - the check reads all three levels and the portfolio changes - but treat a first instance of either as worth a human read rather than a routine fix.',
    'A conflict can come from a shared list StatBid does not own: 2 of the 8 issues on 19 October came from the Microscope.com list named ** NON-COMMERCIAL/INFORMATIONAL WORDS ** attached to an [SB] campaign on Microscope.com. Those still block the account’s own keywords so they are raised, but the fix is to change the keyword or detach the list from the campaign, never to edit a list we do not control. payload.hits[].matchedListName names the list.',
    'Measures: impressions_30d (primary; medium when > 0, low when 0), conflicts_on_account (counted after the sculpting skip, and on a shared account over this website only).',
    'issue.firstSeen is when this check first found the overlap; the check is new, so it may be older.',
  ].join('\n'),
  changeResourceTypes: [
    'AD_GROUP_CRITERION',
    'CAMPAIGN_CRITERION',
    'SHARED_SET',
    'CAMPAIGN_SHARED_SET',
    'CAMPAIGN',
    'AD_GROUP',
  ],
  products: null,
  sources: [
    {
      // The ad group's real searches: are queries containing the negative still showing (ADDED / NONE)
      // or already excluded? That is what the text-to-text rule cannot tell.
      source: 'google_ads_search_terms',
      params: (issue) => {
        const p = issue.payload as ConflictingNegativeKeywordPayload;
        if (!p?.positive?.adGroupId) return null;
        return {
          customerId: p.customerId,
          adGroupIds: [p.positive.adGroupId],
          range: last30Days(issue.lastSeen),
        };
      },
    },
  ],
};
