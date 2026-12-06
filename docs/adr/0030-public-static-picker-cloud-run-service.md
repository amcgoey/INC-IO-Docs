# ADR 0030: Public Static Cloud Run Service for Google Picker Overlay

- **Status**: Accepted
- **Date**: 2026-12-05
- **Related Issues**: `#499`, `#507`
- **Related ADRs**: [ADR 0015](0015-multi-environment-gcp-isolation-and-least-privilege-iam.md), [ADR 0029](0029-user-id-token-partitioning-for-cached-api-data.md)

## Context

The `Workspace Addon` launches a browser-based Google Picker overlay via `openLink` with `onClose: 'RELOAD'` so users can select Drive files or upload local files and return to an automatically refreshed add-on card.

Two constraints prevent serving this overlay from the existing Cloud Run service (`inc-io-docs-dev` / `inc-io-docs-prod`):

1. **Private IAM Boundary (ADR 0015)**: The main Add-on Cloud Run service restricts `roles/run.invoker` exclusively to `addon-invoker` and `gcp-sa-gsuiteaddons`. End-user browsers opening an `openLink` URL cannot present Google Workspace Add-on system IAM credentials, and opening `allUsers` invoker access on the main backend would expose privileged add-on endpoints.
2. **`window.close()` / `onClose: 'RELOAD'` Isolation Headers**: Setting `Cross-Origin-Opener-Policy` (`COOP`) or `Cross-Origin-Embedder-Policy` (`COEP`) severs the opener relationship or blocks cross-origin Google Picker/GIS frames and scripts, preventing `window.close()` from signaling Workspace Add-on's `onClose: 'RELOAD'` callback.

## Decision

1. **Separate Public Static Picker Cloud Run Service (ADR 0015 Exception)**:
   - Establish an explicit exception to ADR 0015's private-invoker-only rule for a dedicated static asset service (`inc-io-docs-picker-dev` in `dev`, `inc-io-docs-picker-prod` in `prod`), provisioned by `AppInfrastructure` (`infra/pulumi/app-infrastructure.ts`) with `invokerIamDisabled: true` and `ingress: "INGRESS_TRAFFIC_ALL"`.
   - Attach the zero-privilege `addon-runtime` service account (`template.serviceAccount`) and enable `picker.googleapis.com` alongside existing project APIs.
   - Serve strictly static client assets (`/`, `/main.js`, `/picker-app.js`, `/drive-api.js`, `/query.js`, `/styles.css`) and public browser configuration (`GET /config.json` with `Cache-Control: no-store` returning `clientId`, `apiKey`, `appId`, `env`). The service holds zero secrets, zero user data, and makes zero server-side Google API calls.

2. **Intentional Omission of `COOP` and `COEP` Headers (`unsafe-none`)**:
   - `picker/src/server/http-server.ts` applies `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and a strict `Content-Security-Policy` (`frame-ancestors 'none'`, explicit Google GIS/Picker origins), while intentionally omitting `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy`.
   - `verifyDeploymentReadiness` (`infra/deployment-readiness.ts`) asserts that both headers remain absent on `GET /` and that `Content-Security-Policy` is present, ensuring `window.close()` reliably triggers `onClose: 'RELOAD'` in the host Workspace sidebar.

3. **Client-Side Token & Handoff Boundary**:
   - The Picker browser client acquires a short-lived Google Identity Services (GIS) access token (`drive.file` scope) in memory, stages/uploads files directly from the browser, writes handoff metadata to Drive `appProperties` (with a 24-hour trash sweep), and calls `window.close()`.
   - The private Add-on backend (`inc-io-docs-dev` / `inc-io-docs-prod`) receives `PICKER_URL` and `PICKER_ENV` from `AppInfrastructure` and remains the sole privileged orchestrator.

## Consequences

- **Pros**:
  - Preserves strict IAM isolation on the main `Workspace Addon` backend while allowing end-user browsers to load the Picker overlay without authentication proxies.
  - Zero-dependency static container (`picker/Dockerfile`, `256Mi` memory, `1` vCPU, `maxInstanceRequestConcurrency: 80`) keeps cold starts and blast radius minimal.
  - Automated readiness probes prevent accidental regression of `COOP`/`COEP` headers or `openLinkUrlPrefixes` alignment.
- **Cons**:
  - `PICKER_OAUTH_CLIENT_ID` and `PICKER_API_KEY` are served publicly via `/config.json` by design; both must be restricted by Authorized JavaScript origins / HTTP referrers and API scope in Google Cloud Console.
  - CI/CD builds, pushes, and converges two container images and two Cloud Run services per environment.
