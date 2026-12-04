// apps/server/src/modules/checks/checks/budget-constrained/services/google-ads.ts
//
// The GAQL reads this check makes per account: the account's labels, 30 days of daily rows for
// enabled Search, Shopping and Performance Max campaigns with spend, the last budget change per
// campaign, the account's approved spending limit, and the account's 7-day spend pace.
//
// Two details of the campaign query are load-bearing and are carried from the legacy handler:
//   - `metrics.cost_micros > 0`, so zero-cost days never arrive. Average daily spend is therefore
//     total cost over the number of rows, which is days the campaign actually spent.
//   - labels arrive as resource names, so they are resolved through the label query, filtered to
//     those starting `reporting_`, and the prefix stripped. That stripped value is the key into
//     reporting_targets. The spec records a probe that skipped this and reported the check 96%
//     inert; the label handling is the rule, not plumbing.
//
// Every failure throws, so the run is failed and closes nothing. NO_DATA_TO_DISPLAY reads as
// empty, which is a real answer: the account has no qualifying campaigns.

import { enums } from 'google-ads-api';
import type { BudgetConstrainedCampaign } from '@argos/types';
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
  campaign_budget?: { amount_micros?: unknown; explicitly_shared?: unknown };
  change_event?: {
    change_date_time?: string | null;
    campaign?: string | null;
    changed_fields?: unknown;
    resource_change_operation?: unknown;
  };
  account_budget?: {
    approved_spending_limit_micros?: unknown;
    approved_spending_limit_type?: unknown;
    approved_start_date_time?: string | null;
    approved_end_date_time?: string | null;
  };
  segments?: { date?: string | null };
  metrics?: {
    cost_micros?: unknown;
    conversions_value?: unknown;
    search_budget_lost_impression_share?: unknown;
  };
}

const REPORTING_PREFIX = 'reporting_';

/** google-ads-api 24.1.0 returns enums as numbers, so the name has to be mapped back. */
const CHANNEL_TYPE: Record<number, string> = {
  2: 'SEARCH',
  4: 'SHOPPING',
  10: 'PERFORMANCE_MAX',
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
 * change_event only serves the last 30 days and the API requires both a date filter and a LIMIT.
 * That 30 days is exactly the lookback, so "no change found" and "changed before the window" are
 * the same answer here, and both mean the whole window is judged (spec, step 5).
 *
 * The caller must not ask for the full 30: the limit is exclusive and is measured in the
 * account's own timezone, so a start date of exactly 30 days ago is rejected outright with
 * change_event_error=2 on every account. The check asks for 29 (CHANGE_EVENT_DAYS). The one day
 * it gives up is the window's first day, where a change would mean the whole window is already
 * post-change anyway.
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
    // change_date_time is 'YYYY-MM-DD HH:MM:SS' in the account's timezone.
    const day = String(row.change_event?.change_date_time ?? '').slice(0, 10);
    if (day === '') continue;
    const seen = latest.get(String(campaign));
    if (seen === undefined || day > seen) latest.set(String(campaign), day);
  }
  return latest;
}

/**
 * The account's approved monthly spending limit in dollars, or null when there is none or it is
 * INFINITE. Invoiced accounts report INFINITE, which is an approved budget with no in-platform
 * ceiling, so there is nothing to project against and the Argos budget is used instead.
 *
 * The limit type is an enum, which this client returns as a number: the legacy handler compares
 * it to the string 'INFINITE' and that branch is unreachable.
 */
export async function accountSpendingLimit(
  customerId: string,
  now: Date = new Date(),
): Promise<number | null> {
  const rows = await query(
    customerId,
    `SELECT account_budget.approved_spending_limit_micros,
            account_budget.approved_spending_limit_type,
            account_budget.approved_start_date_time,
            account_budget.approved_end_date_time
       FROM account_budget
      WHERE account_budget.status = 'APPROVED'`,
    'Account budget',
  );

  // The budget in force now: started, and either open-ended (no end date) or not yet ended.
  // Monthly-invoiced accounts carry one approved budget per month, often scheduled months ahead,
  // so "latest end date" would pick a future month. The datetimes are 'YYYY-MM-DD HH:MM:SS' in the
  // account's timezone and compare as strings; reading now in UTC moves the boundary by hours.
  const at = now.toISOString().slice(0, 19).replace('T', ' ');
  const inForce = rows.filter((row) => {
    const start = row.account_budget?.approved_start_date_time;
    const end = row.account_budget?.approved_end_date_time;
    return !!start && start <= at && (!end || end > at);
  });
  if (inForce.length === 0) return null;
  const current = inForce.reduce((latest, row) =>
    String(row.account_budget?.approved_start_date_time) >
    String(latest.account_budget?.approved_start_date_time)
      ? row
      : latest,
  );
  const budget = current.account_budget ?? {};
  if (Number(budget.approved_spending_limit_type) === enums.SpendingLimitType.INFINITE) return null;

  const micros = Number(budget.approved_spending_limit_micros ?? 0);
  return micros > 0 ? micros / 1e6 : null;
}

