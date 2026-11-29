# Agent Context

## Agent skills

### Issue tracker

Issues and specs live as GitHub issues via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Canonical roles map 1:1 to `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context root `GLOSSARY.md` + `docs/adr/`, plus `infra/admin/<tool>/GLOSSARY.md` for admin CLIs. Read before exploring the codebase or admin CLIs. See `docs/agents/domain.md`.

## Coding standards

Hexagonal architecture, `src/` vs. `infra/admin/` and `.agents/` plugin layout, and isolation rules. Load when creating or modifying app code, admin CLIs, or workspace plugins. See `CODING_STANDARDS.md`.

## Testing

Four-tier Vitest layout and tier-specific verification procedures (`offline-app`, `infra-and-pulumi`, `live-google`). Load the matching tier doc before running or writing tests. See `docs/agents/testing.md`.
