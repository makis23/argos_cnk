// apps/server/src/modules/checks/checks/inefficient-pmax-spend/check.ts
//
// Inefficient PMax Spend: an ENABLED Performance Max campaign spending without returning, judged
// over three days against its own preceding eleven. Performance Max gives the advertiser almost
// no control over where the money goes, so there is no setting to point at and no single report
// that shows it; the only way to catch it is to watch spend against return over a short window.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/983465994
//
// Dry run, 10 October 2026, V2 scope: 31 accounts, 29 evaluated and 2 skipped as not ENABLED.
// 164 enabled Performance Max campaigns with spend; 34 under $30 over the three days, 114 clearing
// no branch, 6 recorded as having no usable target. 10 issues, all critical, all stop loss:
//
//   $154  Sunflora / [SB] Non-Brand PMAX - Best Selling Products            4 days
//   $152  Outdoor Research / [SB] Tier ExCOS: Tactical PMax (Non-Brand)     3 days, no target
//   $147  Outdoor Research / [SB] Tier A: PMax Feed Only (PT - Gloves)      3 days
//   $90   Weaver Leather / [SB] Tier A: Non-Brand PMax Equine               3 days
//   $83   Link Imaging / [SB] Tier B: QST PMax (Compatible)                 3 days
//   $82   Weaver Leather / [SB] Tier C: (LC) Non-Brand PMax                 6 days
//   $69   Outdoor Research / [SB] Tier A: PMax Feed Only (PT - Footwear)    5 days
//   $56   Outdoor Research / [SB] Tier A: PMax (Ferrosi Collection)         3 days
//   $56   Royal Swimming Pools / [SB] Tier B: PMax - Non-Brand Pool Liners  3 days
//   $37   MojoMotoSport / [SB] Tier B: PMax (BBR)                           4 days
//
// The spec's own 8 October run gave 10 issues too, but 7 critical and 3 high. Today there are no
// active hangovers at all, so the high band has no live example. It is reachable, not dead: three
// campaigns were in it two days ago.
//
// Three things the legacy handler does that this does not, each deliberate:
//
//   - the averaging fallback is gone. See detect.ts. Six campaigns are recorded as having no
//     usable target and are judged on stop loss alone; two of them carry the ExCOS marker that
//     legacy averaged into a 100% target.
//
//   - the reach-expansion branch is not built. The spec says it cannot currently fire, and
//     reviving it needs a decision about which ad-network codes count as reach, not a type fix.
//     Its query -- a third request per account, segmented by network -- is not sent either.
//
//   - the trailing zero-conversion count is kept over all fourteen days rather than the window.
//     Same gate, but the number reported is the campaign's real run. Today it ranges from 3 to 6,
//     where a window-only count would read 3 for every issue and never increment.
//
// Run outcomes (spec, Run Recording):
//   campaigns and targets read and classified          → success (opens, updates, closes)
//   campaigns read but targets or lag unreadable       → partial (opens and updates, closes
//                                                        nothing: no campaign would have its
//                                                        cost-of-sale context)
//   no enabled Performance Max campaigns               → success, no findings (closes)
//   account not ENABLED, or not a child of the manager → skipped (closes nothing)
//   the campaign or label query threw                  → failed (thrown)
//
// Revised 15 October 2026 to Andrew's review. The first three production days opened 29 issues,
// 25 of them critical stop losses, and 7 of those closed within a day or two:
//   - a stop loss now also needs 3 conversions expected across the zero run at the campaign's own
//     baseline rate. A campaign with 3 baseline conversions in 11 days goes 3 days without one by
//     chance about half the time, which is what most of those 25 were measuring
//   - severity comes down a level: high for a stop loss or a hangover over 3x target, medium for
//     a hangover at 1.5x to 3x. Critical is reserved for outages
//   - an account with no enabled Performance Max campaigns is a success with no findings rather
//     than a skip, so pausing them all closes the issues. This was flagged on the first build as
//     the one place the check differed from its four siblings; Andrew settled it their way

import { enums } from 'google-ads-api';
import type {
  CheckModule,
  CheckRunContext,
  GoogleAdsAccountTarget,
  InefficientPmaxPayload,
  InefficientPmaxTierTarget,
  IssueCheckDefinition,
  IssueFinding,
  IssueRunResult,
} from '@argos/types';
import { log } from '../../../../utils/log';
import { customerStatusName, managerStatuses } from '../../services/google-ads';
import { asError } from '../../../../services/google-ads-api';
import { listGoogleAdsAccountTargets } from '../../services/targets';
import { detect, severityFor } from './detect';
import { lagFactors, tierTargets } from './services/argos';
import { accountLabels, campaignDays } from './services/google-ads';
import { inefficientPmaxSpendProfile } from './profile';

