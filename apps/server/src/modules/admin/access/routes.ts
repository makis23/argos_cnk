// apps/server/src/modules/admin/access/routes.ts
//
// The Permission Manager's API: accounts (invite, disable, expiry, sign-out),
// client lists, roles, direct grants and the change history. Same gate as the
// Permission Manager: admin rights on the admin module.

import express, { Router } from 'express';
import { checkModulePermission } from '../modulePermissions/middleware';
import { accessController } from './controller';

const router: Router = express.Router();
const manageUsers = checkModulePermission('admin', 'admin');

router.get('/access/users', manageUsers, accessController.listUsers);
router.post('/access/users', manageUsers, accessController.inviteUser);
router.patch('/access/users/:userId', manageUsers, accessController.updateAccount);
router.put('/access/users/:userId/clients', manageUsers, accessController.setClients);
router.put('/access/users/:userId/permissions', manageUsers, accessController.setDirectKeys);
router.put('/access/users/:userId/roles', manageUsers, accessController.setRoles);
router.post('/access/users/:userId/revoke-sessions', manageUsers, accessController.revokeSessions);

router.get('/access/keys', manageUsers, accessController.listKeys);
router.get('/access/roles', manageUsers, accessController.listRoles);
router.post('/access/roles', manageUsers, accessController.createRole);
router.put('/access/roles/:roleId', manageUsers, accessController.updateRole);
router.delete('/access/roles/:roleId', manageUsers, accessController.deleteRole);
router.get('/access/changes', manageUsers, accessController.listChanges);

export const accessRoutes: Router = router;
