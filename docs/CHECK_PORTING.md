# Building a check

How to add a check to the checks platform, or port one from a legacy alert, so it fits the system. Read this before writing any check code. The mechanics (what to fill in, what the runner does for you) are also in `apps/server/src/modules/checks/checks/template/check.ts`; this page is the rest.

## The rules that decide most questions

1. **The Confluence check page is the source of truth.** When the page and the code (or the legacy alert) disagree, the page wins. If the page is unclear or seems wrong, stop and ask the project owner; don't pick an interpretation. Review the page first with the `argos-check-review` skill.
2. **Port the logic, improve what is clearly broken.** A legacy alert is evidence of intent, not a spec. Fix its known faults (wrong date scope, swallowed errors) and say what you changed and why.
3. **Never import from `modules/jobs/` or `src/jobs/`.** Legacy alerts will be deleted. If a check needs code that lives there, move it out first.
4. **A target you could not check must not look clean.** Throw from `evaluate()` (the run is recorded as failed and closes nothing), or set `partial` to a short reason when you checked only part of the target. An empty findings list without `partial` closes that target's open issues.
5. **`listTargets()` reads the database only.** Issue Center calls it to list clients, so it must be fast and free. API calls go in `evaluate()`.
6. **Checks never write.** No Slack posts, no database writes, no ad-platform changes. Return findings; the runner and the V2 Issue Writer do the rest.

## Folder layout

```
apps/server/src/modules/checks/checks/<check-name>/
  check.ts          meta + listTargets + evaluate + formatSlackMessage (the CheckModule)
  detect.ts         the rule, as pure functions: rows in, findings out. No I/O.
  profile.ts        how Issue Center and its AI analysis read this check's issues (below)
  check.test.ts     vitest: evaluate() and detect() against mocked services
  services/
    google-ads.ts   the check's own API reads (GAQL), through the shared client
    argos.ts        the check's own database reads
```

Group related checks in a subfolder (`account-health/`, `feed-quality/`). Types used by more than one file go in `packages/types/src/checks/<check-name>.ts`, exported from `packages/types/src/checks/index.ts`; run `pnpm build:types`.

## What to reuse

Don't build your own versions of these. Every outside API and which function to call: `docs/INTEGRATIONS.md`.

| Need | Use |
|---|---|
| Google Ads access | `googleAdsCustomer(customerId)` from `services/google-ads-api`. Error text: `describeGoogleAdsError`, `asError`, `googleAdsErrorNames`. Never `new GoogleAdsApi` (lint warns). |
| Microsoft Ads access | `services/microsoft-ads-api` (REST: resources, `runReport`). SOAP retires 2027-01-31; don't write SOAP. |
| Merchant Center | `services/merchant-api` |
| SEMrush | `services/semrush-api` |
| One target per ads account | `listGoogleAdsAccountTargets(checkKey)` / `listMicrosoftAdsAccountTargets(checkKey)` in `modules/checks/services/targets.ts`. They apply the standard scope (active client, account started, not ended or ended within 7 days) and pin a shared account to one website. |
| Account status from the manager | `managerStatuses(ctx)` in `modules/checks/services/google-ads.ts` (one query per batch). |
| Entity ids | `accountEntityId(customerId)` → `customers/<id>` |
| How long an issue has been open | `issueAge` in `modules/checks/services/issue-age.ts` |
| Reusable reads that a screen also needs | `modules/shared/data/` (shared sources, cached briefly per instance). Add a source there instead of a private copy when Issue Center or a screen will read the same data. |
| Profile helpers | `modules/checks/services/profile.ts` (`last30Days`, `SHOPPING_STRUCTURE`…) |

Anything one batch should fetch once (a manager query, a token) is keyed on `ctx.runId`, like `managerStatuses`.

## The issue definition

Copy the "Check definition" table from the Confluence page into the `IssueCheckDefinition` in `check.ts` (`checkKey`, `module`, `area`, `issueClass`, `grain`, `primaryMeasureKey`, `staleAfterDays`, `nextStep`…). Don't invent values the page doesn't give; ask.

Findings:
- `entityId` is the platform identifier (`customers/123`, a campaign id), never a name.
- Never put severity, dates or names in `entityId` or the discriminator. They would split one problem into many issues.
- Measures are finite numbers. Leave a measure out rather than sending `null`.
- `sourceDataAsof` is the date of the data you read, not of the run.
- `title` and `rationale` are read by people: plain sentences with the website name and the numbers that matter.

## The profile (`profile.ts`)

Every registered check exports an `IssueAnalysisCheckProfile` and sets it as `profile` on the check. `core/profiles.test.ts` fails without one.

- `payloadNotes`: what the payload fields mean, how the rule decides, what severity means, which measure is primary, and what usually fixes it. Write it for someone (or a model) reading one issue with no other context.
- `changeResourceTypes`: Google Ads change-history types worth showing next to the issue (`SHOPPING_STRUCTURE`, …); `[]` when the platform has no change history in Argos; `null` for all.
- `products`: `'disapproved'`, `'listed'` or `null`: which Merchant Center products to load.
- `sources`: shared data sources to read for the issue, with a selector that builds their inputs from the issue. Test selectors in `core/profiles.test.ts`.

## Tests

- `detect.ts` gets direct tests: every branch of the rule, the thresholds, the edge cases the Confluence page names.
- `check.test.ts` mocks the check's `services/` and the shared services it uses, then calls `evaluate()`. Mock `services/google-ads-api` (not the SDK) when the check queries Google Ads.
- Cover the run outcomes: clean success (closes), findings, a failure that throws, and a `partial` result.

## Verifying against real data (read-only)

Before registering, run the check's `listTargets()` and `evaluate()` against real data from a throwaway script in `apps/server/scripts/` (load secrets the way `bootstrap.ts` does). Never call the runner or production job endpoints. Compare the result with the legacy alert's last run or the page's examples, account by account, and explain every difference. Delete the script afterwards.

`pnpm dev` runs checks locally as dry runs: they evaluate and log but never write issues.

## Registering and deploying

1. Add the check to `CHECKS` in `core/registry.ts`. Its `check_definitions` row is created on the next dispatch, enabled, with Slack delivery off.
2. The dispatcher only runs checks the "argos_v2_check_issue_types" sheet marks Live or PR. Check the sheet before expecting runs.
3. Checks run on the `checks-worker` Cloud Run service. A new or changed check reaches production only after the worker image (and the dispatcher, for registry changes) is rebuilt. Runbook: `docs/CLOUD_JOBS_AND_TASKS.md`. The project owner runs deploys.
4. Removing a check: disable it first. The old worker image re-inserts definition rows for everything in its registry, so delete definitions only after the new worker and dispatcher are deployed.

## Checklist

- [ ] Confluence page reviewed (`argos-check-review`); open questions answered by the owner
- [ ] Folder copied from `template/`; definition table copied from the page
- [ ] `listTargets` reads the DB only; scope matches the page
- [ ] `evaluate` throws or sets `partial` when it couldn't fully check; never an empty list instead
- [ ] Shared clients and services used; nothing imported from `jobs`
- [ ] `detect.ts` pure and tested; `check.test.ts` covers success, findings, failure, partial
- [ ] `profile.ts` written and set on the check
- [ ] Verified read-only against real data; differences explained
- [ ] Registered in `core/registry.ts`; sheet status checked
