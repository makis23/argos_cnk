// apps/server/src/modules/checks/checks/conversion-rate-drop/check.ts
//
// Conversion Rate Drop: an ENABLED campaign whose conversion rate has fallen by at least 40%
// against its own 30-day baseline. The same clicks produce far fewer orders while spend carries
// on at the old rate, and nothing errors, so the first visible sign is usually the month-end
// number.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/983105545
//
// Dry run, 9 October 2026, V2 scope: 31 accounts, 29 evaluated and 2 skipped as not ENABLED.
// 176 enabled non-PMax campaigns with spend; 18 with too few days, 3 with a baseline CVR under
// 0.5%, 56 under the click floor, 89 with a drop under 40%, 6 short of statistical power.
// 4 issues, 2 critical and 2 high:
//
//   critical  Weaver Leather / [SB] Tier B: (LS) All-Brand-Included Shopping Low Volume - US
//             3.33% → 0.88%, −73.5% on 353 clicks, cost of sale 121.5% against 30%
//   critical  Sunflora / [SB] Demand Gen - Lookalike
//             3.53% → 0.97%, −72.6% on 678 clicks, cost of sale 129.5% against 33%
//   high      Dungarees / [SB] Tier B: Non-Brand Demand Gen Carhartt Remarketing - US
//   high      Dungarees / [SB] Tier B: ML and 2nds Shopping (Brand-Included) - CA
//
// Three things the legacy handler does that this does not, each deliberate:
//
//   - the seenAccountIds dedupe is gone. It skipped the second website on a shared Google
//     account, so Weaver Livestock was never checked and the issue raised carried the other
//     website's site_id. targets.ts yields one target per account with the website pinned for the
//     life of the issue, so there is nothing to dedupe and no ordering that can move the
//     fingerprint.
//
//   - the monitor tier and its Slack digest are not carried across. Gate 6 rejects anything under
//     a 40% drop and monitor starts at 35%, so neither the tier, its cost-of-sale upgrade, nor
//     buildCvrMonitorDigestBlocks can ever run. Measured 9 October 2026: zero campaigns sit in
//     the 35-40% band at all. Moving the gate to 35% is the change that needs Andrew; two tiers
//     is what the check does today.
//
//   - the lag factor is selected by comparing the numeric enum, not String(enum) === 'SHOPPING'.
//     The legacy line is never true, so every campaign takes the Search factor. It changes no
//     number today because search_lag and shopping_lag are identical in all 1,216 rows, but it
//     matters more here than elsewhere: this check multiplies conversions by the factor, so the
//     lag choice moves the conversion rate itself.
//
// Run outcomes (spec, Run Recording):
//   campaigns read and classified                      → success (opens, updates, closes)
//   campaigns read but targets or lag unreadable       → partial (opens and updates, closes
//                                                        nothing: every campaign would lose its
//                                                        cost-of-sale context)
//   account not ENABLED, or not a child of the manager → skipped (closes nothing)
//   the google_accounts row ended in Client Management → success, no findings
//   the campaign or label query threw                  → failed (thrown)
//
// The 200-click floor on the zero-conversion flag is kept as specified. Biddy Murphy's
// "[SB] Shopping (Non-brand) Low-Bid" fell 100% on 184 clicks and is discarded, missing the floor
// by 16. Lowering it is the open question on the page. Conversion Tracking Data Quality Check is
// the backstop for that case, but it needs 37 days of zero where this needs 7.

