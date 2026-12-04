// apps/server/src/modules/checks/checks/empty-product-grouping/check.ts
//
// Product Groupings With No Eligible Products (paid_search.empty_product_grouping) on the
// checks platform. The detection (services/) was moved here from the legacy
// jobs/alerts/empty-product-grouping alert with the same definition and entity ids, so the
// issues it opened carry on under the same fingerprints. One daily batch fits the checks
// worker's 1800 s task.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/927367170
//
// Accounts that are not ENABLED are skipped, read from the manager: Google refuses queries sent
// to a cancelled account, which failed this check every day on two of them.

import { RowDataPacket } from 'mysql2';
import { enums } from 'google-ads-api';
import type { CheckModule, CheckRunContext, EmptyProductGroupingTarget, EpgAccountDbRow, IssueRunResult } from '@argos/types';
import { argosPool } from '../../../../config/database';
import { customerStatusName, managerStatuses } from '../../services/google-ads';
import { EMPTY_PRODUCT_GROUPING } from './definition';
import { checkAccount } from './services/check-account';
import { pickAccounts } from './services/accounts';
import { EpgGoogleAds } from './services/google-ads';
import { emptyProductGroupingProfile } from './profile';

interface AccountRow extends RowDataPacket, EpgAccountDbRow {
  website_name: string | null;
  client_name: string | null;
}

let ads: EpgGoogleAds | null = null;

/** Active accounts on active clients, one run per website (pickAccounts), with the names a target carries. */
async function listTargets(): Promise<EmptyProductGroupingTarget[]> {
  const [rows] = await argosPool.query<AccountRow[]>(`
    SELECT ga.id AS google_account_id, c.record_id AS client_id, w.id AS site_id,
           w.name AS website_name, c.name AS client_name
      FROM google_accounts ga
      JOIN websites w ON ga.site_id = w.id
      JOIN clients c ON w.client_id = c.id
     WHERE ga.start_date IS NOT NULL
       AND ga.end_date IS NULL
       AND c.status = 'Active'
     ORDER BY REPLACE(ga.id, '-', ''), w.id
  `);
  const names = new Map(rows.map((row) => [Number(row.site_id), row]));
  return pickAccounts(rows).map((run) => ({
    clientId: run.clientId,
    websiteId: run.siteId,
    websiteName: names.get(run.siteId)?.website_name ?? `Website ${run.siteId}`,
    clientName: names.get(run.siteId)?.client_name ?? '',
    accountRef: run.customerId,
    customerId: run.customerId,
    sharedAccount: run.sharedAccount,
  }));
}

async function evaluate(target: EmptyProductGroupingTarget, ctx: CheckRunContext): Promise<IssueRunResult> {
  const account = (await managerStatuses(ctx)).get(target.customerId);
  if (!account) {
    return { skipped: 'Account is not among the manager account’s customer_client children' };
  }
  if (account.status !== enums.CustomerStatus.ENABLED) {
    return { skipped: `customer_client.status=${account.status} (${customerStatusName(account.status)})` };
  }

  ads ??= new EpgGoogleAds();
  // The end of the metrics window: today 00:00 UTC (the window ends yesterday).
  const asof = new Date(Date.UTC(ctx.startedAt.getUTCFullYear(), ctx.startedAt.getUTCMonth(), ctx.startedAt.getUTCDate()));
  return checkAccount(ads, target.customerId, asof, { siteId: target.websiteId, sharedAccount: target.sharedAccount });
}

export const emptyProductGroupingCheck: CheckModule<EmptyProductGroupingTarget> = {
  meta: {
    id: 'empty_product_grouping',
    name: 'Product Groupings With No Eligible Products',
    description:
      'Flags Shopping and Performance Max listing groups that match no eligible products, so the budget behind them cannot serve.',
    dataSource: 'google_ads',
    issue: EMPTY_PRODUCT_GROUPING,
    defaultSchedule: { frequency: 'daily', time: '05:20', weekdays: null },
    slackTagRole: 'sem_analyst',
  },
  profile: emptyProductGroupingProfile,
  listTargets,
  evaluate,
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.clientName}`,
    mrkdwn: `⚠️ *${finding.title} — ${target.clientName}* (${target.customerId})\n\n${finding.rationale}\n\n${EMPTY_PRODUCT_GROUPING.nextStep}`,
  }),
};
