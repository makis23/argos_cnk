// apps/server/src/services/shopify-api/version.ts
//
// The Shopify Admin API version every Argos call uses. Shopify supports a version for about a
// year and silently serves the oldest supported one when asked for an older version, so a stale
// pin hides schema changes instead of failing. Measured 10 October 2026: requests for 2025-01
// were served 2025-10. Raise this deliberately, before 2025-10 leaves support.
//
// No config/env import: the feed-data-tool worker image bundles the Shopify client.
export const SHOPIFY_API_VERSION = '2025-10';
