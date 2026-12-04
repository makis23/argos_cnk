// apps/server/src/modules/checks/checks/conflicting-negative-keywords/check.ts
//
// Conflicting Negative Keywords (Google Ads): an enabled keyword in an [SB] campaign whose text
// is matched by a negative in scope for it — on its ad group, its campaign, or a shared list
// attached to the campaign. One issue per keyword × matching negative.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/966262785 (approved 14 October 2026)
//
// The check states the OVERLAP and the keyword's traffic; it never claims the keyword is
// stopped. Google does not apply close variants to negatives while positives do get them, so a
// matched keyword can still take impressions on variants of its own text. That is why the
// primary measure is impressions, not a block count.
//
// This check was merged once (#1203, #1229) and deleted on 9 October 2026 in 59691da8
// ("checks match sheet") while its page was unapproved. Restored from 59691da8^ and brought up
// to the approved spec; the three changes against the restored code are marked CHANGE below.
//
// Run outcomes (spec, Run Recording):
//   every query answered, conflicts remain      → success, one finding per conflict
//   every query answered, none (or no [SB] kw)  → success, no findings, so open issues close
//   not ENABLED / not under the manager         → skipped (closes nothing)
//   any query fails                             → failed (thrown)

import { enums } from 'google-ads-api';
import type {
  CheckModule,
  CheckRunContext,
  ConflictingNegativeKeywordPayload,
  ConflictingNegativeKeywordsTarget,
  IssueCheckDefinition,
  IssueFinding,
  IssueRunResult,
  KeywordConflict,
} from '@argos/types';
import { log } from '../../../../utils/log';
import { asError } from '../../../../services/google-ads-api';
import { googleAdsConflictingNegativesService } from '../../../shared/negative-keywords/google-ads';
import { customerStatusName, managerStatuses } from '../../services/google-ads';
import { issueTypeFor, withoutSculpting } from './detect';
import { listConflictingNegativeKeywordTargets } from './services/argos';
import { campaignSiteIds } from './services/google-ads';
import { criterionKey, keywordImpressions30d } from './services/impressions';
import { conflictingNegativeKeywordsProfile } from './profile';

/** Copied from the spec's Check definition and Issue types tables. */
export const CONFLICTING_NEGATIVE_KEYWORDS: IssueCheckDefinition = {
  checkKey: 'paid_search.conflicting_negative_keywords_google',
  module: 'paid_search',
  // CHANGE 3: one issue type per level of the matching negative, all area hygiene.
  issueTypes: {
    ad_group_negative: 'hygiene',
    campaign_negative: 'hygiene',
    shared_list_negative: 'hygiene',
  },
  issueClass: 'anomaly',
  grain: 'keyword',
  sourceSystem: 'google_ads',
  primaryMeasureKey: 'impressions_30d',
  blocksTrust: false,
  blocksReports: [],
  staleAfterDays: 10,
  // The page's Check Properties text. It ends with two warnings about shared lists: 16 of 19
  // conflicts on 3 October came from lists, and an edit there moves every campaign using it —
  // and 2 of the 8 issues on 19 October come from a list StatBid does not own
  // (`** NON-COMMERCIAL/INFORMATIONAL WORDS" **` on Microscope.com). Andrew, 20 October 2026:
  // those still block our keywords so they keep raising, but the fix on a list we do not own is
  // to change the keyword or detach the list, never to edit it.
  nextStep:
    "A negative keyword in scope for this campaign matches one of the account's own keywords. " +
    'Open the campaign in Google Ads, find the negative named in the issue (on the ad group, the ' +
    'campaign, or the shared list named), and either remove it, narrow its match type, or change ' +
    'the keyword. If the negative is in a shared list, check which other campaigns use the list ' +
    'before editing it. If the list is not an [SB] list, change the keyword or detach the list ' +
    'from this campaign rather than editing the list.',
};

const LOG_MODULE = 'conflicting_negative_keywords_google';

const matchTypeName = (value: string | number) =>
  (enums.KeywordMatchType as Record<number, string>)[Number(value)] ?? String(value);

