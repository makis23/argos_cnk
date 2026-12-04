// apps/server/src/modules/checks/checks/budget-constrained/services/argos.ts
//
// Two Argos reads: reporting_targets for the account's websites, and the account's monthly budget
// for the current month. A reporting_targets failure makes the run partial, not failed (spec, Run
// Recording), so the caller catches it.

import { RowDataPacket } from 'mysql2';
import type { BudgetConstrainedTierTarget, BudgetConstrainedTierTargets } from '@argos/types';
import { argosPool } from '../../../../../config/database';
import { parseTarget } from '../detect';

interface TargetRow extends RowDataPacket {
  site_id: number;
  tier_name: string | null;
  target: string | null;
}

interface BudgetRow extends RowDataPacket {
  total: string | null;
}

/**
 * The account's Google budget for the CURRENT month, as set in Client Management, or null.
 *
 * Keyed on account_id and summed, not on the pinned site. account_monthly_budgets holds one row
 * per site, and a shared account's spend pace covers every site it serves: Weaver is one customer
 * id across Weaver Leather Supply ($108,000) and Weaver Livestock ($37,000), so judging its pace
 * against either row alone would call a $145,000 account over budget. It is the only shared
 * account in scope today, and the sum is right whether or not that stays true.
 *
 * Current month only: a stale prior-month budget is not a safe basis for suppressing a finding.
 */
export async function monthlyBudget(accountId: string): Promise<number | null> {
  const connection = await argosPool.getConnection();
  try {
    const [rows] = await connection.execute<BudgetRow[]>(
      `SELECT SUM(budget_amount) AS total
         FROM account_monthly_budgets
        WHERE account_id = ?
          AND channel = 'google'
          AND month = DATE_FORMAT(CURDATE(), '%Y-%m-01')`,
      [accountId],
    );
    const total = Number(rows[0]?.total ?? 0);
    return Number.isFinite(total) && total > 0 ? total : null;
  } finally {
    connection.release();
  }
}

/**
 * Targets for these websites, in the order given (the pinned website first), the same rule
 * cpc-spike uses. `raw` keeps the rejected values so the payload can say "this tier is marked
 * ExCOS" rather than "no target", which are different facts for whoever reads the issue.
 */
export async function tierTargets(
  websiteIds: readonly number[],
): Promise<BudgetConstrainedTierTargets> {
  if (websiteIds.length === 0) return { usable: [], raw: new Map(), anyRows: false };

  const [rows] = await argosPool.query<TargetRow[]>(
    `SELECT site_id, tier_name, target FROM reporting_targets
      WHERE site_id IN (?) AND tier_name IS NOT NULL AND tier_name <> ''`,
    [websiteIds],
  );

  const usable: BudgetConstrainedTierTarget[] = [];
  const raw = new Map<string, number>();
  for (const websiteId of websiteIds) {
    for (const row of rows) {
      if (Number(row.site_id) !== websiteId) continue;
      const tierName = String(row.tier_name);
      const numeric = Number(String(row.target ?? '').trim());
      if (Number.isFinite(numeric) && !raw.has(tierName)) raw.set(tierName, numeric);
      const target = parseTarget(row.target);
      if (target !== null) usable.push({ websiteId, tierName, target });
    }
  }
  return { usable, raw, anyRows: rows.length > 0 };
}
