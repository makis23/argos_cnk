// apps/server/src/modules/checks/checks/inefficient-pmax-spend/check.test.ts
//
// The spec's two live branches, their gates, and the run-outcome table.
//
// Two things are only ever proven here. The portfolio raises nothing but stop losses, so every
// active-hangover gate — the cost-of-sale multiple, the CPC test, the persistence gate and the
// recovery gate — has no live example and is covered by these tests alone. And the decision that
// a campaign with no usable target still reaches stop loss has exactly one live case, which is
// easy to lose in a refactor; `stop loss does not need a target` is the test that pins it.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enums } from 'google-ads-api';
import type {
  CheckRunContext,
  GoogleAdsAccountTarget,
  InefficientPmaxCampaign,
  InefficientPmaxDay,
} from '@argos/types';
import { inefficientPmaxSpendCheck as check } from './check';
import {
  COS_SEVERE_MULTIPLE,
  expectedConversionsOverRun,
  MIN_EXPECTED_CONVERSIONS,
  COS_HIGH_MULTIPLE,
  MIN_BASELINE_CONVERSIONS,
  MIN_SPEND_3D,
  STOP_LOSS_DAYS,
  detect,
  detectOne,
  isCosRecovering,
  severityFor,
  trailingZeroConversionDays,
} from './detect';
import { parseTarget } from './services/argos';

const { managerStatuses, accountLabels, campaignDays, tierTargets, lagFactors } = vi.hoisted(
  () => ({
    managerStatuses: vi.fn(),
    accountLabels: vi.fn(),
    campaignDays: vi.fn(),
    tierTargets: vi.fn(),
    lagFactors: vi.fn(),
  }),
);

vi.mock('../../services/google-ads', async () => {
  const actual = await vi.importActual<typeof import('../../services/google-ads')>(
    '../../services/google-ads',
  );
  return {
    customerStatusName: actual.customerStatusName,
    managerStatuses: (...a: unknown[]) => managerStatuses(...a),
  };
});
vi.mock('../../services/targets', () => ({ listGoogleAdsAccountTargets: async () => [] }));
vi.mock('./services/google-ads', () => ({
  accountLabels: (...a: unknown[]) => accountLabels(...a),
  campaignDays: (...a: unknown[]) => campaignDays(...a),
}));
vi.mock('./services/argos', async () => {
  const actual = await vi.importActual<typeof import('./services/argos')>('./services/argos');
  return {
    parseTarget: actual.parseTarget,
    EXCLUDED_TARGET_MARKER: actual.EXCLUDED_TARGET_MARKER,
    tierTargets: (...a: unknown[]) => tierTargets(...a),
    lagFactors: (...a: unknown[]) => lagFactors(...a),
  };
});
vi.mock('../../../../config/env', () => ({ default: {} }));
vi.mock('../../../../config/database', () => ({ argosPool: {}, default: {} }));

const NOW = '2026-10-09T05:00:00Z';
const WINDOW_START = '2026-10-06';
const day = (daysAgo: number) =>
  new Date(Date.parse(NOW) - daysAgo * 86_400_000).toISOString().slice(0, 10);

interface Spec {
  /** Per window day. Three days, so spend is three times this. */
  windowCost?: number;
  windowClicks?: number;
  windowConversions?: number;
  windowRevenue?: number;
  /** Per baseline day, eleven of them. */
  baselineCost?: number;
  baselineClicks?: number;
  baselineConversions?: number;
  baselineRevenue?: number;
  /** Trailing baseline days forced to zero conversions, to extend the stop-loss run. */
  extraZeroDays?: number;
  /** One baseline day at a different cost, so the CPC distribution has a non-zero sd. */
  uneven?: boolean;
  tiers?: string[];
  name?: string;
}

/** Eleven flat baseline days then three window days, oldest first. */
function campaign(spec: Spec = {}): InefficientPmaxCampaign {
  const {
    windowCost = 20,
    windowClicks = 10,
    windowConversions = 0,
    windowRevenue = 0,
    baselineCost = 10,
    baselineClicks = 10,
    baselineConversions = 1,
    baselineRevenue = 100,
    extraZeroDays = 0,
  } = spec;

  const days: InefficientPmaxDay[] = [];
  for (let i = 14; i >= 4; i--) {
    const zero = i - 3 <= extraZeroDays;
    days.push({
      date: day(i),
      cost: spec.uneven && i === 14 ? baselineCost * 1.2 : baselineCost,
      clicks: baselineClicks,
      conversions: zero ? 0 : baselineConversions,
      revenue: zero ? 0 : baselineRevenue,
    });
  }
  for (let i = 3; i >= 1; i--) {
    days.push({
      date: day(i),
      cost: windowCost,
      clicks: windowClicks,
      conversions: windowConversions,
      revenue: windowRevenue,
    });
  }
  return {
    campaignId: '555',
    resourceName: 'customers/123/campaigns/555',
    name: spec.name ?? '[SB] Tier B: PMax Non-Brand - US',
    tiers: spec.tiers ?? ['Tier B'],
    days,
  };
}

