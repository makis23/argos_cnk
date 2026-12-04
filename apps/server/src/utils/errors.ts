// apps/server/src/utils/errors.ts
import type { SignInRejection } from '@argos/types';

export class OAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OAuthError';
  }
}

export class AuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

export class AuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthorizationError';
  }
}

/** A Google sign-in refused by the access rules; `reason` goes to the login page. */
export class SignInRejectedError extends Error {
  constructor(public readonly reason: SignInRejection) {
    super(`Sign-in refused: ${reason}`);
    this.name = 'SignInRejectedError';
  }
}
