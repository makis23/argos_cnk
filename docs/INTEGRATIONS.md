# Third-party integrations

How Argos talks to outside APIs (Google Ads, GA4, Search Console, Microsoft Ads, Merchant Center, BigQuery, Slack…). Read this before writing any code that calls one of them.

## The rule

**Every call to an outside API goes through `apps/server/src/services/<provider>-api/`.** That folder is the only place that builds the provider's client, reads its credentials from `env.ts`, and pins its API version. Modules, checks, jobs and Cloud Run jobs import from it; they never build their own client.

- Need an operation the service doesn't have? **Add it to that service**, next to the existing ones. Don't write a private version in your module.
- Never create a second client for a provider that already has a service, even "just for one query".
- Lint warns when `GoogleAdsApi`, `BetaAnalyticsDataClient`, `WebClient` (Slack) or `BigQuery` is imported outside its service. Treat that warning as a stop sign; legacy alerts are the only accepted offenders.
- The API Playground (Dev Tools → API Playground, `modules/dev-tools/test-api-calls/`) is only a screen. Its routes and controllers call the services; no provider code lives there.

## Which function to use

| Provider | Import from | Use |
|---|---|---|
| Google Ads | `services/google-ads-api` | `googleAdsCustomer(customerId)` → a `Customer` for GAQL (`.query`, `.queryStream`). Accepts ids with or without dashes. `googleAdsLoginCustomerId()` for the manager account. Errors: `describeGoogleAdsError`, `asError`, `googleAdsErrorNames` |
| Microsoft Ads | `services/microsoft-ads-api` | REST: one function per operation in `resources.ts` (`getAccount`, `getCampaignsByIds`, `getSharedEntities`…), reports with `runReport` / `runReportCsv`, anything else with `msAdsRequest`. `BingAdsApiService` (same folder) holds the older report helpers. Never SOAP: Microsoft retires it on 2027-01-31 |
| GA4 | `services/ga4-api` | `ga4Client()` → the Data API client (`runReport`…); `ga4Configured()` to check setup first. `reports.ts` (`ga4ApiService`) holds the report builders the reports cache uses |
| Search Console | `services/gsc-api` | `gscRequest('webmasters' \| 'inspection', path, { method, body })`; throws `GscApiError`. `reports.ts` (`gscApiService`) holds search-analytics reads by website |
| Merchant Center | `services/merchant-api` | Merchant API v1: resource functions (`getAccount`, `listProducts`, `getShippingSettings`…), `merchantApiGet` / `merchantApiListAll` for the rest |
| BigQuery | `services/bigquery` | `argosBigQuery()` for Argos' own datasets (argos-31415); `feedStorageBigQuery()` for the Merchant Center exports (feed-storage) |
| Slack | `services/slack-api/client` | `getSlackClient()`. Channel and tag rules: the "Alerts and Slack" section of `CLAUDE.md` |
| SEMrush | `services/semrush-api` | Resource functions (`getDomainOverview`, `listDomainOrganicKeywords`…), `semrushV3Fetch` / `semrushV4Get` for the rest |
| HubSpot, Meta, Confluence, Monday, AWR | `services/<provider>-api/service.ts` | The existing service object (`hubspotApiService`…). These are older service classes moved out of Dev Tools; use them as they are, but don't copy their shape for new code |
| Shopify | `services/shopify-api/version` | Only the API version (`SHOPIFY_API_VERSION`) is shared so far. The Shopify app's routes are parked; ask before changing them |

## Adding an operation to an existing service

1. Find the nearest existing function in the service's `resources.ts` (or its service file) and copy its shape: same transport, same error handling.
2. Reads by default. A write to an outside system (create, update, delete, post) is a deliberate addition: name it for what it changes, and say in your summary which feature calls it. The Microsoft Ads library is read-only today on purpose.
3. Return the provider's data in a typed shape; put shared types in `packages/types`.
4. Verify it read-only against the real API from a throwaway script in `apps/server/scripts/` (load secrets the way `bootstrap.ts` does), then delete the script.

## Adding a new provider

Ask the project owner first: a new provider usually means new secrets and a new dependency.

Then copy the shape of `services/google-ads-api`, `services/merchant-api` or `services/microsoft-ads-api`:

```
apps/server/src/services/<provider>-api/
  client.ts      the only place that reads the provider's env.ts credentials and builds the client;
                 auth / token refresh, timeout, retry on 429 and 5xx, a typed error class,
                 and an exported <PROVIDER>_API_VERSION constant
  resources.ts   one named function per operation (when there are several)
  index.ts       exports what modules may use
```

- Credentials go in the Zod schema in `config/env.ts`; nothing else reads them.
- If a worker image (feed-data-tool worker, checks worker, `cloud-run-jobs`) needs the provider, keep `config/env` out of the files it reaches (see `CLAUDE.md`, Backend).
- Add the SDK's client class to the `@typescript-eslint/no-restricted-imports` rule in `eslint.config.js` and exempt the new service folder, like the existing entries.
- Add the provider to the playground's versions list (`modules/dev-tools/test-api-calls/api-versions/service.ts`), reading the version from the constant, not typing it.
- Add a row to the table above.

## Calling Argos' own API from the client

Not a third-party call, but the same idea: one helper. Use `api` from `@/lib/api` (see `apps/client/CLAUDE.md`), never raw `fetch`.
