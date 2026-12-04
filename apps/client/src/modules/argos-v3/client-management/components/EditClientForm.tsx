// apps/client/src/modules/argos-v3/client-management/components/EditClientForm.tsx
import React, { useState } from 'react';
import type { Client2, CreateClientRequest } from '@argos/types';
import { Alert, Button, Dropdown, FormField, Input } from '@/components/ui';
import { api } from '@/lib/api';
import { BUSINESS_TYPES } from './ClientForm';

interface EditClientFormProps {
  client: Client2;
  onSaved: () => void;
  onCancel: () => void;
}

const BUSINESS_TYPE_OPTIONS = BUSINESS_TYPES.map((type) => ({ value: type, label: type }));
const STATUS_OPTIONS = [
  { value: 'Active', label: 'Active' },
  { value: 'Inactive', label: 'Inactive' },
];

/** Edits the client-level fields: the ones set when the client was added, plus its status. */
const EditClientForm: React.FC<EditClientFormProps> = ({ client, onSaved, onCancel }) => {
  const [name, setName] = useState(client.name);
  const [businessType, setBusinessType] = useState(client.business_type ?? '');
  const [status, setStatus] = useState(client.status);
  const [errors, setErrors] = useState<{ name?: string; businessType?: string }>({});
  const [saveError, setSaveError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const validate = (): boolean => {
    const newErrors: { name?: string; businessType?: string } = {};
    const trimmed = name.trim();

    if (!trimmed) newErrors.name = 'Client name is required';
    else if (trimmed.length < 2) newErrors.name = 'Client name must be at least 2 characters';
    else if (trimmed.length > 255) newErrors.name = 'Client name must be 255 characters or fewer';

    if (!businessType) newErrors.businessType = 'Business type is required';

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    setIsSaving(true);
    setSaveError('');
    try {
      const body: CreateClientRequest = {
        name: name.trim(),
        business_type: businessType as CreateClientRequest['business_type'],
        status: status as CreateClientRequest['status'],
      };
      await api.patch(`/argos-v3/clients/${client.record_id}`, body);
      onSaved();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to update client');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="bg-ui-background rounded-lg shadow-sm p-md-2 border border-border">
      <div className="mb-md-2">
        <h2 className="text-heading-md text-text-primary font-medium mb-xs">Edit Client</h2>
        <p className="text-body-sm text-text-subtitle">
          Client-level details. Website settings are edited from View Client.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-md-2">
        {saveError && <Alert variant="error">{saveError}</Alert>}

        <FormField label="Client Name" required error={errors.name}>
          {({ id, invalid, describedBy }) => (
            <Input
              id={id}
              invalid={invalid}
              aria-describedby={describedBy}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </FormField>

        <FormField label="Business Type" required error={errors.businessType}>
          {({ id, invalid }) => (
            <Dropdown
              id={id}
              invalid={invalid}
              options={BUSINESS_TYPE_OPTIONS}
              value={businessType}
              onChange={setBusinessType}
              placeholder="Select Business Type"
            />
          )}
        </FormField>

        <FormField label="Status" hint="Inactive clients drop out of the client pickers across Argos.">
          {({ id }) => <Dropdown id={id} options={STATUS_OPTIONS} value={status} onChange={setStatus} />}
        </FormField>

        <div className="flex justify-end gap-sm pt-md">
          <Button type="button" variant="soft" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" isLoading={isSaving} disabled={isSaving}>
            Save
          </Button>
        </div>
      </form>
    </div>
  );
};

export default EditClientForm;
