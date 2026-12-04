// apps/server/src/modules/admin/access/roles.ts
//
// Roles: named, ready-made sets of permission keys. A user's access is their
// roles plus any keys granted to them directly. A role open to client users
// (assignable_to 'any') may only contain external-safe keys, so giving it to a
// client can never hand them a whole module.

import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { AccessRole, RoleAssignableTo, SaveRoleRequest } from '@argos/types';
import { isExternalSafe } from '@argos/types';
import { argosPool } from '../../../config/database';
import { parseUtcDateTime } from '../usage/services/dates';
import { recordAccessChange } from './changeLog';
import { listGrantableKeys } from './permissionStore';
import { AccessRequestError } from './service';

async function inTransaction<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await argosPool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/** Checks a save request and returns it cleaned up. */
async function validate(input: SaveRoleRequest): Promise<{ name: string; description: string | null; assignableTo: RoleAssignableTo; keys: string[] }> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 80) throw new AccessRequestError(400, 'A role needs a name of up to 80 characters');
  const description = typeof input.description === 'string' && input.description.trim() ? input.description.trim() : null;
  if (description && description.length > 255) throw new AccessRequestError(400, 'The description is limited to 255 characters');
  if (input.assignableTo !== 'internal' && input.assignableTo !== 'any') {
    throw new AccessRequestError(400, "assignableTo must be 'internal' or 'any'");
  }
  if (!Array.isArray(input.keys) || input.keys.some((k) => typeof k !== 'string')) {
    throw new AccessRequestError(400, 'keys must be a list of permission keys');
  }
  const keys = [...new Set(input.keys)];
  const grantable = new Set((await listGrantableKeys()).map((k) => k.key));
  const unknown = keys.filter((k) => !grantable.has(k));
  if (unknown.length > 0) throw new AccessRequestError(400, `Unknown permission key(s): ${unknown.join(', ')}`);
  if (input.assignableTo === 'any') {
    const unsafe = keys.filter((k) => !isExternalSafe(k));
    if (unsafe.length > 0) {
      throw new AccessRequestError(400, `A role for client users can only hold client-safe keys; remove: ${unsafe.join(', ')}`);
    }
  }
  return { name, description, assignableTo: input.assignableTo, keys };
}

/** A name clash is the only expected insert failure; say so plainly. */
function rethrowDuplicate(error: unknown): never {
  if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
    throw new AccessRequestError(409, 'A role with this name already exists');
  }
  throw error;
}

