// apps/server/src/modules/checks/checks/cpc-spike/check.test.ts
//
// The spec's gates, severity matrix and run-outcome table. The live portfolio raises one or two
// campaigns at most, so every branch is proven here on synthetic daily rows.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enums } from 'google-ads-api';
import type {
  CheckRunContext,
  CpcSpikeCampaign,
  CpcSpikeDay,
  GoogleAdsAccountTarget,
} from '@argos/types';
import { cpcSpikeCheck as check } from './check';
import { applyLag, coveringAdjustment, detectCpcSpike, parseTarget } from './services/detect';

const {
  managerStatuses,
  accountLabels,
  campaignDays,
  seasonalityAdjustments,
  lastBiddingChanges,
  tierTargets,
  lagFactors,
} = vi.hoisted(() => ({
  managerStatuses: vi.fn(),
  accountLabels: vi.fn(),
  campaignDays: vi.fn(),
  seasonalityAdjustments: vi.fn(),
  lastBiddingChanges: vi.fn(),
  tierTargets: vi.fn(),
  lagFactors: vi.fn(),
}));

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
  seasonalityAdjustments: (...a: unknown[]) => seasonalityAdjustments(...a),
  lastBiddingChanges: (...a: unknown[]) => lastBiddingChanges(...a),
}));
vi.mock('./services/argos', () => ({
  tierTargets: (...a: unknown[]) => tierTargets(...a),
  lagFactors: (...a: unknown[]) => lagFactors(...a),
}));
vi.mock('../../../../config/env', () => ({ default: {} }));

// Run on 4 Oct: window 27 Sep – 3 Oct, baseline 28 Aug – 26 Sep.
const ctx: CheckRunContext = {
  runId: 1,
  environment: 'development',
  startedAt: new Date('2026-10-04T12:00:00Z'),
};
const WINDOW_START = '2026-09-27';
const target: GoogleAdsAccountTarget = {
  clientId: 1,
  websiteId: 10,
  websiteName: 'Site',
  clientName: 'Client',
  accountRef: '123',
  customerId: '123',
  ended: false,
  websites: [
    { websiteId: 10, websiteName: 'Site' },
    { websiteId: 11, websiteName: 'Other' },
  ],
};
const TIERS = [
  { websiteId: 10, tierName: 'Brand', target: 0.05 },
  { websiteId: 10, tierName: 'NonBrand', target: 0.15 },
];

const day = (offset: number) =>
  new Date(Date.UTC(2026, 9, 4) - offset * 86_400_000).toISOString().slice(0, 10);

interface Spec {
  /** Daily CPCs of the baseline, cycled; mean 1.00 and population sd 0.10 by default. */
  baselineCpcs?: number[];
  baselineDays?: number;
  baselineRevenuePerDay?: number;
  windowCpc?: number;
  windowClicksPerDay?: number;
  /** Detection-window cost of sale (fraction); null = no revenue. */
  cos?: number | null;
  tiers?: string[];
  name?: string;
  channelType?: number;
  /** customers/{customer_id}/campaigns/{campaign_id}; a seasonality adjustment lists campaigns by it. */
  resourceName?: string;
}

/** 10 clicks a baseline day and 20 a window day, so CPCs are exact. */
function campaign(spec: Spec = {}): CpcSpikeCampaign {
  const {
    baselineCpcs = [0.9, 1.1],
    baselineDays = 30,
    windowCpc = 1.6,
    windowClicksPerDay = 20,
    cos = 0.1,
  } = spec;
  const days: CpcSpikeDay[] = [];
  for (let i = 0; i < baselineDays; i++) {
    days.push({
      date: day(37 - i),
      cost: 10 * baselineCpcs[i % baselineCpcs.length]!,
      clicks: 10,
      revenue: spec.baselineRevenuePerDay ?? 100,
    });
  }
  for (let i = 7; i >= 1; i--) {
    const cost = windowClicksPerDay * windowCpc;
    days.push({
      date: day(i),
      cost,
      clicks: windowClicksPerDay,
      revenue: cos === null ? 0 : cost / cos,
    });
  }
  return {
    campaignId: '555',
    resourceName: spec.resourceName ?? 'customers/123/campaigns/555',
    name: spec.name ?? '[SB] Brand Search',
    channelType: spec.channelType ?? enums.AdvertisingChannelType.SEARCH,
    tiers: spec.tiers ?? ['Brand'],
    days,
  };
}