const TIERS = [{ tierName: 'Tier B', target: 0.3 }];

const target: GoogleAdsAccountTarget = {
  customerId: '123',
  clientId: 1,
  clientName: 'Outdoor Research',
  websiteId: 10,
  websiteName: 'Outdoor Research US',
  websites: [
    { websiteId: 10, websiteName: 'Outdoor Research US' },
    { websiteId: 11, websiteName: 'Outdoor Research CA' },
  ],
  ended: false,
} as GoogleAdsAccountTarget;

const ctx = { startedAt: new Date(NOW) } as CheckRunContext;

const run = (spec: Spec, tiers = TIERS) => detectOne(campaign(spec), WINDOW_START, tiers);
const finding = (spec: Spec, tiers = TIERS) => {
  const result = run(spec, tiers);
  if (!result || !('finding' in result)) throw new Error('expected a finding');
  return result.finding;
};

beforeEach(() => {
  for (const fn of [managerStatuses, accountLabels, campaignDays, tierTargets, lagFactors])
    fn.mockReset();
  managerStatuses.mockResolvedValue(
    new Map([
      ['123', { customerId: '123', status: enums.CustomerStatus.ENABLED, descriptiveName: 'Acct' }],
    ]),
  );
  accountLabels.mockResolvedValue(new Map());
  campaignDays.mockResolvedValue([]);
  tierTargets.mockResolvedValue(TIERS);
  lagFactors.mockResolvedValue(new Map());
});

describe('inefficient_pmax_spend spend floor', () => {
  it(`ignores a campaign under $${MIN_SPEND_3D} over the three days`, () => {
    expect(run({ windowCost: 9 })).toBeNull(); // $27
  });

  it('judges a campaign at the floor', () => {
    expect(finding({ windowCost: 10 }).issueType).toBe('stop_loss'); // $30
  });
});

describe('inefficient_pmax_spend stop loss', () => {
  it('raises a campaign spending with no conversions, on a baseline that converts', () => {
    const found = finding({});
    expect(found.issueType).toBe('stop_loss');
    expect(found.consecutiveDaysNoConversion).toBe(3);
    expect(found.cos).toBeNull();
  });

  it(`needs ${STOP_LOSS_DAYS} trailing days, so two is not enough`, () => {
    // The oldest window day converts, which ends the run at two.
    const c = campaign({});
    c.days[11]!.conversions = 1;
    expect(detectOne(c, WINDOW_START, TIERS)).toBeNull();
  });

  it(`needs ${MIN_BASELINE_CONVERSIONS} baseline conversions, so a campaign that never converted is not raised`, () => {
    expect(run({ baselineConversions: 0.2 })).toBeNull(); // 2.2 over eleven days
  });

  it('counts the trailing run over all fourteen days, not just the window', () => {
    // Three zero window days plus three zero baseline days is a six-day run.
    expect(finding({ extraZeroDays: 3 }).consecutiveDaysNoConversion).toBe(6);
  });

  it('is high whatever the cost of sale, because nothing is coming back', () => {
    // Came down from critical on 13 October 2026: critical is reserved for outages.
    expect(severityFor(finding({}))).toBe('high');
  });

  it('never returns critical', () => {
    expect(severityFor(finding({}))).not.toBe('critical');
    expect(severityFor(finding({ windowConversions: 1, windowRevenue: 15 }))).not.toBe('critical');
  });

  it('expects conversions at the baseline rate across the run', () => {
    // 11 conversions in 11 days expects 3 over a 3-day run; 3 in 11 days expects 0.8.
    expect(expectedConversionsOverRun(11, 3)).toBeCloseTo(3, 6);
    expect(expectedConversionsOverRun(3, 3)).toBeCloseTo(0.818, 3);
    expect(expectedConversionsOverRun(3, 11)).toBeCloseTo(3, 6);
  });

  it('records rather than raises a run too short to mean anything at the campaign rate', () => {
    // Andrew's case: 3 baseline conversions in 11 days goes 3 days without one about half the
    // time by chance. It clears the 3-baseline-conversion gate and fails the expectation gate.
    expect(MIN_EXPECTED_CONVERSIONS).toBe(3);
    const result = run({ baselineConversions: 0.3 }); // 3.3 over eleven days
    expect(result).not.toBeNull();
    expect(result).toHaveProperty('weakZeroRun');
    const weak = (result as { weakZeroRun: Record<string, unknown> }).weakZeroRun;
    expect(Number(weak.baselineConversions)).toBeCloseTo(3.3, 6);
    expect(weak.consecutiveDaysNoConversion).toBe(3);
    expect(Number(weak.expectedConversions)).toBeCloseTo(0.9, 6);
  });

  it('still raises a campaign that converts often enough for the run to count', () => {
    // The default fixture: 11 conversions over 11 days, so 3 are expected across the 3-day run.
    const found = finding({});
    expect(found.issueType).toBe('stop_loss');
    expect(
      expectedConversionsOverRun(found.baselineConversions, found.consecutiveDaysNoConversion),
    ).toBeGreaterThanOrEqual(MIN_EXPECTED_CONVERSIONS);
  });
});

