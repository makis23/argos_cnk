// apps/client/src/modules/sem/sem-diagnostics/SemDiagnostics.tsx

import React, { useEffect, useRef } from 'react';
import { useBaseFilters } from '@/contexts/BaseFiltersContext';
import FilterPanel from '../../shared/FilterPanel';
import { useAvailableLabels } from '../../shared/useAvailableLabels';
import Waterfall from './components/WaterfallChart';
import { waterFallDiagnostics } from '../shared/lib/api';
import { Play } from 'lucide-react';
import { SemDiagnosticsProvider, useSemDiagnostics } from './contexts/SemDiagnosticsContext';
import { Button } from '@/components/ui';

const SemDiagnosticsContent: React.FC = () => {
  const { state: baseState } = useBaseFilters();
  const availableLabels = useAvailableLabels();
  const { state, dispatch } = useSemDiagnostics();
  const { waterfallData, isLoading, error, platform, selectedLabels } = state;
  
  const labelsInitialized = useRef(false);
  const previousClientWebsite = useRef({ clientId: '', websiteId: '' });

  useEffect(() => {
    const clientWebsiteChanged = 
      previousClientWebsite.current.clientId !== baseState.clientId ||
      previousClientWebsite.current.websiteId !== baseState.websiteId;
    
    if (clientWebsiteChanged) {
      previousClientWebsite.current = {
        clientId: baseState.clientId,
        websiteId: baseState.websiteId
      };
      
      labelsInitialized.current = false;
      dispatch({ type: 'SET_PLATFORM', payload: 'both' });
    }
  }, [baseState.clientId, baseState.websiteId, dispatch]);

  useEffect(() => {
    if (!baseState.clientId || !baseState.websiteId) {
      dispatch({
        type: 'SET_AVAILABLE_LABELS',
        payload: {
          google: [],
          microsoft: [],
          both: []
        }
      });
      dispatch({ type: 'SET_SELECTED_LABELS', payload: [] });
      labelsInitialized.current = false;
      return;
    }

    if (labelsInitialized.current || !availableLabels) {
      return;
    }

    dispatch({ type: 'SET_AVAILABLE_LABELS', payload: availableLabels });

    const initialLabels = platform === 'google' ? availableLabels.google :
                         platform === 'microsoft' ? availableLabels.microsoft :
                         availableLabels.both;

    dispatch({ type: 'SET_SELECTED_LABELS', payload: initialLabels });
    labelsInitialized.current = true;
  }, [baseState.clientId, baseState.websiteId, dispatch, platform, availableLabels]);

  const fetchData = async () => {
    if (!baseState.clientId || (!baseState.websiteId && baseState.websiteId !== 'ALL')) {
      dispatch({ type: 'SET_ERROR', payload: 'Please select a client and website before running the analysis.' });
      return;
    }

    dispatch({ type: 'SET_LOADING', payload: true });

    try {
      const queryParams = new URLSearchParams({
        website: baseState.websiteId,
        startDate: baseState.startDate,
        endDate: baseState.endDate,
        comparison: baseState.comparison,
        clientId: baseState.clientId
      });

      const result: any = await waterFallDiagnostics(queryParams);
      
      if (result && result.data) {
        dispatch({ type: 'SET_DATA_SUCCESS', payload: result.data }); 
      } else {
        throw new Error("Invalid data structure returned from API.");
      }

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'An error occurred';
      dispatch({ type: 'SET_ERROR', payload: errorMessage });
      console.error('Error fetching waterfall data:', error);
    }
  };

  const canRun = baseState.clientId && (baseState.websiteId || baseState.websiteId === 'ALL');

  return (
    <div className="space-y-md-2">
      <div className="bg-ui-background dark:bg-ui-background-dark rounded-lg shadow-sm p-md-2 border border-border dark:border-border-dark">
        <div className="flex items-center justify-between mb-md-2">
          <div>
            <h1 className="text-heading-md font-medium text-text-primary dark:text-text-primary-dark font-inter">
              SEM Diagnostics
            </h1>
            <p className="text-body-sm text-text-subtitle dark:text-text-subtitle-dark mt-1 font-inter">
              Analyze SEM performance with waterfall diagnostics and conversion lag adjustments
            </p>
          </div>
        </div>

        <FilterPanel showComparison={true} />

        <div className="flex items-center justify-between gap-md pt-md-2 border-t border-divider dark:border-divider-dark">
          <Button
            onClick={fetchData}
            disabled={!canRun || isLoading}
            isLoading={isLoading}
            leftIcon={<Play className="w-4 h-4" strokeWidth={1.3} />}
          >
            {isLoading ? 'Running...' : 'Run Analysis'}
          </Button>
        </div>
      </div>

      {error && (
        <div className="bg-container-error-muted dark:bg-container-error-muted-dark border-l-4 border-brand-error dark:border-brand-error-dark p-md rounded">
          <p className="text-body-sm text-text-error dark:text-text-error-dark font-inter">{error}</p>
        </div>
      )}

      {!canRun && !isLoading && !waterfallData && (
        <div className="bg-ui-background dark:bg-ui-background-dark rounded-lg shadow-sm p-lg border border-border dark:border-border-dark">
          <div className="text-center text-text-subtitle dark:text-text-subtitle-dark">
            <p className="text-body-md mb-xs font-inter">Ready to analyze SEM diagnostics</p>
            <p className="text-body-sm font-inter">Select a client and website, then click "Run Analysis" to get started.</p>
          </div>
        </div>
      )}

      {(isLoading || waterfallData) && (
        <Waterfall 
          clientId={baseState.clientId}
          websiteId={baseState.websiteId}
        />
      )}
    </div>
  );
};

const SemDiagnostics: React.FC = () => {
  return (
    <SemDiagnosticsProvider>
      <SemDiagnosticsContent />
    </SemDiagnosticsProvider>
  );
};

export default SemDiagnostics;