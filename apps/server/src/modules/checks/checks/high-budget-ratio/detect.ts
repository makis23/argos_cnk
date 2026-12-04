// apps/server/src/modules/checks/checks/high-budget-ratio/detect.ts
//
// The rule, kept pure so it can be tested without the API.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/963772461
//
// Revised 13 October 2026 to Andrew's review: campaigns that spend nothing are raised rather than
// invisible, Performance Max is in scope, spend is averaged only since the last budget change, and
// the excess has a $10 floor with the high cut at $200.

import type {
  HighBudgetRatioCampaign,
  HighBudgetRatioCostOfSale,
  HighBudgetRatioDay,
  HighBudgetRatioDetection,
  HighBudgetRatioFinding,
  HighBudgetRatioSkipped,
  HighBudgetRatioTierTarget,
} from '@argos/types';

/** Spec, Calculation Steps. Andrew's Q4: ship flat at 5x and revisit after 30 days of real data. */
export const RATIO_THRESHOLD = 5;

/** Andrew's Q7: below this the saving is not worth a message. */
export const MIN_DAILY_BUDGET = 10;

/** Andrew's Q5: a new or just-reopened campaign shows a huge ratio on one day of data. */
export const MIN_DAYS_WITH_SPEND = 2;

/** Spec, step 10. Below this the cut is not worth a specialist opening the account. */
export const MIN_EXCESS_DAILY = 10;

/**
 * Spec, step 5. A budget changed more recently than this is not judged at all, the same rule
 * Budget Constrained uses. A budget raised ahead of a sale should not read as parked.
 */
export const MIN_DAYS_SINCE_BUDGET_CHANGE = 7;

/**
 * Days a campaign must have been judgeable before "it spent nothing" means anything.
 *
 * A campaign created three days ago has spent nothing in the window for an uninteresting reason.
 * The window is bounded by the start date for exactly this case, and anything shorter than a week
 * is not evidence of a parked budget.
 */
export const MIN_NO_SPEND_DAYS = 7;

/**
 * The suggestion is THREE times average spend, not five.
 *
 * Five is the raise threshold, so a specialist who follows the advice exactly lands on a ratio of
 * 5.0, one wobble from being flagged again — and average spend moves every week on a rolling
 * window, so the issue comes back. Three leaves the campaign at 3.0, which needs a 40% fall in
 * spend before it crosses the line. The legacy handler suggests five.
 */
export const SUGGESTED_MULTIPLE = 3;

/** Google returns this for "no end date". It is not a passed end date. */
export const NO_END_DATE = '2037-12-30';

/** True when the campaign has an end date that is already behind `today` ('YYYY-MM-DD'). */
export function endDatePassed(endDate: string | null, today: string): boolean {
  if (endDate === null) return false;
  const day = endDate.slice(0, 10);
  if (day === '' || day === NO_END_DATE) return false;
  return day < today;
}

/** Whole days between two 'YYYY-MM-DD' dates. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * The first day this campaign is judged on: the day after its last budget change, its start date,
 * or the start of the window, whichever is latest.
 *
 * The start date matters only for the no-spend branch, where without it a campaign created three
 * days ago reads as "has spent nothing in the last 28 days".
 */
export function windowStartFor(campaign: HighBudgetRatioCampaign, windowStart: string): string {
  const candidates = [windowStart];
  if (campaign.lastBudgetChange !== null) {
    candidates.push(
      new Date(Date.parse(`${campaign.lastBudgetChange}T00:00:00Z`) + 86_400_000)
        .toISOString()
        .slice(0, 10),
    );
  }
  const start = campaign.startDate?.slice(0, 10);
  if (start !== undefined && start !== '') candidates.push(start);
  return candidates.reduce((latest, day) => (day > latest ? day : latest), windowStart);
}

/**
 * Average daily spend over the days the campaign SPENT, not over the days in the window.
 *
 * This is the decision the check turns on. Measured against the whole window instead, 14 more
 * campaigns are flagged and nine of them have a ratio of exactly 1.0 — they spent their entire
 * daily budget on every day they ran. Seven are week-long flash sales live for four to seven days
 * of the window. A budget is a daily ceiling, so the question is what the campaign does against it
 * on a day it is live.
 */
