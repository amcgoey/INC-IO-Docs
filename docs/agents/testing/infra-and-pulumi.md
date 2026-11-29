# Infrastructure & Pulumi Testing

Covers bootstrap script tests (`test/infra/`), infrastructure workflow tests (`test/infra-workflow.test.ts`), and Pulumi IaC unit suites (`infra/pulumi/`).

## Commands

- **Infra + workflow suites**: run `npm run test:infra` (configured in `vitest.infra.config.mts`, plus Pulumi suites).
- **Pulumi-only checks**: run `npm --prefix infra/pulumi run typecheck` and `npm --prefix infra/pulumi test`.

## Concurrency & Shims

- Use bounded `it.concurrent` with per-test local shims cleaned up in `try/finally` blocks for CLI-spawning bootstrap tests in `test/infra/`.
