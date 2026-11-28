# Coding Standards & Repository Structure

This project follows **Hexagonal Architecture** (Ports and Adapters).
Enforce the following rules when creating or modifying code:

## Directory Structure
The structure balances **Locality** (feature-first) with **Leverage** (shared, domain-agnostic infrastructure deep modules):

- `.agents/`: Agent configuration, behavior overrides, and workspace plugin bundles — auto-discovered skills (`SKILL.md`) paired with progressive-disclosure `references/` for human-in-the-loop AI workflows over `infra/admin/` CLIs.
- `assets/`: Static assets like images and branding materials.
- `docs/`: Project documentation, architectural decision records (ADRs), and agent-specific guidelines (`docs/agents/`).
- `infra/`: Partitioned between standalone infrastructure and domain-coupled admin CLIs ([ADR 0026](docs/adr/0026-admin-cli-zone-and-workspace-plugin-precedent.md)):
  - `infra/*.ts`, `infra/*.ps1`, `infra/pulumi/`: Pure GCP/CI/branding scripts and IaC with no core domain coupling.
  - `infra/admin/<tool>/`: Domain-coupled Hexagonal TypeScript admin CLIs (`src/features/**/domain.ts`, `ports.ts`, `adapters/`, `src/infrastructure/`, `src/app/cli.ts` + per-feature `*.wiring.ts`) with a co-located `CONTEXT.md` glossary (`infra/admin/<tool>/CONTEXT.md`).
- `lessons/`: Learning materials, tutorials, or guides.
- `scratch/`: Temporary workspace. Agents should write all temporary files (ticket drafts, subagent exchanges, etc.) here.
- `src/features/`: Contains self-contained feature slices (e.g. `document/`).
  - `.../domain.ts`: Core business logic models. **No external dependencies** (except `Typebox` which acts as a language extension).
  - `.../ports.ts`: Interfaces defining the feature's explicit seams (driving and driven).
  - `.../adapters/`: Implementations that bridge the feature's ports to the outside world or infrastructure.
- `src/infrastructure/`: Pure, domain-agnostic heavy lifters (e.g., `drive/`, `workspace-addon/`, `http/`). These must **never** import from `features/`.
- `src/app/`: The wiring layer. This is the only place where infrastructure modules are injected into feature adapters.
  - **Modular Wiring**: Do not wire feature dependencies in a monolithic `index.ts` or use a global DI framework. You must create per-feature composition roots (e.g., `src/app/document.wiring.ts`). 
  - The main entrypoint simply boots infrastructure and passes it into these feature factories, containing the blast radius of structural refactors to isolated files.
- `test/`: Cross-feature integration, offline E2E, contract validation, infrastructure (`test/infra/`, `test/infra-workflow.test.ts`), and live Google (`test/live/`) suites. Unit tests live alongside their subjects in `src/**/*.test.ts`.

## Rules
1. **Dependency Inversion**: Domain and Ports must never import from Adapters. Adapters depend on Ports.
2. **Type-Safety & Schema Location**: Use `Typebox` for JSON schema validation and TypeScript type inference. Schemas must be strictly isolated between features and infrastructure.
   - **Feature Schemas**: Must dictate their own data contracts.
     - *`domain.ts`*: Use for core domain concepts (e.g., `User`, `Document`) shared across multiple adapters or domain services within the feature.
     - *`ports.ts`*: Use for Data Transfer Objects (DTOs) strictly tied to a specific port interface (e.g., a pure read model) that carry no domain invariants.
   - **Infrastructure Schemas**: Infrastructure modules must define their own local Typebox schemas to validate external boundaries (e.g., API payloads, raw config files). They must **never** import feature schemas.
   - **Wiring**: `src/app/` is responsible for mapping the validated infrastructure schemas into the feature's schemas.
