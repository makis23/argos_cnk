// apps/server/src/modules/checks/checks/conversion-tracking-data-quality/check.ts
//
// Conversion Tracking Data Quality: an ENABLED campaign that spent real money over 37 days with
// no conversion value recorded against it. Either the tracking is broken or the spend is wasted,
// and until that is settled every cost-of-sale figure that includes the campaign is wrong.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/983629825
//
// This is a rewrite, not a port. The legacy getDataQualityFlags returns string[] of preformatted
// Slack lines, stored as flags.join(' | ').slice(0, 2000) on one record per account. None of that
// survives: V2 needs one issue per campaign with the numbers as measures.
//
// Conversion Rate Drop Check and Brand Search Underperforming Check both hand their
// zero-conversion case here. This check needs 37 days of zero where they need 7, so it is a
// backstop and not a substitute: a campaign that falls to zero and recovers inside a month is
// seen by neither.
//
// Dry run, 9 October 2026, V2 scope: 31 accounts, 266 enabled non-PMax campaigns, 97 under the
// $50 floor, 167 recording conversion value, 2 issues worth $2,023 — both on Microscope.com,
// both no_revenue. The page's earlier figure of 3 issues / $2,539 came from the legacy scope,
// which does not join clients; trophies2go.com is Inactive and is out of scope in V2.
//
// Two accounts throw and are recorded skipped rather than failed: Link Imaging's 1440992347 and
// 9298596550 (4inkjets.com and ldproducts.com) are customer_client.status 3, CANCELED, while
// their client is still Active in Argos. managerStatuses answers for them without a query that
// would throw. The two other accounts the spec lists as erroring, Adventure Wagon and Coast
// Appliances, are Inactive clients and never enter scope.
//
// Run outcomes (spec, Run Recording):
//   campaign totals read for the account, including zero rows → success (opens, updates, closes)
//   account not ENABLED, or not a child of the manager        → skipped (closes nothing)
//   the google_accounts row ended in Client Management        → success, no findings
//   the campaign query threw                                  → failed (thrown)
//
// There is no partial path, and that is deliberate rather than an omission: the check reads one
// source and uses no targets, no conversion lag and no labels, so there is no second read that
// can fail while the first succeeds.
//
// blocks_trust is false here, against the spec's proposed true. The flag is live — issue-center
// filters, sorts and groups on it, and there is a DataTrustButton built for it — so turning it on
// changes what the board shows. That is Andrew's call, recorded as the open question on the page,
// and false is the safe default to launch with.

