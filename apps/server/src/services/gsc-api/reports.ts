// apps/server/src/services/gsc-api/reports.ts
import { argosPool } from '../../config/database';
import { RowDataPacket } from 'mysql2/promise';
import { log } from '../../utils/log';
import { GscApiError, gscRequest } from '.';

interface GscApiParams {
  clientId: string;
  websiteId: string;
  startDate?: string;
  endDate?: string;
  dimensions?: string[];
  inspectionUrl?: string;
  [key: string]: any;
}

interface GscApiResponse {
  success: boolean;
  data: any;
  error?: {
    message: string;
    status?: number;
    details?: any;
  };
  meta?: {
    endpoint: string;
    method: string;
    parameters: any;
    timestamp: string;
    status?: number;
    statusText?: string;
  };
}

class GscApiService {
  getPerformanceData(arg0: { websiteId: string; startDate: string; endDate: string; }): any {
    throw new Error('Method not implemented.');
  }

  private async makeGscRequest(
    endpoint: string,
    method: 'GET' | 'POST' = 'GET',
    data?: any,
    api: 'webmasters' | 'inspection' = 'webmasters',
  ): Promise<GscApiResponse> {
    const meta = { endpoint, method, parameters: data || {}, timestamp: new Date().toISOString() };
    try {
      const result = await gscRequest<any>(api, endpoint, { method, body: data });
      return { success: true, data: result, meta };
    } catch (error) {
      log.error('test-api-calls', `GSC API Error (${method} ${endpoint}):`, error);
      if (error instanceof GscApiError) {
        return {
          success: false,
          data: null,
          error: { message: `GSC API Error: ${error.message}`, status: error.status, details: error.details },
          meta,
        };
      }
      throw error;
    }
  }

  // --- MAIN CHANGE: Strictly look up GSC URL from the new table ---
  private async getGscUrlForSite(siteId: string): Promise<string> {
    try {
      const [rows] = await argosPool.query<RowDataPacket[]>(
        'SELECT gsc_url FROM google_search_accounts WHERE site_id = ?',
        [siteId]
      );
      
      const row = rows[0];
      
      if (!row || !row.gsc_url) {
        // Fail strictly if no mapping exists
        throw new Error(`No GSC configuration found in 'google_search_accounts' for site ID: ${siteId}`);
      }
      
      return row.gsc_url;

    } catch (error) {
      log.error('GscApiService', `Error fetching GSC config for site ${siteId}:`, error);
      throw error;
    }
  }

  async postSearchAnalytics(params: GscApiParams): Promise<GscApiResponse> {
    try {
      // 1. Get the strict URL
      const siteUrl = await this.getGscUrlForSite(params.websiteId);
      log.info('GscApiService', `Found GSC URL: ${siteUrl}`);

      // 2. Build Request
      const encodedSiteUrl = encodeURIComponent(siteUrl);
      const endpoint = `/sites/${encodedSiteUrl}/searchAnalytics/query`;
      
      const requestBody = {
        startDate: params.startDate || this.getDefaultStartDate(),
        endDate: params.endDate || this.getDefaultEndDate(),
        dimensions: params.dimensions || ['query'],
        rowLimit: params.rowLimit || 1000,
        startRow: params.startRow || 0,
        ...(params.searchType && { searchType: params.searchType }),
        ...(params.dimensionFilterGroups && { dimensionFilterGroups: params.dimensionFilterGroups })
      };

      // 3. Execute
      return await this.makeGscRequest(endpoint, 'POST', requestBody);

    } catch (error) {
      // If the lookup failed, return that error clearly
      return {
        success: false,
        data: null,
        error: {
          message: error instanceof Error ? error.message : 'Failed to retrieve GSC configuration'
        }
      };
    }
  }

  // Used for list/discovery, returns all sites on the account
  async getSites(): Promise<GscApiResponse> {
    const endpoint = `/sites`;
    return await this.makeGscRequest(endpoint, 'GET');
  }