/** Account-wide cost per day over `from`..`to` inclusive, for the pace in the budget gate. */
export async function accountDailyPace(
  customerId: string,
  from: string,
  to: string,
  days: number,
): Promise<number> {
  const rows = await query(
    customerId,
    `SELECT metrics.cost_micros FROM customer
      WHERE segments.date BETWEEN '${from}' AND '${to}'`,
    'Account spend',
  );
  const total = rows.reduce((sum, row) => sum + Number(row.metrics?.cost_micros ?? 0) / 1e6, 0);
  return days > 0 ? total / days : 0;
}

/**
 * Daily rows from `from` to `to` ('YYYY-MM-DD', inclusive), grouped per campaign with days oldest
 * first. Only ENABLED Search, Shopping and Performance Max campaigns, and only days with spend.
 */
export async function campaignDays(
  customerId: string,
  from: string,
  to: string,
  labels: ReadonlyMap<string, string>,
  budgetChanges: ReadonlyMap<string, string>,
): Promise<BudgetConstrainedCampaign[]> {
  const rows = await query(
    customerId,
    `SELECT campaign.id, campaign.name, campaign.resource_name,
            campaign.advertising_channel_type, campaign.labels,
            campaign_budget.amount_micros, campaign_budget.explicitly_shared, segments.date,
            metrics.cost_micros, metrics.conversions_value,
            metrics.search_budget_lost_impression_share
       FROM campaign
      WHERE campaign.status = 'ENABLED'
        AND campaign.advertising_channel_type IN ('SEARCH', 'SHOPPING', 'PERFORMANCE_MAX')
        AND segments.date BETWEEN '${from}' AND '${to}'
        AND metrics.cost_micros > 0
      ORDER BY campaign.id, segments.date`,
    'Campaign',
  );

  const campaigns = new Map<string, BudgetConstrainedCampaign>();
  for (const row of rows) {
    const campaignId = row.campaign?.id == null ? '' : String(row.campaign.id);
    const date = String(row.segments?.date ?? '');
    if (campaignId === '' || date === '') continue;

    if (!campaigns.has(campaignId)) {
      const channel = Number(row.campaign?.advertising_channel_type);
      const resourceName =
        row.campaign?.resource_name ?? `customers/${customerId}/campaigns/${campaignId}`;
      campaigns.set(campaignId, {
        campaignId,
        resourceName,
        name: String(row.campaign?.name ?? ''),
        channelType: CHANNEL_TYPE[channel] ?? String(row.campaign?.advertising_channel_type ?? ''),
        dailyBudget: Number(row.campaign_budget?.amount_micros ?? 0) / 1e6,
        explicitlyShared: row.campaign_budget?.explicitly_shared === true,
        tierLabels: (row.campaign?.labels ?? [])
          .map((resource) => labels.get(String(resource).split('/').pop() ?? '') ?? '')
          .filter((name) => name.startsWith(REPORTING_PREFIX))
          .map((name) => name.slice(REPORTING_PREFIX.length)),
        lastBudgetChange: budgetChanges.get(resourceName) ?? null,
        days: [],
      });
    }

    const share = row.metrics?.search_budget_lost_impression_share;
    campaigns.get(campaignId)!.days.push({
      date,
      cost: Number(row.metrics?.cost_micros ?? 0) / 1e6,
      conversionValue: Number(row.metrics?.conversions_value ?? 0),
      budgetLostImpressionShare: share === null || share === undefined ? null : Number(share),
    });
  }

  for (const campaign of campaigns.values()) {
    campaign.days.sort((a, b) => a.date.localeCompare(b.date));
  }
  return [...campaigns.values()];
}
