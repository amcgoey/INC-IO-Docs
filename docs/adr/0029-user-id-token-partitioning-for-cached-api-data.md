# ADR 0029: User ID Token Partitioning for Cached API Data

- **Status**: Accepted
- **Date**: 2026-12-01
- **Related Issues**: `#437`, `#442`, `#448`, `#449`
- **Related ADRs**: [ADR 0005](0005-per-request-dependency-injection-for-context.md), [ADR 0015](0015-multi-environment-gcp-isolation-and-least-privilege-iam.md), [ADR 0028](0028-workspace-addon-caching-seam-and-in-process-store.md)

## Context

All **Workspace Addon** Google API calls use 100% end-user OAuth (ADR 0015). Caching live Google Workspace API data across requests (ADR 0028) risks cross-user ACL leakage if keyed unsafely. The HTTP `Authorization: Bearer` header carries `SYSTEM_ID_TOKEN` (a shared Google service agent identity) rather than the end user, and `userOAuthToken` rotates across requests.

## Decision

1. **Separate `authorizationEventObject.userIdToken` verification**:
   - Keep HTTP `Authorization: Bearer` (`SYSTEM_ID_TOKEN`, route-varying `aud`) verification separate from `authorizationEventObject.userIdToken` verification at the HTTP boundary (`src/infrastructure/workspace-addon/api.ts`), pinned to `WORKSPACE_ADDON_OAUTH_CLIENT_ID`.
   - Fail fast at startup in production (`SKIP_JWT_VERIFICATION !== 'true'`) when `WORKSPACE_ADDON_OAUTH_CLIENT_ID` is unset; return HTTP `401 Unauthorized` when `userIdToken` fails verification (bad signature, expired, wrong `aud`, or missing `sub`).
   - When `userIdToken` is absent (such as pre-OAuth-consent triggers), set `principalKey = undefined` so `CacheSession` runs in pass-through (cache-disabled) mode rather than falling back to `userOAuthToken`, `email`, or a shared `"anonymous"` key.
2. **100% `user:<payload.sub>` partitioning with zero cross-user sharing exemptions**:
   - Partition 100% of `Live API Cache` entries by `user:<payload.sub>` (the immutable Google subject ID, instead of rotating `userOAuthToken` or mutable `email`), covering Shared Drive lists, **DocumentSpace** folder listings, **DocumentLog** discovery and `_Config` option tables, **SourceParser** reads, and Gmail data. Any future cross-user sharing exemption requires an explicit security review and ADR.
   - Enforce isolation structurally via ADR 0005: the HTTP boundary attaches only `principalKey` (omitting raw `userIdToken`) to `WorkspaceExecutionContext`, `src/app/` constructs per-request `CacheSession`, and `CacheSession` prepends `principalKey` to every read and write key inside `src/infrastructure/cache/`, keeping `domain.ts`, `ports.ts`, and Google API clients free of user identity.
3. **Hard 15-minute maximum TTL ceiling**:
   - Accept bounded staleness between Drive, Sheets, or Gmail OAuth/ACL revocation and cache expiry without live ACL re-checks, enforced by a hard 15-minute max TTL ceiling in `src/infrastructure/cache/` (paired with manual read-bypass on `Refresh` / `Start Over`).
4. **Instance-wide shared-resource tag eviction**:
   - While reads and writes stay strictly `principalKey`-partitioned, shared-resource mutation tags (such as `space:<spaceId>` and `log:<logId>`) evict matching entries across all users on the same Cloud Run instance. Eviction forces a fresh end-user OAuth read on the next turn, eliminating cross-user staleness for teammates on the same instance with zero cross-user data exposure.
5. **Canonical Vocabulary**:
   - **`principalKey`**: Verified, immutable per-user cache partition identity (`user:<payload.sub>` from verified `userIdToken`, `undefined` for pass-through mode when `userIdToken` is absent, or a deterministic dev key only when `SKIP_JWT_VERIFICATION=true`). _Avoid_: `userKey`, `cacheUserId`, `oauthTokenHash`, `anonymous`.

## Consequences

- Zero cross-user ACL leakage across cached Google Workspace API data.
- Modest per-user memory duplication remains within the `128 MiB` `CacheStore` ceiling (ADR 0028) for 40–200 internal users.
- OAuth or ACL revocation carries up to a 15-minute staleness window on cached entries.
- Deployed environments require `WORKSPACE_ADDON_OAUTH_CLIENT_ID` configured for startup and token verification.
