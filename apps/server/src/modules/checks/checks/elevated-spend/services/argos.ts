// apps/server/src/modules/checks/checks/elevated-spend/services/argos.ts
//
// The three Argos reads: the accounts and websites in scope, the cost-of-sale targets for a
// website, and an account's conversion_lag_automation multipliers.
//
// This check lists its own targets instead of calling checks/services/targets.ts. That service
// deliberately pins a shared account to ONE website, so its issues keep a stable website_id; this
// check needs the opposite, because the target is read per site_id and the spec makes website_id
// part of the grain. One run per account and website, with the same scope clause the shared
// service uses (active clients, a start date, and no end date or one inside the last 7 days).

import { RowDataPacket } from 'mysql2';
import type { ElevatedSpendTarget, ElevatedSpendTierTarget } from '@argos/types';
import { argosPool } from '../../../../../config/database';

interface AccountRow extends RowDataPacket {
  account_id: number | string;
  website_id: number;
  website_name: string | null;
  client_id: number;
  client_name: string | null;
  ended_row: number;
}

interface TargetRow extends RowDataPacket {
  tier_name: string | null;
  target: string | null;
}

interface LagRow extends RowDataPacket {
  lag_days: number;
  search_lag: number | null;
  shopping_lag: number | null;
}

/**
 * One target per account and website, in scope per the spec's calculation step 2: active clients,
 * accounts with a start date, and either no end date or one within the last 7 days. Inside those
 * 7 days the account stays in scope so a real run can close its open issues.
 */
export async function listElevatedSpendTargets(): Promise<ElevatedSpendTarget[]> {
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

  // One row per account and website. A website listed twice for the same account is one target.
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

  const targets: ElevatedSpendTarget[] = [];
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

/**
 * reporting_targets.target is a varchar holding a fraction: 0.05 is a 5% cost-of-sale target.
 * '', '0', NULL and non-numeric values are no target.
 *
 * A value of 1 or more is the ExCOS marker, not a 100% target: it marks a tier deliberately kept
 * out of cost-of-sale reporting. Same rule as budget-constrained, cpc-spike and
 * inefficient-pmax-spend.
 */
export const EXCLUDED_TARGET_MARKER = 1;

export function parseTarget(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  const value = Number(text);
  if (text === '' || !Number.isFinite(value) || value <= 0) return null;
  return value >= EXCLUDED_TARGET_MARKER ? null : value;
}

/**
 * The website's cost-of-sale targets, keyed by tier name.
 *
 * The label name and tier_name are matched exactly, and nothing keeps them in step: renaming
 * either side drops the label silently. The count of labels with no target is the only symptom,
 * which is why the skipped list carries it into the payload.
 */
export async function tierTargets(
  websiteId: number,
): Promise<Map<string, ElevatedSpendTierTarget>> {
  const [rows] = await argosPool.query<TargetRow[]>(
    `SELECT tier_name, target FROM reporting_targets
      WHERE site_id = ? AND tier_name IS NOT NULL AND tier_name <> ''`,
    [websiteId],
  );

  const targets = new Map<string, ElevatedSpendTierTarget>();
  for (const row of rows) {
    const tierName = String(row.tier_name);
    if (targets.has(tierName)) continue;
    const target = parseTarget(row.target);
    if (target === null) continue;
    targets.set(tierName, { tierName, target });
  }
  return targets;
}

/**
 * days-ago -> the multipliers that gross up revenue for that day's age. About 1.48 for yesterday,
 * approaching 1 as the window ages.
 *
 * A failure here makes the run partial rather than failed (spec, Run Recording), so the caller
 * catches it: unadjusted revenue overstates the overspend rather than inventing one.
 */
export async function lagFactors(
  customerId: string,
): Promise<Map<number, { search: number; shopping: number }>> {
  const [rows] = await argosPool.query<LagRow[]>(
    'SELECT lag_days, search_lag, shopping_lag FROM conversion_lag_automation WHERE account_id = ?',
    [customerId],
  );
  const lag = new Map<number, { search: number; shopping: number }>();
  for (const row of rows) {
    lag.set(Number(row.lag_days), {
      search: Number(row.search_lag ?? 0),
      shopping: Number(row.shopping_lag ?? 0),
    });
  }
  return lag;
}
