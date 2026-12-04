// apps/server/src/modules/dev-tools/issue-analysis/sources.ts
//
// Reads the shared data sources a check's profile asks for (profile.sources), for one issue.
// Every source runs in parallel and independently: one that fails or doesn't apply becomes a
// note, never an error for the whole context.

import type {
  DataSourceKey,
  IssueContextSource,
  IssueSourceData,
  IssueSourceInput,
  IssueSourceParams,
  IssueSourceRequest,
} from '@argos/types';
import { getAdPolicies, getAuctionInsights, getSearchTerms } from '../../shared/data/google-ads';
import { getAccountIssues, getProductIssues, productIdFromExport } from '../../shared/data/merchant-center';
import { getPageSpeed } from '../../shared/data/pagespeed';
import { log } from '../../../utils/log';

interface Loaded<K extends DataSourceKey> {
  data: IssueSourceData[K];
  fetchedAt: string;
  /** Set when part of the source could not be read. */
  note?: string;
}

type Loaders = { [K in DataSourceKey]: (params: IssueSourceParams[K]) => Promise<Loaded<K>> };

const LOADERS: Loaders = {
  merchant_issue_resolution: async ({ merchantId, includeAccount, productIds }) => {
    const ids = productIds.map(productIdFromExport).filter((id): id is string => id !== null);
    const [account, products] = await Promise.all([
      includeAccount ? getAccountIssues(merchantId) : null,
      ids.length ? getProductIssues(merchantId, ids) : null,
    ]);
    return {
      data: { account: account?.data ?? null, products: products?.data ?? [] },
      fetchedAt: (account ?? products)?.fetchedAt ?? new Date().toISOString(),
    };
  },
  google_ads_policy: async ({ customerId, campaignIds, adIds }) => {
    const result = await getAdPolicies(customerId, { campaignIds, adIds });
    return { data: result.data, fetchedAt: result.fetchedAt };
  },
  google_ads_auction_insights: async ({ customerId, campaignId, current, baseline }) => {
    const [now, before] = await Promise.all([
      getAuctionInsights(customerId, campaignId, current),
      baseline ? getAuctionInsights(customerId, campaignId, baseline) : null,
    ]);
    return { data: { current: now.data, baseline: before?.data ?? null }, fetchedAt: now.fetchedAt };
  },
  google_ads_search_terms: async ({ customerId, range, campaignIds, adGroupIds }) => {
    const result = await getSearchTerms(customerId, range, { campaignIds, adGroupIds });
    return { data: result.data, fetchedAt: result.fetchedAt };
  },
  pagespeed: async ({ urls }) => {
    // Each URL on its own: one page Lighthouse can't load doesn't hide the others.
    const results = await Promise.allSettled(urls.map((url) => getPageSpeed(url)));
    const reports = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const failures = results.flatMap((r) => (r.status === 'rejected' ? [message(r.reason)] : []));
    if (reports.length === 0) throw new Error(failures.join('; '));
    return {
      data: reports.map((r) => r.data),
      fetchedAt: reports[0]!.fetchedAt,
      ...(failures.length ? { note: `Some pages could not be tested: ${failures.join('; ')}` } : {}),
    };
  },
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function loadOne(request: IssueSourceRequest, input: IssueSourceInput): Promise<IssueContextSource | null> {
  const { source } = request;
  let params: unknown;
  try {
    params = request.params(input);
  } catch (error) {
    // A selector reading a payload shape it didn't expect: say so instead of failing the page.
    log.warn('IssueAnalysis', `${source} selector failed`, { error: message(error) });
    return { source, fetchedAt: null, data: null, note: `${source} could not be read for this issue: ${message(error)}` } as IssueContextSource;
  }
  if (params === null) return null;
  try {
    const loaded = await (LOADERS[source] as (p: unknown) => Promise<Loaded<typeof source>>)(params);
    return { source, fetchedAt: loaded.fetchedAt, data: loaded.data, note: loaded.note ?? null } as IssueContextSource;
  } catch (error) {
    log.warn('IssueAnalysis', `${source} read failed`, { error: message(error) });
    return { source, fetchedAt: null, data: null, note: `${source} could not be read: ${message(error)}` } as IssueContextSource;
  }
}

/** The profile's sources that apply to this issue, in profile order. Sources whose selector returns null are left out. */
export async function loadIssueSources(requests: IssueSourceRequest[], input: IssueSourceInput): Promise<IssueContextSource[]> {
  const results = await Promise.all(requests.map((request) => loadOne(request, input)));
  return results.filter((r): r is IssueContextSource => r !== null);
}
