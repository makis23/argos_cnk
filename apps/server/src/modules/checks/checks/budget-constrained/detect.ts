// apps/server/src/modules/checks/checks/budget-constrained/detect.ts
//
// The rule, kept pure so it can be tested without the API.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/964231172
//
// Revised 13 October 2026 to Andrew's review of the first production run, which opened 34 issues
// of which about half judged a budget that had already changed inside the 30 days. The window,
// the $10 floor and the account-budget gate all come from that review.

import type {
  BudgetConstrainedAccountBudget,
  BudgetConstrainedCampaign,
  BudgetConstrainedDay,
  BudgetConstrainedDetection,
  BudgetConstrainedFinding,
  BudgetConstrainedSkipped,
  BudgetConstrainedTierTarget,
} from '@argos/types';

/** Spec, Calculation Steps. PMax always takes the non-brand threshold. */
export const BRAND_THRESHOLD = 0.05;
export const NONBRAND_THRESHOLD = 0.1;

/** Too little data to average a share over. Read over the full 30 days, not the window. */
export const MIN_TOTAL_SPEND = 100;

/** Performance is near enough to target that the cap is treated as deliberate. */
export const COS_ACCEPTABLE_FRACTION = 0.8;

/**
 * Spec, step 5. A budget changed more recently than this is not judged at all.
 *
 * A raise needs time to show in the share before the check can say whether it worked, and the
 * first production run proved the cost of skipping this: half of its 34 issues were reporting a
 * share lost under a budget that no longer existed.
 */
export const MIN_DAYS_SINCE_BUDGET_CHANGE = 7;

/** Spec, step 9. Below this the raise is not worth a specialist opening the account. */
export const MIN_IMPLIED_DAILY = 10;

/**
 * Spec, step 9. The suggested budget has to be above the budget the campaign already holds.
 *
 * The suggestion comes from the window's spend, not from the current budget, so a campaign that
 * reports losing share while spending well under its budget produces a suggestion BELOW the budget
 * it already has. Three of the nine issues on 13 October 2026 did: LacrosseMonkey's Shopping Low
 * Bid reported 78% of impressions lost to budget while spending $11 a day against a $60 budget,
 * and the arithmetic asked to raise it to $49.
 *
 * Those are not budget-constrained campaigns in any sense a specialist can act on. A campaign that
 * does not spend the budget it has cannot be helped by more of it, so whatever is holding the
 * impressions back is a bid, the inventory or the targeting. The check raises an opportunity whose
 * whole next step is "raise the daily budget", and there is no raise to make here, so it records
 * the campaign with its numbers instead of opening an issue nobody can close.
 *
 * Equivalently: this drops a campaign whose budget utilisation is already at or below the share it
 * is not losing.
 */
export const REQUIRE_SUGGESTION_ABOVE_BUDGET = true;

/**
 * Lost share is clamped before projecting the extra spend. The ratio explodes near 1 — 0.99 would
 * project 99x the current spend — and the figure is directional, not a bid simulation. This is the
 * legacy handler's LOST_IS_RECOVERY_CAP, carried across deliberately.
 */
export const LOST_SHARE_CLAMP = 0.8;

/**
 * A target of 1 or more is a marker, not a target.
 *
 * reporting_targets stores fractions: 148 of 150 rows are between 0.03 and 0.86. The four that
 * hold exactly 1 are named ExCOS, exCOS, DemGen and Tactical Spend USA — tiers deliberately kept
 * out of cost-of-sale reporting. Read as a 100% target the raise condition becomes "cost of sale
 * under 80%", which nearly every campaign meets, so such a tier would raise an opportunity every
 * week forever. Measured 9 October 2026: it already did. The legacy handler excludes a target of
 * 0 and not this.
 */
export const EXCLUDED_TARGET_MARKER = 1;

/** Name first, then labels; non-brand wins over brand so "Non-Brand ... Brand Adj" is non-brand. */
export function isBrandCampaign(name: string, tierLabels: readonly string[]): boolean {
  const text = `${name} ${tierLabels.join(' ')}`;
  if (/non.?brand/i.test(text)) return false;
  return /brand/i.test(text);
}

