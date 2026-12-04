// apps/server/src/modules/jobs/alerts/permission-change-digest/services/format.test.ts
import { describe, expect, it } from 'vitest';
import type { AccessChangeRow } from '@argos/types';
import { buildDigestBlocks, describeChange } from './format';

const row = (overrides: Partial<AccessChangeRow>): AccessChangeRow => ({
  id: 1,
  userId: 7,
  userName: 'Ana',
  userEmail: 'ana@statbid.com',
  roleId: null,
  roleName: null,
  changeType: 'permission_granted',
  detail: null,
  moduleName: null,
  changedById: 2,
  changedByName: 'Ruben',
  occurredAtUtc: new Date('2026-10-15T12:30:00Z'),
  ...overrides,
});

describe('describeChange', () => {
  it('names module-wide keys by module and level', () => {
    const line = describeChange(
      row({ detail: { key: 'sem.admin', source: 'permission_manager' }, moduleName: 'SEM' }),
    );
    expect(line).toBe('*Ana* — granted *SEM admin* by Ruben _(Permission Manager, 2026-10-15 12:30 UTC)_');
  });

  it('flags admin on the admin module', () => {
    const line = describeChange(row({ detail: { key: 'admin.admin' }, moduleName: 'Admin' }));
    expect(line).toContain(':warning:');
    expect(line).toContain("can change everyone's access");
  });

  it('falls back to the raw key when the module is gone', () => {
    const line = describeChange(row({ changeType: 'permission_revoked', detail: { key: 'old.access', source: 'module_deleted' } }));
    expect(line).toContain('lost *old.access*');
    expect(line).toContain('module deleted');
  });

  it('describes account lifecycle events', () => {
    expect(describeChange(row({ changeType: 'invited', detail: { userType: 'external', accessExpiresAt: null } }))).toContain(
      'invited as external user',
    );
    expect(describeChange(row({ changeType: 'disabled' }))).toContain('— disabled by Ruben');
    expect(describeChange(row({ changeType: 'sessions_revoked', detail: { revoked: 3 } }))).toContain('signed out everywhere (3 session(s))');
    expect(describeChange(row({ changeType: 'activated', changedById: null, changedByName: null, detail: { via: 'first_sign_in' } }))).toContain(
      'signed in for the first time by system _(first sign-in,',
    );
  });

  it('names the role for role edits, which have no user', () => {
    const line = describeChange(row({ userId: null, userName: null, userEmail: null, roleId: 4, roleName: 'Client viewer', changeType: 'role_created' }));
    expect(line.startsWith('role *Client viewer* — created')).toBe(true);
  });
});

describe('buildDigestBlocks', () => {
  it('reports an empty window', () => {
    expect(buildDigestBlocks([], 24).text).toBe('No permission changes in the last 24 hours.');
  });

  it('keeps under the Slack block limit and says how many were cut', () => {
    const rows = Array.from({ length: 600 }, (_, i) => row({ id: i, detail: { key: 'sem.access' } }));
    const { blocks, text } = buildDigestBlocks(rows, 24);
    expect(blocks.length).toBeLessThanOrEqual(50);
    expect(text).toContain('600');
    expect(JSON.stringify(blocks[blocks.length - 1])).toContain('more change(s) not shown');
  });
});
