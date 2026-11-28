# Legacy `submittal-arch` Quirks

Progressive-disclosure reference for `DocumentType` `submittal-arch` during `/migrate-inspect`.

## Tabs and row extraction

- **Primary tabs**: `Log` or `Submittal Arch` (falls back to first sheet if neither matches).
- **View tabs (`Log - *`)**: tabs prefixed with `Log - ` are scanned below row 1 for non-blank cells lacking a leading `=` formula. Any match emits `manual_view_tab_row` (indicating manual data entered on a formula-driven view tab that would otherwise be missed).
- **Blank & sheet-error rows**: rows whose writable mapped columns contain only empty cells or spreadsheet errors (`#REF!`, `#N/A`, `#VALUE!`, `#NAME?`, `#ERROR!`, `#DIV/0!`, `#NUM!`, `#NULL!`) are skipped and counted in `skippedBlankOrErrorRows`.
- **Ignored headers**: `Contact History` and any header starting with `Calc ` (case-insensitive) are placed in `headers.ignored` (`Calc Link` is the exception, mapped to `link`).

## Header mappings

Normalized (lowercase trimmed) headers mapped by `SUBMITTAL_ARCH_PROFILE`:
- `status` → `status`
- `section`, `csi section` → `section`
- `number`, `submittal no`, `submittal no.`, `submittal number` → `number`
- `revision`, `rev` → `revision`
- `title`, `description` → `title`
- `date` → `date`
- `contact`, `submitted by`, `to/from` → `contact` (`contacts` option source)
- `action` → `action`
- `notes`, `comments` → `notes`
- `link`, `calc link` → `link` (`linkFieldKey`)

## Field, status, and identity quirks

- **Legacy status `"No Objection as Corrected"`**: absent from template `_Config` `Statuses`, so `inspect` emits `status_deviation` and sets `statusMappings["No Objection as Corrected"] = "TODO:No Objection as Corrected"`. Resolve with preset `legacy-status-normalization` (maps to `"Approved as Noted"`) or custom `statusMappings`.
- **`number` zero-padding**: `DocumentSchema` enforces `^\d{3,}$` on `number`. Legacy single/two-digit numbers (`"1"`, `"12"`) fail Tier 2 unless padded via preset `zero-pad-number-3` (`"001"`, `"012"`).
- **`section` CSI format**: `DocumentSchema` enforces `^\d{6}$` on `section` (6-digit CSI MasterFormat, used for `idGroup` and `CSI Division Folder` prefix lookup).
- **`Identity` templates**:
  - `idGroup`: `{{section}}-{{number}}` (both `section` and `number` must be non-blank to pass Tier 1 `blank_id_group_token`).
  - `idDocument`: `{{section}}-{{number}}-{{revision}}`.
  - `Identity.id`: `{{section}}-{{number}}-{{revision}}-{{date}}-{{action.order}}-{{contact.key}}`.

## Link anomalies

- `extractSheetRows` checks the `link` / `Calc Link` column for hyperlink anomalies and emits `link_anomaly` warnings with `details.linkAnomaly` and `details.candidateLinks`:
  - `multiple_links` — cell contains multiple hyperlinks; resolve via `rowOverrides.<rowNumber>.link` in `/migrate-plan`.
  - `non_http_link` — non-HTTP(S) link target; clear or replace via `rowOverrides.<rowNumber>.link`.
