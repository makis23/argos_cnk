// apps/server/src/modules/checks/checks/brand-terms-nonbrand/check.ts
//
// Brand Terms In Non-Brand Campaigns: brand searches served by a website's non-brand campaigns,
// so the brand conversion is credited to non-brand.
// Spec: https://statbid.atlassian.net/wiki/spaces/sb/pages/969146373
//
// The grain is the website, not the account or the campaign: one website is one piece of work,
// however many terms leaked. My Binding has 184 of them and it is still one fix.
//
// Run outcomes (spec, Run Recording):
//   campaigns, keywords, lists and search terms all read → success (closes when nothing is found)
//   the SB-list read or a Performance Max insight failed  → partial (closes nothing)
//   account not ENABLED, or a structural reason           → skipped
//   the campaign, keyword or search-term query threw      → failed (thrown)
//
// The campaign_shared_set and non-brand-value reads are softer: the first leaves the attachment
// fields empty with a note, the second leaves the share absent and severity at medium. Neither
// changes the run status, because neither decides whether there is leakage.
//
// What this does that the legacy alert does not: it actually skips already-negated terms. The
// legacy comparison is String(status) === 'EXCLUDED' and status is an enum number, so the skip
// has never fired once, and fixed leaks keep being reported for up to 30 days. See detect.ts.

import { enums } from 'google-ads-api';
import type {
  BrandTerm,
  BrandTermsPayload,
  BrandTermsTarget,
  CheckModule,
  CheckRunContext,
  IssueCheckDefinition,
  IssueFinding,
  IssueRunResult,
} from '@argos/types';
import { log } from '../../../../utils/log';
import { customerStatusName, managerStatuses } from '../../services/google-ads';
import { deriveBrandToken, detect, severityFor, suspectBrandTerms } from './detect';
import { listBrandTermsTargets } from './services/argos';
import {
  attachedSbLists,
  brandCampaignKeywords,
  classifyCampaigns,
  accountLabels,
  nonBrandConversionValue,
  pmaxSearchCategories,
  sbBrandedListTerms,
  searchTerms,
} from './services/google-ads';
import { brandTermsNonBrandProfile } from './profile';

const MODULE = 'brand_terms_nonbrand';

/** Spec, "How is the data processed": 30 days ending yesterday. */
const WINDOW_DAYS = 30;

