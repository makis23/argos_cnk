// apps/client/src/modules/admin/usage/usageApi.ts

import { api } from '@/lib/api';
import type {
  UsageDateRange,
  UsageFeatureReport,
  UsageLogin,
  UsageOverview,
  UsagePersonDetail,
  UsagePersonSummary,
  UsageWorkSession,
} from '@argos/types';

function rangeParams(range: UsageDateRange): Record<string, string> {
  return { startDate: range.startDate, endDate: range.endDate };
}

export const usageApi = {
  overview: (range: UsageDateRange): Promise<UsageOverview> =>
    api.get<UsageOverview>('/usage/overview', { query: rangeParams(range) }),

  people: (range: UsageDateRange): Promise<UsagePersonSummary[]> =>
    api.get<UsagePersonSummary[]>('/usage/people', { query: rangeParams(range) }),

  personDetail: (userId: number, range: UsageDateRange): Promise<UsagePersonDetail> =>
    api.get<UsagePersonDetail>(`/usage/people/${userId}`, { query: rangeParams(range) }),

  personDaySessions: (userId: number, date: string): Promise<UsageWorkSession[]> =>
    api.get<UsageWorkSession[]>(`/usage/people/${userId}/days/${date}`),

  features: (range: UsageDateRange): Promise<UsageFeatureReport> =>
    api.get<UsageFeatureReport>('/usage/features', { query: rangeParams(range) }),

  logins: (): Promise<UsageLogin[]> => api.get<UsageLogin[]>('/usage/logins'),

  revokeLogin: (sessionId: number): Promise<void> => api.delete<void>(`/usage/logins/${sessionId}`),

};

/** Preset ranges, computed in the browser's zone; the server re-reads them in the company zone. */
export function presetRange(days: number): UsageDateRange {
  const today = new Date();
  const end = today.toISOString().slice(0, 10);
  const start = new Date(today.getTime() - (days - 1) * 86400000).toISOString().slice(0, 10);
  return { startDate: start, endDate: end };
}
