// apps/server/src/modules/checks/checks/conflicting-negative-keywords/services/google-ads.ts
//
// The campaign -> site_<websiteId> map, for dividing a shared account's conflicts between its
// websites (spec, Implementation change 2).
//
// The shared detection in modules/shared/negative-keywords returns each conflict's campaignId
// but no labels, and that module is shared with the live SEM Conflicting Negative Keywords
// report, so this check reads the labels itself rather than widening it.
//
// Two queries, because campaign.labels holds label RESOURCE NAMES, not names: one for the label
// id -> name map, one for the campaign -> label resource names. Both throw on failure, which
// makes the run failed and closes nothing.

import { googleAdsCustomer } from '../../../../../services/google-ads-api';

/** `site_4553` -> 4553. Null for every other label. */
export function siteIdFromLabel(labelName: string): number | null {
  const match = /^site_(\d+)$/i.exec(labelName.trim());
  return match ? Number(match[1]) : null;
}

/**
 * Each enabled campaign's site id, from its `site_<websiteId>` label, or null when it carries
 * none. A campaign carrying two site_ labels takes the lowest, so the division stays a partition
 * and no conflict is reported twice; none was observed on 14 or 19 October 2026.
 */
export async function campaignSiteIds(customerId: string): Promise<Map<string, number | null>> {
  const customer = googleAdsCustomer(customerId);

  const labelRows = await customer.query(`
    SELECT label.id, label.resource_name, label.name FROM label
  `);
  const siteIdByLabelResource = new Map<string, number>();
  for (const row of labelRows) {
    const resourceName = row.label?.resource_name;
    const name = row.label?.name;
    if (!resourceName || !name) continue;
    const siteId = siteIdFromLabel(String(name));
    if (siteId !== null) siteIdByLabelResource.set(String(resourceName), siteId);
  }

  const campaignRows = await customer.query(`
    SELECT campaign.id, campaign.labels FROM campaign WHERE campaign.status = 'ENABLED'
  `);
  const byCampaign = new Map<string, number | null>();
  for (const row of campaignRows) {
    const campaignId = row.campaign?.id;
    if (campaignId == null) continue;
    const siteIds = (row.campaign?.labels ?? [])
      .map((resourceName: string) => siteIdByLabelResource.get(String(resourceName)))
      .filter((siteId: number | undefined): siteId is number => siteId != null);
    byCampaign.set(String(campaignId), siteIds.length ? Math.min(...siteIds) : null);
  }
  return byCampaign;
}