/** The detection, or null. The skip reason is asserted separately where it matters. */
const detection = (...args: Parameters<typeof detectCpcSpike>) => detectCpcSpike(...args).detection;
/** Why a campaign that looked like a spike was not raised, or null. */
const skipReason = (...args: Parameters<typeof detectCpcSpike>) =>
  detectCpcSpike(...args).skipped?.reason ?? null;

const detectCtx = (overrides = {}) => ({
  customerId: '123',
  windowStart: WINDOW_START,
  windowEnd: '2026-10-03',
  baselineStart: '2026-08-28',
  tiers: TIERS,
  lagAdjusted: false,
  cosUnavailableReason: null,
  seasonality: [],
  biddingChanges: new Map(),
  biddingChangeKnown: true,
  ...overrides,
});

beforeEach(() => {
  for (const fn of [
    managerStatuses,
    accountLabels,
    campaignDays,
    seasonalityAdjustments,
    lastBiddingChanges,
    tierTargets,
    lagFactors,
  ])
    fn.mockReset();
  managerStatuses.mockResolvedValue(
    new Map([
      ['123', { customerId: '123', status: enums.CustomerStatus.ENABLED, descriptiveName: 'Acct' }],
    ]),
  );
  accountLabels.mockResolvedValue(new Map());
  seasonalityAdjustments.mockResolvedValue([]);
  lastBiddingChanges.mockResolvedValue(new Map());
  tierTargets.mockResolvedValue(TIERS);
  lagFactors.mockResolvedValue(new Map());
});

describe('cpc_spike detection: severity matrix', () => {
  it('high: CPC up ≥50% and cost of sale ≥1.5× target', () => {
    const d = detection(campaign({ windowCpc: 1.6, cos: 0.1 }), detectCtx()); // +60%, ratio 2
    expect(d?.severity).toBe('high');
    expect(d?.payload.cosRatio).toBeCloseTo(2);
    expect(d?.payload.targetSource).toBe('label');
    expect(d?.payload.tierName).toBe('Brand');
  });

  it('medium: CPC up ≥50% but ratio under 1.5, still above target', () => {
    expect(detection(campaign({ windowCpc: 1.6, cos: 0.06 }), detectCtx())?.severity).toBe(
      'medium',
    );
  });

  it('medium: CPC up 30–50% with cost of sale far above target', () => {
    expect(detection(campaign({ windowCpc: 1.4, cos: 0.2 }), detectCtx())?.severity).toBe('medium');
  });

  it('low: cost of sale between 0.8× and 1× target', () => {
    expect(detection(campaign({ cos: 0.045 }), detectCtx())?.severity).toBe('low');
  });

  it('low: no revenue in the window (no cost of sale)', () => {
    const d = detection(campaign({ cos: null }), detectCtx());
    expect(d?.severity).toBe('low');
    expect(d?.payload.cos).toBeNull();
    expect(d?.payload.vpcChangePct).toBeNull();
  });

  it('low: no target on the account', () => {
    const d = detection(campaign(), detectCtx({ tiers: [] }));
    expect(d?.severity).toBe('low');
    expect(d?.payload.targetSource).toBeNull();
  });

  it('no issue: cost of sale under 0.8× target, and it says so', () => {
    const subject = campaign({ cos: 0.035 });
    expect(detection(subject, detectCtx())).toBeNull();
    expect(skipReason(subject, detectCtx())).toBe('cos_under_target');
  });

  it('has no target when no label matches a tier, rather than a blended site average', () => {
    // The blended average used to invent a 0.10 target here and raise medium off it. On an
    // account whose only numeric row is the ExCOS marker it invented a 100% target.
    const d = detection(campaign({ tiers: ['Unknown'], cos: 0.11 }), detectCtx());
    expect(d?.payload.targetSource).toBeNull();
    expect(d?.payload.tierName).toBeNull();
    expect(d?.payload.targetCos).toBeNull();
    expect(d?.payload.cosRatio).toBeNull();
    expect(d?.severity).toBe('low');
  });

  it('is not swayed by the tiers of another website on a shared account', () => {
    const tiers = [...TIERS, { websiteId: 20, tierName: 'Other', target: 0.5 }];
    const d = detection(campaign({ tiers: ['Unknown'], cos: 0.11 }), detectCtx({ tiers }));
    expect(d?.payload.targetCos).toBeNull();
  });

  it('matches the first label that is a tier', () => {
    expect(
      detection(campaign({ tiers: ['Unknown', 'NonBrand', 'Brand'], cos: 0.2 }), detectCtx())
        ?.payload.tierName,
    ).toBe('NonBrand');
  });
});

