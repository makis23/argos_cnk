// apps/server/src/modules/checks/checks/budget-constrained/check.ts
//
// Budget Constrained Campaign: an ENABLED campaign losing impressions because its own budget runs
// out, while converting better than its cost-of-sale target. The mirror of High Budget To Spend
// Ratio, which finds budgets far larger than spend.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/964231172
//
// Revised 13 October 2026 to Andrew's review of the first production run. That run opened 34
// issues and about half judged a budget that had already changed during the 30 days. Five rules
// changed: the judged window now starts at the last budget change with a 7-day minimum, the
// implied spend has a $10 floor and a $200 high cut, a per-campaign account-budget gate drops
// raises that would take the account over its month, a cancelled account is skipped rather than
// failed, and the payload carries the budget fields.
//
// Run outcomes (spec, Run Recording):
//   the account is not ENABLED on the manager account    → skipped (opens nothing, closes nothing)
//   every google_accounts row ended within the last 7 days → success, no findings (closes)
//   the campaign query returned, including zero rows     → success
//   reporting_targets unreadable, or the website has none → partial (opens and updates, closes
//                                                           nothing: every campaign would drop
//                                                           at the target step, so a success run
//                                                           would close everything and report an
//                                                           all-clear it cannot stand behind)
//   any Google Ads query failed                          → failed (thrown)

import { enums } from 'google-ads-api';
import type {
  BudgetConstrainedAccountBudget,
  BudgetConstrainedPayload,
  CheckModule,
  CheckRunContext,
  GoogleAdsAccountTarget,
  IssueCheckDefinition,
  IssueFinding,
  IssueRunResult,
} from '@argos/types';
import { log } from '../../../../utils/log';
import { customerStatusName, managerStatuses } from '../../services/google-ads';
import { listGoogleAdsAccountTargets } from '../../services/targets';
import { detect } from './detect';
import { monthlyBudget, tierTargets } from './services/argos';
import {
  accountDailyPace,
  accountLabels,
  accountSpendingLimit,
  campaignDays,
  lastBudgetChanges,
} from './services/google-ads';
import { budgetConstrainedProfile } from './profile';

const MODULE = 'budget_constrained';

/** Spec, Lookback Period: 30 days ending yesterday, for cost and conversion value. */
const WINDOW_DAYS = 30;

/** Spec, step 10: the account's pace comes from the last 7 days, not month to date. */
const PACE_DAYS = 7;

/**
 * How far back the budget-change read reaches. Google serves change_event for 30 days and the
 * boundary is exclusive, so asking for the full 30 fails on every account; see lastBudgetChanges.
 */
const CHANGE_EVENT_DAYS = 29;

/**
 * Spec, Severity Rule. The same cut as High Budget To Spend Ratio, which reads the same campaigns
 * from the other direction. The previous $500 was set against the unclamped measure: clamped, it
 * needs $125 a day of spend to reach and nothing in the portfolio ever did.
 */
export const HIGH_IMPLIED_DAILY = 200;

// Copied from the spec's Check definition table.
export const BUDGET_CONSTRAINED: IssueCheckDefinition = {
  checkKey: 'paid_search.budget_constrained',
  module: 'paid_search',
  issueTypes: { budget_constrained: 'opportunity' },
  issueClass: 'opportunity',
  grain: 'campaign',
  sourceSystem: 'google_ads',
  primaryMeasureKey: 'implied_extra_daily_spend',
  blocksTrust: false,
  blocksReports: [],
  staleAfterDays: 10,
  nextStep:
    'This campaign runs out of budget while converting better than its target. Raise its daily budget ' +
    'towards the suggested figure in the payload. If the payload shows no account budget, confirm the ' +
    'account can spend more first.',
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const percent = (n: number) => `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`;
const round = (n: number, places: number) => {
  const factor = 10 ** places;
  return Math.round(n * factor) / factor;
};

/** 21 September, for a rationale that reads like a sentence. */
const longDate = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });

/**
 * Spec, step 10. The Google Ads account budget when it holds a finite cap, otherwise the budget
 * the specialists set in Client Management for the current month.
 *
 * Invoiced accounts report INFINITE, which is an approved budget with no in-platform ceiling, so
 * there is nothing to project against and Argos is the only ceiling that means anything.
 */
