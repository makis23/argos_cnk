// apps/server/src/modules/checks/checks/cpc-spike/services/detect.ts
//
// The CPC spike maths, pure: gates, target match, severity and payload for one campaign. Ported
// from the legacy jobs/alerts/cpc-spike detection (same numbers), with the spec's corrections:
// the z gate is 1.645 (the legacy comments saying 2.0 were wrong), severity names follow the
// issue ENUM (critical→high, elevated→medium, monitor→low), and a target of 0 / '' / non-numeric
// counts as no target — as does the ExCOS marker, 1 or more, see parseTarget.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/970260481

import { enums } from 'google-ads-api';
import type {
  CpcSpikeCampaign,
  CpcSpikeDay,
  CpcSpikeDetectContext,
  CpcSpikeDetection,
  CpcSpikeLagFactor,
  CpcSpikeResult,
  CpcSpikeSeasonality,
  CpcSpikeSkipped,
  CpcSpikeTargetSource,
  CpcSpikeTierTarget,
  CpcSpikeTrend,
} from '@argos/types';

// Spec, How is the data processed, step 6.
export const MIN_CLICKS_7D = 100;
export const MIN_CPC_CHANGE_PCT = 30;
/** One-tailed p < 0.05. */
export const MIN_Z_SCORE = 1.645;
export const MIN_BASELINE_DAYS_FOR_Z = 7;
/** Returned for a perfectly flat baseline, so it is not divided by zero. */
export const FLAT_BASELINE_Z = 999;

const DAY_MS = 86_400_000;
const sum = (days: CpcSpikeDay[], key: 'cost' | 'clicks' | 'revenue') =>
  days.reduce((s, d) => s + d[key], 0);

/**
 * reporting_targets.target is a varchar holding a fraction: 0.05 is a 5% cost-of-sale target.
 * '', '0', NULL and non-numeric values are no target.
 *
 * A value of 1 or more is the ExCOS marker, not a 100% target: it marks a tier deliberately kept
 * out of cost-of-sale reporting. Measured 9 October 2026, 4 of the 150 rows carry it — ExCOS,
 * exCOS, DemGen and Tactical Spend USA. Read as a target it is the most lenient one possible, so
 * cosRatio collapses and the campaign is dropped by the severity matrix's final branch: a silent
 * false negative, not a false alarm. It also poisons the blended site average in matchTarget
 * below, which is the wider half — on Daniel House Club the marker is the site's only numeric row,
 * so every campaign on the account blends to a 100% target.
 *
 * Same rule as budget-constrained's EXCLUDED_TARGET_MARKER, decided 9 October 2026 after the
 * marker raised a false issue on ScaffoldMart.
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
 * Grosses up each day's revenue by the conversion_lag_automation factor for how many days ago it
 * was (yesterday = 1), with the Shopping factor for Shopping campaigns. Days without a row stay as
 * they are. Mutates and returns the campaigns.
 */
export function applyLag(
  campaigns: CpcSpikeCampaign[],
  lag: Map<number, CpcSpikeLagFactor>,
  today: string,
): CpcSpikeCampaign[] {
  if (lag.size === 0) return campaigns;
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  for (const campaign of campaigns) {
    const shopping = campaign.channelType === enums.AdvertisingChannelType.SHOPPING;
    for (const day of campaign.days) {
      if (day.revenue === 0) continue;
      const daysAgo = Math.max(
        0,
        Math.round((todayMs - Date.parse(`${day.date}T00:00:00Z`)) / DAY_MS),
      );
      const entry = lag.get(daysAgo);
      const factor = entry ? (shopping ? entry.shopping : entry.search) : 0;
      if (factor > 0) day.revenue *= factor;
    }
  }
  return campaigns;
}

/** Current CPC against the baseline's daily-CPC distribution (population stddev). */
function zScore(
  baseline: CpcSpikeDay[],
  cpcCurrent: number,
): { z: number | null; daysWithClicks: number } {
  const daily = baseline.filter((d) => d.clicks > 0).map((d) => d.cost / d.clicks);
  if (daily.length < MIN_BASELINE_DAYS_FOR_Z) return { z: null, daysWithClicks: daily.length };
  const mean = daily.reduce((s, v) => s + v, 0) / daily.length;
  const stdDev = Math.sqrt(daily.reduce((s, v) => s + (v - mean) ** 2, 0) / daily.length);
  if (stdDev === 0)
    return { z: cpcCurrent > mean ? FLAT_BASELINE_Z : 0, daysWithClicks: daily.length };
  return { z: (cpcCurrent - mean) / stdDev, daysWithClicks: daily.length };
}

