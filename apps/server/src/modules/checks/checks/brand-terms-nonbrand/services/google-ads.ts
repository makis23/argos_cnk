// apps/server/src/modules/checks/checks/brand-terms-nonbrand/services/google-ads.ts
//
// The reads: labels, campaigns, Brand-campaign keywords (source A), the SB branded negation lists
// (source B), search terms, Performance Max search categories, the leaking campaigns' attached
// lists, and the website's non-brand conversion value.
//
// Every failure throws unless the caller is told otherwise. The legacy service wraps every query
// in .catch(() => []), so a failed search-term read looks exactly like a clean account and would
// close the issue in V2 (spec, change 3).
//
// Two v24 traps met building this:
//   - `shared_criterion.status` is not a field. Selecting it fails the whole query, and the
//     failure arrives as a GoogleAdsFailure with an empty errors array, so describeGoogleAdsError
//     names no error code and dumps the envelope instead. A shared criterion carries no status;
//     the ENABLED state belongs to the shared SET.
//   - search_term_view.status is an enum number, which is the bug this check exists to fix.

import type {
  BrandTerm,
  BrandTermsCampaignAttachment,
  BrandTermsClassifiedCampaigns,
  BrandTermsSbLists,
  BrandTermsSearchRow,
} from '@argos/types';
import {
  asError,
  describeGoogleAdsError,
  googleAdsCustomer,
} from '../../../../../services/google-ads-api';
import { isBrandCampaign, isBrandIncludedCampaign } from '../detect';

interface Row {
  label?: { id?: unknown; name?: string | null };
  campaign?: {
    id?: unknown;
    name?: string | null;
    labels?: string[] | null;
    advertising_channel_type?: unknown;
  };
  ad_group?: { name?: string | null };
  ad_group_criterion?: { keyword?: { text?: string | null } };
  shared_set?: { id?: unknown; name?: string | null };
  shared_criterion?: { keyword?: { text?: string | null }; type?: unknown };
  campaign_shared_set?: { shared_set?: string | null; campaign?: string | null };
  search_term_view?: { search_term?: string | null; status?: unknown };
  campaign_search_term_insight?: { category_label?: string | null };
  metrics?: {
    cost_micros?: unknown;
    clicks?: unknown;
    impressions?: unknown;
    conversions?: unknown;
    conversions_value?: unknown;
  };
}

const SITE_PREFIX = 'site_';

