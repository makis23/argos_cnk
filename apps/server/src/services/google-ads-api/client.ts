// apps/server/src/services/google-ads-api/client.ts
//
// Access to the Google Ads API (google-ads-api SDK). Every Argos call to Google Ads gets its
// Customer here: one SDK client, the StatBid manager account as login customer, and the shared
// refresh token. The SDK exchanges the refresh token for access tokens itself.
import { Customer, GoogleAdsApi } from 'google-ads-api';
import { googleAdsVersion } from 'google-ads-api/build/src/version';
import env from '../../config/env';

/** The API version the pinned SDK talks to, e.g. 'v24'. */
export const GOOGLE_ADS_API_VERSION = googleAdsVersion;

let api: GoogleAdsApi | null = null;

/** Google wants customer IDs as bare digits; Argos stores some with dashes. */
const digits = (id: string | number) => String(id).replace(/\D/g, '');

/** The StatBid manager (MCC) account every request is made through. */
export const googleAdsLoginCustomerId = (): string => digits(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID);

/** A Customer for one account, queried through the manager account. */
export function googleAdsCustomer(customerId: string | number): Customer {
  api ??= new GoogleAdsApi({
    client_id: env.GOOGLE_ADS_CLIENT_ID,
    client_secret: env.GOOGLE_ADS_CLIENT_SECRET,
    developer_token: env.GOOGLE_ADS_DEVELOPER_TOKEN,
  });
  return api.Customer({
    customer_id: digits(customerId),
    login_customer_id: googleAdsLoginCustomerId(),
    refresh_token: env.GOOGLE_ADS_REFRESH_TOKEN,
  });
}
