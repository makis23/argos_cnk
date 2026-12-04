// apps/server/src/modules/checks/checks/cpc-spike/services/google-ads.ts
//
// The GAQL reads this check makes per account: the account's labels, daily rows for enabled
// non-Performance Max campaigns with spend, the bidding seasonality adjustments, and the last
// bidding change per campaign.
//
// The first three throw on failure (a failed run; the spec's success needs them). The bidding
// change is payload context, so its caller swallows a failure and records that it is unknown.

import { enums } from 'google-ads-api';
import type { CpcSpikeBiddingChange, CpcSpikeCampaign, CpcSpikeSeasonality } from '@argos/types';
import {
  asError,
  describeGoogleAdsError,
  googleAdsCustomer,
} from '../../../../../services/google-ads-api';

/** The GAQL fields this file reads (numbers may arrive as strings or Long-like values). */
interface Row {
  label?: { id?: unknown; name?: string | null };
  campaign?: {
    id?: unknown;
    resource_name?: string | null;
    name?: string | null;
    advertising_channel_type?: unknown;
    labels?: string[] | null;
  };
  bidding_seasonality_adjustment?: {
    resource_name?: string | null;
    name?: string | null;
    status?: unknown;
    start_date_time?: string | null;
    end_date_time?: string | null;
    campaigns?: string[] | null;
    advertising_channel_types?: unknown[] | null;
  };
  change_event?: {
    change_date_time?: string | null;
    campaign?: string | null;
    changed_fields?: unknown;
  };
  segments?: { date?: string | null };
  metrics?: { cost_micros?: unknown; clicks?: unknown; conversions_value?: unknown };
}

const REPORTING_PREFIX = 'reporting_';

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
  for (const row of rows)
    if (row.label?.id != null) labels.set(String(row.label.id), String(row.label.name ?? ''));
  return labels;
}

/**
 * Every bidding seasonality adjustment on the account that overlaps `from`..`to`.
 *
 * Read without a date filter and narrowed in code, because GAQL rejects a comparison on
 * `bidding_seasonality_adjustment.end_date_time`. Accounts hold years of them (Outdoor Research
 * has 65), so this is a handful of kilobytes, not a scan.
 *
 * Two shapes come back and the rule uses both, as the spec describes: a CAMPAIGN-scoped
 * adjustment lists `campaigns`, a CHANNEL-scoped one lists `advertising_channel_types`. Note that
 * those channel types arrive as STRINGS here ('SHOPPING'), while campaign.advertising_channel_type
 * elsewhere in this check is a number. They are compared through the enum rather than directly.
 *
 * REMOVED adjustments are dropped: one that no longer exists is not holding a campaign back.
 */
export async function seasonalityAdjustments(
  customerId: string,
  from: string,
  to: string,
): Promise<CpcSpikeSeasonality[]> {
  const rows = await query(
    customerId,
    `SELECT bidding_seasonality_adjustment.resource_name,
            bidding_seasonality_adjustment.name,
            bidding_seasonality_adjustment.status,
            bidding_seasonality_adjustment.start_date_time,
            bidding_seasonality_adjustment.end_date_time,
            bidding_seasonality_adjustment.campaigns,
            bidding_seasonality_adjustment.advertising_channel_types
       FROM bidding_seasonality_adjustment`,
    'Seasonality adjustment',
  );

  const overlapping: CpcSpikeSeasonality[] = [];
  for (const row of rows) {
    const adjustment = row.bidding_seasonality_adjustment;
    if (!adjustment) continue;
    if (Number(adjustment.status) === enums.SeasonalityEventStatus.REMOVED) continue;
    const startDate = String(adjustment.start_date_time ?? '').slice(0, 10);
    const endDate = String(adjustment.end_date_time ?? '').slice(0, 10);
    if (startDate === '' || endDate === '') continue;
    // Overlap, not containment: an adjustment covering one day of the window still covers it.
    if (startDate > to || endDate < from) continue;
    overlapping.push({
      resourceName: String(adjustment.resource_name ?? ''),
      name: String(adjustment.name ?? ''),
      startDate,
      endDate,
      campaigns: (adjustment.campaigns ?? []).map((campaign) => String(campaign)),
      channelTypes: (adjustment.advertising_channel_types ?? []).map((type) =>
        typeof type === 'number'
          ? type
          : ((enums.AdvertisingChannelType as unknown as Record<string, number>)[String(type)] ??
            -1),
      ),
    });
  }
  return overlapping;
}

/**
 * Bidding fields on a campaign. A CAMPAIGN change_event covers everything from a rename upwards,
 * so only these count as a bidding change; otherwise the payload would call a name edit a bid
 * change and send the specialist looking for something that never happened.
 */
