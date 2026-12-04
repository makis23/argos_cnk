// apps/server/src/modules/sem/label-cost-revenue/accountNames.ts
import type { LabelCostRevenuePlatform } from '@argos/types';
import { googleAdsCustomer } from '../../../services/google-ads-api';
import { getAccount } from '../../../services/microsoft-ads-api';
import { log } from '../../../utils/log';

const MODULE = 'label-cost-revenue';

export const accountKey = (platform: LabelCostRevenuePlatform, accountId: string) => `${platform}:${accountId}`;

async function getGoogleName(accountId: string): Promise<string | undefined> {
  const customer = googleAdsCustomer(accountId);
  const [row] = await customer.query('SELECT customer.descriptive_name FROM customer LIMIT 1');
  return row?.customer?.descriptive_name ?? undefined;
}

/**
 * Names of the given ad accounts from Google/Microsoft Ads, keyed by accountKey. Accounts whose name
 * can't be fetched are left out (callers show the account ID instead).
 */
export async function getAccountNames(
  accounts: { platform: LabelCostRevenuePlatform; accountId: string }[]
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const unique = [...new Map(accounts.map((a) => [accountKey(a.platform, a.accountId), a])).values()];

  await Promise.all(
    unique.map(async ({ platform, accountId }) => {
      try {
        const name =
          platform === 'google' ? await getGoogleName(accountId) : (await getAccount(accountId)).Name;
        if (name) names.set(accountKey(platform, accountId), name);
      } catch (error) {
        log.warn(MODULE, `Could not fetch the name of ${platform} account ${accountId}`, undefined, error);
      }
    })
  );
  return names;
}
