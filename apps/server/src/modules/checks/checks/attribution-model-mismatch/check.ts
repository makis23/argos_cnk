// apps/server/src/modules/checks/checks/attribution-model-mismatch/check.ts
//
// Attribution Model Mismatch: a conversion action that drives bidding, sits on a rule-based
// attribution model, and has a data-driven model available to switch to today. Until it is
// switched, the bidding algorithm credits the last click and nothing before it, so every earlier
// touch is undervalued.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/983564289
//
// This reads configuration, not performance. There is no spend window and no lookback, so the
// same run next week gives the same answer unless somebody changes a setting. That is also why
// stale_after is 30 days: a settings issue stays true until someone acts, and a short window
// would mark a real unfixed issue as stale every few days.
//
// Dry run, 9 October 2026, V2 scope: 31 accounts, 29 evaluated and 2 skipped as not ENABLED,
// 412 enabled conversion actions. 330 are not in the Conversions column, 4 are not primary,
// 2 are in a category the account does not bid on, 48 are already data-driven, 14 are externally
// managed or unspecified, and 13 have no available data-driven model. One issue:
//
//   medium  Dungarees / Taylor Toolworks
//           action 345507554 "Calls from Smart Campaign Ads"
//           PHONE_CALL_LEAD (11), on LAST_CLICK (101)
//
// Those numbers match the spec's exactly, including 110 of 412 actions being NEVER_GENERATED.
//
// Run outcomes (spec, Run Recording):
//   goals and actions read for the account, including zero rows → success (opens, updates, closes)
//   account not ENABLED, or not a child of the manager          → skipped (closes nothing)
//   the google_accounts row ended in Client Management          → success, no findings
//   either query threw                                          → failed (thrown)
//
// Two things on the spec are not implemented as written, both flagged in the PR:
//   - current_model is listed as a measure. Measures are Record<string, number>, so the model
//     name cannot be one. actions_on_rule_based is the only measure; the model goes in the
//     payload and the title, where the name is readable.
//   - whether the lead categories count as "purchase or revenue" for severity is open with
//     Andrew. The three that carry revenue directly (4 PURCHASE, 10 SUBSCRIBE_PAID,
//     21 STORE_SALE) are high and everything else is medium. It decides nothing today: the one
//     live issue is a call action either way.

import { enums } from 'google-ads-api';
import type {
  AttributionModelMismatchPayload,
  CheckModule,
  CheckRunContext,
  GoogleAdsAccountTarget,
  IssueCheckDefinition,
  IssueFinding,
  IssueRunResult,
} from '@argos/types';
import { log } from '../../../../utils/log';
import { customerStatusName, managerStatuses } from '../../services/google-ads';
import { asError } from '../../../../services/google-ads-api';
import { listGoogleAdsAccountTargets } from '../../services/targets';
import { detect, severityFor } from './detect';
import {
  biddableCategories,
  conversionActions,
  conversionsByAction,
  conversionCategoryName,
} from './services/google-ads';
import { attributionModelMismatchProfile } from './profile';

const MODULE = 'attribution_model_mismatch';

// Copied from the spec's Check definition table.
export const ATTRIBUTION_MODEL_MISMATCH: IssueCheckDefinition = {
  checkKey: 'paid_search.attribution_model_mismatch',
  module: 'paid_search',
  issueTypes: { attribution_model_mismatch: 'hygiene' },
  issueClass: 'policy',
  grain: 'conversion_action',
  sourceSystem: 'google_ads',
  primaryMeasureKey: 'actions_on_rule_based',
  blocksTrust: false,
  blocksReports: [],
  staleAfterDays: 30,
  nextStep:
    'Switch this conversion action to Data-Driven attribution in Google Ads, under Goals, then ' +
    "Conversions, then the action's settings. If Data-Driven is not offered, Google has not yet " +
    'seen enough conversions to build a model for it; the issue stays open until it can be switched.',
};

const round = (n: number, places: number) => {
  const factor = 10 ** places;
  return Math.round(n * factor) / factor;
};

