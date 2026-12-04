// apps/client/src/modules/admin/permission-manager/RolesTab.tsx
import React, { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import type { AccessRole, AccessUser, GrantableKey } from '@argos/types';
import { Badge, Button, DataTable, EmptyState, PageToolbar } from '@/components/ui';
import type { DataTableColumn } from '@/components/ui';
import { RoleEditor } from './RoleEditor';

interface RolesTabProps {
  roles: AccessRole[];
  users: AccessUser[];
  keys: GrantableKey[];
  loading: boolean;
  onRoleSaved: (role: AccessRole) => void;
  onRoleDeleted: (roleId: number) => void;
}

export const RolesTab: React.FC<RolesTabProps> = ({ roles, users, keys, loading, onRoleSaved, onRoleDeleted }) => {
  const [editing, setEditing] = useState<AccessRole | 'new' | null>(null);
  const clientUserIds = useMemo(() => new Set(users.filter((u) => u.userType === 'external').map((u) => u.id)), [users]);
  const labels = useMemo(() => new Map(keys.map((k) => [k.key, k.label])), [keys]);

  const columns: DataTableColumn<AccessRole>[] = [
    {
      header: 'Role',
      accessor: (r) => (
        <div className="min-w-0">
          <div className="text-text-primary">{r.name}</div>
          {r.description && <div className="truncate text-body-xs text-text-caption">{r.description}</div>}
        </div>
      ),
      sortable: true,
      sortValue: (r) => r.name.toLowerCase(),
    },
    {
      header: 'For',
      accessor: (r) =>
        r.assignableTo === 'any' ? (
          <Badge variant="info" appearance="soft" size="sm">
            Staff and clients
          </Badge>
        ) : (
          <Badge variant="neutral" appearance="soft" size="sm">
            Staff only
          </Badge>
        ),
    },
    {
      header: 'Permissions',
      accessor: (r) => (r.keys.length ? r.keys.map((k) => labels.get(k) ?? k).join(', ') : <span className="text-text-caption">None</span>),
    },
    { header: 'Held by', accessor: (r) => r.userIds.length, align: 'right', sortable: true, sortValue: (r) => r.userIds.length },
  ];

  const role = editing === 'new' ? null : editing;

  return (
    <div className="space-y-md-2">
      <PageToolbar>
        <Button leftIcon={<Plus className="h-4 w-4" strokeWidth={1.3} />} onClick={() => setEditing('new')}>
          New role
        </Button>
      </PageToolbar>

      {!loading && roles.length === 0 ? (
        <EmptyState
          title="No roles yet"
          description="A role is a ready-made set of permissions, e.g. “Client viewer: the four Windsor reports”. Give it to people instead of ticking boxes one by one."
          action={<Button onClick={() => setEditing('new')}>Create the first role</Button>}
        />
      ) : (
        <DataTable keyField="id" data={roles} columns={columns} loading={loading} itemLabel="roles" onRowClick={setEditing} />
      )}

      {editing && (
        <RoleEditor
          role={role}
          keys={keys}
          clientHolders={role ? role.userIds.filter((id) => clientUserIds.has(id)).length : 0}
          onSaved={onRoleSaved}
          onDeleted={onRoleDeleted}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
};

export default RolesTab;
