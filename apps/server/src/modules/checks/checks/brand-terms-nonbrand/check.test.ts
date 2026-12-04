// apps/server/src/modules/checks/checks/brand-terms-nonbrand/check.test.ts
//
// The three corrections the 14 October review asked for tests on — the status-3/4 skip, the
// source A ∪ B union and longest-first matching — plus the brand-token cases carried over from
// the legacy suite, which exist because "for ink jets" once qualified as a brand term for
// 123Inkjets.com.
//
// The status skip is the one that most needs a test. It is a comparison against an enum number,
// it produced no visible symptom for the whole life of the legacy alert, and nothing in a dry run
// distinguishes "skipped correctly" from "there was nothing to skip".

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enums } from 'google-ads-api';
import type {
  BrandTerm,
  BrandTermsSearchRow,
  BrandTermsTarget,
  CheckRunContext,
} from '@argos/types';
import { brandTermsNonBrandCheck as check } from './check';
import {
  ALREADY_NEGATED_STATUSES,
  suspectBrandTerms,
  HIGH_VALUE_SHARE,
  deriveBrandToken,
  detect,
  isBrandCampaign,
  isBrandDominant,
  isBrandIncludedCampaign,
  matchBrandTerm,
  severityFor,
} from './detect';
import { isSbBrandedList } from './services/google-ads';

const {
  managerStatuses,
  accountLabels,
  classifyCampaigns,
  brandCampaignKeywords,
  sbBrandedListTerms,
  searchTerms,
  pmaxSearchCategories,
  attachedSbLists,
  nonBrandConversionValue,
} = vi.hoisted(() => ({
  managerStatuses: vi.fn(),
  accountLabels: vi.fn(),
  classifyCampaigns: vi.fn(),
  brandCampaignKeywords: vi.fn(),
  sbBrandedListTerms: vi.fn(),
  searchTerms: vi.fn(),
  pmaxSearchCategories: vi.fn(),
  attachedSbLists: vi.fn(),
  nonBrandConversionValue: vi.fn(),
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
    SB_BRANDED_LIST: actual.SB_BRANDED_LIST,
    isSbBrandedList: actual.isSbBrandedList,
    accountLabels: (...a: unknown[]) => accountLabels(...a),
    classifyCampaigns: (...a: unknown[]) => classifyCampaigns(...a),
    brandCampaignKeywords: (...a: unknown[]) => brandCampaignKeywords(...a),
    sbBrandedListTerms: (...a: unknown[]) => sbBrandedListTerms(...a),
    searchTerms: (...a: unknown[]) => searchTerms(...a),
    pmaxSearchCategories: (...a: unknown[]) => pmaxSearchCategories(...a),
    attachedSbLists: (...a: unknown[]) => attachedSbLists(...a),
    nonBrandConversionValue: (...a: unknown[]) => nonBrandConversionValue(...a),
  };
});
vi.mock('./services/argos', () => ({ listBrandTermsTargets: async () => [] }));
vi.mock('../../../../config/env', () => ({ default: {} }));
vi.mock('../../../../config/database', () => ({ argosPool: {}, default: {} }));

const NOW = '2026-10-16T05:00:00Z';

const ctx = (): CheckRunContext => ({
  runId: 1,
  environment: 'development',
  startedAt: new Date(NOW),
});

const target = (over: Partial<BrandTermsTarget> = {}): BrandTermsTarget => ({
  clientId: 7,
  clientName: 'My Binding',
  websiteId: 100,
  websiteName: 'My Binding',
  accountRef: '2153825540',
  customerId: '2153825540',
  ended: false,
  websites: [{ websiteId: 100, websiteName: 'My Binding' }],
  sharedAccount: false,
  ...over,
});

const keyword = (text: string): BrandTerm => ({ text, source: 'brand_keyword' });
const sbTerm = (text: string, listName = '[SB] Standard Branded Negation List'): BrandTerm => ({
  text,
  source: 'sb_list',
  listName,
});

