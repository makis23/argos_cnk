// apps/server/src/modules/checks/checks/conversion-rate-drop/services/google-ads.ts
//
// Two GAQL reads per account: the account's labels, and 37 days of daily rows for enabled
// non-Performance Max campaigns with spend.
//
// Two details carried from the legacy handler and worth keeping in mind:
//   - `metrics.cost_micros > 0`, so days with no spend never arrive. A campaign that pauses
//     mid-window loses those days from both the day count and the streak, and the days either
//     side are treated as consecutive. That is the legacy behaviour and the spec records it as an
//     edge case rather than a fault.
//   - labels arrive as resource names, so they are resolved through the label query, filtered to
//     those starting `reporting_`, and the prefix stripped. The stripped value is the key into
//     reporting_targets.
//
// Performance Max is excluded in the query. Its tracking gaps belong to Inefficient PMax Spend
// Check, which looks at three days rather than 37.
//
// Every failure throws, so the run is failed and closes nothing. NO_DATA_TO_DISPLAY reads as
// empty, which is a real answer: the account had no qualifying campaigns in the window.

import type { ConversionRateDropCampaign } from '@argos/types';
import { asError, describeGoogleAdsError, googleAdsCustomer } from '../../../../../services/google-ads-api';

interface Row {
  label?: { id?: unknown; name?: string | null };
  campaign?: {
    id?: unknown;
    name?: string | null;
    resource_name?: string | null;
    advertising_channel_type?: unknown;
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

/** google-ads-api 24.1.0 returns enums as numbers, so the name has to be mapped back. */
const CHANNEL_TYPE: Record<number, string> = {
  2: 'SEARCH',
  3: 'DISPLAY',
  4: 'SHOPPING',
  6: 'VIDEO',
  10: 'PERFORMANCE_MAX',
  11: 'LOCAL_SERVICES',
  13: 'DEMAND_GEN',
};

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

/** label id → name. */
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
): Promise<ConversionRateDropCampaign[]> {
  const rows = await query(
    customerId,
    `SELECT campaign.id, campaign.name, campaign.resource_name,
            campaign.advertising_channel_type, campaign.labels, segments.date,
            metrics.cost_micros, metrics.clicks, metrics.conversions, metrics.conversions_value
       FROM campaign
      WHERE campaign.status = 'ENABLED'
        AND campaign.advertising_channel_type != 'PERFORMANCE_MAX'
        AND segments.date BETWEEN '${from}' AND '${to}'
        AND metrics.cost_micros > 0
      ORDER BY campaign.id, segments.date`,
    'Campaign',
  );

  const campaigns = new Map<string, ConversionRateDropCampaign>();
  for (const row of rows) {
    const campaignId = row.campaign?.id == null ? '' : String(row.campaign.id);
    const date = String(row.segments?.date ?? '');
    if (campaignId === '' || date === '') continue;

    let campaign = campaigns.get(campaignId);
    if (!campaign) {
      const channelType = Number(row.campaign?.advertising_channel_type ?? 0);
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
        channelType,
        channelTypeName: CHANNEL_TYPE[channelType] ?? `UNRECOGNISED_${channelType}`,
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
