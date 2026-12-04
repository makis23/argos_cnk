// apps/server/src/modules/checks/checks/inefficient-pmax-spend/detect.ts
//
// The rule, pure. Spec 983465994, "How is the data processed", steps 1 to 7.
//
// Two branches, not three. The spec's own implementation note says the reach-expansion branch
// "cannot currently fire", and it is not carried across. Legacy tests segments.ad_network_type
// against the strings CONTENT, YOUTUBE and DISCOVER, but google-ads-api 24.1.0 returns that field
// as a number, so the comparison is never true. Fixing the comparison is not enough to revive it:
// the three legacy names map to codes 4, 8 and 12, while the portfolio also serves on 7 MIXED,
// 11 GMAIL and 13 MAPS. Gmail and Maps are not reach inventory and MIXED is by definition partly
// not, so which of the eight codes count as reach is a decision, not a type fix. Reviving the
// branch before that decision is taken would ship an incomplete definition of the thing it
// measures. The issue type stays in the vocabulary so the discriminator need not change later.
//
// The averaging fallback is also gone. Legacy averages the site's tier targets when no label
// matches, which is how two Outdoor Research campaigns came to be measured against the ExCOS
// sentinel: averaging a single 1 produces 1, read as "spend everything you earn", which silently
// disables the active-hangover branch for that client. Three merged checks now record "no target"
// and never raise instead, and this follows them.
//
// That change has one consequence worth being deliberate about. Stop loss never reads the target
// -- it is a conversions test -- so requiring one before reaching it would drop findings legacy
// caught. The target is therefore required only by the hangover branch, and a campaign without
// one still goes through stop loss. Measured 10 October 2026: one campaign, Outdoor Research's
// "[SB] Tier ExCOS: Tactical PMax (Non-Brand) (AC) - US", is a $152 stop loss that gating on the
// target would have thrown away.

import type {
  InefficientPmaxCampaign,
  InefficientPmaxDay,
  InefficientPmaxDetection,
  InefficientPmaxFinding,
  InefficientPmaxNoTarget,
  InefficientPmaxTierTarget,
  InefficientPmaxWeakZeroRun,
} from '@argos/types';

/** Spec, step 3. Below this a three-day read says nothing. */
export const MIN_SPEND_3D = 30;

/** Spec, step 5 and the Severity Rule. Multiples of the cost-of-sale target. */
export const COS_HIGH_MULTIPLE = 1.5;
export const COS_SEVERE_MULTIPLE = 3;

/** Spec, step 5. How far above the baseline mean a CPC must sit to count as elevated. */
export const CPC_SD_MULTIPLE = 1.5;

/** Spec, step 5, persistence gate: days of the three that must individually clear the threshold. */
export const MIN_DAYS_ABOVE_COS = 2;

/**
 * Spec, step 5, recovery gate. If the window's last day runs at this share of its first day's
 * cost of sale or better, the campaign is already correcting itself and is not raised.
 */
export const COS_RECOVERY_FRACTION = 0.85;

/** Spec, step 6. */
export const STOP_LOSS_DAYS = 3;
export const MIN_BASELINE_CONVERSIONS = 3;

/**
 * Spec, step 6. Conversions the baseline rate expects across the zero run, below which the run
 * proves nothing.
 *
 * The first three production days opened 25 stop losses and 7 closed within a day or two. A
 * campaign with 3 baseline conversions in 11 days goes 3 days without one by chance about half
 * the time, so the run was measuring luck rather than a stall.
 */
export const MIN_EXPECTED_CONVERSIONS = 3;

/**
 * Baseline length in days: the 14-day pull minus the 3-day window.
 *
 * Fixed rather than taken from the rows the campaign actually has. A campaign that ran on 4 of
 * the 11 days has a higher true daily rate than baselineConversions / 11, so dividing by 11
 * understates the expectation and errs towards not raising, which is the direction this change
 * is for.
 */
export const BASELINE_DAYS = 11;

/** Conversions the baseline rate expects over a zero run of `days`. */
export function expectedConversionsOverRun(baselineConversions: number, days: number): number {
  return (baselineConversions / BASELINE_DAYS) * days;
}

/** Legacy fallback for when the baseline has fewer than two days with clicks, so no sd exists. */
export const CPC_FLAT_FALLBACK = 0.95;

