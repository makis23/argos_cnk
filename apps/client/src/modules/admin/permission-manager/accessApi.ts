// apps/client/src/modules/admin/permission-manager/accessApi.ts
import { api } from '@/lib/api';
import type {
  AccessChangeEntry,
  AccessRole,
  AccessUser,
  GrantableKey,
  InviteUserRequest,
  RevokeSessionsResponse,
  SaveRoleRequest,
  SetUserClientsRequest,
  UpdateAccountRequest,
} from '@argos/types';

export const accessApi = {
  users: () => api.get<AccessUser[]>('/admin/access/users'),
  invite: (body: InviteUserRequest) => api.post<AccessUser>('/admin/access/users', body),
  updateAccount: (userId: number, body: UpdateAccountRequest) => api.patch<AccessUser>(`/admin/access/users/${userId}`, body),
  setClients: (userId: number, body: SetUserClientsRequest) => api.put<AccessUser>(`/admin/access/users/${userId}/clients`, body),
  setDirectKeys: (userId: number, keys: string[]) => api.put<AccessUser>(`/admin/access/users/${userId}/permissions`, { keys }),
  setRoles: (userId: number, roleIds: number[]) => api.put<AccessUser>(`/admin/access/users/${userId}/roles`, { roleIds }),
  revokeSessions: (userId: number) =>
    api.post<RevokeSessionsResponse>(`/admin/access/users/${userId}/revoke-sessions`, {}),

  keys: () => api.get<GrantableKey[]>('/admin/access/keys'),
  roles: () => api.get<AccessRole[]>('/admin/access/roles'),
  createRole: (body: SaveRoleRequest) => api.post<AccessRole>('/admin/access/roles', body),
  updateRole: (roleId: number, body: SaveRoleRequest) => api.put<AccessRole>(`/admin/access/roles/${roleId}`, body),
  deleteRole: (roleId: number) => api.delete<void>(`/admin/access/roles/${roleId}`),

  changes: (filter: { userId?: number; roleId?: number } = {}) =>
    api.get<AccessChangeEntry[]>('/admin/access/changes', {
      query: Object.fromEntries(Object.entries(filter).map(([k, v]) => [k, String(v)])),
    }),
};