import { enums } from 'google-ads-api';
import type {
  CheckModule,
  CheckRunContext,
  ConversionTrackingPayload,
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
import { campaignTotals } from './services/google-ads';
import { conversionTrackingDataQualityProfile } from './profile';

const MODULE = 'conversion_tracking_data_quality';

/** Spec, Lookback Period: 37 days ending yesterday, aggregated. */
const WINDOW_DAYS = 37;

// Copied from the spec's Check definition table.
export const CONVERSION_TRACKING_DATA_QUALITY: IssueCheckDefinition = {
  checkKey: 'paid_search.conversion_tracking_data_quality',
  module: 'paid_search',
  issueTypes: { no_revenue: 'risk', pixel_without_value: 'risk' },
  issueClass: 'data_gap',
  grain: 'campaign',
  sourceSystem: 'google_ads',
  primaryMeasureKey: 'spend_37d',
  blocksTrust: false,
  blocksReports: [],
  staleAfterDays: 3,
  nextStep:
    'Check the conversion tracking for this campaign first: confirm its conversion actions fire and ' +
    'carry a value. If the tracking is working, the campaign is spending without selling; reduce or ' +
    'pause it. Do not trust any cost-of-sale figure that includes it until this is settled.',
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

async function evaluate(
  target: GoogleAdsAccountTarget,
  ctx: CheckRunContext,
): Promise<IssueRunResult> {
  const end = new Date(ctx.startedAt.getTime() - 86_400_000);
  const start = new Date(ctx.startedAt.getTime() - WINDOW_DAYS * 86_400_000);
  const sourceDataAsof = end;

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

  let campaigns;
  try {
    campaigns = await campaignTotals(target.customerId, iso(start), iso(end));
  } catch (error) {
    throw asError(error, 'Campaign totals query failed');
  }

  const {
    findings: detected,
    skipped,
    campaignsWithValue,
    accountConversionRate,
    accountWideBreak,
  } = detect(campaigns);

  const findings: IssueFinding[] = detected.map((found) => {
    const { campaign, flagType } = found;
    const payload: ConversionTrackingPayload = {
      accountId: target.customerId,
      clientName: target.clientName,
      websiteName: target.websiteName,
      campaignId: campaign.campaignId,
      campaignName: campaign.name,
      channelType: campaign.channelType,
      campaignUrl: `https://ads.google.com/aw/campaigns/settings?campaignId=${campaign.campaignId}&__e=${target.customerId}`,
      flagType,
      windowStart: iso(start),
      windowEnd: iso(end),
      spend: Math.round(campaign.spend * 100) / 100,
      clicks: campaign.clicks,
      conversions: Math.round(campaign.conversions * 100) / 100,
      campaignsWithValueOnAccount: campaignsWithValue,
      expectedConversions: found.expectedConversions,
      accountConversionRate: Math.round(accountConversionRate * 100000) / 100000,
      accountWideBreak,
      skipped,
    };

    // The two faults read differently to whoever picks the issue up, so they get different words.
    const rationale =
      flagType === 'pixel_without_value'
        ? `This campaign recorded ${payload.conversions} conversions over the last ${WINDOW_DAYS} days ` +
          `on ${dollars(campaign.spend)} of spend, but no conversion value against any of them. The tag is ` +
          'firing and reporting a conversion without a number attached, so every cost-of-sale figure that ' +
          'includes this campaign is understated.' +
          (campaignsWithValue > 0
            ? ` ${campaignsWithValue} other campaigns on this account did record value over the same window.`
            : '')
        : `This campaign has spent ${dollars(campaign.spend)} over the last ${WINDOW_DAYS} days on ` +
          `${campaign.clicks} clicks and recorded no conversion value at all. Money is going out with ` +
          'nothing coming back on paper, so either the tracking for this campaign is broken or the spend ' +
          'is genuinely wasted. Until that is settled, every cost-of-sale figure that includes this ' +
          'campaign is wrong.' +
          (campaignsWithValue > 0
            ? ` ${campaignsWithValue} other campaigns on this account did record value over the same ` +
              'window, which points at this campaign rather than the whole property.'
            : '');

    return {
      entityId: campaign.resourceName,
      // The flag type is the discriminator: the two faults have different fixes, and a campaign
      // can move between them while the problem is being worked on.
      discriminator: flagType,
      issueType: flagType,
      severity: severityFor(campaign.spend),
      // The board has no client or website column, so the title leads with the website.
      title:
        flagType === 'pixel_without_value'
          ? `${target.websiteName}: ${campaign.name} recorded ${payload.conversions} conversions worth ` +
            `nothing on ${dollars(campaign.spend)} of spend over ${WINDOW_DAYS} days`
          : `${target.websiteName}: ${campaign.name} spent ${dollars(campaign.spend)} over ` +
            `${WINDOW_DAYS} days with no conversion value recorded`,
      rationale,
      measures: {
        spend_37d: Math.round(campaign.spend * 100) / 100,
        clicks_37d: campaign.clicks,
        conversions_37d: Math.round(campaign.conversions * 100) / 100,
        // Absent on a pixel_without_value finding and on the account-wide break, where there is
        // no rate to expect anything from.
        ...(found.expectedConversions === null
          ? {}
          : { expected_conversions_37d: found.expectedConversions }),
      },
      payload,
    };
  });

  return { findings, sourceDataAsof };
}

export const conversionTrackingDataQualityCheck: CheckModule<GoogleAdsAccountTarget> = {
  meta: {
    id: 'conversion_tracking_data_quality',
    name: 'Conversion Tracking Data Quality',
    description:
      'Flags campaigns that spent for five weeks with no conversion value recorded against them.',
    dataSource: 'google_ads',
    issue: CONVERSION_TRACKING_DATA_QUALITY,
    // Spec: daily, 06:45 UTC. The legacy rule id and route both say weekly
    // (weekly_cpc_data_quality_v1, /api/jobs/weekly-cpc-data-quality-v1) while its schedule says
    // daily. Daily is right for a tracking break, so the schedule wins and the names were wrong.
    defaultSchedule: { frequency: 'daily', time: '06:45', weekdays: null },
    slackTagRole: 'sem_analyst',
  },
  profile: conversionTrackingDataQualityProfile,
  listTargets: () => listGoogleAdsAccountTargets(CONVERSION_TRACKING_DATA_QUALITY.checkKey),
  evaluate,
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.clientName}`,
    mrkdwn: `🔌 *${finding.title} — ${target.clientName}*\n\n${finding.rationale}\n\n${CONVERSION_TRACKING_DATA_QUALITY.nextStep}`,
  }),
};
