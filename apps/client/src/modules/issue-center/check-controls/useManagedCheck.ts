// apps/client/src/modules/issue-center/check-controls/useManagedCheck.ts
import { useCallback, useEffect, useState } from 'react';
import type { CheckDetail, CheckSummary } from '@argos/types';
import { checkControlsApi } from './api';
import { isInFlight } from './format';

const POLL_MS = 5000;

/**
 * The check's platform config (schedule, delivery, per-client settings) for the
 * admin controls. `checkId` null skips loading, for readers without admin.
 */
export function useManagedCheck(checkId: string | null) {
  const [detail, setDetail] = useState<CheckDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!checkId) return;
    try {
      setDetail(await checkControlsApi.getCheck(checkId));
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load the check settings');
    }
  }, [checkId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // While a run is queued or running, refresh until it finishes.
  const inFlight = isInFlight(detail?.check.lastRun);
  useEffect(() => {
    if (!inFlight) return undefined;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [inFlight, reload]);

  /** Apply the check row a PUT returned, without a full reload. */
  const setCheck = useCallback((check: CheckSummary) => {
    setDetail((prev) => prev && { ...prev, check });
  }, []);

  return { detail, loadError, reload, setCheck };
}
