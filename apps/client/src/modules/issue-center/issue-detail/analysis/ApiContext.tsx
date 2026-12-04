// apps/client/src/modules/issue-center/issue-detail/analysis/ApiContext.tsx
import React, { createContext, useContext, useMemo } from 'react';
import { createIssueAnalysisApi, type IssueAnalysisApi } from './api';

/**
 * The api instance the detail page and everything under it should call.
 *
 * Child components and modals read it from here rather than importing a module
 * singleton, so the whole subtree follows the base the page was mounted on.
 */
const ApiContext = createContext<IssueAnalysisApi | null>(null);

export const IssueAnalysisApiProvider: React.FC<{ base: string; children: React.ReactNode }> = ({
  base,
  children,
}) => {
  const api = useMemo(() => createIssueAnalysisApi(base), [base]);
  return <ApiContext.Provider value={api}>{children}</ApiContext.Provider>;
};

export function useIssueAnalysisApi(): IssueAnalysisApi {
  const api = useContext(ApiContext);
  if (!api) throw new Error('useIssueAnalysisApi must be used inside IssueAnalysisApiProvider');
  return api;
}
