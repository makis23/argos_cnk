// apps/server/src/modules/checks/checks/inefficient-pmax-spend/services/argos.ts
//
// The two Argos reads: reporting_targets for the account's websites, and the account's
// conversion_lag_automation multipliers. A failure in either makes the run partial, not failed
// (spec, Run Recording), so the caller catches them.

import { RowDataPacket } from 'mysql2';
import type { InefficientPmaxTierTarget } from '@argos/types';
import { argosPool } from '../../../../../config/database';

interface TargetRow extends RowDataPacket {
  site_id: number;
  tier_name: string | null;
  target: string | null;
}

interface LagRow extends RowDataPacket {
  lag_days: number;
  search_lag: number | null;
}

/**
 * reporting_targets.target is a varchar holding a fraction: 0.05 is a 5% cost-of-sale target.
 * '', '0', NULL and non-numeric values are no target.
 *
 * A value of 1 or more is the ExCOS marker, not a 100% target: it marks a tier deliberately kept
 * out of cost-of-sale reporting. Four of the 150 rows carry it, named ExCOS, exCOS, DemGen and
 * Tactical Spend USA. Same rule as budget-constrained and cpc-spike.
 *
 * This matters more here than in those checks. Legacy averages the site's targets when no label
 * matches, so a site whose only target is the marker averages to exactly 1 and every campaign on
 * it is judged against "spend everything you earn" -- which no campaign ever exceeds, silently
 * disabling the active-hangover branch for that client. Two Outdoor Research campaigns were in
 * that state on 8 October 2026.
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
 * Tier targets for the account's websites, pinned website first so its tier wins where two
 * websites share an account and both name the same tier.
 */
export async function tierTargets(
  websiteIds: readonly number[],
): Promise<InefficientPmaxTierTarget[]> {
  if (websiteIds.length === 0) return [];
  const [rows] = await argosPool.query<TargetRow[]>(
    `SELECT site_id, tier_name, target FROM reporting_targets
      WHERE site_id IN (?) AND tier_name IS NOT NULL AND tier_name <> ''`,
    [websiteIds],
  );

  const tiers: InefficientPmaxTierTarget[] = [];
  const seen = new Set<string>();
  for (const websiteId of websiteIds) {
    for (const row of rows) {
      if (Number(row.site_id) !== websiteId) continue;
      const tierName = String(row.tier_name);
      if (seen.has(tierName)) continue;
      const target = parseTarget(row.target);
      if (target === null) continue;
      seen.add(tierName);
      tiers.push({ tierName, target });
    }
  }
  return tiers;
}

/**
 * days-ago -> the factor conversion value is grossed up by. Empty when the account has no rows,
 * and then nothing is grossed up.
 *
 * Only the search factor is read, which is what the spec specifies and what legacy does. Unlike
 * Conversion Rate Drop there is no channel to choose between: every campaign here is Performance
 * Max. search_lag and shopping_lag are identical in all 1,216 rows in any case.
 *
 * This correction carries more weight here than in any other check in the area. A three-day
 * window sits one to three days back, where the portfolio-average factors are roughly 1.40, 1.35
 * and 1.32, so most of the window's conversion value has not landed yet. The stop-loss branch
 * does not read revenue at all, which is part of why it produces most of the output.
 */
export async function lagFactors(customerId: string): Promise<Map<number, number>> {
  const [rows] = await argosPool.query<LagRow[]>(
    'SELECT lag_days, search_lag FROM conversion_lag_automation WHERE account_id = ?',
    [customerId],
  );
  const lag = new Map<number, number>();
  for (const row of rows) lag.set(Number(row.lag_days), Number(row.search_lag ?? 0));
  return lag;
}
