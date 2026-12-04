// packages/types/src/access/index.ts
//
// Account lifecycle: who may sign in, and the admin API that manages it.

export type UserType = 'internal' | 'external';

/** invited = has never signed in; disabled = refused at sign-in and on every request. */
export type UserStatus = 'invited' | 'active' | 'disabled';

/**
 * Why a Google sign-in was refused. Sent to the login page as `?error=<reason>`.
 * `error` covers anything unexpected (database down, malformed profile).
 */
export type SignInRejection = 'not_invited' | 'disabled' | 'expired' | 'unverified_email' | 'error';

export type AccessChangeType =
  | 'invited'
  | 'activated'
  | 'disabled'
  | 'enabled'
  | 'expiry_set'
  | 'sessions_revoked'
  | 'permission_granted'
  | 'permission_revoked'
  | 'role_assigned'
  | 'role_removed'
  | 'role_created'
  | 'role_updated'
  | 'role_deleted'
  /** A module's slug changed and every key under it moved with it. */
  | 'keys_renamed'
  | 'client_added'
  | 'client_removed'
  | 'all_clients_set';

/** What made a permission change, stored in the log row's detail. */
export type AccessChangeSource =
  | 'permission_manager'
  | 'signup_default'
  | 'module_deleted'
  | 'module_renamed';

/**
 * A permission key: `<module slug>.access` / `<module slug>.admin` for module-wide
 * grants, `<module>.<feature>.<action>` for finer ones.
 */
export type PermissionKey = string;

/** One access_change_log row joined to names, for the permission digest. */
export interface AccessChangeRow {
  id: number;
  /** Null for role edits, which concern no single user. */
  userId: number | null;
  userName: string | null;
  userEmail: string | null;
  roleId: number | null;
  roleName: string | null;
  changeType: AccessChangeType;
  detail: Record<string, unknown> | null;
  /** For a module-wide key (`<slug>.access` / `<slug>.admin`), the module's name. */
  moduleName: string | null;
  changedById: number | null;
  changedByName: string | null;
  occurredAtUtc: Date;
}

/** An AccessChangeRow as the API sends it (the timestamp as ISO text). */
export type AccessChangeEntry = Omit<AccessChangeRow, 'occurredAtUtc'> & { occurredAtUtc: string };

/** The clients a user may see: 'all', or a set of clients.id values. */
export type AllowedClients = 'all' | ReadonlySet<string>;

/** One row of the admin user list. */
export interface AccessUser {
  id: number;
  email: string;
  name: string | null;
  profilePicture: string | null;
  userType: UserType;
  status: UserStatus;
  allClients: boolean;
  /** Clients this user may see (clients.id). Ignored while allClients is true. */
  clientIds: string[];
  /** Keys granted to the user directly (module-wide and catalogue), on top of their roles. */
  directKeys: PermissionKey[];
  roleIds: number[];
  /** ISO timestamp, or null for no expiry. */
  accessExpiresAt: string | null;
  createdAt: string;
  /** Open sign-ins (browser sessions) right now. */
  openSessions: number;
}

export interface InviteUserRequest {
  email: string;
  userType: UserType;
  /** ISO timestamp, or null/omitted for no expiry. */
  accessExpiresAt?: string | null;
  /** Clients an external user may see (clients.id). Internal users get all clients. */
  clientIds?: string[];
}

/** Partial update; omit a field to leave it unchanged. */
export interface UpdateAccountRequest {
  /** `active` re-enables a disabled account (it returns to `invited` if they never signed in). */
  status?: 'active' | 'disabled';
  accessExpiresAt?: string | null;
}

/** Replace a user's client list. External users can never have allClients. */
export interface SetUserClientsRequest {
  allClients: boolean;
  /** clients.id values; ignored when allClients is true. */
  clientIds: string[];
}

/** Replace a user's direct grants (module-wide and catalogue keys). */
export interface SetUserPermissionsRequest {
  keys: PermissionKey[];
}

export interface SetUserRolesRequest {
  roleIds: number[];
}

/** Who a role may be given to: staff only, or client users too (then every key must be external-safe). */
export type RoleAssignableTo = 'internal' | 'any';

/** A named, ready-made set of permission keys. */
export interface AccessRole {
  id: number;
  name: string;
  description: string | null;
  assignableTo: RoleAssignableTo;
  keys: PermissionKey[];
  /** Users holding the role. */
  userIds: number[];
  updatedAt: string;
}

export interface SaveRoleRequest {
  name: string;
  description?: string | null;
  assignableTo: RoleAssignableTo;
  keys: PermissionKey[];
}

/** A key the Permission Manager can grant, with what it means. */
export interface GrantableKey {
  key: PermissionKey;
  /** Module-wide (`<slug>.access` / `<slug>.admin`) or a catalogue feature key. */
  kind: 'module' | 'feature';
  moduleSlug: string;
  moduleName: string;
  label: string;
  description: string;
  externalSafe: boolean;
}

export interface RevokeSessionsResponse {
  revoked: number;
}

export * from './catalogue';