const BIDDING_FIELDS =
  /bidding_strategy|target_roas|target_cpa|target_spend|target_impression_share|manual_cpc|manual_cpm|maximize_conversion|percent_cpc|cpc_bid|cpv_bid|bid_modifier/i;

/**
 * The last bidding change per campaign resource name, over `from`..`to`.
 *
 * Only CAMPAIGN events. `BIDDING_STRATEGY` is not a member of ChangeEventResourceType in v24 and
 * putting it in the WHERE fails the whole query with query_error 18, so a change made to a
 * PORTFOLIO bidding strategy is not visible here. Campaign-level bidding changes, which is what
 * the specialist usually makes, are.
 */
export async function lastBiddingChanges(
  customerId: string,
  from: string,
  to: string,
): Promise<Map<string, CpcSpikeBiddingChange>> {
  const rows = await query(
    customerId,
    `SELECT change_event.change_date_time, change_event.campaign, change_event.changed_fields
       FROM change_event
      WHERE change_event.change_date_time >= '${from} 00:00:00'
        AND change_event.change_date_time <= '${to} 23:59:59'
        AND change_event.change_resource_type = 'CAMPAIGN'
      ORDER BY change_event.change_date_time DESC
      LIMIT 10000`,
    'Change event',
  );

  const latest = new Map<string, CpcSpikeBiddingChange>();
  for (const row of rows) {
    const campaign = row.change_event?.campaign;
    if (!campaign) continue;
    const fields = changedFields(row.change_event?.changed_fields).filter((field) =>
      BIDDING_FIELDS.test(field),
    );
    if (fields.length === 0) continue;
    const date = String(row.change_event?.change_date_time ?? '').slice(0, 10);
    if (date === '') continue;
    const seen = latest.get(String(campaign));
    if (seen === undefined || date > seen.date) {
      latest.set(String(campaign), { date, changedFields: fields });
    }
  }
  return latest;
}

/** changed_fields comes back as a FieldMask, an array or a comma string depending on the path. */
function changedFields(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((field) => String(field));
  if (typeof raw === 'string') return raw.split(',').map((field) => field.trim());
  const paths = (raw as { paths?: unknown }).paths;
  return Array.isArray(paths) ? paths.map((field) => String(field)) : [];
}

/**
 * Daily rows from `from` to `to` ('YYYY-MM-DD', inclusive) for ENABLED, non-Performance Max
 * campaigns, cost > 0 only, grouped per campaign with days oldest first. Revenue is unadjusted.
 */
export async function campaignDays(
  customerId: string,
  from: string,
  to: string,
  labels: Map<string, string>,
): Promise<CpcSpikeCampaign[]> {
  const rows = await query(
    customerId,
    `SELECT campaign.id, campaign.resource_name, campaign.name, campaign.advertising_channel_type, campaign.labels,
            segments.date, metrics.cost_micros, metrics.clicks, metrics.conversions_value
       FROM campaign
      WHERE campaign.advertising_channel_type != 'PERFORMANCE_MAX'
        AND campaign.status = 'ENABLED'
        AND segments.date BETWEEN '${from}' AND '${to}'
        AND metrics.cost_micros > 0`,
    'Campaign daily',
  );

  const campaigns = new Map<string, CpcSpikeCampaign>();
  for (const row of rows) {
    const campaignId = row.campaign?.id != null ? String(row.campaign.id) : '';
    const date = String(row.segments?.date ?? '');
    if (!campaignId || !date) continue;
    let campaign = campaigns.get(campaignId);
    if (!campaign) {
      const resources = row.campaign?.labels ?? [];
      campaign = {
        campaignId,
        resourceName:
          row.campaign?.resource_name ?? `customers/${customerId}/campaigns/${campaignId}`,
        name: String(row.campaign?.name ?? ''),
        channelType: Number(row.campaign?.advertising_channel_type),
        tiers: resources
          .map((resource) => labels.get(resource.split('/').pop() ?? '') ?? '')
          .filter((name) => name.startsWith(REPORTING_PREFIX))
          .map((name) => name.slice(REPORTING_PREFIX.length)),
        days: [],
      };
      campaigns.set(campaignId, campaign);
    }
    campaign.days.push({
      date,
      cost: Number(row.metrics?.cost_micros ?? 0) / 1_000_000,
      clicks: Number(row.metrics?.clicks ?? 0),
      revenue: Number(row.metrics?.conversions_value ?? 0),
    });
  }
  for (const campaign of campaigns.values())
    campaign.days.sort((a, b) => a.date.localeCompare(b.date));
  return [...campaigns.values()];
}
