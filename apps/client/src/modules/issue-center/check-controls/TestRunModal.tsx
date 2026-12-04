// apps/client/src/modules/issue-center/check-controls/TestRunModal.tsx
//
// Test runs: evaluate a check on demand — for every client or a few — and see each target's
// outcome, findings, measures, payload and the Slack message it would post. Nothing is written
// to the issue tables and nothing is posted, so a check can be tried before it goes live.

import React, { useEffect, useState } from 'react';
import type {
  CheckClientRow,
  CheckRunSummary,
  CheckTestRunDetail,
  CheckTestTargetResult,
  CheckTestTargetStatus,
} from '@argos/types';

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Alert,
  Badge,
  Button,
  ButtonGroup,
  Dropdown,
  Modal,
  MultiSelect,
  RadioGroup,
  StateMessage,
} from '@/components/ui';
import type { BadgeVariant } from '@/components/ui';
import { checkControlsApi } from './api';
import { SEVERITY_VARIANT, formatUtc, isInFlight } from './format';

const POLL_MS = 3000;
const FILTERS = ['all', 'findings', 'clean', 'skipped', 'failed'] as const;

const STATUS_VARIANT: Record<CheckTestTargetStatus, BadgeVariant> = {
  findings: 'warning',
  clean: 'success',
  skipped: 'neutral',
  failed: 'error',
};

const CODE = 'whitespace-pre-wrap break-words rounded-[10px] bg-container-grey p-sm font-mono text-body-xs text-text-primary';

const TargetResult: React.FC<{ result: CheckTestTargetResult }> = ({ result }) => (
  <AccordionItem value={`${result.websiteId}|${result.accountRef}`}>
    <AccordionTrigger disabled={result.findings.length === 0 && !result.reason}>
      <span className="flex min-w-0 flex-1 items-center gap-sm">
        <Badge size="sm" appearance="soft" icon={null} variant={STATUS_VARIANT[result.status]} className="capitalize">
          {result.status}
        </Badge>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body-sm font-medium text-text-primary">
            {result.websiteName}
            <span className="font-normal text-text-caption">
              {' '}· {result.clientName}{result.accountRef ? ` · ${result.accountRef}` : ''}
            </span>
          </span>
          {(result.findings[0]?.title ?? result.reason) && (
            <span className="block truncate text-body-xs font-normal text-text-subtitle">
              {result.findings[0]?.title ?? result.reason}
            </span>
          )}
        </span>
        <span className="shrink-0 text-body-xs font-normal text-text-caption">
          {result.findings.length ? `${result.findings.length} finding${result.findings.length === 1 ? '' : 's'} · ` : ''}
          {(result.durationMs / 1000).toFixed(1)} s
        </span>
      </span>
    </AccordionTrigger>
    <AccordionContent className="flex flex-col gap-md">
      {result.reason && <p className="break-words text-body-xs">{result.reason}</p>}
      {result.findings.map((f, i) => (
        <div key={i} className="flex flex-col gap-sm rounded-[10px] border border-border p-md">
          <span className="flex items-center gap-sm">
            <Badge size="sm" appearance="soft" icon={null} variant={SEVERITY_VARIANT[f.severity]} className="capitalize">
              {f.severity}
            </Badge>
            <span className="text-body-sm font-medium text-text-primary">{f.title}</span>
          </span>
          <p className="text-body-sm text-text-primary">{f.rationale}</p>
          <p className="font-mono text-body-xs text-text-caption">
            entity {f.entityId}{f.discriminator ? ` · ${f.discriminator}` : ''}
          </p>
          {Object.keys(f.measures).length > 0 && (
            <div className="flex flex-wrap gap-xs">
              {Object.entries(f.measures).map(([k, v]) => (
                <Badge key={k} size="sm" appearance="soft" icon={null}>{k}: {v.toLocaleString('en-US')}</Badge>
              ))}
            </div>
          )}
          <span className="text-body-xs font-medium uppercase tracking-wide text-text-subtitle">Slack preview (not sent)</span>
          <pre className={CODE}>{f.slackPreview}</pre>
          <Accordion type="single" collapsible>
            <AccordionItem value="payload" className="border-0">
              <AccordionTrigger className="py-xs text-body-xs">Payload</AccordionTrigger>
              <AccordionContent>
                <pre className={`${CODE} max-h-80 overflow-auto`}>
                  {f.payload === null ? '(dropped to keep the run under the size limit)' : JSON.stringify(f.payload, null, 2)}
                </pre>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </div>
      ))}
    </AccordionContent>
  </AccordionItem>
);

