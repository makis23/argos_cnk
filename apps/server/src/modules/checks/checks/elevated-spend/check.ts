// apps/server/src/modules/checks/checks/elevated-spend/check.ts
//
// Elevated Spend: a reporting label on course to finish the month spending more than its
// cost-of-sale target allows. The grain is the label, not the campaign, because that is the unit
// the targets are set against and the unit a specialist pulls spend back on.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/964296714
//
// Google Ads only. The legacy alert covered Microsoft in the same handler; that half is dropped
// here (tracking sheet, Elevated Spend Microsoft), so the conversion-lag asymmetry between the
// platforms no longer applies.
//
// Dry run, 15 October 2026, 1 to 14 October: 31 targets over 30 accounts, 29 evaluated and 2
// skipped as not ENABLED (the two CANCELED Link Imaging accounts), none failed or partial. 78
// labels evaluated, 6 with no target, 20 under the threshold. 12 issues, 7 high and 5 medium:
//
//   medium  $7,490  28%  Weaver Equine: Equine (Tier A)                          1.25x
//   medium  $6,173  36%  Outdoor Research: Branded Ads USA/CA (Tier Brand)       1.54x
//   medium  $5,671  26%  Simply Seattle: NonBrand All Customers                  1.22x
//   medium  $3,633  24%  MojoMotoSport: Tier B                                   1.19x
//   high    $2,090  82%  Microscope.com: All Products                            2.92x
//   high    $1,939  66%  123Inkjets.com: All Compatible (B)                      1.93x
//   medium  $1,736  40%  SunmedShop: DemandGen                                   1.51x
//   high    $1,293  61%  Grovemade: Brand                                        2.54x
//   high    $1,109  45%  Weaver Livestock: Brand (Livestock Brand)               1.71x
//   high    $1,052  53%  Grovemade: Desk Shelves                                 2.52x
//   high      $647  52%  Biddy Murphy: All Products                              1.56x
//   high      $580  98%  Microscope.com: Manufacturers (ex House Brands)        22.22x
//
// The count matches the spec's pass condition exactly, and the Weaver duplicate is gone: "Brand
// (Livestock Brand)" now raises once, under Weaver Livestock, because its campaigns carry
// site_4609. Weaver Leather Supply's own labels are all under the threshold.
//
// The severity split is 7 high and 5 medium against the spec's 8 and 4. The one difference is
// SunmedShop DemandGen, whose share is 39.5% — a tenth of a point under the line, so it reads 40%
// rounded and scores medium. Nothing separates it from the spec's run but a few hours of revenue
// maturing. It is the boundary, not a disagreement about the rule.
//
// The top four by money are all medium, which is the spec's accepted consequence of ranking on
// share: high means furthest off target, and at_risk_amount sorts the board inside a tier.
//
// Run outcomes (spec, Run Recording):
//   campaigns read and classified, including zero rows → success (opens, updates, closes)
//   the lag table could not be read                     → partial, severity capped at medium
//   day of month is 6 or lower                          → skipped (closes nothing)
//   account not ENABLED, or not a child of the manager  → skipped (closes nothing)
//   any query threw                                     → failed (thrown)
//
// One run per account AND website, not per account. Every other Google check pins a shared
// account to one website so its issues keep a stable website_id; this one cannot, because the
// target is read per site_id and the same label name means two different things on two websites.
// See services/argos.ts.

import { enums } from 'google-ads-api';
import type {
  CheckModule,
  CheckRunContext,
  ElevatedSpendCampaignShare,
  ElevatedSpendPayload,
  ElevatedSpendTarget,
  IssueCheckDefinition,
  IssueFinding,
  IssueRunResult,
} from '@argos/types';
import { log } from '../../../../utils/log';
import { customerStatusName, managerStatuses } from '../../services/google-ads';
import { FIRST_DAY_OF_MONTH_EVALUATED, detect, severityFor } from './detect';
import { lagFactors, listElevatedSpendTargets, tierTargets } from './services/argos';
import { accountLabels, dailyRows, poolLabels, priorMonthTotals } from './services/google-ads';
import { elevatedSpendProfile } from './profile';

const MODULE = 'elevated_spend';

