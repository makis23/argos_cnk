// apps/server/src/modules/checks/checks/high-budget-ratio/check.test.ts
//
// The two decisions the spec says the check turns on (the divisor is days the campaign SPENT, and
// the suggested budget is three times spend rather than five), plus the six rules added after
// Andrew's 12 October review: no-spend campaigns are raised, PMax is in scope, the window starts
// at the last budget change, and the excess has a $10 floor.

import { describe as group, expect, it } from 'vitest';
import type { HighBudgetRatioCampaign } from '@argos/types';
import {
  averageDailySpend,
  costOfSaleFor,
  detect,
  endDatePassed,
  MIN_DAILY_BUDGET,
  MIN_DAYS_SINCE_BUDGET_CHANGE,
  MIN_DAYS_WITH_SPEND,
  MIN_EXCESS_DAILY,
  MIN_NO_SPEND_DAYS,
  NO_END_DATE,
  RATIO_THRESHOLD,
  SUGGESTED_MULTIPLE,
  windowStartFor,
} from './detect';

/** The 28-day window the check runs on: four whole weeks ending yesterday. */
const WINDOW_START = '2026-09-11';
const WINDOW_END = '2026-10-08';
const TODAY = '2026-10-09';

const days = (costs: number[], conversionValue = 0) =>
  costs.map((cost, i) => ({
    date: `2026-09-${String(11 + i).padStart(2, '0')}`,
    cost,
    conversionValue,
  }));

const dayAt = (date: string, cost: number, conversionValue = 0) => ({
  date,
  cost,
  conversionValue,
});

const campaign = (over: Partial<HighBudgetRatioCampaign> = {}): HighBudgetRatioCampaign => ({
  campaignId: '1',
  resourceName: 'customers/999/campaigns/1',
  name: '[SB] Tier B: Shopping MV Products',
  channelType: 'SHOPPING',
  dailyBudget: 7000,
  sharedBudget: false,
  endDate: `${NO_END_DATE} 00:00:00`,
  tierLabels: [],
  startDate: null,
  lastBudgetChange: null,
  days: days([800, 804]),
  ...over,
});

const run = (campaigns: HighBudgetRatioCampaign[]) =>
  detect(campaigns, WINDOW_START, WINDOW_END, TODAY);

group('endDatePassed', () => {
  it('treats the 2037 sentinel as no end date', () => {
    expect(endDatePassed(`${NO_END_DATE} 00:00:00`, TODAY)).toBe(false);
    expect(endDatePassed(null, TODAY)).toBe(false);
  });

  it('is true only for a date already behind today', () => {
    expect(endDatePassed('2026-09-30 00:00:00', TODAY)).toBe(true);
    expect(endDatePassed('2026-12-31 00:00:00', TODAY)).toBe(false);
  });
});

group('averageDailySpend', () => {
  it('divides by the days the campaign spent, not the days in the window', () => {
    // Four spending days of $20 across a 28-day window is $20, not $2.86.
    expect(averageDailySpend(days([20, 20, 20, 20]))).toBe(20);
  });
});

group('windowStartFor', () => {
  it('takes the latest of the window start, the budget change and the start date', () => {
    expect(windowStartFor(campaign(), WINDOW_START)).toBe(WINDOW_START);
    expect(windowStartFor(campaign({ lastBudgetChange: '2026-09-20' }), WINDOW_START)).toBe(
      '2026-09-21',
    );
    expect(windowStartFor(campaign({ startDate: '2026-10-01' }), WINDOW_START)).toBe('2026-10-01');
    expect(
      windowStartFor(
        campaign({ lastBudgetChange: '2026-09-20', startDate: '2026-10-01' }),
        WINDOW_START,
      ),
    ).toBe('2026-10-01');
  });
});

