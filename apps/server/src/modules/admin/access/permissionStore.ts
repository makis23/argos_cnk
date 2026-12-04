// apps/server/src/modules/admin/access/permissionStore.ts
//
// Where permissions live. A user's permissions are the union of
//   - their direct grants (user_permission), and
//   - the keys of every role they hold (user_access_role → access_role_permission).
// Keys are strings: `<module slug>.access` / `<module slug>.admin` for
// module-wide grants (the old access/admin flags), and
// `<module>.<feature>.<action>` catalogue keys (packages/types access/catalogue.ts) for finer ones.

import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { AccessChangeSource, GrantableKey, PermissionKey } from '@argos/types';
import { isExternalSafe, PERMISSION_CATALOGUE } from '@argos/types';
import { argosPool } from '../../../config/database';
import { recordAccessChange } from './changeLog';

export const moduleKey = (slug: string, level: 'access' | 'admin'): PermissionKey => `${slug}.${level}`;

/**
 * Derived table of (user_id, permission_key) for everything a user holds,
 * directly or through a role. For queries that list who holds a key.
 */
export const EFFECTIVE_PERMISSIONS_SQL = `(
  SELECT up.user_id, up.permission_key FROM user_permission up
  UNION
  SELECT ur.user_id, rp.permission_key
    FROM user_access_role ur
    JOIN access_role_permission rp ON rp.role_id = ur.role_id
)`;

type Db = Pool | PoolConnection;

/**
 * Every key that can be granted: each module's access/admin pair, then the
 * catalogue's finer keys. The Permission Manager offers exactly this list, and
 * saves are checked against it.
 */
export async function listGrantableKeys(db: Db = argosPool): Promise<GrantableKey[]> {
  const [modules] = await db.execute<RowDataPacket[]>('SELECT slug, name FROM module ORDER BY name');
  const nameBySlug = new Map(modules.map((m) => [String(m.slug), String(m.name)]));
  const moduleKeys = modules.flatMap((m): GrantableKey[] => [
    {
      key: moduleKey(String(m.slug), 'access'),
      kind: 'module',
      moduleSlug: String(m.slug),
      moduleName: String(m.name),
      label: `${m.name}: access`,
      description: `Everything in ${m.name} that isn't admin-only.`,
      externalSafe: false,
    },
    {
      key: moduleKey(String(m.slug), 'admin'),
      kind: 'module',
      moduleSlug: String(m.slug),
      moduleName: String(m.name),
      label: `${m.name}: admin`,
      description: `${m.name}'s admin-only actions.`,
      externalSafe: false,
    },
  ]);
  const featureKeys = PERMISSION_CATALOGUE.map(
    (d): GrantableKey => ({
      key: d.key,
      kind: 'feature',
      moduleSlug: d.module,
      moduleName: nameBySlug.get(d.module) ?? d.module,
      label: d.label,
      description: d.description,
      externalSafe: d.externalSafe,
    }),
  );
  return [...moduleKeys, ...featureKeys];
}

/**
 * Applied on every read: an external (client) user only ever holds keys the
 * catalogue marks external-safe. A module-wide key granted to one by mistake
 * (or left over, like the Windsor account's old `reports.access`) has no effect.
 */
const effectiveFor = (userType: string, keys: Iterable<PermissionKey>): Set<PermissionKey> =>
  new Set(userType === 'external' ? [...keys].filter(isExternalSafe) : keys);

/** Every key the user holds, directly or through a role, after the external-user rule. */
export async function getPermissionKeys(userId: number, db: Db = argosPool): Promise<Set<PermissionKey>> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT u.user_type, ep.permission_key
       FROM user u
       LEFT JOIN ${EFFECTIVE_PERMISSIONS_SQL} ep ON ep.user_id = u.id
      WHERE u.id = ?`,
    [userId],
  );
  if (rows.length === 0) return new Set();
  const keys = rows.filter((r) => r.permission_key !== null).map((r) => String(r.permission_key));
  return effectiveFor(String(rows[0]!.user_type), keys);
}

/**
 * Grant or revoke direct grants for one user, logging only what actually
 * changed. Role-held keys are untouched: revoking a key the user also holds
 * through a role leaves them with it.
 */
export async function setDirectGrants(
  connection: PoolConnection,
  userId: number,
  changes: { key: PermissionKey; granted: boolean }[],
  changedBy: number | null,
  source: AccessChangeSource,
): Promise<void> {
  for (const { key, granted } of changes) {
    const [result] = granted
      ? await connection.execute('INSERT IGNORE INTO user_permission (user_id, permission_key) VALUES (?, ?)', [userId, key])
      : await connection.execute('DELETE FROM user_permission WHERE user_id = ? AND permission_key = ?', [userId, key]);
    if ((result as { affectedRows: number }).affectedRows > 0) {
      await recordAccessChange(connection, {
        userId,
        changedBy,
        type: granted ? 'permission_granted' : 'permission_revoked',
        detail: { key, source },
      });
    }
  }
}

/** Keys under a module (`<slug>.` prefix), matched without LIKE so `_` in a slug is literal. */
const UNDER_MODULE = 'LEFT(permission_key, CHAR_LENGTH(?)) = ?';

/** Follow a module slug rename: every key under the old slug moves to the new one. */
export async function renameModuleKeys(
  connection: PoolConnection,
  oldSlug: string,
  newSlug: string,
  changedBy: number | null,
): Promise<void> {
  if (oldSlug === newSlug) return;
  const from = `${oldSlug}.`;
  const to = `${newSlug}.`;
  for (const table of ['user_permission', 'access_role_permission']) {
    await connection.execute(
      `UPDATE ${table}
          SET permission_key = CONCAT(?, SUBSTRING(permission_key, CHAR_LENGTH(?) + 1))
        WHERE ${UNDER_MODULE}`,
      [to, from, from, from],
    );
  }
  await recordAccessChange(connection, {
    changedBy,
    type: 'keys_renamed',
    detail: { source: 'module_renamed' satisfies AccessChangeSource, from: oldSlug, to: newSlug },
  });
}

/** A module is gone: revoke every key under it, from users and roles, logging each user's loss. */
export async function removeModuleKeys(connection: PoolConnection, slug: string, changedBy: number | null): Promise<void> {
  const prefix = `${slug}.`;
  const [direct] = await connection.execute<RowDataPacket[]>(
    `SELECT user_id, permission_key FROM user_permission WHERE ${UNDER_MODULE}`,
    [prefix, prefix],
  );
  const [inRoles] = await connection.execute<RowDataPacket[]>(
    `SELECT role_id, permission_key FROM access_role_permission WHERE ${UNDER_MODULE}`,
    [prefix, prefix],
  );

  await connection.execute(`DELETE FROM user_permission WHERE ${UNDER_MODULE}`, [prefix, prefix]);
  await connection.execute(`DELETE FROM access_role_permission WHERE ${UNDER_MODULE}`, [prefix, prefix]);

  const source: AccessChangeSource = 'module_deleted';
  for (const row of direct) {
    await recordAccessChange(connection, {
      userId: Number(row.user_id),
      changedBy,
      type: 'permission_revoked',
      detail: { key: row.permission_key, source },
    });
  }
  for (const row of inRoles) {
    await recordAccessChange(connection, {
      roleId: Number(row.role_id),
      changedBy,
      type: 'role_updated',
      detail: { removedKey: row.permission_key, source },
    });
  }
}
