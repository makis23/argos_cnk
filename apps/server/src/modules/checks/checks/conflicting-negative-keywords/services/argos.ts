// apps/server/src/modules/checks/checks/conflicting-negative-keywords/services/argos.ts
//
// The account list. This check lists its own targets rather than calling
// checks/services/targets.ts, because that service pins a shared account to ONE website to keep
// its fingerprints stable, and this check's grain is the website: one run per website, with a
// shared account's campaigns divided by their site_ labels (spec, Implementation change 2).
//
// This is the FOURTH copy of this query. Elevated Spend, Brand Terms In Non-Brand Campaigns and
// Missing Required Campaign Types carry the other three, and each copy's comment says a shared
// helper is the obvious next step and defers it because the siblings were unmerged. They are all
// on main now, so the deferral has expired: extracting one helper and repointing four checks is
// a single contained change, and it belongs in its own PR rather than inside this port.
//
// The scope clause is the standard one: active clients, accounts with a start date, and either no
// end date or one within the last 7 days, so an ended account can still close its issue.

import { RowDataPacket } from 'mysql2';
import type { ConflictingNegativeKeywordsTarget } from '@argos/types';
import { argosPool } from '../../../../../config/database';

interface AccountRow extends RowDataPacket {
  account_id: number | string;
  website_id: number;
  website_name: string | null;
  client_id: number;
  client_name: string | null;
  ended_row: number;
}

export async function listConflictingNegativeKeywordTargets(): Promise<
  ConflictingNegativeKeywordsTarget[]
> {
  const [rows] = await argosPool.query<AccountRow[]>(`
    SELECT ga.id AS account_id, w.id AS website_id, w.name AS website_name,
           c.record_id AS client_id, c.name AS client_name,
           (ga.end_date IS NOT NULL AND ga.end_date <= CURDATE()) AS ended_row
      FROM google_accounts ga
      JOIN websites w ON ga.site_id = w.id
      JOIN clients c ON c.id = w.client_id
     WHERE ga.id IS NOT NULL
       AND ga.start_date IS NOT NULL
       AND c.status = 'Active'
       AND (ga.end_date IS NULL OR ga.end_date >= CURDATE() - INTERVAL 7 DAY)
     ORDER BY w.id
  `);

  const byPair = new Map<string, AccountRow>();
  const websitesPerAccount = new Map<string, Set<number>>();
  for (const row of rows) {
    const customerId = String(row.account_id).replace(/\D/g, '');
    if (!customerId) continue;
    const key = `${customerId}:${row.website_id}`;
    if (!byPair.has(key)) byPair.set(key, row);
    const websites = websitesPerAccount.get(customerId) ?? new Set<number>();
    websites.add(Number(row.website_id));
    websitesPerAccount.set(customerId, websites);
  }

  const targets: ConflictingNegativeKeywordsTarget[] = [];
  for (const row of byPair.values()) {
    const customerId = String(row.account_id).replace(/\D/g, '');
    const websiteId = Number(row.website_id);
    const websiteName = row.website_name ?? `Website ${websiteId}`;
    targets.push({
      clientId: Number(row.client_id),
      clientName: row.client_name ?? '',
      websiteId,
      websiteName,
      accountRef: customerId,
      customerId,
      ended: Number(row.ended_row) === 1,
      websites: [{ websiteId, websiteName }],
      sharedAccount: (websitesPerAccount.get(customerId)?.size ?? 1) > 1,
    });
  }
  return targets.sort((a, b) => a.websiteName.localeCompare(b.websiteName));
}