describe('cpc_spike detection: gates', () => {
  it('needs 100 clicks in the window', () => {
    expect(detection(campaign({ windowClicksPerDay: 14 }), detectCtx())).toBeNull(); // 98 clicks
    expect(detection(campaign({ windowClicksPerDay: 15 }), detectCtx())).not.toBeNull(); // 105
  });

  it('needs a 30% CPC rise', () => {
    expect(detection(campaign({ windowCpc: 1.29 }), detectCtx())).toBeNull();
    expect(detection(campaign({ windowCpc: 1.31 }), detectCtx())).not.toBeNull();
  });

  it('suppresses a rise within the campaign’s own volatility (z < 1.645)', () => {
    // Baseline mean 1.00, sd 0.50: +40% is z = 0.8.
    expect(
      detection(campaign({ baselineCpcs: [0.5, 1.5], windowCpc: 1.4 }), detectCtx()),
    ).toBeNull();
  });

  it('raises at z just above 1.645 and records it', () => {
    // sd 0.20: +34% is z = 1.7.
    const d = detection(campaign({ baselineCpcs: [0.8, 1.2], windowCpc: 1.34 }), detectCtx());
    expect(d?.payload.zScore).toBeCloseTo(1.7);
  });

  it('does not raise when the baseline is too sparse to compute a z-score', () => {
    // Sunmed's Best Selling Product campaign, 7 October 2026: the gate used to be skipped when z
    // could not be computed, so a 30% rise raised with nothing to say it was unusual.
    const subject = campaign({ baselineCpcs: [0.5, 1.5], baselineDays: 6, windowCpc: 1.4 });
    expect(detection(subject, detectCtx())).toBeNull();
    expect(skipReason(subject, detectCtx())).toBe('baseline_too_sparse');
    expect(detectCpcSpike(subject, detectCtx()).skipped?.detail).toContain('6 baseline days');
  });

  it('scores a flat baseline as 999 rather than dividing by zero', () => {
    expect(detection(campaign({ baselineCpcs: [1] }), detectCtx())?.payload.zScore).toBe(999);
  });

  it('needs a baseline at all', () => {
    expect(detection(campaign({ baselineDays: 0 }), detectCtx())).toBeNull();
  });

  it('computes extra spend, trend and consecutive days', () => {
    const d = detection(campaign(), detectCtx())!;
    expect(d.payload.clicks7d).toBe(140);
    expect(d.payload.extraSpend7d).toBeCloseTo(140 * 0.6);
    expect(d.payload.trend).toBe('stable');
    expect(d.payload.consecutiveDaysElevated).toBe(7);
    expect(d.payload.isBrandCampaign).toBe(true);
  });
});

