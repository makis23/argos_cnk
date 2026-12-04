// apps/client/src/modules/issue-center/check-controls/ClientSettings.tsx
import React, { useMemo, useState } from 'react';
import { BellOff } from 'lucide-react';
import type { CheckClientRow } from '@argos/types';

import {
  Alert,
  Badge,
  Button,
  NoResults,
  SearchInput,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Toggle,
  WithTooltip,
} from '@/components/ui';
import { checkControlsApi } from './api';
import { SEVERITY_VARIANT, formatUtc, muteRemaining, notifyDaysText } from './format';
import type { useManagedCheck } from './useManagedCheck';
import { ClientSettingsModal } from './ClientSettingsModal';
import { RunModal } from './RunModal';

const HEAD = 'px-lg py-md text-left text-body-xs font-medium uppercase tracking-wide text-text-subtitle';
const CELL = 'px-lg py-md align-middle';

/**
 * Every client the check looks at, with its on/off switch and notification
 * settings. Issue Center admins only; locked while the check is stopped.
 */
export const ClientSettings: React.FC<{ managed: ReturnType<typeof useManagedCheck> }> = ({ managed }) => {
  const { detail, reload } = managed;
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<CheckClientRow | null>(null);
  const [runFor, setRunFor] = useState<number | null>(null);
  const [pending, setPending] = useState<Record<number, boolean>>({});
  const [error, setError] = useState<string | null>(null);

  const clients = detail?.clients;
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return clients ?? [];
    return (clients ?? []).filter((c) => c.websiteName.toLowerCase().includes(term) || c.clientName.toLowerCase().includes(term));
  }, [clients, search]);

  if (!detail) return null;
  const { check } = detail;
  const locked = !check.enabled;

  async function toggle(client: CheckClientRow, enabled: boolean) {
    setPending((p) => ({ ...p, [client.websiteId]: enabled }));
    try {
      await checkControlsApi.updateClient(check.id, client.websiteId, { enabled });
      await reload();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update the client');
    } finally {
      setPending(({ [client.websiteId]: _, ...rest }) => rest);
    }
  }

  return (
    <Section
      title={`Client settings (${detail.clients.length})`}
      description={locked ? 'Start the check to change client settings.' : 'Which clients this check runs for, and how they are notified.'}
      actions={<SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search clients…" className="w-[240px]" />}
      padded={false}
    >
      {error && (
        <div className="px-md-2 pb-md">
          <Alert variant="error" onDismiss={() => setError(null)}>{error}</Alert>
        </div>
      )}
      {shown.length === 0 ? (
        <div className="p-md-2">
          {search ? <NoResults query={search} onClear={() => setSearch('')} /> : <p className="text-body-sm text-text-caption">This check has no clients.</p>}
        </div>
      ) : (
        <Table className="w-full border-collapse">
          <TableHeader>
            <TableRow className="bg-container-grey">
              {['Client', 'Notify', 'Open issues', 'Last checked', 'Enabled', ''].map((h) => (
                <TableHead key={h} className={HEAD}>{h}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((client) => {
              const enabled = pending[client.websiteId] ?? client.enabled;
              const worst = client.issues[0];
              return (
                <TableRow key={client.websiteId} className="border-t border-border">
                  <TableCell className={CELL}>
                    <span className="flex flex-wrap items-center gap-xs">
                      <span className="text-body-sm font-medium text-text-primary">{client.websiteName}</span>
                      {client.clientName !== client.websiteName && (
                        <span className="text-body-xs text-text-caption">{client.clientName}</span>
                      )}
                      {client.mutedUntil && (
                        <Badge size="sm" appearance="soft" variant="warning" icon={BellOff}>
                          Muted · {muteRemaining(client.mutedUntil)}
                        </Badge>
                      )}
                      {client.lastRunStatus === 'failed' && (
                        <WithTooltip content={client.lastRunReason ?? 'The last run could not evaluate this client'}>
                          <span tabIndex={0} className="inline-flex rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary">
                            <Badge size="sm" appearance="soft" variant="error" icon={null}>Could not evaluate</Badge>
                          </span>
                        </WithTooltip>
                      )}
                    </span>
                  </TableCell>
                  <TableCell className={`${CELL} text-body-xs text-text-subtitle`}>
                    {notifyDaysText(client.notifyDays, check.schedule)}
                    {client.additionalSlackHandle && (
                      <span className="block font-mono text-text-caption">+ {client.additionalSlackHandle}</span>
                    )}
                  </TableCell>
                  <TableCell className={CELL}>
                    {worst ? (
                      <Badge size="sm" appearance="soft" icon={null} variant={SEVERITY_VARIANT[worst.severity]} className="capitalize">
                        {worst.severity}{client.issues.length > 1 ? ` · ${client.issues.length} open` : ''}
                      </Badge>
                    ) : (
                      <span className="text-body-xs text-text-caption">{client.lastRunAt ? 'None' : '—'}</span>
                    )}
                  </TableCell>
                  <TableCell className={CELL}>
                    {client.lastRunAt && check.lastRun ? (
                      <Button variant="link" size="sm" onClick={() => setRunFor(client.websiteId)}>
                        {formatUtc(client.lastRunAt)}
                      </Button>
                    ) : (
                      <span className="text-body-xs text-text-caption">{formatUtc(client.lastRunAt)}</span>
                    )}
                  </TableCell>
                  <TableCell className={CELL}>
                    <Toggle
                      size="sm"
                      enabled={enabled}
                      disabled={locked || client.websiteId in pending}
                      onChange={(next) => void toggle(client, next)}
                      aria-label={`Run for ${client.websiteName}`}
                    />
                  </TableCell>
                  <TableCell className={`${CELL} text-right`}>
                    <Button variant="ghost" size="sm" disabled={locked} onClick={() => setEditing(client)}>
                      Edit
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      {editing && (
        <ClientSettingsModal
          checkId={check.id}
          schedule={check.schedule}
          client={editing}
          onClose={() => setEditing(null)}
          onSaved={reload}
        />
      )}
      <RunModal
        runId={runFor === null ? null : check.lastRun?.id ?? null}
        websiteId={runFor ?? undefined}
        onClose={() => setRunFor(null)}
        checkName={check.name}
      />
    </Section>
  );
};