/** First two days of the window against the last two: ±10% is stable. */
function trend(window: CpcSpikeDay[]): CpcSpikeTrend | null {
  if (window.length < 4) return null;
  const cpcs = (days: CpcSpikeDay[]) =>
    days.filter((d) => d.clicks > 0).map((d) => d.cost / d.clicks);
  const early = cpcs(window.slice(0, 2));
  const late = cpcs(window.slice(-2));
  if (early.length === 0 || late.length === 0) return null;
  const earlyAvg = early.reduce((s, v) => s + v, 0) / early.length;
  const lateAvg = late.reduce((s, v) => s + v, 0) / late.length;
  if (earlyAvg === 0) return null;
  if (lateAvg > earlyAvg * 1.1) return 'rising';
  if (lateAvg < earlyAvg * 0.9) return 'recovering';
  return 'stable';
}

/** Brand by name; "non-brand" / "nonbrand" is not brand. */
export function isBrandCampaign(name: string): boolean {
  return !/non.?brand/i.test(name) && /brand/i.test(name);
}

/**
 * The first reporting_ label matching a tier, else no target.
 *
 * The blended site average was removed on 13 October 2026. When no label matched it averaged
 * every tier on the website and judged the campaign against a number nobody set, which on an
 * account whose only numeric row is the ExCOS marker meant a 100% target and a low issue off it.
 * No label match is now no target, which lands the campaign on the low row honestly.
 */
function matchTarget(
  labels: string[],
  tiers: CpcSpikeTierTarget[],
): { target: number; source: CpcSpikeTargetSource; tierName: string } | null {
  for (const label of labels) {
    const tier = tiers.find((t) => t.tierName === label);
    if (tier) return { target: tier.target, source: 'label', tierName: tier.tierName };
  }
  return null;
}

/**
 * The adjustment covering this campaign during the detection window, or null.
 *
 * Spec step 4: one whose campaigns list includes it, or whose advertising_channel_types include
 * its channel type. The adjustments are already filtered to those overlapping the window.
 */
export function coveringAdjustment(
  campaign: CpcSpikeCampaign,
  adjustments: readonly CpcSpikeSeasonality[],
): CpcSpikeSeasonality | null {
  for (const adjustment of adjustments) {
    if (adjustment.campaigns.includes(campaign.resourceName)) return adjustment;
    if (adjustment.channelTypes.includes(campaign.channelType)) return adjustment;
  }
  return null;
}

const NOTHING: CpcSpikeResult = { detection: null, skipped: null };
const skip = (
  campaign: CpcSpikeCampaign,
  skipped: Omit<CpcSpikeSkipped, 'campaignName'>,
): CpcSpikeResult => ({
  detection: null,
  skipped: { campaignName: campaign.name, ...skipped },
});

/**
 * One campaign: a detection when it clears every gate and the severity matrix, a recorded skip
 * when it looked like a spike and was dropped, or neither.
 *
 * Skips are only recorded past the CPC-change gate. Below it sits most of the account on any
 * given day, and listing all of it in every payload would tell nobody anything.
 */
