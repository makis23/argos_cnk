// apps/server/src/modules/checks/checks/conversion-rate-drop/detect.ts
//
// The rule, pure. Spec 983105545, "How is the data processed", steps 4 to 10.
//
// Two tiers, not three. The legacy handler defines critical / elevated / monitor, but gate 6
// rejects anything under a 40% drop and monitor starts at 35%, so monitor cannot be reached and
// nor can the monitor-digest Slack path built on it. The spec's own pre-launch note settles it:
// "nothing is lost by deleting it and nothing is gained by keeping it as written". Measured again
// on 9 October 2026 under V2 scope: zero campaigns sit in the 35-40% band at all, so the band is
// empty as well as unreachable. Moving gate 6 to 35% is the change that needs Andrew; keeping two
// tiers preserves what the check does today.

import type {
  ConversionRateDropCampaign,
  ConversionRateDropDay,
  ConversionRateDropDetection,
  ConversionRateDropFinding,
  ConversionRateDropSkipped,
  ConversionRateDropTierTarget,
} from '@argos/types';

/** Spec, steps 4 to 7. */
export const MIN_WINDOW_DAYS = 5;
export const MIN_BASELINE_DAYS = 14;
export const MIN_BASELINE_CVR = 0.005;
export const MIN_CLICKS_FLOOR = 100;
export const MIN_DROP_PCT = 40;

/** Spec, Severity Rule. A drop at or past this is high on its own. */
export const HIGH_DROP_PCT = 50;

/** Clicks needed to detect a 50% relative drop at 90% confidence: K * (1 - p) / p. */
export const POWER_K = 10.824;

/**
 * Spec, step 8. Conversions at exactly zero on this many clicks is a tracking break rather than a
 * quiet week, so it skips the statistical-power gate.
 *
 * Raised from 200 to 300 on 13 October 2026: the check opened 13 issues in its first 3 days of
 * production, 7 of them critical, and the floor is one of the places that noise came from. A
 * campaign at zero on 200 clicks is more often a quiet week than a broken tag.
 */
export const ZERO_CONVERSION_CLICKS = 300;

/** Spec, Severity Rule, third row. Cost of sale past this multiple of target is high. */
export const COS_HIGH_MULTIPLE = 3;

/**
 * Spec, Severity Rule. A campaign still inside its cost-of-sale target caps at medium: its
 * conversion rate fell, but it is still making money at target.
 */
export const COS_RATIO_STILL_PROFITABLE = 1;

/** Spec, step 9. A campaign needs at least this many trailing days down to be raised. */
export const MIN_CONSECUTIVE_DAYS_DOWN = 1;

/** Spec, step 9. A day counts as down when its CVR is under this share of baseline. */
export const STREAK_FRACTION = 0.75;

/** Spec, Edge Cases: recent daily spend under this share of baseline reads as a promotion ending. */
export const PROMOTION_END_SPEND_FRACTION = 0.7;

const sum = (
  days: readonly ConversionRateDropDay[],
  key: 'cost' | 'clicks' | 'conversions' | 'revenue',
) => days.reduce((total, day) => total + day[key], 0);

/**
 * Trailing days whose CVR is under 75% of baseline, counting back from the end of the window.
 *
 * The most recent day is excluded when the account has lag rows, because that day's conversions
 * are the least complete and would read as a drop on almost every campaign. With lag data the
 * streak is therefore computed over 6 days, not 7.
 */
export function consecutiveDaysDown(
  window: readonly ConversionRateDropDay[],
  baselineCvr: number,
  lagAdjusted: boolean,
): number {
  const days = lagAdjusted ? window.slice(0, -1) : window;
  const threshold = baselineCvr * STREAK_FRACTION;
  let streak = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    const day = days[i]!;
    if (day.clicks === 0) break;
    if (day.conversions / day.clicks >= threshold) break;
    streak++;
  }
  return streak;
}

/** The campaign's cost-of-sale target through its first reporting_ label that names a tier. */
export function matchTarget(
  campaign: ConversionRateDropCampaign,
  tiers: readonly ConversionRateDropTierTarget[],
): ConversionRateDropTierTarget | null {
  for (const name of campaign.tiers) {
    const tier = tiers.find((t) => t.tierName === name);
    if (tier) return tier;
  }
  return null;
}