const row = (over: Partial<BrandTermsSearchRow> = {}): BrandTermsSearchRow => ({
  campaignId: 'c1',
  campaignName: 'Tier B: Non-Brand Search',
  adGroupName: 'ag',
  searchTerm: 'mybinding',
  status: 2,
  source: 'search',
  cost: 10,
  clicks: 3,
  impressions: 40,
  conversions: 1,
  convValue: 500,
  ...over,
});

const NONBRAND = new Set(['c1']);

describe('deriveBrandToken', () => {
  it('splits camelCase and takes the longest token', () => {
    expect(deriveBrandToken('BaseballMonkey')).toBe('baseball');
    expect(deriveBrandToken('Simply Seattle')).toBe('seattle');
  });

  // The false positive the gate exists for: "for ink jets" collapses to forinkjets, which
  // contains "inkjets", so a generic token would let it through as a brand term.
  it('keeps the whole token when the name mixes digits and letters', () => {
    expect(deriveBrandToken('123Inkjets.com')).toBe('123inkjets');
    expect(deriveBrandToken('123Inkjets.com')).not.toBe('inkjets');
  });

  it('returns an empty token rather than nothing distinctive, which turns the gate off', () => {
    expect(deriveBrandToken('')).toBe('');
  });
});

describe('campaign classification', () => {
  it('reads brand and non-brand from the name and the labels together', () => {
    expect(isBrandCampaign('Tier Brand: Search', [])).toBe(true);
    expect(isBrandCampaign('Tier B: Search', ['reporting_Brand'])).toBe(true);
    expect(isBrandCampaign('Brand Search', ['reporting_non-brand'])).toBe(false);
    expect(isBrandCampaign('Tier B: Non-Brand', [])).toBe(false);
  });

  it('treats Brand-Included as its own thing, whatever else the name says', () => {
    expect(isBrandIncludedCampaign('Tier C: Brand-Included Shopping', [])).toBe(true);
    expect(isBrandIncludedCampaign('Non-Brand Shopping', ['Brand Included'])).toBe(true);
    expect(isBrandIncludedCampaign('Tier Brand: Search', [])).toBe(false);
  });
});

describe('isBrandDominant', () => {
  it('keeps the brand with only trivial modifiers around it', () => {
    expect(isBrandDominant('mybinding coupon code', 'mybinding')).toBe(true);
    expect(isBrandDominant('mybinding.com reviews', 'mybinding')).toBe(true);
  });

  it('drops brand-plus-product long-tails', () => {
    expect(isBrandDominant('baseball monkey glove oil', 'baseball monkey')).toBe(false);
  });
});

describe('matchBrandTerm', () => {
  // Change 6. "lacrosse monkey sticks" is not brand-dominant against "monkey", but the longer
  // "lacrosse monkey" leaves only "sticks" — still not dominant. The case that matters is the
  // one where the longer term DOES qualify and the shorter one does not.
  it('tries the longest brand term first, so a short one does not lose the hit', () => {
    const terms = [keyword('toner'), keyword('quickshiptoner')];
    const matched = matchBrandTerm('quickshiptoner coupon', terms);
    expect(matched?.text).toBe('quickshiptoner');
  });

  it('is stable when two brand terms are the same length', () => {
    const terms = [keyword('bbbb'), keyword('aaaa')];
    const a = matchBrandTerm('aaaa bbbb', [...terms]);
    const b = matchBrandTerm('aaaa bbbb', [...terms].reverse());
    expect(a?.text).toBe(b?.text);
  });

  it('returns null when nothing is brand-dominant', () => {
    expect(matchBrandTerm('baseball monkey glove oil', [keyword('baseball monkey')])).toBeNull();
  });

  it('matches on word boundaries, not substrings', () => {
    expect(matchBrandTerm('mybindings', [keyword('binding')])).toBeNull();
  });
});