export function averageDailySpend(days: readonly HighBudgetRatioDay[]): number {
  const spendingDays = days.filter((day) => day.cost > 0);
  if (spendingDays.length === 0) return 0;
  return spendingDays.reduce((sum, day) => sum + day.cost, 0) / spendingDays.length;
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/**
 * The campaign's cost of sale over the judged window against its tier target, or null.
 *
 * Context only (spec, Implementation Specification item 7). It is read after every gate, never
 * before one, so it cannot change which campaigns raise. Null when the campaign matched no tier
 * with a usable target, or earned nothing in the window to divide by.
 */
export function costOfSaleFor(
  tierLabels: readonly string[],
  targets: readonly HighBudgetRatioTierTarget[],
  days: readonly HighBudgetRatioDay[],
): HighBudgetRatioCostOfSale | null {
  const target = targets.find((candidate) => tierLabels.includes(candidate.tierName));
  if (target === undefined) return null;
  const revenue = days.reduce((sum, day) => sum + day.conversionValue, 0);
  if (revenue <= 0) return null;
  const cost = days.reduce((sum, day) => sum + day.cost, 0);
  return { currentCos: cost / revenue, targetCos: target.target, tierName: target.tierName };
}

export function detect(
  campaigns: readonly HighBudgetRatioCampaign[],
  windowStart: string,
  windowEnd: string,
  today: string,
  targets: readonly HighBudgetRatioTierTarget[] = [],
): HighBudgetRatioDetection {
  const findings: HighBudgetRatioFinding[] = [];
  const skipped: HighBudgetRatioSkipped[] = [];

  for (const campaign of campaigns) {
    // Step 4.
    if (campaign.sharedBudget) {
      skipped.push({ campaignName: campaign.name, reason: 'shared_budget' });
      continue;
    }
    if (campaign.dailyBudget < MIN_DAILY_BUDGET) {
      skipped.push({ campaignName: campaign.name, reason: 'budget_below_floor' });
      continue;
    }
    if (endDatePassed(campaign.endDate, today)) {
      // ENABLED is not the same as running: a campaign past its end date serves nothing and
      // cannot overspend, whatever its budget says.
      skipped.push({ campaignName: campaign.name, reason: 'end_date_passed' });
      continue;
    }

    // Step 5.
    const changed = campaign.lastBudgetChange;
    if (changed !== null && daysBetween(changed, windowEnd) < MIN_DAYS_SINCE_BUDGET_CHANGE) {
      skipped.push({
        campaignName: campaign.name,
        reason: 'budget_changed_recently',
        detail: `budget changed ${changed}, ${daysBetween(changed, windowEnd)} days before the window ends`,
      });
      continue;
    }

    const start = windowStartFor(campaign, windowStart);
    const windowDays = daysBetween(start, windowEnd) + 1;
    const days = campaign.days.filter((day) => day.date >= start);
    const spendingDays = days.filter((day) => day.cost > 0);

    // Step 6. A budget held against nothing at all: the whole budget is the exposure.
    if (spendingDays.length === 0) {
      if (windowDays < MIN_NO_SPEND_DAYS) {
        skipped.push({
          campaignName: campaign.name,
          reason: 'window_too_short',
          detail: `only ${windowDays} judgeable days since ${start}`,
        });
        continue;
      }
      findings.push({
        campaign,
        noSpend: true,
        windowStart: start,
        windowDays,
        avgDailySpend: 0,
        daysWithSpend: 0,
        budgetRatio: null,
        excessDailyBudget: campaign.dailyBudget,
        suggestedDailyBudget: null,
        // No spend means no revenue, so there is never a cost of sale to show here.
        costOfSale: null,
      });
      continue;
    }

    // Step 7. One day of data can show any ratio.
    if (spendingDays.length < MIN_DAYS_WITH_SPEND) {
      skipped.push({ campaignName: campaign.name, reason: 'too_few_spending_days' });
      continue;
    }

    // Steps 8 and 9.
    const avgDailySpend = averageDailySpend(days);
    if (avgDailySpend <= 0) continue;
    const budgetRatio = campaign.dailyBudget / avgDailySpend;
    if (budgetRatio <= RATIO_THRESHOLD) continue;

    // Step 10.
    const excessDailyBudget = campaign.dailyBudget - SUGGESTED_MULTIPLE * avgDailySpend;
    if (excessDailyBudget < MIN_EXCESS_DAILY) {
      skipped.push({
        campaignName: campaign.name,
        reason: 'under_floor',
        detail: `${money(excessDailyBudget)} a day of excess, under the ${money(MIN_EXCESS_DAILY)} floor`,
      });
      continue;
    }

    findings.push({
      campaign,
      noSpend: false,
      windowStart: start,
      windowDays,
      avgDailySpend,
      daysWithSpend: spendingDays.length,
      budgetRatio,
      excessDailyBudget,
      suggestedDailyBudget: Math.round(SUGGESTED_MULTIPLE * avgDailySpend),
      costOfSale: costOfSaleFor(campaign.tierLabels, targets, days),
    });
  }

  // By the dollars, not the ratio: 456x reads more alarming than 10x while being worth a
  // twenty-fourth as much.
  findings.sort((a, b) => b.excessDailyBudget - a.excessDailyBudget);
  return { findings, skipped };
}