describe('inefficient_pmax_spend active hangover', () => {
  // $60 of spend against $45 of revenue is a 133% cost of sale on a 30% target: 4.4x.
  const HANGOVER: Spec = { windowConversions: 1, windowRevenue: 15 };

  it('raises a campaign converting far above target, with an elevated CPC', () => {
    const found = finding(HANGOVER);
    expect(found.issueType).toBe('active_hangover');
    expect(found.cosRatio).toBeGreaterThan(COS_SEVERE_MULTIPLE);
    expect(severityFor(found)).toBe('high');
  });

  it(`is medium between ${COS_HIGH_MULTIPLE}x and ${COS_SEVERE_MULTIPLE}x target`, () => {
    // $60 against $100 is a 60% cost of sale: 2x the 30% target.
    const found = finding({ windowConversions: 1, windowRevenue: 33.3334 });
    expect(found.issueType).toBe('active_hangover');
    expect(severityFor(found)).toBe('medium');
  });

  it(`ignores a campaign inside ${COS_HIGH_MULTIPLE}x target`, () => {
    // $60 against $200 is a 30% cost of sale, exactly on target.
    expect(run({ windowConversions: 1, windowRevenue: 66.67 })).toBeNull();
  });

  it('ignores a campaign whose CPC has not risen', () => {
    // Baseline CPC $1.00 with a real spread, window CPC $1.00: inside normal variation.
    expect(run({ ...HANGOVER, uneven: true, windowCost: 10, windowRevenue: 2.5 })).toBeNull();
  });

  it('suppresses a campaign already recovering inside the window', () => {
    // Cost of sale falls from 400% on the first day to 40% on the last.
    const c = campaign({ windowConversions: 1, windowRevenue: 5 });
    c.days[13]!.revenue = 50;
    expect(detectOne(c, WINDOW_START, TIERS)).toBeNull();
  });

  it('holds the persistence gate: one bad day of three is not enough', () => {
    const c = campaign({ windowConversions: 1, windowRevenue: 200 });
    c.days[12]!.revenue = 1; // one day far above threshold, the other two well inside it
    expect(detectOne(c, WINDOW_START, TIERS)).toBeNull();
  });

  it('is not recovering when either end of the window earned nothing', () => {
    const window = (first: number, last: number): InefficientPmaxDay[] => [
      { date: day(3), cost: 20, clicks: 10, conversions: 1, revenue: first },
      { date: day(2), cost: 20, clicks: 10, conversions: 1, revenue: 10 },
      { date: day(1), cost: 20, clicks: 10, conversions: 1, revenue: last },
    ];
    expect(isCosRecovering(window(5, 50))).toBe(true);
    expect(isCosRecovering(window(0, 50))).toBe(false);
    expect(isCosRecovering(window(5, 0))).toBe(false);
  });
});

