// apps/client/src/modules/issue-center/check-controls/ClientSettingsModal.tsx
import React, { useState } from 'react';
import type { CheckClientRow, CheckMuteDuration, CheckSchedule, IsoWeekday } from '@argos/types';

import { Alert, Badge, Button, FormField, Input, Modal, RadioGroup } from '@/components/ui';
import { checkControlsApi } from './api';
import { ALL_DAYS, formatUtc, notifyDaysText } from './format';
import { DayPicker } from './DayPicker';

type MuteChoice = 'keep' | 'unmute' | CheckMuteDuration;

/** One client's notify days, extra Slack tag and mute for this check. */
export const ClientSettingsModal: React.FC<{
  checkId: string;
  schedule: CheckSchedule;
  client: CheckClientRow;
  onClose: () => void;
  onSaved: () => Promise<void>;
}> = ({ checkId, schedule, client, onClose, onSaved }) => {
  const [days, setDays] = useState<IsoWeekday[]>(client.notifyDays ?? [...ALL_DAYS]);
  const [handle, setHandle] = useState(client.additionalSlackHandle ?? '');
  const [mute, setMute] = useState<MuteChoice>('keep');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const muted = client.mutedUntil !== null;
  const muteOptions = muted
    ? [
        { value: 'keep', label: `Keep muted until ${formatUtc(client.mutedUntil)}` },
        { value: 'unmute', label: 'Unmute' },
      ]
    : [
        { value: 'keep', label: 'Not muted' },
        { value: '24h', label: 'Mute for 24 hours' },
        { value: '7d', label: 'Mute for 7 days' },
      ];

  async function save() {
    if (days.length === 0) {
      setError('Pick at least one notify day, or switch the client off instead.');
      return;
    }
    setSaving(true);
    try {
      const notifyDays = days.length === 7 ? null : days;
      const additionalSlackHandle = handle.trim() || null;
      const daysChanged = JSON.stringify(notifyDays) !== JSON.stringify(client.notifyDays);
      const handleChanged = additionalSlackHandle !== client.additionalSlackHandle;
      if (daysChanged || handleChanged) {
        await checkControlsApi.updateClient(checkId, client.websiteId, {
          ...(daysChanged ? { notifyDays } : {}),
          ...(handleChanged ? { additionalSlackHandle } : {}),
        });
      }
      if (mute === '24h' || mute === '7d') await checkControlsApi.muteClient(checkId, client.websiteId, mute);
      if (mute === 'unmute') await checkControlsApi.unmuteClient(checkId, client.websiteId);
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save the client settings');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={client.websiteName}
      description={client.clientName !== client.websiteName ? client.clientName : undefined}
      size="md"
      busy={saving}
      closeOnOutsideClick={false}
      footer={
        <>
          <Button variant="soft" onClick={onClose}>Cancel</Button>
          <Button onClick={save} isLoading={saving}>Save</Button>
        </>
      }
    >
      {error && <Alert variant="error" onDismiss={() => setError(null)}>{error}</Alert>}
      <FormField label="Notify on" hint={notifyDaysText(days, schedule)}>
        <DayPicker days={days} onChange={setDays} />
      </FormField>
      <FormField label="Tagged on live delivery">
        {client.notifySlackId ? (
          <Badge size="sm" appearance="soft" icon={null} variant="info" className="self-start">
            {client.notifyName ?? client.notifySlackId}
          </Badge>
        ) : (
          <span className="text-body-xs text-text-caption">No one assigned in client management</span>
        )}
      </FormField>
      <FormField label="Also tag (Slack member ID)" hint="For example U01ABCDEF">
        {({ id, invalid, describedBy }) => (
          <Input
            id={id}
            invalid={invalid}
            aria-describedby={describedBy}
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
            placeholder="U01ABCDEF"
            className="w-[200px] font-mono"
          />
        )}
      </FormField>
      <FormField label="Mute" hint="Muting stops Slack posts only; the check keeps recording issues.">
        <RadioGroup options={muteOptions} value={mute} onChange={(v) => setMute(v as MuteChoice)} />
      </FormField>
    </Modal>
  );
};