/** A usable target, or null. Zero, blank and the >= 1 marker are all "no target". */
export function parseTarget(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (text === '') return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value >= EXCLUDED_TARGET_MARKER ? null : value;
}

/** Whole days between two 'YYYY-MM-DD' dates. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * The days this campaign is judged on: those after its last budget change, or all of them when
 * the budget did not change inside the 30 days.
 *
 * Strictly after, because the change lands partway through its own day and that day's share
 * belongs to neither budget.
 */
export function judgedDays(campaign: BudgetConstrainedCampaign): BudgetConstrainedDay[] {
  const changed = campaign.lastBudgetChange;
  return changed === null ? [...campaign.days] : campaign.days.filter((day) => day.date > changed);
}

/**
 * The first tier target matching one of the campaign's labels. `targets` is ordered with the
 * pinned website first, so a tier name present on two websites of a shared account resolves to
 * the pinned one — the same rule cpc-spike uses.
 */
function findTarget(
  tierLabels: readonly string[],
  targets: readonly BudgetConstrainedTierTarget[],
): BudgetConstrainedTierTarget | null {
  for (const target of targets) {
    if (tierLabels.includes(target.tierName)) return target;
  }
  return null;
}

/**
 * Whether a campaign past the threshold matched a tier whose target is the excluded marker. Used
 * only to tell "no target at all" from "deliberately excluded" in the payload.
 */
