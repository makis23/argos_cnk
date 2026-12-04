// apps/server/src/modules/shared/data/google-ads/auction-insights.ts
//
// Who a campaign competes with in the auction, and how often they show above it: Google Ads
// auction insights by competitor domain. The API only has the Search metrics (no Shopping
// equivalents). Google may refuse the fields for an account; that surfaces as a thrown error
// the caller turns into a note.

import type { AuctionInsights, DataSourceResult, SourceDateRange } from '@argos/types';
import { liveSource } from '../source';
import { customerDigits, dateClause, gaql, idList, text } from './query';

const TTL_MS = 15 * 60 * 1000;

interface Row {
  segments?: { auction_insight_domain?: string };
  metrics?: {
    auction_insight_search_impression_share?: unknown;
    auction_insight_search_overlap_rate?: unknown;
    auction_insight_search_outranking_share?: unknown;
    auction_insight_search_position_above_rate?: unknown;
    auction_insight_search_top_impression_percentage?: unknown;
    auction_insight_search_absolute_top_impression_percentage?: unknown;
  };
}

/** A rate Google may withhold (absent) or report; kept as a fraction. */
const rate = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export async function getAuctionInsights(
  customerId: string,
  campaignId: string,
  range: SourceDateRange,
): Promise<DataSourceResult<AuctionInsights>> {
  const customer = customerDigits(customerId);
  const where = `campaign.id = ${idList([campaignId])} AND ${dateClause(range)}`;

  return liveSource('google_ads_auction_insights', `${customer}:${where}`, TTL_MS, async () => {
    const rows = await gaql<Row>(
      customer,
      `SELECT segments.auction_insight_domain,
              metrics.auction_insight_search_impression_share,
              metrics.auction_insight_search_overlap_rate,
              metrics.auction_insight_search_outranking_share,
              metrics.auction_insight_search_position_above_rate,
              metrics.auction_insight_search_top_impression_percentage,
              metrics.auction_insight_search_absolute_top_impression_percentage
         FROM campaign
        WHERE ${where}`,
      'Auction insights',
    );
    return {
      campaignId,
      range,
      rows: rows
        .map((row) => ({
          domain: text(row.segments?.auction_insight_domain),
          impressionShare: rate(row.metrics?.auction_insight_search_impression_share),
          overlapRate: rate(row.metrics?.auction_insight_search_overlap_rate),
          outrankingShare: rate(row.metrics?.auction_insight_search_outranking_share),
          positionAboveRate: rate(row.metrics?.auction_insight_search_position_above_rate),
          topOfPageRate: rate(row.metrics?.auction_insight_search_top_impression_percentage),
          absoluteTopOfPageRate: rate(row.metrics?.auction_insight_search_absolute_top_impression_percentage),
        }))
        .sort((a, b) => (b.impressionShare ?? -1) - (a.impressionShare ?? -1)),
    };
  });
}
