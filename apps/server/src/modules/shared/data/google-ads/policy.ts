// apps/server/src/modules/shared/data/google-ads/policy.ts
//
// Why Google limits or disapproves ads: each ad's policy topics with the evidence and
// constraints Google attached (ad_group_ad.policy_summary). Performance Max assets are not
// read yet (asset_group_asset carries the same summary; add it here when a feature needs it).

import { enums } from 'google-ads-api';
import type { AdPolicyOptions, DataSourceResult, GoogleAdsAdPolicy, GoogleAdsPolicyTopic } from '@argos/types';
import { liveSource } from '../source';
import { customerDigits, enumName, gaql, idList, text } from './query';

const TTL_MS = 15 * 60 * 1000;
const DEFAULT_LIMIT = 100;

/** The parts of a policy topic entry this file reads (snake_case, as the library returns them). */
interface RawEvidence {
  website_list?: { websites?: string[] };
  text_list?: { texts?: string[] };
  language_code?: string;
  destination_text_list?: { destination_texts?: string[] };
  destination_mismatch?: { url_types?: unknown[] };
  destination_not_working?: {
    expanded_url?: string;
    device?: unknown;
    last_checked_date_time?: string;
    dns_error_type?: unknown;
    http_error_code?: unknown;
  };
}
interface RawConstraint {
  country_constraint_list?: { total_targeted_countries?: unknown; countries?: Array<{ country_criterion?: string }> };
  reseller_constraint?: unknown;
  certificate_missing_in_country_list?: { countries?: unknown[] };
  certificate_domain_mismatch_in_country_list?: { countries?: unknown[] };
}
interface RawEntry {
  topic?: string;
  type?: unknown;
  evidences?: RawEvidence[];
  constraints?: RawConstraint[];
}
interface Row {
  campaign?: { id?: unknown; name?: string };
  ad_group?: { id?: unknown; name?: string };
  ad_group_ad?: {
    ad?: { id?: unknown; type?: unknown; final_urls?: string[] };
    policy_summary?: { approval_status?: unknown; review_status?: unknown; policy_topic_entries?: RawEntry[] };
  };
}

function evidenceLines(evidence: RawEvidence): string[] {
  const lines: string[] = [];
  if (evidence.website_list?.websites?.length) lines.push(`Websites: ${evidence.website_list.websites.join(', ')}`);
  if (evidence.text_list?.texts?.length) lines.push(`Text: ${evidence.text_list.texts.join(' | ')}`);
  if (evidence.language_code) lines.push(`Language: ${evidence.language_code}`);
  if (evidence.destination_text_list?.destination_texts?.length) {
    lines.push(`Destination text: ${evidence.destination_text_list.destination_texts.join(' | ')}`);
  }
  if (evidence.destination_mismatch?.url_types?.length) {
    const types = evidence.destination_mismatch.url_types.map((t) => enumName(enums.PolicyTopicEvidenceDestinationMismatchUrlType, t));
    lines.push(`Destination mismatch: ${types.join(', ')}`);
  }
  const broken = evidence.destination_not_working;
  if (broken) {
    const details = [
      broken.http_error_code ? `HTTP ${text(broken.http_error_code)}` : null,
      broken.dns_error_type ? `DNS ${enumName(enums.PolicyTopicEvidenceDestinationNotWorkingDnsErrorType, broken.dns_error_type)}` : null,
      broken.device ? enumName(enums.PolicyTopicEvidenceDestinationNotWorkingDevice, broken.device) : null,
      broken.last_checked_date_time ? `checked ${broken.last_checked_date_time}` : null,
    ].filter(Boolean);
    lines.push(`Destination not working: ${broken.expanded_url ?? '(no url)'}${details.length ? ` (${details.join(', ')})` : ''}`);
  }
  return lines;
}

function constraintLines(constraint: RawConstraint): string[] {
  const lines: string[] = [];
  const countries = constraint.country_constraint_list;
  if (countries) {
    const list = (countries.countries ?? []).map((c) => c.country_criterion).filter(Boolean);
    const total = countries.total_targeted_countries ? ` of ${text(countries.total_targeted_countries)} targeted` : '';
    lines.push(`Restricted in ${list.length}${total} countries${list.length ? ` (${list.slice(0, 10).join(', ')})` : ''}`);
  }
  if (constraint.reseller_constraint) lines.push('Restricted for resellers');
  if (constraint.certificate_missing_in_country_list) {
    lines.push(`Certificate missing in ${constraint.certificate_missing_in_country_list.countries?.length ?? 0} countries`);
  }
  if (constraint.certificate_domain_mismatch_in_country_list) {
    lines.push(`Certificate domain mismatch in ${constraint.certificate_domain_mismatch_in_country_list.countries?.length ?? 0} countries`);
  }
  return lines;
}

export function toPolicyTopic(entry: RawEntry): GoogleAdsPolicyTopic {
  return {
    topic: text(entry.topic),
    type: enumName(enums.PolicyTopicEntryType, entry.type),
    evidence: (entry.evidences ?? []).flatMap(evidenceLines),
    constraints: (entry.constraints ?? []).flatMap(constraintLines),
  };
}

/**
 * Ads that are not fully approved (disapproved, limited, or area-of-interest only), with their
 * policy topics. Removed ads are left out.
 */
export async function getAdPolicies(customerId: string, options: AdPolicyOptions = {}): Promise<DataSourceResult<GoogleAdsAdPolicy[]>> {
  const customer = customerDigits(customerId);
  const campaignFilter = options.campaignIds?.length ? `AND campaign.id IN (${idList(options.campaignIds)})` : '';
  const adFilter = options.adIds?.length ? `AND ad_group_ad.ad.id IN (${idList(options.adIds)})` : '';
  const limit = Math.max(1, Math.floor(options.limit ?? DEFAULT_LIMIT));
  const key = `${customer}:${campaignFilter}:${adFilter}:${limit}`;

  return liveSource('google_ads_policy', key, TTL_MS, async () => {
    const rows = await gaql<Row>(
      customer,
      `SELECT campaign.id, campaign.name, ad_group.id, ad_group.name,
              ad_group_ad.ad.id, ad_group_ad.ad.type, ad_group_ad.ad.final_urls,
              ad_group_ad.policy_summary.approval_status, ad_group_ad.policy_summary.review_status,
              ad_group_ad.policy_summary.policy_topic_entries
         FROM ad_group_ad
        WHERE ad_group_ad.status != 'REMOVED'
          AND ad_group_ad.policy_summary.approval_status IN ('DISAPPROVED', 'APPROVED_LIMITED', 'AREA_OF_INTEREST_ONLY')
          ${campaignFilter} ${adFilter}
        LIMIT ${limit}`,
      'Ad policy',
    );
    return rows.map((row) => ({
      campaignId: text(row.campaign?.id),
      campaignName: text(row.campaign?.name),
      adGroupId: text(row.ad_group?.id),
      adGroupName: text(row.ad_group?.name),
      adId: text(row.ad_group_ad?.ad?.id),
      adType: enumName(enums.AdType, row.ad_group_ad?.ad?.type),
      approvalStatus: enumName(enums.PolicyApprovalStatus, row.ad_group_ad?.policy_summary?.approval_status),
      reviewStatus: enumName(enums.PolicyReviewStatus, row.ad_group_ad?.policy_summary?.review_status),
      finalUrls: row.ad_group_ad?.ad?.final_urls ?? [],
      topics: (row.ad_group_ad?.policy_summary?.policy_topic_entries ?? []).filter((e) => e?.topic).map(toPolicyTopic),
    }));
  });
}
