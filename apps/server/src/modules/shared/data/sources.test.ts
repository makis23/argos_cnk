// apps/server/src/modules/shared/data/sources.test.ts
import { describe, expect, it, vi } from 'vitest';
import { enums } from 'google-ads-api';

vi.mock('../../../config/env', () => ({ default: { LIGHTHOUSE_API_KEY: '' } }));

import { liveSource } from './source';
import { htmlToText, productIdFromExport, toRenderedIssue } from './merchant-center/issue-resolution';
import { customerDigits, dateClause, idList } from './google-ads/query';
import { toPolicyTopic } from './google-ads/policy';
import { getPageSpeed, toPageSpeedReport } from './pagespeed/pagespeed';

describe('liveSource', () => {
  it('reads once while cached and keeps the first fetchedAt', async () => {
    const load = vi.fn(async () => 42);
    const a = await liveSource('pagespeed', 'test:cache', 60_000, load);
    const b = await liveSource('pagespeed', 'test:cache', 60_000, load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(b).toEqual(a);
    expect(a).toMatchObject({ source: 'pagespeed', freshness: 'live', data: 42 });
  });

  it('does not cache a failure', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce('ok');
    await expect(liveSource('pagespeed', 'test:fail', 60_000, load)).rejects.toThrow('down');
    await expect(liveSource('pagespeed', 'test:fail', 60_000, load)).resolves.toMatchObject({ data: 'ok' });
  });
});

describe('merchant issue resolution', () => {
  it('turns Google\'s HTML into readable text', () => {
    expect(htmlToText('<p>Fix the price</p><ul><li>Check &amp; update</li><li>Resubmit</li></ul>')).toBe(
      'Fix the price\n- Check & update\n- Resubmit',
    );
  });

  it('maps a rendered issue', () => {
    const issue = toRenderedIssue({
      title: 'Mismatched price',
      prerenderedContent: '<div>Price on site differs</div>',
      impact: { message: 'Limits visibility', severity: 'ERROR', breakdowns: [{ regions: [{ code: 'US', name: 'United States' }], details: ['Shopping ads'] }] },
      actions: [
        { buttonLabel: 'Review', externalAction: { type: 'REVIEW_PRODUCT_ISSUE_IN_MERCHANT_CENTER', uri: 'https://merchants.google.com/x' } },
        { buttonLabel: 'Edit', isAvailable: false, builtinSimpleAction: { type: 'EDIT_ITEM_ATTRIBUTE' }, reasons: [{ message: 'Feed-managed' }] },
      ],
    });
    expect(issue).toEqual({
      title: 'Mismatched price',
      severity: 'ERROR',
      impact: 'Limits visibility',
      impactBreakdowns: [{ regions: ['United States'], details: ['Shopping ads'] }],
      detail: 'Price on site differs',
      actions: [
        { label: 'Review', url: 'https://merchants.google.com/x', type: 'REVIEW_PRODUCT_ISSUE_IN_MERCHANT_CENTER', isAvailable: true, unavailableReasons: [] },
        { label: 'Edit', url: null, type: 'EDIT_ITEM_ATTRIBUTE', isAvailable: false, unavailableReasons: ['Feed-managed'] },
      ],
    });
  });

  it('converts BigQuery export product ids to Merchant API v1 ids', () => {
    expect(productIdFromExport('online:en:US:sku-1')).toBe('en~US~sku-1');
    expect(productIdFromExport('online:en:US:a:b')).toBe('en~US~a:b');
    expect(productIdFromExport('local:en:US:sku-1')).toBe('local~en~US~sku-1');
    expect(productIdFromExport('sku-1')).toBeNull();
  });
});

describe('google ads query validation', () => {
  it('accepts ids and dates, rejects anything else', () => {
    expect(customerDigits('123-456-7890')).toBe('1234567890');
    expect(idList(['1', '22'])).toBe('1, 22');
    expect(dateClause({ from: '2026-10-01', to: '2026-10-07' })).toBe("segments.date BETWEEN '2026-10-01' AND '2026-10-07'");
    expect(() => customerDigits("1 OR 1=1")).toThrow();
    expect(() => idList(['1)'])).toThrow();
    expect(() => dateClause({ from: "2026-10-01' OR '", to: '2026-10-07' })).toThrow();
  });
});

describe('google ads policy', () => {
  it('flattens evidence and constraints', () => {
    const topic = toPolicyTopic({
      topic: 'DESTINATION_NOT_WORKING',
      type: enums.PolicyTopicEntryType.PROHIBITED,
      evidences: [
        { destination_not_working: { expanded_url: 'https://shop.example/p', http_error_code: 404, device: enums.PolicyTopicEvidenceDestinationNotWorkingDevice.ANDROID } },
        { text_list: { texts: ['Free shipping'] } },
      ],
      constraints: [{ country_constraint_list: { total_targeted_countries: 12, countries: [{ country_criterion: 'geoTargetConstants/2840' }] } }],
    });
    expect(topic).toEqual({
      topic: 'DESTINATION_NOT_WORKING',
      type: 'PROHIBITED',
      evidence: ['Destination not working: https://shop.example/p (HTTP 404, ANDROID)', 'Text: Free shipping'],
      constraints: ['Restricted in 1 of 12 targeted countries (geoTargetConstants/2840)'],
    });
  });
});

describe('pagespeed', () => {
  it('maps lab, field and opportunities', () => {
    const report = toPageSpeedReport('https://shop.example/', 'mobile', {
      loadingExperience: {
        overall_category: 'SLOW',
        origin_fallback: true,
        metrics: {
          LARGEST_CONTENTFUL_PAINT_MS: { percentile: 4100, category: 'SLOW' },
          CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 12, category: 'AVERAGE' },
        },
      },
      lighthouseResult: {
        finalDisplayedUrl: 'https://shop.example/',
        categories: { performance: { score: 0.43 } },
        audits: {
          'largest-contentful-paint': { numericValue: 5200 },
          'render-blocking-resources': { title: 'Eliminate render-blocking resources', details: { type: 'opportunity', overallSavingsMs: 900 } },
          'unused-javascript': { title: 'Reduce unused JavaScript', metricSavings: { LCP: 1200, CLS: 0.1 } },
          'uses-text-compression': { title: 'Enable text compression', details: { type: 'opportunity', overallSavingsMs: 0 } },
        },
      },
    });
    expect(report.performanceScore).toBe(43);
    expect(report.lab.lcpMs).toBe(5200);
    expect(report.lab.tbtMs).toBeNull();
    expect(report.field).toEqual({
      overallCategory: 'SLOW',
      lcpMs: { p75: 4100, category: 'SLOW' },
      inpMs: null,
      cls: { p75: 0.12, category: 'AVERAGE' },
      originFallback: true,
    });
    expect(report.opportunities.map((o) => [o.id, o.savingsMs])).toEqual([
      ['unused-javascript', 1200],
      ['render-blocking-resources', 900],
    ]);
  });

  it('refuses a non-web URL and reports a missing key', async () => {
    await expect(getPageSpeed('file:///etc/passwd')).rejects.toThrow('Not a web page URL');
    await expect(getPageSpeed('https://shop.example/')).rejects.toThrow('LIGHTHOUSE_API_KEY');
  });
});
