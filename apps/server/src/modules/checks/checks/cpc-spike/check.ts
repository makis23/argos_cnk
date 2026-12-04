// apps/server/src/modules/checks/checks/cpc-spike/check.ts
//
// CPC Spike: an enabled non-Performance Max campaign whose cost per click over the last 7 days is
// at least 30% above its prior 30-day baseline and outside its own daily volatility (z ≥ 1.645),
// with severity set by cost of sale against the campaign's reporting_ tier target. Ported from
// the legacy daily_cpc_spike_v1 alert, which keeps running in parallel until this is signed off.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/970260481
//
// Revised 15 October 2026 to Andrew's review:
//   - a campaign whose baseline has fewer than 7 days with clicks is no longer raised. The z gate
//     used to be skipped when it could not be computed, which is how Sunmed's Best Selling
//     Product campaign got through on 7 October
//   - no blended site-average target: no label match is no target
//   - campaigns covered by a bidding seasonality adjustment overlapping the window are skipped
//   - the last bidding change on the campaign goes in the payload
//
// Not built (spec: not implemented / undecided): the under-14-days exclusion.
//
// Run outcomes (spec, Run Recording):
//   label read and daily pull completed            → success, one finding per spiking campaign
//   reporting_targets or lag table unreadable      → partial: findings without cos_ratio, all low
//   not among the manager's children / not ENABLED → skipped
//   label or daily query failed                    → failed (thrown)
//   every row ended within the last 7 days         → success, no findings (closes)

import { enums } from 'google-ads-api';
import type {
  CheckModule,
  CheckRunContext,
  CpcSpikeBiddingChange,
  CpcSpikeDetection,
  CpcSpikeLagFactor,
  CpcSpikeSkipped,
  CpcSpikeTierTarget,
  GoogleAdsAccountTarget,
  IssueCheckDefinition,
  IssueFinding,
  IssueRunResult,
} from '@argos/types';
import { log } from '../../../../utils/log';
import { customerStatusName, managerStatuses } from '../../services/google-ads';
import { listGoogleAdsAccountTargets } from '../../services/targets';
import { lagFactors, tierTargets } from './services/argos';
import { applyLag, detectCpcSpike, FLAT_BASELINE_Z } from './services/detect';
import {
  accountLabels,
  campaignDays,
  lastBiddingChanges,
  seasonalityAdjustments,
} from './services/google-ads';
import { cpcSpikeProfile } from './profile';

// Copied from the spec's Check definition table.
export const CPC_SPIKE: IssueCheckDefinition = {
  checkKey: 'paid_search.cpc_spike',
  module: 'paid_search',
  issueTypes: { cpc_spike: 'performance' },
  issueClass: 'anomaly',
  grain: 'campaign',
  sourceSystem: 'google_ads',
  primaryMeasureKey: 'extra_spend_7d',
  blocksTrust: false,
  blocksReports: [],
  staleAfterDays: 3,
  nextStep:
    'This campaign’s cost per click has risen sharply against its own 30-day baseline. Check for recent bid or tROAS ' +
    'changes first (the payload shows the last one), then for a drop in revenue per click, which points at the ' +
    'landing page or tracking rather than the auction. If a promotion has just ended, apply a negative seasonality ' +
    'adjustment for two to three days.',
};

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const cents = (n: number) => `$${n.toFixed(2)}`;
const pct = (fraction: number) => `${(fraction * 100).toFixed(2)}%`;

export const campaignEntityId = (customerId: string, campaignId: string) =>
  `customers/${customerId}/campaigns/${campaignId}`;

function rationale({ payload: p }: CpcSpikeDetection): string {
  const rise = `a rise of ${Math.round(p.cpcChangePct)}%`;
  const significance =
    p.zScore === null
      ? `${rise} (the baseline has too few days with clicks for a volatility test)`
      : p.zScore === FLAT_BASELINE_Z
        ? `${rise} against a perfectly flat baseline`
        : `${rise} that is ${p.zScore.toFixed(2)} standard deviations above its own baseline`;
  const cos =
    p.cosUnavailableReason !== null
      ? `Cost of sale could not be judged (${p.cosUnavailableReason}).`
      : p.cos === null
        ? 'It earned no revenue in the window, so cost of sale is unavailable.'
        : p.targetCos === null
          ? `Cost of sale is ${pct(p.cos)}, and no cost-of-sale target is set for it.`
          : `Cost of sale is ${pct(p.cos)} against a ${pct(p.targetCos)} target.`;
  return (
    `This campaign’s cost per click averaged ${cents(p.cpcCurrent)} over the last 7 days against ${cents(p.cpcBaseline)} ` +
    `over the prior 30, ${significance}. At the old price its ${p.clicks7d.toLocaleString('en-US')} clicks would have ` +
    `cost ${dollars(p.spendAtBaselineCpc)} rather than ${dollars(p.spend7d)}. ${cos}`
  );
}

function toFinding(detection: CpcSpikeDetection, target: GoogleAdsAccountTarget): IssueFinding {
  const p = detection.payload;
  const measures: Record<string, number> = {
    extra_spend_7d: round(p.extraSpend7d, 2),
    cpc_change_pct: round(p.cpcChangePct, 1),
  };
  if (p.cosRatio !== null) measures.cos_ratio = round(p.cosRatio, 3);
  if (p.vpcChangePct !== null) measures.vpc_change_pct = round(p.vpcChangePct, 1);
  return {
    entityId: campaignEntityId(target.customerId, p.campaignId),
    severity: detection.severity,
    // The board has no client or website column, so the title leads with the website.
    title:
      `${target.websiteName}: ${p.campaignName} CPC rose ${Math.round(p.cpcChangePct)}% to ${cents(p.cpcCurrent)}, ` +
      `costing an extra ${dollars(p.extraSpend7d)} over 7 days`,
    rationale: rationale(detection),
    measures,
    payload: p,
  };
}