describe('the already-negated skip', () => {
  it('skips status 3 EXCLUDED and 4 ADDED_EXCLUDED', () => {
    expect([...ALREADY_NEGATED_STATUSES].sort()).toEqual([3, 4]);
  });

  // The regression. The legacy line compares String(status) with 'EXCLUDED', which is '3' against
  // 'EXCLUDED' and never true, so the skip has never fired and a fixed leak kept being reported
  // for up to 30 days. My Binding's $12,540 "mybinding discount code" is the live example.
  it('does not report a term whose negative is already in place', () => {
    const result = detect(
      [row({ searchTerm: 'mybinding discount code', status: 3, convValue: 12_540 })],
      [keyword('mybinding')],
      NONBRAND,
    );
    expect(result.hits).toEqual([]);
    expect(result.alreadyNegated).toBe(1);
    expect(result.alreadyNegatedValue).toBe(12_540);
  });

  it('skips ADDED_EXCLUDED too', () => {
    const result = detect([row({ status: 4 })], [keyword('mybinding')], NONBRAND);
    expect(result.hits).toEqual([]);
    expect(result.alreadyNegated).toBe(1);
  });

  it('still reports a term that is only ADDED, or has no status at all', () => {
    expect(detect([row({ status: 2 })], [keyword('mybinding')], NONBRAND).hits).toHaveLength(1);
    expect(detect([row({ status: 5 })], [keyword('mybinding')], NONBRAND).hits).toHaveLength(1);
    expect(detect([row({ status: null })], [keyword('mybinding')], NONBRAND).hits).toHaveLength(1);
  });

  it('would have reported it if the status were compared as a string, which is the bug', () => {
    // String(3) === 'EXCLUDED' is false, so the legacy rule kept the hit. This pins the contrast.
    expect(String(3) === 'EXCLUDED').toBe(false);
    expect(ALREADY_NEGATED_STATUSES.has(3)).toBe(true);
  });

  it('counts a negated term only when it really is a brand match', () => {
    const result = detect(
      [row({ searchTerm: 'unrelated thing', status: 3 })],
      [keyword('mybinding')],
      NONBRAND,
    );
    expect(result.alreadyNegated).toBe(0);
  });
});

describe('the brand-term union', () => {
  it('matches a term that only the SB list supplies, and records the source', () => {
    const result = detect(
      [row({ searchTerm: 'laxmonkey' })],
      [keyword('lacrosse monkey'), sbTerm('laxmonkey')],
      NONBRAND,
    );
    expect(result.hits[0]?.matchedBrandTerm).toBe('laxmonkey');
    expect(result.hits[0]?.matchedSource).toBe('sb_list');
    expect(result.hits[0]?.matchedListName).toBe('[SB] Standard Branded Negation List');
  });

  it('records a brand-campaign keyword as its own source, with no list', () => {
    const result = detect([row({ searchTerm: 'mybinding' })], [keyword('mybinding')], NONBRAND);
    expect(result.hits[0]?.matchedSource).toBe('brand_keyword');
    expect(result.hits[0]?.matchedListName).toBeNull();
  });
});

describe('detect', () => {
  it('ignores a search in a campaign that is not non-brand', () => {
    expect(detect([row({ campaignId: 'brand1' })], [keyword('mybinding')], NONBRAND).hits).toEqual(
      [],
    );
  });

  it('sorts by conversion value, so Performance Max hits are not buried by having no cost', () => {
    const result = detect(
      [
        row({ searchTerm: 'mybinding', convValue: 10, cost: 500 }),
        row({
          searchTerm: 'mybinding coupon',
          convValue: 900,
          cost: 0,
          source: 'pmax_category',
          status: null,
        }),
      ],
      [keyword('mybinding')],
      NONBRAND,
    );
    expect(result.hits[0]?.convValue).toBe(900);
  });
});

describe('severityFor', () => {
  it('is high at a 2% share and above', () => {
    expect(severityFor(HIGH_VALUE_SHARE)).toBe('high');
    expect(severityFor(0.24)).toBe('high');
  });

  it('is medium below it', () => {
    expect(severityFor(0.0199)).toBe('medium');
    expect(severityFor(0)).toBe('medium');
  });

  it('is medium when the share cannot be read', () => {
    expect(severityFor(null)).toBe('medium');
  });
});

