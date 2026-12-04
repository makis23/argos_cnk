// apps/server/src/modules/checks/checks/high-budget-ratio/check.ts
//
// High Budget To Spend Ratio: an ENABLED campaign whose daily budget is more than five times what
// it actually spends on a day it runs, or which holds a budget and spends nothing at all. The
// money is parked rather than lost, which is why the issue class is opportunity. The mirror of
// Budget Constrained Campaign, which finds budgets small enough to cost impressions.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/963772461
//
// Revised 13 October 2026 to Andrew's review. Six rules changed:
//   - the campaign list is read unsegmented and spend joined on, so a campaign that spends
//     nothing is seen and raised with the whole budget as excess, instead of being invisible and
//     instead of a flagged campaign closing its issue by going quiet
//   - Performance Max is in scope; Inefficient PMax Spend does not look at budgets at all, so
//     nothing covered parked PMax budget
//   - spend is averaged only over the days since the campaign's last budget change, with nothing
//     judged under 7 days after a change, the same rule as Budget Constrained
//   - a $10 floor on excess, and the high cut moves from $500 to $200
//   - a cancelled account records a skipped run instead of failing every week
//   - the lookback is 28 days, not 49 (Andrew, 13 October 2026): change_event reaches 29 days, so
//     49 left 20 days of the window unreadable and 39 campaigns were judged across a budget
//     change the check could not see. 28 is also four whole weeks, so every weekday appears the
//     same number of times, which is what 49 was chosen for.
//
// Run outcomes (spec, Run Recording):
//   the account is not ENABLED on the manager account    → skipped (opens nothing, closes nothing)
//   every google_accounts row ended within the last 7 days → success, no findings (closes)
//   every Google Ads query returned, including zero rows → success
//   any Google Ads query failed                          → failed (thrown)
//   partial                                              → not reachable. The one Argos read is
//                                                          the cost-of-sale context, and a failure
//                                                          there leaves the context out rather
//                                                          than changing the run: an optional
//                                                          field must never decide whether a run
//                                                          can close an issue.

import { enums } from 'google-ads-api';
import type {
  CheckModule,
  CheckRunContext,
  GoogleAdsAccountTarget,
  HighBudgetRatioPayload,
  IssueCheckDefinition,
  IssueFinding,
  IssueRunResult,
} from '@argos/types';
import { log } from '../../../../utils/log';
import { customerStatusName, managerStatuses } from '../../services/google-ads';
import { listGoogleAdsAccountTargets } from '../../services/targets';
import { detect } from './detect';
import { tierTargets } from './services/argos';
import { accountLabels, campaignsWithSpend, lastBudgetChanges } from './services/google-ads';
import { highBudgetRatioProfile } from './profile';

const MODULE = 'high_budget_ratio';

/**
 * Spec, Lookback Period: 28 days ending yesterday. Four whole weeks, and inside change_event's
 * 29-day reach with a day to spare.
 */
const WINDOW_DAYS = 28;

/**
 * Spec, Severity Rule. The same cut as Budget Constrained, which reads the same campaigns from the
 * other direction.
 */
export const HIGH_EXCESS_DAILY = 200;

export const HIGH_BUDGET_RATIO: IssueCheckDefinition = {
  checkKey: 'paid_search.high_budget_ratio',
  module: 'paid_search',
  issueTypes: { high_budget_ratio: 'risk' },
  issueClass: 'opportunity',
  grain: 'campaign',
  sourceSystem: 'google_ads',
  primaryMeasureKey: 'excess_daily_budget',
  blocksTrust: false,
  blocksReports: [],
  staleAfterDays: 10,
  nextStep:
    'This campaign holds a daily budget far larger than it spends. Check the budget is deliberate; if ' +
    'it is not, bring it down towards the suggested figure in the payload. If the campaign has spent ' +
    'nothing at all and is not meant to run, pause it.',
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

/** 21 September, for a rationale that reads like a sentence. */
const longDate = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });

