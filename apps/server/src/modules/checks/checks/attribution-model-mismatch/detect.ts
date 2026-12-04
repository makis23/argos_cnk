// apps/server/src/modules/checks/checks/attribution-model-mismatch/detect.ts
//
// The rule, pure. Spec 983564289, "How is the data processed", steps 2 to 7.
//
// Everything that survives is an action that drives bidding, sits on a rule-based model, and
// could be switched to data-driven today. The check reads configuration rather than performance,
// so the same run next week gives the same answer unless somebody changes a setting.

import type {
  AttributionConversionAction,
  AttributionDetection,
  AttributionSkipped,
} from '@argos/types';

/** attribution_model_settings.attribution_model, from google-ads-api 24.1.0. */
export const ATTRIBUTION_MODEL = {
  UNSPECIFIED: 0,
  EXTERNALLY_MANAGED: 1,
  LAST_CLICK: 101,
  FIRST_CLICK: 102,
  LINEAR: 103,
  TIME_DECAY: 104,
  POSITION_BASED: 105,
  DATA_DRIVEN: 106,
} as const;

/**
 * attribution_model_settings.data_driven_model_status values that mean a data-driven model can be
 * used today: 2 AVAILABLE and 3 STALE.
 *
 * STALE was treated as unusable until 14 October 2026. The library's own description says a stale
 * model "is still being used", so an action on one can be switched; it just has not been
 * regenerated recently. 4 EXPIRED and 5 NEVER_GENERATED cannot.
 */
export const DATA_DRIVEN_USABLE: ReadonlySet<number> = new Set([2, 3]);

/**
 * ConversionActionCategory values that carry revenue directly, from the installed library:
 * 4 PURCHASE, 10 SUBSCRIBE_PAID, 21 STORE_SALE.
 *
 * These also raise whatever their data-driven model status (Andrew, 14 October 2026). This is an
 * onboarding check, and a purchase action left on Last Click is the case it exists for: the issue
 * should stand from the day the client arrives, not from the day Google finishes a model.
 */
export const REVENUE_CATEGORIES: ReadonlySet<number> = new Set([4, 10, 21]);

/** Spec, step 6. Below this the setting is not costing anything yet. */
export const MIN_CONVERSIONS_30D = 1;

export function detect(
  actions: readonly AttributionConversionAction[],
  biddableCategories: ReadonlySet<number>,
): AttributionDetection {
  const findings: AttributionConversionAction[] = [];
  const skipped: AttributionSkipped[] = [];
  const drop = (action: AttributionConversionAction, reason: AttributionSkipped['reason']) =>
    skipped.push({
      actionName: action.name,
      reason,
      attributionModelName: action.attributionModelName,
    });

  for (const action of actions) {
    // Step 4. Removes 330 of the portfolio's 412 enabled actions on its own: most conversion
    // actions exist for reporting and are not in the Conversions column that bidding reads.
    if (!action.includeInConversionsMetric) {
      drop(action, 'not_in_conversions_metric');
      continue;
    }
    if (!action.primaryForGoal) {
      drop(action, 'not_primary_for_goal');
      continue;
    }
    if (!biddableCategories.has(action.category)) {
      drop(action, 'category_not_biddable');
      continue;
    }
    // Step 5. Already on the right model, or Google does not own the setting.
    if (action.attributionModel === ATTRIBUTION_MODEL.DATA_DRIVEN) {
      drop(action, 'already_data_driven');
      continue;
    }
    if (
      action.attributionModel === ATTRIBUTION_MODEL.EXTERNALLY_MANAGED ||
      action.attributionModel === ATTRIBUTION_MODEL.UNSPECIFIED
    ) {
      drop(action, 'externally_managed');
      continue;
    }
    // Step 6. An action that recorded nothing gives the bidding algorithm nothing to reweight,
    // so the setting is not costing anything yet. This is what made the first production run's
    // only issue noise: Taylor Toolworks' "Calls from Smart Campaign Ads" is a Google
    // auto-created action with no conversions at all, as are all 14 rule-based actions in the
    // portfolio.
    if (action.conversions30d < MIN_CONVERSIONS_30D) {
      drop(action, 'no_conversions_30d');
      continue;
    }
    // Step 7. Without a usable model there is normally nothing to switch to, so the issue would
    // name an action nobody can take. A revenue action is the exception: it is raised anyway,
    // because the onboarding standard holds whether or not Google has built the model yet.
    if (
      !DATA_DRIVEN_USABLE.has(action.dataDrivenModelStatus) &&
      !REVENUE_CATEGORIES.has(action.category)
    ) {
      drop(action, 'data_driven_not_available');
      continue;
    }
    findings.push(action);
  }

  return { findings, skipped };
}

export function severityFor(category: number): 'high' | 'medium' {
  return REVENUE_CATEGORIES.has(category) ? 'high' : 'medium';
}
