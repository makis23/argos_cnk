// apps/server/src/modules/checks/checks/missing-required-campaign-types/check.ts
//
// Missing Required Campaign Types: a website not running one of the two campaign types the
// Standard Account Structure requires — a brand Search campaign, which keeps competitors off the
// client's own brand terms, and a non-brand Performance Max campaign, which gives broad product
// coverage.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/968818706
//
// An onboarding check: it applies from day one, with no grace and no waiver (Andrew, 14 October
// 2026). A brand-new client's missing types sit on the board from the first run and close as the
// campaigns are built. Nothing here is a window measurement except the spend gate — the same run
// next week gives the same answer unless somebody builds a campaign.
//
// Dry run, 16 October 2026: 31 targets over 30 accounts, 28 evaluated, 3 skipped (the two
// CANCELED Link Imaging accounts, and LocalMonkey for no spend in 30 days), none failed or
// partial. 3 issues, all high, all missing both types — exactly what the spec predicts:
//
//   high  Grovemade       $10,444 over 30 days, 7 enabled campaigns (2 Search, both non-brand)
//   high  Poolaroo           $599, 4 enabled campaigns, no Search and no Performance Max
//   high  Pump-Stop.com       $75, 1 enabled campaign
//
// Biddy Murphy clears, which is the point of the classification change: its "[SB] Branded Search"
// was a false positive under the colon rule. Both Weaver websites pass on their own site_
// campaigns.
//
// One thing the dry run exposed that the spec does not mention: the site_ convention gates the
// PRESENCE TESTS, not just the pooling. Weaver has 74 enabled campaigns carrying no site_ label —
// the dormant [BB] Flash Sale series — and they are excluded from both websites. That is correct
// today, because neither website needs them, but it means an unlabelled brand Search campaign
// would read as missing. The run log carries the count so the exclusion is visible.
//
// Run outcomes (spec, Run Recording):
//   status, cost, labels and campaigns all read         → success (closes when both are present)
//   campaigns read but the cost query failed            → partial, no cost in the title
//   account not ENABLED, or not a child of the manager  → skipped (closes nothing)
//   30-day cost is $0                                   → skipped, "no spend in 30 days"
//   the label or campaign query threw                   → failed (thrown)
//
// Four legacy behaviours deliberately not carried across:
//
//   - getAccountStatus() queries customer.status on the account itself, which an account that is
//     not enabled refuses. Both Link Imaging accounts error where they should skip. The status
//     comes from the manager instead (change 1).
//   - the campaign query reads campaign.status != 'REMOVED', so PAUSED campaigns satisfied a
//     requirement. LocalMonkey passed on 52 paused campaigns (change 2).
//   - the exclude_ label filter dropped campaigns before the presence tests, so it could only
//     ever make a type MORE missing — it never satisfied anything and changed no answer on
//     3 October. Removed, and there is no waiver (change 6).
//   - the 60-day onboarding grace contradicted the onboarding principle. Dropped (change 7); the
//     newest account in scope started 1 December 2025, so it changes nothing today.

import { enums } from 'google-ads-api';
import type {
  CheckModule,
  CheckRunContext,
  IssueCheckDefinition,
  IssueFinding,
  IssueRunResult,
  MissingCampaignTypesPayload,
  MissingCampaignTypesTarget,
} from '@argos/types';
import { log } from '../../../../utils/log';
import { customerStatusName, managerStatuses } from '../../services/google-ads';
import { PERFORMANCE_MAX, SEARCH, TYPE_LABEL, detect, severityFor } from './detect';
import { listMissingCampaignTypesTargets } from './services/argos';
import {
  accountCost,
  accountLabels,
  enabledCampaigns,
  merchantCenterLinked,
} from './services/google-ads';
import { missingCampaignTypesProfile } from './profile';

const MODULE = 'missing_required_campaign_types';

/** Spec: 30 days of cost, as the dormancy gate and the ranking measure. */
const COST_WINDOW_DAYS = 30;