export function detectCpcSpike(
  campaign: CpcSpikeCampaign,
  ctx: CpcSpikeDetectContext,
): CpcSpikeResult {
  const window = campaign.days.filter((d) => d.date >= ctx.windowStart);
  const baseline = campaign.days.filter((d) => d.date < ctx.windowStart);

  const clicks7d = sum(window, 'clicks');
  if (clicks7d < MIN_CLICKS_7D) return NOTHING;

  const spend7d = sum(window, 'cost');
  const baselineClicks = sum(baseline, 'clicks');
  const cpcCurrent = spend7d / clicks7d;
  const cpcBaseline = sum(baseline, 'cost') / baselineClicks;
  if (!cpcBaseline || !Number.isFinite(cpcBaseline)) return NOTHING; // no usable baseline

  const cpcChangePct = ((cpcCurrent - cpcBaseline) / cpcBaseline) * 100;
  if (cpcChangePct < MIN_CPC_CHANGE_PCT) return NOTHING;

  // Past here the campaign looks like a spike, so anything that drops it is worth recording.

  // Spec step 4. A campaign the client is deliberately bidding differently on is not an anomaly.
  const adjustment = coveringAdjustment(campaign, ctx.seasonality);
  if (adjustment !== null) {
    return skip(campaign, {
      reason: 'seasonality_adjustment',
      detail: `${adjustment.name} runs ${adjustment.startDate} to ${adjustment.endDate}`,
    });
  }

  const { z, daysWithClicks } = zScore(baseline, cpcCurrent);
  // A null z means the baseline has too few days with clicks to measure volatility at all. This
  // used to fall through the gate and raise anyway, which is how Sunmed's Best Selling Product
  // campaign got through on 7 October 2026: a 30% rise with nothing to say it was unusual.
  if (z === null) {
    return skip(campaign, {
      reason: 'baseline_too_sparse',
      detail: `${daysWithClicks} baseline days with clicks, under the ${MIN_BASELINE_DAYS_FOR_Z} a z-score needs`,
    });
  }
  if (z < MIN_Z_SCORE) return NOTHING; // within the campaign's own volatility

  let consecutiveDaysElevated = 0;
  for (let i = window.length - 1; i >= 0; i--) {
    const d = window[i]!;
    if (d.clicks === 0 || d.cost / d.clicks <= cpcBaseline * 1.3) break;
    consecutiveDaysElevated++;
  }

  const revenue7d = sum(window, 'revenue');
  const baselineRevenue = sum(baseline, 'revenue');
  const vpcCurrent = revenue7d > 0 ? revenue7d / clicks7d : null;
  const vpcBaseline = baselineRevenue > 0 ? baselineRevenue / baselineClicks : null;
  const vpcChangePct =
    vpcCurrent !== null && vpcBaseline !== null
      ? ((vpcCurrent - vpcBaseline) / vpcBaseline) * 100
      : null;

  // Cost of sale is judged only when targets and lag were both read (spec, Run Recording: partial).
  const cos = revenue7d > 0 ? spend7d / revenue7d : null;
  const match =
    ctx.cosUnavailableReason === null && ctx.tiers ? matchTarget(campaign.tiers, ctx.tiers) : null;
  const cosRatio = cos !== null && match ? cos / match.target : null;

  // Spec, Severity Rule. The matrix is complete: every (change, ratio) lands on one row.
  let severity: CpcSpikeDetection['severity'];
  if (cpcChangePct >= 50 && cosRatio !== null && cosRatio >= 1.5) severity = 'high';
  else if (cpcChangePct >= 30 && cosRatio !== null && cosRatio > 1) severity = 'medium';
  else if (cosRatio === null || cosRatio >= 0.8) severity = 'low';
  else {
    // Cost of sale well below target: the CPC rose but efficiency is not at risk.
    return skip(campaign, {
      reason: 'cos_under_target',
      detail: `cost of sale ${(cosRatio * 100).toFixed(0)}% of target`,
    });
  }

  const spendAtBaselineCpc = clicks7d * cpcBaseline;
  return {
    skipped: null,
    detection: {
      severity,
      payload: {
        customerId: ctx.customerId,
        campaignId: campaign.campaignId,
        campaignName: campaign.name,
        channelType:
          (enums.AdvertisingChannelType as unknown as Record<number, string>)[
            campaign.channelType
          ] ?? `UNRECOGNISED_${campaign.channelType}`,
        windowStart: ctx.windowStart,
        windowEnd: ctx.windowEnd,
        baselineStart: ctx.baselineStart,
        cpcCurrent,
        cpcBaseline,
        cpcChangePct,
        clicks7d,
        spend7d,
        spendAtBaselineCpc,
        extraSpend7d: spend7d - spendAtBaselineCpc,
        zScore: z,
        baselineDaysWithClicks: daysWithClicks,
        vpcCurrent,
        vpcBaseline,
        vpcChangePct,
        trend: trend(window),
        consecutiveDaysElevated,
        cos,
        targetCos: match?.target ?? null,
        targetSource: match?.source ?? null,
        tierName: match?.tierName ?? null,
        cosRatio,
        lagAdjusted: ctx.lagAdjusted,
        cosUnavailableReason: ctx.cosUnavailableReason,
        isBrandCampaign: isBrandCampaign(campaign.name),
        lastBiddingChange: ctx.biddingChanges.get(campaign.resourceName) ?? null,
        biddingChangeKnown: ctx.biddingChangeKnown,
        skipped: [],
      },
    },
  };
}
