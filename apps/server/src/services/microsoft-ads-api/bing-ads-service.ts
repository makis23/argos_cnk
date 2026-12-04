// apps/server/src/services/microsoft-ads-api/bing-ads-service.ts
import env from '../../config/env';
import type { BingCampaignWithLabels } from '@argos/types';
import { log } from '../../utils/log';

import {
  getCampaignsByIds,
  getLabelAssociationsByLabelIds,
  getLabelsByIds,
  getMicrosoftAdsAccessToken,
  runReportCsv,
} from '.';

interface OAuthTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  scope: string;
}


interface Label {
  Id: number;
  Name: string;
}


interface BingAdsApiCredentials {
  developerToken: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  redirectUri: string;
}

// Helper function to sleep for a specified duration
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Every campaign type, for lookups that must not silently drop non-Search campaigns. */
const CAMPAIGN_TYPES = ['Search', 'Shopping', 'DynamicSearchAds', 'Audience', 'Hotel', 'PerformanceMax', 'App'];

export class BingAdsApiService {
  private credentials: BingAdsApiCredentials;

  constructor() {
    this.credentials = {
      developerToken: env.BING_ADS_DEVELOPER_TOKEN,
      clientId: env.BING_ADS_CLIENT_ID,
      clientSecret: env.BING_ADS_CLIENT_SECRET,
      refreshToken: env.BING_ADS_REFRESH_TOKEN,
      redirectUri: env.BING_ADS_REDIRECT_URI
    };

    log.info('bing-ads-api', 'BingAdsApiService initialized with credentials:');
    log.info('bing-ads-api', `  Developer Token: ${this.credentials.developerToken ? '******' : 'NOT SET'}`);
    log.info('bing-ads-api', `  Client ID: ${this.credentials.clientId || 'NOT SET'}`);
    log.info('bing-ads-api', `  Client Secret: ${this.credentials.clientSecret ? '******' : 'NOT SET'}`);
    log.info('bing-ads-api', `  Refresh Token: ${this.credentials.refreshToken ? '******' : 'NOT SET'}`);
    log.info('bing-ads-api', `  Redirect URI: ${this.credentials.redirectUri || 'NOT SET'}`);
  }

  public getAuthorizationUrl(): string {
    const authUrl = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    authUrl.searchParams.append('client_id', this.credentials.clientId);
    authUrl.searchParams.append('response_type', 'code');
    authUrl.searchParams.append('redirect_uri', this.credentials.redirectUri);
    authUrl.searchParams.append('scope', 'https://ads.microsoft.com/msads.manage offline_access');
    authUrl.searchParams.append('response_mode', 'query');
    authUrl.searchParams.append('state', 'random_state_string');

    log.info('bing-ads-api', `Generated Authorization URL: ${authUrl.toString()}`);
    return authUrl.toString();
  }

