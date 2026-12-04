// apps/server/src/modules/admin/access/service.ts
//
// Account lifecycle for admins: invite, disable / re-enable, expiry, sign-out,
// and which clients a user may see. Every change commits together with its
// access_change_log row.

import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type {
  AccessUser,
  InviteUserRequest,
  SetUserClientsRequest,
  SetUserPermissionsRequest,
  SetUserRolesRequest,
  UpdateAccountRequest,
  UserStatus,
  UserType,
} from '@argos/types';
import { argosPool } from '../../../config/database';
import { sessionService } from '../../../services/sessionService';
import { parseUtcDateTime, toUtcDateTimeLiteral } from '../usage/services/dates';
import { isExternalSafe } from '@argos/types';
import { recordAccessChange } from './changeLog';
import { listGrantableKeys, setDirectGrants } from './permissionStore';

/** A request the service refuses; `status` is the HTTP status to answer with. */
export class AccessRequestError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'AccessRequestError';
  }
}

interface AccessUserRow extends RowDataPacket {
  id: number;
  email: string;
  name: string | null;
  profile_picture: string | null;
  google_id: string | null;
  user_type: UserType;
  status: UserStatus;
  all_clients: number;
  access_expires_at: string | null;
  created_at: string;
}

const COLUMNS = `id, email, name, profile_picture, google_id, user_type, status, all_clients,
  CAST(access_expires_at AS CHAR) AS access_expires_at, CAST(created_at AS CHAR) AS created_at`;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const toAccessUser = (
  row: AccessUserRow,
  openSessions: number,
  clientIds: string[],
  directKeys: string[],
  roleIds: number[],
): AccessUser => ({
  id: row.id,
  email: row.email,
  name: row.name,
  profilePicture: row.profile_picture,
  userType: row.user_type,
  status: row.status,
  allClients: Boolean(row.all_clients),
  clientIds,
  directKeys,
  roleIds,
  accessExpiresAt: row.access_expires_at ? parseUtcDateTime(row.access_expires_at).toISOString() : null,
  createdAt: parseUtcDateTime(row.created_at).toISOString(),
  openSessions,
});

/** An ISO timestamp from a request, as a MySQL UTC literal; null clears it. */
function parseExpiry(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new AccessRequestError(400, 'accessExpiresAt must be an ISO date or null');
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) throw new AccessRequestError(400, 'accessExpiresAt is not a valid date');
  return toUtcDateTimeLiteral(instant);
}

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

async function lockUser(connection: PoolConnection, userId: number): Promise<AccessUserRow> {
  const [rows] = await connection.execute<AccessUserRow[]>(`SELECT ${COLUMNS} FROM user WHERE id = ? FOR UPDATE`, [userId]);
  if (!rows[0]) throw new AccessRequestError(404, 'User not found');
  return rows[0];
}

/** user id → client ids, for users with a client list. */
async function fetchClientLists(): Promise<Map<number, string[]>> {
  const [rows] = await argosPool.execute<RowDataPacket[]>('SELECT user_id, client_id FROM user_client ORDER BY client_id');
  const byUser = new Map<number, string[]>();
  for (const row of rows) {
    const list = byUser.get(Number(row.user_id)) ?? [];
    list.push(String(row.client_id));
    byUser.set(Number(row.user_id), list);
  }
  return byUser;
}

/** user id → values of one column, for a two-column user table. */
async function groupByUser<T>(sql: string, map: (value: unknown) => T): Promise<Map<number, T[]>> {
  const [rows] = await argosPool.execute<RowDataPacket[]>(sql);
  const byUser = new Map<number, T[]>();
  for (const row of rows) {
    const list = byUser.get(Number(row.user_id)) ?? [];
    list.push(map(row.value));
    byUser.set(Number(row.user_id), list);
  }
  return byUser;
}

