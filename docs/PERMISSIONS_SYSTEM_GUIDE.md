# Argos permissions

How Argos decides who can sign in, what they can open, and which clients' data they see. The server enforces all of it; the client only uses it to decide what to show.

## Three questions, three layers

| Question | Where it lives | Code |
|---|---|---|
| Who can sign in? | `user.status`, `user.user_type`, `user.access_expires_at` | `modules/admin/access/signInPolicy.ts`, `services/authService.ts`, `config/passport.ts` |
| What can they open? | permission keys: roles (`access_role*`, `user_access_role`) plus direct grants (`user_permission`) | `modules/admin/access/permissionStore.ts`, `packages/types/src/access/catalogue.ts` |
| Which clients' data? | `user.all_clients`, `user_client` | `modules/admin/access/clientScope.ts`, `requireClientScope` |

Admins manage all three in **Admin → Permission Manager** (People, Roles, History). Its API is `/api/admin/access/*`.

## Users

- **Staff** (`user_type = 'internal'`): anyone whose Google email is on an internal domain (`ALLOWED_EMAIL_DOMAINS`) joins automatically on first sign-in, with the defaults in `config/domainPermissions.ts`. Staff see every client (`all_clients = 1`).
- **Client users** (`user_type = 'external'`): must be invited (Permission Manager → Invite) for their exact email. They see only the clients in `user_client` and can only hold keys marked `externalSafe`.
- **Status**: `invited` (never signed in), `active`, `disabled`. Status and expiry are checked on **every request** (`passport.deserializeUser`), so disabling someone or reaching their end date signs them out on their next click. Disabling also deletes their sessions.
- Nobody can change their own access; another admin has to.

## Permission keys

- **Module keys**: `<module slug>.access` and `<module slug>.admin`, one pair per row in the `module` table. They replace the old `module_user_rel` flags one-to-one. `checkModulePermission(slug, 'access' | 'admin')` checks them.
- **Catalogue keys**: `<module>.<feature>.<action>` (e.g. `reports.store-summary.view`), listed in `packages/types/src/access/catalogue.ts`. Each one has:
  - `impliedBy`: the module key that also grants it, so staff with `reports.access` keep everything;
  - `externalSafe`: whether client users may hold it. Only mark a key safe when **every** route behind it runs `requireClientScope`.
- A user's keys = their roles' keys + their direct grants. For client users, anything not external-safe is ignored when keys are read, and refused when granted.

## Guarding a server route

```ts
// Module-wide (staff only in practice: client users never hold module keys)
router.get('/thing', checkModulePermission('sem', 'access'), handler);

// A catalogue key (any of several), plus the client check for client-facing data
router.post('/report', requirePermission('reports.store-summary.view'), requireClientScope, handler);

// Any signed-in staff member / any signed-in user including clients
router.get('/x', requireAuth, handler);
router.get('/me', requireAnyAccount, handler); // only for routes with no client data
```

- `requireClientScope` reads every `clientId` / `websiteId` (and `client_id` / `website_id`) in the path, query and body; each must belong to an allowed client, and at least one must be present.
- `routePolicy.test.ts` fails if a route declares no guard, or if a route a client user could reach skips `requireClientScope` (unless it is listed in `EXTERNAL_WITHOUT_CLIENT_DATA` with a reason).

## Adding a screen client users can use

1. Add the screen's key(s) to `catalogue.ts` (`externalSafe: true` for viewing, a separate staff-only key for admin actions).
2. Guard each of its routes with `requirePermission(key)` and `requireClientScope`. Run `pnpm --filter @argos/server test`.
3. Set `permission: '<key>'` on the feature in the module's `module.tsx`; the sidebar and route guard (`usePermissions().canOpenFeature`) then open it for people holding just that key.
4. Make sure the screen's pickers use the shared selectors: `/api/shared/filters/clients` already returns only the user's clients.
5. In Permission Manager, add the key to a role marked "Can be given to client users", and give that role to the client user.

## Client side

```ts
const { hasAccess, hasAdmin, hasPermission, canOpenModule, canOpenFeature } = usePermissions();
hasPermission('reports.data.refresh'); // a catalogue key (or the module key implying it)
```

## History and alerts

Every change (invites, status, expiry, sign-outs, grants, roles, clients) is written to `access_change_log` in the same transaction as the change. The Permission Manager's History tab and the permission change digest (`jobs/alerts/permission-change-digest`) read it.
