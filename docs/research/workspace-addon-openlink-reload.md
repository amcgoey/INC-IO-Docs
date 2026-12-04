# Workspace Add-on `openLink` (`OVERLAY` / `RELOAD`) & `openLinkUrlPrefixes` Behavior

**Ticket:** [#486](https://github.com/amcgoey/INC-IO-Docs/issues/486) (Parent Map: [#484](https://github.com/amcgoey/INC-IO-Docs/issues/484))

## Executive Summary

- **`openLinkUrlPrefixes` (`addOns.common.openLinkUrlPrefixes`)**: Required in the HTTP Workspace Add-on deployment manifest for any outbound external HTTPS URL opened via `openLink`, `openDynamicLinkAction`, `universalActions[].openLink`, or `<a href="...">` HTML anchors (optional on test deployments, required on versioned/published deployments). Prefixes must be valid URLs with `https://`, a full domain, a non-empty path (for example `https://example.com/`, not `https://example.com`), case-sensitive path matching, and at most one leading subdomain `*` wildcard (`https://*.example.com/path`).
- **`openLink` (`openAs: 'OVERLAY'`, `onClose: 'RELOAD'`)**: Supported uniformly across Drive and Gmail desktop web (`platform: "WEB"`) via `google.apps.card.v1.OpenLink`, which opens a child popup window (`Window.open()`) and blocks the parent sidebar card until that window closes. Our infrastructure schemas (`GoogleWorkspaceOpenLinkSchema`, `UiOpenLinkTargetSchema`) already pass `openAs` and `onClose` through unchanged.
- **`window.close()` and `onClose: 'RELOAD'` reliability**: `window.close()` inside a script-opened `OVERLAY` window reliably closes the popup and triggers `onClose: 'RELOAD'` **only if** the opened page (and any redirect hops in that window) omits restrictive `Cross-Origin-Opener-Policy` headers (must remain implicit/default `unsafe-none` — even `same-origin-allow-popups` breaks the cross-origin opener link to `drive.google.com` / `mail.google.com`). Asynchronous handoff writes must finish (`await`) before calling `window.close()`.
- **Payload & form state across `RELOAD`**: `OpenLink` carries no callback URL, `parameters`, or `persistValues`. On close, `RELOAD` re-runs the active context's **manifest trigger** (`homepageTrigger`, `drive.onItemsSelectedTrigger`, or `gmail.contextualTriggers`), rebuilding the card stack root. **`commonEventObject.formInputs` and `commonEventObject.parameters` do NOT survive `RELOAD`**, causing `WorkspaceAddonAdapter` (`isResetOrInitialLoad`) to treat the reload as a fresh initial load. Any state that must survive `RELOAD` across stateless Cloud Run instances (ADR 0028) must be persisted externally (e.g., via a Drive handoff artifact).
- **GIS + Google Picker inside `OVERLAY`**: Leaving `COOP` and `COEP` unset (`unsafe-none`) preserves both the host-to-overlay close detector and the overlay-to-GIS OAuth popup (`google.accounts.oauth2.initTokenClient()`). Calling `requestAccessToken()` requires a direct user click gesture inside the overlay to avoid Chrome's popup blocker (`popup_failed_to_open`), and the embedded Google Picker `<iframe>` (`docs.google.com`) remains sensitive to third-party cookie blocking (Chrome Incognito / enterprise / non-Chrome browsers).

---

## 1. Manifest `openLinkUrlPrefixes` Syntax, Matching, and Validation Rules

### 1.1 Schema & Placement in HTTP Deployment Manifests

In Google Workspace HTTP Add-ons (`gsuiteaddons.googleapis.com` v1 `projects.deployments`), the URL allowlist is declared under `addOns.common.openLinkUrlPrefixes` as an array of strings (`CommonAddOnManifest`) ([REST Reference](https://developers.google.com/workspace/add-ons/reference/rest/v1/projects.deployments#CommonAddOnManifest), [Manifests Concept Guide](https://developers.google.com/workspace/add-ons/concepts/workspace-manifests#allowlist_urls), and local `gsuiteaddons_v1_messages.py` `GoogleAppsScriptTypeCommonAddOnManifest`).

```json
{
  "addOns": {
    "common": {
      "name": "INC-IO Docs",
      "logoUrl": "https://...",
      "openLinkUrlPrefixes": [
        "https://your-service.run.app/"
      ],
      "homepageTrigger": {
        "runFunction": "https://your-service.run.app/workspace/homepage"
      }
    }
  }
}
```

- **When required**: Required whenever the add-on opens or displays URLs external to Google via `OpenLink` (widget `onClick.openLink`, `openDynamicLinkAction` responses, `universalActions[].openLink`) or HTML `<a href="...">` tags in text widgets ([Manifests Concept Guide](https://developers.google.com/workspace/add-ons/concepts/workspace-manifests#allowlist_urls); [Apps Script Manifest Reference](https://developers.google.com/apps-script/manifest/addons#common)).
- **Test vs. versioned deployments**: `openLinkUrlPrefixes` is *"optional when you install a test deployment, but is required when you create a versioned deployment"* ([Manifests Concept Guide](https://developers.google.com/workspace/add-ons/concepts/workspace-manifests#allowlist_urls)).
- **Allowed schemes**: `OpenLink` actions may only target `HTTPS`, `MAILTO`, or `TEL` URLs. `HTTP` links are automatically rewritten to `HTTPS` by the platform, and `HTTPS` links must match one of the configured prefixes ([REST Reference](https://developers.google.com/workspace/add-ons/reference/rest/v1/projects.deployments#CommonAddOnManifest)).

### 1.2 Syntax, Validation, and Matching Rules

Per [Allowlist URLs](https://developers.google.com/workspace/add-ons/concepts/workspace-manifests#allowlist_urls) and [App Review Criteria](https://developers.google.com/workspace/marketplace/about-app-review):

| Rule | Valid Example | Invalid / Rejected Example | Notes & Source |
| :--- | :--- | :--- | :--- |
| **Valid HTTPS URL** | `https://example.com/` | `http://example.com/` | `workspace-manifests` requires `https://`, not `http://` ([Manifests](https://developers.google.com/workspace/add-ons/concepts/workspace-manifests#adding_prefixes_to_your_allowlist)). Note: `projects.deployments` notes omitted schemes default to `HTTPS`, while `workspace-manifests` requires explicit `https://`. |
| **Full domain + non-empty path** | `https://www.google.com/` | `https://www.google.com` | Bare origin without trailing `/` or path is invalid ([Manifests](https://developers.google.com/workspace/add-ons/concepts/workspace-manifests#adding_prefixes_to_your_allowlist), [App Review](https://developers.google.com/workspace/marketplace/about-app-review)). |
| **Case-sensitive path prefix** | Prefix `https://example.com/foo` matches `https://example.com/foo`, `/foo/`, `/foo/bar`, `/foo?bar`, `/foo#bar` | Does not match `https://example.com/Foo` | Path matching is case-sensitive; matches exact URL or child paths/queries/fragments ([Manifests](https://developers.google.com/workspace/add-ons/concepts/workspace-manifests#adding_prefixes_to_your_allowlist)). |
| **Leading subdomain wildcard (`*`)** | `https://*.example.com/foo` matches `https://sub.example.com/foo` and `https://a.b.example.com/foo` | `https://*.*.example.com/foo`, `https://sub.*.example.com/foo` | Only one `*` allowed and must be the leading subdomain prefix; rejected on manifest save when violated. Does **not** match bare `https://example.com/foo` (at least one subdomain required) ([Manifests](https://developers.google.com/workspace/add-ons/concepts/workspace-manifests#using_wildcards)). |
| **Global wildcard `["*"]`** | `["*"]` | `urlFetchWhitelist` wildcards | Permitted syntactically for `openLinkUrlPrefixes` only, but strongly discouraged as it exposes user data to risk and prolongs Marketplace review ([Manifests](https://developers.google.com/workspace/add-ons/concepts/workspace-manifests#adding_prefixes_to_your_allowlist)). |

### 1.3 Current Repository State

- `infra/deployment.template.json` currently defines `oauthScopes`, `addOns.common.{name, logoUrl, homepageTrigger}`, `addOns.drive.{homepageTrigger, onItemsSelectedTrigger}`, and `addOns.gmail.contextualTriggers`, with **no** `openLinkUrlPrefixes` key.
- `infra/deployment-manifest.ts` (`DeploymentManifestSchema`, `generateDeploymentManifest`) does not yet model `openLinkUrlPrefixes` in `DeploymentManifestSchema` (and `test/validation/deployment-manifest.test.ts` does not test it).
- `infra/tunnel.ps1` generates `infra/deployment.json` from `infra/deployment.template.json` using the ngrok `https://...` URL as `{{BASE_URL}}`. If the Picker overlay is hosted on the Cloud Run / ngrok backend (or an external static origin), that origin prefix (with trailing `/`, e.g., `{{BASE_URL}}/picker/` or `{{BASE_URL}}/`) will need to be included in `addOns.common.openLinkUrlPrefixes` when targeting versioned/non-test deployments or external URLs.

---

## 2. `openLink` (`openAs: 'OVERLAY'`, `onClose: 'RELOAD'`) Across Drive & Gmail Triggers

### 2.1 Card Schema (`google.apps.card.v1.OpenLink`) & Local Codebase Support

In HTTP Workspace Add-ons, `OpenLink` is defined identically across all hosts in `google.apps.card.v1` ([Card v1 Reference](https://developers.google.com/workspace/add-ons/reference/rpc/google.apps.card.v1#openlink); [OpenAPI/JSON Schema](https://developers.google.com/static/workspace/add-ons/reference/schemas/endpoint_interface.schema.json)):

```json
{
  "openLink": {
    "url": "https://example.com/picker",
    "openAs": "OVERLAY",
    "onClose": "RELOAD"
  }
}
```

- **`openAs`**: `"FULL_SIZE"` (default) or `"OVERLAY"`. `OVERLAY` opens the URL as an overlay such as a pop-up window; implementation depends on client platform capabilities and may fall back to `FULL_SIZE` on unsupported clients ([Card v1 OpenAs](https://developers.google.com/workspace/add-ons/reference/rpc/google.apps.card.v1#openas)).
- **`onClose`**: `"NOTHING"` (default) or `"RELOAD"`. When `RELOAD` is paired with `OVERLAY`, the child window acts as a modal dialog and the parent sidebar card is blocked until the child window closes, then reloads ([Card v1 OnClose](https://developers.google.com/workspace/add-ons/reference/rpc/google.apps.card.v1#onclose); [Apps Script `OnClose`](https://developers.google.com/apps-script/reference/card-service/on-close)).
  - Note: `RELOAD_ADD_ON` is an Apps Script-only **deprecated** `CardService.OnClose` enum constant (which previously avoided blocking the main card); in HTTP `google.apps.card.v1` JSON payloads, only `"NOTHING"` and `"RELOAD"` exist.
- **Official HTTP JSON precedent**: [Connect to a third-party service](https://developers.google.com/workspace/add-ons/guides/connect-third-party-service) explicitly documents HTTP JSON responses using `"openLink": { "url": "...", "onClose": "RELOAD", "openAs": "OVERLAY" }` (`custom_authorization_prompt`).
- **Static `openLink` vs. `openDynamicLinkAction`**:
  - `OnClick.openLink` opens the URL directly on click in the client without a round-trip ([Actions Concept Guide](https://developers.google.com/workspace/add-ons/concepts/actions), [Card v1 OnClick](https://developers.google.com/workspace/add-ons/reference/rpc/google.apps.card.v1#onclick)).
  - `OnClick.openDynamicLinkAction` invokes an HTTP `Action` callback first and expects `RenderActions.action.link` (`OpenLink`) in the response ([Card v1 Action](https://developers.google.com/workspace/add-ons/reference/rpc/google.apps.card.v1#action), [Alternate Runtimes](https://developers.google.com/workspace/add-ons/guides/alternate-runtimes)). Because it delays `window.open()` across an async server round-trip, it carries higher popup-blocker risk (see Section 4.1).
- **Local codebase status**:
  - `src/infrastructure/workspace-addon/ui-blocks.ts` (`GoogleWorkspaceOpenLinkSchema`, lines 103–116) and `src/infrastructure/workspace-addon/translator.ts` (`UiOpenLinkTargetSchema`, `normalizeOpenLink`, lines 64–84, 263–269) already support `openAs: 'FULL_SIZE' | 'OVERLAY'` and `onClose: 'NOTHING' | 'RELOAD'` on `buttonList.buttons[].onClick`, `decoratedText.onClick`, and `decoratedText.button.onClick`.
  - `src/app/ui-process-manager.wiring.ts` (`mapUiOpenLink`, lines 293–300) already preserves `openLink.url`, `openAs`, and `onClose` verbatim without routing through `/workspace/action`.

### 2.2 Host & Trigger Behavior Comparison

On **desktop web (`platform: "WEB"`)**, Drive Homepage, Drive `onItemsSelectedTrigger`, and Gmail `contextualTriggers` share the same Workspace Add-ons web card renderer and popup mechanism for `openLink` (`OVERLAY` + `RELOAD`), whereas mobile support is limited to Gmail contextual message reading (no Drive/Gmail homepages, and mobile web browsers are unsupported) ([Workspace Restrictions](https://developers.google.com/workspace/add-ons/guides/workspace-restrictions)).

The critical difference between the three triggers is **what HTTP route and `EventObject` payload Google Workspace sends when `RELOAD` executes**:

| Host & Manifest Trigger | Repo Route (`api.ts` / `deployment.template.json`) | Context Included in `EventObject` on `RELOAD` | `formInputs` / `parameters` on `RELOAD` | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Drive Homepage**<br>`addOns.drive.homepageTrigger` (or `common.homepageTrigger`) | `POST /workspace/homepage` | `commonEventObject` (`platform`, `hostApp: "DRIVE"`, optional `userLocale`/`timeZone`), `authorizationEventObject` | **None** | Homepage event objects omit all widget and contextual fields ([Homepages](https://developers.google.com/workspace/add-ons/concepts/homepages#homepage_event_objects), [Event Objects](https://developers.google.com/workspace/add-ons/concepts/event-objects)). |
| **Drive Item Selection**<br>`addOns.drive.onItemsSelectedTrigger` | `POST /workspace/drive-items-selected` | Homepage fields **+** `drive` (`drive.selectedItems[]`, `drive.activeCursorItem`, each with `id`, `title`, `mimeType`, `iconUrl`, `addonHasFileScopePermission`) | **None** | Contextual trigger passes active Drive selection metadata, not widget state ([Building Drive Interfaces](https://developers.google.com/workspace/add-ons/drive/building-drive-interfaces), [Event Objects](https://developers.google.com/workspace/add-ons/concepts/event-objects)). Requires `drive.addons.metadata.readonly`. |
| **Gmail Message Contextual**<br>`addOns.gmail.contextualTriggers` | `POST /workspace/gmail-contextual` | Homepage fields **+** `gmail` (`gmail.messageId`, `gmail.threadId`, `gmail.accessToken`) | **None** | Contextual trigger passes active message IDs and a temporary message `accessToken`, not widget state ([Extending Message UI](https://developers.google.com/workspace/add-ons/gmail/extending-message-ui), [Alternate Runtimes](https://developers.google.com/workspace/add-ons/guides/alternate-runtimes)). Outside a message (inbox), Gmail fires `common.homepageTrigger` (`POST /workspace/homepage`, `hostApp: "GMAIL"`). |

---

## 3. `window.close()`, `onClose: 'RELOAD'` Reliability, and State Survival

### 3.1 Does `window.close()` Inside an `OVERLAY` Reliably Trigger `onClose: 'RELOAD'`?

- **Mechanism**: On desktop web, the Workspace client opens `openAs: 'OVERLAY'` as a script-opened child popup window (`Window.open()`) and tracks its lifecycle (`closed` state) to unblock the parent card and trigger reload ([Card v1 OnClose](https://developers.google.com/workspace/add-ons/reference/rpc/google.apps.card.v1#onclose); [Apps Script `OpenLink`](https://developers.google.com/apps-script/reference/card-service/open-link)).
- **Script-closability**: Under the HTML `Window.close()` specification, windows created via `Window.open()` are script-closable ([MDN `Window.close()`](https://developer.mozilla.org/en-US/docs/Web/API/Window/close)). Google's own official add-on OAuth samples programmatically close the popup after completion (`window.top.close()` in [`apps-script-oauth2/samples/Add-on/Callback.html`](https://github.com/googleworkspace/apps-script-oauth2/blob/main/samples/Add-on/Callback.html); `top.window.close()` in [`add-ons-samples/apps-script/github/html/auth-success.html`](https://github.com/googleworkspace/add-ons-samples/blob/main/apps-script/github/html/auth-success.html)). For a page served directly on Cloud Run or static hosting (not nested inside an Apps Script `HtmlService` iframe), `window === window.top`, so `window.close()` directly closes the overlay popup.
- **Documented failure modes & caveats**:
  1. **COOP headers break close detection**: Google's `CardService.OpenLink` reference explicitly warns: *"To reload add-ons after closing a link, don't use a link with Cross-Origin-Opener-Policy (COOP) header enabled. If COOP is enabled in a link, add-ons can't detect the window state, and the add-on card doesn't update."* ([`OpenLink`](https://developers.google.com/apps-script/reference/card-service/open-link)). See also public IssueTracker report [#319132121](https://issuetracker.google.com/issues/319132121) (*"Open a popup in Gmail Addon with 'OnClose.RELOAD_ADD_ON' but the addon is not reloaded when the popup is closed"*).
  2. **Redirect chains with COOP**: If the overlay window itself redirects through an origin/IdP that responds with `COOP: same-origin` or `noopener-allow-popups`, the browsing context group with the Workspace host is severed and `onClose: 'RELOAD'` stops working for the rest of that window's lifetime (whereas GIS `initTokenClient()` uses a **nested** popup window rather than top-level navigation).
  3. **Async write race condition**: Calling `window.close()` before an async backend/Drive write completes causes `RELOAD` to fire before the handoff data is committed (see Google's analogous cache warning in [Connect to a third-party service](https://developers.google.com/workspace/add-ons/guides/connect-third-party-service)). The overlay page must `await` completion of any Drive/backend write **before** calling `window.close()`, and should render a manual fallback ("Done — you may close this window") in case a user opened the URL via modifier-click into a non-script-closable tab ([MDN `Window.close()`](https://developer.mozilla.org/en-US/docs/Web/API/Window/close)).

### 3.2 What Event Payload and Form State Survive `RELOAD`?

- **Why form state is lost**:
  - `OpenLink` (`url`, `openAs`, `onClose`) has no server callback `function`, no `parameters`, and no `persistValues` property ([OpenAPI/JSON Schema](https://developers.google.com/static/workspace/add-ons/reference/schemas/endpoint_interface.schema.json)).
  - Workspace maintains two card stacks (non-contextual homepage stack and contextual stack), whose roots are rebuilt by re-running the manifest trigger functions (`homepageTrigger`, `onItemsSelectedTrigger`, `contextualTriggers`) ([Navigation](https://developers.google.com/workspace/add-ons/how-tos/navigation#refresh_cards), [Event Objects](https://developers.google.com/workspace/add-ons/concepts/event-objects)).
  - `Action.persistValues` (`CardService` / `GoogleAppsCardV1Action.persistValues`), `AddOnWidgetSet.PERSISTENT_FORMS`, and `Navigation.updateCard` only apply to `Action` callbacks (`POST /workspace/action` or `/workspace/on-form-change`), **not** to manifest trigger invocations caused by `onClose: 'RELOAD'` ([Card Schema `Action`](https://developers.google.com/static/workspace/add-ons/reference/schemas/endpoint_interface.schema.json)).
  - **Therefore, `commonEventObject.formInputs` and `commonEventObject.parameters` are NOT preserved across `onClose: 'RELOAD'`** (any pushed cards on the stack are also replaced by the reloaded root card; exact pushed-card stack reset behavior should be confirmed in the local spike).
- **Direct impact on this repository (`WorkspaceAddonAdapter`)**:
  - In `src/infrastructure/workspace-addon/context.ts` (`extractWorkspaceExecutionContext`), `formData` is populated solely from `event.commonEventObject.formInputs`.
  - In `src/features/ui-process-manager/domain.ts` (`isResetOrInitialLoad`, lines 378–391), any request lacking an `inCardAction` and lacking selection keys in `formData` evaluates `isResetOrInitialLoad(context) === true`.
  - In `src/features/ui-process-manager/adapters/workspace-addon.adapter.ts` (`processUiEvent`, lines 512–545), `isResetOrInitial === true` triggers `sanitizeFormDataForSourceReset` and re-runs Pass 1 routing (`inferPass1Routing`).
  - Furthermore, per **ADR 0028** (`docs/adr/0028-workspace-addon-caching-seam-and-in-process-store.md`), Cloud Run's `CacheStore` is instance-local in-process memory only (no shared L2 store across instances or cold starts). Consequently, neither `formInputs` nor Cloud Run in-memory state can reliably carry Picker results or in-progress sidebar form edits across `onClose: 'RELOAD'` — **selected/uploaded files (and any state that must survive reload) must be persisted in Drive (or encoded into the handoff artifact)** and discovered when the reload trigger re-executes.

---

## 4. Chrome Popup, COOP/COEP, and Third-Party Cookie Caveats for GIS Inside `OVERLAY`

### 4.1 Chrome Popup Blockers

- **Workspace Host -> Overlay (`openLink`)**:
  - Static `onClick.openLink` executes synchronously inside the user's click handler and is normally permitted by Chrome's popup blocker (unless the user/enterprise blocks popups on `drive.google.com` or `mail.google.com`, or uses third-party overlay-blocker extensions).
  - `onClick.openDynamicLinkAction` performs an asynchronous POST to Cloud Run before returning `action.link`, which can lose Chrome user activation and trigger popup blocking. Prefer static/pre-constructed `openLink` URLs over `openDynamicLinkAction` where possible.
- **Overlay -> GIS OAuth Token Popup (`initTokenClient`)**:
  - Google Picker requires an OAuth access token (`PickerBuilder.setOAuthToken()`) obtained via GIS's OAuth 2.0 token model (`google.accounts.oauth2.initTokenClient()`), which **only** supports popup/dialog UX ([Using the token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model), [Picker Web Guide](https://developers.google.com/workspace/drive/picker/guides/web-picker)).
  - `tokenClient.requestAccessToken()` **must** be invoked inside a synchronous user gesture (a button click inside the overlay window) — invoking it automatically on `window.onload` inside the overlay popup risks Chrome's popup blocker firing `error_callback` with `type: 'popup_failed_to_open'` ([GIS JS Reference](https://developers.google.com/identity/oauth2/web/reference/js-reference#TokenClientConfig), [Handle Errors](https://developers.google.com/identity/oauth2/web/guides/error)).
  - **Web component gotcha**: `@googleworkspace/drive-picker-element` schedules `build()` -> `requestAccessToken()` automatically in `connectedCallback()` when `oauth-token` is omitted ([`drive-picker-element.ts`](https://github.com/googleworkspace/drive-picker-element/blob/main/packages/drive-picker-element/src/drive-picker/drive-picker-element.ts), [`utils.ts`](https://github.com/googleworkspace/drive-picker-element/blob/main/packages/drive-picker-element/src/utils.ts)). Inside an overlay, either obtain the token from an explicit button click before mounting `<drive-picker oauth-token="...">`, or append `<drive-picker>` only inside a click handler.
  - **API key website restriction requirement**: When restricting the Picker `API_KEY` to Websites in Google Cloud Console, Google requires allowlisting **both** your overlay origin (e.g., `https://your-service.run.app/*`) **and** `https://docs.google.com/*`; omitting `https://docs.google.com/*` causes Picker to fail with `"API developer key is invalid"` ([Picker Web Guide](https://developers.google.com/workspace/drive/picker/guides/web-picker#create-api-key), [Picker Sample](https://developers.google.com/workspace/drive/picker/guides/web-picker-sample)).

### 4.2 COOP (`Cross-Origin-Opener-Policy`) and COEP (`Cross-Origin-Embedder-Policy`)

The MDN COOP specification matrix for `Window.open()` dictates the exact header requirement ([MDN COOP](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Opener-Policy#opening_with_window.open)):

| Opener (`drive.google.com` / `mail.google.com`) -> Opened (Overlay Page) | Resulting Browsing Context Group (BCG) | Effect on `onClose: 'RELOAD'` & GIS |
| :--- | :--- | :--- |
| Overlay omits `COOP` (or sends `COOP: unsafe-none`) | **Same BCG** with Google host; **Same BCG** with `accounts.google.com` (`unsafe-none`) OAuth popup | **Both work**: Workspace detects overlay `closed` for `RELOAD`, and overlay receives GIS `TokenResponse` from its popup. |
| Overlay sends `COOP: same-origin-allow-popups` | **New BCG** (cross-origin to `drive.google.com` / `mail.google.com`) | **Breaks `onClose: 'RELOAD'`** (`WindowProxy.closed` disconnects from Workspace host), because `same-origin-allow-popups` matches only *same-origin* openers. |
| Overlay sends `COOP: same-origin` or `noopener-allow-popups` | **New BCG** | **Breaks `onClose: 'RELOAD'`** (and `same-origin` also breaks GIS popups). |

- **COOP recommendation**: **Omit `Cross-Origin-Opener-Policy` (keep default `unsafe-none`)** on the overlay page. Google's GIS docs mention `same-origin-allow-popups` only when relaxing an existing `same-origin` policy for non-FedCM Sign-In With Google / One Tap ([GIS Setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid#cross_origin_opener_policy)); `initTokenClient()` popups operate cleanly under default `unsafe-none`.
- **COEP recommendation**: **Omit `Cross-Origin-Embedder-Policy`** on the overlay page. Google Picker renders cross-origin `<iframe>`s on `https://docs.google.com` / `https://drive.google.com` ([CSP Example](https://github.com/googleworkspace/drive-picker-element/blob/main/examples/csp/index.html)); `COEP: require-corp` blocks cross-origin subresources/frames without explicit `CORP: cross-origin` headers, and `COEP: credentialless` strips credentials/cookies from no-cors requests ([MDN COEP](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Embedder-Policy)).
- **CSP & Referrer-Policy**: `src/infrastructure/http/index.ts` sets no default COOP/COEP/CSP headers. If CSP is added to the overlay route, it must allow `https://apis.google.com` and `https://accounts.google.com` in `script-src`, `https://docs.google.com`, `https://drive.google.com`, and `https://accounts.google.com` in `frame-src`, `https://*.googleapis.com` in `connect-src`, `https://*.googleusercontent.com` in `img-src`, and `https://fonts.gstatic.com` in `font-src` ([`drive-picker-element/examples/csp/index.html`](https://github.com/googleworkspace/drive-picker-element/blob/main/examples/csp/index.html)). `Referrer-Policy: strict-origin-when-cross-origin` (or `no-referrer-when-downgrade` for local `http://localhost` testing) is recommended ([GIS Setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)).

### 4.3 Third-Party Cookies and FedCM Caveats

- **GIS (`google.accounts.id` vs. `google.accounts.oauth2`)**:
  - GIS Sign-In With Google / One Tap (`google.accounts.id`) uses Chrome's **FedCM API** (Chrome 117+, M121+ auto sign-in updates) to operate without third-party cookies ([FedCM Migration](https://developers.google.com/identity/gsi/web/guides/fedcm-migration), [Supported Browsers](https://developers.google.com/identity/gsi/web/guides/supported-browsers)). If ever embedded inside a cross-origin iframe, FedCM requires `allow="identity-credentials-get"` on every ancestor iframe (not applicable when the overlay itself is a top-level popup window).
  - GIS OAuth 2.0 `initTokenClient()` opens a top-level popup dialog on `accounts.google.com` rather than relying on third-party credential iframes ([Using the token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model)).
- **Google Picker `<iframe>` (`docs.google.com/picker`) IS still affected by third-party cookie blocking**:
  - Google Picker renders inside a cross-origin `<iframe>` hosted on `https://docs.google.com` within the overlay page's origin ([Picker Web Guide](https://developers.google.com/workspace/drive/picker/guides/web-picker#create-api-key)).
  - When third-party cookies are blocked — e.g., **Chrome Incognito**, strict browser/enterprise cookie settings (`chrome://settings/content/cookies`), Firefox ETP, or Safari ITP — the Picker iframe cannot read Google session cookies and prompts *"Allow Google access to your necessary cookies"* or fails to load Drive contents ([IssueTracker #328859171](https://issuetracker.google.com/issues/328859171)).
  - Even though Chrome retains third-party cookies by default in standard profiles, **Incognito and enterprise-hardened Chrome profiles** still block them, so the overlay UI should surface clear guidance (allow third-party cookies for `docs.google.com` / `accounts.google.com` or avoid Incognito) if Picker fails to initialize.

---

## References

- **Google Workspace Add-ons Manifests & Allowlists**: <https://developers.google.com/workspace/add-ons/concepts/workspace-manifests#allowlist_urls>
- **Google Workspace Add-ons REST v1 (`projects.deployments`)**: <https://developers.google.com/workspace/add-ons/reference/rest/v1/projects.deployments>
- **Google Apps Card v1 Reference (`OpenLink`, `OpenAs`, `OnClose`, `Action`)**: <https://developers.google.com/workspace/add-ons/reference/rpc/google.apps.card.v1#openlink>
- **Google Workspace Add-ons Webhook Callback Contract**: <https://developers.google.com/workspace/add-ons/reference/callback-contract>
- **Google Workspace Add-ons Endpoint JSON Schema**: <https://developers.google.com/static/workspace/add-ons/reference/schemas/endpoint_interface.schema.json>
- **Google Workspace Add-ons Alternate Runtimes Guide**: <https://developers.google.com/workspace/add-ons/guides/alternate-runtimes>
- **Google Workspace Add-ons Third-Party Auth Guide**: <https://developers.google.com/workspace/add-ons/guides/connect-third-party-service>
- **Event Objects, Homepages, Actions, Navigation, Restrictions**:
  - <https://developers.google.com/workspace/add-ons/concepts/event-objects>
  - <https://developers.google.com/workspace/add-ons/concepts/homepages>
  - <https://developers.google.com/workspace/add-ons/concepts/actions>
  - <https://developers.google.com/workspace/add-ons/how-tos/navigation>
  - <https://developers.google.com/workspace/add-ons/drive/building-drive-interfaces>
  - <https://developers.google.com/workspace/add-ons/gmail/extending-message-ui>
  - <https://developers.google.com/workspace/add-ons/guides/workspace-restrictions>
  - <https://developers.google.com/workspace/marketplace/about-app-review>
- **Apps Script CardService Reference (COOP warning & `OnClose` semantics)**:
  - <https://developers.google.com/apps-script/reference/card-service/open-link>
  - <https://developers.google.com/apps-script/reference/card-service/on-close>
  - <https://developers.google.com/apps-script/manifest/addons>
- **Google Identity Services & Google Picker Docs**:
  - <https://developers.google.com/identity/oauth2/web/guides/use-token-model>
  - <https://developers.google.com/identity/oauth2/web/reference/js-reference>
  - <https://developers.google.com/identity/oauth2/web/guides/error>
  - <https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid>
  - <https://developers.google.com/identity/gsi/web/guides/fedcm-migration>
  - <https://developers.google.com/identity/gsi/web/guides/supported-browsers>
  - <https://developers.google.com/workspace/drive/picker/guides/web-picker>
  - <https://developers.google.com/workspace/drive/picker/guides/web-picker-sample>
  - <https://developers.google.com/workspace/drive/picker/guides/web-component>
- **Official Samples & Public Issue Tracker**:
  - <https://github.com/googleworkspace/apps-script-oauth2/blob/main/samples/Add-on/Callback.html>
  - <https://github.com/googleworkspace/add-ons-samples/blob/main/apps-script/github/html/auth-success.html>
  - <https://github.com/googleworkspace/drive-picker-element/blob/main/packages/drive-picker-element/src/drive-picker/drive-picker-element.ts>
  - <https://github.com/googleworkspace/drive-picker-element/blob/main/examples/csp/index.html>
  - <https://issuetracker.google.com/issues/319132121>
  - <https://issuetracker.google.com/issues/328859171>
- **Browser Specifications**:
  - <https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Opener-Policy>
  - <https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Embedder-Policy>
  - <https://developer.mozilla.org/en-US/docs/Web/API/Window/close>
- **Local Repository Files**:
  - `infra/deployment.template.json`
  - `infra/deployment-manifest.ts`
  - `infra/tunnel.ps1`
  - `src/infrastructure/workspace-addon/ui-blocks.ts`
  - `src/infrastructure/workspace-addon/translator.ts`
  - `src/infrastructure/workspace-addon/api.ts`
  - `src/infrastructure/workspace-addon/context.ts`
  - `src/infrastructure/http/index.ts`
  - `src/app/ui-process-manager.wiring.ts`
  - `src/features/ui-process-manager/domain.ts`
  - `src/features/ui-process-manager/adapters/workspace-addon.adapter.ts`
  - `docs/adr/0028-workspace-addon-caching-seam-and-in-process-store.md`
