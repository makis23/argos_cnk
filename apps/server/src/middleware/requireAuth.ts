// apps/server/src/middleware/requireAuth.ts
import { Request, Response, NextFunction } from 'express';
import { tagAuthPolicy } from './routePolicy';

const sessionExpired = (res: Response) =>
  res.status(401).json({
    success: false,
    error: 'Session expired, please sign in again',
  });

/**
 * Rejects requests without a signed-in StatBid (internal) user. For routes
 * shared by every module, where no single module permission applies. Same 401
 * body as checkModulePermission so the client's session-expired prompt handles
 * it. External (client) users get 403: these routes are staff-only.
 */
export const requireAuth = tagAuthPolicy((req: Request, res: Response, next: NextFunction) => {
  if (!req.isAuthenticated() || !req.user) {
    return sessionExpired(res);
  }
  if (req.user.userType !== 'internal') {
    return res.status(403).json({ success: false, error: 'This area is only available to StatBid staff' });
  }
  return next();
}, 'login');

/**
 * Any signed-in user, external (client) users included. Only for routes that
 * expose no client data, or that run requireClientScope; routePolicy.test.ts
 * keeps the list of routes using it.
 */
export const requireAnyAccount = tagAuthPolicy((req: Request, res: Response, next: NextFunction) => {
  if (!req.isAuthenticated() || !req.user) {
    return sessionExpired(res);
  }
  return next();
}, 'login:any');
