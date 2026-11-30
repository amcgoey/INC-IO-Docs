# ADR 0027: Unified Parallel Lint Gate and Knip Quality Control

- **Status**: Accepted
- **Date**: 2026-11-30
- **Related Issues**: `#421`, `#427`
- **Related ADRs**: [ADR 0001](0001-hybrid-hexagonal-architecture.md), [ADR 0012](0012-feature-based-composition-roots.md), [ADR 0025](0025-test-tier-isolation-live-tracer-bullets-and-retry-seams.md), [ADR 0026](0026-admin-cli-zone-and-workspace-plugin-precedent.md) (supersedes ADR 0026's flat `knip.ts` layout while preserving `infra/admin/` isolation)

## Context

Static analysis in `INC-IO-Docs` checked intra-file hygiene (ESLint), Hexagonal dependency direction (Semgrep), and type soundness (TypeScript), but left cross-module dead files, unused barrel modules, bypassed re-exports, duplicate schema aliases, unreferenced exported types, and unlisted transitive dependencies unchecked. Knip (`knip@6.44.0`) was installed and referenced in `CODING_STANDARDS.md` and ADR 0026, yet remained excluded from CI because:

- `ignoreExportsUsedInFile: false` flagged hundreds of intra-file TypeBox sub-schema exports (`*Schema`).
- `knip.ts` lacked Cloud Run production markers (`src/app/server.ts!` and `src/**/*.ts!`), causing `--production` to analyze zero source files and report all runtime dependencies as unused.
- Standalone scripts (`infra/*.ts`) and the independent Pulumi package (`infra/pulumi/`) were omitted from Knip's module graph.

## Decision

1. **Unified parallel lint gate (`infra/lint.ts`)**:
   - Run ESLint, Semgrep, and a sequential two-pass Knip lane concurrently behind `npm run lint` (and expose the same two-pass Knip helper via `npm run knip`), buffering per-tool output to avoid interleaving and spawning Node tools directly (`process.execPath`, `shell: false`) for Windows/Linux portability.
   - Run Knip Pass 1 (full-repository default check) and Pass 2 (Cloud Run `--production --workspace .` structural check) sequentially without short-circuiting so `--cache` disk writes never race and CI (`GITHUB_ACTIONS === 'true'`) receives uncached column-0 `::error` annotations.
2. **Intra-file export allowance (`ignoreExportsUsedInFile: true`)**:
   - Enable `ignoreExportsUsedInFile: true` globally so TypeBox sub-schema building blocks composed within the same file do not create export churn, while keeping `rules.types` as an error to enforce external companion-type discipline (`Static<typeof *Schema>`).
   - Trade-off: locally called internal helper functions are no longer flagged automatically by Knip and remain a module-design convention in `CODING_STANDARDS.md`.
3. **Structural-only blocking Pass 2 vs. advisory `knip:audit`**:
   - Scope blocking Pass 2 to structural Cloud Run container parity (`--production --workspace . --include files,dependencies,unlisted,unresolved,binaries`), mirroring `tsconfig.build.json` and `.dockerignore` without blocking feature work on existing unit-test-only runtime exports.
   - Provide `npm run knip:audit` (`--cycles` and `--production --strict --workspace .` with `--no-exit-code`) as a non-blocking architectural hygiene seam.
4. **Multi-workspace `knip.ts` layout (superseding ADR 0026's flat `knip.ts`)**:
   - Convert `knip.ts` to Knip v6 `workspaces` covering `.` (`includeEntryExports: true`, `src/app/server.ts!` + `src/**/*.ts!` + `!src/**/*.test.ts!` for production, and `infra/admin/*/src/app/cli.ts`, `infra/*.ts`, `test/**/*.ts` in default mode) and `infra/pulumi` (`project: ['**/*.ts!', '!**/*.test.ts!']`, `includeEntryExports: false` so Pulumi stack outputs are not flagged, relying on `infra/pulumi/package.json#main`).
   - Enable `treatConfigHintsAsErrors: true` so stale ignores, tags, or redundant entrypoints fail loudly.
5. **Exclude Knip from staged-file pre-commit hooks (`lint-staged`)**:
   - Keep Knip out of `lint-staged` because cross-module dead-code and dependency analysis requires the full repository graph.

## Consequences

- `npm run lint` and CI enforce cross-module dead-code, duplicate-contract, and manifest-dependency hygiene alongside ESLint and Semgrep with minimal added wall-clock latency.
- `infra/admin/<tool>/` CLIs and `infra/pulumi/` are audited in default mode without polluting the Cloud Run production container seam.
- Contributors and shared worktrees must install both root and `infra/pulumi` dependencies before running `npm run lint` or `npm run knip`.
