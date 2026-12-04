// apps/server/src/modules/admin/modulePermissions/routes.ts
import express, { Router } from 'express';
import type { ModulePermission } from '@argos/types';
import { permissionService } from './service';
import { log } from '../../../utils/log';
import { requireAnyAccount, requireAuth } from '../../../middleware/requireAuth';
import { checkModulePermission } from './middleware';
import { getPermissionKeys } from '../access/permissionStore';

const router: Router = express.Router();

/**
 * This router is mounted WITHOUT a module-permission guard, because
 * /my-permissions and /modules must stay reachable by every signed-in user —
 * the client calls them to discover what it is allowed to render.
 *
 * Reading or changing other people's access (/users, /update below, and the
 * Permission Manager's API in modules/admin/access) needs admin rights on the
 * admin module.
 */

/** Callers may only ever read their own permissions here. */
router.get('/my-permissions', requireAnyAccount, async (req, res) => {
  try {
    const permissions = await permissionService.getUserModulePermissions(req.user!.id);
    const permissionsObject = Object.fromEntries(permissions);

    return res.json({ success: true, data: permissionsObject });
  } catch (error) {
    log.error('modulePermissions', 'Error fetching permissions:', error);

    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

/**
 * The caller's own permission keys (module-wide and catalogue keys), after the
 * external-user rule. The client uses them for screens finer than a module.
 */
router.get('/my-keys', requireAnyAccount, async (req, res) => {
  try {
    const keys = await getPermissionKeys(Number(req.user!.id));
    return res.json({ success: true, data: [...keys].sort() });
  } catch (error) {
    log.error('modulePermissions', 'Error fetching permission keys:', error);
    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

/** The module list drives navigation for every user, so access-level only. */
router.get('/modules', requireAnyAccount, async (req, res) => {
  try {
    const modules = await permissionService.getModules();

    return res.json({ success: true, data: modules });
  } catch (error) {
    log.error('modulePermissions', 'Error fetching modules:', error);

    return res.status(500).json({ success: false, error: 'Failed to fetch modules' });
  }
});

const manageUsers = checkModulePermission('admin', 'admin');

/** Every user's access/admin per module, for the module permissions screen. */
router.get('/users', requireAuth, manageUsers, async (req, res) => {
  try {
    return res.json({ success: true, data: await permissionService.getUsers() });
  } catch (error) {
    log.error('modulePermissions', 'Error in /users route:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch user permissions' });
  }
});

const isUpdate = (value: unknown): value is ModulePermission => {
  const v = value as Record<string, unknown>;
  return (
    typeof v === 'object' && v !== null &&
    Number.isInteger(v.userId) && Number.isInteger(v.moduleId) &&
    typeof v.access === 'boolean' && typeof v.admin === 'boolean'
  );
};

/** Grants and revokes module access/admin for any user, the caller included. */
router.post('/update', requireAuth, manageUsers, async (req, res) => {
  const { permissions } = req.body ?? {};
  if (!Array.isArray(permissions) || permissions.length === 0 || !permissions.every(isUpdate)) {
    return res.status(400).json({
      success: false,
      error: 'permissions must be a non-empty list of { userId, moduleId, access, admin }',
    });
  }
  try {
    await permissionService.updatePermissions(permissions, Number(req.user!.id));
    log.info('modulePermissions', `user ${req.user!.id} updated ${permissions.length} permission row(s)`);
    return res.json({ success: true });
  } catch (error) {
    log.error('modulePermissions', 'Error updating permissions:', error);
    return res.status(500).json({ success: false, error: 'Failed to update permissions' });
  }
});

export const permissionRoutes: Router = router;
