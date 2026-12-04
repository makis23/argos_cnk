// packages/types/src/checks/attribution-model-mismatch.ts
//
// Attribution Model Mismatch: a conversion action that drives bidding, sits on a rule-based
// attribution model, and has a data-driven model available to switch to today.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/983564289

/** Why a conversion action was not raised. Carried so the funnel is visible in the payload. */
export type AttributionSkipReason =
  | 'not_in_conversions_metric'
  | 'not_primary_for_goal'
  | 'category_not_biddable'
  | 'already_data_driven'
  | 'externally_managed'
  | 'data_driven_not_available'
  | 'no_conversions_30d';

export interface AttributionConversionAction {
  actionId: string;
  resourceName: string;
  name: string;
  /** ConversionActionCategory, numeric. 4 PURCHASE, 10 SUBSCRIBE_PAID, 21 STORE_SALE carry revenue. */
  category: number;
  categoryName: string;
  includeInConversionsMetric: boolean;
  primaryForGoal: boolean;
  /** 101 Last Click, 102 First Click, 103 Linear, 104 Time Decay, 105 Position-Based, 106 Data-Driven. */
  attributionModel: number;
  attributionModelName: string;
  /** 2 is AVAILABLE. 5 is NEVER_GENERATED, which is most of what is not available. */
  dataDrivenModelStatus: number;
  dataDrivenModelStatusName: string;
  /** metrics.all_conversions for this action over the last 30 days. */
  conversions30d: number;
}

export interface AttributionSkipped {
  actionName: string;
  reason: AttributionSkipReason;
  attributionModelName: string;
}

export interface AttributionDetection {
  findings: AttributionConversionAction[];
  skipped: AttributionSkipped[];
}

/** Stored as the attribution_model_mismatch issue payload. */
export interface AttributionModelMismatchPayload {
  accountId: string;
  clientName: string;
  websiteName: string;
  actionId: string;
  actionName: string;
  category: number;
  categoryName: string;
  /**
   * The model the action is on now, as the numeric code and its name. The spec lists
   * current_model as a measure, but measures are Record<string, number> and the name is the
   * useful half, so it lives here instead.
   */
  currentModel: number;
  currentModelName: string;
  /** metrics.all_conversions for this action over the last 30 days. Always 1 or more. */
  conversions30d: number;
  /** The data-driven model's status name, e.g. AVAILABLE, STALE, NEVER_GENERATED. */
  dataDrivenModelStatusName: string;
  /** How many actions on this account are in the same state, this one included. */
  actionsOnRuleBased: number;
  /** The categories this account actually bids on, so a reader can see why the action qualified. */
  biddableCategories: string[];
  conversionActionUrl: string;
  skipped: AttributionSkipped[];
}