describe('cpc_spike helpers', () => {
  it.each([
    [null, null],
    ['', null],
    ['0', null],
    ['abc', null],
    [' 0.05 ', 0.05],
    ['0.999', 0.999],
  ])('parseTarget(%j) = %j', (raw, want) => {
    expect(parseTarget(raw)).toBe(want);
  });

  // Measured 9 October 2026: 4 of the 150 reporting_targets rows hold the marker, named ExCOS,
  // exCOS, DemGen and Tactical Spend USA. Read as a 100% target it suppresses rather than raises.
  it.each(['1', '1.0', ' 1 ', '2'])('parseTarget(%j) is the ExCOS marker, not a target', (raw) => {
    expect(parseTarget(raw)).toBeNull();
  });

  it('a campaign labelled to an ExCOS tier has no target, not a 100% one', () => {
    // Outdoor Research's "[SB] Tier ExCOS: Brand Adj. AI Max Search - US | Tactical Items", one of
    // the 5 campaigns carrying a distorted target on 9 October 2026. Tactical Spend USA = 1.
    const tiers = [
      { websiteId: 10, tierName: 'Tactical Spend USA', target: parseTarget('1') },
      { websiteId: 10, tierName: 'Nonbrand USA (Tier A)', target: parseTarget('0.35') },
    ].filter(
      (t): t is { websiteId: number; tierName: string; target: number } => t.target !== null,
    );

    const d = detection(
      campaign({ tiers: ['Tactical Spend USA'], cos: 0.5, windowCpc: 1.6 }),
      detectCtx({ tiers }),
    );
    // The marker is gone, so the label matches nothing. There is no site average any more, so the
    // campaign has no target and lands on the low row rather than being judged against a number
    // nobody set for it.
    expect(d?.payload.targetSource).toBeNull();
    expect(d?.payload.targetCos).toBeNull();
    expect(d?.payload.cosRatio).toBeNull();
    expect(d?.severity).toBe('low');
  });

  it('a site whose only numeric target is the marker has no target, and still raises', () => {
    // Daniel House Club: DemGen = 1 is its only numeric row, the other three tiers are null. Read
    // as a target it blends to 100% and every campaign on the account is dropped by the cos gate.
    const tiers = [{ websiteId: 10, tierName: 'DemGen', target: parseTarget('1') }].filter(
      (t): t is { websiteId: number; tierName: string; target: number } => t.target !== null,
    );
    expect(tiers).toHaveLength(0);

    const d = detection(campaign({ tiers: ['Tier A'], cos: 0.5 }), detectCtx({ tiers }));
    expect(d?.payload.targetCos).toBeNull();
    expect(d?.payload.cosRatio).toBeNull();
    expect(d?.severity).toBe('low'); // no target is low, never dropped
  });

  it('applies the Shopping factor to Shopping campaigns and the Search factor otherwise, by days ago', () => {
    const lag = new Map([[1, { search: 2, shopping: 3 }]]);
    const shopping = {
      ...campaign(),
      channelType: enums.AdvertisingChannelType.SHOPPING,
      days: [
        { date: '2026-10-03', cost: 1, clicks: 1, revenue: 10 },
        { date: '2026-10-02', cost: 1, clicks: 1, revenue: 10 },
      ],
    };
    const search = {
      ...campaign(),
      days: [{ date: '2026-10-03', cost: 1, clicks: 1, revenue: 10 }],
    };
    applyLag([shopping, search], lag, '2026-10-04');
    expect(shopping.days.map((d) => d.revenue)).toEqual([30, 10]); // 2 days ago has no row
    expect(search.days[0]!.revenue).toBe(20);
  });

  it('does not count non-brand as brand', () => {
    expect(
      detection(campaign({ name: '[SB] Non-Brand Shopping' }), detectCtx())?.payload
        .isBrandCampaign,
    ).toBe(false);
  });
});

