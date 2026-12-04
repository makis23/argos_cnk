// apps/server/src/modules/dev-tools/routes.ts
import express from 'express';

import { bingAdsRoutes } from './bing-ads-api/routes';
import { emailSenderRoutes } from './email-sender/routes';
import { awrApiRoutes } from './test-api-calls/awr-api/routes';
import { gscApiRoutes } from './test-api-calls/gsc-api/routes';
import { ga4ApiRoutes } from './test-api-calls/ga4-api/routes';
import { categoryPerformanceRoutes } from './category-performance/routes';
import { conversionLagRoutes } from './conversion-lag/routes';
import { performanceOverviewRoutes } from './performance-overview/routes';
import { organicRevenueDriversRoutes } from './organic-revenue-drivers/routes';
import { engagementReportingRoutes } from './engagement-reporting/routes';
import { googleAdsApiRoutes } from './test-api-calls/google-ads-api/routes';
import { bingAdsTestApiRoutes } from './test-api-calls/bing-ads-api/routes';
import { googleAdsChangeHistoryRoutes } from './test-api-calls/google-ads-change-history/routes';
import { slackTreasureHuntRoutes } from './test-api-calls/slack-treasure-hunt/routes';
import { searchTermGraderRoutes } from './search-term-grader/routes';
import { abTestingRoutes } from './ab-testing/routes';
import { mondayApiRoutes } from './test-api-calls/monday-api/routes';
import { confluenceApiRoutes } from './test-api-calls/confluence-api/routes';
import { hubspotApiRoutes } from './test-api-calls/hubspot-api/routes';
import { metaApiRoutes } from './test-api-calls/meta-api/routes';
import { webhookRoutes } from './engagement-reporting/webhookRoutes';
import { shopifyApiRoutes } from './test-api-calls/shopify-api/routes';
import { gmcApiRoutes } from './test-api-calls/gmc-api/routes';
import { apiVersionsRoutes } from './test-api-calls/api-versions/routes';
import { feedDataToolRoutes } from './feed-data-tool/routes';
import { revenueSynthesisRoutes } from './revenue-synthesis/routes';
import { checkModulePermission } from '../admin/modulePermissions/middleware';

const router = express.Router();

router.use('/conversion-lag', checkModulePermission('sem', 'access'), conversionLagRoutes);

router.use('/bing-ads', bingAdsRoutes);
router.use('/email', emailSenderRoutes);
router.use('/awr', checkModulePermission('dev-tools', 'access'), awrApiRoutes);
router.use('/gsc', checkModulePermission('dev-tools', 'access'), gscApiRoutes);
router.use('/ga4', ga4ApiRoutes);
router.use('/category-performance', categoryPerformanceRoutes);
router.use('/performance-overview', performanceOverviewRoutes);
router.use('/google-ads', googleAdsApiRoutes);
router.use('/bing-ads', checkModulePermission('dev-tools', 'access'), bingAdsTestApiRoutes);
router.use('/google-ads', googleAdsChangeHistoryRoutes);
router.use('/slack', slackTreasureHuntRoutes);
router.use('/monday', mondayApiRoutes);
router.use('/shopify', shopifyApiRoutes);
router.use('/feed-data-tool', feedDataToolRoutes);
router.use('/search-term-grader', checkModulePermission('sem', 'access'), searchTermGraderRoutes);
router.use('/', organicRevenueDriversRoutes);
router.use('/revenue-synthesis', checkModulePermission('dev-tools', 'access'), revenueSynthesisRoutes);
router.use('/engagement-reporting', engagementReportingRoutes);
router.use('/webhooks', webhookRoutes);
router.use('/meta', metaApiRoutes);
router.use('/confluence', confluenceApiRoutes);
router.use('/hubspot', hubspotApiRoutes);
router.use('/gmc', checkModulePermission('dev-tools', 'access'), gmcApiRoutes);
router.use('/api-versions', checkModulePermission('dev-tools', 'access'), apiVersionsRoutes);
// A/B Testing's UI lives in the Testing module, so its API is gated on that module.
router.use('/ab-testing', checkModulePermission('testing', 'access'), abTestingRoutes);
export const devToolsRoutes = router;
