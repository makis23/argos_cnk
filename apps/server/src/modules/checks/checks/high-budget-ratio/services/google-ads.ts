// apps/server/src/modules/checks/checks/high-budget-ratio/services/google-ads.ts
//
// Four GAQL reads per account: the enabled campaigns with their budgets, the windowed daily cost
// and conversion value, the last budget change per campaign, and the account's labels.
//
// The labels and the conversion value serve only the cost-of-sale context in the payload. They
// never decide whether a campaign raises.
//
// The campaign list is read UNSEGMENTED and the spend is joined onto it. Segmenting by date and
// filtering on cost, which is what this check used to do, only ever returns campaigns that spent:
// a campaign holding a budget and spending nothing was invisible, which is the case the check
// would most want to see. It also meant a flagged campaign closed its issue by going quiet.
//
// The date fields are `campaign.end_date_time` and `campaign.start_date_time`. `campaign.end_date`
// and `campaign.start_date` are not fields in v24 and the query is rejected outright with
// "Unrecognized field in the query" (query_error 32), on every account at once.
//
// Every failure throws, so the run is failed and closes nothing. NO_DATA_TO_DISPLAY reads as
// empty, which is a real answer.

import { enums } from 'google-ads-api';
import type { HighBudgetRatioCampaign } from '@argos/types';
import { asError, describeGoogleAdsError, googleAdsCustomer } from '../../../../../services/google-ads-api';

interface Row {
  campaign?: {
    id?: unknown;
    name?: string | null;
    resource_name?: string | null;
    advertising_channel_type?: unknown;
    end_date_time?: string | null;
    start_date_time?: string | null;
    labels?: string[] | null;
  };
  label?: { id?: unknown; name?: string | null };
  campaign_budget?: { amount_micros?: unknown; explicitly_shared?: unknown };
  change_event?: {
    change_date_time?: string | null;
    campaign?: string | null;
    changed_fields?: unknown;
    resource_change_operation?: unknown;
  };
  segments?: { date?: string | null };
  metrics?: { cost_micros?: unknown; conversions_value?: unknown };
}

/** google-ads-api 24.1.0 returns enums as numbers. */
const CHANNEL_TYPE: Record<number, string> = {
  2: 'SEARCH',
  3: 'DISPLAY',
  4: 'SHOPPING',
  6: 'VIDEO',
  8: 'LOCAL',
  9: 'SMART',
  10: 'PERFORMANCE_MAX',
  11: 'LOCAL_SERVICES',
  13: 'TRAVEL',
  14: 'DEMAND_GEN',
};

