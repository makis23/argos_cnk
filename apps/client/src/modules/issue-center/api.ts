// apps/client/src/modules/issue-center/api.ts
import type {
  IssueCenterDashboard,
  IssueCenterListFilters,
  IssueCenterListResult,
  IssueCheckDefinition,
  IssueCheckRow,
  IssueCheckRunRow,
  IssueChecksResult,
  IssueRow,
  IssueWebsiteCount,
} from '@argos/types';
import { api } from '@/lib/api';

// A failed request throws ApiError. Status 503 means this environment has no issue data yet
// (worth saying plainly, not as a red failure); 404 means the issue or check doesn't exist.
const get = <T>(path: string, signal?: AbortSignal): Promise<T> => api.get<T>(`/issue-center${path}`, { signal });

export const fetchDashboard = (days: number, websiteId: string | undefined, signal?: AbortSignal) =>
  get<IssueCenterDashboard>(
    `/dashboard?days=${days}${websiteId ? `&websiteId=${encodeURIComponent(websiteId)}` : ''}`,
    signal,
  );

export function fetchIssues(
  filters: IssueCenterListFilters,
  signal?: AbortSignal,
): Promise<IssueCenterListResult> {
  const query = new URLSearchParams();
  // 'all' is the screen's word for no filter, so it never reaches the server.
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== '' && value !== 'all') query.set(key, String(value));
  });
  return get<IssueCenterListResult>(`/issues?${query.toString()}`, signal);
}

export const fetchIssue = (fingerprint: string, signal?: AbortSignal) =>
  get<IssueRow>(`/issues/${encodeURIComponent(fingerprint)}`, signal);

export const fetchModuleChecks = (
  module: string,
  websiteId: string | undefined,
  signal?: AbortSignal,
) =>
  get<IssueChecksResult>(
    `/modules/${encodeURIComponent(module)}/checks${websiteId ? `?websiteId=${encodeURIComponent(websiteId)}` : ''}`,
    signal,
  );

export const fetchCheck = (id: string, websiteId: string | undefined, signal?: AbortSignal) =>
  get<{
    check: IssueCheckRow;
    definition: IssueCheckDefinition;
    issues: IssueRow[];
    runHistory: IssueCheckRunRow[];
  }>(
    `/checks/${encodeURIComponent(id)}${websiteId ? `?websiteId=${encodeURIComponent(websiteId)}` : ''}`,
    signal,
  );

export const fetchWebsiteCounts = (signal?: AbortSignal) =>
  get<IssueWebsiteCount[]>('/website-counts', signal);
