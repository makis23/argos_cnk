// apps/server/src/modules/checks/checks/inefficient-pmax-spend/services/google-ads.ts
//
// Two GAQL reads per account: the account's labels, and 14 days of daily rows for enabled
// Performance Max campaigns with spend.
//
// Legacy also reads a third query segmented by segments.ad_network_type, for the reach-expansion
// branch. That query is not carried across, because the branch is not either: see detect.ts. It
// is one request per account saved on every run.
//
// Two details worth keeping in mind:
//   - `metrics.cost_micros > 0`, so days with no spend never arrive. A campaign that pauses
//     mid-window loses those days entirely, and the days either side read as consecutive. The
//     trailing zero-conversion count is written to stop at a day with no spend, but it can only
//     stop on a day it is given, so a pause inside the window is invisible to it. That is the
//     legacy behaviour and the spec records it as an edge case rather than a fault.
//   - labels arrive as resource names, so they are resolved through the label query, filtered to
//     those starting `reporting_`, and the prefix stripped. The stripped value is the key into
//     reporting_targets.
//
// Every failure throws, so the run is failed and closes nothing. NO_DATA_TO_DISPLAY reads as
// empty, which is a real answer: the account had no qualifying campaigns in the window.

import type { InefficientPmaxCampaign } from '@argos/types';
import { asError, describeGoogleAdsError, googleAdsCustomer } from '../../../../../services/google-ads-api';

interface Row {
  label?: { id?: unknown; name?: string | null };
  campaign?: {
    id?: unknown;
    name?: string | null;
    resource_name?: string | null;
    labels?: string[] | null;
  };
  segments?: { date?: string | null };
  metrics?: {
    cost_micros?: unknown;
    clicks?: unknown;
    conversions?: unknown;
    conversions_value?: unknown;
  };
}

const REPORTING_PREFIX = 'reporting_';

const num = (raw: unknown): number => {
  const value = Number(raw ?? 0);
  return Number.isFinite(value) ? value : 0;
};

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
 * Daily rows from `from` to `to` ('YYYY-MM-DD', inclusive), grouped per campaign, oldest first.
 */
export async function campaignDays(
  customerId: string,
  from: string,
  to: string,
  labels: ReadonlyMap<string, string>,
): Promise<InefficientPmaxCampaign[]> {
  const rows = await query(
    customerId,
    `SELECT campaign.id, campaign.name, campaign.resource_name, campaign.labels, segments.date,
            metrics.cost_micros, metrics.clicks, metrics.conversions, metrics.conversions_value
       FROM campaign
      WHERE campaign.status = 'ENABLED'
        AND campaign.advertising_channel_type = 'PERFORMANCE_MAX'
        AND segments.date BETWEEN '${from}' AND '${to}'
        AND metrics.cost_micros > 0
      ORDER BY campaign.id, segments.date`,
    'Campaign',
  );

  const campaigns = new Map<string, InefficientPmaxCampaign>();
  for (const row of rows) {
    const campaignId = row.campaign?.id == null ? '' : String(row.campaign.id);
    const date = String(row.segments?.date ?? '');
    if (campaignId === '' || date === '') continue;

    let campaign = campaigns.get(campaignId);
    if (!campaign) {
      const tiers: string[] = [];
      for (const resourceName of row.campaign?.labels ?? []) {
        const name = labels.get(String(resourceName).split('/').pop() ?? '');
        if (name && name.startsWith(REPORTING_PREFIX))
          tiers.push(name.slice(REPORTING_PREFIX.length));
      }
      campaign = {
        campaignId,
        resourceName: String(
          row.campaign?.resource_name ?? `customers/${customerId}/campaigns/${campaignId}`,
        ),
        name: String(row.campaign?.name ?? ''),
        tiers,
        days: [],
      };
      campaigns.set(campaignId, campaign);
    }

    campaign.days.push({
      date,
      cost: num(row.metrics?.cost_micros) / 1e6,
      clicks: num(row.metrics?.clicks),
      conversions: num(row.metrics?.conversions),
      revenue: num(row.metrics?.conversions_value),
    });
  }
  return [...campaigns.values()];
}
