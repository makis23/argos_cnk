// apps/server/src/cloud-run-jobs/feed-data-tool-janitor.test.ts
//
// Run history retention: old runs go in capped batches, and the import runs other
// queries depend on are never in the delete.

import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'mysql2/promise';
import { pruneRunHistory } from './feed-data-tool-janitor';

function fakePool(keep: string[], deletes: number[][]) {
  const query = vi.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.trim().startsWith('SELECT')) return [keep.map(run_id => ({ run_id }))];
    const table = sql.match(/DELETE FROM (\w+)/)![1]!;
    return [{ affectedRows: deletes[['feed_import_run', 'feed_export_run', 'feed_materialize_run', 'feed_activity_log'].indexOf(table)]!.shift() ?? 0 }];
  });
  return { query, pool: { query } as unknown as Pool };
}

describe('pruneRunHistory', () => {
  it('keeps the runs other queries depend on out of the import delete', async () => {
    const { query, pool } = fakePool(['run-a', 'run-b'], [[0], [0], [0], [0]]);

    await pruneRunHistory(pool);

    const importDelete = query.mock.calls.find(([sql]) => sql.includes('DELETE FROM feed_import_run'))!;
    expect(importDelete[0]).toContain("status NOT IN ('queued', 'running')");
    expect(importDelete[0]).toContain('NOT IN (?)');
    expect(importDelete[1]).toEqual([['run-a', 'run-b']]);
  });

  it('still builds valid SQL when there is nothing to keep', async () => {
    const { query, pool } = fakePool([], [[0], [0], [0], [0]]);

    await pruneRunHistory(pool);

    const importDelete = query.mock.calls.find(([sql]) => sql.includes('DELETE FROM feed_import_run'))!;
    expect(importDelete[1]).toEqual([['']]);
  });

  it('repeats full batches, stops on a short one and totals every table', async () => {
    const { query, pool } = fakePool([], [[5000, 5000, 12], [3], [0], [7]]);

    const pruned = await pruneRunHistory(pool);

    expect(pruned).toBe(5000 + 5000 + 12 + 3 + 0 + 7);
    expect(query.mock.calls.filter(([sql]) => sql.includes('DELETE FROM feed_import_run'))).toHaveLength(3);
  });
});
