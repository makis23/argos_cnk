// apps/server/src/modules/checks/checks/attribution-model-mismatch/services/google-ads.ts
//
// Two GAQL reads per account, both configuration rather than performance: the conversion goals
// the account bids on, and every enabled conversion action with its attribution settings.
//
// The enums come back as numbers from google-ads-api 24.1.0, so every comparison here is numeric
// and the names are mapped for display only. Comparing the number to a string is the fault that
// left four legacy handlers with a dead branch; it is worth saying out loud in a file that reads
// three enums at once.
//
// Every failure throws, so the run is failed and closes nothing. NO_DATA_TO_DISPLAY reads as
// empty, which is a real answer: an account can have no conversion goals set.

import { enums } from 'google-ads-api';
import type { AttributionConversionAction } from '@argos/types';
import { asError, describeGoogleAdsError, googleAdsCustomer } from '../../../../../services/google-ads-api';

interface GoalRow {
  customer_conversion_goal?: { category?: unknown; biddable?: unknown };
}

interface ActionRow {
  conversion_action?: {
    id?: unknown;
    name?: string | null;
    resource_name?: string | null;
    category?: unknown;
    primary_for_goal?: unknown;
    include_in_conversions_metric?: unknown;
    attribution_model_settings?: {
      attribution_model?: unknown;
      data_driven_model_status?: unknown;
    };
  };
}

const ATTRIBUTION_MODEL_NAME: Record<number, string> = {
  0: 'UNSPECIFIED',
  1: 'EXTERNALLY_MANAGED',
  101: 'LAST_CLICK',
  102: 'FIRST_CLICK',
  103: 'LINEAR',
  104: 'TIME_DECAY',
  105: 'POSITION_BASED',
  106: 'DATA_DRIVEN',
};

const DATA_DRIVEN_STATUS_NAME: Record<number, string> = {
  0: 'UNSPECIFIED',
  1: 'UNKNOWN',
  2: 'AVAILABLE',
  3: 'STALE',
  4: 'EXPIRED',
  5: 'NEVER_GENERATED',
};

export const attributionModelName = (value: number): string =>
  ATTRIBUTION_MODEL_NAME[value] ?? `UNRECOGNISED_${value}`;

export const dataDrivenStatusName = (value: number): string =>
  DATA_DRIVEN_STATUS_NAME[value] ?? `UNRECOGNISED_${value}`;

export const conversionCategoryName = (value: number): string =>
  (enums.ConversionActionCategory as unknown as Record<number, string>)[value] ??
  `UNRECOGNISED_${value}`;

async function query<T>(customerId: string, gaql: string, what: string): Promise<T[]> {
  try {
    return (await googleAdsCustomer(customerId).query(gaql)) as unknown as T[];
  } catch (error) {
    if (describeGoogleAdsError(error).includes('NO_DATA_TO_DISPLAY')) return [];
    throw asError(error, `${what} query failed for ${customerId}`);
  }
}

/**
 * The ConversionActionCategory values this account bids on. An action in any other category is
 * ignored, because changing its model would not change what the account optimises towards.
 */
export async function biddableCategories(customerId: string): Promise<Set<number>> {
  const rows = await query<GoalRow>(
    customerId,
    'SELECT customer_conversion_goal.category, customer_conversion_goal.biddable FROM customer_conversion_goal',
    'Conversion goal',
  );
  const categories = new Set<number>();
  for (const row of rows) {
    if (row.customer_conversion_goal?.biddable) {
      categories.add(Number(row.customer_conversion_goal.category ?? 0));
    }
  }
  return categories;
}

/**
 * all_conversions per conversion action over `from`..`to`, keyed by resource name.
 *
 * Read `FROM customer`, not `FROM conversion_action`: segments.conversion_action cannot be
 * selected on the conversion_action resource and the whole query fails with query_error 51.
 *
 * Only actions that recorded something come back, so an action absent from the map has none.
 */
export async function conversionsByAction(
  customerId: string,
  from: string,
  to: string,
): Promise<Map<string, number>> {
  const rows = await query<{
    segments?: { conversion_action?: string | null };
    metrics?: { all_conversions?: unknown };
  }>(
    customerId,
    `SELECT segments.conversion_action, metrics.all_conversions
       FROM customer
      WHERE segments.date BETWEEN '${from}' AND '${to}'`,
    'Conversion volume',
  );
  const byAction = new Map<string, number>();
  for (const row of rows) {
    const action = row.segments?.conversion_action;
    if (!action) continue;
    const value = Number(row.metrics?.all_conversions ?? 0);
    byAction.set(String(action), (byAction.get(String(action)) ?? 0) + value);
  }
  return byAction;
}

/** Every ENABLED conversion action on the account, with its attribution settings. */
export async function conversionActions(
  customerId: string,
  conversions: ReadonlyMap<string, number>,
): Promise<AttributionConversionAction[]> {
  const rows = await query<ActionRow>(
    customerId,
    `SELECT conversion_action.id, conversion_action.name, conversion_action.resource_name,
            conversion_action.category, conversion_action.primary_for_goal,
            conversion_action.include_in_conversions_metric,
            conversion_action.attribution_model_settings.attribution_model,
            conversion_action.attribution_model_settings.data_driven_model_status
       FROM conversion_action
      WHERE conversion_action.status = 'ENABLED'
      ORDER BY conversion_action.id`,
    'Conversion action',
  );

  const actions: AttributionConversionAction[] = [];
  for (const row of rows) {
    const ca = row.conversion_action;
    const actionId = ca?.id == null ? '' : String(ca.id);
    if (actionId === '') continue;
    const category = Number(ca?.category ?? 0);
    const attributionModel = Number(ca?.attribution_model_settings?.attribution_model ?? 0);
    const dataDrivenModelStatus = Number(
      ca?.attribution_model_settings?.data_driven_model_status ?? 0,
    );
    const resourceName = String(
      ca?.resource_name ?? `customers/${customerId}/conversionActions/${actionId}`,
    );
    actions.push({
      actionId,
      resourceName,
      name: String(ca?.name ?? ''),
      category,
      categoryName: conversionCategoryName(category),
      includeInConversionsMetric: Boolean(ca?.include_in_conversions_metric),
      primaryForGoal: Boolean(ca?.primary_for_goal),
      attributionModel,
      attributionModelName: attributionModelName(attributionModel),
      dataDrivenModelStatus,
      dataDrivenModelStatusName: dataDrivenStatusName(dataDrivenModelStatus),
      conversions30d: conversions.get(resourceName) ?? 0,
    });
  }
  return actions;
}
