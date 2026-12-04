// apps/client/src/modules/shared/useAvailableLabels.ts
import { useEffect, useMemo, useRef } from 'react';
import type { AvailableLabels } from '@argos/types';
import { useBaseFilters } from '@/contexts/BaseFiltersContext';
import { api } from '@/lib/api';

// How long cached labels stay valid.
const CACHE_DURATION = 25 * 60 * 1000;

const fetchPlatformLabels = (clientId: string, websiteId: string, platform: 'google' | 'microsoft') =>
  api.post<string[]>('/sem/available-labels', { clientId, websiteId, platform });

/**
 * The selected client and website's campaign labels, from the filter context's cache. Fetched
 * only when the cache has none: listing labels reads campaign data live from Google Ads and
 * Microsoft Ads, so it should run once per client and website, on the screens that need it.
 * null while there is no selection, while loading, or after a failed fetch.
 */
export function useAvailableLabels(): AvailableLabels | null {
  const { state, dispatch } = useBaseFilters();
  const { clientId, websiteId, isLoadingLabels } = state;
  const key = `${clientId}-${websiteId}`;
  const entry = clientId && websiteId ? state.labelsCache[key] : undefined;
  const fresh = Boolean(entry) && Date.now() - entry!.timestamp <= CACHE_DURATION;
  // A failed fetch is not retried until the selection changes.
  const failedKey = useRef<string | null>(null);

  useEffect(() => {
    if (!clientId || !websiteId || fresh || isLoadingLabels || failedKey.current === key) return;

    dispatch({ type: 'SET_LOADING_LABELS', payload: true });
    Promise.all([
      fetchPlatformLabels(clientId, websiteId, 'google'),
      fetchPlatformLabels(clientId, websiteId, 'microsoft'),
    ])
      .then(([google, microsoft]) => {
        const both = [
          ...google.map((label) => `${label} (Google Ads)`),
          ...microsoft.map((label) => `${label} (Microsoft Ads)`),
        ];
        dispatch({ type: 'SET_LABELS_CACHE', payload: { key, labels: { google, microsoft, both } } });
      })
      .catch((error) => {
        failedKey.current = key;
        console.error('Error fetching labels:', error);
      })
      .finally(() => dispatch({ type: 'SET_LOADING_LABELS', payload: false }));
  }, [clientId, websiteId, key, fresh, isLoadingLabels, dispatch]);

  // Same object until the cache entry changes, so callers can use it as an effect dependency.
  return useMemo(
    () => (entry && fresh ? { google: entry.google, microsoft: entry.microsoft, both: entry.both } : null),
    [entry, fresh],
  );
}