describe('inefficient_pmax_spend branch order', () => {
  it('prefers the hangover branch when a campaign could satisfy both', () => {
    // Converting expensively, and the oldest baseline days are zero — but the window converts,
    // so the trailing run is zero and only the hangover branch applies.
    expect(finding({ windowConversions: 1, windowRevenue: 15 }).issueType).toBe('active_hangover');
  });

  it('carries the branch as the discriminator, so the two keep separate histories', async () => {
    campaignDays.mockResolvedValue([campaign({})]);
    const result = (await check.evaluate(target, ctx)) as {
      findings: Array<Record<string, unknown>>;
    };
    expect(result.findings[0]!.discriminator).toBe('stop_loss');
    expect(result.findings[0]!.entityId).toBe('customers/123/campaigns/555');
  });
});

describe('inefficient_pmax_spend targets', () => {
  it.each([
    [null, null],
    ['', null],
    ['0', null],
    ['abc', null],
    ['0.3', 0.3],
  ])('parseTarget(%j) = %j', (raw, want) => {
    expect(parseTarget(raw)).toBe(want);
  });

  it.each(['1', '1.0', ' 1 ', '2'])(
    'parseTarget(%j) is the ExCOS marker, not a 100%% target',
    (raw) => {
      expect(parseTarget(raw)).toBeNull();
    },
  );

  it('never averages the site’s targets when no label matches', () => {
    // Legacy would average 0.3 and 0.35 into 0.325 and judge this campaign against it. This
    // campaign converts at a 133% cost of sale, so averaging would raise it as a hangover.
    const tiers = [
      { tierName: 'Tier B', target: 0.3 },
      { tierName: 'Tier C', target: 0.35 },
    ];
    const result = run({ windowConversions: 1, windowRevenue: 15, tiers: ['Unmatched'] }, tiers);
    expect(result).not.toHaveProperty('finding');
    expect(result).toHaveProperty('noTarget');
  });

  it('stop loss does not need a target, so a no-target campaign is still raised', () => {
    // Outdoor Research's "[SB] Tier ExCOS: Tactical PMax (Non-Brand) (AC) - US": a $152 stop loss
    // whose only tier carries the ExCOS marker. Gating the branch on a target would drop it.
    const found = finding({ tiers: ['Tactical Spend USA'] }, []);
    expect(found.issueType).toBe('stop_loss');
    expect(found.targetCos).toBeNull();
    expect(found.cosRatio).toBeNull();
    expect(severityFor(found)).toBe('high');
  });

  it('records a no-target campaign only when the missing target is what stopped it', () => {
    // Converting inside target with a target: nothing to record.
    expect(run({ windowConversions: 1, windowRevenue: 200 })).toBeNull();
    // The same campaign with no target: the hangover branch could not run, so it is recorded.
    const { noTarget } = detect(
      [campaign({ windowConversions: 1, windowRevenue: 200, tiers: ['exCOS'] })],
      WINDOW_START,
      [],
    );
    expect(noTarget).toEqual([
      { campaignName: '[SB] Tier B: PMax Non-Brand - US', spend3d: 60, tiers: ['exCOS'] },
    ]);
  });

  it('leaves cos_ratio out of the measures on every stop-loss issue', async () => {
    campaignDays.mockResolvedValue([campaign({})]);
    const result = (await check.evaluate(target, ctx)) as {
      findings: Array<Record<string, unknown>>;
    };
    const first = result.findings[0]!;
    expect(first.measures).not.toHaveProperty('cos_ratio');
    expect(first.measures).toMatchObject({ spend_3d: 60, consecutive_days_no_conversion: 3 });
  });
});

describe('inefficient_pmax_spend trailing count', () => {
  const days = (conversions: number[], cost = 10): InefficientPmaxDay[] =>
    conversions.map((c, i) => ({
      date: day(conversions.length - i),
      cost,
      clicks: 10,
      conversions: c,
      revenue: 0,
    }));

  it('counts back to the first day that converted', () => {
    expect(trailingZeroConversionDays(days([1, 1, 0, 0, 0]))).toBe(3);
  });

  it('stops at a day with no spend, because the campaign was not running', () => {
    const rows = days([0, 0, 0, 0]);
    rows[1]!.cost = 0;
    expect(trailingZeroConversionDays(rows)).toBe(2);
  });
});