async function query(customerId: string, gaql: string, what: string): Promise<Row[]> {
  try {
    return (await googleAdsCustomer(customerId).query(gaql)) as unknown as Row[];
  } catch (error) {
    if (describeGoogleAdsError(error).includes('NO_DATA_TO_DISPLAY')) return [];
    throw asError(error, `${what} query failed for ${customerId}`);
  }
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
 * The last day each campaign's budget changed, as 'YYYY-MM-DD': its budget's amount changed, or
 * the campaign was moved to another budget.
 *
 * Only `amount_micros` counts on a CAMPAIGN_BUDGET event: renaming a budget or changing its
 * delivery method does not reset the judgement window. A move arrives as a CAMPAIGN UPDATE whose
 * changed fields are `campaign_budget`. Creating a campaign also lists `campaign_budget`, but that
 * is not a move, so only UPDATE counts (compared as a number: google-ads-api returns enums so).
 *
 * change_event serves 30 days and the boundary is exclusive, so the real reach is 29 and asking
 * for exactly 30 fails on every account. The 28-day lookback sits inside that with a day to
 * spare, which is why it is 28 (Andrew, 13 October 2026). It is also four whole weeks, so every
 * weekday appears the same number of times and the spend average is not tilted by a weekday
 * pattern — the property the old 49-day window existed for.
 */
export async function lastBudgetChanges(
  customerId: string,
  from: string,
  to: string,
): Promise<Map<string, string>> {
  const rows = await query(
    customerId,
    `SELECT change_event.change_date_time, change_event.campaign, change_event.changed_fields,
            change_event.resource_change_operation
       FROM change_event
      WHERE change_event.change_date_time >= '${from} 00:00:00'
        AND change_event.change_date_time <= '${to} 23:59:59'
        AND change_event.change_resource_type IN ('CAMPAIGN_BUDGET', 'CAMPAIGN')
      ORDER BY change_event.change_date_time DESC
      LIMIT 10000`,
    'Change event',
  );

  const latest = new Map<string, string>();
  for (const row of rows) {
    const campaign = row.change_event?.campaign;
    if (!campaign) continue;
    const fields = changedFields(row.change_event?.changed_fields);
    const amountChanged = fields.some((f) => f.endsWith('amount_micros'));
    const moved =
      Number(row.change_event?.resource_change_operation) === enums.ResourceChangeOperation.UPDATE &&
      fields.includes('campaign_budget');
    if (!amountChanged && !moved) continue;
    const day = String(row.change_event?.change_date_time ?? '').slice(0, 10);
    if (day === '') continue;
    const seen = latest.get(String(campaign));
    if (seen === undefined || day > seen) latest.set(String(campaign), day);
  }
  return latest;
}

const REPORTING_PREFIX = 'reporting_';

/** label id -> name, for resolving the campaign's reporting_ tier labels. */
export async function accountLabels(customerId: string): Promise<Map<string, string>> {
  const rows = await query(customerId, 'SELECT label.id, label.name FROM label', 'Label');
  const labels = new Map<string, string>();
  for (const row of rows) {
    if (row.label?.id != null) labels.set(String(row.label.id), String(row.label.name ?? ''));
  }
  return labels;
}

/** Daily cost and conversion value per campaign resource name, days with spend only. */
async function spendByCampaign(
  customerId: string,
  from: string,
  to: string,
): Promise<Map<string, { date: string; cost: number; conversionValue: number }[]>> {
  const rows = await query(
    customerId,
    `SELECT campaign.resource_name, segments.date,
            metrics.cost_micros, metrics.conversions_value
       FROM campaign
      WHERE campaign.status = 'ENABLED'
        AND segments.date BETWEEN '${from}' AND '${to}'
        AND metrics.cost_micros > 0
      ORDER BY campaign.id, segments.date`,
    'Campaign spend',
  );

  const spend = new Map<string, { date: string; cost: number; conversionValue: number }[]>();
  for (const row of rows) {
    const resourceName = row.campaign?.resource_name;
    const date = String(row.segments?.date ?? '');
    if (!resourceName || date === '') continue;
    const days = spend.get(String(resourceName)) ?? [];
    days.push({
      date,
      cost: Number(row.metrics?.cost_micros ?? 0) / 1e6,
      conversionValue: Number(row.metrics?.conversions_value ?? 0),
    });
    spend.set(String(resourceName), days);
  }
  for (const days of spend.values()) days.sort((a, b) => a.date.localeCompare(b.date));
  return spend;
}

/**
 * Every ENABLED campaign with its budget, end date, start date, last budget change and the days it
 * spent in the window. A campaign that spent nothing comes back with an empty `days`.
 */
export async function campaignsWithSpend(
  customerId: string,
  from: string,
  to: string,
  budgetChanges: ReadonlyMap<string, string>,
  labels: ReadonlyMap<string, string>,
): Promise<HighBudgetRatioCampaign[]> {
  const rows = await query(
    customerId,
    `SELECT campaign.id, campaign.name, campaign.resource_name,
            campaign.advertising_channel_type, campaign.end_date_time, campaign.start_date_time,
            campaign.labels, campaign_budget.amount_micros, campaign_budget.explicitly_shared
       FROM campaign
      WHERE campaign.status = 'ENABLED'
      ORDER BY campaign.id`,
    'Campaign',
  );

  const spend = await spendByCampaign(customerId, from, to);

  const campaigns: HighBudgetRatioCampaign[] = [];
  for (const row of rows) {
    const campaignId = row.campaign?.id == null ? '' : String(row.campaign.id);
    if (campaignId === '') continue;
    const resourceName =
      row.campaign?.resource_name ?? `customers/${customerId}/campaigns/${campaignId}`;
    const channel = Number(row.campaign?.advertising_channel_type);

    campaigns.push({
      campaignId,
      resourceName,
      name: String(row.campaign?.name ?? ''),
      channelType: CHANNEL_TYPE[channel] ?? String(row.campaign?.advertising_channel_type ?? ''),
      dailyBudget: Number(row.campaign_budget?.amount_micros ?? 0) / 1e6,
      sharedBudget: Boolean(row.campaign_budget?.explicitly_shared),
      endDate: row.campaign?.end_date_time ?? null,
      tierLabels: (row.campaign?.labels ?? [])
        .map((resource) => labels.get(String(resource).split('/').pop() ?? '') ?? '')
        .filter((name) => name.startsWith(REPORTING_PREFIX))
        .map((name) => name.slice(REPORTING_PREFIX.length)),
      startDate: row.campaign?.start_date_time ?? null,
      lastBudgetChange: budgetChanges.get(resourceName) ?? null,
      days: spend.get(resourceName) ?? [],
    });
  }
  return campaigns;
}