const sum = (
  days: readonly InefficientPmaxDay[],
  key: 'cost' | 'clicks' | 'conversions' | 'revenue',
) => days.reduce((total, day) => total + day[key], 0);

/**
 * Trailing days with spend and no conversions, counted back over all fourteen days rather than
 * the three-day window. The gate is the same either way -- three trailing zero days are
 * necessarily the window's three -- but the number reported is the campaign's real run, which is
 * what the rationale quotes and what should increment by one each morning it persists.
 *
 * A day with no spend ends the count rather than being skipped: the campaign was not running, so
 * it is not evidence either way.
 */
export function trailingZeroConversionDays(days: readonly InefficientPmaxDay[]): number {
  let count = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    const day = days[i]!;
    if (day.cost === 0) break;
    if (day.conversions !== 0) break;
    count++;
  }
  return count;
}

/** Sample standard deviation of the baseline's daily CPCs. Zero when fewer than two days qualify. */
export function baselineCpcSd(baseline: readonly InefficientPmaxDay[]): number {
  const cpcs = baseline.filter((d) => d.clicks > 0 && d.cost > 0).map((d) => d.cost / d.clicks);
  if (cpcs.length < 2) return 0;
  const mean = cpcs.reduce((total, value) => total + value, 0) / cpcs.length;
  const variance =
    cpcs.reduce((total, value) => total + (value - mean) ** 2, 0) / (cpcs.length - 1);
  return Math.sqrt(variance);
}

export function isCpcElevated(
  cpcRecent: number,
  cpcBaseline: number,
  baseline: readonly InefficientPmaxDay[],
): boolean {
  if (cpcBaseline === 0) return false;
  const sd = baselineCpcSd(baseline);
  if (sd > 0) return cpcRecent > cpcBaseline + CPC_SD_MULTIPLE * sd;
  return cpcRecent >= cpcBaseline * CPC_FLAT_FALLBACK;
}

/**
 * Days of the window whose own cost of sale clears the threshold. A day with spend and no revenue
 * counts: its cost of sale is infinite, which is above any threshold. A day with no spend counts
 * in neither direction.
 */
export function daysAboveCosThreshold(
  window: readonly InefficientPmaxDay[],
  targetCos: number,
): number {
  return window.filter((day) => {
    if (day.cost === 0) return false;
    if (day.revenue === 0) return true;
    return day.cost / day.revenue / targetCos > COS_HIGH_MULTIPLE;
  }).length;
}

/**
 * True when the window's cost of sale is clearly falling. Needs revenue at both ends: without it
 * there is no direction to read, and a campaign that earned nothing on either day is the opposite
 * of recovering.
 */
export function isCosRecovering(window: readonly InefficientPmaxDay[]): boolean {
  const first = window[0];
  const last = window[window.length - 1];
  if (!first || !last || first.date === last.date) return false;
  if (first.revenue === 0 || last.revenue === 0) return false;
  return last.cost / last.revenue <= (first.cost / first.revenue) * COS_RECOVERY_FRACTION;
}

/** The campaign's target through its first reporting_ label naming a tier that carries one. */
export function matchTarget(
  campaign: InefficientPmaxCampaign,
  tiers: readonly InefficientPmaxTierTarget[],
): InefficientPmaxTierTarget | null {
  for (const name of campaign.tiers) {
    const tier = tiers.find((t) => t.tierName === name);
    if (tier) return tier;
  }
  return null;
}