import { enums } from 'google-ads-api';
import type {
  CheckModule,
  CheckRunContext,
  ConversionRateDropPayload,
  ConversionRateDropTierTarget,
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
import { lagFactors, tierTargets } from './services/argos';
import { accountLabels, campaignDays } from './services/google-ads';
import { conversionRateDropProfile } from './profile';

const MODULE = 'conversion_rate_drop';
const DAY_MS = 86_400_000;

/** Spec, Lookback Period: 37 days ending yesterday. Last 7 detection, the 30 before baseline. */
const WINDOW_DAYS = 7;
const TOTAL_DAYS = 37;

// Copied from the spec's Check definition table.
export const CONVERSION_RATE_DROP: IssueCheckDefinition = {
  checkKey: 'paid_search.conversion_rate_drop',
  module: 'paid_search',
  issueTypes: { conversion_rate_drop: 'performance' },
  issueClass: 'anomaly',
  grain: 'campaign',
  sourceSystem: 'google_ads',
  primaryMeasureKey: 'cvr_change_pct',
  blocksTrust: false,
  blocksReports: [],
  staleAfterDays: 3,
  nextStep:
    'This campaign’s conversion rate has fallen sharply against its own 30-day baseline. Check ' +
    'conversion tracking first, then the landing page, the offer and the checkout. If a promotion has ' +
    'just ended, confirm that before changing bids.',
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const percent = (n: number) => `${(n * 100).toFixed(2)}%`;

async function evaluate(
  target: GoogleAdsAccountTarget,
  ctx: CheckRunContext,
): Promise<IssueRunResult> {
  const today = ctx.startedAt.getTime();
  const windowEnd = new Date(today - DAY_MS);
  const windowStart = new Date(today - WINDOW_DAYS * DAY_MS);
  const baselineStart = new Date(today - TOTAL_DAYS * DAY_MS);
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

  let campaigns;
  try {
    const labels = await accountLabels(target.customerId);
    campaigns = await campaignDays(target.customerId, iso(baselineStart), iso(windowEnd), labels);
  } catch (error) {
    throw asError(error, 'Campaign or label query failed');
  }
  if (campaigns.length === 0) return { findings: [], sourceDataAsof };

  // Pinned website first, so its tier wins on a shared account.
  const websiteIds = [target.websiteId, ...target.websites.map((w) => w.websiteId)].filter(
    (id, index, all) => all.indexOf(id) === index,
  );

  let tiers: ConversionRateDropTierTarget[];
  let lag: Map<number, { search: number; shopping: number }>;
  try {
    [tiers, lag] = await Promise.all([tierTargets(websiteIds), lagFactors(target.customerId)]);
  } catch (error) {
    // The campaign read succeeded, so the run has real data; it just cannot judge efficiency.
    // Partial opens and updates but never closes.
    return {
      findings: [],
      sourceDataAsof,
      partial: `reporting_targets or conversion_lag_automation read failed: ${String(
        (error as Error)?.message ?? error,
      )}`,
    };
  }

  // Gross up conversions AND conversion value by the lag factor for each day's age. The enum is
  // compared as a number: the library returns it as one.
  const lagAdjusted = lag.size > 0;
  if (lagAdjusted) {
    for (const campaign of campaigns) {
      const shopping = campaign.channelType === enums.AdvertisingChannelType.SHOPPING;
      for (const day of campaign.days) {
        const daysAgo = Math.max(
          0,
          Math.round((today - Date.parse(`${day.date}T00:00:00Z`)) / DAY_MS),
        );
        const entry = lag.get(daysAgo);
        const factor = entry ? (shopping ? entry.shopping : entry.search) : 0;
        if (factor > 0) {
          day.conversions *= factor;
          day.revenue *= factor;
        }
      }
    }
  }

  const { findings: detected, skipped } = detect(campaigns, iso(windowStart), tiers, lagAdjusted);

  const findings: IssueFinding[] = detected.map((found) => {
    const drop = Math.abs(found.cvrChangePct);
    const payload: ConversionRateDropPayload = {
      accountId: target.customerId,
      clientName: target.clientName,
      websiteName: target.websiteName,
      campaignId: found.campaign.campaignId,
      campaignName: found.campaign.name,
      channelType: found.campaign.channelTypeName,
      campaignUrl: `https://ads.google.com/aw/campaigns/settings?campaignId=${found.campaign.campaignId}&__e=${target.customerId}`,
      windowStart: iso(windowStart),
      windowEnd: iso(windowEnd),
      baselineStart: iso(baselineStart),
      baselineCvr: Math.round(found.baselineCvr * 1e6) / 1e6,
      currentCvr: Math.round(found.currentCvr * 1e6) / 1e6,
      cvrChangePct: Math.round(found.cvrChangePct * 100) / 100,
      recentClicks: found.recentClicks,
      spend: Math.round(found.spend * 100) / 100,
      cos: found.cos === null ? null : Math.round(found.cos * 10000) / 10000,
      targetCos: found.targetCos,
      cosRatio: found.cosRatio === null ? null : Math.round(found.cosRatio * 1000) / 1000,
      tierName: found.tierName,
      consecutiveDaysDown: found.consecutiveDaysDown,
      brokenTracking: found.brokenTracking,
      likelyPromotionEnd: found.likelyPromotionEnd,
      lagAdjusted,
      skipped,
    };

    const measures: Record<string, number> = {
      cvr_change_pct: payload.cvrChangePct,
      recent_clicks: found.recentClicks,
      consecutive_days_down: found.consecutiveDaysDown,
    };
    // Left out rather than sent as null when the campaign earned nothing or has no target.
    if (payload.cosRatio !== null) measures.cos_ratio = payload.cosRatio;

    const costOfSale =
      found.cos === null
        ? 'It earned nothing over the window, so there is no cost of sale to compare.'
        : found.targetCos === null
          ? `Its cost of sale is ${percent(found.cos)}, and no cost-of-sale target is set for it.`
          : `Its cost of sale is ${percent(found.cos)} against a ${percent(found.targetCos)} target.`;

    return {
      entityId: found.campaign.resourceName,
      severity: severityFor(found),
      // The board has no client or website column, so the title leads with the website.
      title:
        `${target.websiteName}: ${found.campaign.name} conversion rate fell ${Math.round(drop)}% to ` +
        `${percent(found.currentCvr)}`,
      rationale:
        `This campaign’s conversion rate fell from ${percent(found.baselineCvr)} to ` +
        `${percent(found.currentCvr)}, a drop of ${drop.toFixed(1)}%, on ${found.recentClicks} clicks ` +
        `over the last seven days against its own 30-day baseline. It spent ${dollars(found.spend)} ` +
        `in that time. ${costOfSale}` +
        (found.brokenTracking
          ? ' Conversions fell to exactly zero on enough clicks to mean it, which usually points at ' +
            'tracking rather than performance.'
          : '') +
        (found.consecutiveDaysDown > 0
          ? ` It has been below three-quarters of baseline for ${found.consecutiveDaysDown} days running.`
          : '') +
        (found.likelyPromotionEnd
          ? ' Recent daily spend is well under baseline, so a promotion ending is a likely cause; ' +
            'confirm that before changing bids.'
          : ''),
      measures,
      payload,
    };
  });

  return { findings, sourceDataAsof };
}

export const conversionRateDropCheck: CheckModule<GoogleAdsAccountTarget> = {
  meta: {
    id: 'conversion_rate_drop',
    name: 'Conversion Rate Drop',
    description:
      'Flags campaigns whose conversion rate has fallen sharply against their own 30-day baseline.',
    dataSource: 'google_ads',
    issue: CONVERSION_RATE_DROP,
    // Spec: daily, 06:00 UTC, matching the legacy cron. A tracking break or a broken checkout is
    // worth catching the next morning, not the next Monday. The route and the schedule agree here,
    // which is not true of every check in this area.
    defaultSchedule: { frequency: 'daily', time: '06:00', weekdays: null },
    slackTagRole: 'sem_analyst',
  },
  profile: conversionRateDropProfile,
  listTargets: () => listGoogleAdsAccountTargets(CONVERSION_RATE_DROP.checkKey),
  evaluate,
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.clientName}`,
    mrkdwn: `📉 *${finding.title} — ${target.clientName}*\n\n${finding.rationale}\n\n${CONVERSION_RATE_DROP.nextStep}`,
  }),
};