/**
 * Source B: the SB lists holding the account's own brand terms, negated out of non-brand
 * campaigns.
 *
 * This is Andrew's pattern verbatim (Slack, 16 October 2026), the one his own
 * scripts/brand-terms-source-probe.ts uses. It was unrecoverable from the page because the `|`
 * sits inside a table cell and Confluence read it as a column separator, so the cell ended at
 * "negation" and the core half landed in a cell that does not display.
 *
 * It reproduces the five accounts the spec names as having no SB branded list: Dungarees,
 * GoalieMonkey, HockeyMonkey CA, Outdoor Research and Taylor Toolworks. It also correctly leaves
 * out Dungarees' two "[SB] Core Brand Negative Tangents" lists, which hold clothing-brand
 * tangents rather than Dungarees' own brand, because they say "Negative" and not "negatives".
 *
 * TWO DEFECTS, measured 16 October 2026 and raised with Andrew. Shipping his pattern as given
 * until he rules; both are name-matching accidents, not disagreements about intent.
 *
 *   1. Andrew's `core...negatives` branch did not reach a list called "Core Branded NEGATION
 *      List of Branded Exact Negatives...", where negation follows "Branded" and negatives comes
 *      much later. That missed four accounts' own-brand Core lists, 19 real terms: HockeyMonkey
 *      (hockey monkey, hockeymonkey, hockey monkey discount code and 3 more),
 *      InkCartridges.com (9), ScaffoldMart (scaffoldmart, scaffold mart) and Weaver Equine
 *      (weaver equine, weaverequine).
 *
 *      Fixed by grouping the prefixes and the suffixes: (standard|core) ... (negation|negatives).
 *      It still excludes Dungarees' two "Core Brand Negative Tangents" lists, which hold
 *      clothing-brand tangents rather than Dungarees' own brand, because they say "Negative" and
 *      not "negatives" or "negation". It changes no portfolio number today, because those terms
 *      are already source-A keywords on those accounts and the union dedupes them; it matters for
 *      the account that does not happen to bid on its own variant.
 *
 *   2. It ADMITS a Non-Standard list holding a competitor's brand — which turns out not to
 *      matter, for a reason worth more than the defect. "[SB] Non-Standard '[SB] Standard
 *      Branded Negation List' - because of Binding101 Terms" quotes the Standard name, so it
 *      matches, and its terms are binding 101 and binding101. Excluding Non-Standard names would
 *      change nothing: those terms are ALREADY IN SOURCE A.
 *
 *      The real finding is in source A. My Binding's brand campaigns bid on the competitor, and
 *      the brand-token gate admits binding 101, binding101 and binding101.com because the
 *      competitor's name contains the token "binding". The gate exists to keep competitor names
 *      out of the brand-term set and cannot do it when the competitor's name contains the
 *      client's. Every Binding101 search served by a My Binding non-brand campaign is counted as
 *      My Binding brand leakage — 195 hits, $1,132, 0.54% share, medium. Recorded for Andrew; no
 *      rule changed for it here.
 *
 * Correcting the regex moves no numbers today: the terms defect 1 would add are already source-A
 * keywords on those accounts, so the union dedupes them. It is worth fixing for the account that
 * does not happen to bid on its own variant, not for this portfolio.
 */
export const SB_BRANDED_LIST = /(standard|core)\s*brand(ed)?\s*(negation|negatives)/i;

export function isSbBrandedList(name: string): boolean {
  return SB_BRANDED_LIST.test(name);
}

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
 * Every ENABLED campaign, classified Brand / non-brand / Brand-Included.
 *
 * In a shared account only the campaigns labelled site_<websiteId> are kept, so one website's
 * leaks are not filed under the other's; an account serving one website ignores site_ labels.
 */
export async function classifyCampaigns(
  customerId: string,
  labels: ReadonlyMap<string, string>,
  websiteId: number | null,
): Promise<BrandTermsClassifiedCampaigns> {
  const rows = await query(
    customerId,
    `SELECT campaign.id, campaign.name, campaign.labels, campaign.advertising_channel_type
       FROM campaign
      WHERE campaign.status = 'ENABLED'`,
    'Campaign',
  );

  const result: BrandTermsClassifiedCampaigns = {
    brandIds: new Set(),
    nonBrand: [],
    nonBrandIds: new Set(),
    pmaxNonBrand: [],
    brandIncluded: 0,
    campaignsWithoutSiteLabel: 0,
  };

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
        result.campaignsWithoutSiteLabel += 1;
        continue;
      }
      if (!sites.includes(websiteId)) continue;
    }

    const name = String(row.campaign?.name ?? '');
    if (isBrandIncludedCampaign(name, labelNames)) {
      result.brandIncluded += 1;
      continue;
    }
    if (isBrandCampaign(name, labelNames)) {
      result.brandIds.add(campaignId);
      continue;
    }
    result.nonBrand.push({ campaignId, name, labels: labelNames });
    result.nonBrandIds.add(campaignId);
    if (Number(row.campaign?.advertising_channel_type) === PERFORMANCE_MAX) {
      result.pmaxNonBrand.push({ id: campaignId, name });
    }
  }
  return result;
}

/** AdvertisingChannelType.PERFORMANCE_MAX. The library returns the enum as a number. */
const PERFORMANCE_MAX = 10;

/**
 * Source A: the keywords the Brand campaigns bid on, gated to those containing the brand token.
 *
 * The gate is what keeps competitor names and generic descriptors out, because brand campaigns
 * bid on those too. An empty token turns the gate off rather than dropping everything.
 */
