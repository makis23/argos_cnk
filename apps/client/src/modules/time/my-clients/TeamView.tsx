// apps/client/src/modules/time/my-clients/TeamView.tsx
import { api } from '@/lib/api';
import { useEffect, useState } from 'react';
import type { DataTableColumn } from '@/components/ui';
import type { MyClientsTeamRow, MyClientsTeamView } from '@argos/types';
import { Alert, DataTable, Progress, Section } from '@/components/ui';
import { formatMonth, paceTone, pctOfForecast } from '../forecasting/forecastingFormat';

interface Props {
  month: string;
  /** Opens one person's page on the Person tab. */
  onOpenPerson: (profileId: number) => void;
}

const h = (v: number | null) => (v === null ? '—' : v.toFixed(1));
const share = (part: number, whole: number | null) => (whole ? Math.round((part / whole) * 100) : null);

/** A share of hours as a percentage, flagged once it passes 100%. */
function Booked({ value }: { value: number | null }) {
  if (value === null) return <>—</>;
  return <span className={value > 100 ? 'text-text-warning-strong' : undefined}>{`${value}%`}</span>;
}

/**
 * The My Clients Team tab (Time admins): everyone's expected client hours for the month from their
 * roles, against their set hours and their usual hours, with logged hours and pace. Hours only.
 */
export default function TeamView({ month, onOpenPerson }: Props) {
  const [view, setView] = useState<MyClientsTeamView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    api.get<MyClientsTeamView>(`/time/my-clients/team?month=${month}`)
      .then(setView)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [month]);

  const monthName = formatMonth(month);
  const columns: DataTableColumn<MyClientsTeamRow>[] = [
    { header: 'Person', accessor: 'displayName', sortable: true },
    { header: 'Set hrs/wk', accessor: (r) => h(r.setWeeklyHours), sortValue: (r) => r.setWeeklyHours, sortable: true, align: 'right' },
    { header: 'Usual hrs/wk', accessor: (r) => h(r.usualWeeklyHours), sortValue: (r) => r.usualWeeklyHours, sortable: true, align: 'right' },
    { header: 'Expected hours', accessor: (r) => h(r.forecastHours), sortValue: (r) => r.forecastHours, sortable: true, align: 'right' },
    {
      header: 'Of set hours',
      accessor: (r) => <Booked value={share(r.forecastHours, r.setHours)} />,
      sortValue: (r) => share(r.forecastHours, r.setHours),
      sortable: true,
      align: 'right',
    },
    {
      header: 'Of usual hours',
      accessor: (r) => <Booked value={share(r.forecastHours, r.capacityHours)} />,
      sortValue: (r) => share(r.forecastHours, r.capacityHours),
      sortable: true,
      align: 'right',
    },
    { header: 'Logged', accessor: (r) => h(r.loggedHours), sortValue: (r) => r.loggedHours, sortable: true, align: 'right' },
    { header: 'Expected by today', accessor: (r) => h(r.expectedByToday), sortValue: (r) => r.expectedByToday, sortable: true, align: 'right' },
    {
      header: 'Pace',
      accessor: (r) => (r.forecastHours
        ? (
          <Progress
            size="sm"
            className="min-w-[120px]"
            value={Math.min(100, (r.loggedHours / r.forecastHours) * 100)}
            valueLabel={pctOfForecast(r.loggedHours, r.forecastHours)}
            tone={paceTone(r.loggedHours, r.forecastHours, r.expectedByToday)}
          />
        )
        : null),
    },
  ];

  return (
    <>
      {error && <Alert variant="error">{error}</Alert>}
      {view && !view.forecastSnapshotted && (
        <Alert variant="warning">
          {`${monthName}'s forecast hasn't been calculated yet, so expected hours read 0. A Time admin snapshots it under Time → Profitability → Monthly forecast.`}
        </Alert>
      )}
      <Section
        title="Team"
        description={`Each person's expected client hours for ${monthName}: their share of the forecast of every role they hold. "Of set hours" compares them with the expected hours per week on the person's rate, "Of usual hours" with what they averaged over the last 13 weeks. Open a person for their clients.`}
        padded={false}
      >
        <DataTable<MyClientsTeamRow>
          keyField="profileId"
          data={(view?.rows ?? []).slice().sort((a, b) => (share(b.forecastHours, b.setHours) ?? -1) - (share(a.forecastHours, a.setHours) ?? -1))}
          loading={loading}
          emptyMessage="No active team members with an Argos account."
          onRowClick={(r) => onOpenPerson(r.profileId)}
          columns={columns}
        />
      </Section>
    </>
  );
}