async function evaluate(
  target: GoogleAdsAccountTarget,
  ctx: CheckRunContext,
): Promise<IssueRunResult> {
  const sourceDataAsof = ctx.startedAt;

  if (target.ended) {
    log.info(MODULE, `${target.customerId}: account ended in Client Management`);
    return { findings: [], sourceDataAsof };
  }

  const account = (await managerStatuses(ctx)).get(target.customerId);
  if (!account) {
    return { skipped: 'Account is not among the manager account’s customer_client children' };
  }
  if (account.status !== enums.CustomerStatus.ENABLED) {
    return {
      skipped: `customer_client.status=${account.status} (${customerStatusName(account.status)})`,
    };
  }

  // Conversions over the last 30 days, the one performance read this check makes. Everything
  // else is current configuration.
  const day = 86_400_000;
  const to = new Date(ctx.startedAt.getTime() - day).toISOString().slice(0, 10);
  const from = new Date(ctx.startedAt.getTime() - 30 * day).toISOString().slice(0, 10);

  let categories: Set<number>;
  let actions;
  try {
    categories = await biddableCategories(target.customerId);
    const conversions = await conversionsByAction(target.customerId, from, to);
    actions = await conversionActions(target.customerId, conversions);
  } catch (error) {
    throw asError(error, 'Conversion goal or conversion action query failed');
  }

  const { findings: detected, skipped } = detect(actions, categories);
  const biddableNames = [...categories].sort((a, b) => a - b).map(conversionCategoryName);

  const findings: IssueFinding[] = detected.map((action) => {
    const payload: AttributionModelMismatchPayload = {
      accountId: target.customerId,
      clientName: target.clientName,
      websiteName: target.websiteName,
      actionId: action.actionId,
      actionName: action.name,
      category: action.category,
      categoryName: action.categoryName,
      currentModel: action.attributionModel,
      currentModelName: action.attributionModelName,
      conversions30d: round(action.conversions30d, 1),
      dataDrivenModelStatusName: action.dataDrivenModelStatusName,
      actionsOnRuleBased: detected.length,
      biddableCategories: biddableNames,
      conversionActionUrl: `https://ads.google.com/aw/conversions/detail?ctId=${action.actionId}&__e=${target.customerId}`,
      skipped,
    };

    return {
      entityId: action.resourceName,
      severity: severityFor(action.category),
      // The board has no client or website column, so the title leads with the website.
      title:
        `${target.websiteName}: conversion action “${action.name}” drives bidding and is still on ` +
        `${action.attributionModelName.replace(/_/g, ' ').toLowerCase()} attribution`,
      rationale:
        `This conversion action is primary for a biddable goal and counted in the Conversions column, ` +
        `so Google bids against it, and it is still on ${action.attributionModelName
          .replace(/_/g, ' ')
          .toLowerCase()}. It recorded ${round(action.conversions30d, 1).toLocaleString('en-US')} ` +
        `conversions in the last 30 days, and its data-driven model status is ` +
        `${action.dataDrivenModelStatusName}. Until it is switched, the bidding algorithm credits the ` +
        'last click and nothing before it, so every earlier touch is undervalued.',
      measures: {
        // The spec also lists current_model, but measures are numbers and the model name is the
        // readable half, so it lives in the payload and the title instead.
        actions_on_rule_based: detected.length,
        conversions_30d: round(action.conversions30d, 1),
      },
      payload,
    };
  });

  return { findings, sourceDataAsof };
}

export const attributionModelMismatchCheck: CheckModule<GoogleAdsAccountTarget> = {
  meta: {
    id: 'attribution_model_mismatch',
    name: 'Attribution Model Mismatch',
    description:
      'Flags conversion actions that drive bidding but still use a rule-based attribution model.',
    dataSource: 'google_ads',
    issue: ATTRIBUTION_MODEL_MISMATCH,
    // Weekly. Nothing here moves on its own: the check reads settings, so a daily run would ask
    // the same question of the same unchanged configuration six extra times a week.
    defaultSchedule: { frequency: 'weekly', time: '06:20', weekdays: [1] },
    // Issue Center only (Andrew, 14 October 2026): the check fires rarely, is never urgent, and
    // the persistent issue is itself the onboarding record. That is a Check Controls setting,
    // delivery_mode off, not a code one; the tag role below only says who would be tagged if
    // Slack were ever turned on for it.
    slackTagRole: 'sem_analyst',
  },
  profile: attributionModelMismatchProfile,
  listTargets: () => listGoogleAdsAccountTargets(ATTRIBUTION_MODEL_MISMATCH.checkKey),
  evaluate,
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.clientName}`,
    mrkdwn: `🎯 *${finding.title} — ${target.clientName}*\n\n${finding.rationale}\n\n${ATTRIBUTION_MODEL_MISMATCH.nextStep}`,
  }),
};