describe('inefficient_pmax_spend lag adjustment', () => {
  it('grosses up conversion value but never the conversion count', async () => {
    // A factor of 2 on the oldest window day lifts revenue from $45 to $60, which keeps the
    // campaign above target. The conversion count must be untouched: 3, not 4.
    lagFactors.mockResolvedValue(new Map([[3, 2]]));
    campaignDays.mockResolvedValue([campaign({ windowConversions: 1, windowRevenue: 15 })]);
    const result = (await check.evaluate(target, ctx)) as {
      findings: Array<{ payload: Record<string, unknown> }>;
    };
    const payload = result.findings[0]!.payload;
    expect(payload.conversions3d).toBe(3);
    expect(payload.lagAdjusted).toBe(true);
    expect(payload.issueType).toBe('active_hangover');
  });

  it('can take a campaign below the threshold once its value is grossed up', async () => {
    lagFactors.mockResolvedValue(
      new Map([
        [1, 10],
        [2, 10],
        [3, 10],
      ]),
    );
    campaignDays.mockResolvedValue([campaign({ windowConversions: 1, windowRevenue: 15 })]);
    expect(await check.evaluate(target, ctx)).toMatchObject({ findings: [] });
  });
});

describe('inefficient_pmax_spend findings', () => {
  it('names the website and the campaign in both title forms', async () => {
    campaignDays.mockResolvedValue([campaign({})]);
    const stopLoss = (await check.evaluate(target, ctx)) as { findings: Array<{ title: string }> };
    expect(stopLoss.findings[0]!.title).toBe(
      'Outdoor Research US: [SB] Tier B: PMax Non-Brand - US has spent $60 over three days with no conversions',
    );

    campaignDays.mockResolvedValue([campaign({ windowConversions: 1, windowRevenue: 15 })]);
    const hangover = (await check.evaluate(target, ctx)) as { findings: Array<{ title: string }> };
    expect(hangover.findings[0]!.title).toBe(
      'Outdoor Research US: [SB] Tier B: PMax Non-Brand - US is running at a 133.3% cost of sale against a 30.0% target',
    );
  });

  it('says in the rationale that a missing target does not affect a stop loss', async () => {
    tierTargets.mockResolvedValue([]);
    campaignDays.mockResolvedValue([campaign({})]);
    const result = (await check.evaluate(target, ctx)) as {
      findings: Array<{ rationale: string }>;
    };
    expect(result.findings[0]!.rationale).toContain('reads conversions, not revenue');
  });

  it('reads 14 days ending yesterday', async () => {
    campaignDays.mockResolvedValue([campaign({})]);
    await check.evaluate(target, ctx);
    expect(campaignDays).toHaveBeenCalledWith('123', '2026-09-25', '2026-10-08', expect.anything());
  });

  it('asks for the pinned website first, so its tier wins on a shared account', async () => {
    campaignDays.mockResolvedValue([campaign({})]);
    await check.evaluate(target, ctx);
    expect(tierTargets).toHaveBeenCalledWith([10, 11]);
  });
});

describe('inefficient_pmax_spend run outcomes', () => {
  it('skips an account that is not ENABLED rather than failing it', async () => {
    managerStatuses.mockResolvedValue(
      new Map([
        [
          '123',
          { customerId: '123', status: enums.CustomerStatus.SUSPENDED, descriptiveName: 'A' },
        ],
      ]),
    );
    expect(await check.evaluate(target, ctx)).toMatchObject({ skipped: expect.any(String) });
  });

  it('skips an account the manager does not list as a child', async () => {
    managerStatuses.mockResolvedValue(new Map());
    expect(await check.evaluate(target, ctx)).toMatchObject({ skipped: expect.any(String) });
  });

  it('is a clean success when the account has no enabled Performance Max campaigns', async () => {
    // Andrew, 13 October 2026: pausing every PMax campaign on an account has to close its issues,
    // which a skipped run cannot do. The sibling checks already behave this way.
    campaignDays.mockResolvedValue([]);
    const result = await check.evaluate(target, ctx);
    expect(result).toMatchObject({ findings: [] });
    expect(result).not.toHaveProperty('skipped');
  });

  it('returns no findings for an account ended in Client Management', async () => {
    const result = await check.evaluate({ ...target, ended: true } as GoogleAdsAccountTarget, ctx);
    expect(result).toMatchObject({ findings: [] });
  });

  it('is partial when the targets or the lag rows cannot be read, so nothing closes', async () => {
    campaignDays.mockResolvedValue([campaign({})]);
    tierTargets.mockRejectedValue(new Error('argosPool down'));
    const result = (await check.evaluate(target, ctx)) as { findings: unknown[]; partial: string };
    expect(result.findings).toEqual([]);
    expect(result.partial).toContain('argosPool down');
  });

  it('throws when the campaign query fails, so the run is failed', async () => {
    campaignDays.mockRejectedValue(new Error('GAQL exploded'));
    await expect(check.evaluate(target, ctx)).rejects.toThrow();
  });
});
