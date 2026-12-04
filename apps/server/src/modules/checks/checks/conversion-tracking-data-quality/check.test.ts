// apps/server/src/modules/checks/checks/conversion-tracking-data-quality/check.test.ts
//
// The spec's gates, severity rule and run-outcome table. The live portfolio raises two issues and
// both are no_revenue, so pixel_without_value is only ever proven here.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enums } from 'google-ads-api';
import type {
  CheckRunContext,
  ConversionTrackingCampaign,
  GoogleAdsAccountTarget,
} from '@argos/types';
import { conversionTrackingDataQualityCheck as check } from './check';
import {
  detect,
  severityFor,
  MIN_SPEND,
  MIN_CLICKS_NO_REVENUE,
  MIN_EXPECTED_CONVERSIONS,
  HIGH_SPEND,
} from './detect';

const { managerStatuses, campaignTotals } = vi.hoisted(() => ({
  managerStatuses: vi.fn(),
  campaignTotals: vi.fn(),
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
  campaignTotals: (...a: unknown[]) => campaignTotals(...a),
}));
vi.mock('../../../../config/env', () => ({ default: {} }));

function campaign(spec: Partial<ConversionTrackingCampaign> = {}): ConversionTrackingCampaign {
  return {
    campaignId: '555',
    resourceName: 'customers/123/campaigns/555',
    name: '[SB] Tier A: Search - US',
    channelType: 'SEARCH',
    spend: 500,
    clicks: 200,
    conversions: 0,
    conversionsValue: 0,
    ...spec,
  };
}

const target: GoogleAdsAccountTarget = {
  customerId: '123',
  clientId: 1,
  clientName: 'Microscope.com',
  websiteId: 10,
  websiteName: 'Microscope.com',
  websites: [{ websiteId: 10, websiteName: 'Microscope.com' }],
  ended: false,
} as GoogleAdsAccountTarget;

const ctx = { startedAt: new Date('2026-10-09T05:00:00Z') } as CheckRunContext;

beforeEach(() => {
  managerStatuses.mockReset();
  campaignTotals.mockReset();
  managerStatuses.mockResolvedValue(
    new Map([
      ['123', { customerId: '123', status: enums.CustomerStatus.ENABLED, descriptiveName: 'Acct' }],
    ]),
  );
  campaignTotals.mockResolvedValue([]);
});

describe('conversion_tracking_data_quality detection', () => {
  it('raises no_revenue when there is no conversion value and enough clicks', () => {
    const { findings } = detect([campaign()]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.flagType).toBe('no_revenue');
  });

  it('raises pixel_without_value when conversions are counted but carry no value', () => {
    const { findings } = detect([campaign({ conversions: 12 })]);
    expect(findings[0]!.flagType).toBe('pixel_without_value');
  });

  it('prefers the specific diagnosis when both conditions apply', () => {
    // The legacy handler tests "no value at all" first, which shadows this case. Reversed here:
    // a campaign with conversions AND no value is a pixel fault, not a blank one.
    const { findings } = detect([campaign({ conversions: 5, clicks: 5_000 })]);
    expect(findings[0]!.flagType).toBe('pixel_without_value');
  });

  it('ignores a campaign that recorded any conversion value, however small', () => {
    const { findings, campaignsWithValue } = detect([campaign({ conversionsValue: 0.01 })]);
    expect(findings).toHaveLength(0);
    expect(campaignsWithValue).toBe(1);
  });

  it(`drops a campaign under $${MIN_SPEND} and says so`, () => {
    const { findings, skipped } = detect([campaign({ spend: MIN_SPEND - 0.01 })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]).toMatchObject({ reason: 'below_spend_floor' });
  });

  it(`drops a campaign with no conversions and ${MIN_CLICKS_NO_REVENUE} clicks or fewer`, () => {
    const { findings, skipped } = detect([campaign({ clicks: MIN_CLICKS_NO_REVENUE })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]).toMatchObject({ reason: 'too_few_clicks' });
  });

  it('counts the account context separately from the findings', () => {
    const { findings, campaignsWithValue } = detect([
      campaign({ campaignId: '1' }),
      campaign({ campaignId: '2', conversionsValue: 900 }),
      campaign({ campaignId: '3', conversionsValue: 40 }),
    ]);
    expect(findings).toHaveLength(1);
    expect(campaignsWithValue).toBe(2);
  });

  it.each([
    [HIGH_SPEND, 'high'],
    [HIGH_SPEND - 0.01, 'medium'],
    [MIN_SPEND, 'medium'],
  ])('severityFor(%j) = %j', (spend, want) => {
    expect(severityFor(spend as number)).toBe(want);
  });
});

describe('conversion_tracking_data_quality findings', () => {
  it('keys the issue on the resource name and discriminates on the flag type', async () => {
    // Microscope.com's live case on 9 October 2026, rounded.
    campaignTotals.mockResolvedValue([
      campaign({ name: '[SB] Tier A: Search Omano Zoom PRO - US', spend: 1_805, clicks: 232 }),
    ]);
    const result = await check.evaluate(target, ctx);
    expect('findings' in result).toBe(true);
    const finding = (result as { findings: Array<Record<string, unknown>> }).findings[0]!;
    expect(finding.entityId).toBe('customers/123/campaigns/555');
    expect(finding.discriminator).toBe('no_revenue');
    expect(finding.severity).toBe('high');
    expect(String(finding.title)).toContain('$1,805');
    expect(finding.measures).toEqual({ spend_37d: 1805, clicks_37d: 232, conversions_37d: 0 });
  });

  it('names how many campaigns on the account did record value, so the reader can place the fault', async () => {
    campaignTotals.mockResolvedValue([
      campaign(),
      campaign({ campaignId: '9', conversionsValue: 100 }),
    ]);
    const result = await check.evaluate(target, ctx);
    const finding = (result as { findings: Array<Record<string, unknown>> }).findings[0]!;
    expect(
      (finding.payload as { campaignsWithValueOnAccount: number }).campaignsWithValueOnAccount,
    ).toBe(1);
    expect(String(finding.rationale)).toContain(
      '1 other campaigns on this account did record value',
    );
  });

  it('reads 37 days ending yesterday', async () => {
    await check.evaluate(target, ctx);
    expect(campaignTotals).toHaveBeenCalledWith('123', '2026-09-02', '2026-10-08');
  });
});

