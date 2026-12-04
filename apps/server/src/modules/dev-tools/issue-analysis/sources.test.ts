// apps/server/src/modules/dev-tools/issue-analysis/sources.test.ts
import { describe, expect, it, vi } from 'vitest';
import type { IssueSourceInput, IssueSourceRequest } from '@argos/types';

vi.mock('../../../config/env', () => ({ default: {} }));
vi.mock('../../shared/data/google-ads', () => ({
  getAdPolicies: vi.fn(),
  getAuctionInsights: vi.fn(),
  getSearchTerms: vi.fn(async () => ({ source: 'google_ads_search_terms', freshness: 'live', fetchedAt: 'T1', data: { range: { from: 'a', to: 'b' }, rows: [], truncated: false } })),
}));
vi.mock('../../shared/data/merchant-center', () => ({
  getAccountIssues: vi.fn(async () => { throw new Error('PERMISSION_DENIED'); }),
  getProductIssues: vi.fn(),
  productIdFromExport: (id: string) => id,
}));
vi.mock('../../shared/data/pagespeed', () => ({
  getPageSpeed: vi.fn(async (url: string) => {
    if (url.includes('broken')) throw new Error('NO_FCP');
    return { source: 'pagespeed', freshness: 'live', fetchedAt: 'T2', data: { url } };
  }),
}));

import { loadIssueSources } from './sources';

const INPUT = { payload: {}, lastSeen: '2026-10-07T00:00:00Z' } as IssueSourceInput;

describe('loadIssueSources', () => {
  it('skips sources that do not apply, notes the ones that fail, keeps the rest', async () => {
    const requests: IssueSourceRequest[] = [
      { source: 'google_ads_policy', params: () => null },
      { source: 'merchant_issue_resolution', params: () => ({ merchantId: '1', includeAccount: true, productIds: [] }) },
      { source: 'google_ads_search_terms', params: () => ({ customerId: '1', range: { from: 'a', to: 'b' } }) },
      { source: 'pagespeed', params: () => { throw new Error('bad payload'); } },
    ];
    const sources = await loadIssueSources(requests, INPUT);
    expect(sources.map((s) => [s.source, s.data !== null, s.note])).toEqual([
      ['merchant_issue_resolution', false, 'merchant_issue_resolution could not be read: PERMISSION_DENIED'],
      ['google_ads_search_terms', true, null],
      ['pagespeed', false, 'pagespeed could not be read for this issue: bad payload'],
    ]);
  });

  it('keeps the pages PageSpeed could test and notes the others', async () => {
    const [result] = await loadIssueSources(
      [{ source: 'pagespeed', params: () => ({ urls: ['https://a.example/', 'https://broken.example/'] }) }],
      INPUT,
    );
    expect(result).toEqual({
      source: 'pagespeed',
      fetchedAt: 'T2',
      data: [{ url: 'https://a.example/' }],
      note: 'Some pages could not be tested: NO_FCP',
    });
  });
});