describe('cpc_spike run outcomes', () => {
  it('success with a finding: entity id, title, measures', async () => {
    campaignDays.mockResolvedValue([campaign()]);
    const result = await check.evaluate(target, ctx);
    expect(result).not.toHaveProperty('partial');
    const finding = 'findings' in result ? result.findings[0]! : null;
    expect(finding?.entityId).toBe('customers/123/campaigns/555');
    expect(finding?.discriminator).toBeUndefined();
    expect(finding?.severity).toBe('high');
    expect(finding?.title).toBe(
      'Site: [SB] Brand Search CPC rose 60% to $1.60, costing an extra $84 over 7 days',
    );
    expect(finding?.measures).toEqual({
      extra_spend_7d: 84,
      cpc_change_pct: 60,
      cos_ratio: 2,
      vpc_change_pct: 60,
    });
    expect(campaignDays).toHaveBeenCalledWith('123', '2026-08-28', '2026-10-03', expect.any(Map));
    expect(tierTargets).toHaveBeenCalledWith([10, 11]);
  });

  it('omits vpc_change_pct when the baseline earned nothing, and cos_ratio when there is no target', async () => {
    campaignDays.mockResolvedValue([campaign({ baselineRevenuePerDay: 0 })]);
    tierTargets.mockResolvedValue([]);
    const result = await check.evaluate(target, ctx);
    expect('findings' in result && result.findings[0]?.measures).toEqual({
      extra_spend_7d: 84,
      cpc_change_pct: 60,
    });
  });

  it('success with no findings closes', async () => {
    campaignDays.mockResolvedValue([campaign({ windowCpc: 1.1 })]);
    expect(await check.evaluate(target, ctx)).toEqual({
      findings: [],
      sourceDataAsof: new Date('2026-10-04T00:00:00Z'),
    });
  });

  it('partial when reporting_targets cannot be read: low, no cos_ratio', async () => {
    campaignDays.mockResolvedValue([campaign()]);
    tierTargets.mockRejectedValue(new Error('db down'));
    const result = await check.evaluate(target, ctx);
    expect(result).toHaveProperty('partial');
    const finding = 'findings' in result ? result.findings[0]! : null;
    expect(finding?.severity).toBe('low');
    expect(finding?.measures).not.toHaveProperty('cos_ratio');
    expect((finding?.payload as { cosUnavailableReason: string }).cosUnavailableReason).toContain(
      'reporting_targets',
    );
  });

  it('partial when the lag table cannot be read', async () => {
    campaignDays.mockResolvedValue([campaign()]);
    lagFactors.mockRejectedValue(new Error('db down'));
    const result = await check.evaluate(target, ctx);
    expect(result).toHaveProperty('partial');
    expect('findings' in result && result.findings[0]?.severity).toBe('low');
  });

  it('a partial with no findings is still partial (never closes)', async () => {
    campaignDays.mockResolvedValue([]);
    lagFactors.mockRejectedValue(new Error('db down'));
    expect(await check.evaluate(target, ctx)).toHaveProperty('partial');
  });

  it('fails when the daily query fails', async () => {
    campaignDays.mockRejectedValue(new Error('Campaign daily query failed for 123: boom'));
    await expect(check.evaluate(target, ctx)).rejects.toThrow('boom');
  });

  it('fails when the label read fails', async () => {
    accountLabels.mockRejectedValue(new Error('Label query failed'));
    await expect(check.evaluate(target, ctx)).rejects.toThrow('Label');
    expect(campaignDays).not.toHaveBeenCalled();
  });

  it('skips an account that is not ENABLED', async () => {
    managerStatuses.mockResolvedValue(
      new Map([
        [
          '123',
          { customerId: '123', status: enums.CustomerStatus.CANCELED, descriptiveName: null },
        ],
      ]),
    );
    expect(await check.evaluate(target, ctx)).toHaveProperty('skipped');
    expect(accountLabels).not.toHaveBeenCalled();
  });

  it('skips an account missing from the manager', async () => {
    managerStatuses.mockResolvedValue(new Map());
    expect(await check.evaluate(target, ctx)).toHaveProperty('skipped');
  });

  it('fails when the manager status query fails', async () => {
    managerStatuses.mockRejectedValue(new Error('manager down'));
    await expect(check.evaluate(target, ctx)).rejects.toThrow('manager down');
  });

  it('closes on an account ended in Client Management, without calling the API', async () => {
    expect(await check.evaluate({ ...target, ended: true }, ctx)).toEqual({
      findings: [],
      sourceDataAsof: new Date('2026-10-04T00:00:00Z'),
    });
    expect(managerStatuses).not.toHaveBeenCalled();
  });
});

