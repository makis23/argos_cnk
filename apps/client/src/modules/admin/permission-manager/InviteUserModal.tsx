// apps/client/src/modules/admin/permission-manager/InviteUserModal.tsx
import React, { useId, useState } from 'react';
import type { AccessUser, UserType } from '@argos/types';
import { Alert, Button, DatePicker, FormField, Input, Modal, RadioGroup } from '@/components/ui';
import ClientMultiSelector from '@/modules/shared/ClientMultiSelector';
import { accessApi } from './accessApi';

interface InviteUserModalProps {
  onInvited: (user: AccessUser) => void;
  onClose: () => void;
}

const TYPE_OPTIONS = [
  { value: 'external', label: 'Client user', description: 'Sees only the clients and screens you give them.' },
  { value: 'internal', label: 'StatBid staff', description: 'Sees every client; gets permissions like any staff member.' },
];

/** The chosen day's end, local time, as the instant access stops. */
const endOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59);

export const InviteUserModal: React.FC<InviteUserModalProps> = ({ onInvited, onClose }) => {
  const emailId = useId();
  const [email, setEmail] = useState('');
  const [userType, setUserType] = useState<UserType>('external');
  const [clientIds, setClientIds] = useState<string[]>([]);
  const [expiry, setExpiry] = useState<Date | undefined>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const canSubmit = emailValid && (userType === 'internal' || clientIds.length > 0);

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const user = await accessApi.invite({
        email: email.trim(),
        userType,
        clientIds: userType === 'external' ? clientIds : [],
        accessExpiresAt: expiry ? endOfDay(expiry).toISOString() : null,
      });
      onInvited(user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      busy={saving}
      title="Invite someone"
      description="They sign in with Google using exactly this email. Nothing is sent; tell them Argos is ready."
      footer={
        <>
          <Button variant="soft" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} isLoading={saving} disabled={!canSubmit}>
            Invite
          </Button>
        </>
      }
    >
      <div className="space-y-md-2">
        {error && <Alert variant="error">{error}</Alert>}
        <FormField label="Email" htmlFor={emailId} required error={email && !emailValid ? 'Enter a valid email address.' : undefined}>
          <Input
            id={emailId}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@company.com"
            invalid={Boolean(email) && !emailValid}
            autoFocus
          />
        </FormField>
        <FormField label="Who is this?">
          <RadioGroup options={TYPE_OPTIONS} value={userType} onChange={(v) => setUserType(v as UserType)} appearance="card" />
        </FormField>
        {userType === 'external' && (
          <ClientMultiSelector
            value={clientIds}
            onChange={setClientIds}
            hint="Required. They see nothing from any other client."
          />
        )}
        <FormField label="Access ends" hint="Optional. Access stops at the end of this day.">
          <DatePicker value={expiry} onChange={setExpiry} minDate={new Date()} placeholder="No end date" />
        </FormField>
      </div>
    </Modal>
  );
};

export default InviteUserModal;
