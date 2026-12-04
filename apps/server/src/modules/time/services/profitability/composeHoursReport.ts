// apps/server/src/modules/time/services/profitability/composeHoursReport.ts
import type {
  AttributedRole,
  HoursReport,
  HoursReportRow,
  PersonHours,
  ProfitabilityInputs,
  RoleHoursLine,
} from '@argos/types';

const ROLES: AttributedRole[] = ['CSM', 'SEM_ANALYST', 'SEM_SPECIALIST', 'SEO_ANALYST', 'SEO_SPECIALIST', 'UNASSIGNED'];
const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/** Sums for one row before rounding: expected hours and logged minutes, by role and by person. */
interface Accumulator {
  expected: Record<AttributedRole, number>;
  minutes: Record<AttributedRole, number>;
  people: Map<number, { name: string; minutes: number; byRole: Partial<Record<AttributedRole, number>> }>;
}

function emptyAccumulator(): Accumulator {
  return {
    expected: Object.fromEntries(ROLES.map((r) => [r, 0])) as Record<AttributedRole, number>,
    minutes: Object.fromEntries(ROLES.map((r) => [r, 0])) as Record<AttributedRole, number>,
    people: new Map(),
  };
}

function merge(into: Accumulator, from: Accumulator): void {
  for (const r of ROLES) {
    into.expected[r] += from.expected[r];
    into.minutes[r] += from.minutes[r];
  }
  for (const [id, p] of from.people) {
    const target = into.people.get(id) ?? { name: p.name, minutes: 0, byRole: {} };
    target.minutes += p.minutes;
    for (const [role, m] of Object.entries(p.byRole)) {
      target.byRole[role as AttributedRole] = (target.byRole[role as AttributedRole] ?? 0) + m;
    }
    into.people.set(id, target);
  }
}

function toRow(acc: Accumulator, identity: Pick<HoursReportRow, 'clientRecordId' | 'clientName' | 'websiteId' | 'websiteName'>): HoursReportRow {
  const roles = Object.fromEntries(ROLES.map((r) => {
    const line: RoleHoursLine = {
      expectedHours: r === 'UNASSIGNED' ? null : round2(acc.expected[r]),
      loggedHours: round2(acc.minutes[r] / 60),
    };
    return [r, line];
  })) as Record<AttributedRole, RoleHoursLine>;
  const people: PersonHours[] = [...acc.people.entries()]
    .map(([profileId, p]) => ({
      profileId,
      name: p.name,
      loggedHours: round2(p.minutes / 60),
      byRole: Object.fromEntries(Object.entries(p.byRole).map(([role, m]) => [role, round2(m / 60)])),
    }))
    .sort((a, b) => b.loggedHours - a.loggedHours || a.name.localeCompare(b.name));
  return {
    ...identity,
    expectedHours: round2(ROLES.reduce((t, r) => t + acc.expected[r], 0)),
    loggedHours: round2(ROLES.reduce((t, r) => t + acc.minutes[r], 0) / 60),
    roles,
    people,
  };
}

/**
 * Hours by client (the non-admin tab): expected hours by role from the month's forecast, logged
 * hours by role and by person, per website, client and in total. Pure.
 *
 * Built from the same inputs, and so the same attribution, as the Profitability report, but it
 * reads only hours: invoice, cost and rate never reach the result, so the tab is safe for every
 * Time user. A website appears when it has expected or logged hours.
 */
export function composeHoursReport(inputs: ProfitabilityInputs): HoursReport {
  const siteName = new Map(inputs.websites.map((w) => [w.websiteId, w.name]));
  const clientOfSite = new Map(inputs.websites.map((w) => [w.websiteId, w.clientRecordId]));

  const tree = new Map<number, Map<number, Accumulator>>();
  const accFor = (clientRecordId: number, websiteId: number) => {
    const sites = tree.get(clientRecordId) ?? new Map<number, Accumulator>();
    tree.set(clientRecordId, sites);
    const acc = sites.get(websiteId) ?? emptyAccumulator();
    sites.set(websiteId, acc);
    return acc;
  };

  for (const f of inputs.forecasts) {
    const clientRecordId = clientOfSite.get(f.websiteId);
    if (clientRecordId === undefined || f.effectiveHours === 0) continue;
    accFor(clientRecordId, f.websiteId).expected[f.role] += f.effectiveHours;
  }
  for (const a of inputs.attributed) {
    const acc = accFor(a.clientRecordId, a.websiteId);
    acc.minutes[a.role] += a.minutes;
    const person = acc.people.get(a.profileId) ?? { name: a.personName, minutes: 0, byRole: {} };
    person.minutes += a.minutes;
    person.byRole[a.role] = (person.byRole[a.role] ?? 0) + a.minutes;
    acc.people.set(a.profileId, person);
  }

  const totalAcc = emptyAccumulator();
  const clients: HoursReport['clients'] = [];
  for (const [clientRecordId, sites] of tree) {
    const clientName = inputs.clientNames.get(clientRecordId) ?? `Client ${clientRecordId}`;
    const clientAcc = emptyAccumulator();
    const websites = [...sites.entries()]
      .sort((a, b) => (siteName.get(a[0]) ?? '').localeCompare(siteName.get(b[0]) ?? ''))
      .map(([websiteId, acc]) => {
        merge(clientAcc, acc);
        return toRow(acc, {
          clientRecordId, clientName, websiteId,
          websiteName: websiteId === 0 ? 'No website' : siteName.get(websiteId) ?? `Website ${websiteId}`,
        });
      });
    merge(totalAcc, clientAcc);
    clients.push({ client: toRow(clientAcc, { clientRecordId, clientName, websiteId: null, websiteName: null }), websites });
  }
  clients.sort((a, b) => a.client.clientName.localeCompare(b.client.clientName));

  return {
    month: inputs.month,
    forecastSnapshotted: inputs.forecastSnapshotted,
    clients,
    total: toRow(totalAcc, { clientRecordId: null, clientName: 'All clients', websiteId: null, websiteName: null }),
  };
}
