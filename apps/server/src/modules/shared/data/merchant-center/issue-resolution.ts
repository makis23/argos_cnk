// apps/server/src/modules/shared/data/merchant-center/issue-resolution.ts
//
// Google's own explanation of Merchant Center issues, with the fix steps and links it shows
// merchants: Merchant API issueresolution/v1 renderaccountissues / renderproductissues.
// Auth, retry and errors come from services/merchant-api (GMC_CREDENTIALS).
//
// Google asks integrators not to cache these responses, so the cache here is short: it only
// spares a second call when the same issue is opened twice in a row.

import type { DataSourceResult, MerchantIssueAction, MerchantProductIssues, MerchantRenderedIssue } from '@argos/types';
import {
  MERCHANT_API_BASE,
  MerchantApiTokenManager,
  merchantApiFetch,
  withMerchantApiRetry,
} from '../../../../services/merchant-api';
import { liveSource } from '../source';

const TTL_MS = 5 * 60 * 1000;
/** Product renders run a few at a time: each is one API call. */
const PRODUCT_CONCURRENCY = 3;
const REQUEST_BODY = { contentOption: 'PRE_RENDERED_HTML', userInputActionOption: 'REDIRECT_TO_MERCHANT_CENTER' };

const tokens = new MerchantApiTokenManager();

/** The fields of a RenderedIssue this file reads. */
interface RawAction {
  buttonLabel?: string;
  isAvailable?: boolean;
  externalAction?: { type?: string; uri?: string };
  builtinSimpleAction?: { type?: string };
  builtinUserInputAction?: unknown;
  reasons?: Array<{ message?: string; detail?: string }>;
}
interface RawIssue {
  title?: string;
  prerenderedContent?: string;
  impact?: {
    message?: string;
    severity?: string;
    breakdowns?: Array<{ regions?: Array<{ code?: string; name?: string }>; details?: string[] }>;
  };
  actions?: RawAction[];
}

/** Google's pre-rendered HTML as plain text: list items on their own lines, tags and entities removed. */
export function htmlToText(html: string): string {
  return html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '\n- ')
    .replace(/<\/\s*(p|div|li|ul|ol|h\d)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function toAction(raw: RawAction): MerchantIssueAction {
  return {
    label: raw.buttonLabel ?? '',
    url: raw.externalAction?.uri ?? null,
    type: raw.externalAction?.type ?? raw.builtinSimpleAction?.type ?? (raw.builtinUserInputAction ? 'BUILT_IN_USER_INPUT_ACTION' : null),
    isAvailable: raw.isAvailable !== false,
    unavailableReasons: (raw.reasons ?? []).map((r) => [r.message, r.detail].filter(Boolean).join(' — ')).filter(Boolean),
  };
}

export function toRenderedIssue(raw: RawIssue): MerchantRenderedIssue {
  return {
    title: raw.title ?? '',
    severity: (raw.impact?.severity as MerchantRenderedIssue['severity']) ?? 'SEVERITY_UNSPECIFIED',
    impact: raw.impact?.message ?? null,
    impactBreakdowns: (raw.impact?.breakdowns ?? []).map((b) => ({
      regions: (b.regions ?? []).map((r) => r.name ?? r.code ?? '').filter(Boolean),
      details: b.details ?? [],
    })),
    detail: raw.prerenderedContent ? htmlToText(raw.prerenderedContent) : null,
    actions: (raw.actions ?? []).map(toAction),
  };
}

async function render(path: string, label: string): Promise<MerchantRenderedIssue[]> {
  const url = `${MERCHANT_API_BASE}/issueresolution/v1/${path}?languageCode=en-US&timeZone=UTC`;
  const response = await withMerchantApiRetry(
    (token) => merchantApiFetch(token, 'POST', url, REQUEST_BODY),
    tokens,
    label,
  );
  return ((response?.renderedIssues ?? []) as RawIssue[]).map(toRenderedIssue);
}

/** `accountId` is the numeric Merchant Center id (gmc_accounts.merchant_id). */
function assertAccountId(accountId: string): void {
  if (!/^\d+$/.test(accountId)) throw new Error(`Not a Merchant Center account id: ${accountId}`);
}

/** Account-level issues (suspensions, website claim, policy) as Google explains them. */
export async function getAccountIssues(accountId: string): Promise<DataSourceResult<MerchantRenderedIssue[]>> {
  assertAccountId(accountId);
  return liveSource('merchant_issue_resolution', `account:${accountId}`, TTL_MS, () =>
    render(`accounts/${accountId}:renderaccountissues`, `renderaccountissues ${accountId}`),
  );
}

/**
 * Product-level issues for each product, as Google explains them. `productIds` are Merchant API
 * v1 ids (`{contentLanguage}~{feedLabel}~{offerId}`); see productIdFromExport for BigQuery ids.
 * Sent base64url-encoded, as Google recommends, because offer ids may contain '/' or '~'.
 */
export async function getProductIssues(accountId: string, productIds: string[]): Promise<DataSourceResult<MerchantProductIssues[]>> {
  assertAccountId(accountId);
  const ids = [...new Set(productIds)].sort();
  return liveSource('merchant_issue_resolution', `products:${accountId}:${ids.join('|')}`, TTL_MS, async () => {
    const results: MerchantProductIssues[] = [];
    for (let i = 0; i < ids.length; i += PRODUCT_CONCURRENCY) {
      const batch = ids.slice(i, i + PRODUCT_CONCURRENCY);
      results.push(
        ...(await Promise.all(
          batch.map(async (productId) => ({
            productId,
            issues: await render(
              `accounts/${accountId}/products/${Buffer.from(productId).toString('base64url')}:renderproductissues`,
              `renderproductissues ${accountId}/${productId}`,
            ),
          })),
        )),
      );
    }
    return results;
  });
}

/**
 * The Merchant API v1 product id for a product id from the BigQuery export
 * (`{channel}:{contentLanguage}:{feedLabel}:{offerId}`). Null when it doesn't have that shape.
 * Local products keep Google's legacy `local~` prefix.
 */
export function productIdFromExport(exportProductId: string): string | null {
  const parts = exportProductId.split(':');
  if (parts.length < 4) return null;
  const [channel, language, feedLabel, ...offer] = parts;
  const id = `${language}~${feedLabel}~${offer.join(':')}`;
  return channel === 'local' ? `local~${id}` : id;
}
