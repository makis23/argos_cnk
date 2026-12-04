// apps/client/src/modules/issue-center/issue-detail/analysis/api.ts
import type {
  IssueAnalysisDetail,
  IssueAnalysisProviderInfo,
  IssueAnalysisRecord,
  IssueCause,
  IssueLandingPageCheck,
  IssueProductsResult,
  RateIssueAnalysisRequest,
  RunIssueAnalysisRequest,
  SaveIssueCauseRequest,
} from '@argos/types';
import { api } from '@/lib/api';

/** Issue Center's mount of the issue-analysis router, gated on its module. */
export const ISSUE_ANALYSIS_BASE = '/issue-center/issue-analysis';

/**
 * The page's whole network surface, bound to one mounted base.
 *
 * Every call — including the ones child components and modals make — goes
 * through the instance built here (see ApiContext).
 */
export function createIssueAnalysisApi(base: string) {
  return {
    listProviders: () => api.get<IssueAnalysisProviderInfo[]>(`${base}/providers`),

    getIssue: (fingerprint: string) =>
      api.get<IssueAnalysisDetail>(`${base}/issues/${fingerprint}`),

    getProducts: (fingerprint: string) =>
      api.get<IssueProductsResult>(`${base}/issues/${fingerprint}/products`),

    checkLandingPage: (fingerprint: string, productId: string) =>
      api.post<IssueLandingPageCheck>(`${base}/issues/${fingerprint}/landing-check`, { productId }),

    saveCause: (fingerprint: string, body: SaveIssueCauseRequest) =>
      api.put<IssueCause>(`${base}/issues/${fingerprint}/cause`, body),

    runAnalysis: (fingerprint: string, body: RunIssueAnalysisRequest) =>
      api.post<IssueAnalysisRecord>(`${base}/issues/${fingerprint}/analyses`, body),

    rateAnalysis: (analysisId: number, body: RateIssueAnalysisRequest) =>
      api.put<IssueAnalysisRecord>(`${base}/analyses/${analysisId}/rating`, body),
  };
}

export type IssueAnalysisApi = ReturnType<typeof createIssueAnalysisApi>;