/** Everything the user list shows besides the user row itself. */
async function fetchUserExtras() {
  const [open, clients, keys, roles] = await Promise.all([
    sessionService.countOpenSessions(),
    fetchClientLists(),
    groupByUser('SELECT user_id, permission_key AS value FROM user_permission ORDER BY permission_key', String),
    groupByUser('SELECT user_id, role_id AS value FROM user_access_role ORDER BY role_id', Number),
  ]);
  return (row: AccessUserRow): AccessUser =>
    toAccessUser(
      row,
      open.get(row.id) ?? 0,
      clients.get(row.id) ?? [],
      keys.get(row.id) ?? [],
      roles.get(row.id) ?? [],
    );
}

async function readUser(userId: number): Promise<AccessUser> {
  const [rows] = await argosPool.execute<AccessUserRow[]>(`SELECT ${COLUMNS} FROM user WHERE id = ?`, [userId]);
  return (await fetchUserExtras())(rows[0]!);
}

function parseClientIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' && typeof v !== 'number')) {
    throw new AccessRequestError(400, 'clientIds must be a list of client ids');
  }
  return [...new Set(value.map(String))];
}

/** Make the user's client list exactly `clientIds`, logging each addition and removal. */
async function replaceClientList(
  connection: PoolConnection,
  userId: number,
  clientIds: string[],
  actorId: number,
): Promise<void> {
  if (clientIds.length > 0) {
    const [known] = await connection.query<RowDataPacket[]>('SELECT id FROM clients WHERE id IN (?)', [clientIds]);
    const knownIds = new Set(known.map((r) => String(r.id)));
    const unknown = clientIds.filter((id) => !knownIds.has(id));
    if (unknown.length > 0) throw new AccessRequestError(400, `Unknown client id(s): ${unknown.join(', ')}`);
  }

  const [current] = await connection.execute<RowDataPacket[]>(
    'SELECT client_id FROM user_client WHERE user_id = ? FOR UPDATE',
    [userId],
  );
  const before = new Set(current.map((r) => String(r.client_id)));
  const after = new Set(clientIds);

  for (const clientId of after) {
    if (before.has(clientId)) continue;
    await connection.execute('INSERT INTO user_client (user_id, client_id) VALUES (?, ?)', [userId, clientId]);
    await recordAccessChange(connection, { userId, changedBy: actorId, type: 'client_added', detail: { clientId } });
  }
  for (const clientId of before) {
    if (after.has(clientId)) continue;
    await connection.execute('DELETE FROM user_client WHERE user_id = ? AND client_id = ?', [userId, clientId]);
    await recordAccessChange(connection, { userId, changedBy: actorId, type: 'client_removed', detail: { clientId } });
  }
}

