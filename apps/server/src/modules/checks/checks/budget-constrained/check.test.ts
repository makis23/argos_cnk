// apps/server/src/modules/checks/checks/budget-constrained/check.test.ts
//
// The rule, the three things the 9 October 2026 dry run found (the lost-share clamp decides
// severity, a target of 1 is a marker rather than a 100% target, and a campaign with no revenue
// cannot be raised by a check whose next step claims it converts well), and the five rules added
// after Andrew's 12 October review of the first production run.

import { describe as group, expect, it } from 'vitest';
import type {
  BudgetConstrainedAccountBudget,
  BudgetConstrainedCampaign,
  BudgetConstrainedTierTarget,
} from '@argos/types';
import {
  COS_ACCEPTABLE_FRACTION,
  detect,
  isBrandCampaign,
  LOST_SHARE_CLAMP,
  MIN_DAYS_SINCE_BUDGET_CHANGE,
  MIN_IMPLIED_DAILY,
  parseTarget,
} from './detect';

const day = (cost: number, conversionValue: number, share: number | null, date = '2026-09-10') => ({
  date,
  cost,
  conversionValue,
  budgetLostImpressionShare: share,
});

const campaign = (over: Partial<BudgetConstrainedCampaign> = {}): BudgetConstrainedCampaign => ({
  campaignId: '1',
  resourceName: 'customers/999/campaigns/1',
  name: '[SB] Tier B: Shopping - US',
  channelType: 'SHOPPING',
  dailyBudget: 100,
  explicitlyShared: false,
  tierLabels: ['Non Brand (B)'],
  lastBudgetChange: null,
  // 10 days at $100 with revenue well inside target, 50% share lost to budget.
  days: Array.from({ length: 10 }, (_, i) => day(100, 2000, 0.5, `2026-09-${String(i + 10)}`)),
  ...over,
});

const TARGETS: BudgetConstrainedTierTarget[] = [
  { websiteId: 1, tierName: 'Non Brand (B)', target: 0.11 },
];
const RAW = new Map<string, number>([['Non Brand (B)', 0.11]]);

/** No ceiling recorded, so the account-budget gate does not run. */
const NO_BUDGET: BudgetConstrainedAccountBudget = {
  monthlyBudget: null,
  source: 'none',
  dailyPace: 0,
  daysInMonth: 30,
};

/** The last day of the fixtures' 30-day window. */
const END = '2026-09-19';

const run = (
  campaigns: BudgetConstrainedCampaign[],
  targets = TARGETS,
  raw = RAW,
  budget = NO_BUDGET,
) => detect(campaigns, targets, raw, budget, END);

group('parseTarget', () => {
  it('accepts an ordinary fractional target', () => {
    expect(parseTarget('0.11')).toBe(0.11);
  });

  it('rejects null, blank, zero and negatives', () => {
    for (const raw of [null, undefined, '', '  ', '0', '-0.2']) expect(parseTarget(raw)).toBeNull();
  });

  it('rejects a target of 1 or more, which is the ExCOS marker and not a 100% target', () => {
    // Measured 9 October 2026: 4 rows hold exactly 1, named ExCOS, exCOS, DemGen and
    // Tactical Spend USA. Read as 100% they make the raise condition "cost of sale under 80%".
    expect(parseTarget('1')).toBeNull();
    expect(parseTarget(1)).toBeNull();
    expect(parseTarget('1.5')).toBeNull();
  });
});

group('isBrandCampaign', () => {
  it('reads non-brand before brand, so a Non-Brand name wins', () => {
    expect(isBrandCampaign('[SB] Tier B: (LS) Non-Brand AIMax', [])).toBe(false);
    expect(isBrandCampaign('[SB] Tier Brand: HockeyMonkey Brand - US', [])).toBe(true);
  });

  it('falls back to non-brand when neither word appears', () => {
    expect(isBrandCampaign('[SB] Shopping - US', ['Tier B'])).toBe(false);
  });
});

