// apps/client/src/modules/shared/ClientMultiSelector.tsx
import React, { useEffect, useId, useState } from 'react';
import type { FilterClientOption, FilterScope } from '@argos/types';
import { FormField, MultiSelect } from '@/components/ui';
import { api } from '@/lib/api';
import { scopeQueryString } from './filterScope';

interface ClientMultiSelectorProps {
  /** clients.id values. */
  value: string[];
  onChange: (clientIds: string[]) => void;
  /** Narrows the list on the server, as ClientSelector's scope does. */
  scope?: FilterScope;
  label?: React.ReactNode;
  hint?: React.ReactNode;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
}

/**
 * The shared client picker for choosing several clients (ClientSelector picks
 * one). Same list, from the same endpoint, so every screen offers the same clients.
 */
const ClientMultiSelector: React.FC<ClientMultiSelectorProps> = ({
  value,
  onChange,
  scope,
  label = 'Clients',
  hint,
  placeholder = 'Select clients',
  disabled = false,
  invalid = false,
  className,
}) => {
  const id = useId();
  const [clients, setClients] = useState<FilterClientOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // A string key, so a scope object rebuilt on every render doesn't refetch.
  const query = scopeQueryString(scope);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .get<FilterClientOption[]>(`/shared/filters/clients${query}`)
      .then((list) => !cancelled && setClients(list))
      .catch((err: Error) => !cancelled && setError(err.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [query]);

  // Keep selected clients visible even if the scope no longer lists them, so a value is never silently dropped.
  const known = new Set(clients.map((c) => c.id));
  const options = [
    ...clients.map((c) => ({ value: c.id, label: c.name })),
    ...value.filter((v) => !known.has(v)).map((v) => ({ value: v, label: `Client ${v}` })),
  ];

  return (
    <FormField label={label} htmlFor={id} hint={hint} error={error ?? undefined} className={className}>
      <MultiSelect
        id={id}
        options={options}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        searchable
        searchPlaceholder="Search clients"
        itemLabel="client"
        loading={loading}
        disabled={disabled}
        invalid={invalid || Boolean(error)}
      />
    </FormField>
  );
};

export default ClientMultiSelector;
