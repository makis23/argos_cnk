// apps/server/src/modules/checks/checks/account-health/account-not-enabled/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).

import type { IssueAnalysisCheckProfile } from '@argos/types';

export const accountNotEnabledProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per Google Ads account that Google has set to CANCELED, SUSPENDED or CLOSED, read from the manager account (customer_client.status). Nothing on the account serves.',
    'payload.status / statusValue: the account status word and its enum number.',
    'payload.campaignsStopped: campaigns whose own status is ENABLED, i.e. what would be serving; null when the account refused the direct query (countUnavailableReason says why — common on cancelled accounts).',
    'payload.firstSeenNotEnabled: the date this check first saw the account stopped. The API does not carry the suspension reason; a person has to read the notice in Google Ads.',
    'payload.websites: every website the account serves. One reinstatement fixes all of them.',
    'Google cancels long-idle accounts on its own, and a client may close an account deliberately; Argos cannot tell intent from the API.',
    'Severity: critical when the stopped-campaign count was read, high when the account refused the count.',
    'Measures: days_not_enabled (since first_seen, 1 on the opening run), campaigns_stopped (absent when unread).',
  ].join('\n'),
  // Account status changes are not in change_event; campaign changes show what was running before.
  changeResourceTypes: ['CAMPAIGN', 'CAMPAIGN_BUDGET'],
  products: null,
};
