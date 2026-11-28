# Legacy `submittal-ffe` Quirks

Progressive-disclosure reference for `DocumentType` `submittal-ffe` during `/migrate-inspect`.

## Tabs and row extraction

- **Primary tabs**: `Log`, `Submittal FF&E`, or `FF&E Log` (falls back to first sheet if none match).
- **View tabs (`Log - *`)**: tabs prefixed with `Log - ` are scanned below row 1 for non-blank cells lacking a leading `=` formula. Any match emits `manual_view_tab_row`.
- **Blank & sheet-error rows**: rows whose writable mapped columns contain only empty cells or spreadsheet errors (`#REF!`, `#N/A`, `#VALUE!`, `#NAME?`, `#ERROR!`, `#DIV/0!`, `#NUM!`, `#NULL!`) are skipped and counted in `skippedBlankOrErrorRows`.
- **Ignored headers**: `Contact History` and any header starting with `Calc ` (case-insensitive) are placed in `headers.ignored` (`Calc Link` maps to `link`).

## Header mappings

Normalized headers mapped by `SUBMITTAL_FFE_PROFILE`:
- `status` → `status`
- `spec tag`, `tag`, `spec no`, `spec no.`, `spec number` → `specTag`
- `related tag` → `relatedTag`
- `revision`, `rev` → `revision`
- `spec title`, `title`, `description`, `item description` → `specTitle` (a `LinkedField` bound to `specTag` `name` in `DocumentSchema`)
- `vendor`, `manufacturer` → `vendor` (`vendors` option source)
- `date` → `date`
- `contact`, `submitted by`, `to/from` → `contact` (`contacts` option source)
- `action` → `action`
- `notes`, `comments` → `notes`
- `link`, `calc link` → `link` (`linkFieldKey`)

## Secondary source: `Tag List` reconciliation

- `SUBMITTAL_FFE_PROFILE` extracts the `Tag List` tab (headers: `tag`/`spec tag` → `specTag`, `spec title`/`title`/`description` → `specTitle`, `vendor names`/`vendor`/`manufacturer` → `vendor`) and joins rows case-insensitively on `specTag`.
- `reconcileSecondarySources` compares `vendor` and `specTitle` whenever both primary and `Tag List` rows have non-empty values.
- For option-backed fields (`vendor`), values resolved via `target_option` or `alias_dictionary` compare by canonical `proposedKey` before flagging a mismatch; unmatched or differing values emit `secondary_source_conflict` with `primaryValue` and `secondaryValue` (`details`).

## Option key proposals (`vendors`, `contacts`)

- `inspect` collects option candidates from both primary rows and `Tag List` rows (`contacts`, `vendors`), resolving in order:
  1. `target_option` — exact match against target `_Config` `key` or `name`.
  2. `alias_dictionary` — match against Tier 3 `AliasDictionary` JSON (`manifest.aliases` for `contacts` and `vendors`).
  3. `proposed` — synthesized clean key (`proposeCleanOptionKey`: single word ≤8 chars uppercased or 6-char prefix; multi-word initials dropping stop words `and`, `of`, `the`, `co`, `inc`, `llc`, `ltd`; numeric suffix on collision).
- Review `draftPlan.optionMappings.vendors` and `optionMappings.contacts` before adding tuples to `configOptions` in `/migrate-plan`.

## `Identity` tokens and link anomalies

- **`Identity` templates**:
  - `idGroup`: `{{specTag.key}}` (`specTag` must be non-blank to pass Tier 1 `blank_id_group_token`).
  - `idDocument`: `{{specTag.key}}-{{revision}}`.
  - `Identity.id`: `{{specTag.key}}-{{revision}}-{{date}}-{{action.order}}-{{contact.key}}`.
- **Link anomalies**: `multiple_links` and `non_http_link` on `Link` / `Calc Link` emit `link_anomaly` with `candidateLinks`; resolve via `rowOverrides.<rowNumber>.link`.
