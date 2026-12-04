// apps/client/src/modules/admin/permission-manager/UserEditor.tsx
import React, { useEffect, useMemo, useState } from 'react';
import { LogOut } from 'lucide-react';
import type { AccessChangeEntry, AccessRole, AccessUser, GrantableKey } from '@argos/types';
import {
  Alert,
  Button,
  ConfirmDialog,
  DatePicker,
  FormField,
  Modal,
  MultiSelect,
  Section,
  Toggle,
} from '@/components/ui';
import ClientMultiSelector from '@/modules/shared/ClientMultiSelector';
import { accessApi } from './accessApi';
import { KeyPicker } from './KeyPicker';
import { describeChange } from './describeChange';
import { StatusBadge, TypeBadge } from './badges';

interface UserEditorProps {
  user: AccessUser;
  roles: AccessRole[];
  keys: GrantableKey[];
  /** The signed-in admin: nobody edits their own access. */
  currentUserId: number;
  onSaved: (user: AccessUser) => void;
  onClose: () => void;
}

const sameSet = (a: (string | number)[], b: (string | number)[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

/** The chosen day's end, local time, as the instant access stops. */
const endOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59);

export const UserEditor: React.FC<UserEditorProps> = ({ user, roles, keys, currentUserId, onSaved, onClose }) => {
  const isSelf = user.id === currentUserId;
  const isClient = user.userType === 'external';

  const [enabled, setEnabled] = useState(user.status !== 'disabled');
  const [expiry, setExpiry] = useState<Date | undefined>(user.accessExpiresAt ? new Date(user.accessExpiresAt) : undefined);
  const [roleIds, setRoleIds] = useState<number[]>(user.roleIds);
  // A client user starts from the keys they can actually hold, so saving clears
  // staff-only leftovers (they have no effect, and the server refuses to keep them).
  const [directKeys, setDirectKeys] = useState<string[]>(() =>
    isClient ? user.directKeys.filter((k) => keys.find((g) => g.key === k)?.externalSafe) : user.directKeys,
  );
  const hasLeftovers = isClient && directKeys.length !== user.directKeys.length;
  const [allClients, setAllClients] = useState(user.allClients);
  const [clientIds, setClientIds] = useState<string[]>(user.clientIds);
  const [history, setHistory] = useState<AccessChangeEntry[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    accessApi
      .changes({ userId: user.id })
      .then((rows) => setHistory(rows.slice(0, 10)))
      .catch(() => setHistory([]));
  }, [user.id]);

  // Roles a client user may hold; staff can hold any.
  const roleOptions = roles
    .filter((r) => !isClient || r.assignableTo === 'any')
    .map((r) => ({ value: String(r.id), label: r.name }));

  // Keys the chosen roles already give, so the direct list shows them as held.
  const inherited = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const role of roles.filter((r) => roleIds.includes(r.id))) {
      for (const key of role.keys) map.set(key, [...(map.get(key) ?? []), role.name]);
    }
    return map;
  }, [roles, roleIds]);

  const labels = useMemo(() => new Map(keys.map((k) => [k.key, k.label])), [keys]);
  const expiryIso = expiry ? endOfDay(expiry).toISOString() : null;

  const save = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    let latest = user;
    try {
      const statusChanged = enabled !== (user.status !== 'disabled');
      const expiryChanged = (expiryIso?.slice(0, 10) ?? null) !== (user.accessExpiresAt?.slice(0, 10) ?? null);
      if (statusChanged || expiryChanged) {
        latest = await accessApi.updateAccount(user.id, {
          ...(statusChanged ? { status: enabled ? 'active' : 'disabled' } : {}),
          ...(expiryChanged ? { accessExpiresAt: expiryIso } : {}),
        });
      }
      if (!sameSet(roleIds, user.roleIds)) latest = await accessApi.setRoles(user.id, roleIds);
      if (!sameSet(directKeys, user.directKeys)) latest = await accessApi.setDirectKeys(user.id, directKeys);
      if (allClients !== user.allClients || !sameSet(clientIds, user.clientIds)) {
        latest = await accessApi.setClients(user.id, { allClients, clientIds: allClients ? [] : clientIds });
      }
      onSaved(latest);
      onClose();
    } catch (err) {
      // Earlier steps may have saved; hand the parent what is known so the list stays true.
      if (latest !== user) onSaved(latest);
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const signOutEverywhere = async () => {
    setSigningOut(true);
    setError(null);
    try {
      const { revoked } = await accessApi.revokeSessions(user.id);
      setNotice(`Signed out of ${revoked} session(s).`);
      onSaved({ ...user, openSessions: 0 });
      setConfirmSignOut(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      busy={saving}
      title={
        <span className="inline-flex flex-wrap items-center gap-sm">
          {user.name || user.email}
          <TypeBadge type={user.userType} />
          <StatusBadge status={user.status} />
        </span>
      }
      description={user.name ? user.email : undefined}
      footer={
        <>
          <Button variant="soft" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} isLoading={saving} disabled={isSelf}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="max-h-[65vh] space-y-lg-2 overflow-y-auto pr-xs">
        {isSelf && <Alert variant="info">This is your own account. Another admin has to change your access.</Alert>}
        {error && <Alert variant="error">{error}</Alert>}
        {notice && <Alert variant="success">{notice}</Alert>}
        {hasLeftovers && (
          <Alert variant="warning" title="Leftover permissions">
            This client user still holds staff-only permissions from before. They have no effect, and saving removes them.
          </Alert>
        )}

        <Section
          title="Account"
          actions={
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<LogOut className="h-4 w-4" strokeWidth={1.3} />}
              onClick={() => setConfirmSignOut(true)}
              disabled={user.openSessions === 0}
            >
              Sign out everywhere ({user.openSessions})
            </Button>
          }
        >
          <div className="grid gap-md-2 sm:grid-cols-2">
            <Toggle
              enabled={enabled}
              onChange={setEnabled}
              disabled={isSelf}
              label="Can sign in"
              description={
                user.status === 'invited' ? 'Invited: waiting for their first Google sign-in.' : 'Turning this off signs them out at once.'
              }
            />
            <FormField label="Access ends" hint="Leave empty for no end date.">
              <div className="flex items-center gap-sm">
                <DatePicker value={expiry} onChange={setExpiry} minDate={new Date()} disabled={isSelf} placeholder="No end date" />
                {expiry && (
                  <Button variant="ghost" size="sm" onClick={() => setExpiry(undefined)} disabled={isSelf}>
                    Clear
                  </Button>
                )}
              </div>
            </FormField>
          </div>
        </Section>

        <Section
          title="Clients"
          description={isClient ? 'Client users only ever see the clients listed here.' : undefined}
        >
          <div className="space-y-md">
            {!isClient && (
              <Toggle enabled={allClients} onChange={setAllClients} disabled={isSelf} label="Every client" />
            )}
            {(isClient || !allClients) && (
              <ClientMultiSelector
                value={clientIds}
                onChange={setClientIds}
                scope={{ status: 'all' }}
                disabled={isSelf}
                hint={clientIds.length === 0 ? 'With no clients, this person sees no client data.' : undefined}
              />
            )}
          </div>
        </Section>

        <Section
          title="Roles"
          description={isClient ? 'Only roles open to client users are listed.' : 'Ready-made sets of permissions.'}
        >
          <MultiSelect
            options={roleOptions}
            value={roleIds.map(String)}
            onChange={(ids) => setRoleIds(ids.map(Number))}
            placeholder={roleOptions.length ? 'No roles' : 'No roles available yet'}
            itemLabel="role"
            disabled={isSelf || roleOptions.length === 0}
          />
        </Section>

        <Section
          title="Extra permissions"
          description="Granted to this person directly, on top of their roles."
        >
          <KeyPicker
            keys={keys}
            value={directKeys}
            onChange={setDirectKeys}
            clientSafeOnly={isClient}
            inherited={inherited}
            disabled={isSelf}
          />
        </Section>

        <Section title="Recent changes">
          {history === null ? (
            <p className="text-body-sm text-text-caption">Loading…</p>
          ) : history.length === 0 ? (
            <p className="text-body-sm text-text-caption">No recorded changes.</p>
          ) : (
            <ul className="space-y-xs">
              {history.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-baseline gap-x-sm text-body-sm">
                  <span className="text-text-primary">{describeChange(entry, labels, new Map())}</span>
                  <span className="text-body-xs text-text-caption">
                    {entry.occurredAtUtc.slice(0, 16).replace('T', ' ')} UTC · {entry.changedByName ?? 'system'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

      </div>

      <ConfirmDialog
        open={confirmSignOut}
        onCancel={() => setConfirmSignOut(false)}
        onConfirm={() => void signOutEverywhere()}
        title="Sign out everywhere?"
        message={`${user.name || user.email} is signed out of every browser. They can sign in again unless their access is turned off.`}
        confirmLabel="Sign out"
        destructive
        loading={signingOut}
      />
    </Modal>
  );
};

export default UserEditor;
