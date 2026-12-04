// apps/client/src/components/app/LoginError.tsx
import React from 'react';
import type { SignInRejection } from '@argos/types';
import { Alert } from '@/components/ui';

interface LoginErrorProps {
  /** The `?error=` value the server's Google callback redirects with. */
  errorType: string | null;
}

const MESSAGES: Record<SignInRejection, { title: string; message: string }> = {
  not_invited: {
    title: 'No access yet',
    message: 'This Google account has not been invited to Argos. Ask your StatBid contact to invite this email address.',
  },
  disabled: {
    title: 'Access disabled',
    message: 'Your Argos access has been turned off. Contact your StatBid administrator if you think this is a mistake.',
  },
  expired: {
    title: 'Access expired',
    message: 'Your Argos access has expired. Contact your StatBid administrator to extend it.',
  },
  unverified_email: {
    title: 'Email not verified',
    message: 'Google has not verified the email on this account. Verify it with Google, then sign in again.',
  },
  error: {
    title: 'Sign-in failed',
    message: 'Something went wrong while signing you in. Please try again, or contact support if it keeps happening.',
  },
};

export const LoginError: React.FC<LoginErrorProps> = ({ errorType }) => {
  if (!errorType) return null;
  const config = MESSAGES[errorType as SignInRejection] ?? MESSAGES.error;
  return (
    <Alert variant="error" title={config.title} className="mb-4">
      {config.message}
    </Alert>
  );
};
