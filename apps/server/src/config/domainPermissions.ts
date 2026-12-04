// apps/server/src/config/domainPermissions.ts
import type { DomainPermissionRule } from '@argos/types';

/**
 * Default module permissions for people who join automatically: a first
 * sign-in from an internal domain (ALLOWED_EMAIL_DOMAINS). Invited users get
 * no defaults; an admin grants their access. Rules use module slugs (not IDs)
 * for portability across environments.
 */
export const domainPermissionRules: DomainPermissionRule[] = [
  {
    // StatBid employees.
    //
    // `admin` is granted at access level only, deliberately. Admin rights on
    // the admin module unlock the Permission Manager, Account Status, and
    // Module Manager create/update/delete — the ability to change everyone
    // else's permissions should be granted explicitly, not handed to every
    // new signup. Promote individuals in the Permission Manager as needed.
    domain: 'statbid.com',
    permissions: [
      { moduleSlug: 'admin', access: true, admin: false },
      { moduleSlug: 'reports', access: true, admin: true },
    ],
  },
];

/**
 * Get permissions for a given email domain
 * @param emailDomain The domain part of the user's email (e.g., 'statbid.com')
 * @returns Array of permission objects or empty array if no rules match
 */
export function getPermissionsForDomain(emailDomain: string): DomainPermissionRule['permissions'] {
  const rule = domainPermissionRules.find((r) => {
    if (Array.isArray(r.domain)) {
      return r.domain.includes(emailDomain);
    }
    return r.domain === emailDomain;
  });

  return rule?.permissions || [];
}
