// apps/server/src/utils/cloudRunAuth.ts
import { GoogleAuth, IdTokenClient } from 'google-auth-library';

const clients = new Map<string, Promise<IdTokenClient>>();

/**
 * Authorization header for calling a private Cloud Run service (*.run.app) at `url`.
 * Any other URL (a service run locally, e.g. http://localhost:8002) gets no header.
 * Clients are cached per service; the ID token inside is refreshed before it expires.
 */
export async function cloudRunAuthHeaders(url: string): Promise<Record<string, string>> {
  const { origin, hostname } = new URL(url);
  if (!hostname.endsWith('.run.app')) return {};

  let client = clients.get(origin);
  if (!client) {
    client = new GoogleAuth().getIdTokenClient(origin).catch(error => {
      clients.delete(origin); // let the next call retry
      throw error;
    });
    clients.set(origin, client);
  }
  const authorization = (await (await client).getRequestHeaders()).get('authorization');
  return authorization ? { Authorization: authorization } : {};
}
