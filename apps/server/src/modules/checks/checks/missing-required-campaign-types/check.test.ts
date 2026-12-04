// apps/server/src/modules/checks/checks/missing-required-campaign-types/check.test.ts
//
// The classification change is what most needs testing. It is the difference between the legacy
// colon rule and the Brand Terms rule, it silently reclassified 149 Search campaigns, and a dry
// run cannot tell a campaign correctly classified from one that happened to land the same way.
//
// The spend gate and the ENABLED filter matter for the opposite reason: both make issues
// DISAPPEAR, so a regression in either would look like a clean portfolio.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enums } from 'google-ads-api';
import type {
  CheckRunContext,
  MissingCampaignTypesCampaign,
  MissingCampaignTypesTarget,
} from '@argos/types';
import { missingRequiredCampaignTypesCheck as check } from './check';
import { PERFORMANCE_MAX, SEARCH, classify, detect, severityFor } from './detect';

const { managerStatuses, accountLabels, enabledCampaigns, accountCost, merchantCenterLinked } =
  vi.hoisted(() => ({
    managerStatuses: vi.fn(),
    accountLabels: vi.fn(),
    enabledCampaigns: vi.fn(),
    accountCost: vi.fn(),
    merchantCenterLinked: vi.fn(),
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
vi.mock('./services/google-ads', () => ({
  accountLabels: (...a: unknown[]) => accountLabels(...a),
  enabledCampaigns: (...a: unknown[]) => enabledCampaigns(...a),
  accountCost: (...a: unknown[]) => accountCost(...a),
  merchantCenterLinked: (...a: unknown[]) => merchantCenterLinked(...a),
}));
vi.mock('./services/argos', () => ({ listMissingCampaignTypesTargets: async () => [] }));
vi.mock('../../../../config/env', () => ({ default: {} }));
vi.mock('../../../../config/database', () => ({ argosPool: {}, default: {} }));

const NOW = '2026-10-16T05:00:00Z';

const ctx = (): CheckRunContext => ({
  runId: 1,
  environment: 'development',
  startedAt: new Date(NOW),
});

const target = (over: Partial<MissingCampaignTypesTarget> = {}): MissingCampaignTypesTarget => ({
  clientId: 7,
  clientName: 'Grovemade',
  websiteId: 100,
  websiteName: 'Grovemade',
  accountRef: '7628371067',
  customerId: '7628371067',
  ended: false,
  websites: [{ websiteId: 100, websiteName: 'Grovemade' }],
  sharedAccount: false,
  ...over,
});

const campaign = (
  over: Partial<MissingCampaignTypesCampaign> = {},
): MissingCampaignTypesCampaign => ({
  campaignId: 'c1',
  name: '[SB] Tier B: Non-Brand Search',
  channelType: SEARCH,
  classification: 'non_brand',
  labels: [],
  ...over,
});

const brandSearch = () =>
  campaign({ campaignId: 'bs', name: '[SB] Tier Brand: Search', classification: 'brand' });
const nonBrandPmax = () =>
  campaign({ campaignId: 'pm', name: '[SB] Non-Brand PMax', channelType: PERFORMANCE_MAX });

describe('classify', () => {
  it('reads brand from the name or a label', () => {
    expect(classify('[SB] Tier Brand: Search', [])).toBe('brand');
    expect(classify('[SB] Tier B: Search', ['reporting_Brand'])).toBe('brand');
  });

  // The legacy /brand:/i rule matched 86 Search campaigns and missed 149 more that contain
  // "brand" without a colon. This is the one Andrew named as a false positive under it.
  it('classifies the names the colon rule got wrong', () => {
    expect(classify('[SB] Branded Search', [])).toBe('brand');
    expect(classify('[SB] Brand Search', [])).toBe('brand');
  });

  it('keeps Non-Brand out, in both spellings', () => {
    expect(classify('[SB] Tier B: Non-Brand Search', [])).toBe('non_brand');
    expect(classify('[SB] Tier B: Nonbrand Search', [])).toBe('non_brand');
  });

  it('takes Brand-Included first, however the rest of the name reads', () => {
    expect(classify('[SB] Tier C: Brand-Included Shopping', [])).toBe('brand_included');
    expect(classify('[SB] Non-Brand PMax (Brand Included)', [])).toBe('brand_included');
    expect(classify('[SB] Brand Search', ['Brand-Included'])).toBe('brand_included');
  });
});

describe('detect', () => {
  it('passes a website running both required types', () => {
    const result = detect([brandSearch(), nonBrandPmax()]);
    expect(result.missing).toEqual([]);
  });

  it('raises both when neither is running', () => {
    expect(detect([campaign()]).missing).toEqual(['brand_search', 'nonbrand_pmax']);
  });

  // Dungarees' entire non-brand Performance Max coverage is named (Brand-Included).
  it('accepts a Brand-Included Performance Max campaign as non-brand coverage', () => {
    const pmax = campaign({ channelType: PERFORMANCE_MAX, classification: 'brand_included' });
    expect(detect([brandSearch(), pmax]).hasNonBrandPmax).toBe(true);
  });

  it('does not accept a BRAND Performance Max campaign as non-brand coverage', () => {
    const pmax = campaign({ channelType: PERFORMANCE_MAX, classification: 'brand' });
    expect(detect([brandSearch(), pmax]).missing).toEqual(['nonbrand_pmax']);
  });

  // The legacy test looked at the channel only, so any Performance Max campaign satisfied it.
  it('is not satisfied by a brand Search campaign of the wrong channel', () => {
    const shopping = campaign({ channelType: 4, classification: 'brand' });
    expect(detect([shopping, nonBrandPmax()]).missing).toEqual(['brand_search']);
  });

  it('does not accept a non-brand Search campaign as the brand Search campaign', () => {
    expect(detect([campaign(), nonBrandPmax()]).missing).toEqual(['brand_search']);
  });
});

describe('severityFor', () => {
  it('is high when both are missing and medium when one is', () => {
    expect(severityFor(2)).toBe('high');
    expect(severityFor(1)).toBe('medium');
  });
});

describe('evaluate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    managerStatuses.mockResolvedValue(
      new Map([['7628371067', { customerId: '7628371067', status: enums.CustomerStatus.ENABLED }]]),
    );
    accountCost.mockResolvedValue(10_420);
    accountLabels.mockResolvedValue(new Map());
    enabledCampaigns.mockResolvedValue({
      campaigns: [campaign()],
      campaignsWithoutSiteLabel: 0,
    });
    merchantCenterLinked.mockResolvedValue(true);
  });

  const run = (t = target()) => check.evaluate(t, ctx());

  it('skips an account that is not ENABLED, without querying it', async () => {
    managerStatuses.mockResolvedValue(
      new Map([
        ['7628371067', { customerId: '7628371067', status: enums.CustomerStatus.CANCELED }],
      ]),
    );
    expect(await run()).toHaveProperty('skipped');
    expect(accountCost).not.toHaveBeenCalled();
    expect(enabledCampaigns).not.toHaveBeenCalled();
  });

  // The gate the legacy handler has no equivalent of: it made no metrics call at all, so a
  // dormant account was reported as a structure problem every week.
  it('skips a dormant account rather than raising it', async () => {
    accountCost.mockResolvedValue(0);
    const result = (await run()) as { skipped: string };
    expect(result.skipped).toBe('no spend in 30 days');
    expect(enabledCampaigns).not.toHaveBeenCalled();
  });

  it('still runs the presence tests when the cost read fails, and says the run is partial', async () => {
    accountCost.mockRejectedValue(new Error('backend error'));
    const result = (await run()) as {
      partial?: string;
      findings: {
        title: string;
        measures: Record<string, number>;
        payload: { accountCost30d: null };
      }[];
    };
    expect(result.partial).toContain('account cost read failed');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.payload.accountCost30d).toBeNull();
    expect(result.findings[0]?.measures.account_cost_30d).toBeUndefined();
    // The title form without the cost: it ends at "running".
    expect(result.findings[0]?.title).toMatch(/running$/);
  });

  it('fails the run when the campaign query throws, so nothing closes', async () => {
    enabledCampaigns.mockRejectedValue(new Error('Campaign query failed for 7628371067'));
    await expect(run()).rejects.toThrow('Campaign query failed');
  });

  it('closes the issue when both types are running', async () => {
    enabledCampaigns.mockResolvedValue({
      campaigns: [brandSearch(), nonBrandPmax()],
      campaignsWithoutSiteLabel: 0,
    });
    const result = (await run()) as { findings: unknown[] };
    expect(result.findings).toEqual([]);
  });

  it('raises high with both missing, and names them in the title', async () => {
    const result = (await run()) as {
      findings: { severity: string; title: string; measures: Record<string, number> }[];
    };
    expect(result.findings[0]?.severity).toBe('high');
    expect(result.findings[0]?.title).toContain('no brand Search campaign');
    expect(result.findings[0]?.title).toContain('no non-brand Performance Max campaign');
    expect(result.findings[0]?.title).toContain('$10,420');
    expect(result.findings[0]?.measures.missing_type_count).toBe(2);
  });

  it('raises medium with one missing', async () => {
    enabledCampaigns.mockResolvedValue({
      campaigns: [brandSearch()],
      campaignsWithoutSiteLabel: 0,
    });
    const result = (await run()) as { findings: { severity: string; title: string }[] };
    expect(result.findings[0]?.severity).toBe('medium');
    expect(result.findings[0]?.title).toContain('no non-brand Performance Max campaign is running');
    expect(result.findings[0]?.title).not.toContain('brand Search campaign and');
  });

  it('files the issue against the account, with the website in the payload', async () => {
    const result = (await run()) as {
      findings: { entityId: string; payload: { websiteId: number } }[];
    };
    expect(result.findings[0]?.entityId).toBe('customers/7628371067');
    expect(result.findings[0]?.payload.websiteId).toBe(100);
  });

  it('mentions a missing product feed when Performance Max is the missing type', async () => {
    merchantCenterLinked.mockResolvedValue(false);
    const result = (await run()) as { findings: { rationale: string }[] };
    expect(result.findings[0]?.rationale).toContain('No Merchant Center account is linked');
  });

  it('keeps the run a success when the product-link read fails', async () => {
    merchantCenterLinked.mockRejectedValue(new Error('nope'));
    const result = (await run()) as {
      partial?: string;
      findings: { payload: { merchantCenterLinked: null } }[];
    };
    expect(result.partial).toBeUndefined();
    expect(result.findings[0]?.payload.merchantCenterLinked).toBeNull();
  });

  it('returns a clean empty success for an account ended in the last 7 days', async () => {
    const result = (await run(target({ ended: true }))) as { findings: unknown[] };
    expect(result.findings).toEqual([]);
    expect(accountCost).not.toHaveBeenCalled();
  });

  it('passes the website id to the campaign read only for a shared account', async () => {
    await run(target({ sharedAccount: true }));
    expect(enabledCampaigns).toHaveBeenLastCalledWith('7628371067', expect.anything(), 100);
    await run();
    expect(enabledCampaigns).toHaveBeenLastCalledWith('7628371067', expect.anything(), null);
  });

  it('notes the campaigns a shared account could not place', async () => {
    enabledCampaigns.mockResolvedValue({
      campaigns: [brandSearch(), nonBrandPmax()],
      campaignsWithoutSiteLabel: 2,
    });
    const result = (await run(target({ sharedAccount: true }))) as { note?: string };
    expect(result.note).toContain('2 campaign(s) excluded');
  });

  it('reads a 30-day cost window ending yesterday', async () => {
    await run();
    expect(accountCost).toHaveBeenCalledWith('7628371067', '2026-09-16', '2026-10-15');
  });
});
