// packages/types/src/access/catalogue.ts
//
// Permission keys finer than a whole module. Server routes, client screens and
// the Permission Manager all read this list, so they cannot drift apart.
//
// Module-wide keys (`<slug>.access`, `<slug>.admin`) are not listed: they come
// from the module table. Each feature key here is also granted by one of them
// (`impliedBy`), so staff who hold the module keep everything they have today;
// the feature keys exist to give someone less than the whole module.

import type { PermissionKey } from './index';

export interface PermissionDefinition {
  /** `<module>.<feature>.<action>`. */
  key: PermissionKey;
  /** Module slug the key belongs to. */
  module: string;
  label: string;
  description: string;
  /** The module-wide key that also grants this one. */
  impliedBy: PermissionKey;
  /**
   * May be held by external (client) users. Only true when every route behind
   * the key checks the caller's client list; routePolicy.test.ts enforces it.
   */
  externalSafe: boolean;
}

export const PERMISSION_CATALOGUE: readonly PermissionDefinition[] = [
  {
    key: 'reports.head-office-executive-summary.view',
    module: 'reports',
    label: 'Head Office Executive Summary',
    description: 'View the Head Office Executive Summary report.',
    impliedBy: 'reports.access',
    externalSafe: true,
  },
  {
    key: 'reports.marketing-dashboard.view',
    module: 'reports',
    label: 'Marketing Dashboard',
    description: 'View the Marketing Dashboard report.',
    impliedBy: 'reports.access',
    externalSafe: true,
  },
  {
    key: 'reports.store-summary.view',
    module: 'reports',
    label: 'Store Summary',
    description: 'View the Store Summary report.',
    impliedBy: 'reports.access',
    externalSafe: true,
  },
  {
    key: 'reports.store-location-summary.view',
    module: 'reports',
    label: 'Store Location Summary',
    description: 'View the Store Location Summary report.',
    impliedBy: 'reports.access',
    externalSafe: true,
  },
  {
    key: 'reports.data.refresh',
    module: 'reports',
    label: 'Refresh report data',
    description: 'Re-pull report data into the report cache and watch the upload progress.',
    impliedBy: 'reports.admin',
    externalSafe: false,
  },
];

const BY_KEY = new Map(PERMISSION_CATALOGUE.map((d) => [d.key, d]));

export const permissionDefinition = (key: PermissionKey): PermissionDefinition | undefined => BY_KEY.get(key);

/** Keys that may be held by external users. Module-wide keys never are. */
export const isExternalSafe = (key: PermissionKey): boolean => BY_KEY.get(key)?.externalSafe === true;

/**
 * Whether a set of held keys grants `key`: the key itself, or for a catalogue
 * key the module-wide key that implies it.
 */
export function holdsPermission(held: ReadonlySet<PermissionKey>, key: PermissionKey): boolean {
  if (held.has(key)) return true;
  const implied = BY_KEY.get(key)?.impliedBy;
  return implied !== undefined && held.has(implied);
}

/** Whether the held keys give anything at all inside a module (its sidebar entry shows). */
export function holdsAnyInModule(held: ReadonlySet<PermissionKey>, moduleSlug: string): boolean {
  const prefix = `${moduleSlug}.`;
  for (const key of held) if (key.startsWith(prefix)) return true;
  return false;
}
