// apps/server/src/middleware/routePolicy.ts
import { Request, Response, NextFunction, RequestHandler } from 'express';

/**
 * Who may call each /api route.
 *
 * Deny by default: `requireAuthUnlessPublic` (mounted first on the /api router)
 * rejects any request without a signed-in user unless its route is listed in
 * PUBLIC_ROUTES. Each route also declares who may call it, in one of these ways:
 *   - checkModulePermission(slug, 'access' | 'admin'): users with that module permission
 *   - requirePermission(key): users holding a catalogue permission key
 *   - requireAuth: any signed-in internal user; requireAnyAccount: external users too
 *   - an entry in PUBLIC_ROUTES: callers without an Argos session
 * A route an external user can reach must also run requireClientScope. External
 * users never hold module-wide keys, so module routes are closed to them.
 * routePolicy.test.ts walks the real router and fails on any route that declares none.
 */

type AuthPolicy =
  | `module:${string}:${'access' | 'admin'}`
  | `perm:${string}` // requirePermission; several keys joined with '|' mean any of them
  | 'login' // any signed-in StatBid (internal) user
  | 'login:any' // any signed-in user, external ones included
  | 'client-scope'; // requireClientScope: not who may call, but which client's data

/** Marks a middleware with the policy it enforces, so the route test can find it. */
export const tagAuthPolicy = <T extends RequestHandler>(handler: T, policy: AuthPolicy) =>
  Object.assign(handler, { authPolicy: policy });

type PublicCaller =
  | 'cron' // Cloud Scheduler; checked by authenticateCronRequest (production only)
  | 'webhook' // signed by the sender; the route verifies the signature
  | 'shared-secret' // a header secret the controller checks
  | 'oauth-callback' // a provider's browser redirect, which arrives without the session cookie
  | 'email-link' // opened from an email we sent
  | 'shopify-app' // the Shopify app. NOT authenticated today: known gap, fixing it needs app changes
  | 'pre-login'; // the client calls it before sign-in, or the handler checks the session itself

interface PublicRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | '*';
  /** Relative to /api. `:name` matches one segment; a trailing `/*` matches everything below. */
  path: string;
  caller: PublicCaller;
  note: string;
}

export const PUBLIC_ROUTES: PublicRoute[] = [
  { method: '*', path: '/jobs/*', caller: 'cron', note: 'jobsRouter applies authenticateCronRequest in production' },
  { method: 'POST', path: '/webhooks/webhook/resend', caller: 'webhook', note: 'Resend, svix signature' },
  { method: 'POST', path: '/dev-tools/webhooks/webhook/resend', caller: 'webhook', note: 'Resend, svix signature' },
  { method: 'POST', path: '/dev-tools/feed-data-tool/hosted-sftp/auth', caller: 'shared-secret', note: 'SFTPGo external auth, X-Argos-Hook-Secret' },
  { method: 'GET', path: '/time/calendar/callback', caller: 'oauth-callback', note: 'Google Calendar connect' },
  { method: 'GET', path: '/dev-tools/bing-ads/oauth-callback', caller: 'oauth-callback', note: 'Microsoft Ads connect' },
  { method: 'GET', path: '/dev-tools/email/chart/:filename', caller: 'email-link', note: 'chart images in report emails' },
  { method: 'GET', path: '/dev-tools/email/static/:filename', caller: 'email-link', note: 'static images in report emails' },
  { method: 'GET', path: '/dev-tools/engagement-reporting/feedback/thumbs_up', caller: 'email-link', note: 'feedback buttons in report emails' },
  { method: 'GET', path: '/dev-tools/engagement-reporting/feedback/thumbs_down', caller: 'email-link', note: 'feedback buttons in report emails' },
  { method: '*', path: '/shopify/*', caller: 'shopify-app', note: 'unauthenticated: returns store tokens and accepts writes' },
  { method: '*', path: '/dev-tools/shopify/*', caller: 'shopify-app', note: 'mirrors /shopify; its permission checks are commented out' },
  { method: 'GET', path: '/user', caller: 'pre-login', note: 'useAuth asks who is signed in; the handler returns 401 itself' },
];

const matchesPath = (pattern: string, path: string): boolean => {
  const want = pattern.split('/').filter(Boolean);
  const got = path.split('/').filter(Boolean);
  const prefix = want[want.length - 1] === '*';
  if (prefix) want.pop();
  if (prefix ? got.length < want.length : got.length !== want.length) return false;
  return want.every((segment, i) => segment.startsWith(':') || segment === got[i]);
};

export const isPublicRoute = (method: string, path: string): boolean =>
  PUBLIC_ROUTES.some(
    (route) => (route.method === '*' || route.method === method.toUpperCase()) && matchesPath(route.path, path),
  );

export const requireAuthUnlessPublic = (req: Request, res: Response, next: NextFunction) => {
  if ((req.isAuthenticated() && req.user) || isPublicRoute(req.method, req.path)) {
    return next();
  }
  return res.status(401).json({
    success: false,
    error: 'Session expired, please sign in again',
  });
};
