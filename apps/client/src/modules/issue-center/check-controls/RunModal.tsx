// apps/client/src/modules/issue-center/check-controls/RunModal.tsx
import React, { useEffect, useMemo, useState } from 'react';
import type { CheckRunDelivery, CheckRunDetail } from '@argos/types';

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Alert,
  Badge,
  Modal,
  SearchInput,
  Spinner,
  StateMessage,
} from '@/components/ui';
import { checkControlsApi } from './api';
import { SUPPRESS_REASON_LABEL, formatUtc, runOutcomeLabel } from './format';

const DeliveryBadge: React.FC<{ delivery: CheckRunDelivery }> = ({ delivery }) => {
  if (delivery.status === 'sent') {
    return <Badge size="sm" appearance="soft" icon={null} variant="success">Sent · {delivery.channelMode}</Badge>;
  }
  if (delivery.status === 'failed') {
    return <Badge size="sm" appearance="soft" icon={null} variant="error">Failed</Badge>;
  }
  return (
    <Badge size="sm" appearance="soft" icon={null}>
      {SUPPRESS_REASON_LABEL[delivery.suppressReason ?? ''] ?? 'Not sent'}
    </Badge>
  );
};

/** One batch run: its totals, and per client what was (or wasn't) posted to Slack. */
export const RunModal: React.FC<{
  runId: number | null;
  onClose: () => void;
  checkName: string;
  /** Show only this client's deliveries. */
  websiteId?: number;
}> = ({ runId, onClose, checkName, websiteId }) => {
  const [detail, setDetail] = useState<CheckRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const singleClient = websiteId !== undefined;

  useEffect(() => {
    if (runId === null) return;
    setDetail(null);
    setError(null);
    setSearch('');
    checkControlsApi
      .getRun(runId)
      .then(setDetail)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Failed to load the run'));
  }, [runId]);

  const entries = useMemo(() => {
    let list = detail?.deliveries ?? [];
    if (singleClient) list = list.filter((d) => d.websiteId === websiteId);
    const term = search.trim().toLowerCase();
    if (term) {
      list = list.filter((d) => d.websiteName.toLowerCase().includes(term) || d.clientName.toLowerCase().includes(term));
    }
    return list;
  }, [detail, search, singleClient, websiteId]);

  const run = detail?.run;

  return (
    <Modal
      open={runId !== null}
      onClose={onClose}
      title={checkName}
      description={run ? `${formatUtc(run.startedAt)} · ${run.triggeredBy} run · ${run.environment}` : 'Loading…'}
      size="lg"
    >
      {error && <Alert variant="error">{error}</Alert>}
      {!detail && !error && <Spinner centered />}
      {run && (
        <div className="flex flex-wrap gap-xs">
          <Badge size="sm" appearance="soft" icon={null}>{runOutcomeLabel(run)}</Badge>
          <Badge size="sm" appearance="soft" icon={null}>
            {run.entitiesEvaluated} evaluated · {run.entitiesSkipped} skipped · {run.entitiesErrored} errored
          </Badge>
          <Badge size="sm" appearance="soft" icon={null}>{run.issuesNew} new · {run.issuesClosed} closed</Badge>
        </div>
      )}
      {run?.errorMessage && <Alert variant="error">{run.errorMessage}</Alert>}
      {detail && !singleClient && (
        <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search clients…" />
      )}
      {detail && entries.length === 0 && (
        <StateMessage
          title={singleClient ? 'Nothing for this client on this run' : 'No issues on this run'}
        />
      )}
      {entries.length > 0 && (
        <Accordion type="multiple" defaultValue={singleClient ? entries.map((e) => String(e.id)) : []}>
          {entries.map((entry) => (
            <AccordionItem key={entry.id} value={String(entry.id)}>
              <AccordionTrigger disabled={!entry.messageText}>
                <span className="flex min-w-0 flex-1 items-center justify-between gap-sm">
                  <span className="min-w-0">
                    <span className="block text-body-sm font-medium text-text-primary">{entry.websiteName}</span>
                    <span className="block text-body-xs font-normal text-text-caption">
                      {entry.clientName}{entry.slackChannelId ? ` · ${entry.slackChannelId}` : ''}
                    </span>
                  </span>
                  <DeliveryBadge delivery={entry} />
                </span>
              </AccordionTrigger>
              {entry.messageText && (
                <AccordionContent>
                  <div className="whitespace-pre-wrap break-words rounded-[10px] border border-border bg-container-grey px-md-2 py-md text-body-sm text-text-primary">
                    {entry.messageText}
                  </div>
                </AccordionContent>
              )}
            </AccordionItem>
          ))}
        </Accordion>
      )}
    </Modal>
  );
};
