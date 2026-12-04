// apps/client/src/modules/admin/permission-manager/HistoryTab.tsx
import React, { useEffect, useMemo, useState } from 'react';
import type { AccessChangeEntry, GrantableKey } from '@argos/types';
import { Alert, DataTable } from '@/components/ui';
import type { DataTableColumn } from '@/components/ui';
import { accessApi } from './accessApi';
import { describeChange, subjectOf } from './describeChange';

interface HistoryTabProps {
  keys: GrantableKey[];
  clientNames: Map<string, string>;
  /** Bumped by the parent after a change, so the list reloads. */
  version: number;
}

/** Every recorded access change, newest first (the latest 300). */
export const HistoryTab: React.FC<HistoryTabProps> = ({ keys, clientNames, version }) => {
  const [entries, setEntries] = useState<AccessChangeEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const labels = useMemo(() => new Map(keys.map((k) => [k.key, k.label])), [keys]);

  useEffect(() => {
    setLoading(true);
    accessApi
      .changes()
      .then(setEntries)
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, [version]);

  const columns: DataTableColumn<AccessChangeEntry>[] = [
    {
      header: 'When (UTC)',
      accessor: (e) => e.occurredAtUtc.slice(0, 16).replace('T', ' '),
      className: 'whitespace-nowrap tabular-nums',
    },
    { header: 'Who', accessor: (e) => subjectOf(e) },
    { header: 'What', accessor: (e) => describeChange(e, labels, clientNames) },
    { header: 'By', accessor: (e) => e.changedByName ?? (e.changedById === null ? 'System' : `User #${e.changedById}`) },
  ];

  return (
    <div className="space-y-md-2">
      {error && <Alert variant="error">{error}</Alert>}
      <DataTable keyField="id" data={entries} columns={columns} loading={loading} pageSize={50} itemLabel="changes" emptyMessage="No changes recorded yet." />
    </div>
  );
};

export default HistoryTab;
