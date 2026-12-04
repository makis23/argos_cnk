// apps/server/src/services/google-ads-api/errors.ts
//
// Reading Google Ads failures. The SDK throws plain objects, not Errors, so these turn them into
// error names and readable text.
import { errors } from 'google-ads-api';
import type { GoogleAdsFailure, GoogleAdsFailureError } from '@argos/types';

const ERROR_ENUMS: Record<string, Record<string, number>> = {
  authorization_error: errors.AuthorizationErrorEnum.AuthorizationError as unknown as Record<string, number>,
  identity_verification_error: errors.IdentityVerificationErrorEnum.IdentityVerificationError as unknown as Record<string, number>,
};

/**
 * The error names a Google Ads failure carries for one error family, e.g.
 * ['BILLING_NOT_ON_MONTHLY_INVOICING']. GAQL queries return the code as a number and service
 * calls as a name, so both are normalised to the name.
 */
function failureErrors(error: unknown): GoogleAdsFailureError[] {
  const failure = error as GoogleAdsFailure | null | undefined;
  return failure?.errors ?? failure?.failure?.errors ?? [];
}

export function googleAdsErrorNames(error: unknown, family: keyof typeof ERROR_ENUMS): string[] {
  const list = failureErrors(error);
  const byValue = Object.fromEntries(Object.entries(ERROR_ENUMS[family]!).map(([name, value]) => [value, name]));
  return list
    .map((e) => e?.error_code?.[family])
    .filter((code) => code !== undefined && code !== null)
    .map((code) => (typeof code === 'number' ? byValue[code] ?? String(code) : String(code)));
}

/** Readable text for a Google Ads failure; the library throws objects, not Errors. */
export function describeGoogleAdsError(error: unknown): string {
  const list = failureErrors(error);
  if (list.length > 0) {
    return list
      .slice(0, 3)
      .map((e) => {
        const code = Object.entries(e?.error_code ?? {}).find(([, v]) => v != null);
        return `${code ? `${code[0]}=${String(code[1])}` : 'unknown_error'}: ${e?.message ?? '(no message)'}`;
      })
      .join(' | ');
  }
  if (error instanceof Error) return error.message;
  const message = (error as GoogleAdsFailure | null)?.message;
  if (message) return String(message);
  // An object we don't recognise: show it rather than "[object Object]".
  try {
    const json = JSON.stringify(error);
    if (json && json !== '{}') return json.length > 500 ? `${json.slice(0, 500)}…` : json;
  } catch {
    // circular or otherwise not serialisable
  }
  return String(error);
}

/** Rethrows a Google Ads failure as an Error, so the issue writer records a readable reason. */
export function asError(error: unknown, context: string): Error {
  return new Error(`${context}: ${describeGoogleAdsError(error)}`);
}
