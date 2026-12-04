// apps/server/src/routes/index.ts
import express, { Router } from 'express';
import { checkModulePermission } from '../modules/admin/modulePermissions/middleware';
import { requireAnyAccount, requireAuth } from '../middleware/requireAuth';
import { requireAuthUnlessPublic } from '../middleware/routePolicy';
import { accountStatusRoutes } from '../modules/admin/accountStatus/routes';
import { permissionRoutes } from '../modules/admin/modulePermissions/routes';
import { monitoringRoutes } from '../modules/admin/monitoring/routes';
import { accessRoutes } from '../modules/admin/access/routes';
import { moduleManagerRoutes } from '../modules/admin/moduleManager/routes';
import { usageRoutes } from '../modules/admin/usage/routes';

import { moduleService } from '../services/moduleService';
import { seoRoutes } from '../modules/seo/routes';

import { semRoutes } from '../modules/sem/routes';
import { productDataRoutes } from '../modules/product-data/routes';
import { clientsRoutes } from '../modules/clients/routes';
import { timeRoutes } from '../modules/time/routes';
import { benefitsRoutes } from '../modules/benefits/routes';
import { timeController } from '../modules/time/controller';
import { sharedRoutes } from '../modules/shared/routes';
import { filtersRoutes } from '../modules/shared/filters/routes';
import { jobsRouter } from '../jobs';
import { alertsRouter } from '../jobs/alerts';
import { devToolsRoutes } from '../modules/dev-tools/routes';
import { webhookRoutes } from './webhookRoutes';

import { shopifyPublicRoutes } from '../modules/dev-tools/test-api-calls/shopify-api/publicRoutes';
import { clientManagementRoutes } from '../modules/argos-v3/client-management/routes';
import { reportsApiRoutes } from '../modules/reports/routes';
import { checkManagementRoutes } from '../modules/checks/manager/routes';
import { issueAnalysisRoutes } from '../modules/dev-tools/issue-analysis/routes';
import { issueCenterRoutes } from '../modules/issue-center/routes';
import { log } from '../utils/log';

moduleService.initialize().catch(error => {
  log.error('routes', 'Failed to initialize module service:', error);
});

const router: Router = express.Router();

// Deny by default: no signed-in user → 401, unless the route is in PUBLIC_ROUTES.
router.use(requireAuthUnlessPublic);

/**
 * PUBLIC ROUTES (listed in PUBLIC_ROUTES)
 */
router.use('/shopify', shopifyPublicRoutes);


router.use(moduleManagerRoutes);

// Auth check for user profile
router.get('/user', (req, res) => {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ success: false, error: 'Not authenticated' });
  }
  return res.json({ success: true, data: req.user });
});

// Admin and Permissions
router.use('/permissions', permissionRoutes);
router.use(
  '/admin',
  checkModulePermission('admin', 'access'),
  accountStatusRoutes,
  monitoringRoutes,
  moduleManagerRoutes,
  accessRoutes,
);

// Usage tracking. Mounted outside the `/admin` block on purpose: the ingest
// route has to accept every signed-in person, because everyone generates the
// data, while the screens that read it back are admin-only. The router applies
// that split per route rather than at the mount.
router.use('/usage', usageRoutes);

// Protected Module Routes
router.use('/sem', checkModulePermission('sem', 'access'), semRoutes);
router.use('/product-data', checkModulePermission('product-data', 'access'), productDataRoutes);

router.use('/seo', checkModulePermission('seo', 'access'), seoRoutes);
router.use('/clients', checkModulePermission('clients', 'access'), clientsRoutes);
// Registered BEFORE the permission-gated `/time` mount below, and
// deliberately outside it. Google's redirect back from consent is a
// cross-site top-level navigation, and the session cookie is SameSite=Strict
// in production, so this request arrives with NO session — a permission check
// here could only ever fail. It therefore touches no session and serves a
// page that completes the connection with a same-site call, where the cookie
// IS sent. See `calendarCallback` in the time controller.
router.get('/time/calendar/callback', timeController.calendarCallback);
router.use('/time', checkModulePermission('time', 'access'), timeRoutes);
// Benefits accrual. Gated on the TIME module's permission, not one of its own:
// the Benefits section lives inside Time Tracking and edits data on
// time_profile, and the benefits module has no `module` row yet. Registering
// it is part of the deferred permission work (PR-15), and this line is what
// changes then.
router.use('/benefits', checkModulePermission('time', 'access'), benefitsRoutes);
//router.use('/client-manager-v2', checkModulePermission('admin', 'access'), clientManagerV2Routes);
// The shared client/website pickers serve every account; the list is cut to
// the caller's clients and per-client lookups run requireClientScope.
router.use('/shared/filters', requireAnyAccount, filtersRoutes);
router.use('/shared', requireAuth, sharedRoutes);
// Client Management is a client feature, not an administrative one. It is
// gated on the clients module so that admin-module access is not required for
// everyday client work.
router.use('/argos-v3', checkModulePermission('clients', 'access'), clientManagementRoutes);
router.use('/webhooks', webhookRoutes);
router.use('/reports', reportsApiRoutes);

// External Services
router.use('/jobs', jobsRouter);
router.use('/alerts', checkModulePermission('alerts', 'access'), alertsRouter);
router.use('/dev-tools', devToolsRoutes);
// Checks platform controls (stop/start, delivery, schedule, run, per-client config) — shown in
// Issue Center to its admins only. Mounted before '/issue-center' so the admin gate applies.
router.use('/issue-center/manage', checkModulePermission('issue-center', 'admin'), checkManagementRoutes);
// Issue Analysis (AI research), rendered on Issue Center's issue detail page.
router.use(
  '/issue-center/issue-analysis',
  checkModulePermission('issue-center', 'access'),
  issueAnalysisRoutes,
);
router.use('/issue-center', checkModulePermission('issue-center', 'access'), issueCenterRoutes);

export default router;