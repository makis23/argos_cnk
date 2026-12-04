// apps/server/src/modules/checks/checks/elevated-spend/detect.ts
//
// The rule, pure. Spec 964296714, "How is the data processed", steps 7 to 9.
//
// The grain is the reporting label, not a campaign: the target is set per label, spend is pooled
// across every campaign carrying it, and the specialist acts on the group.
//
// The projection is month to date plus the last 7 days' daily rate times the days left, not the
// month-to-date average (Andrew, 14 October 2026). The average cannot show a fix: a label fixed on
// day 14 and run at target afterwards keeps the overspend it already incurred inside its average,
// so Outdoor Research Branded Ads would have stayed above the threshold until about day 26. The
// run rate drops as soon as the spending does, while the money already spent still counts toward
// at-risk, which is the honest pair. It also catches a label getting worse this week that a
// month-long average still flatters.
//
// The legacy rule had a second condition, cost of sale above target. It is removed (change 8). It
// was redundant against the threshold — at risk is projected spend minus projected revenue times
// target, so a label at or under target cannot clear a $500 floor — and its only real effect was
// to drop labels with no revenue at all, by accident, because their ratio cannot be computed.
// Those are the worst case the check can find, so they now raise with the share at 1.

import type {
  ElevatedSpendDetection,
  ElevatedSpendFinding,
  ElevatedSpendLabel,
  ElevatedSpendSkipped,
  ElevatedSpendTierTarget,
  ElevatedSpendWindow,
} from '@argos/types';

/** Spec, step 9. At risk must clear the greater of these two. */
export const MIN_AT_RISK = 500;
export const AT_RISK_SPEND_FRACTION = 0.2;

/** Spec, Severity Rule. At or above this share of projected spend is high, below it is medium. */
export const HIGH_OVERSPEND_SHARE = 0.4;

/** Spec, step 7. The run rate averages over this many days, or every day so far if fewer. */
export const RUN_RATE_DAYS = 7;

/**
 * Spec, "Day of month 6 or lower: run skipped". Projecting a month from a handful of days means
 * nothing. Recorded as skipped rather than success, so an open issue keeps its row instead of
 * closing on the 1st and reopening on the 7th.
 */
export const FIRST_DAY_OF_MONTH_EVALUATED = 7;

/** The greater of the flat floor and a share of projected spend. */
export function thresholdFor(projectedSpend: number): number {
  return Math.max(MIN_AT_RISK, AT_RISK_SPEND_FRACTION * projectedSpend);
}

/**
 * Spec, Severity Rule. On the share of projected spend that is over target, not on a flat dollar
 * amount: a share of 0.4 is a cost of sale 1.67 times the target. The threshold already keeps
 * small amounts out, and at_risk_amount stays the primary measure, so money still sorts the board
 * within a tier.
 *
 * A partial run is capped at medium (change 5): without the lag table revenue is understated, so
 * the overspend — and the share it is measured by — reads worse than it is.
 */
export function severityFor(
  finding: ElevatedSpendFinding,
  options: { partialRun?: boolean } = {},
): 'high' | 'medium' {
  if (options.partialRun) return 'medium';
  return finding.overspendShare >= HIGH_OVERSPEND_SHARE ? 'high' : 'medium';
}

/** 'YYYY-MM-DD' shifted by whole days, in UTC. */
function shiftDate(date: string, days: number): string {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Spend and revenue a day over the last `days` calendar days ending at `windowEnd`.
 *
 * The denominator is calendar days, not days with data: a label that spent on 2 of the last 7 days
 * runs at two sevenths of its spending days' rate, and dividing by 2 would project it as if it
 * spent every day. Days with no activity are absent from the series, which is the same as zero.
 */
export function runRate(
  label: Pick<ElevatedSpendLabel, 'days'>,
  windowEnd: string,
  days: number,
): { spendPerDay: number; revenuePerDay: number } {
  if (days <= 0) return { spendPerDay: 0, revenuePerDay: 0 };
  const from = shiftDate(windowEnd, -(days - 1));
  let spend = 0;
  let revenue = 0;
  for (const day of label.days) {
    if (day.date < from || day.date > windowEnd) continue;
    spend += day.spend;
    revenue += day.revenue;
  }
  return { spendPerDay: spend / days, revenuePerDay: revenue / days };
}

export function detectOne(
  label: ElevatedSpendLabel,
  targets: ReadonlyMap<string, ElevatedSpendTierTarget>,
  window: ElevatedSpendWindow,
): { finding: ElevatedSpendFinding } | { skipped: ElevatedSpendSkipped } {
  const { windowEnd, daysElapsed, daysInMonth } = window;
  const target = targets.get(label.tierName);
  if (!target) {
    return {
      skipped: {
        tierName: label.tierName,
        reason: 'no_target',
        spend: label.spend,
        detail: `no cost-of-sale target for this label on the website, so there is nothing to measure its ${Math.round(label.spend)} of spend against`,
      },
    };
  }

  const runRateDays = Math.min(RUN_RATE_DAYS, daysElapsed);
  const daysRemaining = daysInMonth - daysElapsed;
  const { spendPerDay, revenuePerDay } = runRate(label, windowEnd, runRateDays);

  const projectedSpend = label.spend + spendPerDay * daysRemaining;
  const projectedRevenue = label.revenue + revenuePerDay * daysRemaining;
  const atRisk = projectedSpend - projectedRevenue * target.target;
  const threshold = thresholdFor(projectedSpend);
  const cos = label.revenue > 0 ? label.spend / label.revenue : null;
  const cosRatio = cos === null ? null : cos / target.target;
  const overspendShare = projectedSpend > 0 ? atRisk / projectedSpend : 0;

  if (atRisk <= threshold) {
    return {
      skipped: {
        tierName: label.tierName,
        reason: 'under_threshold',
        spend: label.spend,
        detail:
          atRisk <= 0
            ? `at or under its ${(target.target * 100).toFixed(1)}% target`
            : `${Math.round(atRisk)} at risk, under the ${Math.round(threshold)} threshold`,
      },
    };
  }

  return {
    finding: {
      label,
      targetCos: target.target,
      cos,
      cosRatio,
      runRateDays,
      runRateSpendPerDay: spendPerDay,
      runRateRevenuePerDay: revenuePerDay,
      projectedSpend,
      projectedRevenue,
      atRisk,
      overspendShare,
      threshold,
      daysElapsed,
      daysRemaining,
      daysInMonth,
    },
  };
}

export function detect(
  labels: readonly ElevatedSpendLabel[],
  targets: ReadonlyMap<string, ElevatedSpendTierTarget>,
  window: ElevatedSpendWindow,
): ElevatedSpendDetection {
  const findings: ElevatedSpendFinding[] = [];
  const skipped: ElevatedSpendSkipped[] = [];
  for (const label of labels) {
    const result = detectOne(label, targets, window);
    if ('finding' in result) findings.push(result.finding);
    else skipped.push(result.skipped);
  }
  findings.sort((a, b) => b.atRisk - a.atRisk);
  return { findings, skipped };
}
