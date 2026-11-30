# ADR 0026: Admin CLI Zone (`infra/admin/`) and Workspace Plugin Precedent

- **Status**: Accepted
- **Date**: 2026-11-27
- **Related Issues**: `#392`, `#394`
- **Related ADRs**: [ADR 0001](0001-hybrid-hexagonal-architecture.md), [ADR 0012](0012-feature-based-composition-roots.md), [ADR 0025](0025-test-tier-isolation-live-tracer-bullets-and-retry-seams.md)

## Context

Operational tooling around the `Workspace Addon` spans two incompatible kinds of work: standalone cloud provisioning/branding scripts with zero application domain coupling, and domain-coupled admin utilities (such as Google Workspace audit, sync, or backfill CLIs) that model `DocumentType` / `DocumentSpace` / `DocumentLog` concepts and pair with human-in-the-loop AI workflows.

Placing domain-coupled admin CLIs inside core `src/` risks bundling operational code into the Cloud Run `Workspace Addon` container image, while placing them in an unguarded `infra/` bucket exempt from Semgrep, Vitest, and Knip lets business logic devolve into untyped scripts with monolithic wiring and dead exports.

## Decision

Establish a three-way split across `infra/` and `.agents/`, backed by build, container, static-analysis, test, and dead-code boundaries:

### 1. Three-Way Partition

1. **Pure GCP/CI/branding scripts (`infra/*.ts`, `infra/*.ps1`, `infra/pulumi/`)**:
   - Standalone infrastructure-as-code, deployment readiness, verification, and branding scripts with zero core domain coupling.
   - `infra/pulumi/` stays exempt from `hex-infrastructure-injection` and `unit-test-colocation` in `semgrep.yml`.
2. **Domain-coupled Hexagonal admin CLIs (`infra/admin/<tool>/`)**:
   - App-specific operational CLIs structured with the same hybrid Hexagonal Architecture ([ADR 0001](0001-hybrid-hexagonal-architecture.md)) and per-feature composition roots ([ADR 0012](0012-feature-based-composition-roots.md)) as `src/`:
     - `infra/admin/<tool>/src/features/**/{domain.ts,ports.ts,adapters/}`
     - `infra/admin/<tool>/src/infrastructure/`
     - `infra/admin/<tool>/src/app/cli.ts` + per-feature `*.wiring.ts` composition roots (keeping `cli.ts` free of direct adapter imports)
   - Each tool carries a co-located glossary at `infra/admin/<tool>/CONTEXT.md` defining tool-specific domain terms alongside the root `CONTEXT.md`.
3. **Auto-discovered workspace plugin bundles (`.agents/`)**:
   - Skills (`SKILL.md`) paired with progressive-disclosure `references/` for human-in-the-loop AI workflows driving `infra/admin/` CLIs.
   - Keep instructions layered: `SKILL.md` holds workflow steps and context pointers; detailed schemas, flags, and edge cases stay in `references/`.

### 2. Production Isolation & Tooling Enforcement

- **Production build & container isolation**:
  - `tsconfig.build.json` includes only `src/**/*.ts`, excluding `infra/` and `.agents/` from compiled Cloud Run artifacts.
  - `.dockerignore` excludes `infra` and `.agents`, keeping admin CLIs and workspace plugins out of the `Workspace Addon` container image.
- **Static architecture enforcement (`semgrep.yml`)**:
  - `hex-infrastructure-injection` and `unit-test-colocation` narrow their infra exclusions from `**/infra/**` to `**/infra/pulumi/**` so `infra/admin/` follows the same injection and unit-test co-location rules as `src/`.
  - `hex-domain-purity` explicitly includes `/infra/admin/*/src/features/**/domain.ts` and `/infra/admin/*/src/features/**/ports.ts`.
  - `hex-infrastructure-purity` covers `**/src/infrastructure/**` (enforcing `src/infrastructure/` purity inside `infra/admin/<tool>/`).
  - `no-monolithic-wiring` includes `**/src/app/cli.ts` alongside `index.ts`, `main.ts`, `server.ts`, `bootstrap.ts`, and `app.ts` so CLI entrypoints delegate adapter wiring to `*.wiring.ts`.
  - `no-infra-imports-in-src` restricts `/src/**` from importing any module matching `(^|/)infra(/|$)` (including `infra/admin/`).
- **Offline test inclusion (`vitest.config.mts`)**:
  - `offlineAppProjectConfig` includes `infra/admin/**/*.test.ts`, running co-located admin CLI unit tests in both `npm test` and `npm run test:all` ([ADR 0025](0025-test-tier-isolation-live-tracer-bullets-and-retry-seams.md)) while keeping `test/infra/` and `infra/pulumi/` isolated in `test:infra`.
- **Dead-code & entrypoint tracking (`knip.ts`)**:
  - `entry` tracks `infra/admin/*/src/app/cli.ts`, `project` tracks `infra/admin/*/src/**/*.ts`, and `vitest.entry` tracks `infra/admin/**/*.test.ts`. *(Superseded in part by [ADR 0027](0027-unified-parallel-lint-gate-and-knip-quality-control.md), which converts `knip.ts` to a multi-workspace layout while preserving `infra/admin/` isolation.)*

## Consequences

- **Zero production blast radius**: The Cloud Run `Workspace Addon` image builds strictly from `src/` (`tsconfig.build.json`) with `infra` and `.agents` excluded by `.dockerignore`, and `no-infra-imports-in-src` blocks accidental runtime imports from `infra/admin/`.
- **Uniform architectural rigor**: Admin CLIs share the repository's Hexagonal purity, modular `*.wiring.ts` composition roots, Vitest offline coverage, and Knip dead-code checks rather than becoming unguarded scripts.
- **Scoped domain vocabulary & progressive disclosure**: Each `infra/admin/<tool>/CONTEXT.md` anchors tool-specific terminology for agents, while `.agents/` skills keep always-loaded context lean via `SKILL.md` + `references/`.
