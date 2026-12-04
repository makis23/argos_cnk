// apps/server/src/services/ga4-api/client.ts
//
// Access to the GA4 Data API (@google-analytics/data, v1beta). Every Argos GA4 read gets its
// client here: StatBid's OAuth user (the GA4_* refresh token), read-only scope. One client for
// the process; it refreshes its own access tokens.
import { BetaAnalyticsDataClient } from '@google-analytics/data';
import { GoogleAuth } from 'google-auth-library';
import env from '../../config/env';

/** The Data API version BetaAnalyticsDataClient talks to. */
export const GA4_API_VERSION = 'v1beta';

let client: BetaAnalyticsDataClient | null = null;

/** False when the GA4 credentials are missing from the environment. */
export const ga4Configured = (): boolean =>
  Boolean(env.GA4_CLIENT_ID && env.GA4_CLIENT_SECRET && env.GA4_REFRESH_TOKEN);

/** The GA4 Data API client. Throws when the credentials are not configured. */
export function ga4Client(): BetaAnalyticsDataClient {
  if (!ga4Configured()) throw new Error('GA4 API credentials are not configured on the server.');
  client ??= new BetaAnalyticsDataClient({
    auth: new GoogleAuth({
      credentials: {
        client_id: env.GA4_CLIENT_ID,
        client_secret: env.GA4_CLIENT_SECRET,
        refresh_token: env.GA4_REFRESH_TOKEN,
        type: 'authorized_user',
      },
      scopes: ['https://www.googleapis.com/auth/analytics.readonly'],
    }),
  });
  return client;
}
