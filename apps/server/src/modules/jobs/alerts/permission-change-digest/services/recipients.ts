// apps/server/src/modules/jobs/alerts/permission-change-digest/services/recipients.ts
import type { RowDataPacket } from 'mysql2/promise';
import type { PermissionDigestRecipient } from '@argos/types';
import { argosPool } from '../../../../../config/database';
import { EFFECTIVE_PERMISSIONS_SQL } from '../../../../admin/access/permissionStore';

interface AdminRow extends RowDataPacket {
  user_id: number;
  name: string | null;
  email: string;
  slack_id: string | null;
}

/**
 * Permissions admins: admin rights on the `admin` module, the flag that
 * unlocks Permission Manager.
 *
 * Resolved at send time rather than hardcoded, so promoting someone starts
 * their digest and demoting someone ends it, with no code change.
 */
export async function fetchPermissionAdmins(): Promise<PermissionDigestRecipient[]> {
  const connection = await argosPool.getConnection();
  try {
    const [rows] = await connection.execute<AdminRow[]>(
      `SELECT u.id AS user_id, u.name, u.email, u.slack_id
         FROM user u
        WHERE u.status = 'active' AND u.user_type = 'internal'
          AND u.id IN (SELECT ep.user_id FROM ${EFFECTIVE_PERMISSIONS_SQL} ep WHERE ep.permission_key = 'admin.admin')
          AND u.email IS NOT NULL
          AND TRIM(u.email) != ''
        ORDER BY u.name`,
    );

    return rows.map((row) => {
      const slack = row.slack_id == null ? null : String(row.slack_id).trim();
      return {
        userId: Number(row.user_id),
        name: String(row.name || row.email),
        email: String(row.email).trim(),
        slackId: slack && slack.length > 0 ? slack : null,
      };
    });
  } finally {
    connection.release();
  }
}
