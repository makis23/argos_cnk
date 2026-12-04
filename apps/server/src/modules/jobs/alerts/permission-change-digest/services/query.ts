// apps/server/src/modules/jobs/alerts/permission-change-digest/services/query.ts
import type { AccessChangeRow } from '@argos/types';
import { fetchAccessChanges } from '../../../../admin/access/changeLog';

/** Access changes (permissions, roles, invitations, disables, expiry) in the last `hours` hours. */
export async function fetchRecentPermissionChanges(hours: number): Promise<AccessChangeRow[]> {
  return fetchAccessChanges({ sinceHours: hours });
}
