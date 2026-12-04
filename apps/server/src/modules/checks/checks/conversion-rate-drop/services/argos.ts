// apps/server/src/modules/checks/checks/conversion-rate-drop/services/argos.ts
//
// The two Argos reads: reporting_targets for the account's websites, and the account's
// conversion_lag_automation multipliers. A failure in either makes the run partial, not failed
// (spec, Run Recording), so the caller catches them.

import { RowDataPacket } from 'mysql2';
import type { ConversionRateDropLagFactor, ConversionRateDropTierTarget } from '@argos/types';
import { argosPool } from '../../../../../config/database';

interface TargetRow extends RowDataPacket {
  site_id: number;
  tier_name: string | null;
  target: string | null;
}

interface LagRow extends RowDataPacket {
  lag_days: number;
  search_lag: number | null;
  shopping_lag: number | null;
}

/**
 * reporting_targets.target is a varchar holding a fraction: 0.05 is a 5% cost-of-sale target.
 * '', '0', NULL and non-numeric values are no target.
 *
 * A value of 1 or more is the ExCOS marker, not a 100% target: it marks a tier deliberately kept
 * out of cost-of-sale reporting. Four of the 150 rows carry it, named ExCOS, exCOS, DemGen and
 * Tactical Spend USA. Same rule as budget-constrained's EXCLUDED_TARGET_MARKER.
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
): Promise<ConversionRateDropTierTarget[]> {
  if (websiteIds.length === 0) return [];
  const [rows] = await argosPool.query<TargetRow[]>(
    `SELECT site_id, tier_name, target FROM reporting_targets
      WHERE site_id IN (?) AND tier_name IS NOT NULL AND tier_name <> ''`,
    [websiteIds],
  );

  const tiers: ConversionRateDropTierTarget[] = [];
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

/** days-ago → factors. Empty when the account has no rows, and then nothing is grossed up. */
export async function lagFactors(
  customerId: string,
): Promise<Map<number, ConversionRateDropLagFactor>> {
  const [rows] = await argosPool.query<LagRow[]>(
    'SELECT lag_days, search_lag, shopping_lag FROM conversion_lag_automation WHERE account_id = ?',
    [customerId],
  );
  const lag = new Map<number, ConversionRateDropLagFactor>();
  for (const row of rows) {
    lag.set(Number(row.lag_days), {
      search: Number(row.search_lag ?? 0),
      shopping: Number(row.shopping_lag ?? 0),
    });
  }
  return lag;
}
