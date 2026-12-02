# Testing

Four isolated Vitest tiers govern verification (see `package.json` for script definitions and [ADR 0025](../adr/0025-test-tier-isolation-live-tracer-bullets-and-retry-seams.md) for rationale). Load only the procedure matching your change:

- **App, admin CLI, or offline integration/E2E (`src/`, `infra/admin/`, `test/` excluding infra/live), or full offline CI gate**: see [`testing/offline-app.md`](testing/offline-app.md).
- **Bootstrap scripts or Pulumi IaC (`test/infra/`, `test/infra-workflow.test.ts`, `infra/pulumi/`)**: see [`testing/infra-and-pulumi.md`](testing/infra-and-pulumi.md).
- **Google API seams or live tracer bullets (`test/live/`, Drive, Sheets, Docs, `DocumentLog`, `LookupOptions`, `DocumentSpaceType`, PDF cover sheets, `Live API Cache`)**: see [`testing/live-google.md`](testing/live-google.md).
