// apps/client/src/modules/admin/permission-manager/RoleEditor.tsx
import React, { useId, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { AccessRole, GrantableKey } from '@argos/types';
import { Alert, Button, ConfirmDialog, FormField, Input, Modal, Section, Textarea, Toggle } from '@/components/ui';
import { accessApi } from './accessApi';
import { KeyPicker } from './KeyPicker';

interface RoleEditorProps {
  /** null creates a new role. */
  role: AccessRole | null;
  keys: GrantableKey[];
  /** How many of the role's holders are client users; they pin it open to clients. */
  clientHolders: number;
  onSaved: (role: AccessRole) => void;
  onDeleted: (roleId: number) => void;
  onClose: () => void;
}

export const RoleEditor: React.FC<RoleEditorProps> = ({ role, keys, clientHolders, onSaved, onDeleted, onClose }) => {
  const nameId = useId();
  const descriptionId = useId();
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [forClients, setForClients] = useState(role?.assignableTo === 'any');
  const [selected, setSelected] = useState<string[]>(role?.keys ?? []);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const safe = new Set(keys.filter((k) => k.externalSafe).map((k) => k.key));
  // Opening a role to clients keeps only client-safe keys, as the server requires.
  const keysToSave = forClients ? selected.filter((k) => safe.has(k)) : selected;
  const dropped = selected.length - keysToSave.length;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const body = { name: name.trim(), description: description.trim() || null, assignableTo: forClients ? ('any' as const) : ('internal' as const), keys: keysToSave };
      onSaved(role ? await accessApi.updateRole(role.id, body) : await accessApi.createRole(body));
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!role) return;
    setDeleting(true);
    setError(null);
    try {
      await accessApi.deleteRole(role.id);
      onDeleted(role.id);
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      busy={saving || deleting}
      title={role ? `Edit role: ${role.name}` : 'New role'}
      description="Everyone holding the role gains or loses access as soon as you save."
      footer={
        <div className="flex w-full items-center justify-between gap-sm">
          {role ? (
            <Button variant="destructive" leftIcon={<Trash2 className="h-4 w-4" strokeWidth={1.3} />} onClick={() => setConfirmDelete(true)}>
              Delete role
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-sm">
            <Button variant="soft" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void save()} isLoading={saving} disabled={!name.trim()}>
              {role ? 'Save role' : 'Create role'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="max-h-[65vh] space-y-lg-2 overflow-y-auto pr-xs">
        {error && <Alert variant="error">{error}</Alert>}
        <div className="grid gap-md-2 sm:grid-cols-2">
          <FormField label="Name" htmlFor={nameId} required>
            <Input id={nameId} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Client viewer" />
          </FormField>
          <FormField label="Description" htmlFor={descriptionId}>
            <Textarea id={descriptionId} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={255} rows={2} />
          </FormField>
        </div>
        <Toggle
          enabled={forClients}
          onChange={setForClients}
          disabled={forClients && clientHolders > 0}
          label="Can be given to client users"
          description={
            forClients && clientHolders > 0
              ? `${clientHolders} client user(s) hold this role; remove it from them before making it staff-only.`
              : 'Only client-safe permissions can be in a role for client users.'
          }
        />
        {dropped > 0 && (
          <Alert variant="warning">
            {dropped} staff-only permission(s) will be removed from this role when you save, because it is open to client users.
          </Alert>
        )}
        <Section title="Permissions">
          <KeyPicker keys={keys} value={keysToSave} onChange={setSelected} clientSafeOnly={forClients} />
        </Section>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void remove()}
        title={`Delete "${role?.name}"?`}
        message={`${role?.userIds.length ?? 0} person(s) hold this role and lose its permissions now. Their own extra permissions stay.`}
        confirmLabel="Delete role"
        destructive
        loading={deleting}
      />
    </Modal>
  );
};

export default RoleEditor;
