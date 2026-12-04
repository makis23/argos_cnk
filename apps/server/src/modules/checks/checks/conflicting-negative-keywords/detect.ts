// apps/server/src/modules/checks/checks/conflicting-negative-keywords/detect.ts
//
// The two rules the check applies on top of the shared detection, kept pure and testable.
// Spec 966262785, "How is the data processed" steps 2 and 3.
//
// The blocking rule itself lives in isBlocked() inside modules/shared/negative-keywords, which
// the SEM Conflicting Negative Keywords report also calls. The sculpting skip belongs HERE and
// not there (Andrew, 14 October 2026): the report keeps its current rule, so the two consumers
// deliberately disagree and the difference has to sit on the check's side.

import { enums } from 'google-ads-api';
import type { KeywordConflict } from '@argos/types';

/**
 * google-ads-api 24.1.0 returns KeywordMatchType as a NUMBER (EXACT 2, PHRASE 3, BROAD 4,
 * confirmed against a live query on 2 October 2026). The shared service's rows type it as
 * `string | number` because the SEM report has historically seen both, so normalise before
 * comparing. Comparing the raw value against 'EXACT' is the fault that has bitten this codebase
 * repeatedly: it does not error, it simply never matches.
 */
const matchType = (value: string | number): number => {
  const n = Number(value);
  if (Number.isFinite(n)) return n;
  const named = (enums.KeywordMatchType as unknown as Record<string, number>)[String(value)];
  return named ?? -1;
};

/**
 * Query sculpting: an EXACT negative against a BROAD or PHRASE keyword of the same text.
 *
 * It removes one literal query and leaves the keyword serving everything else, which is the
 * standard way to route that query to another ad group or hold it out for policy reasons. It is
 * a deliberate configuration, not a mistake, so it is not raised.
 *
 * An EXACT negative against an EXACT keyword is a real conflict: nothing is left to serve.
 */
export function isSculpting(conflict: KeywordConflict): boolean {
  const negative = matchType(conflict.negativeMatchType);
  const keyword = matchType(conflict.blockedMatchType);
  return negative === enums.KeywordMatchType.EXACT && keyword !== enums.KeywordMatchType.EXACT;
}

/**
 * The conflicts the check raises: everything the shared detection found, less the sculpting
 * pairs. On 14 October 2026 this dropped 7 of 12 — among them Dungarees' broad `carhartt`
 * against `[carhartt]` in its Manufacturer Policy Compliance list, which carried 579 impressions
 * and would have been the check's loudest issue.
 */
export function withoutSculpting(conflicts: readonly KeywordConflict[]): KeywordConflict[] {
  return conflicts.filter((conflict) => !isSculpting(conflict));
}

/** The issue type for a conflict, from where the negative lives (spec, Issue types). */
export function issueTypeFor(conflict: KeywordConflict): string {
  if (conflict.negativeLevel === 'ad_group') return 'ad_group_negative';
  if (conflict.negativeLevel === 'campaign') return 'campaign_negative';
  return 'shared_list_negative';
}
