// apps/server/src/modules/checks/services/google-ads.ts
//
// Google Ads access for the account-health checks. An account's status is read from the
// manager account's customer_client, never from the account itself: Google refuses GAQL sent
// to a customer that is not enabled (AuthorizationError.CUSTOMER_NOT_ENABLED), which is exactly
// the state these checks exist to see.

import { enums } from 'google-ads-api';
import type { CheckRunContext, ManagerAccountStatus } from '@argos/types';
import { googleAdsCustomer, googleAdsLoginCustomerId } from '../../../services/google-ads-api';

// One customer_client query per batch, shared by every target in it. listTargets can't call
// the API, so evaluate() reads it here. A failure rejects every target's evaluate: failed runs.
let batch: { runId: number; statuses: Promise<Map<string, ManagerAccountStatus>> } | null = null;

export function managerStatuses(ctx: CheckRunContext): Promise<Map<string, ManagerAccountStatus>> {
  if (batch?.runId !== ctx.runId) {
    batch = { runId: ctx.runId, statuses: queryManagerStatuses() };
  }
  return batch.statuses;
}

async function queryManagerStatuses(): Promise<Map<string, ManagerAccountStatus>> {
  const rows = await googleAdsCustomer(googleAdsLoginCustomerId()).query(`
    SELECT customer_client.id, customer_client.status, customer_client.descriptive_name
      FROM customer_client
     WHERE customer_client.manager = FALSE
  `);
  const statuses = new Map<string, ManagerAccountStatus>();
  for (const row of rows) {
    const client = row.customer_client;
    if (!client?.id) continue;
    const customerId = String(client.id);
    statuses.set(customerId, {
      customerId,
      status: Number(client.status ?? enums.CustomerStatus.UNSPECIFIED),
      descriptiveName: client.descriptive_name || null,
    });
  }
  return statuses;
}

/** Number of campaigns whose own status is ENABLED. Throws when the account refuses the query. */
export async function countEnabledCampaigns(customerId: string): Promise<number> {
  const rows = await googleAdsCustomer(customerId).query(`
    SELECT campaign.id FROM campaign WHERE campaign.status = 'ENABLED'
  `);
  return rows.length;
}

export function customerStatusName(status: number): string {
  return (enums.CustomerStatus as Record<number, string>)[status] ?? `UNRECOGNISED_${status}`;
}