  async getSearchAnalytics(params: GscApiParams): Promise<GscApiResponse> {
    try {
      const siteUrl = await this.getGscUrlForSite(params.websiteId);
      log.info('GscApiService', `Found GSC URL: ${siteUrl}`);

      const encodedSiteUrl = encodeURIComponent(siteUrl);
      const endpoint = `/sites/${encodedSiteUrl}/searchAnalytics/query`;
      const requestBody = this.buildSearchAnalyticsBody(params);
      
      return await this.makeGscRequest(endpoint, 'POST', requestBody);

    } catch (error) {
      return {
        success: false,
        data: null,
        error: {
          message: error instanceof Error ? error.message : 'Failed to retrieve GSC configuration'
        }
      };
    }
  }

  async getSitemaps(params: GscApiParams): Promise<GscApiResponse> {
    try {
      const siteUrl = await this.getGscUrlForSite(params.websiteId);
      log.info('GscApiService', `Found GSC URL: ${siteUrl}`);

      const encodedSiteUrl = encodeURIComponent(siteUrl);
      const endpoint = `/sites/${encodedSiteUrl}/sitemaps`;
      
      return await this.makeGscRequest(endpoint, 'GET');

    } catch (error) {
      return {
        success: false,
        data: null,
        error: {
          message: error instanceof Error ? error.message : 'Failed to retrieve GSC configuration'
        }
      };
    }
  }

  async getUrlInspection(params: GscApiParams): Promise<GscApiResponse> {
    if (!params.inspectionUrl) {
      return { success: false, data: null, error: { message: 'inspectionUrl is required' } };
    }

    try {
      const siteUrl = await this.getGscUrlForSite(params.websiteId);
      log.info('GscApiService', `Found GSC URL: ${siteUrl}`);

      const endpoint = '/urlInspection/index:inspect';
      const requestBody = this.buildUrlInspectionBody(params, siteUrl);
      
      return await this.makeGscRequest(endpoint, 'POST', requestBody, 'inspection');

    } catch (error) {
       return {
        success: false,
        data: null,
        error: {
          message: error instanceof Error ? error.message : 'Failed to retrieve GSC configuration'
        }
      };
    }
  }
  
  private buildSearchAnalyticsBody(params: GscApiParams): any {
    return {
      startDate: params.startDate || this.getDefaultStartDate(),
      endDate: params.endDate || this.getDefaultEndDate(),
      dimensions: params.dimensions || ['query'],
      rowLimit: params.rowLimit || 1000,
      startRow: params.startRow || 0,
      ...(params.searchType && { searchType: params.searchType }),
      ...(params.dimensionFilterGroups && { dimensionFilterGroups: params.dimensionFilterGroups })
    };
  }

  private buildUrlInspectionBody(params: GscApiParams, siteUrl: string): any {
      return {
          inspectionUrl: params.inspectionUrl,
          siteUrl: siteUrl,
          languageCode: params.languageCode || 'en-US'
      };
  }

  private getDefaultStartDate(): string {
    const date = new Date();
    date.setDate(date.getDate() - 90);
    return date.toISOString().split('T')[0] || '';
  }

  private getDefaultEndDate(): string {
    const date = new Date();
    date.setDate(date.getDate() - 1);
    return date.toISOString().split('T')[0] || '';
  }






