// apps/server/src/modules/admin/access/middleware.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

const getPermissionKeys = vi.fn();
const getAllowedClients = vi.fn();
const clientsOfWebsites = vi.fn();
vi.mock('./permissionStore', () => ({ getPermissionKeys: (...a: unknown[]) => getPermissionKeys(...a) }));
vi.mock('./clientScope', () => ({
  getAllowedClients: (...a: unknown[]) => getAllowedClients(...a),
  clientsOfWebsites: (...a: unknown[]) => clientsOfWebsites(...a),
}));
vi.mock('../../../utils/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { requireClientScope, requirePermission } from './middleware';

function call(
  middleware: (req: Request, res: Response, next: NextFunction) => unknown,
  req: { user?: { id: string; allClients: boolean }; params?: object; query?: object; body?: object },
) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() } as unknown as Response;
  const next = vi.fn();
  const full = { params: {}, query: {}, body: {}, isAuthenticated: () => Boolean(req.user), ...req } as unknown as Request;
  return Promise.resolve(middleware(full, res, next)).then(() => ({ res, next }));
}

const user = { id: '7', allClients: false };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('requirePermission', () => {
  it('refuses a key that is not in the catalogue when the route is defined', () => {
    expect(() => requirePermission('reports.nope.view')).toThrow(/not in the permission catalogue/);
  });

  it('lets through the feature key itself', async () => {
    getPermissionKeys.mockResolvedValue(new Set(['reports.store-summary.view']));
    const { next } = await call(requirePermission('reports.store-summary.view'), { user });
    expect(next).toHaveBeenCalled();
  });

  it('lets through the module-wide key that implies it', async () => {
    getPermissionKeys.mockResolvedValue(new Set(['reports.access']));
    const { next } = await call(requirePermission('reports.store-summary.view'), { user });
    expect(next).toHaveBeenCalled();
  });

  it('does not let a view key stand in for an admin action', async () => {
    getPermissionKeys.mockResolvedValue(new Set(['reports.access', 'reports.store-summary.view']));
    const { next, res } = await call(requirePermission('reports.data.refresh'), { user });
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('accepts any of several keys', async () => {
    getPermissionKeys.mockResolvedValue(new Set(['reports.marketing-dashboard.view']));
    const mw = requirePermission('reports.head-office-executive-summary.view', 'reports.marketing-dashboard.view');
    expect((await call(mw, { user })).next).toHaveBeenCalled();
  });

  it('answers 401 without a session', async () => {
    const { res } = await call(requirePermission('reports.store-summary.view'), {});
    expect(res.status).toHaveBeenCalledWith(401);
  });
});

describe('requireClientScope', () => {
  it('requires a client or website id', async () => {
    const { res, next } = await call(requireClientScope, { user });
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('skips the lookup for all-clients users', async () => {
    getAllowedClients.mockResolvedValue('all');
    const { next } = await call(requireClientScope, { user: { id: '1', allClients: true }, params: { websiteId: '9' } });
    expect(next).toHaveBeenCalled();
    expect(clientsOfWebsites).not.toHaveBeenCalled();
  });

  it("allows a website of the user's client", async () => {
    getAllowedClients.mockResolvedValue(new Set(['1436']));
    clientsOfWebsites.mockResolvedValue(new Map([['55', '1436']]));
    const { next } = await call(requireClientScope, { user, params: { websiteId: '55' } });
    expect(next).toHaveBeenCalled();
  });

  it("refuses another client's website", async () => {
    getAllowedClients.mockResolvedValue(new Set(['1436']));
    clientsOfWebsites.mockResolvedValue(new Map([['56', '200']]));
    const { next, res } = await call(requireClientScope, { user, body: { websiteId: '56' } });
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('refuses an unknown website', async () => {
    getAllowedClients.mockResolvedValue(new Set(['1436']));
    clientsOfWebsites.mockResolvedValue(new Map());
    const { res } = await call(requireClientScope, { user, query: { websiteId: '999' } });
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('checks every id a request names: an allowed website cannot carry a foreign clientId', async () => {
    getAllowedClients.mockResolvedValue(new Set(['1436']));
    clientsOfWebsites.mockResolvedValue(new Map([['55', '1436']]));
    const { res } = await call(requireClientScope, { user, body: { websiteId: '55', clientId: '200' } });
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('allows a clientId on the list', async () => {
    getAllowedClients.mockResolvedValue(new Set(['1436']));
    clientsOfWebsites.mockResolvedValue(new Map());
    const { next } = await call(requireClientScope, { user, params: { clientId: '1436' } });
    expect(next).toHaveBeenCalled();
  });
});
