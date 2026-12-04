// apps/client/src/modules/admin/permission-manager/UsersTab.tsx
import React, { useMemo, useState } from 'react';
import { UserPlus } from 'lucide-react';
import type { AccessRole, AccessUser, GrantableKey } from '@argos/types';
import { Button, DataTable, Dropdown, PageToolbar, SearchInput } from '@/components/ui';
import type { DataTableColumn } from '@/components/ui';
import { StatusBadge, TypeBadge } from './badges';
import { UserEditor } from './UserEditor';
import { InviteUserModal } from './InviteUserModal';

interface UsersTabProps {
  users: AccessUser[];
  roles: AccessRole[];
  keys: GrantableKey[];
  clientNames: Map<string, string>;
  currentUserId: number;
  loading: boolean;
  onUserChanged: (user: AccessUser) => void;
}

const TYPE_FILTERS = [
  { value: 'all', label: 'Everyone' },
  { value: 'internal', label: 'Staff' },
  { value: 'external', label: 'Client users' },
  { value: 'invited', label: 'Invited, not signed in yet' },
  { value: 'disabled', label: 'Disabled' },
];

export const UsersTab: React.FC<UsersTabProps> = ({ users, roles, keys, clientNames, currentUserId, loading, onUserChanged }) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [inviting, setInviting] = useState(false);

  const roleNames = useMemo(() => new Map(roles.map((r) => [r.id, r.name])), [roles]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return users.filter((u) => {
      if (term && !`${u.name ?? ''} ${u.email}`.toLowerCase().includes(term)) return false;
      if (filter === 'internal' || filter === 'external') return u.userType === filter;
      if (filter === 'invited' || filter === 'disabled') return u.status === filter;
      return true;
    });
  }, [users, search, filter]);

  const columns: DataTableColumn<AccessUser>[] = [
    {
      header: 'Person',
      accessor: (u) => (
        <div className="min-w-0">
          <div className="truncate text-text-primary">{u.name || u.email}</div>
          {u.name && <div className="truncate text-body-xs text-text-caption">{u.email}</div>}
        </div>
      ),
      sortable: true,
      sortValue: (u) => (u.name || u.email).toLowerCase(),
    },
    { header: 'Type', accessor: (u) => <TypeBadge type={u.userType} />, sortable: true, sortValue: (u) => u.userType },
    { header: 'Status', accessor: (u) => <StatusBadge status={u.status} />, sortable: true, sortValue: (u) => u.status },
    {
      header: 'Roles',
      accessor: (u) =>
        u.roleIds.length ? u.roleIds.map((id) => roleNames.get(id) ?? `#${id}`).join(', ') : <span className="text-text-caption">—</span>,
    },
    {
      header: 'Clients',
      accessor: (u) =>
        u.allClients ? (
          <span className="text-text-caption">All clients</span>
        ) : u.clientIds.length === 0 ? (
          <span className="text-text-error">None</span>
        ) : (
          u.clientIds.map((id) => clientNames.get(id) ?? id).join(', ')
        ),
    },
    {
      header: 'Access ends',
      accessor: (u) => (u.accessExpiresAt ? u.accessExpiresAt.slice(0, 10) : <span className="text-text-caption">—</span>),
      sortable: true,
      sortValue: (u) => u.accessExpiresAt,
    },
    {
      header: 'Signed in now',
      accessor: (u) => u.openSessions || <span className="text-text-caption">—</span>,
      align: 'right',
      sortable: true,
      sortValue: (u) => u.openSessions,
    },
  ];

  const editing = users.find((u) => u.id === editingId) ?? null;

  return (
    <div className="space-y-md-2">
      <PageToolbar>
        <SearchInput
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name or email"
          aria-label="Search people"
          className="w-full sm:w-72"
        />
        <Dropdown options={TYPE_FILTERS} value={filter} onChange={setFilter} className="w-56" />
        <Button leftIcon={<UserPlus className="h-4 w-4" strokeWidth={1.3} />} onClick={() => setInviting(true)}>
          Invite someone
        </Button>
      </PageToolbar>

      <DataTable
        keyField="id"
        data={visible}
        columns={columns}
        loading={loading}
        pageSize={25}
        itemLabel="people"
        emptyMessage="No one matches."
        onRowClick={(u) => setEditingId(u.id)}
      />

      {editing && (
        <UserEditor
          key={editing.id}
          user={editing}
          roles={roles}
          keys={keys}
          currentUserId={currentUserId}
          onSaved={onUserChanged}
          onClose={() => setEditingId(null)}
        />
      )}
      {inviting && (
        <InviteUserModal
          onClose={() => setInviting(false)}
          onInvited={(user) => {
            onUserChanged(user);
            setInviting(false);
            setEditingId(user.id);
          }}
        />
      )}
    </div>
  );
};

export default UsersTab;