export const TestRunModal: React.FC<{
  open: boolean;
  onClose: () => void;
  checkId: string;
  checkName: string;
  clients: CheckClientRow[];
}> = ({ open, onClose, checkId, checkName, clients }) => {
  const [scope, setScope] = useState<'all' | 'selected'>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [runId, setRunId] = useState<number | null>(null);
  const [detail, setDetail] = useState<CheckTestRunDetail | null>(null);
  const [recent, setRecent] = useState<CheckRunSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [statusFilter, setStatusFilter] = useState<(typeof FILTERS)[number]>('all');

  useEffect(() => {
    if (!open) return;
    checkControlsApi.listTestRuns(checkId).then(setRecent).catch(() => undefined);
  }, [open, checkId, runId]);

  // Poll while the run is queued or running; results arrive as the worker saves progress.
  useEffect(() => {
    if (runId === null) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const next = await checkControlsApi.getTestRun(runId);
        if (stopped) return;
        setDetail(next);
        setError(null);
        if (isInFlight(next.run)) timer = setTimeout(load, POLL_MS);
      } catch (err) {
        if (!stopped) setError(err instanceof Error ? err.message : 'Failed to load the test run');
      }
    };
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [runId]);

  async function start() {
    setStarting(true);
    setError(null);
    try {
      const body = scope === 'selected' ? { websiteIds: selected.map(Number) } : {};
      const { runId: id } = await checkControlsApi.runTest(checkId, body);
      setDetail(null);
      setRunId(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start the test run');
    } finally {
      setStarting(false);
    }
  }

  const results = detail?.results ?? [];
  const counts = results.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});
  const filtered = statusFilter === 'all' ? results : results.filter((r) => r.status === statusFilter);
  const running = detail ? isInFlight(detail.run) : runId !== null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Test run · ${checkName}`}
      description="Evaluates the check and shows what it finds. Nothing is written to issues and nothing is posted to Slack."
      size="lg"
      className="max-w-[960px]"
    >
      {error && <Alert variant="error" onDismiss={() => setError(null)}>{error}</Alert>}

      <div className="flex flex-wrap items-center gap-md">
        <RadioGroup
          orientation="horizontal"
          value={scope}
          onChange={(v) => setScope(v as 'all' | 'selected')}
          options={[
            { value: 'all', label: `Every client (${clients.length})` },
            { value: 'selected', label: `Selected clients (${selected.length})` },
          ]}
        />
        <Button
          size="sm"
          onClick={start}
          isLoading={starting}
          disabled={starting || running || (scope === 'selected' && selected.length === 0)}
        >
          Start test run
        </Button>
        {recent.length > 0 && (
          <Dropdown
            className="ml-auto w-[300px]"
            placeholder="Recent test runs…"
            value={runId === null ? undefined : String(runId)}
            onChange={(v) => {
              setDetail(null);
              setRunId(Number(v));
            }}
            options={recent.map((r) => ({
              value: String(r.id),
              label: `#${r.id} · ${formatUtc(r.startedAt)} · ${r.status} · ${r.issuesFound} findings`,
            }))}
          />
        )}
      </div>

      {scope === 'selected' && (
        <MultiSelect
          searchable
          placeholder="Pick clients…"
          itemLabel="clients"
          value={selected}
          onChange={setSelected}
          options={clients.map((c) => ({ value: String(c.websiteId), label: `${c.websiteName} · ${c.clientName}` }))}
        />
      )}

      {runId !== null && (
        <div className="flex flex-wrap items-center gap-sm border-t border-border pt-md">
          <span className="text-body-sm font-medium text-text-primary">Run #{runId}</span>
          <span className="text-body-xs text-text-caption">
            {detail ? `${detail.run.status} · ${results.length} of ${detail.totalTargets || '…'} targets` : 'queued…'}
            {running ? ' · updating every few seconds' : detail?.run.completedAt ? ` · finished ${formatUtc(detail.run.completedAt)}` : ''}
          </span>
          {detail?.payloadsTrimmed && <Badge size="sm" appearance="soft" icon={null}>payloads trimmed</Badge>}
          <ButtonGroup className="ml-auto">
            {FILTERS.map((s) => (
              <Button
                key={s}
                variant="secondary"
                size="sm"
                selected={statusFilter === s}
                onClick={() => setStatusFilter(s)}
                className="capitalize"
              >
                {s} {s === 'all' ? results.length : counts[s] ?? 0}
              </Button>
            ))}
          </ButtonGroup>
        </div>
      )}

      {runId === null && (
        <StateMessage title="No test run open" description="Pick a scope and start a test run, or open a recent one." />
      )}
      {runId !== null && results.length === 0 && (
        <StateMessage title={running ? 'Waiting for the first results…' : 'No targets were evaluated'} />
      )}
      {filtered.length > 0 && (
        <Accordion type="multiple">
          {filtered.map((r) => <TargetResult key={`${r.websiteId}|${r.accountRef}`} result={r} />)}
        </Accordion>
      )}
      {detail?.run.errorMessage && !running && <Alert variant="error">{detail.run.errorMessage}</Alert>}
    </Modal>
  );
};