async function readAccountBudget(
  customerId: string,
  paceFrom: string,
  paceTo: string,
  startedAt: Date,
): Promise<BudgetConstrainedAccountBudget> {
  const [googleLimit, argosBudget, dailyPace] = await Promise.all([
    accountSpendingLimit(customerId),
    monthlyBudget(customerId),
    accountDailyPace(customerId, paceFrom, paceTo, PACE_DAYS),
  ]);

  const daysInMonth = new Date(
    Date.UTC(startedAt.getUTCFullYear(), startedAt.getUTCMonth() + 1, 0),
  ).getUTCDate();

  if (googleLimit !== null) {
    return { monthlyBudget: googleLimit, source: 'google_ads', dailyPace, daysInMonth };
  }
  if (argosBudget !== null) {
    return { monthlyBudget: argosBudget, source: 'argos', dailyPace, daysInMonth };
  }
  return { monthlyBudget: null, source: 'none', dailyPace, daysInMonth };
}

async function evaluate(
  target: GoogleAdsAccountTarget,
  ctx: CheckRunContext,
): Promise<IssueRunResult> {
  const end = new Date(ctx.startedAt.getTime() - 86_400_000);
  const start = new Date(ctx.startedAt.getTime() - WINDOW_DAYS * 86_400_000);
  const paceStart = new Date(ctx.startedAt.getTime() - PACE_DAYS * 86_400_000);
  const changeStart = new Date(ctx.startedAt.getTime() - CHANGE_EVENT_DAYS * 86_400_000);
  const sourceDataAsof = end;

  if (target.ended) {
    log.info(MODULE, `${target.customerId}: account ended in Client Management`);
    return { findings: [], sourceDataAsof };
  }

  // Spec, step 2. A cancelled account refuses every query, which would otherwise be recorded as a
  // failed run forever: the two Link Imaging accounts failed every run before this.
  const account = (await managerStatuses(ctx)).get(target.customerId);
  if (!account) {
    return { skipped: 'Account is not among the manager account’s customer_client children' };
  }
  if (account.status !== enums.CustomerStatus.ENABLED) {
    return {
      skipped: `customer_client.status=${account.status} (${customerStatusName(account.status)})`,
    };
  }

  const labels = await accountLabels(target.customerId);
  const budgetChanges = await lastBudgetChanges(target.customerId, iso(changeStart), iso(end));
  const campaigns = await campaignDays(
    target.customerId,
    iso(start),
    iso(end),
    labels,
    budgetChanges,
  );
  if (campaigns.length === 0) return { findings: [], sourceDataAsof };

  // Pinned website first, so a shared account resolves a shared tier name to the pinned site.
  const websiteIds = [target.websiteId, ...target.websites.map((w) => w.websiteId)].filter(
    (id, index, all) => all.indexOf(id) === index,
  );

  let targets;
  try {
    targets = await tierTargets(websiteIds);
  } catch (error) {
    // Not failed: the campaign read succeeded, so the run has real data — it just cannot judge
    // efficiency. Partial opens and updates but never closes.
    return {
      findings: [],
      sourceDataAsof,
      partial: `reporting_targets read failed: ${String((error as Error)?.message ?? error)}`,
    };
  }
  if (!targets.anyRows) {
    return {
      findings: [],
      sourceDataAsof,
      partial: `no reporting_targets rows for website ${target.websiteId}, so no campaign can be judged`,
    };
  }

  const accountBudget = await readAccountBudget(
    target.customerId,
    iso(paceStart),
    iso(end),
    ctx.startedAt,
  );

  const { findings: detected, skipped } = detect(
    campaigns,
    targets.usable,
    targets.raw,
    accountBudget,
    iso(end),
  );

  const findings: IssueFinding[] = detected.map((found) => {
    const implied = round(found.impliedExtraDailySpend, 2);
    const payload: BudgetConstrainedPayload = {
      accountId: target.customerId,
      clientName: target.clientName,
      websiteName: target.websiteName,
      campaignId: found.campaign.campaignId,
      campaignName: found.campaign.name,
      channelType: found.campaign.channelType,
      campaignUrl: `https://ads.google.com/aw/campaigns/settings?campaignId=${found.campaign.campaignId}&__e=${target.customerId}`,
      avgLostImpressionShare: round(found.avgLostImpressionShare, 4),
      daysWithShare: found.daysWithShare,
      daysInWindow: found.windowDays,
      windowStart: found.windowStart,
      lastBudgetChange: found.campaign.lastBudgetChange,
      currentDailyBudget: round(found.campaign.dailyBudget, 2),
      budgetIsShared: found.campaign.explicitlyShared,
      avgDailySpend: round(found.avgDailySpend, 2),
      suggestedDailyBudget: Math.round(found.suggestedDailyBudget),
      currentCos: round(found.currentCos, 4),
      targetCos: found.targetCos,
      tierName: found.tierName,
      monthlyBudget:
        accountBudget.monthlyBudget === null ? null : round(accountBudget.monthlyBudget, 2),
      monthlyBudgetSource: accountBudget.source,
      accountDailyPace: round(accountBudget.dailyPace, 2),
      projectedMonthSpend:
        found.projectedMonthSpend === null ? null : round(found.projectedMonthSpend, 2),
      skipped,
    };

    const since =
      found.campaign.lastBudgetChange === null
        ? `In the last ${WINDOW_DAYS} days`
        : `Since its last budget change on ${longDate(found.campaign.lastBudgetChange)}`;
    const room =
      accountBudget.monthlyBudget === null
        ? 'no account budget is recorded, so confirm the account can spend more'
        : "the account's monthly budget has room";

    // Always a raise: detect drops any campaign whose suggested budget is not above the one it
    // already holds (budget_not_binding), so this sentence can never ask for a cut.
    const advice =
      `so raising the budget from ${dollars(found.campaign.dailyBudget)} towards ` +
      `${dollars(found.suggestedDailyBudget)} a day should buy profitable volume. That is roughly ` +
      `${dollars(implied)} a day more at current efficiency.`;

    return {
      entityId: found.campaign.resourceName,
      severity: implied >= HIGH_IMPLIED_DAILY ? 'high' : 'medium',
      // The board has no client or website column, so the title leads with the website.
      title:
        `${target.websiteName}: ${found.campaign.name} is losing ${percent(found.avgLostImpressionShare)} of ` +
        `impressions to its budget while converting at ${percent(found.currentCos)} against a ` +
        `${percent(found.targetCos)} target, worth about ${dollars(implied)} a day`,
      rationale:
        `${since} this campaign has lost ${percent(found.avgLostImpressionShare)} of its available ` +
        `impressions to budget. It is converting at ${percent(found.currentCos)} against a ` +
        `${percent(found.targetCos)} target, and ${room}, ${advice}` +
        (found.campaign.explicitlyShared
          ? ' This budget is shared, so the raise moves every campaign on it.'
          : ''),
      measures: {
        implied_extra_daily_spend: implied,
        budget_lost_impression_share: payload.avgLostImpressionShare,
        cos_headroom: round(found.cosHeadroom, 4),
      },
      payload,
    };
  });

  return { findings, sourceDataAsof };
}

export const budgetConstrainedCheck: CheckModule<GoogleAdsAccountTarget> = {
  meta: {
    id: 'budget_constrained',
    name: 'Budget Constrained Campaign',
    description:
      'Flags campaigns losing impressions to their own budget while converting better than their cost-of-sale target.',
    dataSource: 'google_ads',
    issue: BUDGET_CONSTRAINED,
    // Spec: weekly. The measure moves slowly and raising a budget is not a same-day fix. Monday,
    // matching High Budget To Spend Ratio deliberately: the two read the same campaigns from
    // opposite directions and should be read together.
    defaultSchedule: { frequency: 'weekly', time: '05:50', weekdays: [1] },
    slackTagRole: 'sem_analyst',
  },
  profile: budgetConstrainedProfile,
  listTargets: () => listGoogleAdsAccountTargets(BUDGET_CONSTRAINED.checkKey),
  evaluate,
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.clientName}`,
    mrkdwn: `📈 *${finding.title} — ${target.clientName}*\n\n${finding.rationale}\n\n${BUDGET_CONSTRAINED.nextStep}`,
  }),
};