/** Copied from the spec's Check definition table. */
export const BRAND_TERMS_NONBRAND: IssueCheckDefinition = {
  checkKey: 'paid_search.brand_terms_nonbrand',
  module: 'paid_search',
  issueTypes: { brand_terms_nonbrand: 'waste' },
  issueClass: 'anomaly',
  grain: 'website',
  sourceSystem: 'google_ads',
  primaryMeasureKey: 'brand_conv_value_30d',
  blocksTrust: false,
  blocksReports: [],
  staleAfterDays: 10,
  nextStep:
    "Brand searches are being served by this website's non-brand campaigns. For each campaign in " +
    'the issue: if it has no [SB] Standard Branded Negation List attached, attach it; if it has ' +
    'one, add the leaked brand term to the list as a phrase negative. If the account has no SB ' +
    "branded list at all, create it from the account's brand terms first.",
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const round = (n: number, places: number) => {
  const factor = 10 ** places;
  return Math.round(n * factor) / factor;
};

async function evaluate(target: BrandTermsTarget, ctx: CheckRunContext): Promise<IssueRunResult> {
  const windowEnd = new Date(ctx.startedAt);
  windowEnd.setUTCDate(windowEnd.getUTCDate() - 1);
  const windowStart = new Date(windowEnd);
  windowStart.setUTCDate(windowStart.getUTCDate() - (WINDOW_DAYS - 1));
  const sourceDataAsof = windowEnd;
  const from = iso(windowStart);
  const to = iso(windowEnd);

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

  // Throws on failure, so the run is failed and closes nothing (change 3).
  const labels = await accountLabels(target.customerId);
  const campaigns = await classifyCampaigns(
    target.customerId,
    labels,
    target.sharedAccount ? target.websiteId : null,
  );

  // Three structural reasons, split out of the legacy's single no_brand_nonbrand_split so the
  // run log says which one it was (change 3).
  if (campaigns.brandIds.size === 0) {
    return { skipped: 'no_brand_campaign: the website has no Brand campaign to take terms from' };
  }
  if (campaigns.nonBrandIds.size === 0) {
    return { skipped: 'no_nonbrand_campaign: the website has no non-brand campaign to leak into' };
  }

  const brandToken = deriveBrandToken(target.websiteName);
  const sourceA = await brandCampaignKeywords(target.customerId, campaigns.brandIds, brandToken);

  // Source B failing makes the run partial: source A still covers the account, which is the state
  // the five accounts with no SB list are in permanently.
  let partial: string | null = null;
  let sourceB: BrandTerm[] = [];
  let listNames = new Map<string, string>();
  try {
    const lists = await sbBrandedListTerms(target.customerId);
    sourceB = lists.terms;
    listNames = lists.listNames;
  } catch (error) {
    partial = `SB branded list read failed: ${(error as Error)?.message ?? String(error)}`;
    log.warn(MODULE, `${target.customerId}: ${partial}`);
  }

  const brandTerms = [...sourceA];
  const seen = new Set(sourceA.map((term) => term.text));
  for (const term of sourceB) {
    if (seen.has(term.text)) continue;
    seen.add(term.text);
    brandTerms.push(term);
  }
  if (brandTerms.length === 0) {
    return { skipped: 'no_brand_terms: neither the Brand campaigns nor an SB list yielded a term' };
  }

  const rows = await searchTerms(target.customerId, from, to);
  const pmax = await pmaxSearchCategories(target.customerId, campaigns.pmaxNonBrand, from, to);
  if (pmax.failed.length > 0 && partial === null) {
    partial = `Performance Max insight failed for ${pmax.failed.length} campaign(s)`;
    log.warn(MODULE, `${target.customerId}: ${partial}`);
  }

  const detection = detect([...rows, ...pmax.rows], brandTerms, campaigns.nonBrandIds);

  const note =
    campaigns.campaignsWithoutSiteLabel > 0
      ? `${campaigns.campaignsWithoutSiteLabel} campaign(s) excluded on a shared account for ` +
        'having no site_ label'
      : undefined;

  if (detection.hits.length === 0) {
    if (partial !== null) return { findings: [], sourceDataAsof, partial };
    return { findings: [], sourceDataAsof, note };
  }

  // The leaking campaigns, in the order they first leaked, so the payload reads with the hits.
  const leakingCampaigns: { campaignId: string; name: string }[] = [];
  const seenCampaign = new Set<string>();
  for (const hit of detection.hits) {
    if (seenCampaign.has(hit.campaignId)) continue;
    seenCampaign.add(hit.campaignId);
    leakingCampaigns.push({ campaignId: hit.campaignId, name: hit.campaign });
  }

  // Neither of these decides whether there is an issue, so neither changes the run status.
  let attachments = await attachedSbLists(target.customerId, leakingCampaigns, listNames).catch(
    (error) => {
      log.warn(MODULE, `${target.customerId}: campaign_shared_set read failed: ${error?.message}`);
      return null;
    },
  );
  const attachmentsUnavailable = attachments === null;
  if (attachments === null) attachments = [];

  const nonBrandValue = await nonBrandConversionValue(
    target.customerId,
    campaigns.nonBrandIds,
    from,
    to,
  ).catch((error) => {
    log.warn(MODULE, `${target.customerId}: non-brand value read failed: ${error?.message}`);
    return null;
  });

  const brandConvValue = detection.hits.reduce((sum, hit) => sum + hit.convValue, 0);
  const brandSpend = detection.hits.reduce((sum, hit) => sum + hit.cost, 0);
  const brandConversions = detection.hits.reduce((sum, hit) => sum + hit.conversions, 0);
  const brandValueShare =
    nonBrandValue === null || nonBrandValue <= 0 ? null : brandConvValue / nonBrandValue;

  const payload: BrandTermsPayload = {
    accountId: target.customerId,
    clientName: target.clientName,
    websiteId: target.websiteId,
    websiteName: target.websiteName,
    platform: 'google_ads',
    windowStart: from,
    windowEnd: to,
    hits: detection.hits.map((hit) => ({
      ...hit,
      cost: round(hit.cost, 2),
      convValue: round(hit.convValue, 2),
      conversions: round(hit.conversions, 2),
    })),
    leakedTermCount: detection.hits.length,
    campaignCount: leakingCampaigns.length,
    brandConvValue30d: round(brandConvValue, 2),
    brandSpend30d: round(brandSpend, 2),
    brandConversions30d: round(brandConversions, 2),
    nonBrandConvValue30d: nonBrandValue === null ? null : round(nonBrandValue, 2),
    brandValueShare: brandValueShare === null ? null : round(brandValueShare, 4),
    campaignAttachments: attachments,
    accountHasSbList: listNames.size > 0,
    attachmentsUnavailable,
    brandTerms,
    brandToken,
    suspectBrandTerms: suspectBrandTerms(brandTerms, target.websiteName),
    nonBrandCampaigns: campaigns.nonBrand.map((campaign) => ({
      campaignId: campaign.campaignId,
      name: campaign.name,
      labels: campaign.labels,
    })),
    alreadyNegated: detection.alreadyNegated,
    alreadyNegatedValue: round(detection.alreadyNegatedValue, 2),
    campaignsWithoutSiteLabel: campaigns.campaignsWithoutSiteLabel,
    partialReason: partial,
  };

  const measures: Record<string, number> = {
    brand_conv_value_30d: payload.brandConvValue30d,
    brand_spend_30d: payload.brandSpend30d,
    leaked_term_count: payload.leakedTermCount,
    campaign_count: payload.campaignCount,
  };
  if (payload.brandValueShare !== null) measures.brand_value_share = payload.brandValueShare;

  const terms = `${detection.hits.length} brand search${detection.hits.length === 1 ? '' : 'es'}`;
  const campaignWord = `${leakingCampaigns.length} non-brand campaign${leakingCampaigns.length === 1 ? '' : 's'}`;
  const sharePct = brandValueShare === null ? null : (brandValueShare * 100).toFixed(1);

  const title =
    brandConvValue > 0
      ? `${target.websiteName}: ${terms} served by ${campaignWord}, crediting ` +
        `${dollars(brandConvValue)}${sharePct === null ? '' : ` (${sharePct}% of non-brand conversion value)`} to non-brand`
      : `${target.websiteName}: ${terms} served by ${campaignWord}, no conversions in 30 days`;

  const rationale =
    brandConvValue > 0
      ? `${terms} matching this website's own brand terms served in ${campaignWord} over the last ` +
        `${WINDOW_DAYS} days, producing ${dollars(brandConvValue)} of conversion value` +
        `${sharePct === null ? '' : `, ${sharePct}% of the website's non-brand conversion value,`} ` +
        `that is credited to non-brand.`
      : `${terms} matching this website's own brand terms served in ${campaignWord} over the last ` +
        `${WINDOW_DAYS} days. They produced no conversions, so nothing is misattributed yet, but ` +
        `the non-brand campaigns are paying for brand traffic.`;

  const finding: IssueFinding = {
    entityId: `customers/${target.customerId}`,
    issueType: 'brand_terms_nonbrand',
    severity: severityFor(brandValueShare),
    title,
    rationale,
    measures,
    payload,
  };

  if (partial !== null) return { findings: [finding], sourceDataAsof, partial };
  return { findings: [finding], sourceDataAsof, note };
}

export const brandTermsNonBrandCheck: CheckModule<BrandTermsTarget> = {
  meta: {
    id: 'brand_terms_nonbrand',
    name: 'Brand Terms In Non-Brand Campaigns',
    description:
      "Flags brand searches served by a website's non-brand campaigns, which credits brand " +
      'conversions to non-brand.',
    dataSource: 'google_ads',
    issue: BRAND_TERMS_NONBRAND,
    // Weekly: the measure is a 30-day window and the fix is a negative-list edit.
    defaultSchedule: { frequency: 'weekly', time: '09:05', weekdays: [1] },
    slackTagRole: 'sem_analyst',
  },
  profile: brandTermsNonBrandProfile,
  listTargets: () => listBrandTermsTargets(),
  evaluate,
  formatSlackMessage: ({ finding }, target) => ({
    text: `${finding.title} — ${target.clientName}`,
    mrkdwn: `🔍 *${finding.title} — ${target.clientName}*\n\n${finding.rationale}\n\n${BRAND_TERMS_NONBRAND.nextStep}`,
  }),
};
