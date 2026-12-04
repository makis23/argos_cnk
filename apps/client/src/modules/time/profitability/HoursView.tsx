// apps/client/src/modules/time/profitability/HoursView.tsx
import { api } from '@/lib/api';
import { useEffect, useState } from 'react';
import type { HoursReport, HoursReportRow } from '@argos/types';
import { DataTable, Section, StatTile } from '@/components/ui';
import { formatMonth } from '../forecasting/forecastingFormat';
import { ROLE_COLUMNS, hrs } from './profitabilityFormat';

/** "logged / expected" for one role; Unassigned has no expected figure. */
function RoleCell({ row, role }: { row: HoursReportRow; role: (typeof ROLE_COLUMNS)[number]['role'] }) {
  const r = row.roles[role];
  if (r.loggedHours === 0 && (r.expectedHours ?? 0) === 0) return <span className="text-text-caption">—</span>;
  const over = r.expectedHours !== null && r.loggedHours > r.expectedHours;
  return (
    <span className={over ? 'text-text-warning-strong' : undefined}>
      {hrs(r.loggedHours)}{r.expectedHours !== null && <span className="text-text-caption">{` / ${hrs(r.expectedHours)}`}</span>}
    </span>
  );
}

/** Who logged the hours on a row, most first, with the roles their time counted toward. */
function People({ row }: { row: HoursReportRow }) {
  if (row.people.length === 0) return <span className="text-text-caption">No hours logged</span>;
  const label = (role: string) => ROLE_COLUMNS.find((c) => c.role === role)?.label ?? role;
  return (
    <ul className="space-y-0.5 text-body-xs">
      {row.people.map((p) => (
        <li key={p.profileId}>
          <span className="text-text-primary">{`${p.name} · ${hrs(p.loggedHours)} h`}</span>
          <span className="text-text-caption">
            {` (${Object.entries(p.byRole).map(([role, h]) => `${label(role)} ${hrs(h)}`).join(', ')})`}
          </span>
        </li>
      ))}
    </ul>
  );
}

const roleColumns = ROLE_COLUMNS.map(({ role, label }) => ({
  header: label,
  accessor: (r: HoursReportRow) => <RoleCell row={r} role={role} />,
  align: 'right' as const,
}));

/**
 * Hours by client: expected hours by role against logged hours by role and by person, for every Time
 * user. Hours only, by design: the endpoint carries no invoice, cost, rate or margin.
 */
export default function HoursView({ month }: { month: string }) {
  const [report, setReport] = useState<HoursReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    api.get<HoursReport>(`/time/profitability-hours?month=${month}`)
      .then(setReport)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [month]);

  const t = report?.total;
  const rows = (report?.clients ?? []).map((c) => ({ ...c.client, websites: c.websites }));

  return (
    <div className="space-y-4">
      {error && <p className="text-sm text-text-error">{error}</p>}
      {report && !report.forecastSnapshotted && (
        <p className="text-sm text-text-warning-strong">
          {`${formatMonth(month)} has no forecast yet, so expected hours read 0.`}
        </p>
      )}
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-3">
        <StatTile label="Expected hours" value={t ? hrs(t.expectedHours) : '—'} />
        <StatTile
          label="Logged hours"
          value={t ? hrs(t.loggedHours) : '—'}
          valueCaption={t && t.expectedHours > 0 ? `${Math.round((t.loggedHours / t.expectedHours) * 100)}% of expected` : undefined}
        />
        <StatTile label="Unassigned hours" value={t ? hrs(t.roles.UNASSIGNED.loggedHours) : '—'} hint="Hours logged by someone with no role on that client" />
      </div>
      <Section
        title="Clients"
        description="Each role's logged / expected hours. Open a client for its websites and who logged the time. Hours count toward the role the person held on that website on the day they logged them."
        padded={false}
      >
        <DataTable<HoursReportRow & { websites: HoursReportRow[] }>
          keyField="clientRecordId"
          data={rows}
          loading={loading}
          emptyMessage="No expected or logged client hours this month."
          expandableContent={(c) => (
            <div className="space-y-3 p-3">
              <div>
                <p className="mb-1 text-body-xs font-medium text-text-subtitle">Who logged time</p>
                <People row={c} />
              </div>
              <DataTable<HoursReportRow>
                keyField="websiteId"
                data={c.websites}
                columns={[
                  { header: 'Website', accessor: (w) => w.websiteName },
                  { header: 'Expected', accessor: (w) => hrs(w.expectedHours), align: 'right' },
                  { header: 'Logged', accessor: (w) => hrs(w.loggedHours), align: 'right' },
                  ...roleColumns,
                  { header: 'People', accessor: (w) => <People row={w} /> },
                ]}
              />
            </div>
          )}
          columns={[
            { header: 'Client', accessor: 'clientName', sortable: true },
            { header: 'Expected', accessor: (c) => hrs(c.expectedHours), sortValue: (c) => c.expectedHours, sortable: true, align: 'right' },
            { header: 'Logged', accessor: (c) => hrs(c.loggedHours), sortValue: (c) => c.loggedHours, sortable: true, align: 'right' },
            {
              header: '% of expected',
              accessor: (c) => (c.expectedHours > 0 ? `${Math.round((c.loggedHours / c.expectedHours) * 100)}%` : '—'),
              sortValue: (c) => (c.expectedHours > 0 ? c.loggedHours / c.expectedHours : -1),
              sortable: true,
              align: 'right',
            },
            ...roleColumns,
          ]}
        />
      </Section>
    </div>
  );
}