/** Copied from the spec's Check definition table. */
export const ELEVATED_SPEND: IssueCheckDefinition = {
  checkKey: 'paid_search.elevated_spend',
  module: 'paid_search',
  issueTypes: { elevated_spend: 'performance' },
  issueClass: 'anomaly',
  grain: 'reporting_label',
  sourceSystem: 'google_ads',
  primaryMeasureKey: 'at_risk_amount',
  blocksTrust: false,
  blocksReports: [],
  staleAfterDays: 3,
  nextStep:
    'This reporting group is on course to spend more this month than its cost-of-sale target ' +
    'allows. Look at the campaigns under the label, find what changed, and pull spend back or fix ' +
    'the efficiency before month end.',
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const percent = (n: number) => `${(n * 100).toFixed(1)}%`;
const round = (n: number, places: number) => {
  const factor = 10 ** places;
  return Math.round(n * factor) / factor;
};

async function evaluate(
  target: ElevatedSpendTarget,
  ctx: CheckRunContext,
): Promise<IssueRunResult> {
  const year = ctx.startedAt.getUTCFullYear();
  const month = ctx.startedAt.getUTCMonth();
  const dayOfMonth = ctx.startedAt.getUTCDate();

  // Projecting a month from a handful of days means nothing. Skipped, not success, so an open
  // issue keeps its row instead of closing on the 1st and reopening on the 7th (change 11).
  if (dayOfMonth < FIRST_DAY_OF_MONTH_EVALUATED) {
    return {
      skipped: `Day ${dayOfMonth} of the month: too few days elapsed to project month end`,
    };
  }

  const daysElapsed = dayOfMonth - 1;
  const monthStart = new Date(Date.UTC(year, month, 1));
  const windowEnd = new Date(Date.UTC(year, month, daysElapsed));
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const sourceDataAsof = windowEnd;

  // The same days of last month, clamped: on 31 March the comparison is 1 to 28 February.
  const priorMonthLength = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const priorStart = new Date(Date.UTC(year, month - 1, 1));
  const priorEnd = new Date(Date.UTC(year, month - 1, Math.min(daysElapsed, priorMonthLength)));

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

  // The lag table is read first: revenue is grossed up per day, before the pool loses the days.
  // A failure here makes the run partial — it opens and updates but closes nothing, and every
  // issue it writes is capped at medium, because unadjusted revenue overstates the overspend.
  let lag = new Map<number, { search: number; shopping: number }>();
  let partial: string | null = null;
  try {
    lag = await lagFactors(target.customerId);
  } catch (error) {
    partial = `conversion_lag_automation read failed: ${(error as Error)?.message ?? String(error)}`;
    log.warn(MODULE, `${target.customerId}: ${partial}`);
  }

  // Everything below throws on failure, so the run is failed and closes nothing (change 2).
  const targets = await tierTargets(target.websiteId);
  const labels = await accountLabels(target.customerId);
  const [rows, prior] = await Promise.all([
    dailyRows(target.customerId, iso(monthStart), iso(windowEnd)),
    priorMonthTotals(target.customerId, iso(priorStart), iso(priorEnd)),
  ]);

  // A shared account splits its campaigns by site_<websiteId>. If the account carries no site_
  // label at all the split cannot be made, and treating that as a clean empty result would close
  // every issue on both websites, so the run is partial instead.
  if (target.sharedAccount && labels.site.size === 0) {
    return {
      findings: [],
      sourceDataAsof,
      partial:
        `Account ${target.customerId} serves more than one website and carries no site_ label, ` +
        'so its campaigns cannot be split between them',
    };
  }

  const pooled = poolLabels(rows, {
    customerId: target.customerId,
    labels,
    websiteId: target.sharedAccount ? target.websiteId : null,
    lag,
    today: Date.UTC(year, month, dayOfMonth),
    prior,
  });

  const lagAdjusted = lag.size > 0;
  const { findings: detected, skipped } = detect(pooled.labels, targets, {
    windowEnd: iso(windowEnd),
    daysElapsed,
    daysInMonth,
  });

  const findings: IssueFinding[] = detected.map((found) => {
    const campaigns: ElevatedSpendCampaignShare[] = [...found.label.campaigns]
      .sort((a, b) => b.spend - a.spend)
      .map((campaign) => ({
        campaignId: campaign.campaignId,
        name: campaign.name,
        spend: round(campaign.spend, 2),
        revenue: round(campaign.revenue, 2),
        priorSpend: round(campaign.priorSpend, 2),
        priorRevenue: round(campaign.priorRevenue, 2),
      }));

    const payload: ElevatedSpendPayload = {
      accountId: target.customerId,
      clientName: target.clientName,
      websiteId: target.websiteId,
      websiteName: target.websiteName,
      platform: 'google_ads',
      tierName: found.label.tierName,
      labelId: found.label.labelId,
      monthStart: iso(monthStart),
      windowEnd: iso(windowEnd),
      priorMonthStart: iso(priorStart),
      priorMonthEnd: iso(priorEnd),
      daysElapsed,
      daysRemaining: found.daysRemaining,
      daysInMonth,
      spendToDate: round(found.label.spend, 2),
      revenueToDate: round(found.label.revenue, 2),
      runRateDays: found.runRateDays,
      runRateSpendPerDay: round(found.runRateSpendPerDay, 2),
      runRateRevenuePerDay: round(found.runRateRevenuePerDay, 2),
      projectedSpend: round(found.projectedSpend, 2),
      projectedRevenue: round(found.projectedRevenue, 2),
      atRisk: round(found.atRisk, 2),
      overspendShare: round(found.overspendShare, 4),
      threshold: round(found.threshold, 2),
      cos: found.cos === null ? null : round(found.cos, 4),
      targetCos: found.targetCos,
      cosRatio: found.cosRatio === null ? null : round(found.cosRatio, 3),
      campaigns,
      lagAdjusted,
      lagFactors: pooled.lagFactors,
      partialRun: partial !== null,
      campaignsWithoutSiteLabel: pooled.campaignsWithoutSiteLabel,
      spendWithoutSiteLabel: round(pooled.spendWithoutSiteLabel, 2),
      skipped,
    };

    const measures: Record<string, number> = {
      at_risk_amount: payload.atRisk,
      overspend_share: payload.overspendShare,
      projected_monthly_spend: payload.projectedSpend,
    };
    if (payload.cosRatio !== null) measures.cos_ratio = payload.cosRatio;

    const campaignCount = `${campaigns.length} campaign${campaigns.length === 1 ? '' : 's'}`;

    // Two title forms (spec, Issue contents). A label with no revenue at all cannot carry a
    // ratio, and its whole projected spend is at risk.
    const title =
      found.cosRatio === null
        ? `${target.websiteName}: ${found.label.tierName} has spent ` +
          `${dollars(found.label.spend)} this month with no revenue, on course for ` +
          `${dollars(found.projectedSpend)}`
        : `${target.websiteName}: ${found.label.tierName} is on course to overspend its target ` +
          `by ${dollars(found.atRisk)} this month`;

    const rationale =
      found.cosRatio === null
        ? `This group has spent ${dollars(found.label.spend)} over ${daysElapsed} days this ` +
          `month and returned nothing, so every projected dollar is at risk. At its rate over ` +
          `the last ${found.runRateDays} days it will finish the month at about ` +
          `${dollars(found.projectedSpend)}, against a ${percent(found.targetCos)} ` +
          `cost-of-sale target, across ${campaignCount}.`
        : `This group has spent ${dollars(found.label.spend)} and returned ` +
          `${dollars(found.label.revenue)} so far this month, ${found.cosRatio.toFixed(1)} times ` +
          `its cost-of-sale target. At its rate over the last ${found.runRateDays} days it will ` +
          `finish the month about ${dollars(found.atRisk)} over what the target allows. Its cost ` +
          `of sale is ${percent(found.cos ?? 0)} against a ${percent(found.targetCos)} target, ` +
          `across ${campaignCount}.`;

    return {
      entityId: found.label.resourceName,
      issueType: 'elevated_spend',
      severity: severityFor(found, { partialRun: partial !== null }),
      title,
      rationale,
      measures,
      payload,
    };
  });

  // Two run facts that are not issue facts and would otherwise disappear without trace.
  //
  // The label census is the first. The label-to-target match is by name and nothing keeps the two
  // sides in step, so renaming either drops a label silently; the spec says the count of labels
  // with no target is the only symptom there is. An account raising nothing has no payload to
  // carry it, which is exactly the account where a silent drop would hide, so it goes on the run.
  //
  // The excluded campaigns are the second: on a shared account they carry a reporting_ label but
  // no site_ label, so they belong to neither website and their spend is reported by neither.
  // The money is what says whether that matters, so the note carries it.
  const noTarget = skipped.filter((s) => s.reason === 'no_target').length;
  const parts = [`${pooled.labels.length} label(s) evaluated, ${noTarget} with no target`];
  if (pooled.campaignsWithoutSiteLabel > 0) {
    parts.push(
      `${pooled.campaignsWithoutSiteLabel} campaign(s) excluded on a shared account for having ` +
        `no site_ label, holding ${dollars(pooled.spendWithoutSiteLabel)} of spend`,
    );
  }
  const note = parts.join('; ');

  if (partial !== null) return { findings, sourceDataAsof, partial };
  return { findings, sourceDataAsof, note };
}

export const elevatedSpendCheck: CheckModule<ElevatedSpendTarget> = {
  meta: {
    id: 'elevated_spend',
    name: 'Elevated Spend',
    description:
      'Flags reporting labels on course to finish the month over their cost-of-sale target.',
    dataSource: 'google_ads',
    issue: ELEVATED_SPEND,
    // Daily, from day 7. Daily is right here where it is not for the other spend checks: the
    // projection changes every day and the window to act closes at month end.
    defaultSchedule: { frequency: 'daily', time: '06:10', weekdays: null },
    slackTagRole: 'sem_analyst',
  },
  profile: elevatedSpendProfile,
  listTargets: () => listElevatedSpendTargets(),
  evaluate,
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.clientName}`,
    mrkdwn: `📈 *${finding.title} — ${target.clientName}*\n\n${finding.rationale}\n\n${ELEVATED_SPEND.nextStep}`,
  }),
};
