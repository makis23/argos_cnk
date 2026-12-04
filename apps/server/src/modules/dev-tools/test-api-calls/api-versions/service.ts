// apps/server/src/modules/dev-tools/test-api-calls/api-versions/service.ts
import { ApiVersionsResponse } from '@argos/types';
import { version as googleAdsSdkVersion } from 'google-ads-api/package.json';
import { version as ga4SdkVersion } from '@google-analytics/data/package.json';
import { GA4_API_VERSION } from '../../../../services/ga4-api';
import { GOOGLE_ADS_API_VERSION } from '../../../../services/google-ads-api';
import { GSC_API_VERSION } from '../../../../services/gsc-api';
import { MICROSOFT_ADS_API_VERSION } from '../../../../services/microsoft-ads-api';
import { MERCHANT_API_VERSION } from '../../../../services/merchant-api';
import { SHOPIFY_API_VERSION } from '../../../../services/shopify-api/version';

// Versions come from the constants and SDKs the clients actually use, so this page cannot drift.
// Monday, Confluence, HubSpot and Slack have no shared client yet; their entries are still written by hand.
const googleAdsCurrent = `${GOOGLE_ADS_API_VERSION} (google-ads-api ${googleAdsSdkVersion})`;

class ApiVersionsService {
  getVersions(): ApiVersionsResponse {
    return {
      gsc: {
        tabId: 'gsc',
        label: 'GSC API',
        currentVersion: GSC_API_VERSION,
        docsUrl: 'https://developers.google.com/webmaster-tools/v1/api_reference_index'
      },
      ga4: {
        tabId: 'ga4',
        label: 'GA4 API',
        currentVersion: GA4_API_VERSION,
        docsUrl: 'https://developers.google.com/analytics/devguides/reporting/data/v1',
        note: `via @google-analytics/data ${ga4SdkVersion}`
      },
      'bing-ads': {
        tabId: 'bing-ads',
        label: 'Bing Ads API',
        currentVersion: `${MICROSOFT_ADS_API_VERSION} (REST)`,
        docsUrl: 'https://learn.microsoft.com/en-us/advertising/guides/release-notes'
      },
      'google-ads': {
        tabId: 'google-ads',
        label: 'Google Ads API',
        currentVersion: googleAdsCurrent,
        docsUrl: 'https://developers.google.com/google-ads/api/docs/release-notes'
      },
      'google-ads-change-history': {
        tabId: 'google-ads-change-history',
        label: 'Google Ads Change History',
        currentVersion: googleAdsCurrent,
        docsUrl: 'https://developers.google.com/google-ads/api/docs/release-notes'
      },
      monday: {
        tabId: 'monday',
        label: 'Monday.com',
        currentVersion: 'v2 (GraphQL)',
        docsUrl: 'https://developer.monday.com/api-reference/docs/api-versioning',
        note: 'no dated schema version header set'
      },
      confluence: {
        tabId: 'confluence',
        label: 'Confluence',
        currentVersion: 'hybrid: REST v1 + v2',
        docsUrl: 'https://developer.atlassian.com/cloud/confluence/rest/v2/intro/',
        note: 'v2 used where supported, falls back to v1'
      },
      hubspot: {
        tabId: 'hubspot',
        label: 'HubSpot',
        currentVersion: 'CRM v3 / Marketing v3',
        docsUrl: 'https://developers.hubspot.com/docs/api/versioning',
        note: 'one legacy email/public/v1 endpoint still in use'
      },
      shopify: {
        tabId: 'shopify',
        label: 'Shopify',
        currentVersion: SHOPIFY_API_VERSION,
        docsUrl: 'https://shopify.dev/docs/api/usage/versioning'
      },
      gmc: {
        tabId: 'gmc',
        label: 'GMC API',
        currentVersion: `Merchant API ${MERCHANT_API_VERSION}`,
        docsUrl: 'https://developers.google.com/merchant/api/reference/rest'
      },
      'slack-treasure-hunt': {
        tabId: 'slack-treasure-hunt',
        label: 'Treasure Hunt',
        currentVersion: 'unversioned',
        docsUrl: 'https://api.slack.com/changelog',
        note: 'Slack Web API is method-based, no version segment'
      }
    };
  }
}

export const apiVersionsService = new ApiVersionsService();
