// apps/server/src/modules/checks/checks/high-budget-ratio/services/google-ads.test.ts
//
// Which change events reset the judgement window: a budget amount change, or a campaign moved to
// another budget. Rows are shaped as google-ads-api 24.1.0 returns them (enums as numbers).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { lastBudgetChanges } from './google-ads';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock('../../../../../services/google-ads-api', async () => {
  const actual = await vi.importActual<typeof import('../../../../../services/google-ads-api')>(
    '../../../../../services/google-ads-api',
  );
  return {
    asError: actual.asError,
    describeGoogleAdsError: actual.describeGoogleAdsError,
    googleAdsCustomer: () => ({ query: (...args: unknown[]) => query(...args) }),
  };
});
vi.mock('../../../../../config/env', () => ({ default: {} }));

const CREATE = 2;
const UPDATE = 3;
const CAMPAIGN = 'customers/1/campaigns/100';

const event = (day: string, operation: number, paths: string[]) => ({
  change_event: {
    change_date_time: `${day} 10:00:00.000000`,
    campaign: CAMPAIGN,
    changed_fields: { paths },
    resource_change_operation: operation,
  },
});

describe('lastBudgetChanges', () => {
  beforeEach(() => query.mockReset());

  it('reads both budget and campaign events', async () => {
    query.mockResolvedValue([]);
    await lastBudgetChanges('1', '2026-09-18', '2026-10-15');
    expect(query.mock.calls[0]![0]).toContain("change_resource_type IN ('CAMPAIGN_BUDGET', 'CAMPAIGN')");
  });

  it('counts a budget amount change', async () => {
    query.mockResolvedValue([event('2026-10-01', UPDATE, ['amount_micros'])]);
    expect((await lastBudgetChanges('1', '2026-09-18', '2026-10-15')).get(CAMPAIGN)).toBe('2026-10-01');
  });

  it('counts a campaign moved to another budget', async () => {
    query.mockResolvedValue([event('2026-10-10', UPDATE, ['campaign_budget'])]);
    expect((await lastBudgetChanges('1', '2026-09-18', '2026-10-15')).get(CAMPAIGN)).toBe('2026-10-10');
  });

  it('does not count creating a campaign, which also lists campaign_budget', async () => {
    query.mockResolvedValue([event('2026-10-10', CREATE, ['advertising_channel_type', 'campaign_budget', 'name'])]);
    expect((await lastBudgetChanges('1', '2026-09-18', '2026-10-15')).has(CAMPAIGN)).toBe(false);
  });

  it('does not count a budget rename or another campaign setting', async () => {
    query.mockResolvedValue([event('2026-10-10', UPDATE, ['name']), event('2026-10-11', UPDATE, ['status'])]);
    expect((await lastBudgetChanges('1', '2026-09-18', '2026-10-15')).has(CAMPAIGN)).toBe(false);
  });

  it('keeps the latest day across both kinds of change', async () => {
    query.mockResolvedValue([
      event('2026-10-01', UPDATE, ['amount_micros']),
      event('2026-10-12', UPDATE, ['campaign_budget']),
    ]);
    expect((await lastBudgetChanges('1', '2026-09-18', '2026-10-15')).get(CAMPAIGN)).toBe('2026-10-12');
  });
});