  public async exchangeAuthorizationCode(code: string): Promise<OAuthTokenResponse> {
    const tokenUrl = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
    const requestBody = new URLSearchParams({
      client_id: this.credentials.clientId,
      client_secret: this.credentials.clientSecret,
      code: code,
      redirect_uri: this.credentials.redirectUri,
      grant_type: 'authorization_code',
      scope: 'https://ads.microsoft.com/msads.manage offline_access'
    });

    log.info('bing-ads-api', `Attempting to exchange authorization code for tokens from: ${tokenUrl}`);

    try {
      const response = await fetch(tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: requestBody
      });

      const responseText = await response.text();
      log.info('bing-ads-api', `OAuth Code Exchange Response Status: ${response.status}`);

      if (!response.ok) {
        let errorDetails = response.statusText;
        try {
          const errorJson = JSON.parse(responseText);
          if (errorJson && errorJson.error_description) {
            errorDetails = errorJson.error_description;
          } else if (errorJson && errorJson.error) {
            errorDetails = errorJson.error;
          }
        } catch (parseError) {
          log.warn('bing-ads-api', 'Could not parse OAuth error response as JSON:', parseError);
        }
        throw new Error(`Failed to exchange authorization code: ${errorDetails}`);
      }

      const data = JSON.parse(responseText) as OAuthTokenResponse;
      log.info('bing-ads-api', 'Successfully obtained new access and refresh tokens!');

      this.credentials.refreshToken = data.refresh_token || this.credentials.refreshToken;

      return data;
    } catch (error) {
      log.error('bing-ads-api', 'Error exchanging authorization code:', error);
      throw error;
    }
  }


  // ── Labels and campaigns ───────────────────────────────────────────────────

  /** Runs a call, turning a failure into `{ success: false, error }` as these methods always have. */
  private async labelResult<T>(method: string, run: () => Promise<T>): Promise<{ success: boolean; data?: T; error?: string }> {
    try {
      return { success: true, data: await run() };
    } catch (error) {
      log.error('Bing Ads API', `Error in ${method}:`, error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  /**
   * Returns every campaign carrying a `reporting_` label, with its labels and status.
   *
   * Unlike getCampaignPerformanceWithLabels, this reads campaign entities, so a campaign with
   * no impressions in any window is still returned. That distinction matters: from a
   * performance report, a long-paused label is indistinguishable from one that does not exist.
   *
   * Status is Bing's own string (Active, Paused, BudgetPaused, Suspended, Deleted) and is
   * deliberately not normalized here — callers decide what those mean.
   *
   * The API forces a label-first shape: list labels, resolve each label's campaigns (one
   * label id per request is an API limit), then fetch just those campaigns. A label or batch
   * that fails is skipped, so one bad call doesn't cost the whole account.
   */
  async getCampaignsWithLabels(accountId: string): Promise<{ success: boolean; data?: BingCampaignWithLabels[]; error?: string }> {
    return this.labelResult('getCampaignsWithLabels', async () => {
      const reportingLabels = (await getLabelsByIds(accountId)).filter((label) => label.Name.startsWith('reporting_'));
      log.info('Bing Ads API', `Account ${accountId}: ${reportingLabels.length} reporting labels`);

      const labelsByCampaignId = new Map<string, string[]>();
      for (const label of reportingLabels) {
        try {
          for (const { EntityId } of await getLabelAssociationsByLabelIds(accountId, 'Campaign', [label.Id])) {
            labelsByCampaignId.set(EntityId, [...(labelsByCampaignId.get(EntityId) ?? []), label.Name]);
          }
        } catch (error) {
          log.warn('Bing Ads API', `Account ${accountId}: skipped label ${label.Name}`, undefined, error);
        }
      }

      // GetCampaignsByAccountId would download every campaign in the account (7.5MB for the
      // largest) to read a handful of statuses. CampaignType must list every type: when omitted
      // the API returns Search campaigns only, silently dropping Shopping and Performance Max.
      const campaignIds = [...labelsByCampaignId.keys()];
      const campaigns: BingCampaignWithLabels[] = [];
      const fetchCampaigns = async (ids: string[]) => {
        for (const c of await getCampaignsByIds(accountId, ids, CAMPAIGN_TYPES)) {
          campaigns.push({ id: c.Id, name: c.Name, status: c.Status, labels: labelsByCampaignId.get(c.Id) ?? [] });
        }
      };
      for (let i = 0; i < campaignIds.length; i += 100) {
        const batch = campaignIds.slice(i, i + 100);
        try {
          await fetchCampaigns(batch);
        } catch {
          // One deleted or invalid campaign fails the whole batch, so fetch them one by one
          // and skip only the ones Microsoft rejects.
          for (const id of batch) {
            await fetchCampaigns([id]).catch((error) =>
              log.warn('Bing Ads API', `Account ${accountId}: skipped campaign ${id}`, undefined, error),
            );
          }
        }
      }

      log.info('Bing Ads API', `Account ${accountId}: ${campaigns.length} labelled campaigns resolved`);
      return campaigns;
    });
  }


















  /** Access token for the legacy SOAP callers; shares the REST client's cached, refreshed token. */
  public async refreshAccessToken(): Promise<string> {
    return getMicrosoftAdsAccessToken();
  }


  // ── Reports ────────────────────────────────────────────────────────────────
  // Each method builds a Microsoft ReportRequest and returns the report's CSV text,
  // starting at its column row ('' when the report has no rows).

  /** Runs a report for one account. With no dates, Microsoft's last seven days. */
  private report(
    accountId: string,
    type: string,
    columns: string[],
    aggregation: string,
    startDate?: string,
    endDate?: string,
  ): Promise<string> {
    const day = (date: string) => {
      const [Year, Month, Day] = date.split('-').map(Number);
      return { Day, Month, Year };
    };
    return runReportCsv({
      Type: type,
      Aggregation: aggregation,
      Columns: columns,
      Scope: { AccountIds: [accountId] },
      Time:
        startDate && endDate
          ? { CustomDateRangeStart: day(startDate), CustomDateRangeEnd: day(endDate) }
          : { PredefinedTime: 'LastSevenDays' },
    });
  }

  /** Runs a report, turning a failure into `{ success: false, error }` as these methods always have. */
  private async reportResult(method: string, run: () => Promise<string>): Promise<{ success: boolean; data?: string; error?: string }> {
    try {
      return { success: true, data: await run() };
    } catch (error) {
      log.error('BingAds', `Error in ${method}:`, error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error occurred' };
    }
  }

  /** Campaign performance with caller-chosen metrics and dimensions (dev-tools API tester). */
  async getPerformanceReport(
    accountId: string,
    startDate: string,
    endDate: string,
    metrics: string[],
    dimensions: string[],
  ): Promise<{ success: boolean; data?: string; error?: string }> {
    return this.reportResult('getPerformanceReport', () =>
      this.report(accountId, 'CampaignPerformanceReportRequest', [...dimensions, ...metrics], 'Daily', startDate, endDate),
    );
  }

  /** Campaign performance by day (or hour). Throws on failure, unlike its siblings. */
  public async getCampaignPerformance(
    accountId: string,
    startDate?: string,
    endDate?: string,
    aggregationLevel: 'Daily' | 'Hourly' = 'Daily',
  ) {
    const columns = ['TimePeriod', 'CampaignId', 'CampaignName', 'Impressions', 'Clicks', 'Spend', 'Conversions', 'Revenue'];
    if (aggregationLevel === 'Hourly') columns.push('HourOfDay');

    const data = await this.report(accountId, 'CampaignPerformanceReportRequest', columns, aggregationLevel, startDate, endDate);
    return {
      success: true,
      status: 200,
      data,
      accountId,
      dateRange: { start: startDate || 'Last 7 Days', end: endDate || '' },
    };
  }

















  /**
   * Get campaign performance data with labels, retrying transient failures.
   *
   * A report that fails is not retried by the shared client (it only retries HTTP-level
   * failures), so a single bad report used to cost a caller its Microsoft data outright —
   * on 2026-08-03 the reporting API rejected label-bearing requests for about three hours
   * and every consumer of this method silently lost Microsoft for the day.
   *
   * Retries are here rather than in each caller because this is a transport concern and
   * the callers are many. Note the cost on the failure path: a genuine outage now takes
   * the backoff (~6s) before reporting failure, which UI callers will feel as a slower
   * error. Callers must still handle a false return — retries reduce transient failures,
   * they do not eliminate them.
   */
  async getCampaignPerformanceWithLabels(
    accountId: string,
    startDate: string,
    endDate: string,
    aggregationLevel: 'Daily' | 'Hourly' = 'Daily',
    attempts = 3,
  ): Promise<{ success: boolean; data?: string; error?: string }> {
    const columns = ['TimePeriod', 'CampaignId', 'CampaignName', 'CampaignLabels', 'Impressions', 'Clicks', 'Spend', 'Conversions', 'Revenue'];
    let last: { success: boolean; data?: string; error?: string } = { success: false, error: 'no attempts made' };

    for (let attempt = 1; attempt <= attempts; attempt++) {
      last = await this.reportResult('getCampaignPerformanceWithLabels', () =>
        this.report(accountId, 'CampaignPerformanceReportRequest', columns, aggregationLevel, startDate, endDate),
      );
      if (last.success) return last;

      log.warn('BingAds', `Labels report attempt ${attempt}/${attempts} failed for account ${accountId}: ${last.error}`);
      if (attempt < attempts) await sleep(attempt * 2000); // 2s, then 4s
    }
    return last;
  }

  /**
   * Campaign performance including search impression share.
   *
   * Aggregation is pinned to Daily: Bing rejects impression-share columns when
   * Aggregation is Hourly, and SameDaySpendService calls the sibling label method
   * with 'Hourly'. Keeping this method's aggregation fixed keeps that constraint
   * local to the code that has it.
   */
  async getCampaignPerformanceWithImpressionShare(
    accountId: string,
    startDate: string,
    endDate: string,
  ): Promise<{ success: boolean; data?: string; error?: string }> {
    const columns = [
      'TimePeriod',
      'CampaignId',
      'CampaignName',
      'CampaignLabels',
      'Spend',
      'ImpressionSharePercent',
      'ImpressionLostToRankAggPercent',
      'ImpressionLostToBudgetPercent',
    ];
    return this.reportResult('getCampaignPerformanceWithImpressionShare', () =>
      this.report(accountId, 'CampaignPerformanceReportRequest', columns, 'Daily', startDate, endDate),
    );
  }

  /**
   * Product performance broken out by one or more of the shopping feed's own fields —
   * ProductType1..5, ProductCategory1..5, CustomLabel0..4, Brand.
   *
   * This is deliberately NOT getProductPerformance below, which reports the
   * ProductGroup bid-tree partition path — a product of how someone subdivided the
   * campaign, not of the feed. The columns here are the same feed values Google exposes
   * as segments.product_type_lN and friends, so the two platforms can be grouped
   * together.
   *
   * Daily aggregation with TimePeriod, because callers apply per-day conversion-lag
   * factors. Note that Microsoft returns the feed's original casing here while the
   * Google Ads API lowercases the same values.
   *
   * `dimensionColumns` is supplied by the caller and must come from a fixed allow-list —
   * it goes into the report request, so an unvalidated value would reach the Bing API
   * verbatim.
   */
  async getProductDimensionPerformance(
    accountId: string,
    startDate: string,
    endDate: string,
    dimensionColumns: string[],
  ): Promise<{ success: boolean; data?: string; error?: string }> {
    const columns = ['TimePeriod', ...dimensionColumns, 'Impressions', 'Clicks', 'Spend', 'Conversions', 'Revenue'];
    return this.reportResult('getProductDimensionPerformance', () =>
      this.report(accountId, 'ProductDimensionPerformanceReportRequest', columns, 'Daily', startDate, endDate),
    );
  }

  /** Performance by location (dev-tools API tester). */
  async getGeographicPerformance(
    accountId: string,
    startDate?: string,
    endDate?: string,
    geoType: 'city' | 'state' | 'metro' = 'city',
  ): Promise<{ success: boolean; data?: string; error?: string }> {
    const locationColumn = geoType === 'city' ? 'City' : geoType === 'state' ? 'State' : 'MetroArea';
    const columns = ['TimePeriod', 'CampaignName', locationColumn, 'LocationType', 'Impressions', 'Clicks', 'Spend', 'Conversions', 'Revenue'];
    return this.reportResult('getGeographicPerformance', () =>
      this.report(accountId, 'CampaignPerformanceReportRequest', columns, 'Daily', startDate, endDate),
    );
  }

  /** Each campaign's type (dev-tools API tester). */
  async getCampaignTypes(accountId: string, startDate?: string, endDate?: string): Promise<{ success: boolean; data?: string; error?: string }> {
    return this.reportResult('getCampaignTypes', () =>
      this.report(accountId, 'CampaignPerformanceReportRequest', ['CampaignId', 'CampaignName', 'CampaignType'], 'Summary', startDate, endDate),
    );
  }

  /** Performance by product group, the bid-tree partition (dev-tools API tester). */
  async getProductPerformance(accountId: string, startDate?: string, endDate?: string): Promise<{ success: boolean; data?: string; error?: string }> {
    const columns = ['TimePeriod', 'CampaignName', 'ProductGroup', 'Impressions', 'Clicks', 'Spend', 'Conversions', 'Revenue'];
    return this.reportResult('getProductPerformance', () =>
      this.report(accountId, 'ProductPartitionPerformanceReportRequest', columns, 'Daily', startDate, endDate),
    );
  }

















}
