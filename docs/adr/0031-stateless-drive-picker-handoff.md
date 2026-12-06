# ADR 0031: Stateless Drive Picker Handoff and Canonical Picker Vocabulary

- **Status**: Accepted
- **Date**: 2026-12-06
- **Related Issues**: `#508`, `#512`, `#513`, `#514`, `#515`
- **Related ADRs**: [ADR 0005](0005-per-request-dependency-injection-for-context.md), [ADR 0028](0028-workspace-addon-caching-seam-and-in-process-store.md), [ADR 0030](0030-public-static-picker-cloud-run-service.md)

## Context

In [ADR 0030](0030-public-static-picker-cloud-run-service.md), the `Workspace Addon` opens the public static `PickerOverlay` via `openLink` (`onClose: 'RELOAD'`). When the user finishes picking Drive items or uploading local files and `PickerOverlay` closes, the host Workspace Add-on reloads the card without an HTTP callback payload from the browser window.

Three alternative handoff mechanisms were rejected:

1. **Google Drive `appDataFolder`**: `PickerOverlay` acquires a browser GIS token with `drive.file` scope (per-app file/folder access), whereas the `Workspace Addon` backend holds `drive` scope without `drive.appdata`. Files in `appDataFolder` are isolated by OAuth client/scope and are invisible across the two surfaces without broadening scopes.
2. **Database or GCS state store**: Introducing a server-side handoff table or bucket requires authenticated write endpoints on the public `PickerOverlay` (re-introducing the IAM boundary solved in ADR 0030), cross-origin session tokens, and operational storage lifecycle management.
3. **URL return parameters**: `openLink` with `onClose: 'RELOAD'` re-invokes the add-on's original root trigger event and does not accept dynamic query parameters from the closed child window.

## Decision

1. **Stateless `My Drive` `StagingFolder` & `drive.file` `PickerHandoff`**:
   - **Staging Folder (`StagingFolder`)**: `PickerOverlay` (`picker/src/client/drive-api.ts`, `ensureStagingFolder`) discovers or creates a single canonical folder in the user's My Drive root (`'root' in parents`) tagged with `appProperties`: `incIoRole: 'picker-staging'` and `incIoEnv: 'dev' | 'prod'` (ordered by `createdTime asc`). Browser-uploaded local files are created directly inside this folder under `drive.file` scope and later moved into the target `DocumentSpace` on submit (`MOVE_FILE` for `origin: 'uploaded'`).
   - **Handoff File (`PickerHandoff`)**: Upon confirmation, `PickerOverlay` writes a JSON file (`picker-handoff-<timestamp>-<random>.json`) into `StagingFolder` tagged with `appProperties`: `incIoRole: 'picker-handoff'` and `incIoEnv: 'dev' | 'prod'`. Its `schemaVersion: 1` payload carries `{ schemaVersion: 1, createdAt, contextKey, files }` where each entry in `files` carries `origin: 'drive' | 'uploaded'`.

2. **Uncached Per-Request Consumption, `contextKey` Gating & Hardening**:
   - **Uncached Per-Request User OAuth**: `src/app/ui-process-manager.wiring.ts` constructs `DrivePickerHandoffAdapter` (`src/features/ui-process-manager/adapters/drive-picker-handoff.adapter.ts`) per request with a `GoogleDriveClient` bound to the user's Drive OAuth token (`driveUserOAuthToken` / `context.userOAuthToken`), bypassing `Live API Cache` ([ADR 0028](0028-workspace-addon-caching-seam-and-in-process-store.md)).
   - **Server `createdTime` TTL & Size/Schema Guards**: `DrivePickerHandoffAdapter.consumeHandoff` queries non-trashed handoff files ordered by `createdTime desc` (`listHandoffFiles`). Any candidate with missing/invalid `createdTime` or age exceeding `120_000` ms (2-minute server `createdTime` TTL) is trashed immediately (`safeTrash`, swallowing `trash()` errors). Candidates exceeding `1_048_576` bytes (1 MiB), failing download/JSON parsing, or failing `DriveHandoffPayloadSchema` validation are trashed and emit a non-blocking warning (`PICKER_HANDOFF_LOAD_WARNING`).
   - **`contextKey` Gating & Single-Use Trash-on-Read**: `computePickerLaunch` (`src/features/ui-process-manager/domain.ts`) computes `contextKey` strictly from the raw root Workspace Add-on trigger (`drive:homepage`, `drive:items:<sorted-unique-ids>`, or `gmail:message:<rootEventMessageId>`, invariant across `SelectEmailMessage` switches). Candidates whose `contextKey` does not match the current card are left untouched for their owning tab. The newest matching handoff is returned and trashed; any older same-`contextKey` duplicates are also trashed.
   - **Bounded 24-Hour Staging Sweep**: After consuming a matching handoff, `sweepStaleStagingFiles` resolves `StagingFolder` (`findPickerStagingFolderId`), lists up to 10 non-trashed children older than 24 hours (`listStaleStagingChildren`), excludes the just-consumed files and handoff ID, and trashes them best-effort.

3. **Canonical Picker Vocabulary**:
   - **`PickerOverlay`**: The public static browser application (ADR 0030) launched from `Workspace Addon` via `openLink` (`OVERLAY` + `RELOAD`) to pick Drive/Shared Drive items or upload local files.
   - **`PickerHandoff`**: The ephemeral, `appProperties`-tagged `schemaVersion: 1` JSON file written by `PickerOverlay` to `My Drive` and consumed once by `DrivePickerHandoffAdapter` on card reload.
   - **`StagingFolder`**: The `My Drive` root folder tagged with `incIoRole: 'picker-staging'` and `incIoEnv` where `PickerOverlay` stages local uploads and `PickerHandoff` files.
   - **`contextKey`**: The deterministic root-trigger identifier (`drive:homepage`, `drive:items:<sorted-ids>`, or `gmail:message:<rootEventMessageId>`) binding a `PickerHandoff` to the originating add-on tab.

## Consequences

- **Pros**:
  - Zero server-side database, bucket, or cross-origin session infrastructure; all state lives ephemerally in the user's own `My Drive` under `drive.file`.
  - Strict `contextKey` gating + 2-minute TTL + single-use trash-on-read prevent concurrent Drive/Gmail tabs from hijacking or replaying stale selections.
  - Bounded 24-hour sweep prevents abandoned uploads or orphaned handoff files from accumulating in `StagingFolder`.
- **Cons**:
  - Consuming a handoff adds Drive `files.list` / `files.get` / `files.update` (trash) latency to card reload when `driveUserOAuthToken` is present.
  - `StagingFolder` is visible in the user's `My Drive` root if they inspect Drive directly, though its children are swept after 24 hours.