  async getMarketingDashboardData(params: GscApiParams): Promise<{
    success: boolean;
    data?: {
      impressions: number;
      clicks: number;
      avgPosition: number;
      comparisonImpressions?: number;
      comparisonClicks?: number;
      comparisonAvgPosition?: number;
    };
    error?: {
      message: string;
      status?: number;
    };
  }> {
    try {
      const siteUrl = await this.getGscUrlForSite(params.websiteId);
      log.info('GscApiService', `Marketing Dashboard - Found GSC URL: ${siteUrl}`);
  
      const encodedSiteUrl = encodeURIComponent(siteUrl);
      const endpoint = `/sites/${encodedSiteUrl}/searchAnalytics/query`;
  
      // Calculate comparison dates
      const start = new Date(params.startDate!);
      const end = new Date(params.endDate!);
      const daysDiff = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
      
      let comparisonStartDate: string;
      let comparisonEndDate: string;
      const comparison = params.comparison || 'year';
  
      switch (comparison) {
        case 'year':
          comparisonStartDate = new Date(start.getFullYear() - 1, start.getMonth(), start.getDate()).toISOString().split('T')[0]!;
          comparisonEndDate = new Date(end.getFullYear() - 1, end.getMonth(), end.getDate()).toISOString().split('T')[0]!;
          break;
        case 'month':
          comparisonStartDate = new Date(start.getFullYear(), start.getMonth() - 1, start.getDate()).toISOString().split('T')[0]!;
          comparisonEndDate = new Date(end.getFullYear(), end.getMonth() - 1, end.getDate()).toISOString().split('T')[0]!;
          break;
        case 'week':
          comparisonStartDate = new Date(start.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]!;
          comparisonEndDate = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]!;
          break;
        case 'prev_period':
          comparisonStartDate = new Date(start.getTime() - (daysDiff + 1) * 24 * 60 * 60 * 1000).toISOString().split('T')[0]!;
          comparisonEndDate = new Date(start.getTime() - 24 * 60 * 60 * 1000).toISOString().split('T')[0]!;
          break;
        default:
          comparisonStartDate = new Date(start.getFullYear() - 1, start.getMonth(), start.getDate()).toISOString().split('T')[0]!;
          comparisonEndDate = new Date(end.getFullYear() - 1, end.getMonth(), end.getDate()).toISOString().split('T')[0]!;
      }
  
      // Fetch current period data
      const currentRequestBody = {
        startDate: params.startDate,
        endDate: params.endDate,
        dimensions: [],
        rowLimit: 1
      };
  
      const currentResult = await this.makeGscRequest(endpoint, 'POST', currentRequestBody);
      
      // Fetch comparison period data
      const comparisonRequestBody = {
        startDate: comparisonStartDate,
        endDate: comparisonEndDate,
        dimensions: [],
        rowLimit: 1
      };
  
      const comparisonResult = await this.makeGscRequest(endpoint, 'POST', comparisonRequestBody);
  
      // Process current period
      let impressions = 0;
      let clicks = 0;
      let avgPosition = 0;
  
      if (currentResult.success && currentResult.data?.rows && currentResult.data.rows.length > 0) {
        const row = currentResult.data.rows[0];
        impressions = row.impressions || 0;
        clicks = row.clicks || 0;
        avgPosition = row.position || 0;
      }
  
      // Process comparison period
      let comparisonImpressions = 0;
      let comparisonClicks = 0;
      let comparisonAvgPosition = 0;
  
      if (comparisonResult.success && comparisonResult.data?.rows && comparisonResult.data.rows.length > 0) {
        const row = comparisonResult.data.rows[0];
        comparisonImpressions = row.impressions || 0;
        comparisonClicks = row.clicks || 0;
        comparisonAvgPosition = row.position || 0;
      }
  
      log.info('GscApiService', `Marketing Dashboard - Current: Impressions=${impressions}, Clicks=${clicks}, AvgPos=${avgPosition.toFixed(2)}`);
      log.info('GscApiService', `Marketing Dashboard - Comparison: Impressions=${comparisonImpressions}, Clicks=${comparisonClicks}, AvgPos=${comparisonAvgPosition.toFixed(2)}`);
  
      return {
        success: true,
        data: {
          impressions,
          clicks,
          avgPosition,
          comparisonImpressions,
          comparisonClicks,
          comparisonAvgPosition
        }
      };
  
    } catch (error) {
      log.error('GscApiService', 'Error in getMarketingDashboardData:', error);
      return {
        success: false,
        error: {
          message: error instanceof Error ? error.message : 'Failed to retrieve GSC marketing dashboard data'
        }
      };
    }
  }
  
  
  
  
  
  
  













}

export const gscApiService = new GscApiService();