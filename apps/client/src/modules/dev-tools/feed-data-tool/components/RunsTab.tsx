// apps/client/src/modules/dev-tools/feed-data-tool/components/RunsTab.tsx

// Â§9.5 — new collection tab: two stacked timelines (Import Runs, Export
// Runs) with filters, auto-refresh while runs are active, and the detail
// drawer. Export rows can jump to the import run that fed them.

import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCcw, Upload, Download, Database } from 'lucide-react';
import { api } from '@/lib/api';
import { Pagination } from '@/components/ui';
import ImportRunsTable from './ImportRunsTable';
import ExportRunsTable from './ExportRunsTable';
import MaterializeRunsTable from './MaterializeRunsTable';
import RunDetailDrawer from './RunDetailDrawer';
import type { MaterializeRunRow, ImportRunRow, ExportRunRow, RunListPage } from '@argos/types';

type RunKind = 'import' | 'export' | 'materialize';
const PAGE_SIZE = 50;

interface RunsTabProps {
  collectionId: number;
}

const STATUS_OPTIONS = ['', 'success', 'failed', 'running', 'queued', 'abandoned', 'skipped_no_data', 'skipped_unchanged'];
const TRIGGER_OPTIONS = ['', 'scheduled', 'manual', 'manual_test', 'manual_force_full'];

