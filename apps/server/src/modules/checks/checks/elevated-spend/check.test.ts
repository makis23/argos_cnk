// apps/server/src/modules/checks/checks/elevated-spend/check.test.ts
//
// What the live portfolio cannot prove on any given day: the run-rate projection against the
// month-to-date average it replaces, a label with no revenue reaching an issue at all, the
// site_<websiteId> split of a shared account, the medium cap on a partial run, and the days 1 to 6
// skip. The first and the last are the two that would silently close every open issue if they
// broke, and neither leaves a trace in a dry run.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enums } from 'google-ads-api';
import type { CheckRunContext, ElevatedSpendLabel, ElevatedSpendTarget } from '@argos/types';
import { elevatedSpendCheck as check } from './check';
import {
  HIGH_OVERSPEND_SHARE,
  MIN_AT_RISK,
  RUN_RATE_DAYS,
  detect,
  detectOne,
  runRate,
  severityFor,
  thresholdFor,
} from './detect';
import { parseTarget } from './services/argos';
import { classifyLabels, poolLabels } from './services/google-ads';

const { managerStatuses, accountLabels, dailyRows, priorMonthTotals, tierTargets, lagFactors } =
  vi.hoisted(() => ({
    managerStatuses: vi.fn(),
    accountLabels: vi.fn(),
    dailyRows: vi.fn(),
    priorMonthTotals: vi.fn(),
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
vi.mock('./services/google-ads', async () => {
  const actual =
    await vi.importActual<typeof import('./services/google-ads')>('./services/google-ads');
  return {
    SHOPPING: actual.SHOPPING,
    classifyLabels: actual.classifyLabels,
    poolLabels: actual.poolLabels,
    accountLabels: (...a: unknown[]) => accountLabels(...a),
    dailyRows: (...a: unknown[]) => dailyRows(...a),
    priorMonthTotals: (...a: unknown[]) => priorMonthTotals(...a),
  };
});
vi.mock('./services/argos', async () => {
  const actual = await vi.importActual<typeof import('./services/argos')>('./services/argos');
  return {
    parseTarget: actual.parseTarget,
    EXCLUDED_TARGET_MARKER: actual.EXCLUDED_TARGET_MARKER,
    listElevatedSpendTargets: async () => [],
    tierTargets: (...a: unknown[]) => tierTargets(...a),
    lagFactors: (...a: unknown[]) => lagFactors(...a),
  };
});
vi.mock('../../../../config/env', () => ({ default: {} }));
vi.mock('../../../../config/database', () => ({ argosPool: {}, default: {} }));

// The 15th: 14 days elapsed (1st to 14th), 17 left of 31.
const NOW = '2026-10-15T05:00:00Z';
const WINDOW_END = '2026-10-14';
const DAYS_ELAPSED = 14;
const DAYS_IN_MONTH = 31;
const WINDOW = { windowEnd: WINDOW_END, daysElapsed: DAYS_ELAPSED, daysInMonth: DAYS_IN_MONTH };

const ctx = (now = NOW): CheckRunContext => ({
  runId: 1,
  environment: 'development',
  startedAt: new Date(now),
});

const target = (over: Partial<ElevatedSpendTarget> = {}): ElevatedSpendTarget => ({
  clientId: 7,
  clientName: 'Weaver Leather',
  websiteId: 4553,
  websiteName: 'Weaver Leather Supply',
  accountRef: '4247630085',
  customerId: '4247630085',
  ended: false,
  websites: [{ websiteId: 4553, websiteName: 'Weaver Leather Supply' }],
  sharedAccount: false,
  ...over,
});

const day = (date: string, spend: number, revenue: number) => ({ date, spend, revenue });

/** A label spending `spend` and earning `revenue` every day of the month so far. */
function flat(spend: number, revenue: number, tierName = 'Tier A'): ElevatedSpendLabel {
  const days = [];
  for (let d = 1; d <= DAYS_ELAPSED; d++) {
    days.push(day(`2026-10-${String(d).padStart(2, '0')}`, spend, revenue));
  }
  return {
    tierName,
    labelId: '99',
    resourceName: 'customers/4247630085/labels/99',
    spend: spend * DAYS_ELAPSED,
    revenue: revenue * DAYS_ELAPSED,
    days,
    campaigns: [],
  };
}

const targets = (target: number, tierName = 'Tier A') =>
  new Map([[tierName, { tierName, target }]]);

const found = (result: ReturnType<typeof detectOne>) => {
  if (!('finding' in result)) throw new Error(`expected a finding, got ${JSON.stringify(result)}`);
  return result.finding;
};
const skippedBy = (result: ReturnType<typeof detectOne>) => {
  if (!('skipped' in result)) throw new Error('expected a skip');
  return result.skipped;
};

describe('runRate', () => {
  it('divides by calendar days, not by the days that spent', () => {
    // $700 across 2 of the last 7 days is $100 a day, not $350.
    const label = {
      days: [day('2026-10-08', 350, 0), day('2026-10-13', 350, 0), day('2026-10-01', 9999, 0)],
    };
    expect(runRate(label, WINDOW_END, 7).spendPerDay).toBe(100);
  });

  it('ignores days outside the window on both sides', () => {
    const label = { days: [day('2026-10-07', 700, 70), day('2026-10-15', 700, 70)] };
    expect(runRate(label, WINDOW_END, 7)).toEqual({ spendPerDay: 0, revenuePerDay: 0 });
  });

  it('is zero when no days have elapsed', () => {
    expect(runRate({ days: [day('2026-10-14', 100, 0)] }, WINDOW_END, 0).spendPerDay).toBe(0);
  });
});

describe('thresholdFor', () => {
  it('uses the flat floor on small projections', () => {
    expect(thresholdFor(1000)).toBe(MIN_AT_RISK);
  });

  it('uses 20% of projected spend once that is the larger', () => {
    expect(thresholdFor(10_000)).toBe(2000);
  });
});

describe('the run-rate projection', () => {
  it('projects month to date plus the last 7 days a day times the days left', () => {
    const finding = found(detectOne(flat(100, 200), targets(0.1), WINDOW));
    // $1,400 spent, $100 a day over the last 7, 17 days left.
    expect(finding.runRateDays).toBe(RUN_RATE_DAYS);
    expect(finding.projectedSpend).toBeCloseTo(1400 + 100 * 17, 6);
    expect(finding.projectedRevenue).toBeCloseTo(2800 + 200 * 17, 6);
  });

  // The reason the month-to-date average was replaced (Andrew, 14 October 2026). These two labels
  // have identical month-to-date spend and revenue, so the average scores them the same; one was
  // fixed a week ago and the other broke a week ago. Only the run rate can tell them apart.
  it('separates a label that was fixed from one that is deteriorating', () => {
    const spending: number[] = Array.from({ length: 14 }, () => 500);
    const earning: number[] = Array.from({ length: 14 }, (_, i) => (i < 7 ? 0 : 5000));

    const series = (revenue: number[]): ElevatedSpendLabel => ({
      ...flat(0, 0),
      days: revenue.map((r, i) =>
        day(`2026-10-${String(i + 1).padStart(2, '0')}`, spending[i]!, r),
      ),
      spend: 7000,
      revenue: 35_000,
    });

    const fixed = found(detectOne(series(earning), targets(0.1), WINDOW));
    const deteriorating = found(detectOne(series([...earning].reverse()), targets(0.1), WINDOW));

    expect(fixed.label.spend).toBe(deteriorating.label.spend);
    expect(fixed.label.revenue).toBe(deteriorating.label.revenue);
    expect(deteriorating.atRisk).toBeGreaterThan(fixed.atRisk);
    expect(deteriorating.runRateRevenuePerDay).toBe(0);
  });

  it('averages over every day so far when fewer than 7 have elapsed', () => {
    const label: ElevatedSpendLabel = {
      ...flat(0, 0),
      days: [day('2026-10-01', 600, 0)],
      spend: 600,
      revenue: 0,
    };
    const finding = found(
      detectOne(label, targets(0.1), { windowEnd: '2026-10-06', daysElapsed: 6, daysInMonth: 31 }),
    );
    expect(finding.runRateDays).toBe(6);
    expect(finding.runRateSpendPerDay).toBe(100);
  });
});

describe('detectOne', () => {
  it('skips a label with no cost-of-sale target', () => {
    const skip = skippedBy(detectOne(flat(100, 50), new Map(), WINDOW));
    expect(skip.reason).toBe('no_target');
  });

  it('skips a label at or under target', () => {
    // A 20% cost of sale against a 50% target.
    const skip = skippedBy(detectOne(flat(100, 500), targets(0.5), WINDOW));
    expect(skip.reason).toBe('under_threshold');
    expect(skip.detail).toContain('target');
  });

  it('skips a label over target but under the threshold', () => {
    // Small money: $10 a day at twice its target is nowhere near $500 at risk.
    const skip = skippedBy(detectOne(flat(10, 50), targets(0.1), WINDOW));
    expect(skip.reason).toBe('under_threshold');
  });

  it('raises a label whose at-risk amount clears the threshold', () => {
    const finding = found(detectOne(flat(1000, 2000), targets(0.1), WINDOW));
    expect(finding.atRisk).toBeGreaterThan(finding.threshold);
    expect(finding.cos).toBeCloseTo(0.5, 6);
    expect(finding.cosRatio).toBeCloseTo(5, 6);
  });

  // The condition the legacy alert dropped by accident: no revenue means no ratio, and the old
  // rule required a ratio above 1, so the worst case the check can find was the one it skipped.
  it('raises a label that spends and returns nothing, with the share at 1', () => {
    const finding = found(detectOne(flat(100, 0), targets(0.1), WINDOW));
    expect(finding.cos).toBeNull();
    expect(finding.cosRatio).toBeNull();
    expect(finding.overspendShare).toBe(1);
    expect(finding.atRisk).toBeCloseTo(finding.projectedSpend, 6);
    expect(severityFor(finding)).toBe('high');
  });

  it('does not raise a label with no revenue that spends too little to matter', () => {
    // $20 a day projects to $620, and 20% of that is under the $500 floor, so the floor binds.
    expect(skippedBy(detectOne(flat(10, 0), targets(0.1), WINDOW)).reason).toBe('under_threshold');
  });
});

describe('severityFor', () => {
  const at = (share: number) => ({ overspendShare: share }) as Parameters<typeof severityFor>[0];

  it('is high at the 40% share and above', () => {
    expect(severityFor(at(HIGH_OVERSPEND_SHARE))).toBe('high');
    expect(severityFor(at(0.9))).toBe('high');
  });

  it('is medium below it, however large the dollar amount', () => {
    expect(severityFor(at(0.399))).toBe('medium');
  });

  it('caps a partial run at medium', () => {
    expect(severityFor(at(0.95), { partialRun: true })).toBe('medium');
  });
});

describe('parseTarget', () => {
  it('reads a fraction', () => {
    expect(parseTarget('0.05')).toBe(0.05);
  });

  it('reads 1 or more as the ExCOS marker, not a 100% target', () => {
    expect(parseTarget('1')).toBeNull();
    expect(parseTarget('1.5')).toBeNull();
  });

  it('reads blanks, zero and nonsense as no target', () => {
    for (const raw of ['', '0', 'n/a', null, undefined]) expect(parseTarget(raw)).toBeNull();
  });
});

describe('classifyLabels', () => {
  const row = (id: string, name: string) => ({ label: { id, name } });

  it('strips the reporting_ prefix and parses site_<websiteId>', () => {
    const labels = classifyLabels([row('10', 'reporting_Tier A'), row('20', 'site_4609')]);
    expect(labels.reporting.get('10')).toBe('Tier A');
    expect(labels.site.get('20')).toBe(4609);
    expect(labels.tierLabelId.get('Tier A')).toBe('10');
  });

  // Label names are not unique in Google Ads, and the id picked here becomes the issue's entity
  // id. Taking whichever row arrived first would let a fingerprint move between runs.
  it('takes the lowest id for a tier name carried by more than one label', () => {
    const ascending = classifyLabels([row('77', 'reporting_Brand'), row('9', 'reporting_Brand')]);
    const descending = classifyLabels([row('9', 'reporting_Brand'), row('77', 'reporting_Brand')]);
    expect(ascending.tierLabelId.get('Brand')).toBe('9');
    expect(descending.tierLabelId.get('Brand')).toBe('9');
  });

  it('keeps every id of a duplicated label name resolvable', () => {
    const labels = classifyLabels([row('21', 'site_4609'), row('22', 'site_4609')]);
    expect([...labels.site.values()]).toEqual([4609, 4609]);
  });

  it('ignores labels in neither family, and a site_ label that is not a number', () => {
    const labels = classifyLabels([row('30', 'exCOS'), row('31', 'site_main')]);
    expect(labels.reporting.size + labels.site.size).toBe(0);
  });
});

describe('poolLabels', () => {
  const labels = {
    reporting: new Map([
      ['10', 'Tier A'],
      ['11', 'Brand'],
    ]),
    // Two labels with the SAME name site_4609, which is what the live account carries.
    site: new Map([
      ['20', 4553],
      ['21', 4609],
      ['22', 4609],
    ]),
    tierLabelId: new Map([
      ['Tier A', '10'],
      ['Brand', '11'],
    ]),
  };

  const row = (campaignId: string, labelIds: string[], over: Record<string, unknown> = {}) => ({
    campaign: {
      id: campaignId,
      name: `campaign ${campaignId}`,
      labels: labelIds.map((id) => `customers/1/labels/${id}`),
      advertising_channel_type: 2,
      ...over,
    },
    segments: { date: '2026-10-14' },
    metrics: { cost_micros: 100_000_000, conversions_value: 500 },
  });

  const base = {
    customerId: '1',
    labels,
    websiteId: null as number | null,
    lag: new Map<number, { search: number; shopping: number }>(),
    today: Date.UTC(2026, 9, 15),
    prior: new Map<string, { spend: number; revenue: number }>(),
  };

  it('pools a campaign under every reporting label it carries', () => {
    const pooled = poolLabels([row('c1', ['10', '11'])], base);
    expect(pooled.labels.map((l) => l.tierName).sort()).toEqual(['Brand', 'Tier A']);
    for (const label of pooled.labels) expect(label.spend).toBe(100);
  });

  it('drops a campaign with no reporting label', () => {
    expect(poolLabels([row('c1', ['20'])], base).labels).toEqual([]);
  });

  it('keeps only the run website’s campaigns on a shared account', () => {
    const rows = [row('c1', ['10', '20']), row('c2', ['10', '21'])];
    const supply = poolLabels(rows, { ...base, websiteId: 4553 });
    const livestock = poolLabels(rows, { ...base, websiteId: 4609 });
    expect(supply.labels[0]?.campaigns.map((c) => c.campaignId)).toEqual(['c1']);
    expect(livestock.labels[0]?.campaigns.map((c) => c.campaignId)).toEqual(['c2']);
  });

  it('matches a site label by any of the ids sharing its name', () => {
    const pooled = poolLabels([row('c1', ['10', '22'])], { ...base, websiteId: 4609 });
    expect(pooled.labels[0]?.campaigns).toHaveLength(1);
  });

  it('counts a shared-account campaign with no site label once, and its whole spend', () => {
    const rows = [
      row('c1', ['10']),
      { ...row('c1', ['10']), segments: { date: '2026-10-13' } },
      row('c2', ['10', '21']),
    ];
    const pooled = poolLabels(rows, { ...base, websiteId: 4609 });
    expect(pooled.campaignsWithoutSiteLabel).toBe(1);
    // One campaign, but both of its days: $200, which is the figure that says whether it matters.
    expect(pooled.spendWithoutSiteLabel).toBe(200);
    expect(pooled.labels[0]?.campaigns.map((c) => c.campaignId)).toEqual(['c2']);
  });

  // A campaign with no reporting_ label is out of scope on every account, so blaming the site_
  // convention for it would inflate the count on exactly the accounts being investigated.
  it('does not count a campaign that has no reporting label either', () => {
    const pooled = poolLabels([row('c1', []), row('c2', ['20'])], { ...base, websiteId: 4609 });
    expect(pooled.campaignsWithoutSiteLabel).toBe(0);
    expect(pooled.spendWithoutSiteLabel).toBe(0);
  });

  it('ignores site labels entirely on an account serving one website', () => {
    const pooled = poolLabels([row('c1', ['10'])], base);
    expect(pooled.campaignsWithoutSiteLabel).toBe(0);
    expect(pooled.spendWithoutSiteLabel).toBe(0);
    expect(pooled.labels[0]?.campaigns).toHaveLength(1);
  });

  // The legacy bug: String(advertising_channel_type) === 'SHOPPING' is never true, so a Shopping
  // campaign took the Search factor. The library returns the enum as a number.
  it('takes the Shopping factor for a Shopping campaign, comparing the enum as a number', () => {
    const lag = new Map([[1, { search: 1.0, shopping: 2.0 }]]);
    const shopping = poolLabels(
      [row('c1', ['10'], { advertising_channel_type: enums.AdvertisingChannelType.SHOPPING })],
      { ...base, lag },
    );
    const search = poolLabels([row('c1', ['10'])], { ...base, lag });
    expect(shopping.labels[0]?.revenue).toBe(1000);
    expect(search.labels[0]?.revenue).toBe(500);
  });

  it('records the multipliers it actually applied', () => {
    const lag = new Map([[1, { search: 1.48, shopping: 1.48 }]]);
    const pooled = poolLabels([row('c1', ['10'])], { ...base, lag });
    expect(pooled.lagFactors).toEqual([{ daysAgo: 1, search: 1.48, shopping: 1.48 }]);
    expect(poolLabels([row('c1', ['10'])], base).lagFactors).toEqual([]);
  });

  it('attaches last month’s totals to each campaign', () => {
    const prior = new Map([['c1', { spend: 40, revenue: 900 }]]);
    const pooled = poolLabels([row('c1', ['10'])], { ...base, prior });
    expect(pooled.labels[0]?.campaigns[0]).toMatchObject({ priorSpend: 40, priorRevenue: 900 });
  });

  it('keeps one entry per day, sorted, so the run rate can read them', () => {
    const rows = [
      { ...row('c1', ['10']), segments: { date: '2026-10-12' } },
      row('c1', ['10']),
      { ...row('c2', ['10']), segments: { date: '2026-10-12' } },
    ];
    expect(poolLabels(rows, base).labels[0]?.days).toEqual([
      { date: '2026-10-12', spend: 200, revenue: 1000 },
      { date: '2026-10-14', spend: 100, revenue: 500 },
    ]);
  });
});

describe('detect', () => {
  it('sorts findings by money at risk, so the board reads in dollars', () => {
    const { findings } = detect(
      [flat(100, 20, 'small'), flat(1000, 200, 'large')],
      new Map([
        ['small', { tierName: 'small', target: 0.1 }],
        ['large', { tierName: 'large', target: 0.1 }],
      ]),
      WINDOW,
    );
    expect(findings.map((f) => f.label.tierName)).toEqual(['large', 'small']);
  });
});

describe('evaluate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    managerStatuses.mockResolvedValue(
      new Map([['4247630085', { customerId: '4247630085', status: enums.CustomerStatus.ENABLED }]]),
    );
    accountLabels.mockResolvedValue({
      reporting: new Map([['10', 'Tier A']]),
      site: new Map([['20', 4553]]),
      tierLabelId: new Map([['Tier A', '10']]),
    });
    priorMonthTotals.mockResolvedValue(new Map());
    tierTargets.mockResolvedValue(new Map([['Tier A', { tierName: 'Tier A', target: 0.1 }]]));
    lagFactors.mockResolvedValue(new Map());
    dailyRows.mockResolvedValue(
      Array.from({ length: 14 }, (_, i) => ({
        campaign: {
          id: 'c1',
          name: 'Tier A: Non-Brand',
          labels: ['customers/4247630085/labels/10', 'customers/4247630085/labels/20'],
          advertising_channel_type: 2,
        },
        segments: { date: `2026-10-${String(i + 1).padStart(2, '0')}` },
        metrics: { cost_micros: 1_000_000_000, conversions_value: 2000 },
      })),
    );
  });

  const run = (t = target(), now = NOW) => check.evaluate(t, ctx(now));

  it('skips days 1 to 6 of the month, so nothing closes on the 1st', async () => {
    const result = await run(target(), '2026-10-06T05:00:00Z');
    expect(result).toHaveProperty('skipped');
    expect(dailyRows).not.toHaveBeenCalled();
  });

  it('runs from day 7', async () => {
    const result = await run(target(), '2026-10-07T05:00:00Z');
    expect(result).toHaveProperty('findings');
  });

  it('skips an account that is not ENABLED', async () => {
    managerStatuses.mockResolvedValue(
      new Map([
        ['4247630085', { customerId: '4247630085', status: enums.CustomerStatus.CANCELED }],
      ]),
    );
    expect(await run()).toHaveProperty('skipped');
  });

  it('closes nothing for an account the manager does not list', async () => {
    managerStatuses.mockResolvedValue(new Map());
    expect(await run()).toHaveProperty('skipped');
  });

  it('returns a clean empty success for an account ended in the last 7 days', async () => {
    const result = (await run(target({ ended: true }))) as { findings: unknown[] };
    expect(result.findings).toEqual([]);
    expect(dailyRows).not.toHaveBeenCalled();
  });

  it('fails the run when a query throws, so nothing closes', async () => {
    dailyRows.mockRejectedValue(new Error('Campaign query failed for 4247630085'));
    await expect(run()).rejects.toThrow('Campaign query failed');
  });

  it('writes the issue against the label resource name, never its name', async () => {
    const result = (await run()) as { findings: { entityId: string }[] };
    expect(result.findings[0]?.entityId).toBe('customers/4247630085/labels/10');
  });

  it('carries the website into the title and the payload', async () => {
    const result = (await run()) as {
      findings: { title: string; payload: { websiteId: number; campaigns: unknown[] } }[];
    };
    expect(result.findings[0]?.title).toContain('Weaver Leather Supply: Tier A');
    expect(result.findings[0]?.payload.websiteId).toBe(4553);
    expect(result.findings[0]?.payload.campaigns).toHaveLength(1);
  });

  it('marks the run partial and caps severity when the lag table cannot be read', async () => {
    lagFactors.mockRejectedValue(new Error('connection lost'));
    const result = (await run()) as {
      partial?: string;
      findings: { severity: string; payload: { partialRun: boolean } }[];
    };
    expect(result.partial).toContain('conversion_lag_automation');
    expect(result.findings[0]?.severity).toBe('medium');
    expect(result.findings[0]?.payload.partialRun).toBe(true);
  });

  it('notes the campaigns a shared account could not place, without failing the run', async () => {
    dailyRows.mockResolvedValue([
      {
        campaign: { id: 'c9', name: 'unplaced', labels: ['customers/4247630085/labels/10'] },
        segments: { date: '2026-10-14' },
        metrics: { cost_micros: 1_000_000, conversions_value: 0 },
      },
    ]);
    const result = (await run(target({ sharedAccount: true }))) as { note?: string };
    expect(result.note).toContain('1 campaign(s) excluded');
    expect(result.note).toContain('$1 of spend');
  });

  it('puts the label census on every run, including one that raises nothing', async () => {
    tierTargets.mockResolvedValue(new Map());
    const result = (await run()) as { findings: unknown[]; note?: string };
    expect(result.findings).toEqual([]);
    expect(result.note).toBe('1 label(s) evaluated, 1 with no target');
  });

  it('will not treat a shared account with no site label as an empty success', async () => {
    accountLabels.mockResolvedValue({
      reporting: new Map([['10', 'Tier A']]),
      site: new Map(),
      tierLabelId: new Map([['Tier A', '10']]),
    });
    const result = (await run(target({ sharedAccount: true }))) as { partial?: string };
    expect(result.partial).toContain('cannot be split');
  });

  it('measures what the spec says it measures', async () => {
    const result = (await run()) as { findings: { measures: Record<string, number> }[] };
    const measures = result.findings[0]!.measures;
    expect(Object.keys(measures).sort()).toEqual([
      'at_risk_amount',
      'cos_ratio',
      'overspend_share',
      'projected_monthly_spend',
    ]);
    expect(measures.at_risk_amount).toBeGreaterThan(0);
  });

  it('leaves cos_ratio out when the label earned nothing', async () => {
    dailyRows.mockResolvedValue(
      Array.from({ length: 14 }, (_, i) => ({
        campaign: {
          id: 'c1',
          name: 'Tier A: Non-Brand',
          labels: ['customers/4247630085/labels/10'],
          advertising_channel_type: 2,
        },
        segments: { date: `2026-10-${String(i + 1).padStart(2, '0')}` },
        metrics: { cost_micros: 1_000_000_000, conversions_value: 0 },
      })),
    );
    const result = (await run()) as {
      findings: { title: string; measures: Record<string, number>; severity: string }[];
    };
    expect(result.findings[0]?.measures.cos_ratio).toBeUndefined();
    expect(result.findings[0]?.measures.overspend_share).toBe(1);
    expect(result.findings[0]?.severity).toBe('high');
    expect(result.findings[0]?.title).toContain('no revenue');
  });

  it('compares the same days of last month, clamped to its length', async () => {
    await run(target(), '2026-03-31T05:00:00Z');
    expect(priorMonthTotals).toHaveBeenCalledWith('4247630085', '2026-02-01', '2026-02-28');
  });
});
