// apps/server/src/services/sessionService.ts
//
// Sign-ins live in two tables with different jobs:
//   - the express-session store (env.SESSION_STORE_TABLE, `sessions`): the real
//     session. A browser is signed in exactly while its row exists, so deleting
//     the row signs that browser out on its next request.
//   - `session`: the login record that Usage → Logins lists. Each row stores the
//     SHA-256 of its express session id in `session_token`, which is how
//     revoking one login ends that exact browser session.
// Rows written before this link existed carry an unrelated token; revoking one
// only removes the record, so use revokeAllSessions to sign that person out.

import { createHash } from 'crypto';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { argosPool } from '../config/database';
import env from '../config/env';
import { toUtcDateTimeLiteral } from '../modules/admin/usage/services/dates';

/** How long a sign-in lasts. The session cookie's maxAge uses the same value. */
export const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type Db = Pool | PoolConnection;

const hashSessionId = (sessionId: string): string => createHash('sha256').update(sessionId).digest('hex');

/** SQL matching store rows that belong to one user. passport keeps the id as a string. */
const STORE_ROW_OF_USER = `JSON_UNQUOTE(JSON_EXTRACT(data, '$.passport.user')) = ?`;

export class SessionService {
  /** Record a sign-in. Call after req.logIn, which regenerates the session id. */
  async recordLogin(userId: number, sessionId: string): Promise<void> {
    await argosPool.execute(
      'INSERT INTO session (user_id, session_token, expires_at) VALUES (?, ?, ?)',
      [userId, hashSessionId(sessionId), toUtcDateTimeLiteral(new Date(Date.now() + SESSION_MAX_AGE_MS))],
    );
  }

  /** Remove the login record of a browser that signed out. The caller destroys the session itself. */
  async endLogin(sessionId: string): Promise<void> {
    await argosPool.execute('DELETE FROM session WHERE session_token = ?', [hashSessionId(sessionId)]);
  }

  /**
   * Revoke one login: end its browser session and remove the record.
   * @returns false when no such login record exists.
   */
  async revokeLogin(loginId: number): Promise<boolean> {
    const connection = await argosPool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute<RowDataPacket[]>(
        'SELECT session_token FROM session WHERE id = ? FOR UPDATE',
        [loginId],
      );
      const token = rows[0]?.session_token as string | undefined;
      if (token === undefined) {
        await connection.rollback();
        return false;
      }
      await connection.query('DELETE FROM ?? WHERE SHA2(session_id, 256) = ?', [env.SESSION_STORE_TABLE, token]);
      await connection.execute('DELETE FROM session WHERE id = ?', [loginId]);
      await connection.commit();
      return true;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * Sign a user out of every browser. Pass a connection to make it part of the
   * caller's transaction (e.g. disabling the account).
   * @returns the number of live sessions ended.
   */
  async revokeAllSessions(userId: number, db: Db = argosPool): Promise<number> {
    const [result] = await db.query<ResultSetHeader>(`DELETE FROM ?? WHERE ${STORE_ROW_OF_USER}`, [
      env.SESSION_STORE_TABLE,
      String(userId),
    ]);
    await db.execute('DELETE FROM session WHERE user_id = ?', [userId]);
    return result.affectedRows;
  }

  /** Live sessions per user id, for users with at least one. */
  async countOpenSessions(): Promise<Map<number, number>> {
    const [rows] = await argosPool.query<RowDataPacket[]>(
      `SELECT JSON_UNQUOTE(JSON_EXTRACT(data, '$.passport.user')) AS user_id, COUNT(*) AS n
         FROM ??
        WHERE expires > UNIX_TIMESTAMP()
          AND JSON_EXTRACT(data, '$.passport.user') IS NOT NULL
        GROUP BY user_id`,
      [env.SESSION_STORE_TABLE],
    );
    return new Map(rows.map((r) => [Number(r.user_id), Number(r.n)]));
  }
}

export const sessionService = new SessionService();
