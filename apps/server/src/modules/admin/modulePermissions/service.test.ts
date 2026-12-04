// apps/server/src/modules/admin/modulePermissions/service.test.ts
//
// The module permissions screen saves access/admin switches; each one must become a grant or
// revoke of the module's key, all in one transaction, and an unknown module must roll it back.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { connection, setDirectGrants } = vi.hoisted(() => ({
  connection: {
    beginTransaction: vi.fn(),
    execute: vi.fn(async () => [[{ id: 1, slug: 'admin' }, { id: 7, slug: 'reports' }]]),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  },
  setDirectGrants: vi.fn(),
}));

vi.mock('../../../config/database', () => ({ argosPool: { getConnection: vi.fn(async () => connection) } }));
vi.mock('../access/permissionStore', () => ({
  EFFECTIVE_PERMISSIONS_SQL: '',
  getPermissionKeys: vi.fn(),
  moduleKey: (slug: string, level: string) => `${slug}.${level}`,
  setDirectGrants,
}));
vi.mock('../../../utils/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { permissionService } from './service';

describe('updatePermissions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('turns each switch into a grant or revoke of the module key, by the saving admin', async () => {
    await permissionService.updatePermissions([{ userId: 5, moduleId: 7, access: true, admin: false }], 9);

    expect(setDirectGrants).toHaveBeenCalledWith(
      connection,
      5,
      [
        { key: 'reports.access', granted: true },
        { key: 'reports.admin', granted: false },
      ],
      9,
      'permission_manager',
    );
    expect(connection.commit).toHaveBeenCalled();
  });

  it('lets admins change their own access', async () => {
    await permissionService.updatePermissions([{ userId: 9, moduleId: 1, access: true, admin: true }], 9);

    expect(setDirectGrants).toHaveBeenCalledOnce();
    expect(connection.commit).toHaveBeenCalled();
  });

  it('rolls everything back on an unknown module', async () => {
    await expect(
      permissionService.updatePermissions(
        [
          { userId: 5, moduleId: 7, access: true, admin: false },
          { userId: 5, moduleId: 99, access: true, admin: false },
        ],
        9,
      ),
    ).rejects.toThrow('Unknown module 99');
    expect(connection.rollback).toHaveBeenCalled();
    expect(connection.commit).not.toHaveBeenCalled();
  });
});
