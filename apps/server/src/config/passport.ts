// apps/server/src/config/passport.ts
import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import type { Profile, VerifyCallback } from 'passport-google-oauth20';
import type { GoogleProfile, SignInRejection } from '@argos/types';
import { authService } from '../services/authService';
import env from './env';
import { SignInRejectedError } from '../utils/errors';
import { canUseSession } from '../modules/admin/access/signInPolicy';

passport.serializeUser((user: Express.User, done) => {
  done(null, user.id);
});

// Runs on every request with a session, so a disabled or expired account is
// signed out on its next click. done(null, false) makes passport drop the user
// from the session. A database error is passed on as an error instead: it must
// not sign everyone out.
passport.deserializeUser(async (id: string, done) => {
  try {
    const user = await authService.getUserById(id);
    const account = user && {
      status: user.status,
      accessExpiresAt: user.accessExpiresAt ? new Date(user.accessExpiresAt) : null,
    };
    if (!user || !account || !canUseSession(account, new Date())) {
      return done(null, false);
    }
    return done(null, user);
  } catch (error) {
    return done(error);
  }
});

passport.use(
  new GoogleStrategy(
    {
      clientID: env.GOOGLE_OAUTH_CLIENT_ID,
      clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET,
      callbackURL: env.GOOGLE_OAUTH_CALLBACK_URL,
    },
    async (_accessToken: string, _refreshToken: string, profile: Profile, done: VerifyCallback) => {
      try {
        const user = await authService.signIn({
          id: profile.id,
          emails: (profile.emails ?? []) as GoogleProfile['emails'],
          displayName: profile.displayName,
          photos: profile.photos,
        });
        return done(null, user);
      } catch (error) {
        // signIn logs the details; the login page only needs the reason.
        const reason: SignInRejection = error instanceof SignInRejectedError ? error.reason : 'error';
        return done(null, false, { message: reason });
      }
    },
  ),
);

export default passport;
