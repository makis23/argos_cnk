// apps/server/src/modules/admin/modulePermissions/service.ts
//
// The module-level view of permissions (access / admin per module) that
// checkModulePermission, /my-permissions and the time/benefits capabilities
// use. It is derived from permission keys (`<slug>.access`, `<slug>.admin`) in
// access/permissionStore; module_user_rel is no longer used. The module
// permissions screen reads and writes it here; changes are direct grants,
// logged like any other (access_change_log).

import { argosPool } from '../../../config/database';
import { ModuleData, ModulePermission, UserPermissionData } from '@argos/types';
import { RowDataPacket } from 'mysql2/promise';
import { log } from '../../../utils/log';
import { EFFECTIVE_PERMISSIONS_SQL, getPermissionKeys, moduleKey, setDirectGrants } from '../access/permissionStore';

interface ModuleRow extends RowDataPacket {
  id: number;
  slug: string;
}

export class PermissionService {
  async getModules(): Promise<ModuleData[]> {
    try {
      const [modules] = await argosPool.query(`
        SELECT
          id,
          name,
          slug,
          color_dark_primary as colorDarkPrimary,
          color_dark_secondary as colorDarkSecondary,
          color_light_primary as colorLightPrimary,
          color_light_secondary as colorLightSecondary
        FROM module
        ORDER BY name ASC
      `);

      return modules as ModuleData[];
    } catch (error) {
      log.error('modulePermissions', 'Error fetching modules:', error);
      throw error;
    }
  }

  /** Module id → access/admin for one user. Modules they hold nothing on are absent. */
  async getUserModulePermissions(userId: string): Promise<Map<number, { access: boolean; admin: boolean }>> {
    const [[modules], keys] = await Promise.all([
      argosPool.execute<ModuleRow[]>('SELECT id, slug FROM module'),
      getPermissionKeys(Number(userId)),
    ]);
    const map = new Map<number, { access: boolean; admin: boolean }>();
    for (const m of modules) {
      const access = keys.has(moduleKey(m.slug, 'access'));
      const admin = keys.has(moduleKey(m.slug, 'admin'));
      if (access || admin) map.set(m.id, { access, admin });
    }
    return map;
  }

  /** Every user with their access/admin per module id, for the module permissions screen. */
  async getUsers(): Promise<UserPermissionData[]> {
    const [[users], [modules], [held]] = await Promise.all([
      argosPool.execute<RowDataPacket[]>(
        'SELECT id, email, name, profile_picture FROM user ORDER BY name ASC, email ASC',
      ),
      argosPool.execute<ModuleRow[]>('SELECT id, slug FROM module'),
      argosPool.execute<RowDataPacket[]>(`SELECT user_id, permission_key FROM ${EFFECTIVE_PERMISSIONS_SQL} ep`),
    ]);
    const keysByUser = new Map<number, Set<string>>();
    for (const row of held) {
      const userId = Number(row.user_id);
      if (!keysByUser.has(userId)) keysByUser.set(userId, new Set());
      keysByUser.get(userId)!.add(String(row.permission_key));
    }
    return users.map((user): UserPermissionData => {
      const keys = keysByUser.get(Number(user.id)) ?? new Set<string>();
      const modulePermissions: UserPermissionData['modulePermissions'] = {};
      for (const m of modules) {
        const access = keys.has(moduleKey(m.slug, 'access'));
        const admin = keys.has(moduleKey(m.slug, 'admin'));
        if (access || admin) modulePermissions[m.id] = { access, admin };
      }
      return {
        id: Number(user.id),
        email: String(user.email),
        name: user.name ? String(user.name) : '',
        profilePicture: user.profile_picture ? String(user.profile_picture) : undefined,
        modulePermissions,
      };
    });
  }

  /** Set module access/admin from the screen: each flag becomes a grant or revoke of the module key. */
  async updatePermissions(updates: ModulePermission[], changedBy: number): Promise<void> {
    const connection = await argosPool.getConnection();
    try {
      await connection.beginTransaction();
      const [modules] = await connection.execute<ModuleRow[]>('SELECT id, slug FROM module');
      const slugById = new Map(modules.map((m) => [Number(m.id), String(m.slug)]));
      for (const update of updates) {
        const slug = slugById.get(update.moduleId);
        if (!slug) throw new Error(`Unknown module ${update.moduleId}`);
        await setDirectGrants(
          connection,
          update.userId,
          [
            { key: moduleKey(slug, 'access'), granted: update.access },
            { key: moduleKey(slug, 'admin'), granted: update.admin },
          ],
          changedBy,
          'permission_manager',
        );
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      log.error('modulePermissions', 'Error updating permissions:', error);
      throw error;
    } finally {
      connection.release();
    }
  }
}

export const permissionService = new PermissionService();
