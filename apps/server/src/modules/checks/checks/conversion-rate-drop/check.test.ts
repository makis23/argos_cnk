// apps/server/src/modules/checks/checks/conversion-rate-drop/check.test.ts
//
// The spec's gates, the two reachable severity tiers and the run-outcome table. The portfolio
// raises four issues and none of them takes the cost-of-sale route to critical, so that row is
// only ever proven here.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enums } from 'google-ads-api';
import type {
  CheckRunContext,
  ConversionRateDropCampaign,
  ConversionRateDropDay,
  GoogleAdsAccountTarget,
} from '@argos/types';
import { conversionRateDropCheck as check } from './check';
import {
  COS_HIGH_MULTIPLE,
  HIGH_DROP_PCT,
  MIN_CONSECUTIVE_DAYS_DOWN,
  MIN_BASELINE_CVR,
  MIN_DROP_PCT,
  ZERO_CONVERSION_CLICKS,
  consecutiveDaysDown,
  detect,
  detectOne,
  severityFor,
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

const WINDOW_START = '2026-10-02';
const day = (daysAgo: number) =>
  new Date(Date.parse('2026-10-09T00:00:00Z') - daysAgo * 86_400_000).toISOString().slice(0, 10);

interface Spec {
  baselineCvr?: number;
  currentCvr?: number;
  baselineDays?: number;
  windowDays?: number;
  clicksPerBaselineDay?: number;
  clicksPerWindowDay?: number;
  windowRevenuePerDay?: number;
  costPerDay?: number;
  baselineCostPerDay?: number;
  tiers?: string[];
  name?: string;
}

/** Flat daily rows, so the CVRs come out exactly as asked for. */
function campaign(spec: Spec = {}): ConversionRateDropCampaign {
  const {
    baselineCvr = 0.04,
    currentCvr = 0.01,
    baselineDays = 30,
    windowDays = 7,
    clicksPerBaselineDay = 100,
    clicksPerWindowDay = 100,
    windowRevenuePerDay = 100,
    costPerDay = 50,
  } = spec;
  const days: ConversionRateDropDay[] = [];
  for (let i = 0; i < baselineDays; i++) {
    days.push({
      date: day(37 - i),
      cost: spec.baselineCostPerDay ?? costPerDay,
      clicks: clicksPerBaselineDay,
      conversions: clicksPerBaselineDay * baselineCvr,
      revenue: 500,
    });
  }
  for (let i = windowDays; i >= 1; i--) {
    days.push({
      date: day(i),
      cost: costPerDay,
      clicks: clicksPerWindowDay,
      conversions: clicksPerWindowDay * currentCvr,
      revenue: windowRevenuePerDay,
    });
  }
  return {
    campaignId: '555',
    resourceName: 'customers/123/campaigns/555',
    name: spec.name ?? '[SB] Tier B: Shopping - US',
    channelType: enums.AdvertisingChannelType.SHOPPING,
    channelTypeName: 'SHOPPING',
    tiers: spec.tiers ?? ['Tier B'],
    days,
  };
}

const TIERS = [{ tierName: 'Tier B', target: 0.3 }];

const target: GoogleAdsAccountTarget = {
  customerId: '123',
  clientId: 1,
  clientName: 'Weaver Leather',
  websiteId: 10,
  websiteName: 'Weaver Leather Supply',
  websites: [
    { websiteId: 10, websiteName: 'Weaver Leather Supply' },
    { websiteId: 11, websiteName: 'Weaver Livestock' },
  ],
  ended: false,
} as GoogleAdsAccountTarget;

const ctx = { startedAt: new Date('2026-10-09T05:00:00Z') } as CheckRunContext;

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

describe('conversion_rate_drop gates', () => {
  const run = (spec: Spec) => detectOne(campaign(spec), WINDOW_START, TIERS, false);

  it('raises a campaign that clears every gate', () => {
    expect(run({})).toHaveProperty('finding');
  });

  it('ignores a drop smaller than 40%', () => {
    // 4% to 2.6% is a 35% fall: inside the band the unreachable monitor tier would have covered.
    expect(run({ baselineCvr: 0.04, currentCvr: 0.026 })).toBeNull();
  });

  it('ignores a campaign with too few days in either period', () => {
    expect(run({ windowDays: 4 })).toBeNull();
    expect(run({ baselineDays: 13 })).toBeNull();
  });

  it('ignores a baseline conversion rate under 0.5%', () => {
    expect(run({ baselineCvr: MIN_BASELINE_CVR - 0.0001, currentCvr: 0 })).toBeNull();
  });

  it('ignores a campaign under the click floor', () => {
    expect(run({ clicksPerWindowDay: 14 })).toBeNull(); // 98 clicks over 7 days
  });

  it('drops a campaign short of statistical power, and records what it needed', () => {
    // 1% baseline wants ~1,071 clicks; this campaign has 700.
    const result = run({ baselineCvr: 0.01, currentCvr: 0.004, clicksPerWindowDay: 100 });
    expect(result).toHaveProperty('skipped');
    const skipped = (result as { skipped: Record<string, unknown> }).skipped;
    expect(skipped.reason).toBe('insufficient_power');
    expect(Number(skipped.clicksNeeded)).toBeGreaterThan(Number(skipped.recentClicks));
  });

  it('lets a zero-conversion campaign past the power gate on enough clicks', () => {
    const result = run({ baselineCvr: 0.01, currentCvr: 0, clicksPerWindowDay: 50 }); // 350 clicks
    expect(result).toHaveProperty('finding');
    expect((result as { finding: { brokenTracking: boolean } }).finding.brokenTracking).toBe(true);
  });

  it(`keeps the ${ZERO_CONVERSION_CLICKS}-click floor, so a total loss on fewer clicks is still dropped`, () => {
    // Raised from 200 on 13 October 2026: at zero on 200 clicks a quiet week reads as a broken tag.
    expect(ZERO_CONVERSION_CLICKS).toBe(300);
    const result = run({ baselineCvr: 0.01, currentCvr: 0, clicksPerWindowDay: 40 }); // 280 clicks
    expect(result).toHaveProperty('skipped');
  });
});

describe('conversion_rate_drop severity', () => {
  const severityOf = (spec: Spec) => {
    const result = detectOne(campaign(spec), WINDOW_START, TIERS, false);
    const findings = result && 'finding' in result ? [result.finding] : [];
    return findings.length ? severityFor(findings[0]!) : null;
  };

  // Every level came down one on 13 October 2026. Critical is reserved for outages.
  it('never returns critical', () => {
    for (const spec of [
      { baselineCvr: 0.04, currentCvr: 0.02 },
      { baselineCvr: 0.04, currentCvr: 0.022, windowRevenuePerDay: 40 },
      { baselineCvr: 0.01, currentCvr: 0, clicksPerWindowDay: 50 },
    ]) {
      expect(severityOf(spec)).not.toBe('critical');
    }
  });

  it(`is high at a ${HIGH_DROP_PCT}% drop or worse`, () => {
    // 4% to 2% is a 50% fall, with no revenue in the window so no cost-of-sale cap applies.
    expect(severityOf({ baselineCvr: 0.04, currentCvr: 0.02 })).toBe('high');
  });

  it(`is medium between ${MIN_DROP_PCT}% and ${HIGH_DROP_PCT}%`, () => {
    // 4% to 2.2% is a 45% fall, with cost of sale well inside target.
    expect(severityOf({ baselineCvr: 0.04, currentCvr: 0.022, windowRevenuePerDay: 1000 })).toBe(
      'medium',
    );
  });

  it(`is high when cost of sale is more than ${COS_HIGH_MULTIPLE}x target`, () => {
    // 45% fall, $50/day spend against $40/day revenue: cost of sale 125% on a 30% target.
    expect(severityOf({ baselineCvr: 0.04, currentCvr: 0.022, windowRevenuePerDay: 40 })).toBe(
      'high',
    );
  });

  it('is high when conversions fall to zero on enough clicks, whatever the cost of sale', () => {
    expect(severityOf({ baselineCvr: 0.01, currentCvr: 0, clicksPerWindowDay: 50 })).toBe('high');
  });

  it('caps at medium while the campaign is still inside its cost-of-sale target', () => {
    // A 50% fall that would otherwise be high, but $50/day spend on $1,000/day revenue is a 5%
    // cost of sale against a 30% target: the conversion rate fell and it is still making money.
    expect(severityOf({ baselineCvr: 0.04, currentCvr: 0.02, windowRevenuePerDay: 1000 })).toBe(
      'medium',
    );
  });

  it('never caps a tracking break, which has no cost of sale to be inside', () => {
    expect(
      severityOf({
        baselineCvr: 0.01,
        currentCvr: 0,
        clicksPerWindowDay: 50,
        windowRevenuePerDay: 1000,
      }),
    ).toBe('high');
  });
});

describe('conversion_rate_drop streak', () => {
  const days = (cvrs: number[]): ConversionRateDropDay[] =>
    cvrs.map((cvr, i) => ({
      date: day(7 - i),
      cost: 10,
      clicks: 100,
      conversions: 100 * cvr,
      revenue: 50,
    }));

  it('counts trailing days under three-quarters of baseline', () => {
    expect(consecutiveDaysDown(days([0.04, 0.04, 0.01, 0.01, 0.01]), 0.04, false)).toBe(3);
  });

  it('stops at the first day back above the threshold', () => {
    expect(consecutiveDaysDown(days([0.01, 0.01, 0.04, 0.01]), 0.04, false)).toBe(1);
  });

  it('excludes the most recent day when the account has lag rows', () => {
    // The last day is the least complete, so with lag data the streak runs over 6 days not 7.
    expect(consecutiveDaysDown(days([0.04, 0.01, 0.01, 0.01]), 0.04, true)).toBe(2);
  });

  it('does not raise a campaign whose latest day has already recovered', () => {
    // The window still averages a big drop, but the last day is back at baseline. Raising it
    // sends a specialist after something that has already stopped.
    expect(MIN_CONSECUTIVE_DAYS_DOWN).toBe(1);
    const recovered = campaign({ baselineCvr: 0.04, currentCvr: 0.02 });
    const lastDay = recovered.days[recovered.days.length - 1]!;
    lastDay.conversions = lastDay.clicks * 0.04;

    const result = detectOne(recovered, WINDOW_START, TIERS, false);
    expect(result).toHaveProperty('skipped');
    const skipped = (result as { skipped: Record<string, unknown> }).skipped;
    expect(skipped.reason).toBe('recovering');
    expect(skipped.clicksNeeded).toBeUndefined();
  });

  it('still raises while the latest day is down, even by one day', () => {
    const result = detectOne(
      campaign({ baselineCvr: 0.04, currentCvr: 0.02 }),
      WINDOW_START,
      TIERS,
      false,
    );
    expect(result).toHaveProperty('finding');
    expect(
      (result as { finding: { consecutiveDaysDown: number } }).finding.consecutiveDaysDown,
    ).toBeGreaterThanOrEqual(MIN_CONSECUTIVE_DAYS_DOWN);
  });
});

describe('conversion_rate_drop target handling', () => {
  it.each([
    [null, null],
    ['', null],
    ['0', null],
    ['abc', null],
    ['0.3', 0.3],
  ])('parseTarget(%j) = %j', (raw, want) => {
    expect(parseTarget(raw)).toBe(want);
  });

  it.each(['1', '1.0', '2'])('parseTarget(%j) is the ExCOS marker, not a 100%% target', (raw) => {
    expect(parseTarget(raw)).toBeNull();
  });

  it('leaves cos_ratio out of the measures when the campaign has no target', async () => {
    tierTargets.mockResolvedValue([]);
    campaignDays.mockResolvedValue([campaign()]);
    const result = await check.evaluate(target, ctx);
    const finding = (result as { findings: Array<Record<string, unknown>> }).findings[0]!;
    expect(finding.measures).not.toHaveProperty('cos_ratio');
    expect((finding.payload as { cosRatio: number | null }).cosRatio).toBeNull();
  });
});

describe('conversion_rate_drop findings', () => {
  it('keys on the campaign resource name and carries the spec’s measures', async () => {
    campaignDays.mockResolvedValue([campaign()]);
    const result = await check.evaluate(target, ctx);
    const finding = (result as { findings: Array<Record<string, unknown>> }).findings[0]!;
    expect(finding.entityId).toBe('customers/123/campaigns/555');
    expect(finding.measures).toMatchObject({ cvr_change_pct: -75, recent_clicks: 700 });
    expect(String(finding.title)).toContain('Weaver Leather Supply');
  });

  it('applies the lag factor by channel type, comparing the enum as a number', async () => {
    // The legacy line is String(enum) === 'SHOPPING', which is never true, so every campaign
    // takes the Search factor. With the factors this far apart the two readings give different
    // answers: on the Shopping factor the campaign recovers and is not raised at all.
    lagFactors.mockResolvedValue(new Map([[1, { search: 1, shopping: 100 }]]));
    campaignDays.mockResolvedValue([campaign({ currentCvr: 0.01 })]);
    expect((await check.evaluate(target, ctx)) as { findings: unknown[] }).toMatchObject({
      findings: [],
    });

    // The same data on a Search campaign keeps the Search factor of 1, so it is still raised.
    campaignDays.mockResolvedValue([
      {
        ...campaign({ currentCvr: 0.01 }),
        channelType: enums.AdvertisingChannelType.SEARCH,
        channelTypeName: 'SEARCH',
      },
    ]);
    const search = (await check.evaluate(target, ctx)) as { findings: unknown[] };
    expect(search.findings).toHaveLength(1);
  });

  it('reads 37 days ending yesterday', async () => {
    await check.evaluate(target, ctx);
    expect(campaignDays).toHaveBeenCalledWith('123', '2026-09-02', '2026-10-08', expect.anything());
  });

  it('asks for the pinned website first, so its tier wins on a shared account', async () => {
    campaignDays.mockResolvedValue([campaign()]);
    await check.evaluate(target, ctx);
    expect(tierTargets).toHaveBeenCalledWith([10, 11]);
  });
});

describe('conversion_rate_drop run outcomes', () => {
  it('skips an account that is not ENABLED rather than failing it', async () => {
    managerStatuses.mockResolvedValue(
      new Map([
        ['123', { customerId: '123', status: enums.CustomerStatus.CANCELED, descriptiveName: 'x' }],
      ]),
    );
    const result = await check.evaluate(target, ctx);
    expect(result).toEqual({ skipped: expect.stringContaining('customer_client.status=') });
    expect(campaignDays).not.toHaveBeenCalled();
  });

  it('is partial when the targets or lag rows cannot be read, so it closes nothing', async () => {
    campaignDays.mockResolvedValue([campaign()]);
    tierTargets.mockRejectedValue(new Error('ETIMEDOUT'));
    const result = await check.evaluate(target, ctx);
    expect(result).toMatchObject({ findings: [], partial: expect.stringContaining('ETIMEDOUT') });
  });

  it('succeeds with no findings when the account ended in Client Management', async () => {
    const result = await check.evaluate({ ...target, ended: true }, ctx);
    expect(result).toMatchObject({ findings: [] });
    expect(managerStatuses).not.toHaveBeenCalled();
  });

  it('throws when the campaign query fails, so the run closes nothing', async () => {
    campaignDays.mockRejectedValue(new Error('INTERNAL_ERROR'));
    await expect(check.evaluate(target, ctx)).rejects.toThrow(/Campaign or label query failed/);
  });
});

describe('conversion_rate_drop skipped list', () => {
  it('carries the power-gated campaigns into the payload', () => {
    const { findings, skipped } = detect(
      [campaign(), campaign({ baselineCvr: 0.01, currentCvr: 0.004, name: 'thin campaign' })],
      WINDOW_START,
      TIERS,
      false,
    );
    expect(findings).toHaveLength(1);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.campaignName).toBe('thin campaign');
  });
});
