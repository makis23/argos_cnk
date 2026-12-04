// apps/server/src/modules/shared/data/google-ads/search-terms.ts
//
// The searches that triggered ads, with their traffic and cost (search_term_view), summed over
// a date range. Search and Shopping campaigns; Performance Max search terms are a different
// resource (campaign_search_term_insight) and are not read here.

import { enums } from 'google-ads-api';
import type { DataSourceResult, SearchTermOptions, SearchTerms, SourceDateRange } from '@argos/types';
import { liveSource } from '../source';
import { customerDigits, dateClause, enumName, gaql, idList, num, text } from './query';

const TTL_MS = 15 * 60 * 1000;
const DEFAULT_LIMIT = 50;

interface Row {
  search_term_view?: { search_term?: string; status?: unknown };
  campaign?: { id?: unknown; name?: string };
  ad_group?: { id?: unknown; name?: string };
  metrics?: { impressions?: unknown; clicks?: unknown; cost_micros?: unknown; conversions?: unknown; conversions_value?: unknown };
}

export async function getSearchTerms(
  customerId: string,
  range: SourceDateRange,
  options: SearchTermOptions = {},
): Promise<DataSourceResult<SearchTerms>> {
  const customer = customerDigits(customerId);
  const filters = [
    dateClause(range),
    options.campaignIds?.length ? `campaign.id IN (${idList(options.campaignIds)})` : null,
    options.adGroupIds?.length ? `ad_group.id IN (${idList(options.adGroupIds)})` : null,
  ].filter(Boolean);
  const limit = Math.max(1, Math.floor(options.limit ?? DEFAULT_LIMIT));
  const where = filters.join(' AND ');

  return liveSource('google_ads_search_terms', `${customer}:${where}:${limit}`, TTL_MS, async () => {
    // One extra row tells whether the list was cut.
    const rows = await gaql<Row>(
      customer,
      `SELECT search_term_view.search_term, search_term_view.status,
              campaign.id, campaign.name, ad_group.id, ad_group.name,
              metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value
         FROM search_term_view
        WHERE ${where}
        ORDER BY metrics.cost_micros DESC
        LIMIT ${limit + 1}`,
      'Search terms',
    );
    return {
      range,
      truncated: rows.length > limit,
      rows: rows.slice(0, limit).map((row) => ({
        searchTerm: text(row.search_term_view?.search_term),
        status: enumName(enums.SearchTermTargetingStatus, row.search_term_view?.status),
        campaignId: text(row.campaign?.id),
        campaignName: text(row.campaign?.name),
        adGroupId: text(row.ad_group?.id),
        adGroupName: text(row.ad_group?.name),
        impressions: num(row.metrics?.impressions),
        clicks: num(row.metrics?.clicks),
        cost: num(row.metrics?.cost_micros) / 1_000_000,
        conversions: num(row.metrics?.conversions),
        conversionValue: num(row.metrics?.conversions_value),
      })),
    };
  });
}
