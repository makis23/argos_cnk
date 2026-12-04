// apps/server/src/modules/checks/checks/conversion-tracking-data-quality/services/google-ads.ts
//
// One GAQL read per account: 37 days of totals for enabled, non-Performance Max campaigns.
//
// The spec aggregates over the window, so `segments.date` is used in the WHERE clause but not
// selected. Google then returns one row per campaign with the totals already summed, which is
// what the rule needs and about a thirtieth of the rows the daily form returns.
//
// There is no `metrics.cost_micros > 0` filter here, unlike the budget checks. This check has to
// see a campaign that spent money, and filtering on cost in the query would be the same rule
// applied twice; the $50 floor in detect.ts is where spend is judged, and it keeps the campaigns
// it drops in the payload so the gap is visible.
//
// Performance Max is excluded. Its tracking gaps belong to Inefficient PMax Spend Check, which
// looks at three days rather than 37.
//
// Every failure throws, so the run is failed and closes nothing. NO_DATA_TO_DISPLAY reads as
// empty, which is a real answer: the account had no qualifying campaigns in the window.

import type { ConversionTrackingCampaign } from '@argos/types';
import {
  asError,
  describeGoogleAdsError,
  googleAdsCustomer,
} from '../../../../../services/google-ads-api';

interface Row {
  campaign?: {
    id?: unknown;
    name?: string | null;
    resource_name?: string | null;
    advertising_channel_type?: unknown;
  };
  metrics?: {
    cost_micros?: unknown;
    clicks?: unknown;
    conversions?: unknown;
    conversions_value?: unknown;
  };
}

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

const channelTypeName = (raw: unknown): string => {
  const value = Number(raw);
  return CHANNEL_TYPE[value] ?? `UNRECOGNISED_${String(raw)}`;
};

const num = (raw: unknown): number => {
  const value = Number(raw ?? 0);
  return Number.isFinite(value) ? value : 0;
};

/**
 * Totals per campaign from `from` to `to` ('YYYY-MM-DD', inclusive). One row per campaign.
 */
export async function campaignTotals(
  customerId: string,
  from: string,
  to: string,
): Promise<ConversionTrackingCampaign[]> {
  let rows: Row[];
  try {
    rows = (await googleAdsCustomer(customerId).query(
      `SELECT campaign.id, campaign.name, campaign.resource_name,
              campaign.advertising_channel_type,
              metrics.cost_micros, metrics.clicks,
              metrics.conversions, metrics.conversions_value
         FROM campaign
        WHERE campaign.status = 'ENABLED'
          AND segments.date BETWEEN '${from}' AND '${to}'
        ORDER BY campaign.id`,
    )) as unknown as Row[];
  } catch (error) {
    if (describeGoogleAdsError(error).includes('NO_DATA_TO_DISPLAY')) return [];
    throw asError(error, `Campaign totals query failed for ${customerId}`);
  }

  const campaigns: ConversionTrackingCampaign[] = [];
  for (const row of rows) {
    const campaignId = row.campaign?.id == null ? '' : String(row.campaign.id);
    if (campaignId === '') continue;
    campaigns.push({
      campaignId,
      resourceName: String(
        row.campaign?.resource_name ?? `customers/${customerId}/campaigns/${campaignId}`,
      ),
      name: String(row.campaign?.name ?? ''),
      channelType: channelTypeName(row.campaign?.advertising_channel_type),
      spend: num(row.metrics?.cost_micros) / 1e6,
      clicks: num(row.metrics?.clicks),
      conversions: num(row.metrics?.conversions),
      conversionsValue: num(row.metrics?.conversions_value),
    });
  }
  return campaigns;
}
