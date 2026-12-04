// apps/server/src/modules/dev-tools/gsc-api/routes.ts
import express from 'express';
import { gscApiController } from './controller';



const router = express.Router();

// Read-only Google Search Console API endpoints
router.get('/sites', gscApiController.getSites);
router.get('/search-analytics', gscApiController.getSearchAnalytics);
router.post('/search-analytics', gscApiController.postSearchAnalytics);
router.get('/sitemaps', gscApiController.getSitemaps);
router.get('/url-inspection', gscApiController.getUrlInspection);
router.post('/url-inspection', gscApiController.postUrlInspection);

router.post('/marketing-dashboard', gscApiController.getMarketingDashboard);

export const gscApiRoutes = router;