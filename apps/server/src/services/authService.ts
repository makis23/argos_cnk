// apps/server/src/services/authService.ts
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { User, GoogleProfile, UserStatus, UserType } from '@argos/types';
import { argosPool } from '../config/database';
import { getAllowedDomains } from '../config/env';
import { SignInRejectedError } from '../utils/errors';
import { log } from '../utils/log';
import { getPermissionsForDomain } from '../config/domainPermissions';
import { moduleKey, setDirectGrants } from '../modules/admin/access/permissionStore';
import { recordAccessChange } from '../modules/admin/access/changeLog';
import { decideSignIn } from '../modules/admin/access/signInPolicy';
import { parseUtcDateTime } from '../modules/admin/usage/services/dates';

interface UserRow extends RowDataPacket {
  id: number;
  email: string;
  name: string | null;
  google_id: string | null;
  profile_picture: string | null;
  user_type: UserType;
  status: UserStatus;
  all_clients: number;
  /** Selected with CAST(... AS CHAR): UTC, 'YYYY-MM-DD HH:MM:SS'. */
  access_expires_at: string | null;
}

const USER_COLUMNS = `id, email, name, google_id, profile_picture, user_type, status, all_clients,
  CAST(access_expires_at AS CHAR) AS access_expires_at`;

const toUser = (row: UserRow): User => ({
  id: String(row.id),
  email: row.email,
  name: row.name,
  googleId: row.google_id ?? undefined,
  profilePicture: row.profile_picture ?? undefined,
  userType: row.user_type,
  status: row.status,
  allClients: Boolean(row.all_clients),
  accessExpiresAt: row.access_expires_at ? parseUtcDateTime(row.access_expires_at).toISOString() : null,
});

/** Google serves a 96px avatar by default; ask for 400px. */
const largeAvatar = (profile: GoogleProfile): string | null =>
  profile.photos?.[0]?.value?.replace('=s96-c', '=s400-c') ?? null;

export class AuthService {
  /**
   * Sign-in rules (see modules/admin/access/signInPolicy.ts): internal domains
   * join automatically; anyone else needs an invitation; disabled and expired
   * accounts are refused.
   * @throws SignInRejectedError when the rules refuse the sign-in.
   */
  async signIn(profile: GoogleProfile): Promise<User> {
    const primary = profile.emails?.[0];
    const email = primary?.value?.trim().toLowerCase();
    const domain = email?.split('@')[1];
    if (!email || !domain) {
      throw new SignInRejectedError('error');
    }

    const connection = await argosPool.getConnection();
    try {
      await connection.beginTransaction();

      // Prefer the row already linked to this Google account; fall back to the
      // email, which is how an invitation (no Google id yet) is found.
      const [rows] = await connection.execute<UserRow[]>(
        `SELECT ${USER_COLUMNS} FROM user
          WHERE google_id = ? OR email = ?
          ORDER BY google_id = ? DESC
          LIMIT 1
          FOR UPDATE`,
        [profile.id, email, profile.id],
      );
      const existing = rows[0] ?? null;

      const decision = decideSignIn({
        account: existing && {
          status: existing.status,
          accessExpiresAt: existing.access_expires_at ? parseUtcDateTime(existing.access_expires_at) : null,
        },
        emailDomain: domain,
        emailVerified: primary?.verified === true,
        internalDomains: getAllowedDomains(),
        now: new Date(),
      });

      if (decision.kind === 'reject') {
        await connection.rollback();
        log.warn('auth', 'Sign-in refused', { email, reason: decision.reason });
        throw new SignInRejectedError(decision.reason);
      }

      let userId: number;
      if (decision.kind === 'create_internal') {
        const [result] = await connection.execute<ResultSetHeader>(
          `INSERT INTO user (google_id, email, name, profile_picture, user_type, status, all_clients)
           VALUES (?, ?, ?, ?, 'internal', 'active', 1)`,
          [profile.id, email, profile.displayName, largeAvatar(profile)],
        );
        userId = result.insertId;
        await this.assignDefaultPermissions(userId, domain, connection);
        await recordAccessChange(connection, {
          userId,
          changedBy: null,
          type: 'activated',
          detail: { via: 'internal_domain_signup' },
        });
      } else {
        userId = existing!.id;
        await connection.execute(
          `UPDATE user
              SET google_id = ?, name = ?, profile_picture = ?,
                  status = IF(status = 'invited', 'active', status)
            WHERE id = ?`,
          [profile.id, profile.displayName, largeAvatar(profile), userId],
        );
        if (decision.activate) {
          await recordAccessChange(connection, {
            userId,
            changedBy: null,
            type: 'activated',
            detail: { via: 'first_sign_in' },
          });
        }
      }

      const [fresh] = await connection.execute<UserRow[]>(`SELECT ${USER_COLUMNS} FROM user WHERE id = ?`, [userId]);
      await connection.commit();
      return toUser(fresh[0]!);
    } catch (error) {
      if (!(error instanceof SignInRejectedError)) {
        await connection.rollback();
        log.error('auth', 'Sign-in failed', { email }, error);
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  /** The user with this id, or null when there is none. Database errors are thrown, not reported as missing. */
  async getUserById(id: string): Promise<User | null> {
    const [rows] = await argosPool.execute<UserRow[]>(`SELECT ${USER_COLUMNS} FROM user WHERE id = ?`, [id]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  /** Default module permissions for a new internal user, from config/domainPermissions.ts. */
  private async assignDefaultPermissions(userId: number, emailDomain: string, connection: PoolConnection): Promise<void> {
    const changes = getPermissionsForDomain(emailDomain).flatMap((perm) => [
      ...(perm.access ? [{ key: moduleKey(perm.moduleSlug, 'access'), granted: true }] : []),
      ...(perm.admin ? [{ key: moduleKey(perm.moduleSlug, 'admin'), granted: true }] : []),
    ]);
    // changedBy is null: no human granted these, the domain rule did.
    await setDirectGrants(connection, userId, changes, null, 'signup_default');
  }
}

export const authService = new AuthService();
