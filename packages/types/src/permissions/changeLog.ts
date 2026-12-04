// packages/types/src/permissions/changeLog.ts

/** A permissions admin eligible to receive the permission change digest. */
export interface PermissionDigestRecipient {
  userId: number;
  name: string;
  email: string;
  slackId: string | null;
}
