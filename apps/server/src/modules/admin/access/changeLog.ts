// apps/server/src/modules/admin/access/changeLog.ts
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { AccessChangeRow, AccessChangeType } from '@argos/types';
import { argosPool } from '../../../config/database';
import { parseUtcDateTime } from '../usage/services/dates';

/**
 * Append one row to access_change_log.
 *
 * Takes the caller's connection so the record commits or rolls back with the
 * change it describes. The caller commits.
 */
export async function recordAccessChange(
  connection: PoolConnection,
  change: {
    /** Whose access changed; omitted for role edits. */
    userId?: number | null;
    roleId?: number | null;
    /** Null when the system made the change (self sign-up, first sign-in). */
    changedBy: number | null;
    type: AccessChangeType;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  await connection.execute(
    `INSERT INTO access_change_log (user_id, role_id, changed_by, change_type, detail, occurred_at_utc)
     VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
    [
      change.userId ?? null,
      change.roleId ?? null,
      change.changedBy,
      change.type,
      change.detail ? JSON.stringify(change.detail) : null,
    ],
  );
}

interface ChangeRow extends RowDataPacket {
  id: number;
  user_id: number | null;
  user_name: string | null;
  user_email: string | null;
  role_id: number | null;
  role_name: string | null;
  change_type: string;
  /** mysql2 returns JSON columns already parsed. */
  detail: Record<string, unknown> | null;
  module_name: string | null;
  changed_by: number | null;
  changed_by_name: string | null;
  occurred_at_utc: string;
}

/**
 * access_change_log rows joined to names, oldest first: the last `sinceHours`
 * hours, and/or the latest `limit` rows for one user or role.
 *
 * LEFT JOINs throughout: a log row outlives the user, role or module it names.
 * A missing name is rendered from the stored id rather than dropping the row —
 * losing an audit entry because its subject was deleted would hide exactly the
 * events most worth seeing. occurred_at_utc is selected as text and parsed as
 * UTC, because argosPool sets no timezone.
 */
export async function fetchAccessChanges(filter: {
  sinceHours?: number;
  userId?: number;
  roleId?: number;
  limit?: number;
}): Promise<AccessChangeRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.sinceHours !== undefined) {
    where.push('l.occurred_at_utc >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? HOUR)');
    params.push(filter.sinceHours);
  }
  if (filter.userId !== undefined) {
    where.push('l.user_id = ?');
    params.push(filter.userId);
  }
  if (filter.roleId !== undefined) {
    where.push('l.role_id = ?');
    params.push(filter.roleId);
  }
  // Newest rows within the limit, returned oldest first.
  const limit = filter.limit !== undefined ? `LIMIT ${Math.max(1, Math.min(1000, Math.floor(filter.limit)))}` : '';

  const [rows] = await argosPool.query<ChangeRow[]>(
    `SELECT * FROM (
       SELECT l.id, l.user_id, u.name AS user_name, u.email AS user_email,
              l.role_id, r.name AS role_name, l.change_type, l.detail,
              m.name AS module_name,
              l.changed_by, a.name AS changed_by_name,
              CAST(l.occurred_at_utc AS CHAR) AS occurred_at_utc
         FROM access_change_log l
         LEFT JOIN user        u ON u.id = l.user_id
         LEFT JOIN access_role r ON r.id = l.role_id
         LEFT JOIN user        a ON a.id = l.changed_by
         LEFT JOIN module      m ON JSON_UNQUOTE(JSON_EXTRACT(l.detail, '$.key'))
                                    IN (CONCAT(m.slug, '.access'), CONCAT(m.slug, '.admin'))
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY l.occurred_at_utc DESC, l.id DESC
        ${limit}
     ) recent
     ORDER BY occurred_at_utc ASC, id ASC`,
    params,
  );

  return rows.map((r) => ({
    id: Number(r.id),
    userId: r.user_id === null ? null : Number(r.user_id),
    userName: r.user_name,
    userEmail: r.user_email,
    roleId: r.role_id === null ? null : Number(r.role_id),
    roleName: r.role_name,
    changeType: r.change_type as AccessChangeType,
    detail: r.detail,
    moduleName: r.module_name,
    changedById: r.changed_by === null ? null : Number(r.changed_by),
    changedByName: r.changed_by_name,
    occurredAtUtc: parseUtcDateTime(r.occurred_at_utc),
  }));
}
