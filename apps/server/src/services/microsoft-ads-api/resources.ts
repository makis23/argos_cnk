// apps/server/src/services/microsoft-ads-api/resources.ts
//
// One function per Microsoft Ads operation. To add one, copy the nearest
// function and change the path, body and response key (both are on the
// operation's REST tab at learn.microsoft.com/advertising).

import type {
  MicrosoftAdsAccount,
  MicrosoftAdsCampaign,
  MicrosoftAdsLabel,
  MicrosoftAdsLabelAssociation,
  MicrosoftAdsSharedEntity,
  MicrosoftAdsSharedEntityAssociation,
} from '@argos/types';
import { MICROSOFT_ADS_API_VERSION, msAdsRequest } from './client';

const CM = `/CampaignManagement/${MICROSOFT_ADS_API_VERSION}`;
/** Microsoft's maximum PageInfo.Size. */
export const PAGE_SIZE = 1000;

async function allPages<T>(fetchPage: (pageInfo: { Index: number; Size: number }) => Promise<T[]>): Promise<T[]> {
  const all: T[] = [];
  for (let index = 0; ; index++) {
    const page = await fetchPage({ Index: index, Size: PAGE_SIZE });
    all.push(...page);
    if (page.length < PAGE_SIZE) return all;
  }
}

// ── Customer Management

export async function getAccount(accountId: string): Promise<MicrosoftAdsAccount> {
  const data = await msAdsRequest<{ Account: MicrosoftAdsAccount }>(
    'customer', `/CustomerManagement/${MICROSOFT_ADS_API_VERSION}/Account/Query`, { AccountId: accountId }, { accountId },
  );
  return data.Account;
}

// ── Campaigns

/** campaignTypes defaults to Microsoft's own default, Search only. */
export async function getCampaignsByAccountId(accountId: string, campaignTypes = ['Search']): Promise<MicrosoftAdsCampaign[]> {
  const data = await msAdsRequest<{ Campaigns: MicrosoftAdsCampaign[] }>(
    'campaign', `${CM}/Campaigns/QueryByAccountId`,
    { AccountId: accountId, CampaignType: campaignTypes.join(',') }, { accountId },
  );
  return data.Campaigns;
}

export async function getCampaignsByIds(accountId: string, campaignIds: string[], campaignTypes = ['Search']): Promise<MicrosoftAdsCampaign[]> {
  const data = await msAdsRequest<{ Campaigns: MicrosoftAdsCampaign[] }>(
    'campaign', `${CM}/Campaigns/QueryByIds`,
    { AccountId: accountId, CampaignIds: campaignIds, CampaignType: campaignTypes.join(',') }, { accountId },
  );
  return data.Campaigns;
}

// ── Labels

/** Omit labelIds to get every label in the account. */
export function getLabelsByIds(accountId: string, labelIds?: string[]): Promise<MicrosoftAdsLabel[]> {
  return allPages(async (PageInfo) => {
    const data = await msAdsRequest<{ Labels: MicrosoftAdsLabel[] }>(
      'campaign', `${CM}/Labels/QueryByIds`, { LabelIds: labelIds, PageInfo }, { accountId },
    );
    return data.Labels;
  });
}

/** One request per label: Microsoft rejects more than one label id per call (error 5426), though the docs don't say so. */
export async function getLabelAssociationsByLabelIds(accountId: string, entityType: string, labelIds: string[]): Promise<MicrosoftAdsLabelAssociation[]> {
  const all: MicrosoftAdsLabelAssociation[] = [];
  for (const labelId of labelIds) {
    all.push(...(await allPages(async (PageInfo) => {
      const data = await msAdsRequest<{ LabelAssociations: MicrosoftAdsLabelAssociation[] }>(
        'campaign', `${CM}/LabelAssociations/QueryByLabelIds`, { EntityType: entityType, LabelIds: [labelId], PageInfo }, { accountId },
      );
      return data.LabelAssociations;
    })));
  }
  return all;
}

export async function getLabelAssociationsByEntityIds(accountId: string, entityType: string, entityIds: string[]): Promise<MicrosoftAdsLabelAssociation[]> {
  const data = await msAdsRequest<{ LabelAssociations: MicrosoftAdsLabelAssociation[] }>(
    'campaign', `${CM}/LabelAssociations/QueryByEntityIds`, { EntityType: entityType, EntityIds: entityIds }, { accountId },
  );
  return data.LabelAssociations;
}

// ── Shared entities (e.g. negative keyword lists)

export async function getSharedEntities(accountId: string, sharedEntityType: string, sharedEntityScope = 'Account'): Promise<MicrosoftAdsSharedEntity[]> {
  const data = await msAdsRequest<{ SharedEntities: MicrosoftAdsSharedEntity[] }>(
    'campaign', `${CM}/SharedEntities/Query`,
    { SharedEntityType: sharedEntityType, SharedEntityScope: sharedEntityScope }, { accountId },
  );
  return data.SharedEntities;
}

export async function getSharedEntityAssociationsByEntityIds(
  accountId: string,
  entityType: string,
  entityIds: string[],
  sharedEntityType: string,
): Promise<MicrosoftAdsSharedEntityAssociation[]> {
  const data = await msAdsRequest<{ Associations: MicrosoftAdsSharedEntityAssociation[] }>(
    'campaign', `${CM}/SharedEntityAssociations/QueryByEntityIds`,
    { EntityIds: entityIds, EntityType: entityType, SharedEntityType: sharedEntityType }, { accountId },
  );
  return data.Associations;
}