export const accessService = {
  async listUsers(): Promise<AccessUser[]> {
    const [rows] = await argosPool.execute<AccessUserRow[]>(`SELECT ${COLUMNS} FROM user ORDER BY email`);
    return rows.map(await fetchUserExtras());
  },

  /** Create an invited account. The person can sign in with Google once, which activates it. */
  async inviteUser(input: InviteUserRequest, actorId: number): Promise<AccessUser> {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!EMAIL_PATTERN.test(email) || email.length > 255) {
      throw new AccessRequestError(400, 'A valid email is required');
    }
    if (input.userType !== 'internal' && input.userType !== 'external') {
      throw new AccessRequestError(400, "userType must be 'internal' or 'external'");
    }
    const expiry = parseExpiry(input.accessExpiresAt);
    const clientIds = parseClientIds(input.clientIds);
    if (input.userType === 'internal' && clientIds.length > 0) {
      throw new AccessRequestError(400, 'Internal users see all clients; leave clientIds empty');
    }

    const userId = await inTransaction(async (connection) => {
      const [existing] = await connection.execute<RowDataPacket[]>('SELECT id FROM user WHERE email = ? FOR UPDATE', [email]);
      if (existing.length > 0) {
        throw new AccessRequestError(409, 'This email already has an account');
      }
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO user (email, user_type, status, all_clients, access_expires_at)
         VALUES (?, ?, 'invited', ?, ?)`,
        [email, input.userType, input.userType === 'internal' ? 1 : 0, expiry],
      );
      await recordAccessChange(connection, {
        userId: result.insertId,
        changedBy: actorId,
        type: 'invited',
        detail: { userType: input.userType, accessExpiresAt: expiry },
      });
      await replaceClientList(connection, result.insertId, clientIds, actorId);
      return result.insertId;
    });

    return readUser(userId);
  },

  /** Disable / re-enable and set or clear the expiry. Disabling signs the person out everywhere. */
  async updateAccount(userId: number, input: UpdateAccountRequest, actorId: number): Promise<AccessUser> {
    if (input.status !== undefined && input.status !== 'active' && input.status !== 'disabled') {
      throw new AccessRequestError(400, "status must be 'active' or 'disabled'");
    }
    const changesExpiry = Object.prototype.hasOwnProperty.call(input, 'accessExpiresAt');
    if (input.status === undefined && !changesExpiry) {
      throw new AccessRequestError(400, 'Nothing to change');
    }
    if (userId === actorId) {
      throw new AccessRequestError(403, 'You cannot change your own account status or expiry');
    }
    const expiry = changesExpiry ? parseExpiry(input.accessExpiresAt) : undefined;

    await inTransaction(async (connection) => {
      const row = await lockUser(connection, userId);

      if (input.status === 'disabled' && row.status !== 'disabled') {
        await connection.execute(`UPDATE user SET status = 'disabled' WHERE id = ?`, [userId]);
        await recordAccessChange(connection, { userId, changedBy: actorId, type: 'disabled' });
        const revoked = await sessionService.revokeAllSessions(userId, connection);
        await recordAccessChange(connection, { userId, changedBy: actorId, type: 'sessions_revoked', detail: { revoked } });
      }

      if (input.status === 'active' && row.status === 'disabled') {
        // Someone who never signed in goes back to waiting for their first sign-in.
        const restored: UserStatus = row.google_id ? 'active' : 'invited';
        await connection.execute('UPDATE user SET status = ? WHERE id = ?', [restored, userId]);
        await recordAccessChange(connection, { userId, changedBy: actorId, type: 'enabled', detail: { status: restored } });
      }

      if (expiry !== undefined && expiry !== row.access_expires_at) {
        await connection.execute('UPDATE user SET access_expires_at = ? WHERE id = ?', [expiry, userId]);
        await recordAccessChange(connection, {
          userId,
          changedBy: actorId,
          type: 'expiry_set',
          detail: { from: row.access_expires_at, to: expiry },
        });
      }
    });

    return readUser(userId);
  },

  /**
   * Set which clients a user may see: every client (allClients) or the listed
   * ones. External users can never have every client.
   */
  async setClients(userId: number, input: SetUserClientsRequest, actorId: number): Promise<AccessUser> {
    if (typeof input.allClients !== 'boolean') throw new AccessRequestError(400, 'allClients must be true or false');
    const clientIds = input.allClients ? [] : parseClientIds(input.clientIds);

    await inTransaction(async (connection) => {
      const row = await lockUser(connection, userId);
      if (input.allClients && row.user_type === 'external') {
        throw new AccessRequestError(400, 'External users cannot see every client; list their clients instead');
      }
      if (Boolean(row.all_clients) !== input.allClients) {
        await connection.execute('UPDATE user SET all_clients = ? WHERE id = ?', [input.allClients ? 1 : 0, userId]);
        await recordAccessChange(connection, {
          userId,
          changedBy: actorId,
          type: 'all_clients_set',
          detail: { allClients: input.allClients },
        });
      }
      await replaceClientList(connection, userId, clientIds, actorId);
    });

    return readUser(userId);
  },

  /**
   * Set the keys a user holds directly, on top of their roles: module-wide
   * access/admin and catalogue keys. External users may only get external-safe keys.
   */
  async setDirectKeys(userId: number, input: SetUserPermissionsRequest, actorId: number): Promise<AccessUser> {
    if (!Array.isArray(input.keys) || input.keys.some((k) => typeof k !== 'string')) {
      throw new AccessRequestError(400, 'keys must be a list of permission keys');
    }
    const grantable = (await listGrantableKeys()).map((k) => k.key);
    const wanted = new Set(input.keys);
    const unknown = [...wanted].filter((k) => !grantable.includes(k));
    if (unknown.length > 0) throw new AccessRequestError(400, `Unknown permission key(s): ${unknown.join(', ')}`);

    await inTransaction(async (connection) => {
      const row = await lockUser(connection, userId);
      if (row.user_type === 'external') {
        const unsafe = [...wanted].filter((k) => !isExternalSafe(k));
        if (unsafe.length > 0) throw new AccessRequestError(400, `Not available to client users: ${unsafe.join(', ')}`);
      }
      // Keys no longer offered (a deleted module's leftovers) are revoked too.
      const [held] = await connection.execute<RowDataPacket[]>('SELECT permission_key FROM user_permission WHERE user_id = ?', [userId]);
      const everything = new Set([...grantable, ...held.map((r) => String(r.permission_key))]);
      await setDirectGrants(
        connection,
        userId,
        [...everything].map((key) => ({ key, granted: wanted.has(key) })),
        actorId,
        'permission_manager',
      );
    });

    return readUser(userId);
  },

  /** Set which roles a user holds. Staff-only roles can't go to client users. */
  async setRoles(userId: number, input: SetUserRolesRequest, actorId: number): Promise<AccessUser> {
    if (!Array.isArray(input.roleIds) || input.roleIds.some((id) => !Number.isInteger(id))) {
      throw new AccessRequestError(400, 'roleIds must be a list of role ids');
    }
    const wanted = new Set(input.roleIds);

    await inTransaction(async (connection) => {
      const row = await lockUser(connection, userId);
      const [roles] = await connection.query<RowDataPacket[]>('SELECT id, name, assignable_to FROM access_role');
      const byId = new Map(roles.map((r) => [Number(r.id), r]));
      const unknown = [...wanted].filter((id) => !byId.has(id));
      if (unknown.length > 0) throw new AccessRequestError(400, `Unknown role id(s): ${unknown.join(', ')}`);
      if (row.user_type === 'external') {
        const staffOnly = [...wanted].filter((id) => byId.get(id)!.assignable_to !== 'any');
        if (staffOnly.length > 0) {
          throw new AccessRequestError(
            400,
            `Staff-only role(s) can't go to client users: ${staffOnly.map((id) => byId.get(id)!.name).join(', ')}`,
          );
        }
      }

      const [current] = await connection.execute<RowDataPacket[]>(
        'SELECT role_id FROM user_access_role WHERE user_id = ? FOR UPDATE',
        [userId],
      );
      const before = new Set(current.map((r) => Number(r.role_id)));
      for (const roleId of wanted) {
        if (before.has(roleId)) continue;
        await connection.execute('INSERT INTO user_access_role (user_id, role_id) VALUES (?, ?)', [userId, roleId]);
        await recordAccessChange(connection, {
          userId,
          roleId,
          changedBy: actorId,
          type: 'role_assigned',
          detail: { roleName: byId.get(roleId)!.name },
        });
      }
      for (const roleId of before) {
        if (wanted.has(roleId)) continue;
        await connection.execute('DELETE FROM user_access_role WHERE user_id = ? AND role_id = ?', [userId, roleId]);
        await recordAccessChange(connection, {
          userId,
          roleId,
          changedBy: actorId,
          type: 'role_removed',
          detail: { roleName: byId.get(roleId)?.name ?? null },
        });
      }
    });

    return readUser(userId);
  },

  /** Sign a user out of every browser without changing their account. */
  async revokeSessions(userId: number, actorId: number): Promise<number> {
    return inTransaction(async (connection) => {
      await lockUser(connection, userId);
      const revoked = await sessionService.revokeAllSessions(userId, connection);
      await recordAccessChange(connection, { userId, changedBy: actorId, type: 'sessions_revoked', detail: { revoked } });
      return revoked;
    });
  },
};
