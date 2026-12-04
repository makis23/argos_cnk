// apps/server/src/modules/checks/checks/brand-terms-nonbrand/detect.ts
//
// The rule, pure. Spec 969146373, "How is the data processed", steps 4 to 6.
//
// Ported from the legacy services/detection.ts, with three corrections from the 14 October
// review. The brand-token heuristic and its tests come across unchanged: they exist because
// "for ink jets" once qualified as a brand term for 123Inkjets.com.
//
//   - Already-negated terms are skipped by enum NUMBER (change 4). search_term_view.status comes
//     back from google-ads-api 24.1.0 as a number, and the legacy line is
//     row.status === 'EXCLUDED' against String(status), which is '3' and never matches. The skip
//     has never once fired. On 14 October 2026 that was 19 hits worth $14,206 of conversion value
//     reported as live leakage when the negative was already in place, among them My Binding's
//     $12,540 "mybinding discount code". A fixed leak kept being reported for up to 30 days.
//
//   - Brand terms are the union of two sources (change 5), each hit recording which source its
//     brand term came from.
//
//   - The longest matching brand term is tried first and the search is kept at the first term for
//     which it is brand-dominant (change 6). The legacy code takes the first match in set order
//     and drops the search when that one fails the brand-dominant filter, even when a longer term
//     would have qualified. QuickShipToner loses a real hit to this.

import type {
  BrandTerm,
  BrandTermsHit,
  BrandTermsDetection,
  BrandTermsSearchRow,
} from '@argos/types';

/**
 * search_term_view.status values that mean the term is already negated, as NUMBERS.
 * SearchTermTargetingStatus: 2 ADDED, 3 EXCLUDED, 4 ADDED_EXCLUDED, 5 NONE.
 */
export const ALREADY_NEGATED_STATUSES = new Set([3, 4]);

/** Spec, Severity Rule. At or above this share of non-brand conversion value is high. */
export const HIGH_VALUE_SHARE = 0.02;

export function isBrandCampaign(name: string, labelNames: readonly string[]): boolean {
  const combined = [name, ...labelNames].join(' ');
  return /brand/i.test(combined) && !/non.?brand/i.test(combined);
}

/**
 * Campaigns explicitly marked "Brand-Included" are intentionally left open to branded terms
 * (Andrew and Mike, August 2026). They are excluded entirely: neither scanned for hits nor used
 * as a brand-term source. The marker wins over both "brand" and "non-brand" in the name, so it
 * works on a campaign already named "Non-Brand …".
 */
export function isBrandIncludedCampaign(name: string, labelNames: readonly string[]): boolean {
  const combined = [name, ...labelNames].join(' ');
  return /brand[\s_-]*included/i.test(combined);
}

/**
 * A single distinctive brand token from the website's name: the longest alphanumeric token of
 * four or more characters, after splitting camelCase and stripping a trailing TLD.
 *
 * It gates source A only — which Brand-campaign keywords are kept — because brand campaigns also
 * bid on competitor names and generic descriptors. When the collapsed name holds BOTH digits and
 * letters ("123Inkjets.com" -> "123inkjets") that full token wins over a generic word like
 * "inkjets", or "for ink jets" passes the gate through forinkjets.includes('inkjets').
 *
 * Returns '' when nothing distinctive is found, which turns the gate off rather than dropping
 * every keyword.
 */
