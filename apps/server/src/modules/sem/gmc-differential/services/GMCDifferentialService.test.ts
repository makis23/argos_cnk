// apps/server/src/modules/sem/gmc-differential/services/GMCDifferentialService.test.ts
//
// The dates come from the request body. They must reach BigQuery as query parameters, never
// as part of the SQL text, and a merchant id that isn't all digits must never become a table name.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BreakdownDimension, CompareDataOption } from '@argos/types';

const { poolQuery, bqQuery } = vi.hoisted(() => ({ poolQuery: vi.fn(), bqQuery: vi.fn() }));

vi.mock('../../../../config/database', () => ({ default: { query: poolQuery } }));
vi.mock('../../../../services/bigquery', () => ({ feedStorageBigQuery: () => ({ query: bqQuery }) }));
vi.mock('../../../../utils/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { gmcDifferentialService } from './GMCDifferentialService';

const INJECTED = "2026-10-01') OR TRUE --";

function run(currentDate: string) {
  return gmcDifferentialService.fetchGMCDifferentialData(
    '1318',
    null,
    currentDate,
    '2026-09-30',
    'products' as CompareDataOption,
    'brand' as BreakdownDimension,
  );
}

describe('fetchGMCDifferentialData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bqQuery.mockResolvedValue([[]]);
  });

  it('sends the dates as query parameters, not as SQL text', async () => {
    poolQuery.mockResolvedValue([[{ name: 'Site', gmc: '5289177', id: 1 }]]);

    await run(INJECTED);

    expect(bqQuery).toHaveBeenCalled();
    for (const [options] of bqQuery.mock.calls) {
      expect(options.query).toContain('@date');
      expect(options.query).not.toContain('2026-');
    }
    expect(bqQuery.mock.calls.map(([options]) => options.params.date)).toContain(INJECTED);
  });

  it('never queries a merchant id that is not all digits', async () => {
    poolQuery.mockResolvedValue([[{ name: 'Site', gmc: '1`; DROP TABLE x; --', id: 1 }]]);

    await run('2026-10-01');

    expect(bqQuery).not.toHaveBeenCalled();
  });
});
