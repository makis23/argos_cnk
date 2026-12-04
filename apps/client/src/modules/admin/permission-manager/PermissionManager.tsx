// apps/client/src/modules/admin/permission-manager/PermissionManager.tsx
//
// Who may use Argos and what they may see: people (staff and invited client
// users), their roles, extra permissions and clients; the roles themselves;
// and the history of every change. The server enforces all of it.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { AccessRole, AccessUser, FilterClientOption, GrantableKey } from '@argos/types';
import { Alert, Page, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/hooks/useAuth';
import { accessApi } from './accessApi';
import { UsersTab } from './UsersTab';
import { RolesTab } from './RolesTab';
import { HistoryTab } from './HistoryTab';

export const PermissionManager: React.FC = () => {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<AccessUser[]>([]);
  const [roles, setRoles] = useState<AccessRole[]>([]);
  const [keys, setKeys] = useState<GrantableKey[]>([]);
  const [clients, setClients] = useState<FilterClientOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Bumped after any change so the History tab reloads.
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [u, r, k, c] = await Promise.all([
        accessApi.users(),
        accessApi.roles(),
        accessApi.keys(),
        api.get<FilterClientOption[]>('/shared/filters/clients', { query: { status: 'all' } }),
      ]);
      setUsers(u);
      setRoles(r);
      setKeys(k);
      setClients(c);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const clientNames = useMemo(() => new Map(clients.map((c) => [c.id, c.name])), [clients]);

  const userChanged = (changed: AccessUser) => {
    setUsers((list) => (list.some((u) => u.id === changed.id) ? list.map((u) => (u.id === changed.id ? changed : u)) : [...list, changed]));
    // Role membership counts live on the roles.
    void accessApi.roles().then(setRoles).catch(() => undefined);
    setVersion((v) => v + 1);
  };

  const roleSaved = (saved: AccessRole) => {
    setRoles((list) => (list.some((r) => r.id === saved.id) ? list.map((r) => (r.id === saved.id ? saved : r)) : [...list, saved]));
    setVersion((v) => v + 1);
  };

  const roleDeleted = (roleId: number) => {
    setRoles((list) => list.filter((r) => r.id !== roleId));
    setUsers((list) => list.map((u) => ({ ...u, roleIds: u.roleIds.filter((id) => id !== roleId) })));
    setVersion((v) => v + 1);
  };

  return (
    <Page>
      <PageHeader
        title="Permission Manager"
        description="Who can sign in to Argos, which screens they can open and which clients they can see."
      />
      {error && <Alert variant="error">{error}</Alert>}
      <Tabs defaultValue="users">
        <TabsList>
          <TabsTrigger value="users">People</TabsTrigger>
          <TabsTrigger value="roles">Roles</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>
        <TabsContent value="users">
          <UsersTab
            users={users}
            roles={roles}
            keys={keys}
            clientNames={clientNames}
            currentUserId={Number(me?.id ?? 0)}
            loading={loading}
            onUserChanged={userChanged}
          />
        </TabsContent>
        <TabsContent value="roles">
          <RolesTab roles={roles} users={users} keys={keys} loading={loading} onRoleSaved={roleSaved} onRoleDeleted={roleDeleted} />
        </TabsContent>
        <TabsContent value="history">
          <HistoryTab keys={keys} clientNames={clientNames} version={version} />
        </TabsContent>
      </Tabs>
    </Page>
  );
};

export default PermissionManager;