export function deriveBrandToken(name: string): string {
  const cleaned = (name || '')
    .replace(/\.(com|net|org|co|io|us|shop|store)\b/gi, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([a-zA-Z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([a-zA-Z])/g, '$1 $2')
    .toLowerCase();
  const collapsed = cleaned.replace(/[^a-z0-9]/g, '');
  if (collapsed.length >= 4 && /[a-z]/.test(collapsed) && /[0-9]/.test(collapsed)) {
    return collapsed;
  }
  const tokens = cleaned.split(/[^a-z0-9]+/).filter(Boolean);
  const pool = tokens.filter((t) => t.length >= 4);
  const usable = pool.length ? pool : tokens;
  if (!usable.length) return '';
  return usable.reduce((a, b) => (b.length > a.length ? b : a));
}

/**
 * Source-A terms that may be a COMPETITOR's brand rather than the client's.
 *
 * The brand-token gate keeps a Brand-campaign keyword when it contains the longest word of the
 * website name. It cannot tell a competitor apart when the competitor's name contains that word:
 * My Binding's Brand campaigns bid on "binding 101", "binding101" and "binding101.com", all of
 * which contain "binding", so all three enter the brand-term set. Every Binding101 search served
 * by a My Binding non-brand campaign then counts as My Binding brand leakage.
 *
 * This does not exclude them, because the obvious alternative is worse. Gating on the collapsed
 * website name instead of the token was measured across the 28 live accounts on 16 October 2026
 * and drops genuine terms on most of the portfolio: "people's choice" is not a substring of
 * "peopleschoicebeefjerky", nor "weaver leather" of "weaverleathersupply". Two thirds of the
 * websites have a brand token that is a plain word (research, leather, swimming, sport, people),
 * and no gate on that token can separate a competitor who shares it.
 *
 * So it flags rather than filters: a term is suspect when its collapsed form and the collapsed
 * website name are not substrings of one another in either direction. "my bindings" contains
 * "mybinding"; "outdoorresearchgear" contains "outdoorresearch"; "peopleschoice" is contained by
 * "peopleschoicebeefjerky". "binding101" is neither. Misspellings deliberately kept as brand
 * terms will also flag, which is why this only annotates the payload.
 */
export function suspectBrandTerms(terms: readonly BrandTerm[], websiteName: string): string[] {
  const name = websiteName
    .replace(/\.(com|net|org|co|io|us|shop|store)\b/gi, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (name.length < 4) return [];
  const suspect: string[] = [];
  for (const term of terms) {
    if (term.source !== 'brand_keyword') continue;
    const collapsed = term.text.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (collapsed.length < 4) continue;
    if (collapsed.includes(name) || name.includes(collapsed)) continue;
    suspect.push(term.text);
  }
  return suspect;
}

/** Trivial query modifiers that, alone, still make a search essentially the brand. */
const TRIVIAL_MODIFIERS = new Set([
  'coupon',
  'coupons',
  'code',
  'codes',
  'promo',
  'promos',
  'discount',
  'discounts',
  'deal',
  'deals',
  'review',
  'reviews',
  'rating',
  'ratings',
  'sale',
  'sales',
  'com',
  'www',
  'official',
  'store',
  'stores',
  'online',
  'shop',
  'login',
  'app',
  'price',
  'prices',
  'cost',
  'free',
  'shipping',
  'phone',
  'number',
  'hours',
  'near',
  'me',
  'the',
  'a',
  'an',
  'and',
  'or',
  'for',
  'of',
  'to',
  'in',
  'on',
]);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A hit is brand-dominant when, after removing the matched brand term, every remaining word is a
 * trivial modifier. This drops brand-plus-product long-tails ("baseball monkey glove oil"), which
 * are not pure brand leakage.
 */
export function isBrandDominant(searchTerm: string, brandTerm: string): boolean {
  const remainder = searchTerm
    .toLowerCase()
    .replace(new RegExp(`\\b${escape(brandTerm)}\\b`, 'gi'), ' ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return remainder.every((word) => TRIVIAL_MODIFIERS.has(word));
}

export function wordBoundaryMatch(searchTerm: string, brandTerm: string): boolean {
  if (!brandTerm || brandTerm.length < 2) return false;
  try {
    return new RegExp(`\\b${escape(brandTerm)}\\b`, 'i').test(searchTerm);
  } catch {
    return false;
  }
}

/**
 * The brand term this search leaked on, or null.
 *
 * Longest first (change 6). A search can match several brand terms, and the brand-dominant test
 * is what decides whether it is leakage; testing a short term first and giving up when it fails
 * loses searches a longer term would have caught. Sorting by length and keeping the first term
 * that passes tries the most specific reading first, which is also the one that leaves the least
 * remainder to explain.
 */
export function matchBrandTerm(
  searchTerm: string,
  brandTerms: readonly BrandTerm[],
): BrandTerm | null {
  const search = searchTerm.toLowerCase().trim();
  const byLength = [...brandTerms].sort(
    (a, b) => b.text.length - a.text.length || a.text.localeCompare(b.text),
  );
  for (const term of byLength) {
    if (!wordBoundaryMatch(search, term.text)) continue;
    if (!isBrandDominant(search, term.text)) continue;
    return term;
  }
  return null;
}

export function detect(
  rows: readonly BrandTermsSearchRow[],
  brandTerms: readonly BrandTerm[],
  nonBrandCampaignIds: ReadonlySet<string>,
): BrandTermsDetection {
  const hits: BrandTermsHit[] = [];
  let alreadyNegated = 0;
  let alreadyNegatedValue = 0;

  for (const row of rows) {
    if (!nonBrandCampaignIds.has(row.campaignId)) continue;

    const matched = matchBrandTerm(row.searchTerm, brandTerms);
    if (!matched) continue;

    // Counted only once it is known to be a real brand match, so the figure means "leaks you
    // have already fixed" rather than "terms that happen to be negated".
    if (row.status !== null && ALREADY_NEGATED_STATUSES.has(row.status)) {
      alreadyNegated += 1;
      alreadyNegatedValue += row.convValue;
      continue;
    }

    hits.push({
      searchTerm: row.searchTerm,
      matchedBrandTerm: matched.text,
      matchedSource: matched.source,
      matchedListName: matched.listName ?? null,
      source: row.source,
      campaign: row.campaignName,
      campaignId: row.campaignId,
      adGroup: row.adGroupName,
      cost: row.cost,
      clicks: row.clicks,
      impressions: row.impressions,
      conversions: row.conversions,
      convValue: row.convValue,
    });
  }

  // Conversion value is the primary measure, so the board reads in it. Performance Max hits carry
  // no cost at all, so sorting on spend would bury them.
  hits.sort((a, b) => b.convValue - a.convValue || b.cost - a.cost);
  return { hits, alreadyNegated, alreadyNegatedValue };
}

/** Spec, Severity Rule. Capped at high: this is a reporting-accuracy problem. */
export function severityFor(brandValueShare: number | null): 'high' | 'medium' {
  if (brandValueShare === null) return 'medium';
  return brandValueShare >= HIGH_VALUE_SHARE ? 'high' : 'medium';
}
