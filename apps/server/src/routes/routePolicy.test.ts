// apps/server/src/routes/routePolicy.test.ts
import { describe, it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';

// The router imports the whole server. Stub the two modules that act on import:
// env.ts exits without secrets, database.ts opens a connection.
vi.mock('../config/env', () => {
  const env = new Proxy({} as Record<string, string>, {
    get: (_target, key) => {
      if (key === 'NODE_ENV') return 'test';
      // Some modules JSON.parse service-account credentials on import.
      return /CREDENTIALS|_JSON$/.test(String(key)) ? '{}' : 'http://test.local';
    },
  });
  return { default: env, getAllowedDomains: () => [] };
});
vi.mock('../config/database', () => {
  const argosPool = { query: vi.fn(), execute: vi.fn(), getConnection: vi.fn() };
  return { default: argosPool, argosPool };
});

import router from './index';
import { isExternalSafe } from '@argos/types';
import { PUBLIC_ROUTES, isPublicRoute, requireAuthUnlessPublic } from '../middleware/routePolicy';

interface Layer {
  handle: { stack?: Layer[]; authPolicy?: string };
  regexp: RegExp & { fast_slash?: boolean };
  route?: { path: string; methods: Record<string, boolean>; stack: Layer[] };
}

interface Endpoint {
  method: string;
  path: string;
  policies: string[];
}

/** '/^\/dev-tools\/?(?=\/|$)/i' → '/dev-tools' (Express 4 keeps mount paths only as regexps). */
const mountPath = (layer: Layer): string =>
  layer.regexp.fast_slash
    ? ''
    : layer.regexp.source
        .replace(/^\^/, '')
        .replace('\\/?(?=\\/|$)', '')
        .replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, ':param')
        .replace(/\\(.)/g, '$1');

const covers = (mount: string, path: string) => mount === '' || path === mount || path.startsWith(`${mount}/`);

const collect = (stack: Layer[], prefix: string, inherited: { mount: string; policy: string }[]): Endpoint[] => {
  const active = [...inherited];
  const endpoints: Endpoint[] = [];
  for (const layer of stack) {
    if (layer.route) {
      const path = prefix + layer.route.path;
      const policies = [
        ...active.filter((g) => covers(g.mount, path)).map((g) => g.policy),
        ...layer.route.stack.flatMap((l) => (l.handle.authPolicy ? [l.handle.authPolicy] : [])),
      ];
      for (const method of Object.keys(layer.route.methods)) {
        endpoints.push({ method: method === '_all' ? '*' : method.toUpperCase(), path, policies });
      }
    } else if (layer.handle.stack) {
      const mount = prefix + mountPath(layer);
      endpoints.push(...collect(layer.handle.stack, mount, active.filter((g) => covers(g.mount, mount))));
    } else if (layer.handle.authPolicy) {
      active.push({ mount: prefix + mountPath(layer), policy: layer.handle.authPolicy });
    }
  }
  return endpoints;
};

const endpoints = collect((router as unknown as { stack: Layer[] }).stack, '', []);

/**
 * Whether a policy lets an external (client) user through. External users hold
 * only external-safe catalogue keys, never module-wide ones, and requireAuth
 * turns them away.
 */
const admitsExternal = (policy: string): boolean =>
  policy === 'login:any' ||
  policy === 'client-scope' ||
  (policy.startsWith('perm:') && policy.slice('perm:'.length).split('|').some(isExternalSafe));

/** A signed-in external user gets past every guard on the route. */
const reachableByExternal = (e: Endpoint): boolean =>
  !isPublicRoute(e.method, e.path) &&
  e.policies.some((p) => p !== 'client-scope') &&
  e.policies.every(admitsExternal);

/** Routes open to external users that return no client data, so need no client-scope check. */
const EXTERNAL_WITHOUT_CLIENT_DATA = [
  'GET /permissions/my-permissions', // the caller's own module permissions
  'GET /permissions/my-keys', // the caller's own permission keys
  'GET /permissions/modules', // module names and colours, for navigation
  'GET /modules', // the same module list, read by the client's module registry
  'POST /usage/track', // writes the caller's own usage; the user id comes from the session
  'GET /shared/filters/clients', // the client list itself, already cut to the caller's clients
];

