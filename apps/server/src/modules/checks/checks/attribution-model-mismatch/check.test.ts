// apps/server/src/modules/checks/checks/attribution-model-mismatch/check.test.ts
//
// The spec's six drop steps, the severity split and the run-outcome table. The portfolio raises
// one issue and it is a call action, so the high row is only ever proven here.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enums } from 'google-ads-api';
import type {
  AttributionConversionAction,
  CheckRunContext,
  GoogleAdsAccountTarget,
} from '@argos/types';
import { attributionModelMismatchCheck as check } from './check';
import { ATTRIBUTION_MODEL, detect, MIN_CONVERSIONS_30D, severityFor } from './detect';

/** DataDrivenModelStatus: 2 AVAILABLE, 3 STALE, 4 EXPIRED, 5 NEVER_GENERATED. */
const AVAILABLE = 2;
const STALE = 3;
const NEVER_GENERATED = 5;

const { managerStatuses, biddableCategories, conversionActions } = vi.hoisted(() => ({
  managerStatuses: vi.fn(),
  biddableCategories: vi.fn(),
  conversionActions: vi.fn(),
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
vi.mock('./services/google-ads', async () => {
  const actual =
    await vi.importActual<typeof import('./services/google-ads')>('./services/google-ads');
  return {
    conversionCategoryName: actual.conversionCategoryName,
    biddableCategories: (...a: unknown[]) => biddableCategories(...a),
    conversionActions: (...a: unknown[]) => conversionActions(...a),
    conversionsByAction: async () => new Map<string, number>(),
  };
});
vi.mock('../../../../config/env', () => ({ default: {} }));

const PHONE_CALL_LEAD = 11;
const PURCHASE = 4;

function action(spec: Partial<AttributionConversionAction> = {}): AttributionConversionAction {
  return {
    actionId: '345507554',
    resourceName: 'customers/123/conversionActions/345507554',
    name: 'Calls from Smart Campaign Ads',
    category: PHONE_CALL_LEAD,
    categoryName: 'PHONE_CALL_LEAD',
    includeInConversionsMetric: true,
    primaryForGoal: true,
    attributionModel: ATTRIBUTION_MODEL.LAST_CLICK,
    attributionModelName: 'LAST_CLICK',
    dataDrivenModelStatus: AVAILABLE,
    dataDrivenModelStatusName: 'AVAILABLE',
    conversions30d: 12,
    ...spec,
  };
}

const biddable = new Set([PHONE_CALL_LEAD, PURCHASE]);

const target: GoogleAdsAccountTarget = {
  customerId: '123',
  clientId: 1,
  clientName: 'Dungarees',
  websiteId: 10,
  websiteName: 'Taylor Toolworks',
  websites: [{ websiteId: 10, websiteName: 'Taylor Toolworks' }],
  ended: false,
} as GoogleAdsAccountTarget;

const ctx = { startedAt: new Date('2026-10-09T05:00:00Z') } as CheckRunContext;

beforeEach(() => {
  for (const fn of [managerStatuses, biddableCategories, conversionActions]) fn.mockReset();
  managerStatuses.mockResolvedValue(
    new Map([
      ['123', { customerId: '123', status: enums.CustomerStatus.ENABLED, descriptiveName: 'Acct' }],
    ]),
  );
  biddableCategories.mockResolvedValue(biddable);
  conversionActions.mockResolvedValue([]);
});

describe('attribution_model_mismatch detection', () => {
  it('raises an action that bids, is rule-based, and has a model available', () => {
    const { findings } = detect([action()], biddable);
    expect(findings).toHaveLength(1);
  });

  it.each([
    [
      'not counted in the Conversions column',
      { includeInConversionsMetric: false },
      'not_in_conversions_metric',
    ],
    ['not primary for a goal', { primaryForGoal: false }, 'not_primary_for_goal'],
    [
      'already data-driven',
      { attributionModel: ATTRIBUTION_MODEL.DATA_DRIVEN },
      'already_data_driven',
    ],
    [
      'externally managed',
      { attributionModel: ATTRIBUTION_MODEL.EXTERNALLY_MANAGED },
      'externally_managed',
    ],
    [
      'model unspecified',
      { attributionModel: ATTRIBUTION_MODEL.UNSPECIFIED },
      'externally_managed',
    ],
    ['no model generated yet', { dataDrivenModelStatus: 5 }, 'data_driven_not_available'],
  ])('drops an action that is %s, and says why', (_label, overrides, reason) => {
    const { findings, skipped } = detect([action(overrides)], biddable);
    expect(findings).toHaveLength(0);
    expect(skipped[0]).toMatchObject({ reason });
  });

  it('drops an action in a category the account does not bid on', () => {
    const { findings, skipped } = detect([action({ category: 19 })], biddable); // ENGAGEMENT
    expect(findings).toHaveLength(0);
    expect(skipped[0]).toMatchObject({ reason: 'category_not_biddable' });
  });

  it('checks the gates in the spec order, so the largest group is reported first', () => {
    // An action failing several gates is reported under the first one, which keeps the funnel
    // readable: 330 of 412 actions in the portfolio drop at not_in_conversions_metric.
    const { skipped } = detect(
      [
        action({
          includeInConversionsMetric: false,
          primaryForGoal: false,
          dataDrivenModelStatus: 5,
        }),
      ],
      biddable,
    );
    expect(skipped[0]!.reason).toBe('not_in_conversions_metric');
  });

  it.each([
    [4, 'high'], // PURCHASE
    [10, 'high'], // SUBSCRIBE_PAID
    [21, 'high'], // STORE_SALE
    [11, 'medium'], // PHONE_CALL_LEAD
    [13, 'medium'], // SUBMIT_LEAD_FORM
  ])('severityFor(%j) = %j', (category, want) => {
    expect(severityFor(category as number)).toBe(want);
  });
});

describe('attribution_model_mismatch findings', () => {
  it('reproduces the portfolio’s one live issue', async () => {
    conversionActions.mockResolvedValue([action()]);
    const result = await check.evaluate(target, ctx);
    const finding = (result as { findings: Array<Record<string, unknown>> }).findings[0]!;
    expect(finding.entityId).toBe('customers/123/conversionActions/345507554');
    expect(finding.severity).toBe('medium');
    expect(String(finding.title)).toContain('Taylor Toolworks');
    expect(String(finding.title)).toContain('last click');
    expect(finding.measures).toEqual({ actions_on_rule_based: 1, conversions_30d: 12 });
  });

  it('keys on the resource name, not the action name, so a rename does not reopen the issue', async () => {
    conversionActions.mockResolvedValue([action({ name: 'Renamed while investigating' })]);
    const result = await check.evaluate(target, ctx);
    const finding = (result as { findings: Array<Record<string, unknown>> }).findings[0]!;
    expect(finding.entityId).toBe('customers/123/conversionActions/345507554');
  });

  it('counts every raised action on the account, so each issue carries the account total', async () => {
    conversionActions.mockResolvedValue([
      action({ actionId: '1', resourceName: 'customers/123/conversionActions/1' }),
      action({
        actionId: '2',
        resourceName: 'customers/123/conversionActions/2',
        category: PURCHASE,
      }),
    ]);
    const result = await check.evaluate(target, ctx);
    const findings = (result as { findings: Array<Record<string, unknown>> }).findings;
    expect(findings.map((f) => f.severity)).toEqual(['medium', 'high']);
    for (const f of findings)
      expect(f.measures).toEqual({ actions_on_rule_based: 2, conversions_30d: 12 });
  });

  it('carries the model name in the payload, since measures hold numbers only', async () => {
    conversionActions.mockResolvedValue([action()]);
    const result = await check.evaluate(target, ctx);
    const payload = (result as { findings: Array<{ payload: Record<string, unknown> }> })
      .findings[0]!.payload;
    expect(payload.currentModel).toBe(101);
    expect(payload.currentModelName).toBe('LAST_CLICK');
  });
});

describe('attribution_model_mismatch run outcomes', () => {
  it('skips an account that is not ENABLED rather than failing it', async () => {
    managerStatuses.mockResolvedValue(
      new Map([
        ['123', { customerId: '123', status: enums.CustomerStatus.CANCELED, descriptiveName: 'x' }],
      ]),
    );
    const result = await check.evaluate(target, ctx);
    expect(result).toEqual({ skipped: expect.stringContaining('customer_client.status=') });
    expect(conversionActions).not.toHaveBeenCalled();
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

  it('succeeds with no findings when the account has no conversion goals', async () => {
    biddableCategories.mockResolvedValue(new Set());
    conversionActions.mockResolvedValue([action()]);
    const result = await check.evaluate(target, ctx);
    expect(result).toMatchObject({ findings: [] });
  });

  it('throws when a query fails, so the run closes nothing', async () => {
    conversionActions.mockRejectedValue(new Error('INTERNAL_ERROR'));
    await expect(check.evaluate(target, ctx)).rejects.toThrow(
      /Conversion goal or conversion action/,
    );
  });
});

describe('attribution_model_mismatch: the 14 October rules', () => {
  it('does not raise an action with no conversions in the last 30 days', () => {
    // Taylor Toolworks' "Calls from Smart Campaign Ads" is a Google auto-created action with no
    // conversions at all, and so are all 14 rule-based actions in the portfolio. The setting
    // costs nothing while the action records nothing.
    expect(MIN_CONVERSIONS_30D).toBe(1);
    const { findings, skipped } = detect([action({ conversions30d: 0 })], biddable);
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('no_conversions_30d');
  });

  it('raises on exactly one conversion', () => {
    expect(detect([action({ conversions30d: 1 })], biddable).findings).toHaveLength(1);
  });

  it('treats a stale data-driven model as usable, because it is still being used', () => {
    const { findings } = detect([action({ dataDrivenModelStatus: STALE })], biddable);
    expect(findings).toHaveLength(1);
  });

  it('still drops a non-revenue action whose model was never generated', () => {
    const { findings, skipped } = detect(
      [action({ dataDrivenModelStatus: NEVER_GENERATED })],
      biddable,
    );
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('data_driven_not_available');
  });

  it('raises a revenue action whatever its data-driven model status', () => {
    // The onboarding case: a purchase action left on Last Click stands from the day the client
    // arrives, not from the day Google finishes building a model for it.
    for (const status of [AVAILABLE, STALE, NEVER_GENERATED]) {
      const { findings } = detect(
        [action({ category: PURCHASE, categoryName: 'PURCHASE', dataDrivenModelStatus: status })],
        biddable,
      );
      expect(findings).toHaveLength(1);
      expect(severityFor(findings[0]!.category)).toBe('high');
    }
  });

  it('still requires conversions on a revenue action', () => {
    const { findings, skipped } = detect(
      [action({ category: PURCHASE, categoryName: 'PURCHASE', conversions30d: 0 })],
      biddable,
    );
    expect(findings).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('no_conversions_30d');
  });
});
