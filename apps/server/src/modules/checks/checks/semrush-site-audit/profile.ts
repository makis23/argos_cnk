// apps/server/src/modules/checks/checks/semrush-site-audit/profile.ts
//
// How the issue detail and its AI analysis treat this check's issues (docs/CHECK_PORTING.md).

import type { IssueAnalysisCheckProfile, SemrushSiteAuditPayload } from '@argos/types';
import { normaliseDomain } from './services/match';

/** SEMrush issue types about page weight and speed, where PageSpeed has something to add. */
const SPEED_ISSUE_TYPES = new Set([21, 111, 129, 131, 132, 133, 134, 135]);
/** Pages tested: each PageSpeed run takes 10–40 s. */
const MAX_PAGES = 2;

export const semrushSiteAuditProfile: IssueAnalysisCheckProfile = {
  payloadNotes: [
    'One issue per SEMrush Site Audit issue type with a count above 0 in the website\'s latest finished audit. The website is matched to its SEMrush project by domain.',
    'payload.issueTypeId / issueName / level (SEMrush\'s error, warning or notice) and payload.message (the count filled in).',
    'payload.nextStep: the suggested fix for this issue type; payload.fixConfidence (high / medium / low) is how sure we are it fits most sites, payload.fixNote why it is not high.',
    'payload.auditDate: when the audit finished. payload.pagesCrawled, and payload.pageLimitReached when the crawl hit the project\'s page limit (counts are then a floor).',
    'payload.delta: SEMrush\'s change in the count since the previous audit; payload.isNew: the type is new in this audit. payload.checks: pages or items SEMrush checked for this type.',
    'payload.samples (High issues only): up to 10 affected pages (sourceUrl, targetUrl, info such as an HTTP code or a load time) and SEMrush\'s total; samplesError when the call failed.',
    'payload.siteAuditUrl: the audit in SEMrush.',
    'Website changes are outside Google Ads change history; a jump in delta between audits usually lines up with a site release or theme change.',
    'Measures: semrush_issue_count (primary).',
    'For page-speed issue types, sources.pagespeed adds Google\'s PageSpeed test of sample pages (or the home page): lab metrics, real-user Chrome data and the largest savings.',
  ].join('\n'),
  changeResourceTypes: [],
  products: null,
  sources: [
    {
      source: 'pagespeed',
      params: (issue) => {
        const p = issue.payload as SemrushSiteAuditPayload;
        if (!p || !SPEED_ISSUE_TYPES.has(p.issueTypeId)) return null;
        const pages = [...new Set((p.samples?.pages ?? []).map((page) => page.sourceUrl).filter(Boolean))];
        const domain = normaliseDomain(issue.domain);
        const urls = pages.length ? pages.slice(0, MAX_PAGES) : domain ? [`https://${domain}/`] : [];
        return urls.length ? { urls } : null;
      },
    },
  ],
};