const RunsTab: React.FC<RunsTabProps> = ({ collectionId }) => {
  const [importRuns, setImportRuns] = useState<ImportRunRow[]>([]);
  const [exportRuns, setExportRuns] = useState<ExportRunRow[]>([]);
  const [materializeRuns, setMaterializeRuns] = useState<MaterializeRunRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('');
  const [triggeredBy, setTriggeredBy] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [drawer, setDrawer] = useState<{ kind: RunKind; runId: string } | null>(null);
  const [pages, setPages] = useState<Record<RunKind, number>>({ import: 1, export: 1, materialize: 1 });
  const [totals, setTotals] = useState<Record<RunKind, number>>({ import: 0, export: 0, materialize: 0 });

  // A new filter starts every list again from its first page.
  useEffect(() => {
    setPages(prev => (prev.import === 1 && prev.export === 1 && prev.materialize === 1)
      ? prev
      : { import: 1, export: 1, materialize: 1 });
  }, [status, triggeredBy, from, to]);

  const fetchRuns = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const base = `/dev-tools/feed-data-tool/collections/${collectionId}`;
      const query = (kind: RunKind) => ({
        status: status || undefined,
        triggeredBy: triggeredBy || undefined,
        from: from || undefined,
        to: to || undefined,
        limit: PAGE_SIZE,
        page: pages[kind],
      });
      const [imports, exports, materializes] = await Promise.all([
        api.get<RunListPage<ImportRunRow>>(`${base}/import-runs`, { query: query('import') }),
        api.get<RunListPage<ExportRunRow>>(`${base}/export-runs`, { query: query('export') }),
        api.get<RunListPage<MaterializeRunRow>>(`${base}/materialize-runs`, { query: query('materialize') }),
      ]);
      setImportRuns(imports.runs);
      setExportRuns(exports.runs);
      setMaterializeRuns(materializes.runs);
      setTotals({ import: imports.total, export: exports.total, materialize: materializes.total });
    } catch (e) {
      console.error('Failed to fetch runs:', e);
    } finally {
      setLoading(false);
    }
  }, [collectionId, status, triggeredBy, from, to, pages]);

  useEffect(() => { fetchRuns(true); }, [fetchRuns]);

  const pager = (kind: RunKind, itemLabel: string) =>
    totals[kind] > PAGE_SIZE ? (
      <Pagination
        className="mt-2"
        page={pages[kind]}
        pageCount={Math.ceil(totals[kind] / PAGE_SIZE)}
        onPageChange={(page) => setPages(prev => ({ ...prev, [kind]: page }))}
        totalItems={totals[kind]}
        pageSize={PAGE_SIZE}
        itemLabel={itemLabel}
      />
    ) : null;

  // Auto-refresh every 10s while any run is in flight.
  useEffect(() => {
    const active = [...importRuns, ...exportRuns, ...materializeRuns].some(r => r.status === 'running' || r.status === 'queued');
    if (!active) return;
    const timer = setInterval(() => fetchRuns(false), 10_000);
    return () => clearInterval(timer);
  }, [importRuns, exportRuns, materializeRuns, fetchRuns]);

  const selectClasses = `bg-container-white dark:bg-container-white-dark border border-border dark:border-border-dark
    rounded-md px-2 py-1 text-body-xs font-inter text-text-primary dark:text-text-primary-dark
    focus:outline-none focus:border-border-primary dark:focus:border-border-primary-dark`;

  return (
    <div className="space-y-6">
      {/* Filters */}
      <div className="flex items-center gap-2 flex-wrap">
        <select value={status} onChange={(e) => setStatus(e.target.value)} className={selectClasses}>
          {STATUS_OPTIONS.map(s => <option key={s} value={s}>{s || 'All statuses'}</option>)}
        </select>
        <select value={triggeredBy} onChange={(e) => setTriggeredBy(e.target.value)} className={selectClasses}>
          {TRIGGER_OPTIONS.map(t => <option key={t} value={t}>{t ? t.replace(/_/g, ' ') : 'All triggers'}</option>)}
        </select>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={selectClasses} aria-label="From date" />
        <span className="text-body-xs font-inter text-text-caption dark:text-text-caption-dark">to</span>
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={selectClasses} aria-label="To date" />
        <button
          type="button"
          onClick={() => fetchRuns(true)}
          className="p-1.5 rounded-md hover:bg-container-grey dark:hover:bg-container-grey-dark transition-colors"
          aria-label="Refresh runs"
        >
          <RefreshCcw className="w-4 h-4 text-icon-primary" strokeWidth={1.3} />
        </button>
      </div>

      {/* Import Runs */}
      <div>
        <div className="flex items-center gap-2 mb-2">
          <Upload className="w-4 h-4 text-icon-primary" strokeWidth={1.3} />
          <h3 className="text-body-md font-medium font-inter text-text-primary dark:text-text-primary-dark">Import Runs</h3>
        </div>
        <ImportRunsTable
          runs={importRuns}
          loading={loading}
          onSelectRun={(runId) => setDrawer({ kind: 'import', runId })}
        />
        {pager('import', 'import runs')}
      </div>

      {/* Process Runs — standalone view rebuilds after a config change. An
          import's own rebuild is reported on its import run, not here. */}
      <div>
        <div className="flex items-center gap-2 mb-2">
          <Database className="w-4 h-4 text-icon-primary" strokeWidth={1.3} />
          <h3 className="text-body-md font-medium font-inter text-text-primary dark:text-text-primary-dark">Process Runs</h3>
        </div>
        <MaterializeRunsTable
          runs={materializeRuns}
          loading={loading}
          onSelectRun={(runId) => setDrawer({ kind: 'materialize', runId })}
        />
        {pager('materialize', 'process runs')}
      </div>

      {/* Export Runs */}
      <div>
        <div className="flex items-center gap-2 mb-2">
          <Download className="w-4 h-4 text-icon-primary" strokeWidth={1.3} />
          <h3 className="text-body-md font-medium font-inter text-text-primary dark:text-text-primary-dark">Export Runs</h3>
        </div>
        <ExportRunsTable
          runs={exportRuns}
          loading={loading}
          onSelectRun={(runId) => setDrawer({ kind: 'export', runId })}
          onJumpToImportRun={(runId) => setDrawer({ kind: 'import', runId })}
        />
        {pager('export', 'export runs')}
      </div>

      {drawer && (
        <RunDetailDrawer
          kind={drawer.kind}
          runId={drawer.runId}
          onClose={() => setDrawer(null)}
          onJumpToImportRun={(runId) => setDrawer({ kind: 'import', runId })}
        />
      )}
    </div>
  );
};

export default RunsTab;