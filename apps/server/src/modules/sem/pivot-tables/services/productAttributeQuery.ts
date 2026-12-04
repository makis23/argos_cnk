// apps/server/src/modules/sem/pivot-tables/services/productAttributeQuery.ts
import { CampaignRowInput, CombinedAttributeId, ProductRowInput, AccountRows } from '@argos/types';
import { googleAdsCustomer } from '../../../../services/google-ads-api';
import {
  ATTRIBUTE_SEGMENT_COLUMN,
  ATTRIBUTE_SEGMENT_FIELD,
  toCampaignRow,
  toProductRow,
} from './productAttributeMappers';
import { log } from '../../../../utils/log';


/** GAQL date literals are interpolated below, so they are asserted here, at the point of risk. */
const GAQL_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Two queries per account.
 *
 * Q1 is folded two ways by the reconciliation layer: by attribute value it produces the
 * Product side of each row, and by campaign it produces the product-delivered portion used
 * to compute residual. shopping_performance_view rejects campaign.advertising_channel_type,
 * so channel type comes from Q2 only.
 */
export async function fetchAccountRows(
  googleAccountId: string,
  attribute: CombinedAttributeId,
  startDate: string,
  endDate: string,
): Promise<AccountRows> {
  // The route validates these too, but this function is exported and the service is directly
  // callable, so the coupling would otherwise be invisible where the interpolation happens.
  if (!GAQL_DATE.test(startDate) || !GAQL_DATE.test(endDate)) {
    throw new Error(
      `[CombinedReport] dates must be YYYY-MM-DD, received '${startDate}' to '${endDate}'`,
    );
  }

  const customer = googleAdsCustomer(googleAccountId);

  const segmentColumn = ATTRIBUTE_SEGMENT_COLUMN[attribute];
  const segmentField = ATTRIBUTE_SEGMENT_FIELD[attribute];

  const productQuery = `
    SELECT
      ${segmentColumn},
      campaign.id,
      campaign.name,
      metrics.impressions,
      metrics.clicks,
      metrics.cost_micros,
      metrics.conversions,
      metrics.conversions_value
    FROM shopping_performance_view
    WHERE segments.date BETWEEN '${startDate}' AND '${endDate}'
  `;

  const campaignQuery = `
    SELECT
      campaign.id,
      campaign.name,
      campaign.advertising_channel_type,
      metrics.impressions,
      metrics.clicks,
      metrics.cost_micros,
      metrics.conversions,
      metrics.conversions_value
    FROM campaign
    WHERE segments.date BETWEEN '${startDate}' AND '${endDate}'
  `;

  let productQueryFailed = false;
  let campaignQueryFailed = false;

  const [productRaw, campaignRaw] = await Promise.all([
    customer.query(productQuery).catch((error: any) => {
      productQueryFailed = true;
      log.error('CombinedReport', `product query failed for account ${googleAccountId}:`, error?.message);
      return [] as any[];
    }),
    customer.query(campaignQuery).catch((error: any) => {
      campaignQueryFailed = true;
      log.error('CombinedReport', `campaign query failed for account ${googleAccountId}:`, error?.message);
      return [] as any[];
    }),
  ]);

  const campaignRows = campaignRaw
    .map(toCampaignRow)
    // Campaign scope is "cost > 0 in the period", applied after the fetch to match how the
    // existing PMax path filters shopping rows. Q1 is deliberately not cost-filtered: a
    // product with impressions and no cost still belongs in its attribute value's row.
    .filter((row: CampaignRowInput) => row.metrics.cost > 0);

  return {
    productRows: productRaw.map((raw: any) => toProductRow(raw, segmentField)),
    campaignRows,
    productQueryFailed,
    campaignQueryFailed,
  };
}
