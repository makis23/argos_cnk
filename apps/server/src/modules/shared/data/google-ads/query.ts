// apps/server/src/modules/shared/data/google-ads/query.ts
//
// GAQL plumbing for the shared Google Ads sources. GAQL has no placeholders, so every value put
// into a query goes through one of the validators below (ids are digits, dates are YYYY-MM-DD).
//
// The client and error helpers live in services/google-ads-api.

import type { SourceDateRange } from '@argos/types';
import { asError, describeGoogleAdsError, googleAdsCustomer } from '../../../../services/google-ads-api';

/** Customer ids arrive as 1234567890 or 123-456-7890; GAQL wants digits. */
export function customerDigits(customerId: string): string {
  const digits = customerId.replace(/-/g, '');
  if (!/^\d+$/.test(digits)) throw new Error(`Not a Google Ads customer id: ${customerId}`);
  return digits;
}

/** A comma-separated id list for `IN (…)`. Throws on anything but digits. */
export function idList(ids: string[]): string {
  for (const id of ids) if (!/^\d+$/.test(id)) throw new Error(`Not a Google Ads id: ${id}`);
  return ids.join(', ');
}

export function dateClause(range: SourceDateRange): string {
  for (const d of [range.from, range.to]) if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error(`Not a date: ${d}`);
  return `segments.date BETWEEN '${range.from}' AND '${range.to}'`;
}

/** Runs a GAQL query; NO_DATA_TO_DISPLAY reads as no rows, anything else throws an Error. */
export async function gaql<Row>(customerId: string, query: string, what: string): Promise<Row[]> {
  try {
    return (await googleAdsCustomer(customerDigits(customerId)).query(query)) as unknown as Row[];
  } catch (error) {
    if (describeGoogleAdsError(error).includes('NO_DATA_TO_DISPLAY')) return [];
    throw asError(error, `${what} query failed for ${customerId}`);
  }
}

export const enumName = (map: object, value: unknown): string =>
  (map as Record<number, string>)[Number(value)] ?? `UNRECOGNISED_${String(value)}`;

/** Ids and metrics may arrive as numbers, strings or Long-like values. */
export const num = (value: unknown): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value));