export async function brandCampaignKeywords(
  customerId: string,
  brandIds: ReadonlySet<string>,
  brandToken: string,
): Promise<BrandTerm[]> {
  if (brandIds.size === 0) return [];
  const rows = await query(
    customerId,
    `SELECT campaign.id, ad_group_criterion.keyword.text
       FROM ad_group_criterion
      WHERE ad_group_criterion.type = 'KEYWORD'
        AND ad_group_criterion.negative = false
        AND ad_group_criterion.status != 'REMOVED'`,
    'Brand keyword',
  );

  const terms = new Map<string, BrandTerm>();
  for (const row of rows) {
    if (!brandIds.has(String(row.campaign?.id ?? ''))) continue;
    const keyword = String(row.ad_group_criterion?.keyword?.text ?? '')
      .toLowerCase()
      .trim();
    if (keyword.length < 2) continue;
    if (brandToken && !keyword.replace(/[^a-z0-9]/g, '').includes(brandToken)) continue;
    if (!terms.has(keyword)) terms.set(keyword, { text: keyword, source: 'brand_keyword' });
  }
  return [...terms.values()];
}

/**
 * Source B: every term in the account's SB branded negation lists.
 *
 * Two reads, because the set names decide which criteria matter and the criteria query cannot
 * filter on a name pattern. A failure makes the run partial, not failed, so the caller catches it:
 * source A still covers the account, which is the state the five list-less accounts are in anyway.
 */
export async function sbBrandedListTerms(customerId: string): Promise<BrandTermsSbLists> {
  const sets = await query(
    customerId,
    `SELECT shared_set.id, shared_set.name
       FROM shared_set
      WHERE shared_set.type = 'NEGATIVE_KEYWORDS'
        AND shared_set.status = 'ENABLED'`,
    'Shared set',
  );

  const listNames = new Map<string, string>();
  for (const row of sets) {
    if (row.shared_set?.id == null) continue;
    const name = String(row.shared_set.name ?? '');
    if (isSbBrandedList(name)) listNames.set(String(row.shared_set.id), name);
  }
  if (listNames.size === 0) return { terms: [], listNames };

  const criteria = await query(
    customerId,
    `SELECT shared_set.id, shared_criterion.keyword.text, shared_criterion.type
       FROM shared_criterion
      WHERE shared_set.id IN (${[...listNames.keys()].join(',')})`,
    'Shared criterion',
  );

  const terms = new Map<string, BrandTerm>();
  for (const row of criteria) {
    const text = String(row.shared_criterion?.keyword?.text ?? '')
      .toLowerCase()
      .trim();
    if (text.length < 2) continue;
    if (terms.has(text)) continue;
    terms.set(text, {
      text,
      source: 'sb_list',
      listName: listNames.get(String(row.shared_set?.id ?? '')) ?? '',
    });
  }
  return { terms: [...terms.values()], listNames };
}

/** Search and Shopping queries over the window. status stays a NUMBER. */
export async function searchTerms(
  customerId: string,
  from: string,
  to: string,
): Promise<BrandTermsSearchRow[]> {
  const rows = await query(
    customerId,
    `SELECT campaign.id, campaign.name, ad_group.name,
            search_term_view.search_term, search_term_view.status,
            metrics.impressions, metrics.clicks, metrics.cost_micros,
            metrics.conversions, metrics.conversions_value
       FROM search_term_view
      WHERE segments.date BETWEEN '${from}' AND '${to}'
        AND metrics.impressions > 0`,
    'Search term',
  );

  return rows.map((row) => ({
    campaignId: String(row.campaign?.id ?? ''),
    campaignName: String(row.campaign?.name ?? ''),
    adGroupName: String(row.ad_group?.name ?? ''),
    searchTerm: String(row.search_term_view?.search_term ?? ''),
    status: row.search_term_view?.status == null ? null : Number(row.search_term_view.status),
    source: 'search' as const,
    cost: num(row.metrics?.cost_micros) / 1e6,
    clicks: num(row.metrics?.clicks),
    impressions: num(row.metrics?.impressions),
    conversions: num(row.metrics?.conversions),
    convValue: num(row.metrics?.conversions_value),
  }));
}

