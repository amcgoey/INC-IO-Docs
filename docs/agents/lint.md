# Static Analysis & Linting

Unified static analysis runs ESLint, Semgrep, and two-pass Knip behind `npm run lint` (`infra/lint.ts`). See [ADR 0027](../adr/0027-unified-parallel-lint-gate-and-knip-quality-control.md) for architectural rationale and [`CODING_STANDARDS.md`](../../CODING_STANDARDS.md) for module-interface rules.

## Prerequisite: Root & Pulumi Dependencies

Root Knip analyzes `.`, `infra/pulumi`, and `picker`. In a fresh clone or `Workspace: "share"` worktree, install all manifests before running `npm run lint` or `npm run knip`:

```bash
npm install && npm --prefix infra/pulumi install && npm --prefix picker install
```

## Parallel `lint` Seam (Local vs. CI)

`npm run lint` launches three concurrent lanes with buffered, non-interleaved output (`[eslint]`, `[semgrep]`, `[knip:pass1]`, `[knip:pass2]`):

1. **ESLint** (`npm run lint:eslint` to isolate): intra-file JS/TS hygiene (`eslint.config.mjs`).
2. **Semgrep** (`npm run lint:semgrep` to isolate): Hexagonal dependency direction and security rules (`semgrep.yml`).
3. **Two-pass Knip** (`npm run knip` to isolate): runs Pass 1 and Pass 2 sequentially without short-circuiting so cache writes never race:
   - **`knip:pass1` (Full-Repository Default)**: checks `.` and `infra/pulumi` for dead files, exports, exported types, duplicate exports, unlisted/unused dependencies, and stale config hints (`treatConfigHintsAsErrors: true`).
   - **`knip:pass2` (Cloud Run Production Parity)**: runs `--production --workspace . --include files,dependencies,unlisted,unresolved,binaries` against `src/app/server.ts!` and `src/**/*.ts!` (`!src/**/*.test.ts!`), mirroring `tsconfig.build.json` and `.dockerignore`.

**Local vs. CI behavior** (`GITHUB_ACTIONS === 'true'`):
- **Local**: passes `--cache` and uses Knip's default `symbols` reporter so configuration-hint errors always print diagnostics (avoid `--reporter compact`, which omits config and tag hints).
- **CI**: runs uncached with `--reporter github-actions` and unprefixed column-0 `::error` stdout lines for PR diff annotations.

Knip is excluded from staged-file pre-commit hooks (`lint-staged`) because cross-module analysis requires the full repository graph.

## Knip Troubleshooting & Cache Caveats

Trace why a symbol or file is flagged or retained using uncached targeted runs:

```bash
npx knip --no-cache --trace-export <SymbolName>
npx knip --no-cache --trace-file <relative/path.ts>
```

**Cache invalidation rules**: Knip's `--cache` keys only on `(name, isProduction, knipVersion)` and file `mtime`/`size`. Always pass `--no-cache` when:
- Editing `knip.ts` or `tsconfig*.json`.
- Running `--strict` or `knip:audit`-style checks.
- Targeting a single workspace (`-W <workspace>`), which reconciles and drops unvisited root cache entries.
- Running multiple Knip invocations in parallel (avoid concurrent `--cache` processes).

## Advisory Architectural Audit (`npm run knip:audit`)

`npm run knip:audit` runs two non-blocking checks sequentially (`--no-exit-code` on both):

- **`knip:audit:cycles`** (`--cycles`): reports circular import chains. Emits empty stdout in non-TTY when zero cycles exist.
- **`knip:audit:production-strict`** (`--production --strict --workspace .`): surfaces type-only runtime dependencies (such as `@fastify/type-provider-typebox` in `src/infrastructure/http/index.ts`) and `src/app/` exports consumed by `infra/admin/` or tests.

## Seam Tagging (`/** @internal */`) & `knip:fix`

- **Seam-first tests**: prefer testing through public module seams; add `/** @internal */` only to intentional internal test seams that cannot be exercised at a higher seam.
- **Auto-fix scope**: `npm run knip:fix` runs `knip --fix --fix-type dependencies,exports,types`. Never pass `--allow-remove-files` autonomously, and always run `npm run typecheck` and `npm test` (or `npm run test:all`) after any auto-fix.

## Entrypoints & `infra/*.ts` Constraints

- **Admin CLIs (`infra/admin/<tool>/`)**: `cli.ts` (`infra/admin/*/src/app/cli.ts`), sources (`infra/admin/*/src/**/*.ts`), and co-located tests (`infra/admin/**/*.test.ts`) are auto-discovered by `knip.ts` and `vitest.config.mts`.
- **Pulumi (`infra/pulumi/`)**: uses `infra/pulumi/package.json#main` (`index.ts`) with `includeEntryExports: false` (preventing false positives on Pulumi CLI stack outputs) and `project: ['**/*.ts!', '!**/*.test.ts!']`. Avoid declaring a redundant `entry` in `knip.ts`, which fails `treatConfigHintsAsErrors: true` with `entry-redundant`.
- **Standalone `infra/*.ts` scripts**:
  - `semgrep.yml` `hex-infrastructure-injection` applies to `infra/*.ts`: avoid importing any specifier matching `.*infrastructure.*`.
  - `semgrep.yml` `unit-test-colocation` requires unit tests for `infra/*.ts` to live under `test/validation/` or `test/infra/`, not beside `infra/*.ts`.
  - `semgrep.yml` `hardcoded-secrets` flags secret-like constant names (`api_key`, `token`, `secret`, `password`).
  - `tsconfig.json` enables `exactOptionalPropertyTypes: true`: include `| undefined` on optional adapter fields.
