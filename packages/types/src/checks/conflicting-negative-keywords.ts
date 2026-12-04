// packages/types/src/checks/conflicting-negative-keywords.ts
//
// Types for the conflicting-negative-keywords check (paid_search.conflicting_negative_keywords_google):
// one issue per enabled [SB] keyword × negative in scope whose text matches it.

import type { NegativeKeywordLevel } from '../alerts/conflicting-negative-keywords';
import type { AdsAccountWebsite } from './account-health';
import type { GoogleAdsAccountTarget } from './index';

/**
 * One target per (account, website). The shared target service pins a shared account to one
 * website; this check's grain is the website, so it lists its own (spec, Implementation 2).
 */
export interface ConflictingNegativeKeywordsTarget extends GoogleAdsAccountTarget {
  /** The account serves more than one website, so its campaigns are divided by site_ label. */
  sharedAccount: boolean;
}

/** Stored as the issue payload. States the overlap and both match types; never claims a block. */
export interface ConflictingNegativeKeywordPayload {
  customerId: string;
  positive: {
    resourceName: string;
    criterionId: string;
    text: string;
    /** KeywordMatchType name, e.g. 'EXACT'. */
    matchType: string;
    adGroupId: string;
    adGroupName: string;
    campaignId: string;
    campaignName: string;
  };
  negative: {
    resourceName: string;
    text: string;
    matchType: string;
    level: NegativeKeywordLevel;
    /** Set when level is 'shared_set'. */
    sharedSetId: string | null;
    sharedSetName: string | null;
  };
  /** Impressions for this criterion (ad group + criterion id) over LAST_30_DAYS. */
  impressions30d: number;
  /** The keyword has impressions on the last day of the window. */
  servedLastDay: boolean;
  /** 'YYYY-MM-DD', the last day of the window in the account's time zone; null when no keyword served. */
  windowLastDay: string | null;
  /** Conflicts raised by this run, counted AFTER the sculpting skip (spec, Measures written). */
  conflictsOnAccount: number;
  /**
   * Conflicts in campaigns with no site_ label on a shared account. They belong to neither
   * website, so they are excluded; the count keeps the exclusion visible from the issue.
   */
  conflictsWithoutSiteLabel: number;
  websites: AdsAccountWebsite[];
}

/** 30-day impressions of one keyword criterion. */
export interface KeywordImpressions {
  impressions: number;
  servedLastDay: boolean;
}
