// apps/server/src/services/microsoft-ads-api/client.ts
//
// Transport for the Microsoft Advertising API v13 (REST). Every Argos call to
// Microsoft Ads goes through msAdsRequest: token, headers, timeout, retry and
// error parsing live here. Microsoft retires the SOAP API on 2027-01-31.

import type { MicrosoftAdsErrorDetail, MicrosoftAdsService } from '@argos/types';
import env from '../../config/env';
import { log } from '../../utils/log';

const MODULE = 'microsoft-ads-api';

/** The API version in every request path. */
export const MICROSOFT_ADS_API_VERSION = 'v13';
const HOSTS: Record<MicrosoftAdsService, string> = {
  campaign: 'https://campaign.api.bingads.microsoft.com',
  customer: 'https://clientcenter.api.bingads.microsoft.com',
  reporting: 'https://reporting.api.bingads.microsoft.com',
};

const TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const TOKEN_SCOPE = 'https://ads.microsoft.com/msads.manage offline_access';
const TIMEOUT_MS = 60_000;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 1000;

/** An error item as Microsoft sends it. */
type RawError = { Code: number; ErrorCode?: string | null; Message: string };
type ErrorFields = { Errors?: RawError[]; OperationErrors?: RawError[]; BatchErrors?: RawError[]; PartialErrors?: RawError[]; TrackingId?: string };
type TokenResponse = { access_token?: string; expires_in?: number; refresh_token?: string; error?: string; error_description?: string };

export class MicrosoftAdsApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly operation: string,
    public readonly errors: MicrosoftAdsErrorDetail[],
    public readonly trackingId: string | null,
  ) {
    const detail = errors.map((e) => `${e.code} ${e.message}`).join('; ') || 'no error detail';
    super(`Microsoft Ads ${operation} ${statusCode}: ${detail}`);
    this.name = 'MicrosoftAdsApiError';
  }
}

// ── Token: cached until 5 minutes before expiry; concurrent callers share one refresh.

let token: { value: string; expiresAt: number } | null = null;
let refreshing: Promise<string> | null = null;
let refreshToken: string | null = null;

async function getToken(force = false): Promise<string> {
  if (!force && token && Date.now() < token.expiresAt) return token.value;
  refreshing ??= fetchToken().finally(() => (refreshing = null));
  return refreshing;
}

async function fetchToken(): Promise<string> {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.BING_ADS_CLIENT_ID,
      client_secret: env.BING_ADS_CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: refreshToken ?? env.BING_ADS_REFRESH_TOKEN,
      scope: TOKEN_SCOPE,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || !data.access_token || !data.expires_in) {
    throw new Error(`Microsoft Ads token refresh failed (${response.status}): ${data.error_description ?? data.error ?? 'no detail'}`);
  }
  // Microsoft may rotate the refresh token; keep the newest for this process.
  if (data.refresh_token) refreshToken = data.refresh_token;
  token = { value: data.access_token, expiresAt: Date.now() + (data.expires_in - 300) * 1000 };
  return token.value;
}

/** The process-wide access token, for the few callers that still build their own (SOAP) requests. */
export const getMicrosoftAdsAccessToken = (): Promise<string> => getToken();

// ── Request

/** Calls one REST operation, e.g. msAdsRequest('campaign', '/CampaignManagement/v13/Campaigns/QueryByIds', {...}, { accountId }). */
export async function msAdsRequest<T>(
  service: MicrosoftAdsService,
  path: string,
  body: object,
  options: { accountId?: string; method?: string } = {},
): Promise<T> {
  const operation = path.split(`/${MICROSOFT_ADS_API_VERSION}/`)[1] ?? path;
  let refreshed = false;

  for (let attempt = 1; ; attempt++) {
    try {
      return await send<T>(service, path, body, operation, options, await getToken());
    } catch (error) {
      const status = error instanceof MicrosoftAdsApiError ? error.statusCode : null;
      if (status === 401 && !refreshed) {
        refreshed = true;
        await getToken(true);
        continue;
      }
      const retryable = status === null || status === 429 || status >= 500;
      if (!retryable || attempt >= MAX_ATTEMPTS) throw error;
      const delay = RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
      log.warn(MODULE, `${operation}: ${status ?? 'network error'} on attempt ${attempt}/${MAX_ATTEMPTS}, retrying in ${delay}ms`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

async function send<T>(
  service: MicrosoftAdsService,
  path: string,
  body: object,
  operation: string,
  options: { accountId?: string; method?: string },
  accessToken: string,
): Promise<T> {
  const response = await fetch(`${HOSTS[service]}${path}`, {
    method: options.method ?? 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      DeveloperToken: env.BING_ADS_DEVELOPER_TOKEN,
      CustomerId: env.BING_ADS_CUSTOMER_ID,
      ...(options.accountId ? { CustomerAccountId: options.accountId } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  let data: ErrorFields = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    // A non-JSON body (a gateway or 404 page): the HTTP status below still describes the failure.
  }

  const errors = [...(data.Errors ?? []), ...(data.OperationErrors ?? []), ...(data.BatchErrors ?? []), ...(data.PartialErrors ?? [])];
  if (!response.ok || errors.length > 0) {
    throw new MicrosoftAdsApiError(
      response.status,
      operation,
      errors.map((e) => ({ code: e.Code, errorCode: e.ErrorCode ?? undefined, message: e.Message })),
      data.TrackingId ?? null,
    );
  }
  return data as T;
}
