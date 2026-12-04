// apps/server/src/modules/checks/checks/empty-product-grouping/services/accounts.ts
//
// The Google Ads accounts this check runs over: active accounts on active clients. Issues group by
// website. An account linked to several websites (Weaver Leather Supply / Weaver Livestock share
// one) gets one run per website, and each run checks only the campaigns carrying that website's
// `site_<websiteId>` label: the SEM site attribution convention (shared/siteAttribution).
//
// client_id is clients.record_id, the int primary key. clients.id is a varchar holding either a
// legacy number or a UUID, and websites.client_id joins to it only through MySQL's implicit cast.
import type { EpgAccountDbRow, EpgAccountRow } from '@argos/types';

/** One run per (digits-only customer id, website). Rows arrive ordered by account then site. */
export function pickAccounts(rows: EpgAccountDbRow[]): EpgAccountRow[] {
  const byAccount = new Map<string, { clientId: number; siteIds: number[] }>();
  for (const r of rows) {
    const customerId = String(r.google_account_id).replace(/\D/g, '');
    const clientId = Number(r.client_id);
    const siteId = Number(r.site_id);
    if (!customerId || !Number.isInteger(clientId)) continue;
    const entry = byAccount.get(customerId) ?? { clientId, siteIds: [] };
    if (!entry.siteIds.includes(siteId)) entry.siteIds.push(siteId);
    byAccount.set(customerId, entry);
  }
  const out: EpgAccountRow[] = [];
  for (const [customerId, { clientId, siteIds }] of byAccount) {
    const sharedAccount = siteIds.length > 1;
    for (const siteId of siteIds) out.push({ customerId, clientId, siteId, sharedAccount });
  }
  return out;
}