const MODULE = 'inefficient_pmax_spend';
const DAY_MS = 86_400_000;

/** Spec, Lookback Period: 14 days ending yesterday. Last 3 detection, the 11 before baseline. */
const WINDOW_DAYS = 3;
const TOTAL_DAYS = 14;

// Copied from the spec's Check definition table.
export const INEFFICIENT_PMAX_SPEND: IssueCheckDefinition = {
  checkKey: 'paid_search.inefficient_pmax_spend',
  module: 'paid_search',
  issueTypes: { stop_loss: 'waste', active_hangover: 'performance' },
  issueClass: 'anomaly',
  grain: 'campaign',
  sourceSystem: 'google_ads',
  // Not cos_ratio: the stop-loss branch has no cost of sale at all, so all ten of today's issues
  // would show a blank primary measure. Spend exists on every branch.
  primaryMeasureKey: 'spend_3d',
  blocksTrust: false,
  blocksReports: [],
  staleAfterDays: 3,
  nextStep:
    'This Performance Max campaign is spending without returning. Check whether the feed or asset ' +
    'group has changed, whether the conversion tracking is still firing, and whether a recent ' +
    'budget or tROAS change has pushed it into cheaper, worse inventory.',
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const money = (n: number) => `$${n.toFixed(2)}`;
const percent = (n: number) => `${(n * 100).toFixed(1)}%`;
const round = (n: number, places: number) => {
  const factor = 10 ** places;
  return Math.round(n * factor) / factor;
};

async function evaluate(
  target: GoogleAdsAccountTarget,
  ctx: CheckRunContext,
): Promise<IssueRunResult> {
  const today = ctx.startedAt.getTime();
  const windowEnd = new Date(today - DAY_MS);
  const windowStart = new Date(today - WINDOW_DAYS * DAY_MS);
  const baselineStart = new Date(today - TOTAL_DAYS * DAY_MS);
  const sourceDataAsof = windowEnd;

  if (target.ended) {
    log.info(MODULE, `${target.customerId}: account ended in Client Management`);
    return { findings: [], sourceDataAsof };
  }

  const account = (await managerStatuses(ctx)).get(target.customerId);
  if (!account) {
    return { skipped: 'Account is not among the manager account’s customer_client children' };
  }
  if (account.status !== enums.CustomerStatus.ENABLED) {
    return {
      skipped: `customer_client.status=${account.status} (${customerStatusName(account.status)})`,
    };
  }

  let campaigns;
  try {
    const labels = await accountLabels(target.customerId);
    campaigns = await campaignDays(target.customerId, iso(baselineStart), iso(windowEnd), labels);
  } catch (error) {
    throw asError(error, 'Campaign or label query failed');
  }
  // Spec, Run Recording. A success with no findings, not a skip (Andrew, 13 October 2026): an
  // account whose Performance Max campaigns have all been paused should have its issues closed,
  // which a skipped run cannot do. The sibling checks already behave this way.
  if (campaigns.length === 0) {
    return { findings: [], sourceDataAsof };
  }

  // Pinned website first, so its tier wins on a shared account.
  const websiteIds = [target.websiteId, ...target.websites.map((w) => w.websiteId)].filter(
    (id, index, all) => all.indexOf(id) === index,
  );

  let tiers: InefficientPmaxTierTarget[];
  let lag: Map<number, number>;
  try {
    [tiers, lag] = await Promise.all([tierTargets(websiteIds), lagFactors(target.customerId)]);
  } catch (error) {
    // The campaign read succeeded, so the run has real data; it just cannot judge efficiency.
    // Partial opens and updates but never closes.
    return {
      findings: [],
      sourceDataAsof,
      partial: `reporting_targets or conversion_lag_automation read failed: ${String(
        (error as Error)?.message ?? error,
      )}`,
    };
  }

  // Gross up conversion VALUE only, always by the search factor. Conversion counts are left
  // alone, which is what the spec specifies: the stop-loss branch tests conversions against zero,
  // and scaling zero changes nothing either way.
  const lagAdjusted = lag.size > 0;
  if (lagAdjusted) {
    for (const campaign of campaigns) {
      for (const day of campaign.days) {
        const daysAgo = Math.max(
          0,
          Math.round((today - Date.parse(`${day.date}T00:00:00Z`)) / DAY_MS),
        );
        const factor = lag.get(daysAgo) ?? 0;
        if (factor > 0) day.revenue *= factor;
      }
    }
  }

  const { findings: detected, noTarget, weakZeroRun } = detect(campaigns, iso(windowStart), tiers);

  const findings: IssueFinding[] = detected.map((found) => {
    const stopLoss = found.issueType === 'stop_loss';
    const payload: InefficientPmaxPayload = {
      accountId: target.customerId,
      clientName: target.clientName,
      websiteName: target.websiteName,
      campaignId: found.campaign.campaignId,
      campaignName: found.campaign.name,
      campaignUrl: `https://ads.google.com/aw/campaigns/settings?campaignId=${found.campaign.campaignId}&__e=${target.customerId}`,
      issueType: found.issueType,
      windowStart: iso(windowStart),
      windowEnd: iso(windowEnd),
      baselineStart: iso(baselineStart),
      spend3d: round(found.spend3d, 2),
      conversions3d: round(found.conversions3d, 2),
      cos: found.cos === null ? null : round(found.cos, 4),
      targetCos: found.targetCos,
      cosRatio: found.cosRatio === null ? null : round(found.cosRatio, 3),
      tierName: found.tierName,
      cpcRecent: round(found.cpcRecent, 2),
      cpcBaseline: round(found.cpcBaseline, 2),
      consecutiveDaysNoConversion: found.consecutiveDaysNoConversion,
      baselineConversions: round(found.baselineConversions, 2),
      lagAdjusted,
      noTarget,
      weakZeroRun,
    };

    const measures: Record<string, number> = {
      spend_3d: payload.spend3d,
      consecutive_days_no_conversion: found.consecutiveDaysNoConversion,
    };
    // Left out rather than sent as null when the campaign earned nothing or has no target, which
    // is every stop-loss issue.
    if (payload.cosRatio !== null) measures.cos_ratio = payload.cosRatio;

    // The board has no client or website column, so both title forms lead with the website. The
    // grain is the campaign, so naming the campaign is enough to find the thing in the platform.
    //   stop loss:       "{website}: {campaign} has spent {spend_3d} over three days with no
    //                     conversions"
    //   active hangover: "{website}: {campaign} is running at a {cos} cost of sale against a
    //                     {target} target"
    const title = stopLoss
      ? `${target.websiteName}: ${found.campaign.name} has spent ${dollars(found.spend3d)} over ` +
        'three days with no conversions'
      : `${target.websiteName}: ${found.campaign.name} is running at a ${percent(found.cos ?? 0)} ` +
        `cost of sale against a ${percent(found.targetCos ?? 0)} target`;

    const rationale = stopLoss
      ? `This Performance Max campaign has spent ${dollars(found.spend3d)} over the last three ` +
        'days with no conversions at all, after ' +
        `${found.consecutiveDaysNoConversion} consecutive days of the same. It took ` +
        `${Math.round(found.baselineConversions)} conversions in the baseline, so it is known to ` +
        'work. Performance Max gives no setting to point at, so the loss continues until someone ' +
        'acts.' +
        (found.targetCos === null
          ? ' No cost-of-sale target is set for this campaign’s reporting tier, which does not ' +
            'affect this finding: the stop-loss test reads conversions, not revenue.'
          : '')
      : `This Performance Max campaign ran at a ${percent(found.cos ?? 0)} cost of sale over the ` +
        `last three days against a ${percent(found.targetCos ?? 0)} target, ` +
        `${(found.cosRatio ?? 0).toFixed(1)} times it, on ${dollars(found.spend3d)} of spend, and ` +
        `its CPC rose from ${money(found.cpcBaseline)} to ${money(found.cpcRecent)}. It is not ` +
        'recovering within the window.';

    return {
      entityId: found.campaign.resourceName,
      // One campaign can satisfy more than one branch, and an active hangover followed later by a
      // stop loss is two problems with two fixes, not one issue that changes meaning.
      discriminator: found.issueType,
      issueType: found.issueType,
      severity: severityFor(found),
      title,
      rationale,
      measures,
      payload,
    };
  });

  return { findings, sourceDataAsof };
}

export const inefficientPmaxSpendCheck: CheckModule<GoogleAdsAccountTarget> = {
  meta: {
    id: 'inefficient_pmax_spend',
    name: 'Inefficient PMax Spend',
    description:
      'Flags Performance Max campaigns spending without returning, over a three-day window.',
    dataSource: 'google_ads',
    issue: INEFFICIENT_PMAX_SPEND,
    // Spec: daily, 06:05 UTC, matching cron.yaml. Daily is the point of a three-day window — a
    // weekly cadence would let two thirds of each window pass unseen.
    defaultSchedule: { frequency: 'daily', time: '06:05', weekdays: null },
    slackTagRole: 'sem_analyst',
  },
  profile: inefficientPmaxSpendProfile,
  listTargets: () => listGoogleAdsAccountTargets(INEFFICIENT_PMAX_SPEND.checkKey),
  evaluate,
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.clientName}`,
    mrkdwn: `💸 *${finding.title} — ${target.clientName}*\n\n${finding.rationale}\n\n${INEFFICIENT_PMAX_SPEND.nextStep}`,
  }),
};
