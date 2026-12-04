// apps/server/src/modules/admin/access/signInPolicy.ts
//
// Who may sign in, and whether an existing account may keep using its session.
// Pure functions so the rules are tested without a database.
//
// The account row is the source of truth. The internal-domain list
// (ALLOWED_EMAIL_DOMAINS) only decides who joins automatically on first
// sign-in; everyone else needs an invitation (a user row created by an admin).
// Removing a domain therefore stops new sign-ups from it but does not lock out
// existing accounts: disabling an account is an explicit admin action.

import type { UserStatus, SignInRejection } from '@argos/types';

interface AccountState {
  status: UserStatus;
  accessExpiresAt: Date | null;
}

type SignInDecision =
  | { kind: 'create_internal' }
  | { kind: 'sign_in'; activate: boolean }
  | { kind: 'reject'; reason: SignInRejection };

export function isExpired(account: AccountState, now: Date): boolean {
  return account.accessExpiresAt !== null && account.accessExpiresAt.getTime() <= now.getTime();
}

/** Whether a signed-in account may keep using Argos. Checked on every request. */
export function canUseSession(account: AccountState, now: Date): boolean {
  return account.status === 'active' && !isExpired(account, now);
}

export function decideSignIn(input: {
  /** The matching user row, or null when this email has none. */
  account: AccountState | null;
  emailDomain: string;
  emailVerified: boolean;
  internalDomains: string[];
  now: Date;
}): SignInDecision {
  const { account, emailDomain, emailVerified, internalDomains, now } = input;

  // Matching on email is only safe when Google vouches that the person owns it.
  if (!emailVerified) {
    return { kind: 'reject', reason: 'unverified_email' };
  }

  if (!account) {
    return internalDomains.includes(emailDomain.toLowerCase())
      ? { kind: 'create_internal' }
      : { kind: 'reject', reason: 'not_invited' };
  }

  if (account.status === 'disabled') {
    return { kind: 'reject', reason: 'disabled' };
  }
  if (isExpired(account, now)) {
    return { kind: 'reject', reason: 'expired' };
  }
  return { kind: 'sign_in', activate: account.status === 'invited' };
}