describe('suspectBrandTerms', () => {
  // The live case: My Binding's Brand campaigns bid on the competitor, and the token gate lets
  // "binding 101" through because Binding101 contains "binding".
  it("flags a competitor's brand that shares the token", () => {
    const terms = [keyword('mybinding'), keyword('binding 101'), keyword('binding101.com')];
    expect(suspectBrandTerms(terms, 'My Binding')).toEqual(['binding 101', 'binding101.com']);
  });

  // The reason this flags instead of filtering: a gate on the full name drops these.
  it('does not flag a genuine partial of a multi-word brand', () => {
    expect(suspectBrandTerms([keyword("people's choice")], "People's Choice Beef Jerky")).toEqual(
      [],
    );
    expect(suspectBrandTerms([keyword('weaver leather')], 'Weaver Leather Supply')).toEqual([]);
  });

  it('does not flag a brand term with extra words on the end', () => {
    expect(suspectBrandTerms([keyword('outdoor research gear')], 'Outdoor Research')).toEqual([]);
  });

  it("ignores source B terms, which come from the account's own lists", () => {
    expect(suspectBrandTerms([sbTerm('binding 101')], 'My Binding')).toEqual([]);
  });
});

describe('isSbBrandedList', () => {
  // Andrew's pattern verbatim (Slack, 16 October 2026). These tests pin what it does, including
  // the two places the measured data says it is wrong, so a later fix shows up as a changed test
  // rather than a silent change of behaviour.
  it('takes the Standard Branded Negation family', () => {
    for (const name of [
      '[SB] Standard Branded Negation List',
      '[SB] Standard Branded Negation List of Branded Phrasal Negatives for Non-Brand Campaigns',
      '[SB] Standard Branded Negation List for NonBrand campaigns',
    ]) {
      expect(isSbBrandedList(name)).toBe(true);
    }
  });

  it('takes the CoreBrandedNegatives family, spaced or not', () => {
    expect(isSbBrandedList('[SB] CoreBrandedNegativesforAllButPureBCampaigns')).toBe(true);
    expect(isSbBrandedList('[SB] Core Branded Negatives for All Campaigns')).toBe(true);
  });

  // The lists that must stay out: they hold other brands, not the account's own.
  it('leaves out the Brand Negative Tangents lists', () => {
    for (const name of [
      '[SB] Core Brand Negative Tangents Exacts (dungarees clothing-brand issues) for Non-Brand and Brand-Included Campaigns',
      '[SB] Standard (but Non-Standard!) Brand Negative Tangents (dungarees clothing-brand issues) for Non-Brand Campaigns',
    ]) {
      expect(isSbBrandedList(name)).toBe(false);
    }
  });

  it('leaves out lists that hold non-brand terms despite the word brand in the name', () => {
    for (const name of [
      '[SB] Negatives for Brand campaigns',
      '[SB] Non-Standard non-Brand EX-Match Terms to be applied to Branded Campaigns (1/3)',
      '[SB] Pmax Negatives (non-branded keywords only)',
      '[SB] Account Wide Negatives',
      '[SB] Competitor Brands',
    ]) {
      expect(isSbBrandedList(name)).toBe(false);
    }
  });

  // Was a defect in Andrew's original: the core branch read "negatives", so these lists were
  // missed even though they hold the account's own brand (hockey monkey, scaffoldmart, weaver
  // equine, inkcartridges com). Grouping the suffixes picks them up.
  it('takes the Core Branded Negation lists, which hold real brand terms', () => {
    expect(
      isSbBrandedList(
        '[SB] Core Branded Negation List of Branded Exact Negatives for Non-Brand Campaigns and Brand-Included Campaigns',
      ),
    ).toBe(true);
  });

  it('takes a Standard list that says negatives rather than negation', () => {
    expect(isSbBrandedList('[SB] Standard Branded Negatives')).toBe(true);
  });

  // The Non-Standard list that quotes the Standard name still matches, and that is deliberate:
  // its terms (binding 101, binding101) are a COMPETITOR's brand, but they are already in
  // source A, so excluding the list here would change nothing. See the source-A gate instead.
  it('still admits the Non-Standard list that quotes the Standard name', () => {
    expect(
      isSbBrandedList(
        "[SB] Non-Standard ' [SB] Standard Branded Negation List' - because of Binding101 Terms",
      ),
    ).toBe(true);
  });
});

