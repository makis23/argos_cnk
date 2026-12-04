// apps/server/src/modules/checks/core/profiles.test.ts
//
// Every registered check carries an issue detail profile (profile.ts in its folder), and the
// profiles' source selectors read their own payloads correctly.
import { describe, expect, it, vi } from 'vitest';
import type { IssueAnalysisCheckProfile, IssueSourceInput, IssueSourceRequest } from '@argos/types';

vi.mock('../../../config/env', () => ({ default: {} }));
vi.mock('../../../config/database', () => ({ argosPool: {}, default: {} }));

import { listChecks } from './registry';

const BASE: IssueSourceInput = {
  entityType: 'account',
  entityId: null,
  accountRef: null,
  payload: {},
  firstSeen: '2026-10-01T05:00:00Z',
  lastSeen: '2026-10-07T05:00:00Z',
  domain: null,
  merchantIds: [],
  productsMerchantId: null,
  exampleProductIds: [],
};

function profileOf(checkKey: string): IssueAnalysisCheckProfile {
  const profile = listChecks().find((check) => check.meta.issue.checkKey === checkKey)?.profile;
  if (!profile) throw new Error(`no profile for ${checkKey}`);
  return profile;
}

function paramsFor(checkKey: string, source: IssueSourceRequest['source'], input: Partial<IssueSourceInput>): unknown {
  const request = profileOf(checkKey).sources?.find((s) => s.source === source);
  if (!request) throw new Error(`${checkKey} has no ${source} source`);
  return request.params({ ...BASE, ...input });
}

describe('check profiles', () => {
  it('every registered check has a profile with notes', () => {
    for (const check of listChecks()) {
      expect(check.profile, check.meta.issue.checkKey).toBeDefined();
      expect(check.profile!.payloadNotes.length, check.meta.issue.checkKey).toBeGreaterThan(0);
    }
  });

  it('no selector throws on an empty payload', () => {
    for (const check of listChecks()) {
      for (const request of check.profile?.sources ?? []) {
        expect(() => request.params(BASE), `${check.meta.issue.checkKey} ${request.source}`).not.toThrow();
      }
    }
  });

  it('cpc spike: auction insights for Search only, baseline ends the day before the window', () => {
    const payload = {
      customerId: '1234567890', campaignId: '55', channelType: 'SEARCH',
      windowStart: '2026-09-30', windowEnd: '2026-10-06', baselineStart: '2026-08-31',
    };
    expect(paramsFor('paid_search.cpc_spike', 'google_ads_auction_insights', { payload })).toEqual({
      customerId: '1234567890', campaignId: '55',
      current: { from: '2026-09-30', to: '2026-10-06' },
      baseline: { from: '2026-08-31', to: '2026-09-29' },
    });
    expect(paramsFor('paid_search.cpc_spike', 'google_ads_auction_insights', { payload: { ...payload, channelType: 'SHOPPING' } })).toBeNull();
    expect(paramsFor('paid_search.cpc_spike', 'google_ads_search_terms', { payload })).toEqual({
      customerId: '1234567890', campaignIds: ['55'], range: { from: '2026-09-30', to: '2026-10-06' },
    });
  });

  it('empty product grouping: Google\'s explanation only when products match but cannot serve', () => {
    const input = { productsMerchantId: '222', exampleProductIds: ['online:en:US:a'] };
    const expected = { merchantId: '222', includeAccount: false, productIds: ['online:en:US:a'] };
    const key = 'paid_search.empty_product_grouping';
    expect(paramsFor(key, 'merchant_issue_resolution', { ...input, payload: { kind: 'listing_group', cause: 'all_products_not_eligible' } })).toEqual(expected);
    expect(paramsFor(key, 'merchant_issue_resolution', { ...input, payload: { kind: 'listing_group', cause: 'no_products_matched' } })).toBeNull();
    expect(paramsFor(key, 'merchant_issue_resolution', { ...input, payload: { kind: 'item_id_group', causes: { all_products_not_eligible: 2, no_products_matched: 5 } } })).toEqual(expected);
  });

  it('ad disapproved: ads only', () => {
    const payload = { kind: 'ad', itemId: '9', campaignId: '5', accountId: '123-456-7890' };
    expect(paramsFor('paid_search.ad_disapproved', 'google_ads_policy', { payload })).toEqual({
      customerId: '123-456-7890', campaignIds: ['5'], adIds: ['9'],
    });
    expect(paramsFor('paid_search.ad_disapproved', 'google_ads_policy', { payload: { ...payload, kind: 'asset' } })).toBeNull();
  });

  it('suspension risk: the sampled ads', () => {
    const payload = {
      customerId: '123-456-7890',
      samples: [
        { surface: 'ad', itemId: '1' },
        { surface: 'ad', itemId: '1' },
        { surface: 'pmax_asset', itemId: 'customers/1/assetGroupAssets/2~3~HEADLINE' },
      ],
    };
    expect(paramsFor('paid_search.suspension_risk_violation', 'google_ads_policy', { payload })).toEqual({
      customerId: '123-456-7890', adIds: ['1'],
    });
  });

  it('semrush: PageSpeed for speed issue types only, sample pages first, else the home page', () => {
    const slow = { issueTypeId: 111, samples: { total: 3, pages: [{ sourceUrl: 'https://shop.example/a' }, { sourceUrl: 'https://shop.example/a' }] } };
    expect(paramsFor('storefront.semrush_site_audit', 'pagespeed', { payload: slow })).toEqual({ urls: ['https://shop.example/a'] });
    expect(paramsFor('storefront.semrush_site_audit', 'pagespeed', { payload: { issueTypeId: 111, samples: null }, domain: 'https://www.Shop.example/' }))
      .toEqual({ urls: ['https://shop.example/'] });
    expect(paramsFor('storefront.semrush_site_audit', 'pagespeed', { payload: { issueTypeId: 1 } })).toBeNull();
  });
});
