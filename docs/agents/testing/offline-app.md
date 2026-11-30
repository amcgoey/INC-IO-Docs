# Offline App & Integration Testing

Covers fast, deterministic unit, integration, contract validation, and offline E2E suites configured in `vitest.config.mts` (which isolates `test/live/`, `test/infra/`, and `test/infra-workflow.test.ts` so local `.env` credentials remain inert and workers make zero live network calls).

## Placement

- `src/**/*.test.ts` and `infra/admin/**/*.test.ts`: co-located unit tests mocking driven ports.
- `test/*.test.ts` (other than `test/infra-workflow.test.ts`), `test/e2e/`, `test/validation/`: cross-feature integration, offline E2E, and contract validation suites testing real adapters against `nock` or `MultiSpreadsheetSim`.

## Commands

- **During development**: run `npm run typecheck`, `npm run lint`, and targeted offline test files (`npx vitest run <path>`).
- **App-only completion**: run `npm test` (runs `offlineAppProjectConfig`).
- **Full offline CI gate**: run `npm run test:all` (uses `vitest.all.config.mts` to run `infra` and `app` in one process pool, followed by `infra/pulumi/` suites).

## Seam & Isolation Rules

- **Offline seam coverage**: cover combinatorial matrices, edge cases, `DocumentSpaceType` logic, and error mapping in offline seam tests (`nock` and `MultiSpreadsheetSim`).
- **File-level parallelism vs. intra-file state**: split large `nock` or fake-timer integration suites across separate files for safe cross-file worker parallelism. Run tests sequentially inside any file that mutates global `nock` interceptors or fake timers (avoid `it.concurrent` there).
- **Teardown & fixtures**: restore `vi.useRealTimers()` in teardown, and cache `PDFDocument` fixture bytes at module scope.
- **`nock` v15 reply callbacks**: use `test/utils/nock-reply-helper.ts` (`replyWithUri`, `replyWithJsonBody`, `replyWithRawBody`) for dynamic `.reply(status, fn)` callbacks. Do not write raw `(uri, body)` or 2-argument `.reply()` callbacks: `nock` v15 passes a single Web `Request` object, treats 2-argument callbacks (`fn.length === 2`) as `util.promisify` node-style callbacks, and triggers `TS7006` on untyped parameters.