describe('evaluate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    managerStatuses.mockResolvedValue(
      new Map([['2153825540', { customerId: '2153825540', status: enums.CustomerStatus.ENABLED }]]),
    );
    accountLabels.mockResolvedValue(new Map());
    classifyCampaigns.mockResolvedValue({
      brandIds: new Set(['b1']),
      nonBrand: [{ campaignId: 'c1', name: 'Tier B: Non-Brand Search', labels: [] }],
      nonBrandIds: new Set(['c1']),
      pmaxNonBrand: [],
      brandIncluded: 0,
      campaignsWithoutSiteLabel: 0,
    });
    brandCampaignKeywords.mockResolvedValue([keyword('mybinding')]);
    sbBrandedListTerms.mockResolvedValue({
      terms: [sbTerm('my bindings')],
      listNames: new Map([['9', '[SB] Standard Branded Negation List']]),
    });
    searchTerms.mockResolvedValue([row()]);
    pmaxSearchCategories.mockResolvedValue({ rows: [], failed: [] });
    attachedSbLists.mockResolvedValue([
      { campaignId: 'c1', campaignName: 'Tier B: Non-Brand Search', attachedLists: [] },
    ]);
    nonBrandConversionValue.mockResolvedValue(10_000);
  });

  const run = (t = target()) => check.evaluate(t, ctx());

  it('skips an account that is not ENABLED', async () => {
    managerStatuses.mockResolvedValue(
      new Map([
        ['2153825540', { customerId: '2153825540', status: enums.CustomerStatus.CANCELED }],
      ]),
    );
    expect(await run()).toHaveProperty('skipped');
    expect(searchTerms).not.toHaveBeenCalled();
  });

  it('names which structural reason it skipped for', async () => {
    classifyCampaigns.mockResolvedValue({
      brandIds: new Set(),
      nonBrand: [],
      nonBrandIds: new Set(['c1']),
      pmaxNonBrand: [],
      brandIncluded: 0,
      campaignsWithoutSiteLabel: 0,
    });
    const result = (await run()) as { skipped: string };
    expect(result.skipped).toContain('no_brand_campaign');
  });

  it('fails the run when the search-term query throws, so nothing closes', async () => {
    searchTerms.mockRejectedValue(new Error('Search term query failed for 2153825540'));
    await expect(run()).rejects.toThrow('Search term query failed');
  });

  it('records partial, not failed, when the SB list read fails', async () => {
    sbBrandedListTerms.mockRejectedValue(new Error('connection reset'));
    const result = (await run()) as { partial?: string; findings: unknown[] };
    expect(result.partial).toContain('SB branded list read failed');
    // Source A still covers the account, so the issue still opens.
    expect(result.findings).toHaveLength(1);
  });

  it('records partial when a Performance Max insight call fails', async () => {
    pmaxSearchCategories.mockResolvedValue({ rows: [], failed: ['pm1'] });
    const result = (await run()) as { partial?: string };
    expect(result.partial).toContain('Performance Max insight failed');
  });

  it('keeps the run a success when the attachment read fails, and says so', async () => {
    attachedSbLists.mockRejectedValue(new Error('nope'));
    const result = (await run()) as {
      partial?: string;
      findings: { payload: { attachmentsUnavailable: boolean } }[];
    };
    expect(result.partial).toBeUndefined();
    expect(result.findings[0]?.payload.attachmentsUnavailable).toBe(true);
  });

  it('leaves the share absent and severity medium when the denominator cannot be read', async () => {
    nonBrandConversionValue.mockRejectedValue(new Error('nope'));
    const result = (await run()) as {
      partial?: string;
      findings: {
        severity: string;
        measures: Record<string, number>;
        payload: { brandValueShare: null };
      }[];
    };
    expect(result.partial).toBeUndefined();
    expect(result.findings[0]?.payload.brandValueShare).toBeNull();
    expect(result.findings[0]?.measures.brand_value_share).toBeUndefined();
    expect(result.findings[0]?.severity).toBe('medium');
  });

  it('files the issue against the account, with the website in the fingerprint scope', async () => {
    const result = (await run()) as {
      findings: { entityId: string; payload: { websiteId: number } }[];
    };
    expect(result.findings[0]?.entityId).toBe('customers/2153825540');
    expect(result.findings[0]?.payload.websiteId).toBe(100);
  });

  it('sets severity from the share of non-brand conversion value', async () => {
    // $500 leaked of $10,000 is 5%, over the 2% line.
    const high = (await run()) as { findings: { severity: string }[] };
    expect(high.findings[0]?.severity).toBe('high');

    nonBrandConversionValue.mockResolvedValue(100_000); // 0.5%
    const medium = (await run()) as { findings: { severity: string }[] };
    expect(medium.findings[0]?.severity).toBe('medium');
  });

  it('writes the measures the spec lists', async () => {
    const result = (await run()) as { findings: { measures: Record<string, number> }[] };
    expect(Object.keys(result.findings[0]!.measures).sort()).toEqual([
      'brand_conv_value_30d',
      'brand_spend_30d',
      'brand_value_share',
      'campaign_count',
      'leaked_term_count',
    ]);
  });

  it('takes the second title form when the leak produced no conversions', async () => {
    searchTerms.mockResolvedValue([row({ convValue: 0, conversions: 0 })]);
    const result = (await run()) as { findings: { title: string; severity: string }[] };
    expect(result.findings[0]?.title).toContain('no conversions in 30 days');
    expect(result.findings[0]?.severity).toBe('medium');
  });

  it('closes the issue on a clean run', async () => {
    searchTerms.mockResolvedValue([row({ searchTerm: 'something unrelated' })]);
    const result = (await run()) as { findings: unknown[] };
    expect(result.findings).toEqual([]);
  });

  it('returns a clean empty success for an account ended in the last 7 days', async () => {
    const result = (await run(target({ ended: true }))) as { findings: unknown[] };
    expect(result.findings).toEqual([]);
    expect(searchTerms).not.toHaveBeenCalled();
  });

  it('says the account has no SB list, which changes the fix', async () => {
    sbBrandedListTerms.mockResolvedValue({ terms: [], listNames: new Map() });
    const result = (await run()) as { findings: { payload: { accountHasSbList: boolean } }[] };
    expect(result.findings[0]?.payload.accountHasSbList).toBe(false);
  });

  it('notes the campaigns a shared account could not place', async () => {
    classifyCampaigns.mockResolvedValue({
      brandIds: new Set(['b1']),
      nonBrand: [{ campaignId: 'c1', name: 'Tier B: Non-Brand Search', labels: [] }],
      nonBrandIds: new Set(['c1']),
      pmaxNonBrand: [],
      brandIncluded: 0,
      campaignsWithoutSiteLabel: 3,
    });
    const result = (await run(target({ sharedAccount: true }))) as {
      note?: string;
      findings: { payload: { campaignsWithoutSiteLabel: number } }[];
    };
    expect(result.note).toContain('3 campaign(s) excluded');
    expect(result.findings[0]?.payload.campaignsWithoutSiteLabel).toBe(3);
  });

  it('passes the website id to the campaign read only for a shared account', async () => {
    await run(target({ sharedAccount: true }));
    expect(classifyCampaigns).toHaveBeenLastCalledWith('2153825540', expect.anything(), 100);
    await run();
    expect(classifyCampaigns).toHaveBeenLastCalledWith('2153825540', expect.anything(), null);
  });

  it('reads a 30-day window ending yesterday', async () => {
    await run();
    expect(searchTerms).toHaveBeenCalledWith('2153825540', '2026-09-16', '2026-10-15');
  });
});
