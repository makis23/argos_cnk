// apps/server/src/modules/admin/access/signInPolicy.test.ts
import { describe, expect, it } from 'vitest';
import { canUseSession, decideSignIn } from './signInPolicy';

const now = new Date('2026-10-15T12:00:00Z');
const internalDomains = ['statbid.com', 'poolaroo.com'];
const base = { emailVerified: true, internalDomains, now };

describe('decideSignIn', () => {
  it('creates an internal account for a new internal-domain email', () => {
    expect(decideSignIn({ ...base, account: null, emailDomain: 'statbid.com' })).toEqual({ kind: 'create_internal' });
  });

  it('matches internal domains case-insensitively', () => {
    expect(decideSignIn({ ...base, account: null, emailDomain: 'StatBid.com' })).toEqual({ kind: 'create_internal' });
  });

  it('refuses an uninvited outside email', () => {
    expect(decideSignIn({ ...base, account: null, emailDomain: 'windsorplywood.com' })).toEqual({
      kind: 'reject',
      reason: 'not_invited',
    });
  });

  it('refuses an unverified email even on an internal domain', () => {
    expect(decideSignIn({ ...base, emailVerified: false, account: null, emailDomain: 'statbid.com' })).toEqual({
      kind: 'reject',
      reason: 'unverified_email',
    });
  });

  it('activates an invited account on first sign-in', () => {
    const account = { status: 'invited' as const, accessExpiresAt: null };
    expect(decideSignIn({ ...base, account, emailDomain: 'gmail.com' })).toEqual({ kind: 'sign_in', activate: true });
  });

  it('signs in an active account', () => {
    const account = { status: 'active' as const, accessExpiresAt: new Date('2027-01-01T00:00:00Z') };
    expect(decideSignIn({ ...base, account, emailDomain: 'gmail.com' })).toEqual({ kind: 'sign_in', activate: false });
  });

  it('refuses a disabled account, even on an internal domain', () => {
    const account = { status: 'disabled' as const, accessExpiresAt: null };
    expect(decideSignIn({ ...base, account, emailDomain: 'statbid.com' })).toEqual({ kind: 'reject', reason: 'disabled' });
  });

  it('refuses an expired account, including an expired invitation', () => {
    const expired = new Date('2026-10-15T11:59:59Z');
    expect(decideSignIn({ ...base, account: { status: 'active', accessExpiresAt: expired }, emailDomain: 'x.com' })).toEqual({
      kind: 'reject',
      reason: 'expired',
    });
    expect(decideSignIn({ ...base, account: { status: 'invited', accessExpiresAt: expired }, emailDomain: 'x.com' })).toEqual({
      kind: 'reject',
      reason: 'expired',
    });
  });

  it('keeps an existing account working after its domain leaves the internal list', () => {
    const account = { status: 'active' as const, accessExpiresAt: null };
    expect(decideSignIn({ ...base, internalDomains: ['statbid.com'], account, emailDomain: 'poolaroo.com' })).toEqual({
      kind: 'sign_in',
      activate: false,
    });
  });
});

describe('canUseSession', () => {
  it('allows an active, unexpired account', () => {
    expect(canUseSession({ status: 'active', accessExpiresAt: null }, now)).toBe(true);
  });

  it('ends the session at the expiry instant', () => {
    expect(canUseSession({ status: 'active', accessExpiresAt: now }, now)).toBe(false);
  });

  it('refuses disabled and invited accounts', () => {
    expect(canUseSession({ status: 'disabled', accessExpiresAt: null }, now)).toBe(false);
    expect(canUseSession({ status: 'invited', accessExpiresAt: null }, now)).toBe(false);
  });
});
