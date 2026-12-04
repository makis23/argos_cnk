// apps/server/src/modules/checks/checks/missing-required-campaign-types/services/google-ads.ts
//
// Four reads: the account's labels, its ENABLED campaigns, its 30-day cost, and whether a
// Merchant Center account is linked.
//
// The campaign query asks for ENABLED only (change 2). The legacy query reads
// `campaign.status != 'REMOVED'`, so a PAUSED campaign satisfied a requirement: on 3 October 2026
// LocalMonkey passed the check on 52 paused campaigns, and Grovemade and Poolaroo on one each.
//
// Two v24 traps met here:
//   - `merchant_center_link` no longer exists. The query fails with a GoogleAdsFailure carrying
//     an EMPTY errors array, so describeGoogleAdsError names no error code and just dumps the
//     envelope. `product_link` replaces it, with LinkedProductType.MERCHANT_CENTER = 8 — an enum
//     that skips 4 to 6.
//   - the channel type is an enum NUMBER. The legacy service compares
//     String(advertising_channel_type) to both 'SEARCH' and '2', which is why it worked at all.

import { enums } from 'google-ads-api';
import type { MissingCampaignTypesCampaign, MissingCampaignTypesEnabled } from '@argos/types';
import {
  asError,
  describeGoogleAdsError,
  googleAdsCustomer,
} from '../../../../../services/google-ads-api';
import { classify } from '../detect';

interface Row {
  label?: { id?: unknown; name?: string | null };
  campaign?: {
    id?: unknown;
    name?: string | null;
    labels?: string[] | null;
    advertising_channel_type?: unknown;
  };
  product_link?: { type?: unknown };
  metrics?: { cost_micros?: unknown };
}

const SITE_PREFIX = 'site_';

const num = (raw: unknown): number => {
  const value = Number(raw ?? 0);
  return Number.isFinite(value) ? value : 0;
};

const idOf = (resourceName: unknown): string => String(resourceName).split('/').pop() ?? '';

async function query(customerId: string, gaql: string, what: string): Promise<Row[]> {
  try {
    return (await googleAdsCustomer(customerId).query(gaql)) as unknown as Row[];
  } catch (error) {
    if (describeGoogleAdsError(error).includes('NO_DATA_TO_DISPLAY')) return [];
    throw asError(error, `${what} query failed for ${customerId}`);
  }
}

/** label id -> name. */
export async function accountLabels(customerId: string): Promise<Map<string, string>> {
  const rows = await query(customerId, 'SELECT label.id, label.name FROM label', 'Label');
  const labels = new Map<string, string>();
  for (const row of rows) {
    if (row.label?.id != null) labels.set(String(row.label.id), String(row.label.name ?? ''));
  }
  return labels;
}

/**
 * Every ENABLED campaign on the website, classified.
 *
 * In a shared account only the campaigns labelled site_<websiteId> are kept, so each website is
 * judged on its own structure; an account serving one website ignores site_ labels. The legacy
 * handler computes an all_site_ids grouping and never reads it, so Weaver is evaluated twice
 * against the same campaigns every run.
 */
export async function enabledCampaigns(
  customerId: string,
  labels: ReadonlyMap<string, string>,
  websiteId: number | null,
): Promise<MissingCampaignTypesEnabled> {
  const rows = await query(
    customerId,
    `SELECT campaign.id, campaign.name, campaign.labels, campaign.advertising_channel_type
       FROM campaign
      WHERE campaign.status = 'ENABLED'`,
    'Campaign',
  );

  const campaigns: MissingCampaignTypesCampaign[] = [];
  let campaignsWithoutSiteLabel = 0;

  for (const row of rows) {
    const campaignId = row.campaign?.id == null ? '' : String(row.campaign.id);
    if (campaignId === '') continue;
    const labelNames = (row.campaign?.labels ?? [])
      .map((resource) => labels.get(idOf(resource)) ?? '')
      .filter(Boolean);

    if (websiteId !== null) {
      const sites = labelNames
        .filter((name) => name.startsWith(SITE_PREFIX))
        .map((name) => Number(name.slice(SITE_PREFIX.length)));
      if (sites.length === 0) {
        campaignsWithoutSiteLabel += 1;
        continue;
      }
      if (!sites.includes(websiteId)) continue;
    }

    const name = String(row.campaign?.name ?? '');
    campaigns.push({
      campaignId,
      name,
      channelType: Number(row.campaign?.advertising_channel_type ?? 0),
      classification: classify(name, labelNames),
      labels: labelNames,
    });
  }
  return { campaigns, campaignsWithoutSiteLabel };
}

/**
 * The account's cost over the window, in dollars.
 *
 * The legacy handler makes no metrics call at all, so a dormant account was reported as a
 * structure problem every week. $0 is a skip, not an issue (change 3).
 */
export async function accountCost(customerId: string, from: string, to: string): Promise<number> {
  const rows = await query(
    customerId,
    `SELECT metrics.cost_micros
       FROM customer
      WHERE segments.date BETWEEN '${from}' AND '${to}'`,
    'Account cost',
  );
  let total = 0;
  for (const row of rows) total += num(row.metrics?.cost_micros) / 1e6;
  return total;
}

/**
 * Whether a Merchant Center account is linked, as context for a missing Performance Max campaign.
 * It never suppresses the issue, so the caller treats a failure as unknown rather than fatal.
 */
export async function merchantCenterLinked(customerId: string): Promise<boolean> {
  const rows = await query(
    customerId,
    'SELECT product_link.product_link_id, product_link.type FROM product_link',
    'Product link',
  );
  return rows.some(
    (row) => Number(row.product_link?.type) === enums.LinkedProductType.MERCHANT_CENTER,
  );
}