describe('route policy', () => {
  it('finds the API routes', () => {
    expect(endpoints.length).toBeGreaterThan(300);
  });

  it('every route declares who may call it', () => {
    // client-scope says which client's data, not who may call, so it doesn't count.
    const undeclared = endpoints
      .filter((e) => e.policies.every((p) => p === 'client-scope') && !isPublicRoute(e.method, e.path))
      .map((e) => `${e.method} /api${e.path}`);
    expect(undeclared, 'add checkModulePermission, requireAuth, or a PUBLIC_ROUTES entry').toEqual([]);
  });

  it('finds the routes external users can reach', () => {
    const external = endpoints.filter(reachableByExternal).map((e) => `${e.method} ${e.path}`);
    // The report screens, the shared pickers and the caller's own-data routes.
    expect(external).toEqual(
      expect.arrayContaining(['POST /reports/cache/store/summary', 'GET /shared/filters/clients/:clientId/websites']),
    );
    // Report data refresh is staff-only.
    expect(external).not.toContain('POST /reports/cache/store/upload/:websiteId');
  });

  it('every route an external user can reach checks client scope', () => {
    const scoped = endpoints
      .filter((e) => reachableByExternal(e) && !e.policies.includes('client-scope'))
      .map((e) => `${e.method} ${e.path}`)
      .filter((route) => !EXTERNAL_WITHOUT_CLIENT_DATA.includes(route));
    expect(scoped, 'add requireClientScope, or list the route in EXTERNAL_WITHOUT_CLIENT_DATA with a reason').toEqual([]);
  });

  it('every EXTERNAL_WITHOUT_CLIENT_DATA entry is a real external route', () => {
    const external = new Set(
      endpoints.filter(reachableByExternal).map((e) => `${e.method} ${e.path}`),
    );
    expect(EXTERNAL_WITHOUT_CLIENT_DATA.filter((route) => !external.has(route))).toEqual([]);
  });

  it('every PUBLIC_ROUTES entry matches a real route', () => {
    const stale = PUBLIC_ROUTES.filter(
      (p) =>
        !endpoints.some(
          (e) => (p.method === '*' || e.method === '*' || p.method === e.method) && pathMatches(p.path, e.path),
        ),
    ).map((p) => `${p.method} ${p.path}`);
    expect(stale).toEqual([]);
  });
});

describe('requireAuthUnlessPublic', () => {
  const run = (path: string, signedIn: boolean, method = 'GET') => {
    const req = { method, path, isAuthenticated: () => signedIn, user: signedIn ? { id: 1 } : undefined } as unknown as Request;
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() } as unknown as Response;
    const next = vi.fn();
    requireAuthUnlessPublic(req, res, next);
    return { next, res };
  };

  it('rejects an anonymous request to a private route', () => {
    const { next, res } = run('/sem/anything', false);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('lets a signed-in user through', () => {
    expect(run('/sem/anything', true).next).toHaveBeenCalled();
  });

  it('lets an anonymous request through to a public route', () => {
    expect(run('/jobs/demo-cron', false).next).toHaveBeenCalled();
    expect(run('/dev-tools/email/chart/chart-1.png', false).next).toHaveBeenCalled();
  });

  it('matches the method of a public route', () => {
    expect(run('/dev-tools/feed-data-tool/hosted-sftp/auth', false, 'GET').res.status).toHaveBeenCalledWith(401);
  });
});

function pathMatches(pattern: string, path: string): boolean {
  const want = pattern.split('/').filter(Boolean);
  const got = path.split('/').filter(Boolean);
  const prefix = want[want.length - 1] === '*';
  if (prefix) want.pop();
  if (prefix ? got.length < want.length : got.length !== want.length) return false;
  return want.every((s, i) => s.startsWith(':') || s === got[i]);
}
