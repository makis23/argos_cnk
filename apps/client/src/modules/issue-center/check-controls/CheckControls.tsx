// apps/client/src/modules/issue-center/check-controls/CheckControls.tsx
import React, { useState } from 'react';
import { FlaskConical, Play } from 'lucide-react';
import type { CheckDeliveryMode } from '@argos/types';

import { Alert, Button, ConfirmDialog, Dropdown, Section, Skeleton, Toggle } from '@/components/ui';
import { checkControlsApi } from './api';
import { DELIVERY_MODE_LABEL, formatUtc, isInFlight, runOutcomeLabel, scheduleLabel } from './format';
import type { useManagedCheck } from './useManagedCheck';
import { ScheduleModal } from './ScheduleModal';
import { RunModal } from './RunModal';
import { TestRunModal } from './TestRunModal';

const DELIVERY_OPTIONS = (Object.keys(DELIVERY_MODE_LABEL) as CheckDeliveryMode[]).map((mode) => ({
  value: mode,
  label: DELIVERY_MODE_LABEL[mode],
}));

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex min-w-[180px] flex-1 flex-col gap-xs">
    <span className="text-body-xs font-medium text-text-subtitle">{label}</span>
    <div className="flex min-h-[32px] items-center gap-sm text-body-sm text-text-primary">{children}</div>
  </div>
);

/**
 * Whether and when the check runs, where its issues are posted, and the
 * manual run / test run actions. Issue Center admins only.
 */
export const CheckControls: React.FC<{ managed: ReturnType<typeof useManagedCheck> }> = ({ managed }) => {
  const { detail, loadError, reload, setCheck } = managed;
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'enabled' | 'delivery' | 'run' | null>(null);
  const [confirmLive, setConfirmLive] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [runOpen, setRunOpen] = useState<number | null>(null);

  if (!detail) {
    return (
      <Section title="Controls">
        {loadError ? <Alert variant="error">{loadError}</Alert> : <Skeleton className="h-[56px] w-full" />}
      </Section>
    );
  }

  const { check, clients } = detail;
  const running = isInFlight(check.lastRun);

  async function act(kind: NonNullable<typeof busy>, fn: () => Promise<void>) {
    setBusy(kind);
    try {
      await fn();
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(null);
    }
  }

  const setEnabled = (enabled: boolean) =>
    act('enabled', async () => setCheck(await checkControlsApi.updateCheck(check.id, { enabled })));

  const setDelivery = (deliveryMode: CheckDeliveryMode) =>
    act('delivery', async () => setCheck(await checkControlsApi.updateCheck(check.id, { deliveryMode })));

  const runNow = () =>
    act('run', async () => {
      await checkControlsApi.runNow(check.id);
      await reload();
    });

  return (
    <Section
      title="Controls"
      description="Visible to Issue Center admins only."
      actions={
        <>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<FlaskConical className="h-4 w-4" strokeWidth={1.3} />}
            onClick={() => setTestOpen(true)}
            disabled={!check.implemented}
          >
            Test run
          </Button>
          <Button
            size="sm"
            leftIcon={<Play className="h-4 w-4" strokeWidth={1.3} />}
            onClick={runNow}
            isLoading={busy === 'run'}
            disabled={!check.implemented || !check.enabled || running || busy !== null}
          >
            Run now
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-md-2">
        {actionError && <Alert variant="error" onDismiss={() => setActionError(null)}>{actionError}</Alert>}
        {!check.implemented && (
          <Alert variant="warning">This server has no code for this check, so it can&apos;t run from here.</Alert>
        )}
        {!check.enabled && (
          <Alert variant="warning">
            This check is stopped: it won&apos;t run for any client. Start it to run it or change client settings.
          </Alert>
        )}

        <div className="flex flex-wrap gap-lg">
          <Field label="Status">
            <Toggle
              enabled={check.enabled}
              onChange={setEnabled}
              disabled={busy !== null}
              label={check.enabled ? 'Running' : 'Stopped'}
            />
          </Field>
          <Field label="Slack delivery">
            <Dropdown
              className="w-[260px]"
              options={DELIVERY_OPTIONS}
              value={check.deliveryMode}
              disabled={busy !== null}
              onChange={(v) => {
                const mode = v as CheckDeliveryMode;
                if (mode === check.deliveryMode) return;
                if (mode === 'live') setConfirmLive(true);
                else void setDelivery(mode);
              }}
            />
          </Field>
          <Field label="Schedule">
            <span>{scheduleLabel(check.schedule)}</span>
            <Button variant="link" size="sm" onClick={() => setScheduleOpen(true)}>Edit</Button>
          </Field>
          <Field label="Next run">{check.enabled ? formatUtc(check.nextRunAt) : '—'}</Field>
          <Field label="Last run">
            {check.lastRun ? (
              <Button variant="link" size="sm" onClick={() => setRunOpen(check.lastRun!.id)}>
                {formatUtc(check.lastRun.startedAt)} · {runOutcomeLabel(check.lastRun)}
              </Button>
            ) : (
              'Never'
            )}
          </Field>
        </div>
      </div>

      <ConfirmDialog
        open={confirmLive}
        onCancel={() => setConfirmLive(false)}
        onConfirm={() => {
          setConfirmLive(false);
          void setDelivery('live');
        }}
        title="Post to client channels?"
        message="Live delivery posts this check's issues to every enabled client's Slack channel and tags their team."
        confirmLabel="Go live"
      />
      {scheduleOpen && (
        <ScheduleModal open onClose={() => setScheduleOpen(false)} check={check} onSaved={setCheck} />
      )}
      <TestRunModal
        open={testOpen}
        onClose={() => setTestOpen(false)}
        checkId={check.id}
        checkName={check.name}
        clients={clients}
      />
      <RunModal runId={runOpen} onClose={() => setRunOpen(null)} checkName={check.name} />
    </Section>
  );
};
