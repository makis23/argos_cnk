// apps/server/src/services/microsoft-ads-api/reports.ts
//
// Runs a Microsoft Ads report: submit, poll, download the zip, parse the CSV.

import AdmZip from 'adm-zip';
import type { MicrosoftAdsReportRequest } from '@argos/types';
import { MICROSOFT_ADS_API_VERSION, MicrosoftAdsApiError, msAdsRequest } from './client';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const reportError = (operation: string, message: string) => new MicrosoftAdsApiError(0, operation, [{ code: 0, message }], null);

type PollOptions = { pollIntervalMs?: number; maxPolls?: number };

/** Returns the report's rows keyed by column name. Success with no download URL is Microsoft's "no rows" and returns []. */
export async function runReport(request: MicrosoftAdsReportRequest, options?: PollOptions): Promise<Record<string, string>[]> {
  return toRecords(parseCsv(await runReportCsv(request, options)));
}

/** Returns the report's CSV text, starting at the column row; '' when the report has no rows. */
export async function runReportCsv(
  request: MicrosoftAdsReportRequest,
  { pollIntervalMs = 5000, maxPolls = 24 }: PollOptions = {},
): Promise<string> {
  const { ReportRequestId } = await msAdsRequest<{ ReportRequestId: string }>('reporting', `/Reporting/${MICROSOFT_ADS_API_VERSION}/GenerateReport/Submit`, {
    ReportRequest: { Format: 'Csv', ExcludeReportHeader: true, ExcludeReportFooter: true, ...request },
  });

  for (let poll = 0; poll < maxPolls; poll++) {
    await sleep(pollIntervalMs);
    const { ReportRequestStatus: status } = await msAdsRequest<{
      ReportRequestStatus: { Status: string; ReportDownloadUrl: string | null };
    }>('reporting', `/Reporting/${MICROSOFT_ADS_API_VERSION}/GenerateReport/Poll`, { ReportRequestId });

    if (status.Status === 'Pending') continue;
    if (status.Status !== 'Success') throw reportError('GenerateReport/Poll', `Report ${ReportRequestId} ended with status ${status.Status}`);
    return status.ReportDownloadUrl ? downloadCsv(status.ReportDownloadUrl) : '';
  }
  throw reportError('GenerateReport/Poll', `Report ${ReportRequestId} still pending after ${maxPolls} polls`);
}

async function downloadCsv(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw reportError('GenerateReport/Download', `Report download HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) throw reportError('GenerateReport/Download', 'Report download is not a zip');
  // @types/adm-zip resolves Buffer against another @types/node version; the bytes are the same.
  const zip = new AdmZip(buffer as unknown as ConstructorParameters<typeof AdmZip>[0]);
  const entry = zip.getEntries().find((e) => e.entryName.toLowerCase().endsWith('.csv'));
  if (!entry) throw reportError('GenerateReport/Download', 'Report zip has no CSV');
  // Drop the BOM, so callers reading column names off the first line get "TimePeriod" rather than a BOM-prefixed name.
  const csv = entry.getData().toString('utf8');
  return csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv;
}

function toRecords([header, ...rows]: string[][]): Record<string, string>[] {
  const columns = (header ?? []).map((c) => c.trim());
  return rows
    .filter((cells) => cells.length === columns.length)
    .map((cells) => Object.fromEntries(columns.map((c, i) => [c, cells[i]!.trim()])));
}

/** RFC 4180 rows: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const text = csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}