async function evaluate(
  target: GoogleAdsAccountTarget,
  ctx: CheckRunContext,
): Promise<IssueRunResult> {
  const end = new Date(ctx.startedAt.getTime() - 86_400_000);
  const start = new Date(ctx.startedAt.getTime() - WINDOW_DAYS * 86_400_000);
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

  const budgetChanges = await lastBudgetChanges(target.customerId, iso(start), iso(end));
  const labels = await accountLabels(target.customerId);
  const campaigns = await campaignsWithSpend(
    target.customerId,
    iso(start),
    iso(end),
    budgetChanges,
    labels,
  );
  if (campaigns.length === 0) return { findings: [], sourceDataAsof };

  // Pinned website first, so a shared account resolves a shared tier name to the pinned site.
  const websiteIds = [target.websiteId, ...target.websites.map((w) => w.websiteId)].filter(
    (id, index, all) => all.indexOf(id) === index,
  );

  // Context only, so a failure is logged and dropped rather than recorded against the run.
  let targets: Awaited<ReturnType<typeof tierTargets>> = [];
  try {
    targets = await tierTargets(websiteIds);
  } catch (error) {
    log.info(
      MODULE,
      `${target.customerId}: reporting_targets unreadable, cost-of-sale context omitted: ${String(
        (error as Error)?.message ?? error,
      )}`,
    );
  }

  const { findings: detected, skipped } = detect(
    campaigns,
    iso(start),
    iso(end),
    iso(ctx.startedAt),
    targets,
  );

  const findings: IssueFinding[] = detected.map((found) => {
    const excess = round(found.excessDailyBudget);
    const payload: HighBudgetRatioPayload = {
      accountId: target.customerId,
      clientName: target.clientName,
      websiteName: target.websiteName,
      campaignId: found.campaign.campaignId,
      campaignName: found.campaign.name,
      channelType: found.campaign.channelType,
      campaignUrl: `https://ads.google.com/aw/campaigns/settings?campaignId=${found.campaign.campaignId}&__e=${target.customerId}`,
      currentDailyBudget: round(found.campaign.dailyBudget),
      avgDailySpend: round(found.avgDailySpend),
      daysWithSpend: found.daysWithSpend,
      daysInWindow: found.windowDays,
      windowStart: found.windowStart,
      lastBudgetChange: found.campaign.lastBudgetChange,
      noSpend: found.noSpend,
      budgetRatio: found.budgetRatio === null ? null : round(found.budgetRatio),
      suggestedDailyBudget: found.suggestedDailyBudget,
      currentCos: found.costOfSale === null ? null : round(found.costOfSale.currentCos, 4),
      targetCos: found.costOfSale?.targetCos ?? null,
      tierName: found.costOfSale?.tierName ?? null,
      skipped,
    };

    const since =
      found.campaign.lastBudgetChange === null
        ? `In the last ${found.windowDays} days`
        : `Since its last budget change on ${longDate(found.campaign.lastBudgetChange)}`;

    // Two title forms. A campaign that spent nothing has no ratio and no spend to scale a
    // suggestion from, so saying "against $0 of average daily spend" would be noise.
    const title = found.noSpend
      ? `${target.websiteName}: ${found.campaign.name} holds a ${dollars(found.campaign.dailyBudget)} daily ` +
        `budget and has spent nothing in the last ${found.windowDays} days`
      : `${target.websiteName}: ${found.campaign.name} holds a ${dollars(found.campaign.dailyBudget)} daily ` +
        `budget against ${dollars(found.avgDailySpend)} of average daily spend, ${dollars(excess)} a day ` +
        'more than it needs';

    const rationale = found.noSpend
      ? `${since} this campaign has not spent anything, while holding a ` +
        `${dollars(found.campaign.dailyBudget)} daily budget. It is enabled, inside its end date and on its ` +
        'own budget, so the whole amount is sitting against nothing. Either it should be running, or it ' +
        'should be paused.'
      : `${since} this campaign spent an average of ${dollars(found.avgDailySpend)} on each of the ` +
        `${found.daysWithSpend} days it ran, against a ${dollars(found.campaign.dailyBudget)} daily budget, ` +
        `${found.budgetRatio!.toFixed(1)} times what it uses. Nothing is broken, but the budget is not ` +
        `describing what the campaign does. Bringing it to ${dollars(found.suggestedDailyBudget!)} leaves ` +
        'room to grow without the gap.';

    const measures: Record<string, number> = {
      excess_daily_budget: excess,
      days_with_spend: found.daysWithSpend,
    };
    // Not written for a campaign with no spend: the ratio is a division by zero, and an absent
    // measure is a truer record than a sentinel.
    if (found.budgetRatio !== null) measures.budget_to_spend_ratio = round(found.budgetRatio);

    return {
      entityId: found.campaign.resourceName,
      severity: excess >= HIGH_EXCESS_DAILY ? 'high' : 'medium',
      // The board has no client or website column, so the title leads with the website.
      title,
      rationale,
      measures,
      payload,
    };
  });

  return { findings, sourceDataAsof };
}

export const highBudgetRatioCheck: CheckModule<GoogleAdsAccountTarget> = {
  meta: {
    id: 'high_budget_ratio',
    name: 'High Budget To Spend Ratio',
    description:
      'Flags campaigns whose daily budget is far larger than what they spend, including campaigns spending nothing at all.',
    dataSource: 'google_ads',
    issue: HIGH_BUDGET_RATIO,
    // Spec: weekly. A parked budget costs nothing until something else changes, and a budget
    // decision is not a same-day fix. Monday, alongside Budget Constrained deliberately: the two
    // read the same campaigns from opposite directions and should be read together.
    defaultSchedule: { frequency: 'weekly', time: '06:10', weekdays: [1] },
    slackTagRole: 'sem_analyst',
  },
  profile: highBudgetRatioProfile,
  listTargets: () => listGoogleAdsAccountTargets(HIGH_BUDGET_RATIO.checkKey),
  evaluate,
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.clientName}`,
    mrkdwn: `💰 *${finding.title} — ${target.clientName}*\n\n${finding.rationale}\n\n${HIGH_BUDGET_RATIO.nextStep}`,
  }),
};
