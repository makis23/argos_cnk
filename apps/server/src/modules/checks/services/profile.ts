// apps/server/src/modules/checks/services/profile.ts
//
// Helpers for check profiles (checks/<name>/profile.ts): change-history type lists more than
// one check uses, and the date arithmetic source selectors need. Pure: no I/O, no env.

/** Google Ads changes that can affect Shopping / PMax serving: campaigns, ad groups, listing groups. */
export const SHOPPING_STRUCTURE = ['CAMPAIGN', 'AD_GROUP', 'AD_GROUP_CRITERION', 'ASSET_GROUP', 'ASSET_GROUP_LISTING_GROUP_FILTER'];

/** 'YYYY-MM-DD' of an ISO datetime or date. */
export function isoDay(iso: string): string {
  return iso.slice(0, 10);
}

/** 'YYYY-MM-DD' `days` days before a 'YYYY-MM-DD' or ISO datetime (UTC). */
export function daysBefore(date: string, days: number): string {
  const d = new Date(`${isoDay(date)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/** The 30 days up to and including the issue's last observation: the usual window for a source read. */
export function last30Days(lastSeen: string): { from: string; to: string } {
  return { from: daysBefore(lastSeen, 29), to: isoDay(lastSeen) };
}
