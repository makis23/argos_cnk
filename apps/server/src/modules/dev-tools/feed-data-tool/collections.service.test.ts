// apps/server/src/modules/dev-tools/feed-data-tool/collections.service.test.ts
//
// Deleting a collection cascades its feed_import rows in the database, but each import's
// staging tables are separate tables the cascade can't reach. These pin that they are dropped
// after the commit, and only when the delete actually commits.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { connection, dropStagingTable, logWarn } = vi.hoisted(() => ({
  connection: {
    beginTransaction: vi.fn(),
    query: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
  dropStagingTable: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock('../../../config/database', () => ({
  argosPool: { getConnection: vi.fn(async () => connection) },
}));
vi.mock('./export-cascade', () => ({
  exportIdsForCollection: vi.fn(async () => []),
  deleteExportsCascade: vi.fn(),
  deleteCollectionStrays: vi.fn(),
}));
vi.mock('./imports.service', () => ({ feedImportsService: { dropStagingTable } }));
vi.mock('../../../utils/log', () => ({ log: { warn: logWarn, info: vi.fn(), error: vi.fn() } }));

import { feedCollectionsService } from './collections.service';

describe('deleteDataCollection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    connection.query.mockImplementation(async (sql: string) =>
      sql.includes('FROM feed_import WHERE') ? [[{ id: 7 }, { id: 9 }]] : [[]],
    );
  });

  it("drops every import's staging tables after the commit", async () => {
    await feedCollectionsService.deleteDataCollection(3);

    expect(dropStagingTable.mock.calls).toEqual([[7], [9]]);
    expect(connection.commit.mock.invocationCallOrder[0]).toBeLessThan(
      dropStagingTable.mock.invocationCallOrder[0]!,
    );
  });

  it('drops nothing when the delete rolls back', async () => {
    connection.commit.mockRejectedValueOnce(new Error('deadlock'));

    await expect(feedCollectionsService.deleteDataCollection(3)).rejects.toThrow('deadlock');
    expect(dropStagingTable).not.toHaveBeenCalled();
  });

  it('logs a table that fails to drop and still drops the rest', async () => {
    dropStagingTable.mockRejectedValueOnce(new Error('lock wait timeout'));

    await feedCollectionsService.deleteDataCollection(3);

    expect(dropStagingTable.mock.calls).toEqual([[7], [9]]);
    expect(logWarn).toHaveBeenCalledOnce();
  });
});
