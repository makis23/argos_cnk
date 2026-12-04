// packages/types/src/auth.ts
import type { UserStatus, UserType } from './access';

/** The signed-in person, as the server attaches it to each request and returns it from /api/user. */
export interface User {
  id: string;
  email: string;
  name: string | null;
  googleId?: string;
  profilePicture?: string;
  /** internal = StatBid staff (all clients by default); external = invited client users. */
  userType: UserType;
  status: UserStatus;
  /** True when the user may see every client; otherwise their client list applies. */
  allClients: boolean;
  /** ISO timestamp after which sign-in and every request are refused; null = no expiry. */
  accessExpiresAt: string | null;
}

export interface GoogleProfile {
  id: string;
  emails: Array<{ value: string; verified: boolean }>;
  displayName: string;
  photos?: Array<{ value: string }>;
}
