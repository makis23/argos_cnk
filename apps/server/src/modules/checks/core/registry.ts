// apps/server/src/modules/checks/core/registry.ts
//
// The checks this server can run. To add a check: follow docs/CHECK_PORTING.md (copy
// checks/template/, then add it to the list below). Its check_definitions row is created
// automatically on the next dispatch (or when the check controls list the checks), enabled with
// Slack delivery off.

import type { CheckModule, CheckTarget } from '@argos/types';
import { feedProductTypeDelimitersCheck } from '../checks/feed-quality/product-type-delimiters/check';
import { accountNotEnabledCheck } from '../checks/account-health/account-not-enabled/check';
import { emptyProductGroupingCheck } from '../checks/empty-product-grouping/check';
import { highBudgetRatioCheck } from '../checks/high-budget-ratio/check';
import { budgetConstrainedCheck } from '../checks/budget-constrained/check';
import { cpcSpikeCheck } from '../checks/cpc-spike/check';
import { conversionRateDropCheck } from '../checks/conversion-rate-drop/check';
import { attributionModelMismatchCheck } from '../checks/attribution-model-mismatch/check';
import { conversionTrackingDataQualityCheck } from '../checks/conversion-tracking-data-quality/check';
import { inefficientPmaxSpendCheck } from '../checks/inefficient-pmax-spend/check';
import { suspensionRiskViolationCheck } from '../checks/account-health/suspension-risk-violation/check';
import { adDisapprovedCheck } from '../checks/ad-disapproved/check';
import { semrushSiteAuditCheck } from '../checks/semrush-site-audit/check';
import { brandTermsNonBrandCheck } from '../checks/brand-terms-nonbrand/check';
import { missingRequiredCampaignTypesCheck } from '../checks/missing-required-campaign-types/check';
import { elevatedSpendCheck } from '../checks/elevated-spend/check';
import { conflictingNegativeKeywordsCheck } from '../checks/conflicting-negative-keywords/check';

const CHECKS: CheckModule<any>[] = [
  feedProductTypeDelimitersCheck,
  accountNotEnabledCheck,
  emptyProductGroupingCheck,
  highBudgetRatioCheck,
  budgetConstrainedCheck,
  cpcSpikeCheck,
  conversionRateDropCheck,
  attributionModelMismatchCheck,
  conversionTrackingDataQualityCheck,
  inefficientPmaxSpendCheck,
  suspensionRiskViolationCheck,
  adDisapprovedCheck,
  semrushSiteAuditCheck,
  brandTermsNonBrandCheck,
  missingRequiredCampaignTypesCheck,
  elevatedSpendCheck,
  conflictingNegativeKeywordsCheck,
];

const byId = new Map<string, CheckModule<any>>(CHECKS.map((check) => [check.meta.id, check]));

export function getCheck<T extends CheckTarget = CheckTarget>(
  id: string,
): CheckModule<T> | undefined {
  return byId.get(id) as CheckModule<T> | undefined;
}

export function listChecks(): CheckModule<any>[] {
  return CHECKS;
}