describe('cpc_spike: seasonality exclusion', () => {
  const adjustment = (over = {}) => ({
    resourceName: 'customers/123/biddingSeasonalityAdjustments/1',
    name: 'Black Friday',
    startDate: '2026-09-28',
    endDate: '2026-10-02',
    campaigns: [] as string[],
    channelTypes: [] as number[],
    ...over,
  });

  it('skips a campaign the adjustment names', () => {
    const covering = [adjustment({ campaigns: ['customers/123/campaigns/555'] })];
    const subject = campaign({ windowCpc: 1.6, cos: 0.1 });
    expect(detection(subject, detectCtx({ seasonality: covering }))).toBeNull();
    expect(skipReason(subject, detectCtx({ seasonality: covering }))).toBe(
      'seasonality_adjustment',
    );
    expect(detectCpcSpike(subject, detectCtx({ seasonality: covering })).skipped?.detail).toContain(
      'Black Friday',
    );
  });

  it('skips a campaign by channel type, which is how a CHANNEL-scoped adjustment lists it', () => {
    const covering = [adjustment({ channelTypes: [enums.AdvertisingChannelType.SEARCH] })];
    expect(detection(campaign(), detectCtx({ seasonality: covering }))).toBeNull();
  });

  it('leaves alone a campaign the adjustment does not cover', () => {
    const covering = [
      adjustment({
        campaigns: ['customers/123/campaigns/999'],
        channelTypes: [enums.AdvertisingChannelType.SHOPPING],
      }),
    ];
    expect(detection(campaign(), detectCtx({ seasonality: covering }))).not.toBeNull();
  });

  it('matches on either the campaign list or the channel list', () => {
    const subject = campaign();
    expect(coveringAdjustment(subject, [adjustment()])).toBeNull();
    expect(
      coveringAdjustment(subject, [adjustment({ campaigns: [subject.resourceName] })]),
    ).not.toBeNull();
    expect(
      coveringAdjustment(subject, [adjustment({ channelTypes: [subject.channelType] })]),
    ).not.toBeNull();
  });
});

describe('cpc_spike: the last bidding change in the payload', () => {
  it('carries the change for this campaign and marks it known', () => {
    const changes = new Map([
      ['customers/123/campaigns/555', { date: '2026-09-30', changedFields: ['target_roas'] }],
    ]);
    const d = detection(campaign(), detectCtx({ biddingChanges: changes }));
    expect(d?.payload.lastBiddingChange).toEqual({
      date: '2026-09-30',
      changedFields: ['target_roas'],
    });
    expect(d?.payload.biddingChangeKnown).toBe(true);
  });

  it('is null when the campaign had none, and the run is unaffected', () => {
    const d = detection(campaign(), detectCtx());
    expect(d?.payload.lastBiddingChange).toBeNull();
    expect(d?.payload.biddingChangeKnown).toBe(true);
  });

  it('says so when the change_event read failed, rather than claiming there was none', () => {
    const d = detection(campaign(), detectCtx({ biddingChangeKnown: false }));
    expect(d?.payload.lastBiddingChange).toBeNull();
    expect(d?.payload.biddingChangeKnown).toBe(false);
  });
});
