# Agent Context

## Agent skills

### Issue tracker

Issues and specs live as GitHub issues via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Canonical roles map 1:1 to `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context root `GLOSSARY.md` + `docs/adr/`, plus `infra/admin/<tool>/GLOSSARY.md` for admin CLIs. Read before exploring the codebase or admin CLIs. See `docs/agents/domain.md`.

## Coding standards

Hexagonal architecture, `src/` vs. `infra/admin/` and `.agents/` plugin layout, isolation, and module-interface export rules. Load when creating or modifying app code, admin CLIs, or workspace plugins. See `CODING_STANDARDS.md`.

## Testing

Four-tier Vitest layout and tier-specific verification procedures (`offline-app`, `infra-and-pulumi`, `live-google`). Load the matching tier doc before running or writing tests. See `docs/agents/testing.md`.

## Linting

Unified parallel `lint` gate (ESLint, Semgrep, two-pass Knip), troubleshooting Knip failures or cache caveats, running `knip:audit` or `knip:fix`, and adding `infra/` entrypoints. Load when debugging static-analysis failures, tagging `@internal` seams, or modifying `knip.ts` or `infra/`. See `docs/agents/lint.md`.
