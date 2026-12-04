// apps/server/src/services/gsc-api/client.ts
//
// Transport for Google Search Console: the Webmasters v3 API (sites, search analytics,
// sitemaps) and the Search Console v1 URL Inspection API. Every Argos call to GSC goes through
// gscRequest: StatBid's OAuth user (the GSC_* refresh token), with the access token cached and
// refreshed by google-auth-library.
import { OAuth2Client } from 'google-auth-library';
import env from '../../config/env';

const HOSTS = {
  webmasters: 'https://www.googleapis.com/webmasters/v3',
  inspection: 'https://searchconsole.googleapis.com/v1',
} as const;

/** The API versions in the request paths. */
export const GSC_API_VERSION = 'Webmasters v3 + Inspection v1';

type GscApi = keyof typeof HOSTS;

export class GscApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details: unknown,
  ) {
    super(message);
    this.name = 'GscApiError';
  }
}

let auth: OAuth2Client | null = null;

/** A current access token; the client refreshes it when it is about to expire. */
export async function getGscAccessToken(): Promise<string> {
  if (!auth) {
    auth = new OAuth2Client(env.GSC_CLIENT_ID, env.GSC_CLIENT_SECRET);
    auth.setCredentials({ refresh_token: env.GSC_REFRESH_TOKEN });
  }
  const { token } = await auth.getAccessToken();
  if (!token) throw new Error('GSC token refresh returned no access token');
  return token;
}

/** Calls one GSC endpoint, e.g. gscRequest('webmasters', '/sites'). Throws GscApiError on a non-2xx answer. */
export async function gscRequest<T>(
  api: GscApi,
  path: string,
  options: { method?: 'GET' | 'POST'; body?: unknown } = {},
): Promise<T> {
  const response = await fetch(`${HOSTS[api]}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${await getGscAccessToken()}`,
      'Content-Type': 'application/json',
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // A non-JSON body: the status below still describes the failure.
  }
  if (!response.ok) {
    const message = (data as { error?: { message?: string } } | null)?.error?.message ?? response.statusText;
    throw new GscApiError(response.status, `GSC ${path} ${response.status}: ${message}`, data);
  }
  return data as T;
}
