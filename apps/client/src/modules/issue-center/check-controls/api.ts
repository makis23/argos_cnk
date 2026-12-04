// apps/client/src/modules/issue-center/check-controls/api.ts
//
// The checks platform's controls, mounted for Issue Center admins only
// (server: checkModulePermission('issue-center', 'admin')).
import type {
  CheckDetail,
  CheckMuteDuration,
  CheckRunDetail,
  CheckRunSummary,
  CheckSummary,
  CheckTestRunDetail,
  CheckTestRunRequest,
  UpdateCheckClientRequest,
  UpdateCheckRequest,
} from '@argos/types';
import { api } from '@/lib/api';

const MANAGE = '/issue-center/manage';
const check = (checkId: string) => `${MANAGE}/checks/${encodeURIComponent(checkId)}`;

export const checkControlsApi = {
  getCheck: (checkId: string) => api.get<CheckDetail>(check(checkId)),

  updateCheck: (checkId: string, body: UpdateCheckRequest) =>
    api.put<CheckSummary>(check(checkId), body),

  runNow: (checkId: string) => api.post<{ runId: number }>(`${check(checkId)}/run`),

  updateClient: (checkId: string, websiteId: number, body: UpdateCheckClientRequest) =>
    api.put<null>(`${check(checkId)}/clients/${websiteId}`, body),

  muteClient: (checkId: string, websiteId: number, duration: CheckMuteDuration) =>
    api.post<{ mutedUntil: string }>(`${check(checkId)}/clients/${websiteId}/mute`, { duration }),

  unmuteClient: (checkId: string, websiteId: number) =>
    api.delete<null>(`${check(checkId)}/clients/${websiteId}/mute`),

  getRun: (runId: number) => api.get<CheckRunDetail>(`${MANAGE}/runs/${runId}`),

  /** Evaluate only: results stay on the run, nothing is written to issues or posted. */
  runTest: (checkId: string, body: CheckTestRunRequest) =>
    api.post<{ runId: number }>(`${check(checkId)}/test`, body),

  listTestRuns: (checkId: string) => api.get<CheckRunSummary[]>(`${check(checkId)}/test-runs`),

  getTestRun: (runId: number) => api.get<CheckTestRunDetail>(`${MANAGE}/test-runs/${runId}`),
};
