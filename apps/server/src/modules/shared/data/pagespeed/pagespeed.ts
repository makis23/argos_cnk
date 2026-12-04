// apps/server/src/modules/shared/data/pagespeed/pagespeed.ts
//
// Page speed for one URL from PageSpeed Insights v5: a Lighthouse lab run plus real-user field
// data from the Chrome UX Report. Needs LIGHTHOUSE_API_KEY (the keyless quota is 0). A run takes
// 10–40 s, so results are cached for 30 minutes.

import type { DataSourceResult, PageSpeedFieldMetric, PageSpeedReport, PageSpeedStrategy } from '@argos/types';
import env from '../../../../config/env';
import { liveSource } from '../source';

const ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
const TTL_MS = 30 * 60 * 1000;
const TIMEOUT_MS = 90 * 1000;
const MAX_OPPORTUNITIES = 8;

/** The parts of the response this file reads. */
interface RawMetric {
  percentile?: number;
  category?: string;
}
interface RawLoadingExperience {
  overall_category?: string;
  origin_fallback?: boolean;
  metrics?: Record<string, RawMetric>;
}
interface RawAudit {
  title?: string;
  numericValue?: number;
  details?: { type?: string; overallSavingsMs?: number };
  metricSavings?: Record<string, number>;
}
interface RawResponse {
  loadingExperience?: RawLoadingExperience;
  lighthouseResult?: {
    finalUrl?: string;
    finalDisplayedUrl?: string;
    categories?: { performance?: { score?: number | null } };
    audits?: Record<string, RawAudit>;
    runtimeError?: { code?: string; message?: string };
  };
}

const auditValue = (audits: Record<string, RawAudit>, id: string): number | null =>
  typeof audits[id]?.numericValue === 'number' ? audits[id]!.numericValue! : null;

function fieldMetric(metric: RawMetric | undefined, scale = 1): PageSpeedFieldMetric | null {
  if (typeof metric?.percentile !== 'number') return null;
  return { p75: metric.percentile / scale, category: metric.category ?? 'NONE' };
}

/** Savings in ms: Lighthouse's own estimate, or the largest timing metric it says the fix saves. */
function savingsMs(audit: RawAudit): number {
  if (typeof audit.details?.overallSavingsMs === 'number') return audit.details.overallSavingsMs;
  const s = audit.metricSavings ?? {};
  return Math.max(0, s.LCP ?? 0, s.FCP ?? 0, s.TBT ?? 0, s.INP ?? 0);
}

export function toPageSpeedReport(url: string, strategy: PageSpeedStrategy, raw: RawResponse): PageSpeedReport {
  const lighthouse = raw.lighthouseResult ?? {};
  if (lighthouse.runtimeError?.code && lighthouse.runtimeError.code !== 'NO_ERROR') {
    throw new Error(`Lighthouse could not test ${url}: ${lighthouse.runtimeError.message ?? lighthouse.runtimeError.code}`);
  }
  const audits = lighthouse.audits ?? {};
  const score = lighthouse.categories?.performance?.score;
  const experience = raw.loadingExperience;
  const metrics = experience?.metrics ?? {};

  return {
    url,
    finalUrl: lighthouse.finalDisplayedUrl ?? lighthouse.finalUrl ?? url,
    strategy,
    performanceScore: typeof score === 'number' ? Math.round(score * 100) : null,
    lab: {
      lcpMs: auditValue(audits, 'largest-contentful-paint'),
      fcpMs: auditValue(audits, 'first-contentful-paint'),
      tbtMs: auditValue(audits, 'total-blocking-time'),
      cls: auditValue(audits, 'cumulative-layout-shift'),
      speedIndexMs: auditValue(audits, 'speed-index'),
      serverResponseMs: auditValue(audits, 'server-response-time'),
    },
    field: experience?.metrics
      ? {
          overallCategory: experience.overall_category ?? null,
          lcpMs: fieldMetric(metrics.LARGEST_CONTENTFUL_PAINT_MS),
          inpMs: fieldMetric(metrics.INTERACTION_TO_NEXT_PAINT),
          // CrUX reports CLS × 100.
          cls: fieldMetric(metrics.CUMULATIVE_LAYOUT_SHIFT_SCORE, 100),
          originFallback: experience.origin_fallback === true,
        }
      : null,
    opportunities: Object.entries(audits)
      .map(([id, audit]) => ({ id, title: audit.title ?? id, savingsMs: Math.round(savingsMs(audit)) }))
      .filter((o) => o.savingsMs > 0)
      .sort((a, b) => b.savingsMs - a.savingsMs)
      .slice(0, MAX_OPPORTUNITIES),
  };
}

export async function getPageSpeed(url: string, strategy: PageSpeedStrategy = 'mobile'): Promise<DataSourceResult<PageSpeedReport>> {
  if (!/^https?:\/\//i.test(url)) throw new Error(`Not a web page URL: ${url}`);

  return liveSource('pagespeed', `${strategy}:${url}`, TTL_MS, async () => {
    if (!env.LIGHTHOUSE_API_KEY) throw new Error('PageSpeed is not configured: LIGHTHOUSE_API_KEY is empty.');
    const query = new URLSearchParams({ url, strategy, category: 'performance', key: env.LIGHTHOUSE_API_KEY });
    const res = await fetch(`${ENDPOINT}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = (await res.json().catch(() => null)) as (RawResponse & { error?: { message?: string } }) | null;
    if (!res.ok) throw new Error(`PageSpeed ${res.status} for ${url}: ${body?.error?.message ?? res.statusText}`);
    return toPageSpeedReport(url, strategy, body ?? {});
  });
}