export function detectOne(
  campaign: ConversionRateDropCampaign,
  windowStart: string,
  tiers: readonly ConversionRateDropTierTarget[],
  lagAdjusted: boolean,
): { finding: ConversionRateDropFinding } | { skipped: ConversionRateDropSkipped } | null {
  const window = campaign.days.filter((d) => d.date >= windowStart);
  const baseline = campaign.days.filter((d) => d.date < windowStart);
  if (window.length < MIN_WINDOW_DAYS || baseline.length < MIN_BASELINE_DAYS) return null;

  const baselineClicks = sum(baseline, 'clicks');
  if (baselineClicks === 0) return null;
  const baselineCvr = sum(baseline, 'conversions') / baselineClicks;
  if (baselineCvr < MIN_BASELINE_CVR) return null;

  const recentClicks = sum(window, 'clicks');
  // A campaign converting at 0.6% needs ~167 clicks before one conversion is even expected.
  if (recentClicks < Math.max(MIN_CLICKS_FLOOR, 1 / baselineCvr)) return null;

  const currentCvr = sum(window, 'conversions') / recentClicks;
  const cvrChangePct = ((currentCvr - baselineCvr) / baselineCvr) * 100;
  const dropAbs = -cvrChangePct;
  if (dropAbs < MIN_DROP_PCT) return null;

  const brokenTracking = currentCvr === 0 && recentClicks >= ZERO_CONVERSION_CLICKS;
  const clicksNeeded = (POWER_K * (1 - baselineCvr)) / baselineCvr;
  if (!brokenTracking && recentClicks < clicksNeeded) {
    return {
      skipped: {
        campaignName: campaign.name,
        reason: 'insufficient_power',
        cvrChangePct,
        recentClicks,
        clicksNeeded: Math.round(clicksNeeded),
      },
    };
  }

  // Spec, step 9. A campaign whose latest day is already back at three-quarters of baseline has
  // recovered on its own; raising it sends a specialist after something that has stopped.
  const daysDown = consecutiveDaysDown(window, baselineCvr, lagAdjusted);
  if (daysDown < MIN_CONSECUTIVE_DAYS_DOWN) {
    return {
      skipped: {
        campaignName: campaign.name,
        reason: 'recovering',
        cvrChangePct,
        recentClicks,
      },
    };
  }

  const spend = sum(window, 'cost');
  const revenue = sum(window, 'revenue');
  const cos = revenue > 0 ? spend / revenue : null;
  const tier = matchTarget(campaign, tiers);
  const cosRatio = cos !== null && tier ? cos / tier.target : null;

  const baselineDailySpend = sum(baseline, 'cost') / baseline.length;
  const recentDailySpend = spend / window.length;
  const likelyPromotionEnd =
    baselineDailySpend > 0 && recentDailySpend < baselineDailySpend * PROMOTION_END_SPEND_FRACTION;

  return {
    finding: {
      campaign,
      baselineCvr,
      currentCvr,
      cvrChangePct,
      recentClicks,
      spend,
      revenue,
      cos,
      cosRatio,
      tierName: tier?.tierName ?? null,
      targetCos: tier?.target ?? null,
      consecutiveDaysDown: daysDown,
      brokenTracking,
      likelyPromotionEnd,
    },
  };
}

export function detect(
  campaigns: readonly ConversionRateDropCampaign[],
  windowStart: string,
  tiers: readonly ConversionRateDropTierTarget[],
  lagAdjusted: boolean,
): ConversionRateDropDetection {
  const findings: ConversionRateDropFinding[] = [];
  const skipped: ConversionRateDropSkipped[] = [];
  for (const campaign of campaigns) {
    const result = detectOne(campaign, windowStart, tiers, lagAdjusted);
    if (!result) continue;
    if ('finding' in result) findings.push(result.finding);
    else skipped.push(result.skipped);
  }
  return { findings, skipped };
}

/**
 * Spec, Severity Rule. Two reachable levels.
 *
 * Measured 9 October 2026: 2 critical and 2 high, and zero cost-of-sale upgrades — the third row
 * is written and tested but has no live example.
 */
/**
 * Spec, Severity Rule. Every level came down one on 13 October 2026: the first three days of
 * production opened 13 issues, 7 of them critical, and critical belongs to outages.
 *
 * A campaign still inside its cost-of-sale target caps at medium however far its conversion rate
 * fell, because it is still making money at target. A tracking break is never capped: with no
 * conversions at all there is no cost of sale to be inside.
 */
export function severityFor(finding: ConversionRateDropFinding): 'high' | 'medium' {
  if (finding.brokenTracking) return 'high';
  if (finding.cosRatio !== null && finding.cosRatio < COS_RATIO_STILL_PROFITABLE) return 'medium';
  if (-finding.cvrChangePct >= HIGH_DROP_PCT) return 'high';
  if (finding.cosRatio !== null && finding.cosRatio > COS_HIGH_MULTIPLE) return 'high';
  return 'medium';
}
