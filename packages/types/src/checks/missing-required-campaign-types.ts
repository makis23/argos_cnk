// packages/types/src/checks/missing-required-campaign-types.ts
//
// Missing Required Campaign Types: a website not running one of the two campaign types the
// Standard Account Structure requires — a brand Search campaign, and a non-brand Performance Max
// campaign.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/968818706

import type { GoogleAdsAccountTarget } from './account-health';

/**
 * One Google Ads account paired with ONE of its websites. The grain is the website, and in a
 * shared account the campaigns are divided by the site_<websiteId> label.
 */
export interface MissingCampaignTypesTarget extends GoogleAdsAccountTarget {
  sharedAccount: boolean;
}

/** How a campaign reads against the brand naming convention. */
export type MissingCampaignTypesClass = 'brand' | 'brand_included' | 'non_brand';

/** The two types the Standard Account Structure requires. */
export type MissingCampaignType = 'brand_search' | 'nonbrand_pmax';

export interface MissingCampaignTypesCampaign {
  campaignId: string;
  name: string;
  /** Numeric AdvertisingChannelType. SEARCH is 2, PERFORMANCE_MAX is 10. */
  channelType: number;
  classification: MissingCampaignTypesClass;
  labels: string[];
}

export interface MissingCampaignTypesDetection {
  hasBrandSearch: boolean;
  hasNonBrandPmax: boolean;
  missing: MissingCampaignType[];
}

/** Stored as the missing_required_campaign_types issue payload. */
export interface MissingCampaignTypesPayload {
  accountId: string;
  clientName: string;
  websiteId: number;
  websiteName: string;
  platform: 'google_ads';
  /** Which required types are absent. */
  missing: MissingCampaignType[];
  missingTypeCount: number;
  /**
   * 30-day account cost. Null when the cost query failed, which makes the run partial and drops
   * the amount from the title; it never suppresses the presence tests.
   */
  accountCost30d: number | null;
  enabledCampaignCount: number;
  /** Every enabled Search campaign, so an absent brand campaign can be told from a misnamed one. */
  searchCampaigns: MissingCampaignTypesCampaign[];
  /** Every enabled Performance Max campaign, same purpose. */
  pmaxCampaigns: MissingCampaignTypesCampaign[];
  /**
   * Whether a Merchant Center account is linked. Context for a missing Performance Max campaign
   * with no product feed; it never suppresses the issue. Null when the link could not be read.
   */
  merchantCenterLinked: boolean | null;
  /** Shared account only: campaigns dropped for carrying no site_ label. */
  campaignsWithoutSiteLabel: number;
  /** Set when a read failed and the issue rests on partial data. */
  partialReason: string | null;
}

/** The website's ENABLED campaigns, with what a shared account could not place. */
export interface MissingCampaignTypesEnabled {
  campaigns: MissingCampaignTypesCampaign[];
  /** Shared account only: campaigns dropped for carrying no site_ label. */
  campaignsWithoutSiteLabel: number;
}
