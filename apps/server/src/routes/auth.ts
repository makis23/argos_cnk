// apps/server/src/routes/auth.ts
import express, { Router } from 'express';
import passport from '../config/passport';
import { sessionService } from '../services/sessionService';
import env from '../config/env';
import { log } from '../utils/log';
import type { SignInRejection } from '@argos/types';

/** Reasons the login page knows how to explain; anything else is shown as a generic error. */
const SIGN_IN_REJECTIONS = new Set<string>([
  'not_invited',
  'disabled',
  'expired',
  'unverified_email',
  'error',
] satisfies SignInRejection[]);

const router: Router = express.Router();

router.get('/google', (req, res, next) => {
  log.info('auth', 'Google auth initiated');
  log.info('auth', 'Using callback URL:', env.GOOGLE_OAUTH_CALLBACK_URL);
  passport.authenticate('google', {
    scope: ['profile', 'email'],
  })(req, res, next);
});

router.get('/google/callback', (req, res, next) => {
  passport.authenticate('google', (err: Error | null, user: Express.User | false, info: { message?: string } | undefined) => {
    if (err) {
      log.error('auth', 'Google callback failed', undefined, err);
    }
    if (!user) {
      const reason = SIGN_IN_REJECTIONS.has(info?.message ?? '') ? info!.message! : 'error';
      return res.redirect(`${env.CORS_ORIGIN}/login?error=${reason}`);
    }

    // req.logIn regenerates the session id, so the login is recorded after it.
    // If the record can't be written the sign-in is undone: an unrecorded login
    // could not be revoked from Usage → Logins.
    req.logIn(user, async (loginErr) => {
      try {
        if (loginErr) throw loginErr;
        await sessionService.recordLogin(Number(user.id), req.sessionID);
        return res.redirect(env.CORS_ORIGIN);
      } catch (error) {
        log.error('auth', 'Login failed after Google sign-in', { userId: user.id }, error);
        return req.session.destroy(() => res.redirect(`${env.CORS_ORIGIN}/login?error=error`));
      }
    });
  })(req, res, next);
});

router.get('/logout', async (req, res) => {
  const sessionId = req.sessionID;
  try {
    if (req.user) {
      await sessionService.endLogin(sessionId);
    }
  } catch (error) {
    log.error('auth', 'Could not remove the login record at sign-out', undefined, error);
  }
  // Destroying the session is what signs the browser out; do it even if the
  // record above failed.
  req.logout(() => {
    req.session.destroy(() => {
      res.clearCookie('argos.sid');
      res.redirect(`${env.CORS_ORIGIN}/login`);
    });
  });
});

export const authRoutes = router;