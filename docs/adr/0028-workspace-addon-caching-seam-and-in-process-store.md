# ADR 0028: Workspace Addon Caching Seam and In-Process Store

- **Status**: Accepted
- **Date**: 2026-12-01
- **Related Issues**: `#437`, `#440`, `#441`, `#448`, `#449`
- **Related ADRs**: [ADR 0001](0001-hybrid-hexagonal-architecture.md), [ADR 0005](0005-per-request-dependency-injection-for-context.md), [ADR 0012](0012-feature-based-composition-roots.md), [ADR 0015](0015-multi-environment-gcp-isolation-and-least-privilege-iam.md), [ADR 0029](0029-user-id-token-partitioning-for-cached-api-data.md)

## Context

Per-request dependency injection (ADR 0005) rebuilds adapters on every **Workspace Addon** turn, causing redundant Google Workspace API calls and repeated static artifact compilation across warm interactive turns for 40–200 internal users. Meanwhile, roughly 15 ad-hoc caches lack a uniform hexagonal seam, and ADR 0015 requires zero GCP IAM roles on `addon-runtime`.

## Decision

1. **Three-tier caching topology**:
   Keep **Workspace Addon** `action.parameters` strictly for tiny UI routing hints and IDs, and separate caching into three explicit tiers:
   - **`Compiled Artifact Cache`**: Immutable, process-wide cache for container-baked artifacts (**Manifest**, **DocumentSchema**, **DocumentUiSchema**, **SpaceUiSchema**, **DocumentLogSchema**, **DocumentParseSchema**, **LookupOptions** schemas, compiled validators, compiled **DocumentTemplate** artifacts, and JSON Logic evaluation orders); zero TTL, zero eviction, and zero user scoping.
   - **`Request Memo`**: Ephemeral, single-HTTP-request memoization on the ADR 0005 per-request graph for multi-step or derived domain computations and uncached write-path deduplication; stays isolated from `src/infrastructure/cache/` and separate from transport adapters covered by `Live API Cache`.
   - **`Live API Cache`**: Cross-request, TTL-bounded, user-isolated, mutation-invalidatable cache for live Google Workspace API data behind one unified domain-agnostic module in `src/infrastructure/cache/`, where each feature owns its namespace, key structure, TTL, `shouldCache` predicate, and invalidation tags.
2. **Semgrep-enforced driven-port decorator seam (`caching-*.adapter.ts`)**:
   - Place 100% of `Live API Cache` consumers in `src/features/<feature>/adapters/caching-*.adapter.ts` wrapping driven ports. Driven-port decorators were chosen over driving-port wrappers (because domain services make internal `this.*` self-calls), over Google API clients in `src/infrastructure/{drive,sheets,docs,gmail}/` (which remain stateless transport only), and over `domain.ts` and `ports.ts` (which remain free of `src/infrastructure/cache/` imports and `skipCache` parameters).
   - `src/app/` instantiates one process-wide `CacheStore` and per-request `CacheSession` (ADR 0005), wiring read-path decorators while leaving **Document** write handlers and `infra/admin/` CLIs uncached.
   - Enforce this boundary statically via the `live-api-cache-seam` (`ERROR`) rule in `semgrep.yml`, restricting `src/infrastructure/cache/**` imports to `src/features/**/adapters/caching-*.adapter.ts`, `src/app/*.ts`, `src/infrastructure/cache/**`, and tests.
3. **In-process Cloud Run memory only behind `CacheStore`**:
   - Back `CacheStore` with in-process memory bounded by a hard global LRU ceiling (default `128 MiB`, keeping heap clear of peak PDF processing headroom under `maxInstanceRequestConcurrency = 4`) rather than Firestore Standard, Memorystore Redis/Valkey, or GCS.
   - This choice preserves ADR 0015's zero-IAM posture (`addon-runtime` and `ci-deployer` gain zero IAM roles), keeps end-user Google Workspace API data unpersisted at rest in GCP, and delivers ~0 ms warm hits at \$0 backend cost.
   - Accept instance-local invalidation and short-TTL eventual consistency across sibling instances during bursts without a cross-instance invalidation bus. `CacheStore` preserves a clean seam to plug in a shared L2 adapter (such as Firestore Standard) later without modifying feature adapters.
4. **Canonical Vocabulary**:
   - **`Compiled Artifact Cache`**: Immutable, process-wide cache for container-baked schemas, validators, templates, and evaluation orders. _Avoid_: `Layer 1`, `L1`, `Static Cache`.
   - **`Request Memo`**: Ephemeral, single-HTTP-request memoization on the ADR 0005 per-request graph. _Avoid_: `Layer 2`, `L2`, `Per-Request Cache`.
   - **`Live API Cache`**: Cross-request, TTL-bounded, user-isolated, mutation-invalidatable cache for live Google Workspace API data. _Avoid_: `Layer 3`, `L3`, `API Cache`.
   - **`CacheStore`**: Process-wide, domain-agnostic storage backend and LRU/TTL engine in `src/infrastructure/cache/`.
   - **`CacheSession`**: Per-request facade instantiated in `src/app/` that scopes `CacheStore` reads, writes, and tag evictions to the active request.
   - **`caching-*.adapter.ts`**: Driven-port decorator under `src/features/<feature>/adapters/` owning feature-specific namespaces, keys, TTLs, `shouldCache` predicates, and invalidation tags.
   - **`CacheTelemetryLogger`**: Structured cache-observability port emitted from `src/infrastructure/cache/`.

## Consequences

- Multi-instance bursts experience instance-local invalidation and short-TTL eventual consistency across sibling Cloud Run instances.
- Scale-to-zero drops in-process cache state on cold starts (reversible via Pulumi `minInstances` tuning if warm-hit continuity requires it).
- `semgrep.yml` (`live-api-cache-seam`) blocks `src/infrastructure/cache/` imports outside `caching-*.adapter.ts`, `src/app/*.ts`, `src/infrastructure/cache/**`, and tests.
- Plugging in a shared L2 backend later requires implementing only the `CacheStore` boundary, leaving feature adapters untouched.