export function detectOne(
  campaign: InefficientPmaxCampaign,
  windowStart: string,
  tiers: readonly InefficientPmaxTierTarget[],
):
  | { finding: InefficientPmaxFinding }
  | { noTarget: InefficientPmaxNoTarget }
  | { weakZeroRun: InefficientPmaxWeakZeroRun }
  | null {
  const window = campaign.days.filter((d) => d.date >= windowStart);
  const baseline = campaign.days.filter((d) => d.date < windowStart);

  const spend3d = sum(window, 'cost');
  if (spend3d < MIN_SPEND_3D) return null;

  const clicks3d = sum(window, 'clicks');
  const baselineClicks = sum(baseline, 'clicks');
  const cpcRecent = clicks3d > 0 ? spend3d / clicks3d : 0;
  const cpcBaseline = baselineClicks > 0 ? sum(baseline, 'cost') / baselineClicks : 0;

  const conversions3d = sum(window, 'conversions');
  const baselineConversions = sum(baseline, 'conversions');
  const revenue3d = sum(window, 'revenue');
  const cos = revenue3d > 0 ? spend3d / revenue3d : null;

  const tier = matchTarget(campaign, tiers);
  const targetCos = tier?.target ?? null;
  const cosRatio = cos !== null && targetCos !== null ? cos / targetCos : null;
  const consecutiveDaysNoConversion = trailingZeroConversionDays(campaign.days);

  const base = {
    campaign,
    spend3d,
    conversions3d,
    cos,
    targetCos,
    cosRatio,
    tierName: tier?.tierName ?? null,
    cpcRecent,
    cpcBaseline,
    consecutiveDaysNoConversion,
    baselineConversions,
  };

  // Active hangover, tested first: expensive, returning too little, persistently, and not already
  // correcting. Needs a target, so a campaign without one falls through to stop loss.
  if (
    targetCos !== null &&
    cosRatio !== null &&
    cosRatio > COS_HIGH_MULTIPLE &&
    isCpcElevated(cpcRecent, cpcBaseline, baseline) &&
    daysAboveCosThreshold(window, targetCos) >= MIN_DAYS_ABOVE_COS &&
    !isCosRecovering(window)
  ) {
    return { finding: { ...base, issueType: 'active_hangover' } };
  }

  // Stop loss: spending and returning nothing at all, on a campaign the baseline proves converts.
  // No target is read here, by design.
  if (
    consecutiveDaysNoConversion >= STOP_LOSS_DAYS &&
    baselineConversions >= MIN_BASELINE_CONVERSIONS
  ) {
    // The run also has to be long enough to mean something at this campaign's own rate.
    const expectedConversions = expectedConversionsOverRun(
      baselineConversions,
      consecutiveDaysNoConversion,
    );
    if (expectedConversions < MIN_EXPECTED_CONVERSIONS) {
      return {
        weakZeroRun: {
          campaignName: campaign.name,
          spend3d,
          baselineConversions,
          consecutiveDaysNoConversion,
          expectedConversions: Math.round(expectedConversions * 10) / 10,
        },
      };
    }
    return { finding: { ...base, issueType: 'stop_loss' } };
  }

  // Reach expansion would be tested here. See the header.

  // Nothing fired. Record the missing target only where it could have changed the answer, which
  // is to say only when the hangover branch is the one that could not run.
  if (targetCos === null) {
    return { noTarget: { campaignName: campaign.name, spend3d, tiers: [...campaign.tiers] } };
  }
  return null;
}

export function detect(
  campaigns: readonly InefficientPmaxCampaign[],
  windowStart: string,
  tiers: readonly InefficientPmaxTierTarget[],
): InefficientPmaxDetection {
  const findings: InefficientPmaxFinding[] = [];
  const noTarget: InefficientPmaxNoTarget[] = [];
  const weakZeroRun: InefficientPmaxWeakZeroRun[] = [];
  for (const campaign of campaigns) {
    const result = detectOne(campaign, windowStart, tiers);
    if (!result) continue;
    if ('finding' in result) findings.push(result.finding);
    else if ('weakZeroRun' in result) weakZeroRun.push(result.weakZeroRun);
    else noTarget.push(result.noTarget);
  }
  return { findings, noTarget, weakZeroRun };
}

/**
 * Spec, Severity Rule. Stop loss is critical because the campaign is returning nothing at all.
 *
 * Measured 10 October 2026: 10 critical, 0 high. Every issue today is a stop loss, so the high
 * band -- an active hangover between 1.5x and 3x target -- is written and tested but has no live
 * example. The spec's own 8 October run had three of them, so the band is reachable, not dead.
 */
/**
 * Spec, Severity Rule. Both levels came down one on 13 October 2026: the first three production
 * days opened 29 issues, 25 of them critical stop losses, and critical belongs to outages.
 */
export function severityFor(finding: InefficientPmaxFinding): 'high' | 'medium' {
  if (finding.issueType === 'stop_loss') return 'high';
  if (finding.cosRatio !== null && finding.cosRatio > COS_SEVERE_MULTIPLE) return 'high';
  return 'medium';
}