/** Copied from the spec's Check definition table. */
export const MISSING_REQUIRED_CAMPAIGN_TYPES: IssueCheckDefinition = {
  checkKey: 'paid_search.missing_required_campaign_types',
  module: 'paid_search',
  issueTypes: { missing_required_campaign_types: 'hygiene' },
  issueClass: 'absence',
  grain: 'website',
  sourceSystem: 'google_ads',
  primaryMeasureKey: 'account_cost_30d',
  blocksTrust: false,
  blocksReports: [],
  staleAfterDays: 10,
  nextStep:
    'This website is not running a campaign type the Standard Account Structure requires. Check ' +
    'the Client Risk Assessment, then build the missing campaign per the Google Ads Standard ' +
    'Account Structure SOP. The issue stays open until the campaign is running.',
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const round = (n: number, places: number) => {
  const factor = 10 ** places;
  return Math.round(n * factor) / factor;
};

function joinTypes(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

async function evaluate(
  target: MissingCampaignTypesTarget,
  ctx: CheckRunContext,
): Promise<IssueRunResult> {
  const windowEnd = new Date(ctx.startedAt);
  windowEnd.setUTCDate(windowEnd.getUTCDate() - 1);
  const windowStart = new Date(windowEnd);
  windowStart.setUTCDate(windowStart.getUTCDate() - (COST_WINDOW_DAYS - 1));
  const sourceDataAsof = windowEnd;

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

  // The cost read decides the dormancy gate, but a failure must not stop the presence tests: the
  // structure is readable without it. A failed read makes the run partial and drops the amount
  // from the title, rather than inventing a $0 that would skip the account.
  let cost: number | null = null;
  let partial: string | null = null;
  try {
    cost = await accountCost(target.customerId, iso(windowStart), iso(windowEnd));
  } catch (error) {
    partial = `account cost read failed: ${(error as Error)?.message ?? String(error)}`;
    log.warn(MODULE, `${target.customerId}: ${partial}`);
  }

  if (cost !== null && cost <= 0) {
    return { skipped: 'no spend in 30 days' };
  }

  // Throws on failure, so the run is failed and closes nothing.
  const labels = await accountLabels(target.customerId);
  const { campaigns, campaignsWithoutSiteLabel } = await enabledCampaigns(
    target.customerId,
    labels,
    target.sharedAccount ? target.websiteId : null,
  );

  const detection = detect(campaigns);

  const note =
    campaignsWithoutSiteLabel > 0
      ? `${campaignsWithoutSiteLabel} campaign(s) excluded on a shared account for having no ` +
        'site_ label'
      : undefined;

  if (detection.missing.length === 0) {
    if (partial !== null) return { findings: [], sourceDataAsof, partial };
    return { findings: [], sourceDataAsof, note };
  }

  // Context only, and it never suppresses the issue, so a failure here is not even partial.
  const merchantCenter = await merchantCenterLinked(target.customerId).catch((error) => {
    log.warn(MODULE, `${target.customerId}: product_link read failed: ${error?.message}`);
    return null;
  });

  const payload: MissingCampaignTypesPayload = {
    accountId: target.customerId,
    clientName: target.clientName,
    websiteId: target.websiteId,
    websiteName: target.websiteName,
    platform: 'google_ads',
    missing: detection.missing,
    missingTypeCount: detection.missing.length,
    accountCost30d: cost === null ? null : round(cost, 2),
    enabledCampaignCount: campaigns.length,
    searchCampaigns: campaigns.filter((campaign) => campaign.channelType === SEARCH),
    pmaxCampaigns: campaigns.filter((campaign) => campaign.channelType === PERFORMANCE_MAX),
    merchantCenterLinked: merchantCenter,
    campaignsWithoutSiteLabel,
    partialReason: partial,
  };

  const measures: Record<string, number> = {
    missing_type_count: payload.missingTypeCount,
    enabled_campaign_count: payload.enabledCampaignCount,
  };
  if (payload.accountCost30d !== null) measures.account_cost_30d = payload.accountCost30d;

  const names = detection.missing.map((type) => `no ${TYPE_LABEL[type]}`);
  const subject =
    detection.missing.length === 2
      ? `${names[0]} and ${names[1]} are running`
      : `${names[0]} is running`;
  const spend = cost === null ? '' : `, on ${dollars(cost)} of spend in 30 days`;

  const campaignWord = `${campaigns.length} enabled campaign${campaigns.length === 1 ? '' : 's'}`;
  const spent =
    cost === null
      ? `This website runs ${campaignWord}`
      : `This website spent ${dollars(cost)} over the last 30 days across ${campaignWord}`;
  const none =
    detection.missing.length === 2
      ? `none of them is a ${TYPE_LABEL.brand_search} or a ${TYPE_LABEL.nonbrand_pmax}`
      : `none of them is a ${TYPE_LABEL[detection.missing[0]!]}`;

  const finding: IssueFinding = {
    entityId: `customers/${target.customerId}`,
    issueType: 'missing_required_campaign_types',
    severity: severityFor(detection.missing.length),
    title: `${target.websiteName}: ${subject}${spend}`,
    rationale:
      `${spent}, and ${none}. ` +
      (merchantCenter === false && detection.missing.includes('nonbrand_pmax')
        ? 'No Merchant Center account is linked, so a Performance Max campaign would have no ' +
          'product feed to run on. '
        : '') +
      joinTypes(detection.missing.map((type) => TYPE_LABEL[type])) +
      ' is what the Standard Account Structure requires.',
    measures,
    payload,
  };

  if (partial !== null) return { findings: [finding], sourceDataAsof, partial };
  return { findings: [finding], sourceDataAsof, note };
}

export const missingRequiredCampaignTypesCheck: CheckModule<MissingCampaignTypesTarget> = {
  meta: {
    id: 'missing_required_campaign_types',
    name: 'Missing Required Campaign Types',
    description:
      'Flags a website not running a brand Search campaign or a non-brand Performance Max ' +
      'campaign, which the Standard Account Structure requires.',
    dataSource: 'google_ads',
    issue: MISSING_REQUIRED_CAMPAIGN_TYPES,
    // Weekly: building a campaign is planned work and the inputs change slowly.
    defaultSchedule: { frequency: 'weekly', time: '05:35', weekdays: [1] },
    slackTagRole: 'sem_analyst',
  },
  profile: missingCampaignTypesProfile,
  listTargets: () => listMissingCampaignTypesTargets(),
  evaluate,
  // Delivery stays off (Andrew): the persistent issue is the record. The formatter exists because
  // the platform requires one, not because a message is expected.
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.clientName}`,
    mrkdwn: `🏗️ *${finding.title} — ${target.clientName}*\n\n${finding.rationale}\n\n${MISSING_REQUIRED_CAMPAIGN_TYPES.nextStep}`,
  }),
};
