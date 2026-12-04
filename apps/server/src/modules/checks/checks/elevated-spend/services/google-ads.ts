// apps/server/src/modules/checks/checks/elevated-spend/services/google-ads.ts
//
// Three GAQL reads per account: the account's labels, daily spend and revenue for enabled
// campaigns from the 1st of the month to yesterday, and the same days of last month.
//
// The label query is what gives this check its entity id. Labels arrive on a campaign as resource
// names, so they are resolved through it, and customers/{customer_id}/labels/{label_id} survives
// a rename where a name does not.
//
// Label NAMES are not unique. Weaver's account carries ten separate labels all named site_4609,
// two named site_4553 and six named site_10003, so everything here is keyed on the label id and a
// name resolves to a set of ids, never to one.
//
// Every failure throws (change 2). The legacy service wrapped both queries in .catch(() => []),
// which in V2 would read as a clean success and close every open issue on the account.
// NO_DATA_TO_DISPLAY is the one exception: it reads as empty, which is a real answer — the
// account spent nothing this month.

import type {
  ElevatedSpendAccountLabels,
  ElevatedSpendCampaign,
  ElevatedSpendLabel,
  ElevatedSpendLagFactor,
  ElevatedSpendPoolOptions,
  ElevatedSpendPooledLabels,
} from '@argos/types';
import {
  asError,
  describeGoogleAdsError,
  googleAdsCustomer,
} from '../../../../../services/google-ads-api';

interface Row {
  label?: { id?: unknown; name?: string | null };
  campaign?: {
    id?: unknown;
    name?: string | null;
    labels?: string[] | null;
    advertising_channel_type?: unknown;
  };
  segments?: { date?: string | null };
  metrics?: { cost_micros?: unknown; conversions_value?: unknown };
}

const REPORTING_PREFIX = 'reporting_';
const SITE_PREFIX = 'site_';

/** AdvertisingChannelType.SHOPPING. The library returns this field as a number, not a string. */
export const SHOPPING = 4;

const num = (raw: unknown): number => {
  const value = Number(raw ?? 0);
  return Number.isFinite(value) ? value : 0;
};

const labelId = (resourceName: unknown): string => String(resourceName).split('/').pop() ?? '';

async function query(customerId: string, gaql: string, what: string): Promise<Row[]> {
  try {
    return (await googleAdsCustomer(customerId).query(gaql)) as unknown as Row[];
  } catch (error) {
    if (describeGoogleAdsError(error).includes('NO_DATA_TO_DISPLAY')) return [];
    throw asError(error, `${what} query failed for ${customerId}`);
  }
}

/**
 * Sorts an account's labels into the two families this check reads.
 *
 * Pure, and exported for it: label names are not unique, and which id wins for a tier name is the
 * issue's entity id, so it must not depend on the order the API returns rows in.
 */
export function classifyLabels(rows: readonly Row[]): ElevatedSpendAccountLabels {
  const labels: ElevatedSpendAccountLabels = {
    reporting: new Map(),
    site: new Map(),
    tierLabelId: new Map(),
  };
  for (const row of rows) {
    if (row.label?.id == null) continue;
    const id = String(row.label.id);
    const name = String(row.label.name ?? '');
    if (name.startsWith(REPORTING_PREFIX)) {
      const tierName = name.slice(REPORTING_PREFIX.length);
      labels.reporting.set(id, tierName);
      // Lowest id wins, not first seen.
      const held = labels.tierLabelId.get(tierName);
      if (held === undefined || id.localeCompare(held, 'en', { numeric: true }) < 0) {
        labels.tierLabelId.set(tierName, id);
      }
      continue;
    }
    if (name.startsWith(SITE_PREFIX)) {
      const websiteId = Number(name.slice(SITE_PREFIX.length));
      if (Number.isInteger(websiteId) && websiteId > 0) labels.site.set(id, websiteId);
    }
  }
  return labels;
}

export async function accountLabels(customerId: string): Promise<ElevatedSpendAccountLabels> {
  return classifyLabels(await query(customerId, 'SELECT label.id, label.name FROM label', 'Label'));
}

/** Daily spend and revenue per campaign, the 1st of the month to yesterday. */
export function dailyRows(customerId: string, from: string, to: string): Promise<Row[]> {
  return query(
    customerId,
    `SELECT campaign.id, campaign.name, campaign.labels, campaign.advertising_channel_type,
            segments.date, metrics.cost_micros, metrics.conversions_value
       FROM campaign
      WHERE campaign.status = 'ENABLED'
        AND segments.date BETWEEN '${from}' AND '${to}'`,
    'Campaign',
  );
}

/**
 * Per-campaign totals for the same days of last month, for the payload comparison only (change 4).
 *
 * No date segments and no lag adjustment: last month's conversions have matured, so grossing them
 * up would invent revenue and make this month look better by comparison. The labels are today's —
 * a campaign relabelled since is compared under the label it carries now, which is the only
 * reading available and the one the specialist is looking at.
 */