async function evaluate(
  target: GoogleAdsAccountTarget,
  ctx: CheckRunContext,
): Promise<IssueRunResult> {
  // Data runs to yesterday (UTC): the last 7 days are the window, the 30 before the baseline.
  const todayMs = Date.UTC(
    ctx.startedAt.getUTCFullYear(),
    ctx.startedAt.getUTCMonth(),
    ctx.startedAt.getUTCDate(),
  );
  const sourceDataAsof = new Date(todayMs);
  if (target.ended) {
    log.info('cpc_spike', `${target.customerId}: account ended in Client Management`);
    return { findings: [], sourceDataAsof };
  }

  const account = (await managerStatuses(ctx)).get(target.customerId);
  if (!account)
    return { skipped: 'Account is not among the manager account’s customer_client children' };
  if (account.status !== enums.CustomerStatus.ENABLED) {
    return {
      skipped: `customer_client.status=${account.status} (${customerStatusName(account.status)})`,
    };
  }

  const windowEnd = isoDay(todayMs - DAY_MS);
  const windowStart = isoDay(todayMs - 7 * DAY_MS);
  const baselineStart = isoDay(todayMs - 37 * DAY_MS);
  const labels = await accountLabels(target.customerId);
  const campaigns = await campaignDays(target.customerId, baselineStart, windowEnd, labels);
  const seasonality = await seasonalityAdjustments(target.customerId, windowStart, windowEnd);

  // Payload context: a failure here leaves the run alone and the payload says it is unknown.
  const biddingFrom = isoDay(todayMs - 28 * DAY_MS);
  let biddingChanges = new Map<string, CpcSpikeBiddingChange>();
  let biddingChangeKnown = true;
  try {
    biddingChanges = await lastBiddingChanges(target.customerId, biddingFrom, windowEnd);
  } catch (error) {
    biddingChangeKnown = false;
    log.warn(
      'cpc_spike',
      `${target.customerId}: change_event read failed, last bidding change unknown: ${String(
        (error as Error)?.message ?? error,
      )}`,
    );
  }

  // Pinned website first, so its tier wins on a shared account.
  const websiteIds = [
    target.websiteId,
    ...target.websites.map((w) => w.websiteId).filter((id) => id !== target.websiteId),
  ];
  const [tiersRead, lagRead] = await Promise.allSettled([
    tierTargets(websiteIds),
    lagFactors(target.customerId),
  ]);
  const problems: string[] = [];
  let tiers: CpcSpikeTierTarget[] | null = null;
  let lag = new Map<number, CpcSpikeLagFactor>();
  if (tiersRead.status === 'fulfilled') tiers = tiersRead.value;
  else
    problems.push(
      `reporting_targets read failed: ${String((tiersRead.reason as Error)?.message ?? tiersRead.reason)}`,
    );
  if (lagRead.status === 'fulfilled') lag = lagRead.value;
  else
    problems.push(
      `conversion_lag_automation read failed: ${String((lagRead.reason as Error)?.message ?? lagRead.reason)}`,
    );
  const cosUnavailableReason = problems.length > 0 ? problems.join('; ') : null;
  if (cosUnavailableReason) log.warn('cpc_spike', `${target.customerId}: ${cosUnavailableReason}`);

  applyLag(campaigns, lag, isoDay(todayMs));
  const detectCtx = {
    customerId: target.customerId,
    windowStart,
    windowEnd,
    baselineStart,
    tiers,
    lagAdjusted: lag.size > 0,
    cosUnavailableReason,
    seasonality,
    biddingChanges,
    biddingChangeKnown,
  };

  const results = campaigns.map((campaign) => detectCpcSpike(campaign, detectCtx));
  const skipped: CpcSpikeSkipped[] = results
    .map((result) => result.skipped)
    .filter((s): s is CpcSpikeSkipped => s !== null);
  const detections = results
    .map((result) => result.detection)
    .filter((d): d is CpcSpikeDetection => d !== null);
  // The same list on every issue from the run, so one issue shows what else the account dropped.
  for (const detection of detections) detection.payload.skipped = skipped;
  const findings = detections.map((d) => toFinding(d, target));

  return cosUnavailableReason
    ? { findings, sourceDataAsof, partial: cosUnavailableReason }
    : { findings, sourceDataAsof };
}

export const cpcSpikeCheck: CheckModule<GoogleAdsAccountTarget> = {
  meta: {
    id: 'cpc_spike',
    name: 'CPC Spike',
    description:
      'Flags Google Ads campaigns whose cost per click over the last 7 days has risen sharply against their own 30-day baseline.',
    dataSource: 'google_ads',
    issue: CPC_SPIKE,
    // Spec proposes daily (the legacy cron ran Mondays only), in the legacy 05:45 UTC slot.
    defaultSchedule: { frequency: 'daily', time: '05:45', weekdays: null },
    slackTagRole: 'sem_analyst',
  },
  profile: cpcSpikeProfile,
  listTargets: () => listGoogleAdsAccountTargets(CPC_SPIKE.checkKey),
  evaluate,
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.clientName}`,
    mrkdwn: `📈 *${finding.title} — ${target.clientName}* (${target.customerId})\n\n${finding.rationale}\n\n${CPC_SPIKE.nextStep}`,
  }),
};
