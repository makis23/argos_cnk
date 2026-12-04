// apps/server/src/modules/dev-tools/issue-analysis/definitions.ts
//
// What a model is told about each check: its fixed IssueCheckDefinition and its profile, both
// read from the check's own code (meta.issue and profile.ts in checks/checks/<name>/). A check
// without a profile is still analysed, with all change history, no product data and no sources.

import type { IssueAnalysisCheckProfile, IssueCheckDefinition, IssueContextCheck } from '@argos/types';
import { listChecks } from '../../checks/core/registry';

const DEFAULT_PROFILE: IssueAnalysisCheckProfile = { payloadNotes: '', changeResourceTypes: null, products: null };

function allDefinitions(): IssueCheckDefinition[] {
  return listChecks().map((check) => check.meta.issue);
}

export function checkProfile(checkKey: string): IssueAnalysisCheckProfile {
  return listChecks().find((check) => check.meta.issue.checkKey === checkKey)?.profile ?? DEFAULT_PROFILE;
}

export function describeCheck(checkKey: string): IssueContextCheck | null {
  const definition = allDefinitions().find((d) => d.checkKey === checkKey);
  if (!definition) return null;
  return {
    checkKey: definition.checkKey,
    module: definition.module,
    area: [...new Set(Object.values(definition.issueTypes))].join(', '),
    issueClass: definition.issueClass,
    grain: definition.grain,
    sourceSystem: definition.sourceSystem,
    primaryMeasureKey: definition.primaryMeasureKey,
    nextStep: definition.nextStep,
    payloadNotes: checkProfile(checkKey).payloadNotes,
  };
}
