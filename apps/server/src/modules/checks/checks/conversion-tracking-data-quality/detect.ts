// apps/server/src/modules/checks/checks/conversion-tracking-data-quality/detect.ts
//
// The rule, pure. Spec 983629825, "How is the data processed".
//
// No targets, no conversion lag, no labels. The question is whether conversion value is exactly
// zero, and no lag factor changes that: multiplying nothing gives nothing. That is why this check
// is the one that establishes whether the other checks' figures can be believed, and why its
// answer does not drift between runs the way a lag-adjusted figure does.

import type {
  ConversionTrackingCampaign,
  ConversionTrackingDetection,
  ConversionTrackingFinding,
  ConversionTrackingSkipped,
} from '@argos/types';

/** Spec, step 2. Below this the spend is not worth a specialist's time. */
export const MIN_SPEND = 50;

/**
 * Spec, step 4. Only used when the account recorded no conversions at all, so there is no rate
 * to expect anything from. Outside that case the expected-conversions test replaced it.
 */
export const MIN_CLICKS_NO_REVENUE = 50;

/**
 * Spec, step 4. Conversions the account's own rate must expect from a campaign's clicks before
 * zero means anything.
 *
 * The 50-click test raised campaigns that would only have expected two conversions, where a zero
 * is ordinary: both issues still open after the first three production days were that shape.
 * Zero where three were expected happens by chance about 5% of the time.
 */
export const MIN_EXPECTED_CONVERSIONS = 3;

/** Spec, Severity Rule. */
export const HIGH_SPEND = 1000;

/**
 * Steps 3 and 4 are deliberately in this order, reversed from the legacy handler. The legacy
 * tests the broad condition ("no value at all") first, which shadows the specific one ("the pixel
 * fires but carries no value"). Nothing in the portfolio is affected today, because
 * pixel_without_value has no live example, but the specific diagnosis is the more useful message
 * and should win whenever both apply.
 */
export function detect(
  campaigns: readonly ConversionTrackingCampaign[],
): ConversionTrackingDetection {
  const findings: ConversionTrackingFinding[] = [];
  const skipped: ConversionTrackingSkipped[] = [];
  let campaignsWithValue = 0;

  // The account's own conversion rate, across every enabled campaign in the window. A campaign
  // that converts rarely should not be called broken for a zero that its own account rate never
  // expected to be anything else.
  const accountClicks = campaigns.reduce((total, c) => total + c.clicks, 0);
  const accountConversions = campaigns.reduce((total, c) => total + c.conversions, 0);
  const accountConversionRate = accountClicks > 0 ? accountConversions / accountClicks : 0;
  // Nothing converted anywhere: there is no rate to test against, and this is the sitewide tag
  // break the check most needs to catch. The click floor stands in for the rate.
  const accountWideBreak = accountConversions === 0;

  for (const campaign of campaigns) {
    if (campaign.conversionsValue > 0) {
      campaignsWithValue++;
      continue;
    }
    if (campaign.spend < MIN_SPEND) {
      skipped.push({
        campaignName: campaign.name,
        reason: 'below_spend_floor',
        spend: campaign.spend,
        clicks: campaign.clicks,
      });
      continue;
    }
    if (campaign.conversions > 0) {
      findings.push({ campaign, flagType: 'pixel_without_value', expectedConversions: null });
      continue;
    }

    if (accountWideBreak) {
      if (campaign.clicks > MIN_CLICKS_NO_REVENUE) {
        findings.push({ campaign, flagType: 'no_revenue', expectedConversions: null });
      } else {
        skipped.push({
          campaignName: campaign.name,
          reason: 'too_few_clicks',
          spend: campaign.spend,
          clicks: campaign.clicks,
        });
      }
      continue;
    }

    const expectedConversions = campaign.clicks * accountConversionRate;
    if (expectedConversions >= MIN_EXPECTED_CONVERSIONS) {
      findings.push({
        campaign,
        flagType: 'no_revenue',
        expectedConversions: Math.round(expectedConversions * 10) / 10,
      });
      continue;
    }
    skipped.push({
      campaignName: campaign.name,
      reason: 'too_few_expected_conversions',
      spend: campaign.spend,
      clicks: campaign.clicks,
      expectedConversions: Math.round(expectedConversions * 10) / 10,
    });
  }

  return { findings, skipped, campaignsWithValue, accountConversionRate, accountWideBreak };
}

/**
 * Spec, Severity Rule. Both levels came down one on 14 October 2026: a data-trust problem caps at
 * high, and critical belongs to outages.
 */
export function severityFor(spend: number): 'high' | 'medium' {
  return spend >= HIGH_SPEND ? 'high' : 'medium';
}