const impressionsPhrase = (n: number) =>
  n === 0 ? 'no impressions' : `${n.toLocaleString('en-US')} impression${n === 1 ? '' : 's'}`;

const WHERE_TITLE = {
  ad_group: 'an ad group negative',
  campaign: 'a campaign negative',
  shared_set: 'a negative in a shared list',
} as const;

function whereRationale(c: KeywordConflict): string {
  if (c.negativeLevel === 'ad_group') return `on the ad group “${c.adGroupName}”`;
  if (c.negativeLevel === 'campaign') return `on the campaign “${c.campaignName}”`;
  return `in the shared list “${c.sharedSetName}” (attached to the campaign “${c.campaignName}”)`;
}

async function evaluate(
  target: ConflictingNegativeKeywordsTarget,
  ctx: CheckRunContext,
): Promise<IssueRunResult> {
  const sourceDataAsof = ctx.startedAt;
  if (target.ended) {
    log.info(LOG_MODULE, `${target.customerId}: account ended in Client Management`);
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

  let found: KeywordConflict[];
  try {
    ({ conflicts: found } = await googleAdsConflictingNegativesService.findConflicts(
      target.customerId,
      {
        enabledNegativesOnly: true, // spec, Edge Cases: a paused negative is a phantom conflict
        stripNegativePlus: true, // spec: "+" is stripped from both sides before comparing
      },
    ));
  } catch (error) {
    throw asError(error, 'Keyword and negative keyword queries failed');
  }

  // CHANGE 1: drop query sculpting — an EXACT negative against a BROAD or PHRASE keyword. Done
  // here and not in isBlocked(), because the SEM report shares that function and keeps its rule.
  const conflicts = withoutSculpting(found);
  const sculptingSkipped = found.length - conflicts.length;

  // CHANGE 2: one run per website. The runner files every finding of a run under the target's
  // website — there is no per-finding website pin — so a shared account is expanded into one
  // target per website and each run keeps only its own site_ campaigns.
  let inScope = conflicts;
  let conflictsWithoutSiteLabel = 0;
  if (target.sharedAccount && conflicts.length > 0) {
    let siteIds: Map<string, number | null>;
    try {
      siteIds = await campaignSiteIds(target.customerId);
    } catch (error) {
      throw asError(error, 'Campaign label query failed');
    }
    inScope = conflicts.filter((c) => siteIds.get(String(c.campaignId ?? '')) === target.websiteId);
    conflictsWithoutSiteLabel = conflicts.filter(
      (c) => (siteIds.get(String(c.campaignId ?? '')) ?? null) === null,
    ).length;
    if (conflictsWithoutSiteLabel > 0) {
      log.info(
        LOG_MODULE,
        `${target.customerId}: ${conflictsWithoutSiteLabel} conflict(s) excluded on a shared ` +
          'account for having no site_ label',
      );
    }
  }

  log.info(
    LOG_MODULE,
    `${target.customerId} / ${target.websiteName}: ${found.length} raw, ${sculptingSkipped} ` +
      `sculpting, ${inScope.length} raised`,
  );

  // The account answered. No conflicts is a success, so an open issue closes.
  if (inScope.length === 0) return { findings: [], sourceDataAsof };

  let impressions: Awaited<ReturnType<typeof keywordImpressions30d>>;
  try {
    impressions = await keywordImpressions30d(
      target.customerId,
      inScope.map((c) => c.positiveCriterionId ?? ''),
      // The run's clock, not the wall clock: sourceDataAsof is ctx.startedAt, and `at` decides
      // which day counts as the window's last day for servedLastDay. A long batch would
      // otherwise have findings disagreeing with their own run about what "the last day" was.
      ctx.startedAt,
    );
  } catch (error) {
    throw asError(error, 'keyword_view impressions query failed');
  }

  // Spec, Measures written: counted after the sculpting skip and, on a shared account, over the
  // run's website only. A specialist reading one issue sees how much else is on their plate.
  const conflictsOnAccount = inScope.length;

  const findings: IssueFinding[] = inScope.map((c) => {
    const traffic = impressions.byCriterion.get(
      criterionKey(c.adGroupId ?? '', c.positiveCriterionId ?? ''),
    );
    const impressions30d = traffic?.impressions ?? 0;
    const servedLastDay = traffic?.servedLastDay ?? false;
    const level = c.negativeLevel ?? 'shared_set';
    const positiveMatch = matchTypeName(c.blockedMatchType);
    const negativeMatch = matchTypeName(c.negativeMatchType);

    const payload: ConflictingNegativeKeywordPayload = {
      customerId: target.customerId,
      positive: {
        resourceName: c.positiveResourceName ?? '',
        criterionId: c.positiveCriterionId ?? '',
        text: c.blockedKeyword,
        matchType: positiveMatch,
        adGroupId: c.adGroupId ?? '',
        adGroupName: c.adGroupName,
        campaignId: c.campaignId ?? '',
        campaignName: c.campaignName,
      },
      negative: {
        resourceName: c.negativeResourceName ?? '',
        text: c.negativeKeyword,
        matchType: negativeMatch,
        level,
        sharedSetId: c.sharedSetId ?? null,
        sharedSetName: c.sharedSetName ?? null,
      },
      impressions30d,
      servedLastDay,
      windowLastDay: impressions.lastDay,
      conflictsOnAccount,
      conflictsWithoutSiteLabel,
      websites: target.websites,
    };

    const title =
      `${target.clientName} keyword “${c.blockedKeyword}”, ${impressionsPhrase(impressions30d)} ` +
      `in 30 days, is matched by ${WHERE_TITLE[level]}`;
    const rationale =
      `The ${negativeMatch.toLowerCase()} negative “${c.negativeKeyword}” ${whereRationale(c)} ` +
      `matches the text of the ${positiveMatch.toLowerCase()} keyword “${c.blockedKeyword}” in ad ` +
      `group “${c.adGroupName}”. ` +
      (impressions30d === 0
        ? 'The keyword took no impressions in the last 30 days.'
        : `The keyword took ${impressionsPhrase(impressions30d)} in the last 30 days` +
          (servedLastDay
            ? ', including the last day of the window, so the overlap is not stopping it.'
            : '.')) +
      ` This account has ${conflictsOnAccount.toLocaleString('en-US')} such overlap` +
      `${conflictsOnAccount === 1 ? '' : 's'} in total.`;

    return {
      entityId: c.positiveResourceName ?? '',
      // One keyword can be blocked in two places; each negative is a separate fix.
      discriminator: c.negativeResourceName ?? '',
      issueType: issueTypeFor(c),
      // Spec severity rule: traffic in the last 30 days → medium; none → low. Capped at medium:
      // nothing has stopped and the overlap is a configuration fix.
      severity: impressions30d > 0 ? 'medium' : 'low',
      title,
      rationale,
      measures: { impressions_30d: impressions30d, conflicts_on_account: conflictsOnAccount },
      payload,
    };
  });

  return { findings, sourceDataAsof };
}

export const conflictingNegativeKeywordsCheck: CheckModule<ConflictingNegativeKeywordsTarget> = {
  meta: {
    id: 'conflicting_negative_keywords_google',
    name: 'Conflicting Negative Keywords (Google Ads)',
    description:
      'Flags enabled [SB] keywords whose text is matched by a negative keyword on their ad group, ' +
      'campaign or an attached shared list.',
    dataSource: 'google_ads',
    issue: CONFLICTING_NEGATIVE_KEYWORDS,
    // The legacy slot in cron.yaml: every Monday 06:20 UTC.
    defaultSchedule: { frequency: 'weekly', time: '06:20', weekdays: [1] },
    slackTagRole: 'sem_analyst',
  },
  profile: conflictingNegativeKeywordsProfile,
  listTargets: listConflictingNegativeKeywordTargets,
  evaluate,
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.websiteName}`,
    mrkdwn: `⚠️ *${finding.title}* (${target.customerId})\n\n${finding.rationale}\n\n${CONFLICTING_NEGATIVE_KEYWORDS.nextStep}`,
  }),
};
