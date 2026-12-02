# Live Google API Testing

Covers opt-in sequential tracer-bullet suites in `test/live/*.live.test.ts` targeting real Google Workspace APIs through `LiveTestHarness`.

## Ticket vs. Integration-Branch Workflow

- **During ticket or worktree work**: when modifying Google API seams (Drive, Sheets, Docs, `DocumentLog`, `LookupOptions`, `DocumentSpaceType`, PDF cover-sheet adapters, or `Live API Cache`), run only the matching scoped `npm run test:live:<scope>` suite (see `package.json`) so parallel worktrees respect the shared Sheets quota.
- **On the integration branch**: run the serialized full `npm run test:live` suite once before or alongside code review, and re-run it if any review fix touches Google API seams.

## Quota & Fixture Isolation

- **Read budget**: keep each suite within a `<= 50` Google Sheets read budget (`<= 15` for `test:live:cache`), respecting the `60 ReadRequestsPerMinutePerUser` quota.
- **Minimal tracer bullets**: keep `test/live/*.live.test.ts` focused on minimal real-API contract tracer bullets; cover combinatorial matrices and edge cases in offline seam tests instead.
- **Shared state protection**: use pre-seeded `INC` contacts on non-writeback `DocumentLog` checks and isolate `_Config`-mutating tests onto dedicated copies.