function matchedExcludedTier(
  tierLabels: readonly string[],
  rawTargets: ReadonlyMap<string, number>,
): string | null {
  for (const label of tierLabels) {
    const raw = rawTargets.get(label);
    if (raw !== undefined && raw >= EXCLUDED_TARGET_MARKER) return label;
  }
  return null;
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

export function detect(
  campaigns: readonly BudgetConstrainedCampaign[],
  targets: readonly BudgetConstrainedTierTarget[],
  rawTargetsByTier: ReadonlyMap<string, number>,
  accountBudget: BudgetConstrainedAccountBudget,
  windowEnd: string,
): BudgetConstrainedDetection {
  const findings: BudgetConstrainedFinding[] = [];
  const skipped: BudgetConstrainedSkipped[] = [];

  for (const campaign of campaigns) {
    // Step 4. Over the full 30 days: a campaign that spent $4,000 before a budget change and
    // $40 since is still a real campaign, and the efficiency read needs the volume.
    const totalCost = campaign.days.reduce((sum, day) => sum + day.cost, 0);
    if (totalCost < MIN_TOTAL_SPEND) continue;

    // Step 5. A budget changed inside the last week is not judged either way.
    const changed = campaign.lastBudgetChange;
    if (changed !== null && daysBetween(changed, windowEnd) < MIN_DAYS_SINCE_BUDGET_CHANGE) {
      skipped.push({
        campaignName: campaign.name,
        reason: 'budget_changed_recently',
        tierName: null,
        detail: `budget changed ${changed}, ${daysBetween(changed, windowEnd)} days before the window ends`,
      });
      continue;
    }

    const window = judgedDays(campaign);
    if (window.length === 0) continue;
    const windowStart = window[0]!.date;

    // Step 6. Null days are not counted as zero: Google reports no value rather than a zero on
    // recent days and across much of Shopping, and averaging them in would hide a real constraint.
    const withShare = window.filter((day) => day.budgetLostImpressionShare !== null);
    if (withShare.length === 0) continue;
    const avgLostImpressionShare =
      withShare.reduce((sum, day) => sum + (day.budgetLostImpressionShare ?? 0), 0) /
      withShare.length;

    const isPmax = campaign.channelType === 'PERFORMANCE_MAX';
    const isBrand = !isPmax && isBrandCampaign(campaign.name, campaign.tierLabels);
    const threshold = isBrand ? BRAND_THRESHOLD : NONBRAND_THRESHOLD;
    if (avgLostImpressionShare <= threshold) continue;

    // Step 7.
    const target = findTarget(campaign.tierLabels, targets);
    if (target === null) {
      const excludedTier = matchedExcludedTier(campaign.tierLabels, rawTargetsByTier);
      skipped.push({
        campaignName: campaign.name,
        reason: excludedTier === null ? 'no_target' : 'excluded_tier_marker',
        tierName: excludedTier,
      });
      continue;
    }

    // Step 8, on the full 30 days.
    const totalRevenue = campaign.days.reduce((sum, day) => sum + day.conversionValue, 0);
    if (totalRevenue <= 0) {
      // The next step says the campaign converts better than its target, which cannot be said of
      // one with no conversions.
      skipped.push({
        campaignName: campaign.name,
        reason: 'no_revenue',
        tierName: target.tierName,
      });
      continue;
    }

    const currentCos = totalCost / totalRevenue;
    if (currentCos >= COS_ACCEPTABLE_FRACTION * target.target) {
      skipped.push({
        campaignName: campaign.name,
        reason: 'cos_near_target',
        tierName: target.tierName,
      });
      continue;
    }

    // Step 9. Zero-cost days never arrive: the query filters on cost_micros > 0, so the window
    // length is days the campaign actually spent.
    const windowCost = window.reduce((sum, day) => sum + day.cost, 0);
    const avgDailySpend = windowCost / window.length;
    const clamped = Math.min(avgLostImpressionShare, LOST_SHARE_CLAMP);
    const impliedExtraDailySpend = avgDailySpend * (clamped / (1 - clamped));
    if (impliedExtraDailySpend < MIN_IMPLIED_DAILY) {
      skipped.push({
        campaignName: campaign.name,
        reason: 'under_floor',
        tierName: target.tierName,
        detail: `${money(impliedExtraDailySpend)} a day implied, under the ${money(MIN_IMPLIED_DAILY)} floor`,
      });
      continue;
    }

    const suggestedDailyBudget = avgDailySpend / (1 - clamped);
    if (REQUIRE_SUGGESTION_ABOVE_BUDGET && suggestedDailyBudget <= campaign.dailyBudget) {
      skipped.push({
        campaignName: campaign.name,
        reason: 'budget_not_binding',
        tierName: target.tierName,
        detail:
          `spent ${money(avgDailySpend)} a day against a ${money(campaign.dailyBudget)} budget, so the ` +
          `${money(suggestedDailyBudget)} the window implies is not a raise`,
      });
      continue;
    }

    // Step 10. Each campaign is judged on its own: the gate asks whether THIS raise fits, not
    // whether every flagged raise on the account fits together. Suppressing the whole account
    // would turn a real constraint into a clean run, which closes every open issue on it.
    const { monthlyBudget, dailyPace, daysInMonth } = accountBudget;
    const projectedMonthSpend =
      monthlyBudget === null ? null : (dailyPace + impliedExtraDailySpend) * daysInMonth;
    if (
      monthlyBudget !== null &&
      projectedMonthSpend !== null &&
      projectedMonthSpend > monthlyBudget
    ) {
      skipped.push({
        campaignName: campaign.name,
        reason: 'account_budget',
        tierName: target.tierName,
        detail: `${money(projectedMonthSpend)} projected against a ${money(monthlyBudget)} monthly budget`,
      });
      continue;
    }

    findings.push({
      campaign,
      avgLostImpressionShare,
      threshold,
      isBrand,
      windowStart,
      windowDays: window.length,
      avgDailySpend,
      currentCos,
      targetCos: target.target,
      tierName: target.tierName,
      websiteId: target.websiteId,
      impliedExtraDailySpend,
      suggestedDailyBudget,
      cosHeadroom: target.target - currentCos,
      projectedMonthSpend,
      daysWithShare: withShare.length,
    });
  }

  findings.sort((a, b) => b.impliedExtraDailySpend - a.impliedExtraDailySpend);
  return { findings, skipped };
}
