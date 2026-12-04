// apps/client/src/modules/issue-center/check-controls/ScheduleModal.tsx
import React, { useState } from 'react';
import type { CheckSchedule, CheckScheduleFrequency, CheckSummary, IsoWeekday } from '@argos/types';

import { Alert, Button, FormField, Input, Modal, RadioGroup } from '@/components/ui';
import { checkControlsApi } from './api';
import { scheduleLabel } from './format';
import { DayPicker } from './DayPicker';

const FREQUENCIES: { value: CheckScheduleFrequency; label: string }[] = [
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
];

const pad = (n: number) => String(n).padStart(2, '0');

/** The form's draft, split so an hourly schedule edits only its minute. */
interface Draft {
  frequency: CheckScheduleFrequency;
  time: string;
  minute: string;
  weekdays: IsoWeekday[];
}

function draftOf(schedule: CheckSchedule): Draft {
  const [h = '00', m = '00'] = schedule.time.split(':');
  return {
    frequency: schedule.frequency,
    time: `${pad(Number(h))}:${pad(Number(m))}`,
    minute: String(Number(m)),
    weekdays: schedule.weekdays ?? [1],
  };
}

function scheduleOf(draft: Draft): CheckSchedule | string {
  if (draft.frequency === 'hourly') {
    const minute = Number(draft.minute);
    if (draft.minute.trim() === '' || !Number.isInteger(minute) || minute < 0 || minute > 59) {
      return 'Enter a minute between 0 and 59.';
    }
    return { frequency: 'hourly', time: `00:${pad(minute)}`, weekdays: null };
  }
  if (!/^\d{2}:\d{2}$/.test(draft.time)) return 'Enter a time.';
  if (draft.frequency === 'weekly' && draft.weekdays.length === 0) return 'Pick at least one day.';
  return {
    frequency: draft.frequency,
    time: draft.time,
    weekdays: draft.frequency === 'weekly' ? [...draft.weekdays].sort((a, b) => a - b) : null,
  };
}

/** Edits when the check runs. Every time is UTC, as the platform stores it. */
export const ScheduleModal: React.FC<{
  open: boolean;
  onClose: () => void;
  check: CheckSummary;
  onSaved: (check: CheckSummary) => void;
}> = ({ open, onClose, check, onSaved }) => {
  const [draft, setDraft] = useState<Draft>(() => draftOf(check.schedule));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const result = scheduleOf(draft);
  const preview = typeof result === 'string' ? null : scheduleLabel(result);

  async function save() {
    if (typeof result === 'string') {
      setError(result);
      return;
    }
    setSaving(true);
    try {
      onSaved(await checkControlsApi.updateCheck(check.id, { schedule: result }));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save the schedule');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Edit schedule"
      description="All times are UTC. The next run moves to the first slot of the new schedule."
      size="md"
      busy={saving}
      closeOnOutsideClick={false}
      footer={
        <>
          <Button variant="soft" onClick={onClose}>Cancel</Button>
          <Button onClick={save} isLoading={saving}>Save schedule</Button>
        </>
      }
    >
      {error && <Alert variant="error" onDismiss={() => setError(null)}>{error}</Alert>}
      <FormField label="Frequency">
        <RadioGroup
          orientation="horizontal"
          options={FREQUENCIES}
          value={draft.frequency}
          onChange={(v) => setDraft((d) => ({ ...d, frequency: v as CheckScheduleFrequency }))}
        />
      </FormField>
      {draft.frequency === 'hourly' ? (
        <FormField label="Minute past the hour" hint="0–59">
          {({ id, invalid, describedBy }) => (
            <Input
              id={id}
              invalid={invalid}
              aria-describedby={describedBy}
              type="number"
              min={0}
              max={59}
              value={draft.minute}
              onChange={(e) => setDraft((d) => ({ ...d, minute: e.target.value }))}
              className="w-[120px]"
            />
          )}
        </FormField>
      ) : (
        <FormField label="Time (UTC)">
          {({ id, invalid, describedBy }) => (
            <Input
              id={id}
              invalid={invalid}
              aria-describedby={describedBy}
              type="time"
              value={draft.time}
              onChange={(e) => setDraft((d) => ({ ...d, time: e.target.value }))}
              className="w-[140px]"
            />
          )}
        </FormField>
      )}
      {draft.frequency === 'weekly' && (
        <FormField label="Days">
          <DayPicker
            days={draft.weekdays}
            onChange={(weekdays) => setDraft((d) => ({ ...d, weekdays }))}
          />
        </FormField>
      )}
      {preview && <p className="text-body-xs text-text-caption">Runs: {preview}</p>}
    </Modal>
  );
};
