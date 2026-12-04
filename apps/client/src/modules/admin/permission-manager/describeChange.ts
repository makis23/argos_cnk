// apps/client/src/modules/admin/permission-manager/describeChange.ts
import type { AccessChangeEntry } from '@argos/types';

const str = (value: unknown): string => (typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value));

/** A permission key in words: module-wide keys read as "SEM admin"; catalogue keys use their label. */
function keyLabel(entry: AccessChangeEntry, key: string, labels: Map<string, string>): string {
  if (labels.has(key)) return labels.get(key)!;
  const level = key.endsWith('.admin') ? 'admin' : key.endsWith('.access') ? 'access' : null;
  return entry.moduleName && level ? `${entry.moduleName} ${level}` : key;
}

/** Who or what the change was about. */
export function subjectOf(entry: AccessChangeEntry): string {
  if (entry.userId === null) return `Role "${entry.roleName ?? `#${entry.roleId}`}"`;
  return entry.userName || entry.userEmail || `User #${entry.userId}`;
}

/** What happened, as a phrase. `labels` maps catalogue keys to their names. */
export function describeChange(entry: AccessChangeEntry, labels: Map<string, string>, clientNames: Map<string, string>): string {
  const d = entry.detail ?? {};
  const client = (id: unknown) => clientNames.get(str(id)) ?? `client ${str(id)}`;
  switch (entry.changeType) {
    case 'permission_granted':
      return `Granted ${keyLabel(entry, str(d.key), labels)}`;
    case 'permission_revoked':
      return `Lost ${keyLabel(entry, str(d.key), labels)}`;
    case 'invited':
      return `Invited as ${str(d.userType) === 'external' ? 'a client' : 'a staff'} user`;
    case 'activated':
      return 'Signed in for the first time';
    case 'disabled':
      return 'Disabled';
    case 'enabled':
      return 'Re-enabled';
    case 'expiry_set':
      return d.to ? `Access set to expire ${str(d.to).slice(0, 10)}` : 'Expiry removed';
    case 'sessions_revoked':
      return `Signed out everywhere (${str(d.revoked) || '0'} session(s))`;
    case 'role_assigned':
      return `Given role "${str(d.roleName) || entry.roleName}"`;
    case 'role_removed':
      return `Removed from role "${str(d.roleName) || entry.roleName}"`;
    case 'role_created':
      return 'Created';
    case 'role_updated':
      return d.removedKey ? `Lost ${keyLabel(entry, str(d.removedKey), labels)}` : 'Edited';
    case 'role_deleted':
      return 'Deleted';
    case 'keys_renamed':
      return `Module "${str(d.from)}" renamed to "${str(d.to)}"`;
    case 'client_added':
      return `Can now see ${client(d.clientId)}`;
    case 'client_removed':
      return `Can no longer see ${client(d.clientId)}`;
    case 'all_clients_set':
      return d.allClients ? 'Can see every client' : 'Limited to listed clients';
    default:
      return entry.changeType;
  }
}
