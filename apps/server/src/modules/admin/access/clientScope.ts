// apps/server/src/modules/admin/access/clientScope.ts
//
// Which clients a user may see. Users with all_clients (every internal user by
// default) see everything; everyone else sees the clients in user_client.

import type { RowDataPacket } from 'mysql2/promise';
import type { AllowedClients, User } from '@argos/types';
import { argosPool } from '../../../config/database';

export async function getAllowedClients(user: Pick<User, 'id' | 'allClients'>): Promise<AllowedClients> {
  if (user.allClients) return 'all';
  const [rows] = await argosPool.execute<RowDataPacket[]>('SELECT client_id FROM user_client WHERE user_id = ?', [
    Number(user.id),
  ]);
  return new Set(rows.map((r) => String(r.client_id)));
}

/** The client each website belongs to (websites.client_id joins clients.id). Unknown websites are absent. */
export async function clientsOfWebsites(websiteIds: string[]): Promise<Map<string, string | null>> {
  if (websiteIds.length === 0) return new Map();
  const [rows] = await argosPool.query<RowDataPacket[]>('SELECT id, client_id FROM websites WHERE id IN (?)', [
    websiteIds,
  ]);
  return new Map(rows.map((r) => [String(r.id), r.client_id === null ? null : String(r.client_id)]));
}