describe('conversion_tracking_data_quality run outcomes', () => {
  it('skips a CANCELED account rather than failing it', async () => {
    // Link Imaging's 1440992347 and 9298596550 are CANCELED while their client is still Active.
    managerStatuses.mockResolvedValue(
      new Map([
        [
          '123',
          {
            customerId: '123',
            status: enums.CustomerStatus.CANCELED,
            descriptiveName: '4inkjets.com - LI',
          },
        ],
      ]),
    );
    const result = await check.evaluate(target, ctx);
    expect(result).toEqual({ skipped: expect.stringContaining('customer_client.status=') });
    expect(campaignTotals).not.toHaveBeenCalled();
  });

  it('skips an account the manager does not list', async () => {
    managerStatuses.mockResolvedValue(new Map());
    const result = await check.evaluate(target, ctx);
    expect(result).toEqual({ skipped: expect.stringContaining('customer_client children') });
  });

  it('succeeds with no findings when the account ended in Client Management', async () => {
    const result = await check.evaluate({ ...target, ended: true }, ctx);
    expect(result).toMatchObject({ findings: [] });
    expect(managerStatuses).not.toHaveBeenCalled();
  });

  it('succeeds with no findings when the account has no qualifying campaigns', async () => {
    campaignTotals.mockResolvedValue([]);
    const result = await check.evaluate(target, ctx);
    expect(result).toMatchObject({ findings: [] });
  });

  it('throws when the campaign query fails, so the run closes nothing', async () => {
    campaignTotals.mockRejectedValue(new Error('INTERNAL_ERROR'));
    await expect(check.evaluate(target, ctx)).rejects.toThrow(/Campaign totals query failed/);
  });
});

describe('conversion_tracking_data_quality: the expected-conversions test', () => {
  /** A healthy earner alongside the subject, so the account has a rate to work from. */
  const earner = (over: Partial<ConversionTrackingCampaign> = {}) =>
    campaign({
      campaignId: '999',
      resourceName: 'customers/123/campaigns/999',
      name: '[SB] Tier A: Shopping - US',
      clicks: 1000,
      conversions: 50,
      conversionsValue: 5000,
      ...over,
    });

  it('raises when the account rate expects 3 conversions or more', () => {
    expect(MIN_EXPECTED_CONVERSIONS).toBe(3);
    // Account rate 50/1200 = 4.17%. 200 clicks expects 8.3.
    const { findings, accountWideBreak } = detect([campaign({ clicks: 200 }), earner()]);
    expect(accountWideBreak).toBe(false);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.flagType).toBe('no_revenue');
    expect(findings[0]!.expectedConversions).toBeCloseTo(8.3, 1);
  });

  it('records rather than raises when the rate expects under 3', () => {
    // Microscope Dinolite and Orchard Valley Wildlife Control were both this shape: enough spend
    // and clicks for the old 50-click test, but only about two conversions ever expected.
    // Account rate 50/5050 = 0.99%. 50 clicks expects 0.5.
    const { findings, skipped } = detect([
      campaign({ clicks: 50 }),
      earner({ clicks: 5000, conversions: 50 }),
    ]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('too_few_expected_conversions');
    expect(skipped[0]!.expectedConversions).toBeCloseTo(0.5, 1);
  });

  it('reports the account rate it judged against', () => {
    const { accountConversionRate } = detect([campaign({ clicks: 200 }), earner()]);
    expect(accountConversionRate).toBeCloseTo(50 / 1200, 6);
  });

  // The sitewide fallback. No live case, so this is the only thing standing behind it.
  it('falls back to the 50-click test when the account recorded nothing at all', () => {
    const { findings, accountWideBreak, accountConversionRate } = detect([
      campaign({ clicks: 200 }),
      campaign({ campaignId: '2', resourceName: 'customers/123/campaigns/2', clicks: 300 }),
    ]);
    expect(accountWideBreak).toBe(true);
    expect(accountConversionRate).toBe(0);
    expect(findings).toHaveLength(2);
    for (const found of findings) {
      expect(found.flagType).toBe('no_revenue');
      // There is no rate, so there is no expectation to report.
      expect(found.expectedConversions).toBeNull();
    }
  });

  it('still needs the clicks on the sitewide fallback', () => {
    const { findings, skipped } = detect([campaign({ clicks: MIN_CLICKS_NO_REVENUE })]);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('too_few_clicks');
  });

  // The other branch with no live case.
  it('raises pixel_without_value ahead of the expected-conversions test', () => {
    // Conversions recorded but no value: the specific diagnosis wins, and the expectation is not
    // consulted at all.
    const { findings } = detect([campaign({ conversions: 4, clicks: 10 }), earner()]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.flagType).toBe('pixel_without_value');
    expect(findings[0]!.expectedConversions).toBeNull();
  });

  it('counts Performance Max like any other campaign', () => {
    // The channel filter is gone: a never-converted PMax campaign was covered by no check, since
    // Inefficient PMax needs a baseline to compare against.
    const { findings } = detect([
      campaign({ channelType: 'PERFORMANCE_MAX', clicks: 200 }),
      earner(),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.campaign.channelType).toBe('PERFORMANCE_MAX');
  });
});