export const roleService = {
  async listRoles(): Promise<AccessRole[]> {
    const [roles] = await argosPool.execute<RowDataPacket[]>(
      `SELECT id, name, description, assignable_to, CAST(updated_at AS CHAR) AS updated_at FROM access_role ORDER BY name`,
    );
    const [keys] = await argosPool.execute<RowDataPacket[]>(
      'SELECT role_id, permission_key FROM access_role_permission ORDER BY permission_key',
    );
    const [members] = await argosPool.execute<RowDataPacket[]>('SELECT role_id, user_id FROM user_access_role ORDER BY user_id');
    return roles.map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      description: r.description === null ? null : String(r.description),
      assignableTo: r.assignable_to as RoleAssignableTo,
      keys: keys.filter((k) => Number(k.role_id) === Number(r.id)).map((k) => String(k.permission_key)),
      userIds: members.filter((m) => Number(m.role_id) === Number(r.id)).map((m) => Number(m.user_id)),
      updatedAt: parseUtcDateTime(String(r.updated_at)).toISOString(),
    }));
  },

  async createRole(input: SaveRoleRequest, actorId: number): Promise<AccessRole> {
    const role = await validate(input);
    const id = await inTransaction(async (connection) => {
      const [result] = await connection
        .execute<ResultSetHeader>('INSERT INTO access_role (name, description, assignable_to) VALUES (?, ?, ?)', [
          role.name,
          role.description,
          role.assignableTo,
        ])
        .catch(rethrowDuplicate);
      for (const key of role.keys) {
        await connection.execute('INSERT INTO access_role_permission (role_id, permission_key) VALUES (?, ?)', [result.insertId, key]);
      }
      await recordAccessChange(connection, {
        roleId: result.insertId,
        changedBy: actorId,
        type: 'role_created',
        detail: { name: role.name, assignableTo: role.assignableTo, keys: role.keys },
      });
      return result.insertId;
    });
    return (await this.listRoles()).find((r) => r.id === id)!;
  },

  /**
   * Edit a role. Its holders gain and lose access with it, so a role that client
   * users hold can't be made staff-only or given a key unsafe for them.
   */
  async updateRole(roleId: number, input: SaveRoleRequest, actorId: number): Promise<AccessRole> {
    const role = await validate(input);
    await inTransaction(async (connection) => {
      const [existing] = await connection.execute<RowDataPacket[]>('SELECT name FROM access_role WHERE id = ? FOR UPDATE', [roleId]);
      if (!existing[0]) throw new AccessRequestError(404, 'Role not found');

      if (role.assignableTo === 'internal') {
        const [external] = await connection.execute<RowDataPacket[]>(
          `SELECT u.email FROM user_access_role ur JOIN user u ON u.id = ur.user_id
            WHERE ur.role_id = ? AND u.user_type = 'external'`,
          [roleId],
        );
        if (external.length > 0) {
          throw new AccessRequestError(
            400,
            `Client users hold this role (${external.map((r) => r.email).join(', ')}); remove it from them first`,
          );
        }
      }

      await connection
        .execute('UPDATE access_role SET name = ?, description = ?, assignable_to = ? WHERE id = ?', [
          role.name,
          role.description,
          role.assignableTo,
          roleId,
        ])
        .catch(rethrowDuplicate);

      const [current] = await connection.execute<RowDataPacket[]>(
        'SELECT permission_key FROM access_role_permission WHERE role_id = ?',
        [roleId],
      );
      const before = new Set(current.map((r) => String(r.permission_key)));
      const after = new Set(role.keys);
      const added = [...after].filter((k) => !before.has(k));
      const removed = [...before].filter((k) => !after.has(k));
      for (const key of added) {
        await connection.execute('INSERT INTO access_role_permission (role_id, permission_key) VALUES (?, ?)', [roleId, key]);
      }
      for (const key of removed) {
        await connection.execute('DELETE FROM access_role_permission WHERE role_id = ? AND permission_key = ?', [roleId, key]);
      }
      await recordAccessChange(connection, {
        roleId,
        changedBy: actorId,
        type: 'role_updated',
        detail: { name: role.name, assignableTo: role.assignableTo, added, removed },
      });
    });
    return (await this.listRoles()).find((r) => r.id === roleId)!;
  },

  /** Delete a role; everyone holding it loses its keys (each loss is logged). */
  async deleteRole(roleId: number, actorId: number): Promise<void> {
    await inTransaction(async (connection) => {
      const [existing] = await connection.execute<RowDataPacket[]>('SELECT name FROM access_role WHERE id = ? FOR UPDATE', [roleId]);
      if (!existing[0]) throw new AccessRequestError(404, 'Role not found');
      const name = String(existing[0].name);
      const [members] = await connection.execute<RowDataPacket[]>('SELECT user_id FROM user_access_role WHERE role_id = ?', [roleId]);
      for (const m of members) {
        await recordAccessChange(connection, {
          userId: Number(m.user_id),
          roleId,
          changedBy: actorId,
          type: 'role_removed',
          detail: { roleName: name, source: 'role_deleted' },
        });
      }
      // access_role_permission and user_access_role rows go with it (ON DELETE CASCADE).
      await connection.execute('DELETE FROM access_role WHERE id = ?', [roleId]);
      await recordAccessChange(connection, { roleId, changedBy: actorId, type: 'role_deleted', detail: { name } });
    });
  },
};
