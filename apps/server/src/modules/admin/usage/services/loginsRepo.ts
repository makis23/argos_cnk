// apps/server/src/modules/admin/usage/services/loginsRepo.ts
//
// The Logins tab: what survives of the Session Monitor.
//
// A login is a 7-day cookie, which is why it is no longer used to measure
// anything. It is kept because revoking one is a real administrative need that
// the usage screens do not otherwise cover.

import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import argosPool from '../../../../config/database';
import type { UsageLogin } from '@argos/types';
import { parseUtcDateTime } from './dates';
import { sessionService } from '../../../../services/sessionService';

interface LoginRow extends RowDataPacket {
  id: number;
  user_id: number;
  email: string;
  name: string | null;
  created_at: string;
  expires_at: string | null;
}

export async function getOpenLogins(): Promise<UsageLogin[]> {
  const connection: PoolConnection = await argosPool.getConnection();
  try {
    const [rows] = await connection.execute<LoginRow[]>(
      `SELECT s.id,
              s.user_id,
              u.email,
              u.name,
              CAST(s.created_at AS CHAR) AS created_at,
              CAST(s.expires_at AS CHAR) AS expires_at
         FROM session s
         JOIN user u ON u.id = s.user_id
        WHERE s.expires_at > NOW()
        ORDER BY s.created_at DESC`,
    );

    return rows.map((r) => ({
      id: Number(r.id),
      userId: Number(r.user_id),
      email: r.email,
      name: r.name,
      createdAt: parseUtcDateTime(r.created_at).toISOString(),
      expiresAt: r.expires_at ? parseUtcDateTime(r.expires_at).toISOString() : null,
    }));
  } finally {
    connection.release();
  }
}

/**
 * Revoke one login: ends that browser's session and removes the record.
 *
 * @returns false when no such open session exists.
 */
export async function revokeLogin(sessionId: number): Promise<boolean> {
  return sessionService.revokeLogin(sessionId);
}
