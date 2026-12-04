// apps/server/src/modules/admin/access/middleware.ts
import type { NextFunction, Request, Response } from 'express';
import type { PermissionKey } from '@argos/types';
import { holdsPermission, permissionDefinition } from '@argos/types';
import { tagAuthPolicy } from '../../../middleware/routePolicy';
import { log } from '../../../utils/log';
import { getPermissionKeys } from './permissionStore';
import { clientsOfWebsites, getAllowedClients } from './clientScope';

const sessionExpired = (res: Response) =>
  res.status(401).json({ success: false, error: 'Session expired, please sign in again' });

/**
 * Lets the request through when the user holds any of `keys` (catalogue keys;
 * the module-wide key that implies each one also counts). Unknown keys fail at
 * startup, so a typo can't silently close or open a route.
 */
export function requirePermission(...keys: PermissionKey[]) {
  for (const key of keys) {
    if (!permissionDefinition(key)) {
      throw new Error(`requirePermission: '${key}' is not in the permission catalogue`);
    }
  }

  const middleware = async (req: Request, res: Response, next: NextFunction) => {
    if (!req.isAuthenticated() || !req.user) return sessionExpired(res);
    try {
      const held = await getPermissionKeys(Number(req.user.id));
      if (keys.some((key) => holdsPermission(held, key))) return next();
      return res.status(403).json({ success: false, error: 'You do not have permission for this' });
    } catch (error) {
      log.error('access', 'Permission check failed', { keys }, error);
      return res.status(500).json({ success: false, error: 'Internal server error during permission check' });
    }
  };
  return tagAuthPolicy(middleware, `perm:${keys.join('|')}`);
}

const CLIENT_FIELDS = ['clientId', 'client_id'] as const;
const WEBSITE_FIELDS = ['websiteId', 'website_id'] as const;

/** Every client / website id the request names, from the path, query string and JSON body. */
function idsIn(req: Request, fields: readonly string[]): string[] {
  const sources = [req.params, req.query, req.body && typeof req.body === 'object' ? req.body : {}] as Record<
    string,
    unknown
  >[];
  const ids: string[] = [];
  for (const source of sources) {
    for (const field of fields) {
      const value = source[field];
      if (value === undefined || value === null || value === '') continue;
      for (const v of Array.isArray(value) ? value : [value]) ids.push(String(v));
    }
  }
  return ids;
}

/**
 * Rejects a request for a client the user may not see. Reads every clientId /
 * websiteId in the path, query string and body; each must belong to an allowed
 * client, and at least one must be present (400 otherwise, so a route that
 * forgets to send one fails loudly instead of returning everything).
 */
export const requireClientScope = tagAuthPolicy(async (req: Request, res: Response, next: NextFunction) => {
  if (!req.isAuthenticated() || !req.user) return sessionExpired(res);

  const clientIds = idsIn(req, CLIENT_FIELDS);
  const websiteIds = idsIn(req, WEBSITE_FIELDS);
  if (clientIds.length === 0 && websiteIds.length === 0) {
    return res.status(400).json({ success: false, error: 'clientId or websiteId is required' });
  }

  try {
    const allowed = await getAllowedClients(req.user);
    if (allowed === 'all') return next();

    const websiteClients = await clientsOfWebsites(websiteIds);
    const permitted =
      clientIds.every((id) => allowed.has(id)) &&
      websiteIds.every((id) => {
        const clientId = websiteClients.get(id);
        return clientId !== undefined && clientId !== null && allowed.has(clientId);
      });

    if (permitted) return next();
    log.warn('access', 'Client scope refused', { userId: req.user.id, path: req.path, clientIds, websiteIds });
    return res.status(403).json({ success: false, error: 'You do not have access to this client' });
  } catch (error) {
    log.error('access', 'Client scope check failed', { path: req.path }, error);
    return res.status(500).json({ success: false, error: 'Internal server error during access check' });
  }
}, 'client-scope');
