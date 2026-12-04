// apps/server/src/modules/checks/checks/high-budget-ratio/services/argos.ts
//
// The one Argos read: reporting_targets for the account's websites, for the cost-of-sale context
// in the payload (spec, Implementation Specification item 7).
//
// Context only. A failure here leaves the context out and the run otherwise untouched, which is
// why the caller swallows it rather than recording a partial run: an optional field must never
// decide whether a run can close an issue.
//
// The rule is Budget Constrained's, deliberately: the first reporting_ label that matches a
// tier_name, pinned website first, with a target of 0 or >= 1 treated as no target. It is written
// out here rather than imported so the two checks stay independent of each other.

import { RowDataPacket } from 'mysql2';
import type { HighBudgetRatioTierTarget } from '@argos/types';
import { argosPool } from '../../../../../config/database';

interface TargetRow extends RowDataPacket {
  site_id: number;
  tier_name: string | null;
  target: string | null;
}

/**
 * A target of 1 or more is the ExCOS marker, not a 100% target. reporting_targets stores
 * fractions; the rows holding exactly 1 are tiers deliberately kept out of cost-of-sale
 * reporting, so they have no target to show against.
 */
export const EXCLUDED_TARGET_MARKER = 1;

export function parseTarget(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (text === '') return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value >= EXCLUDED_TARGET_MARKER ? null : value;
}

/** Usable targets for these websites, in the order given, the pinned website first. */
export async function tierTargets(
  websiteIds: readonly number[],
): Promise<HighBudgetRatioTierTarget[]> {
  if (websiteIds.length === 0) return [];

  const [rows] = await argosPool.query<TargetRow[]>(
    `SELECT site_id, tier_name, target FROM reporting_targets
      WHERE site_id IN (?) AND tier_name IS NOT NULL AND tier_name <> ''`,
    [websiteIds],
  );

  const targets: HighBudgetRatioTierTarget[] = [];
  for (const websiteId of websiteIds) {
    for (const row of rows) {
      if (Number(row.site_id) !== websiteId) continue;
      const target = parseTarget(row.target);
      if (target !== null) targets.push({ tierName: String(row.tier_name), target });
    }
  }
  return targets;
}