group('detect', () => {
  it('raises the portfolio case and ranks by dollars', () => {
    const { findings } = run([campaign()]);
    expect(findings).toHaveLength(1);
    const found = findings[0]!;
    expect(found.avgDailySpend).toBe(802);
    expect(found.budgetRatio).toBeCloseTo(8.73, 2);
    expect(found.excessDailyBudget).toBeCloseTo(7000 - 3 * 802, 6);
    expect(found.noSpend).toBe(false);
  });

  it('suggests three times spend, not the threshold, so following the advice does not re-raise', () => {
    expect(SUGGESTED_MULTIPLE).toBe(3);
    const { findings } = run([campaign()]);
    const suggested = findings[0]!.suggestedDailyBudget!;
    // Taking the advice leaves the campaign at 3.0, well under the threshold of 5.
    expect(suggested / findings[0]!.avgDailySpend).toBeCloseTo(3, 6);
    expect(suggested / findings[0]!.avgDailySpend).toBeLessThan(RATIO_THRESHOLD);
  });

  it('does not raise at exactly the threshold', () => {
    const { findings } = run([campaign({ dailyBudget: 100, days: days([20, 20]) })]);
    expect(findings).toHaveLength(0);
  });

  it('records a shared budget rather than raising it', () => {
    // No single campaign owns the budget, so the ratio is not actionable.
    const { findings, skipped } = run([campaign({ sharedBudget: true })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('shared_budget');
  });

  it('records a budget under the floor', () => {
    expect(MIN_DAILY_BUDGET).toBe(10);
    const { findings, skipped } = run([campaign({ dailyBudget: 9, days: days([1, 1]) })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('budget_below_floor');
  });

  it('records a campaign past its end date, which cannot overspend', () => {
    const { findings, skipped } = run([campaign({ endDate: '2026-09-30 00:00:00' })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('end_date_passed');
  });

  it('records a campaign with only one spending day', () => {
    expect(MIN_DAYS_WITH_SPEND).toBe(2);
    const { findings, skipped } = run([campaign({ days: days([5]) })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('too_few_spending_days');
  });

  it('sorts by excess dollars rather than by ratio', () => {
    // 456x on a $207 budget is worth far less than 8.7x on a $7,000 one.
    const mojo = campaign({
      campaignId: '2',
      resourceName: 'customers/999/campaigns/2',
      name: '[SB] Tier B: Shopping (General, Mobile)',
      dailyBudget: 207,
      days: days([0.45, 0.46]),
    });
    const { findings } = run([mojo, campaign()]);
    expect(findings[0]!.campaign.campaignId).toBe('1');
    expect(findings[0]!.budgetRatio!).toBeLessThan(findings[1]!.budgetRatio!);
  });
});

group('campaigns that spend nothing', () => {
  it('raises one with the whole budget as the excess, and no ratio', () => {
    // The case the check would most want to see and the one it could not see before: the old
    // query segmented by date and filtered on cost, so a campaign with no spend had no rows.
    const { findings } = run([campaign({ dailyBudget: 10, days: [] })]);
    expect(findings).toHaveLength(1);
    const found = findings[0]!;
    expect(found.noSpend).toBe(true);
    expect(found.excessDailyBudget).toBe(10);
    expect(found.budgetRatio).toBeNull();
    expect(found.suggestedDailyBudget).toBeNull();
    expect(found.daysWithSpend).toBe(0);
    expect(found.windowDays).toBe(28);
  });

  it('does not raise one that has not been running long enough to prove anything', () => {
    // A campaign created three days ago has spent nothing for an uninteresting reason.
    expect(MIN_NO_SPEND_DAYS).toBe(7);
    const { findings, skipped } = run([campaign({ days: [], startDate: '2026-10-05' })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('window_too_short');
    expect(skipped[0]!.detail).toContain('4');
  });

  it('still drops one on a shared budget, under the floor or past its end date', () => {
    const { findings, skipped } = run([
      campaign({ campaignId: '1', days: [], sharedBudget: true }),
      campaign({ campaignId: '2', days: [], dailyBudget: 5 }),
      campaign({ campaignId: '3', days: [], endDate: '2026-09-30 00:00:00' }),
    ]);
    expect(findings).toHaveLength(0);
    expect(skipped.map((s) => s.reason)).toEqual([
      'shared_budget',
      'budget_below_floor',
      'end_date_passed',
    ]);
  });
});

group('Performance Max', () => {
  it('is in scope, because no other check looks at its budget', () => {
    // Inefficient PMax Spend reads conversions, never budgets, so parked PMax budget had no check.
    const { findings } = run([campaign({ channelType: 'PERFORMANCE_MAX' })]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.campaign.channelType).toBe('PERFORMANCE_MAX');
  });
});

group('the window since the last budget change', () => {
  it('does not judge a campaign whose budget changed under 7 days ago', () => {
    // A budget raised ahead of a sale should not read as parked.
    expect(MIN_DAYS_SINCE_BUDGET_CHANGE).toBe(7);
    const { findings, skipped } = run([campaign({ lastBudgetChange: '2026-10-05' })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('budget_changed_recently');
    expect(skipped[0]!.detail).toContain('2026-10-05');
  });

  it('averages only the days after a change that is old enough', () => {
    // $900 a day under the old budget, $100 a day under the new one. Only the $100 counts.
    const campaignDays = [
      dayAt('2026-09-12', 900),
      dayAt('2026-09-15', 900),
      dayAt('2026-09-25', 100),
      dayAt('2026-09-28', 100),
    ];
    const { findings } = run([
      campaign({ dailyBudget: 1000, days: campaignDays, lastBudgetChange: '2026-09-20' }),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.windowStart).toBe('2026-09-21');
    expect(findings[0]!.avgDailySpend).toBe(100);
    expect(findings[0]!.daysWithSpend).toBe(2);
    expect(findings[0]!.budgetRatio).toBeCloseTo(10, 6);
  });

  it('judges the whole window when the budget did not change in it', () => {
    const { findings } = run([campaign()]);
    expect(findings[0]!.windowStart).toBe(WINDOW_START);
    expect(findings[0]!.windowDays).toBe(28);
  });
});

group('the $10 floor on excess', () => {
  it('does not raise a campaign worth under $10 a day, and says what it was worth', () => {
    // $21 against $4 a day is 5.25x, past the ratio threshold, but only $9 of excess.
    expect(MIN_EXCESS_DAILY).toBe(10);
    const { findings, skipped } = run([campaign({ dailyBudget: 21, days: days([4, 4]) })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('under_floor');
    expect(skipped[0]!.detail).toContain('$9');
  });
});

group('the cost-of-sale context', () => {
  const TARGETS = [{ tierName: 'Non Brand (B)', target: 0.11 }];

  it('reads the window cost against the window revenue for the matched tier', () => {
    // $1,600 of spend against $20,000 of revenue is 8%, inside an 11% target.
    const found = costOfSaleFor(['Non Brand (B)'], TARGETS, days([800, 800], 10_000));
    expect(found).not.toBeNull();
    expect(found!.currentCos).toBeCloseTo(0.08, 6);
    expect(found!.targetCos).toBe(0.11);
    expect(found!.tierName).toBe('Non Brand (B)');
  });

  it('is null with no matching tier and null with no revenue', () => {
    expect(costOfSaleFor(['Other'], TARGETS, days([800, 800], 10_000))).toBeNull();
    expect(costOfSaleFor(['Non Brand (B)'], TARGETS, days([800, 800]))).toBeNull();
  });

  it('never changes which campaigns raise', () => {
    // The same campaign with and without targets gives the same findings, measure for measure.
    const subject = campaign({ tierLabels: ['Non Brand (B)'], days: days([800, 804], 10_000) });
    const withContext = detect([subject], WINDOW_START, WINDOW_END, TODAY, TARGETS);
    const without = detect([subject], WINDOW_START, WINDOW_END, TODAY, []);
    expect(withContext.findings).toHaveLength(without.findings.length);
    expect(withContext.findings[0]!.excessDailyBudget).toBe(without.findings[0]!.excessDailyBudget);
    expect(withContext.findings[0]!.costOfSale).not.toBeNull();
    expect(without.findings[0]!.costOfSale).toBeNull();
  });

  it('is absent on a campaign with no spend, which has no revenue to divide by', () => {
    const { findings } = detect(
      [campaign({ tierLabels: ['Non Brand (B)'], days: [] })],
      WINDOW_START,
      WINDOW_END,
      TODAY,
      TARGETS,
    );
    expect(findings[0]!.noSpend).toBe(true);
    expect(findings[0]!.costOfSale).toBeNull();
  });
});