/**
 * Performance Max search categories, one campaign at a time — the resource can only be queried
 * with a single campaign id. They carry no cost and no status, so a Performance Max hit can stay
 * open for up to 30 days after the negative is added.
 *
 * A failure on one campaign makes the run partial rather than failed: the rest of the account is
 * still worth reporting.
 */
export async function pmaxSearchCategories(
  customerId: string,
  campaigns: readonly { id: string; name: string }[],
  from: string,
  to: string,
): Promise<{ rows: BrandTermsSearchRow[]; failed: string[] }> {
  const rows: BrandTermsSearchRow[] = [];
  const failed: string[] = [];

  for (const campaign of campaigns) {
    let insight: Row[];
    try {
      insight = await query(
        customerId,
        `SELECT campaign_search_term_insight.category_label,
                metrics.impressions, metrics.clicks,
                metrics.conversions, metrics.conversions_value
           FROM campaign_search_term_insight
          WHERE segments.date BETWEEN '${from}' AND '${to}'
            AND campaign_search_term_insight.campaign_id = ${campaign.id}`,
        'Performance Max insight',
      );
    } catch {
      failed.push(campaign.id);
      continue;
    }

    for (const row of insight) {
      const label = String(row.campaign_search_term_insight?.category_label ?? '').trim();
      if (!label) continue; // the uncategorised bucket
      rows.push({
        campaignId: campaign.id,
        campaignName: campaign.name,
        adGroupName: 'PMax (search category)',
        searchTerm: label,
        status: null,
        source: 'pmax_category',
        cost: 0,
        clicks: num(row.metrics?.clicks),
        impressions: num(row.metrics?.impressions),
        conversions: num(row.metrics?.conversions),
        convValue: num(row.metrics?.conversions_value),
      });
    }
  }
  return { rows, failed };
}

/** Which SB branded lists each leaking campaign has attached. */
export async function attachedSbLists(
  customerId: string,
  campaigns: readonly { campaignId: string; name: string }[],
  listNames: ReadonlyMap<string, string>,
): Promise<BrandTermsCampaignAttachment[]> {
  const wanted = new Set(campaigns.map((c) => c.campaignId));
  if (wanted.size === 0) return [];

  const rows = await query(
    customerId,
    `SELECT campaign_shared_set.campaign, campaign_shared_set.shared_set
       FROM campaign_shared_set
      WHERE campaign_shared_set.status = 'ENABLED'`,
    'Campaign shared set',
  );

  const byCampaign = new Map<string, string[]>();
  for (const row of rows) {
    const campaignId = idOf(row.campaign_shared_set?.campaign);
    if (!wanted.has(campaignId)) continue;
    const name = listNames.get(idOf(row.campaign_shared_set?.shared_set));
    if (!name) continue;
    const list = byCampaign.get(campaignId) ?? [];
    list.push(name);
    byCampaign.set(campaignId, list);
  }

  return campaigns.map((campaign) => ({
    campaignId: campaign.campaignId,
    campaignName: campaign.name,
    attachedLists: (byCampaign.get(campaign.campaignId) ?? []).sort(),
  }));
}

/** The 30-day conversion value of the website's non-brand campaigns: the share's denominator. */
export async function nonBrandConversionValue(
  customerId: string,
  nonBrandIds: ReadonlySet<string>,
  from: string,
  to: string,
): Promise<number> {
  if (nonBrandIds.size === 0) return 0;
  const rows = await query(
    customerId,
    `SELECT campaign.id, metrics.conversions_value
       FROM campaign
      WHERE campaign.status = 'ENABLED'
        AND segments.date BETWEEN '${from}' AND '${to}'`,
    'Non-brand conversion value',
  );

  let total = 0;
  for (const row of rows) {
    if (!nonBrandIds.has(String(row.campaign?.id ?? ''))) continue;
    total += num(row.metrics?.conversions_value);
  }
  return total;
}