export async function priorMonthTotals(
  customerId: string,
  from: string,
  to: string,
): Promise<Map<string, { spend: number; revenue: number }>> {
  const rows = await query(
    customerId,
    `SELECT campaign.id, metrics.cost_micros, metrics.conversions_value
       FROM campaign
      WHERE campaign.status = 'ENABLED'
        AND segments.date BETWEEN '${from}' AND '${to}'`,
    'Prior month campaign',
  );

  const totals = new Map<string, { spend: number; revenue: number }>();
  for (const row of rows) {
    if (row.campaign?.id == null) continue;
    const id = String(row.campaign.id);
    const entry = totals.get(id) ?? { spend: 0, revenue: 0 };
    entry.spend += num(row.metrics?.cost_micros) / 1e6;
    entry.revenue += num(row.metrics?.conversions_value);
    totals.set(id, entry);
  }
  return totals;
}

/**
 * Pools the daily rows into one entry per reporting label.
 *
 * Revenue is grossed up per day before pooling, because the factor depends on the day's age and
 * the pool does not keep days. The channel type is compared as a number (change 12): the legacy
 * line is String(campaign.advertising_channel_type) === 'SHOPPING', which yields '4' and is never
 * true, so every campaign took the Search factor. It changes no figure today because search_lag
 * and shopping_lag are identical in every row of conversion_lag_automation, which is why it has
 * gone unnoticed in four handlers.
 *
 * A campaign carrying two reporting labels contributes its full spend and revenue to both, which
 * is the legacy behaviour and what the targets are set against.
 */
export function poolLabels(
  rows: readonly Row[],
  options: ElevatedSpendPoolOptions,
): ElevatedSpendPooledLabels {
  const { customerId, labels, websiteId, lag, today, prior } = options;
  const pooled = new Map<string, ElevatedSpendLabel>();
  const droppedCampaigns = new Set<string>();
  let droppedSpend = 0;
  const factorsUsed = new Map<number, ElevatedSpendLagFactor>();

  for (const row of rows) {
    const campaignId = row.campaign?.id == null ? '' : String(row.campaign.id);
    const date = String(row.segments?.date ?? '');
    if (campaignId === '' || date === '') continue;

    const labelIds = (row.campaign?.labels ?? []).map(labelId);

    // The reporting label is tested first, and the site label second, because only the order
    // that way round gives the exclusion count a meaning. A campaign with no reporting_ label is
    // out of scope for every website (spec, Exclusions, 1.4% of spend); counting it as one that
    // could not be placed would blame the site_ convention for campaigns the check never wanted.
    const tiers = labelIds
      .map((id) => labels.reporting.get(id))
      .filter((tier): tier is string => tier != null);
    if (tiers.length === 0) continue;

    const spend = num(row.metrics?.cost_micros) / 1e6;

    // Shared account: a campaign belongs to the website its site_ label names. One with none
    // belongs to neither, so it is excluded from both websites and counted (spec, Exclusions).
    //
    // The spend is counted with it. A bare campaign count cannot be read: one excluded campaign
    // may be $5 or $5,000, and only the money says whether the convention has a hole worth
    // chasing. It also settles what the count can see — a campaign with no activity in the
    // window is not returned by a segmented query at all, and contributes nothing either way.
    if (websiteId !== null) {
      const sites = labelIds
        .map((id) => labels.site.get(id))
        .filter((id): id is number => id != null);
      if (sites.length === 0) {
        droppedCampaigns.add(campaignId);
        droppedSpend += spend;
        continue;
      }
      if (!sites.includes(websiteId)) continue;
    }

    const channelType = Number(row.campaign?.advertising_channel_type ?? 0);
    let revenue = num(row.metrics?.conversions_value);

    const daysAgo = Math.max(0, Math.round((today - Date.parse(`${date}T00:00:00Z`)) / 86_400_000));
    const factor = lag.get(daysAgo);
    if (factor) {
      const multiplier = channelType === SHOPPING ? factor.shopping : factor.search;
      if (multiplier > 0 && revenue > 0) {
        revenue *= multiplier;
        factorsUsed.set(daysAgo, { daysAgo, search: factor.search, shopping: factor.shopping });
      }
    }

    for (const tier of tiers) {
      let label = pooled.get(tier);
      if (!label) {
        const id = labels.tierLabelId.get(tier) ?? '';
        label = {
          tierName: tier,
          labelId: id,
          resourceName: `customers/${customerId}/labels/${id}`,
          spend: 0,
          revenue: 0,
          days: [],
          campaigns: [],
        };
        pooled.set(tier, label);
      }
      label.spend += spend;
      label.revenue += revenue;

      let day = label.days.find((d) => d.date === date);
      if (!day) {
        day = { date, spend: 0, revenue: 0 };
        label.days.push(day);
      }
      day.spend += spend;
      day.revenue += revenue;

      let campaign = label.campaigns.find((c) => c.campaignId === campaignId);
      if (!campaign) {
        const priorTotals = prior.get(campaignId);
        const fresh: ElevatedSpendCampaign = {
          campaignId,
          name: String(row.campaign?.name ?? ''),
          channelType,
          spend: 0,
          revenue: 0,
          priorSpend: priorTotals?.spend ?? 0,
          priorRevenue: priorTotals?.revenue ?? 0,
        };
        campaign = fresh;
        label.campaigns.push(campaign);
      }
      campaign.spend += spend;
      campaign.revenue += revenue;
    }
  }

  for (const label of pooled.values()) label.days.sort((a, b) => a.date.localeCompare(b.date));

  return {
    labels: [...pooled.values()],
    campaignsWithoutSiteLabel: droppedCampaigns.size,
    spendWithoutSiteLabel: droppedSpend,
    lagFactors: [...factorsUsed.values()].sort((a, b) => a.daysAgo - b.daysAgo),
  };
}