3. **Testing**: Follow the four-tier layout, seam placement, and concurrency rules in [Testing](#testing) and [ADR 0025](docs/adr/0025-test-tier-isolation-live-tracer-bullets-and-retry-seams.md).
4. **Verification**: A change is not complete until `npm run typecheck` and `npm run lint` pass cleanly.
5. **Read Patterns (Fast-Track vs Guarded):** Route reads based on their need for business logic.
   - **Fast-Track Read**: Route pure data queries directly from a driving adapter to a driven port. Bypass the domain core entirely to keep `domain.ts` strictly focused on business invariants.
     - *Use when*: The query is a direct data extraction requiring no business logic.
     - *Mechanics*: Define the required port interface in `ports.ts` (returning `Typebox` schemas/types, never infrastructure entities). Inject the port directly into the adapter. Wire it in `src/app/`.
     - *Switch to Guarded when*: A new requirement introduces business-level authorization, data masking, or invariant-based calculations.
   - **Guarded Read**: Route queries through `domain.ts` to enforce business rules before returning data.
     - *Use when*: The read must enforce domain invariants, compute derived fields, or apply role-based data masking.
     - *Switch to Fast-Track when*: The domain method degrades into a pure pass-through that solely returns the port's output without applying logic.
6. **CQRS Orchestration Boundaries:** Command modules (e.g., UI Process Manager) must remain decoupled from Read modules (e.g., Schema Driven UI).
   - **Intent Payloads**: Command modules must strictly act as command handlers, evaluating state and returning validated domain intent payloads (e.g., `UiProcessResultSchema` specifying a render request or notification intent) rather than directly invoking a Read module or returning rendered infrastructure-specific views.
   - **Application Layer Coordination**: A higher-level coordinator/request wrapper in the application wiring layer (`src/app/`) intercepts the intent payload. If the intent is a render request, the coordinator dispatches a Query to the Read module and handles infrastructure translation.
   - **Infrastructure Context Isolation**: Request-scoped infrastructure context (such as HTTP routing URL bases) must never leak into feature/domain ports. The application wiring layer binds request-scoped infrastructure context into the infrastructure views during translation.
7. **Dependency Injection Lifecycles:** Keep domain method signatures pure of execution context and authentication tokens. The Composition Root (`src/app/`) must inject these into adapters via constructors. Choose the DI lifecycle (Per-Request vs Singleton) based on the delivery mechanism's statefulness (see [ADR 0005: Per-Request Dependency Injection](docs/adr/0005-per-request-dependency-injection-for-context.md) for lifecycle criteria).
8. **Admin CLI & Workspace Plugin Isolation:** Keep `infra/admin/<tool>/` CLIs and `.agents/` plugin bundles strictly outside the Cloud Run `Workspace Addon` production build and container image, while holding `infra/admin/` to the same Hexagonal rules as `src/` ([ADR 0026](docs/adr/0026-admin-cli-zone-and-workspace-plugin-precedent.md)):
   - **Production boundary**: `tsconfig.build.json` compiles only `src/**/*.ts`, and `.dockerignore` excludes `infra` and `.agents`. Keep core `src/` free of `infra/` imports (enforced by `no-infra-imports-in-src` in `semgrep.yml`).
   - **Semgrep enforcement**: `semgrep.yml` narrows `hex-infrastructure-injection` and `unit-test-colocation` exclusions to `**/infra/pulumi/**` and enforces `hex-domain-purity`, `hex-infrastructure-injection`, `hex-infrastructure-purity`, and `no-monolithic-wiring` (including `**/src/app/cli.ts`) across `infra/admin/`.
   - **Test & dead-code coverage**: `vitest.config.mts` includes `infra/admin/**/*.test.ts` in `offlineAppProjectConfig` (`npm test` and `npm run test:all`), and `knip.ts` tracks `infra/admin/*/src/app/cli.ts` (`entry`), `infra/admin/*/src/**/*.ts` (`project`), and `infra/admin/**/*.test.ts` (`vitest.entry`).

## Testing

Use `Vitest` across four isolated test tiers (see `package.json` for script definitions and [ADR 0025](docs/adr/0025-test-tier-isolation-live-tracer-bullets-and-retry-seams.md) for rationale):

- **Tiers & Runner Isolation**:
  - **Offline App & Integration (`test`)**: Fast, deterministic unit (including `infra/admin/**/*.test.ts`), integration, contract validation, and offline E2E suites configured in `vitest.config.mts` (isolating `test/live/`, `test/infra/`, and `test/infra-workflow.test.ts` so local `.env` credentials remain inert and workers make zero live network calls).
  - **Infrastructure (`test:infra`)**: Bootstrap script (`test/infra/`) and infrastructure workflow (`test/infra-workflow.test.ts`) suites configured in `vitest.infra.config.mts`, plus Pulumi (`infra/pulumi/`) suites.
  - **Full Offline CI Gate (`test:all`)**: Unified Vitest projects configuration (`vitest.all.config.mts`) running the `infra` and `app` projects in one Vitest process pool (scheduling `infra` first to overlap with `app`), followed by Pulumi (`infra/pulumi/`) suites.
  - **Sequential Live Google API (`test:live`, `test:live:<scope>`)**: Opt-in sequential suites targeting real Google Workspace APIs through `LiveTestHarness`.
- **Directory Placement**:
  - `src/**/*.test.ts` and `infra/admin/**/*.test.ts`: Co-located unit tests mocking driven ports.
  - `test/*.test.ts` (other than `test/infra-workflow.test.ts`), `test/e2e/`, `test/validation/`: Cross-feature integration, offline E2E, and contract validation suites testing real adapters against `nock` or `MultiSpreadsheetSim`.
  - `test/infra/` and `test/infra-workflow.test.ts`: Infrastructure bootstrap and workflow suites (alongside `infra/pulumi/` for Pulumi unit tests).
  - `test/live/*.live.test.ts`: Live Google tracer-bullet suites.
- **Live Tracer Bullets vs. Offline Seams**:
  - Cover combinatorial matrices, edge cases, `DocumentSpaceType` logic, and error mapping in offline seam tests (`nock` and `MultiSpreadsheetSim`).
  - Keep `test/live/*.live.test.ts` focused on minimal real-API contract tracer bullets via `LiveTestHarness` within a `<= 50` Google Sheets read budget per suite (respecting the `60 ReadRequestsPerMinutePerUser` quota), using pre-seeded `INC` contacts on non-writeback `DocumentLog` checks and isolating `_Config`-mutating tests onto dedicated copies.
- **Concurrency & Fixture Isolation**:
  - Split large `nock` or fake-timer integration suites across separate files for safe cross-file worker parallelism.
  - Run tests sequentially inside any file that mutates global `nock` interceptors or fake timers (avoid `it.concurrent` there), restore `vi.useRealTimers()` in teardown, and cache `PDFDocument` fixture bytes at module scope.
  - Use bounded `it.concurrent` with per-test local shims cleaned up in `try/finally` blocks for CLI-spawning bootstrap tests in `test/infra/`.
