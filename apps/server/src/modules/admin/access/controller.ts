// apps/server/src/modules/admin/access/controller.ts
import type { Request, Response } from 'express';
import type {
  AccessChangeEntry,
  InviteUserRequest,
  SaveRoleRequest,
  SetUserClientsRequest,
  SetUserPermissionsRequest,
  SetUserRolesRequest,
  UpdateAccountRequest,
} from '@argos/types';
import { log } from '../../../utils/log';
import { AccessRequestError, accessService } from './service';
import { roleService } from './roles';
import { listGrantableKeys } from './permissionStore';
import { fetchAccessChanges } from './changeLog';

function parseUserId(req: Request): number | null {
  const id = Number.parseInt(req.params.userId ?? '', 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function fail(res: Response, error: unknown, action: string): void {
  if (error instanceof AccessRequestError) {
    res.status(error.status).json({ success: false, error: error.message });
    return;
  }
  log.error('access', `Failed to ${action}`, undefined, error);
  res.status(500).json({ success: false, error: `Failed to ${action}` });
}

export const accessController = {
  async listUsers(_req: Request, res: Response): Promise<void> {
    try {
      res.json({ success: true, data: await accessService.listUsers() });
    } catch (error) {
      fail(res, error, 'load users');
    }
  },

  async inviteUser(req: Request, res: Response): Promise<void> {
    try {
      const user = await accessService.inviteUser(req.body as InviteUserRequest, Number(req.user!.id));
      log.info('access', 'User invited', { userId: user.id, by: req.user!.id });
      res.status(201).json({ success: true, data: user });
    } catch (error) {
      fail(res, error, 'invite user');
    }
  },

  async updateAccount(req: Request, res: Response): Promise<void> {
    const userId = parseUserId(req);
    if (userId === null) {
      res.status(400).json({ success: false, error: 'userId must be a positive number' });
      return;
    }
    try {
      const user = await accessService.updateAccount(userId, (req.body ?? {}) as UpdateAccountRequest, Number(req.user!.id));
      log.info('access', 'Account updated', { userId, by: req.user!.id, change: req.body });
      res.json({ success: true, data: user });
    } catch (error) {
      fail(res, error, 'update account');
    }
  },

  async setClients(req: Request, res: Response): Promise<void> {
    const userId = parseUserId(req);
    if (userId === null) {
      res.status(400).json({ success: false, error: 'userId must be a positive number' });
      return;
    }
    try {
      const user = await accessService.setClients(userId, (req.body ?? {}) as SetUserClientsRequest, Number(req.user!.id));
      log.info('access', 'Client list updated', { userId, by: req.user!.id, allClients: user.allClients, clients: user.clientIds.length });
      res.json({ success: true, data: user });
    } catch (error) {
      fail(res, error, 'update client access');
    }
  },

  async setDirectKeys(req: Request, res: Response): Promise<void> {
    const userId = parseUserId(req);
    if (userId === null) {
      res.status(400).json({ success: false, error: 'userId must be a positive number' });
      return;
    }
    try {
      const user = await accessService.setDirectKeys(userId, (req.body ?? {}) as SetUserPermissionsRequest, Number(req.user!.id));
      log.info('access', 'Direct permissions updated', { userId, by: req.user!.id, keys: user.directKeys });
      res.json({ success: true, data: user });
    } catch (error) {
      fail(res, error, 'update permissions');
    }
  },

  async setRoles(req: Request, res: Response): Promise<void> {
    const userId = parseUserId(req);
    if (userId === null) {
      res.status(400).json({ success: false, error: 'userId must be a positive number' });
      return;
    }
    try {
      const user = await accessService.setRoles(userId, (req.body ?? {}) as SetUserRolesRequest, Number(req.user!.id));
      log.info('access', 'Roles updated', { userId, by: req.user!.id, roleIds: user.roleIds });
      res.json({ success: true, data: user });
    } catch (error) {
      fail(res, error, 'update roles');
    }
  },

  async revokeSessions(req: Request, res: Response): Promise<void> {
    const userId = parseUserId(req);
    if (userId === null) {
      res.status(400).json({ success: false, error: 'userId must be a positive number' });
      return;
    }
    try {
      const revoked = await accessService.revokeSessions(userId, Number(req.user!.id));
      log.info('access', 'Sessions revoked', { userId, by: req.user!.id, revoked });
      res.json({ success: true, data: { revoked } });
    } catch (error) {
      fail(res, error, 'sign the user out');
    }
  },

  async listKeys(_req: Request, res: Response): Promise<void> {
    try {
      res.json({ success: true, data: await listGrantableKeys() });
    } catch (error) {
      fail(res, error, 'load permissions');
    }
  },

  async listRoles(_req: Request, res: Response): Promise<void> {
    try {
      res.json({ success: true, data: await roleService.listRoles() });
    } catch (error) {
      fail(res, error, 'load roles');
    }
  },

  async createRole(req: Request, res: Response): Promise<void> {
    try {
      const role = await roleService.createRole((req.body ?? {}) as SaveRoleRequest, Number(req.user!.id));
      log.info('access', 'Role created', { roleId: role.id, by: req.user!.id });
      res.status(201).json({ success: true, data: role });
    } catch (error) {
      fail(res, error, 'create role');
    }
  },

  async updateRole(req: Request, res: Response): Promise<void> {
    const roleId = Number.parseInt(req.params.roleId ?? '', 10);
    if (!Number.isInteger(roleId) || roleId <= 0) {
      res.status(400).json({ success: false, error: 'roleId must be a positive number' });
      return;
    }
    try {
      const role = await roleService.updateRole(roleId, (req.body ?? {}) as SaveRoleRequest, Number(req.user!.id));
      log.info('access', 'Role updated', { roleId, by: req.user!.id });
      res.json({ success: true, data: role });
    } catch (error) {
      fail(res, error, 'update role');
    }
  },

  async deleteRole(req: Request, res: Response): Promise<void> {
    const roleId = Number.parseInt(req.params.roleId ?? '', 10);
    if (!Number.isInteger(roleId) || roleId <= 0) {
      res.status(400).json({ success: false, error: 'roleId must be a positive number' });
      return;
    }
    try {
      await roleService.deleteRole(roleId, Number(req.user!.id));
      log.info('access', 'Role deleted', { roleId, by: req.user!.id });
      res.json({ success: true });
    } catch (error) {
      fail(res, error, 'delete role');
    }
  },

  /** Recent access changes, newest 300 by default; ?userId= or ?roleId= narrows to one subject. */
  async listChanges(req: Request, res: Response): Promise<void> {
    const toId = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined);
    try {
      const rows = await fetchAccessChanges({ userId: toId(req.query.userId), roleId: toId(req.query.roleId), limit: 300 });
      const data: AccessChangeEntry[] = rows.reverse().map((r) => ({ ...r, occurredAtUtc: r.occurredAtUtc.toISOString() }));
      res.json({ success: true, data });
    } catch (error) {
      fail(res, error, 'load the change history');
    }
  },
};