group('detect', () => {
  it('raises a campaign past the threshold and inside its target', () => {
    const { findings } = run([campaign()]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.tierName).toBe('Non Brand (B)');
    expect(findings[0]!.currentCos).toBeCloseTo(0.05, 4);
  });

  it('clamps the lost share before projecting, which is what decides severity', () => {
    // $100/day at 88% share: clamped projects 100 x (0.8/0.2) = $400; uncapped would be ~$733.
    const { findings } = run([
      campaign({
        days: Array.from({ length: 10 }, (_, i) =>
          day(100, 2000, 0.88, `2026-09-${String(i + 10)}`),
        ),
      }),
    ]);
    expect(LOST_SHARE_CLAMP).toBe(0.8);
    expect(findings[0]!.impliedExtraDailySpend).toBeCloseTo(400, 6);
  });

  it('suggests the budget the window spend implies, not the current budget plus the gap', () => {
    // $100/day at 50% share: $100 / (1 - 0.5) = $200. The current $130 budget is not an input,
    // because a campaign that underspends its budget should not be raised from it.
    const { findings } = run([campaign({ dailyBudget: 130 })]);
    expect(findings[0]!.suggestedDailyBudget).toBeCloseTo(200, 6);
  });

  it('does not raise a campaign that is not spending the budget it already has', () => {
    // LacrosseMonkey's Shopping Low Bid, 13 October 2026: 78% of impressions reported lost to
    // budget while spending $11 a day against a $60 budget. The arithmetic asks to raise it to
    // $49, which is not a raise. More budget cannot help a campaign that does not spend its own.
    const { findings, skipped } = run([
      campaign({
        dailyBudget: 60,
        days: Array.from({ length: 10 }, (_, i) =>
          day(11, 2000, 0.78, `2026-09-${String(i + 10)}`),
        ),
      }),
    ]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('budget_not_binding');
    expect(skipped[0]!.detail).toContain('$60');
  });

  it('still raises when the suggestion clears the current budget', () => {
    // The same campaign on a $40 budget: $50 is a real raise, so it is a real opportunity.
    const { findings } = run([
      campaign({
        dailyBudget: 40,
        days: Array.from({ length: 10 }, (_, i) =>
          day(11, 2000, 0.78, `2026-09-${String(i + 10)}`),
        ),
      }),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.suggestedDailyBudget).toBeGreaterThan(40);
  });

  it('excludes a campaign whose only tier is the ExCOS marker, and says so', () => {
    // ScaffoldMart's "[SB] Tier exCOS: PMax Non-Menards Area", 1 of the 30 issues on 9 October.
    const { findings, skipped } = run(
      [campaign({ name: '[SB] Tier exCOS: PMax Non-Menards Area', tierLabels: ['exCOS'] })],
      [],
      new Map([['exCOS', 1]]),
    );
    expect(findings).toHaveLength(0);
    expect(skipped).toEqual([
      {
        campaignName: '[SB] Tier exCOS: PMax Non-Menards Area',
        reason: 'excluded_tier_marker',
        tierName: 'exCOS',
      },
    ]);
  });

  it('separates "no target at all" from "tier is marked excluded"', () => {
    const { skipped } = run([campaign({ tierLabels: ['Unknown Tier'] })], [], new Map());
    expect(skipped[0]).toEqual({
      campaignName: campaign().name,
      reason: 'no_target',
      tierName: null,
    });
  });

  it('does not raise a campaign with no revenue', () => {
    const { findings, skipped } = run([
      campaign({
        days: Array.from({ length: 10 }, (_, i) => day(100, 0, 0.5, `2026-09-${String(i + 10)}`)),
      }),
    ]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('no_revenue');
  });

  it('does not raise a campaign already performing near target', () => {
    // COS 0.10 against a 0.11 target is above 80% of it, so the cap is treated as deliberate.
    const { findings, skipped } = run([
      campaign({
        days: Array.from({ length: 10 }, (_, i) =>
          day(100, 1000, 0.5, `2026-09-${String(i + 10)}`),
        ),
      }),
    ]);
    expect(COS_ACCEPTABLE_FRACTION).toBe(0.8);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('cos_near_target');
  });

  it('ignores a campaign under $100 of spend in the 30 days', () => {
    const { findings, skipped } = run([campaign({ days: [day(50, 5000, 0.9)] })]);
    expect(findings).toHaveLength(0);
    expect(skipped).toHaveLength(0);
  });

  it('averages over days with a value, never counting a null day as zero', () => {
    const days = [day(100, 2000, 0.6, '2026-09-10'), day(100, 2000, null, '2026-09-11')];
    const { findings } = run([campaign({ days })]);
    expect(findings[0]!.avgLostImpressionShare).toBeCloseTo(0.6, 6);
    expect(findings[0]!.daysWithShare).toBe(1);
  });

  it('skips a campaign whose share is null on every day', () => {
    const days = Array.from({ length: 5 }, (_, i) =>
      day(100, 2000, null, `2026-09-${String(i + 10)}`),
    );
    expect(run([campaign({ days })]).findings).toHaveLength(0);
  });

  it('holds PMax to the non-brand threshold even when the name says Brand', () => {
    // 7% clears the 5% brand threshold but not the 10% non-brand one PMax must always use.
    // $300 a day, so the Search case clears the $10 floor and the threshold is what decides it.
    const days = Array.from({ length: 10 }, (_, i) =>
      day(300, 15_000, 0.07, `2026-09-${String(i + 10)}`),
    );
    const brandTargets = [...TARGETS, { websiteId: 1, tierName: 'Brand', target: 0.05 }];
    const brandRaw = new Map([...RAW, ['Brand', 0.05]]);
    const of = (channelType: string) =>
      campaign({ name: '[SB] Tier Brand: Campaign', channelType, tierLabels: ['Brand'], days });

    expect(run([of('PERFORMANCE_MAX')], brandTargets, brandRaw).findings).toHaveLength(0);
    expect(run([of('SEARCH')], brandTargets, brandRaw).findings).toHaveLength(1);
  });

  it('sorts findings by the primary measure, not by lost share', () => {
    const small = campaign({
      campaignId: '2',
      resourceName: 'customers/999/campaigns/2',
      // $12 budget against $11 of spend, so the campaign is genuinely up against it.
      dailyBudget: 12,
      days: Array.from({ length: 10 }, (_, i) => day(11, 500, 0.7, `2026-09-${String(i + 10)}`)),
    });
    const { findings } = run([small, campaign()]);
    expect(findings[0]!.campaign.campaignId).toBe('1');
    expect(findings[0]!.avgLostImpressionShare).toBeLessThan(findings[1]!.avgLostImpressionShare);
  });
});

group('the window since the last budget change', () => {
  it('does not judge a campaign whose budget changed under 7 days ago', () => {
    // About half of the first production run's 34 issues were judging a budget that had already
    // changed inside the 30 days.
    expect(MIN_DAYS_SINCE_BUDGET_CHANGE).toBe(7);
    const { findings, skipped } = run([campaign({ lastBudgetChange: '2026-09-14' })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('budget_changed_recently');
    expect(skipped[0]!.detail).toContain('2026-09-14');
  });

  it('judges only the days after a change that is old enough', () => {
    // 90% lost before the change on the 12th, 50% after. Only the 50% is the campaign's problem.
    const days = [
      ...Array.from({ length: 3 }, (_, i) => day(200, 2000, 0.9, `2026-09-${String(i + 10)}`)),
      ...Array.from({ length: 7 }, (_, i) => day(100, 2000, 0.5, `2026-09-${String(i + 13)}`)),
    ];
    const { findings } = run([campaign({ days, lastBudgetChange: '2026-09-12' })]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.windowStart).toBe('2026-09-13');
    expect(findings[0]!.windowDays).toBe(7);
    expect(findings[0]!.avgLostImpressionShare).toBeCloseTo(0.5, 6);
    expect(findings[0]!.avgDailySpend).toBeCloseTo(100, 6);
  });

  it('judges all 30 days when the budget did not change in them', () => {
    const { findings } = run([campaign()]);
    expect(findings[0]!.windowStart).toBe('2026-09-10');
    expect(findings[0]!.windowDays).toBe(10);
  });

  it('still reads cost of sale over the full 30 days, not the window', () => {
    // $600 before the change and $63 after, against $20,000 of revenue across both.
    const days = [
      ...Array.from({ length: 3 }, (_, i) => day(200, 5000, 0.9, `2026-09-${String(i + 10)}`)),
      ...Array.from({ length: 7 }, (_, i) => day(9, 1000, 0.5, `2026-09-${String(i + 13)}`)),
    ];
    const { skipped } = run([campaign({ days, lastBudgetChange: '2026-09-12' })]);
    // It reaches the floor, which means it passed the 30-day revenue and cost-of-sale steps on
    // volume the window alone does not have.
    expect(skipped[0]!.reason).toBe('under_floor');
  });
});

group('the $10 floor', () => {
  it('does not raise a campaign worth under $10 a day, and says what it was worth', () => {
    expect(MIN_IMPLIED_DAILY).toBe(10);
    const days = [
      ...Array.from({ length: 3 }, (_, i) => day(200, 5000, 0.9, `2026-09-${String(i + 10)}`)),
      ...Array.from({ length: 7 }, (_, i) => day(9, 1000, 0.5, `2026-09-${String(i + 13)}`)),
    ];
    const { findings, skipped } = run([campaign({ days, lastBudgetChange: '2026-09-12' })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('under_floor');
    expect(skipped[0]!.detail).toContain('$9');
  });
});

group('the account budget gate', () => {
  const withBudget = (monthlyBudget: number | null, dailyPace: number) => ({
    monthlyBudget,
    source: monthlyBudget === null ? ('none' as const) : ('argos' as const),
    dailyPace,
    daysInMonth: 31,
  });

  it('drops a raise that would take the account over its month', () => {
    // $100/day implied on top of a $1,000/day pace is $34,100 over 31 days, past a $30,000 budget.
    const { findings, skipped } = run([campaign()], TARGETS, RAW, withBudget(30_000, 1_000));
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('account_budget');
    expect(skipped[0]!.detail).toContain('$30,000');
  });

  it('raises it when the month has room, and records the projection', () => {
    const { findings } = run([campaign()], TARGETS, RAW, withBudget(40_000, 1_000));
    expect(findings).toHaveLength(1);
    expect(findings[0]!.projectedMonthSpend).toBeCloseTo(34_100, 6);
  });

  it('judges each campaign on its own, not the account as a whole', () => {
    // Two identical campaigns that fit one at a time. The legacy alert suppressed the whole
    // account here, which in an issue store is a clean run that closes every open issue on it.
    const second = campaign({ campaignId: '2', resourceName: 'customers/999/campaigns/2' });
    const { findings } = run([campaign(), second], TARGETS, RAW, withBudget(34_200, 1_000));
    expect(findings).toHaveLength(2);
  });

  it('raises with no projection when no monthly budget is recorded', () => {
    const { findings } = run([campaign()], TARGETS, RAW, withBudget(null, 1_000));
    expect(findings).toHaveLength(1);
    expect(findings[0]!.projectedMonthSpend).toBeNull();
  });
});
