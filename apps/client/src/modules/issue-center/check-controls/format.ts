// apps/client/src/modules/issue-center/check-controls/format.ts
import type { CheckDeliveryMode, CheckRunSummary, CheckSchedule, IsoWeekday, IssueSeverity } from '@argos/types';
import type { BadgeVariant } from '@/components/ui';

export const DELIVERY_MODE_LABEL: Record<CheckDeliveryMode, string> = {
  off: 'Off — store issues only',
  test: 'Test — #test-channel, no tags',
  uat: 'UAT — #_alerts_uat',
  live: 'Live — client channels',
};

export const SUPPRESS_REASON_LABEL: Record<string, string> = {
  delivery_off: 'Not sent — delivery off',
  muted: 'Not sent — muted',
  notify_day: 'Not sent — not a notify day',
  no_channel: 'Not sent — no Slack channel',
};

export const SEVERITY_VARIANT: Record<IssueSeverity, BadgeVariant> = {
  critical: 'error',
  high: 'warning',
  medium: 'warning',
  low: 'neutral',
};

export const DAY_LABELS: Array<{ day: IsoWeekday; short: string; long: string }> = [
  { day: 1, short: 'Mon', long: 'Monday' },
  { day: 2, short: 'Tue', long: 'Tuesday' },
  { day: 3, short: 'Wed', long: 'Wednesday' },
  { day: 4, short: 'Thu', long: 'Thursday' },
  { day: 5, short: 'Fri', long: 'Friday' },
  { day: 6, short: 'Sat', long: 'Saturday' },
  { day: 7, short: 'Sun', long: 'Sunday' },
];

export const ALL_DAYS: IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];

const pad = (n: number) => String(n).padStart(2, '0');

export function runTimeLabel(schedule: CheckSchedule): string {
  const [h = '00', m = '00'] = schedule.time.split(':');
  return schedule.frequency === 'hourly' ? `:${m} every hour` : `${pad(Number(h))}:${m} UTC`;
}

export function scheduleLabel(schedule: CheckSchedule): string {
  const time = runTimeLabel(schedule);
  if (schedule.frequency === 'hourly') return `Hourly · ${time.replace(' every hour', '')}`;
  if (schedule.frequency === 'daily') return `Daily · ${time}`;
  const days = [...(schedule.weekdays ?? [])].sort((a, b) => a - b);
  const names = days.map((d) => DAY_LABELS[d - 1]!.short);
  return `${days.length === 1 ? `Every ${DAY_LABELS[days[0]! - 1]!.long}` : names.join(', ')} · ${time}`;
}

/** "Every Monday at 20:00 UTC", "Every weekday at …", "Every run at …". */
export function notifyDaysText(days: IsoWeekday[] | null, schedule: CheckSchedule): string {
  const at = `at ${runTimeLabel(schedule)}`;
  const selected = days ? [...days].sort((a, b) => a - b) : null;
  if (!selected || selected.length === 7) return `Every run ${at}`;
  if (selected.length === 0) return 'No notification days selected';
  if (selected.join() === '1,2,3,4,5') return `Every weekday ${at}`;
  if (selected.join() === '6,7') return `Every weekend day ${at}`;
  const names = selected.map((d) => DAY_LABELS[d - 1]!.long);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `Every ${list} ${at}`;
}

export function formatUtc(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  const now = new Date();
  const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
  const sameDay =
    date.getUTCFullYear() === now.getUTCFullYear() &&
    date.getUTCMonth() === now.getUTCMonth() &&
    date.getUTCDate() === now.getUTCDate();
  if (sameDay) return `Today, ${time}`;
  const month = date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${month} ${date.getUTCDate()}, ${time}`;
}

export function muteRemaining(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'expired';
  const hours = Math.ceil(ms / 3_600_000);
  return hours < 48 ? `${hours}h left` : `${Math.ceil(hours / 24)}d left`;
}

export function runOutcomeLabel(run: CheckRunSummary): string {
  if (run.status === 'queued') return 'Queued';
  if (run.status === 'running') return 'Running…';
  if (run.status === 'failed') return 'Failed';
  const posted = run.deliveriesSent > 0 ? ` · posted to ${run.deliveriesSent}` : '';
  const dry = run.environment === 'development' ? ' (dry run)' : '';
  return `${run.issuesFound} issue${run.issuesFound === 1 ? '' : 's'}${dry}${posted}`;
}

export const isInFlight = (run: CheckRunSummary | null | undefined) =>
  run?.status === 'queued' || run?.status === 'running';
