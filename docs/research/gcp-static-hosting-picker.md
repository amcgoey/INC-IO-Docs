# Research: GCP Static Hosting Options for the Google Picker Page

- **Ticket**: [#487 — Research GCP Static Hosting Options for the Picker Page](https://github.com/amcgoey/INC-IO-Docs/issues/487)
- **Parent Map**: [#484 — Workspace Addon File Selection via Google Picker Overlay](https://github.com/amcgoey/INC-IO-Docs/issues/484)
- **Date**: 2026-12-04

---

## Executive Summary & Recommendation

**Recommendation: Use a minimal, separate public Cloud Run static container (e.g., `nginx:alpine` or `caddy:alpine`, or Cloud Run's `static24` nginx buildpack) in each environment (`inc-io-docs-dev` and `inc-io-docs-prod`), provisioned alongside the private `Workspace Addon` service in Pulumi ([`infra/pulumi/app-infrastructure.ts`](../../infra/pulumi/app-infrastructure.ts)).**

A dedicated public Cloud Run static service is the only option that:
1. **Preserves [ADR-0015](../adr/0015-multi-environment-gcp-isolation-and-least-privilege-iam.md) unchanged** — keeping the main `Workspace Addon` Cloud Run backend private and IAM-protected (`addon-invoker` + `gcp-sa-gsuiteaddons`), requiring **zero** new project IAM roles on `ci-deployer`, **zero** edits to [`infra/bootstrap.ps1`](../../infra/bootstrap.ps1), and **zero** new GCP APIs.
2. **Provides isolated, Google-managed HTTPS origins out of the box** (`https://<picker-service>-<projectNumber>.us-east4.run.app` and `https://<picker-service>-<hash>-uk.a.run.app`) per environment (`dev` / `prod`) with **no custom domain or DNS setup required**.
3. **Stays 100% declarative inside the existing Pulumi + Docker CI/CD pipeline** ([`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml)), unlike Firebase Hosting (whose Pulumi resource `gcp.firebase.HostingVersion` cannot upload static files) or Cloud Storage + HTTPS Load Balancer (which requires a custom domain, DNS A records, ~6–7 networking/TLS resources, and ~\$18.25+/month per environment in fixed forwarding-rule fees).
4. **Costs ~\$0.00/month** under request-based billing with `minInstanceCount: 0` (scale-to-zero) inside Cloud Run's monthly free tier.

The sole trade-off — a brief cold start after idle when a user clicks the sidebar action to launch the Google Picker overlay — is minor (~sub-second for a minimal static `nginx:alpine` / `caddy:alpine` container with no Node/PDF workload) and occurs alongside GIS + Google Picker iframe initialization.

---

## 1. Repository & Architectural Context

Any static hosting choice for `INC-IO Docs` must fit the invariants already established across `dev` (`inc-io-docs-dev` / `develop`) and `prod` (`inc-io-docs-prod` / `main`):

| Constraint | Current Repo Implementation | Source |
| :--- | :--- | :--- |
| **Private `Workspace Addon` backend** | Main Cloud Run v2 service (`inc-io-docs-dev` / `inc-io-docs-prod`) allows `roles/run.invoker` **only** for `addon-invoker` and `service-<projectNumber>@gcp-sa-gsuiteaddons.iam.gserviceaccount.com`. | [`infra/pulumi/app-infrastructure.ts`](../../infra/pulumi/app-infrastructure.ts#L208-L330), [`docs/adr/0015-multi-environment-gcp-isolation-and-least-privilege-iam.md`](../adr/0015-multi-environment-gcp-isolation-and-least-privilege-iam.md#L31-L33) |
| **Zero-privilege runtime identity** | Cloud Run v2 revision executes as `addon-runtime`, which holds **zero** GCP project IAM bindings. | [`infra/pulumi/app-infrastructure.ts`](../../infra/pulumi/app-infrastructure.ts#L196-L216), [`docs/adr/0015-multi-environment-gcp-isolation-and-least-privilege-iam.md`](../adr/0015-multi-environment-gcp-isolation-and-least-privilege-iam.md#L31-L32) |
| **Least-privilege `ci-deployer` IAM** | `ci-deployer` has **bucket-scoped** `roles/storage.admin` **only** on `gs://<project>-pulumi-state` plus exactly **7 project roles**: `roles/serviceusage.serviceUsageAdmin`, `roles/browser`, `roles/iam.serviceAccountAdmin`, `roles/iam.serviceAccountUser`, `roles/run.admin`, `roles/artifactregistry.admin`, `roles/gsuiteaddons.developer`. `roles/editor` and `roles/viewer` are explicitly stripped. Adding a new GCP resource type requires amending `infra/bootstrap.ps1` and ADR-0015. | [`infra/bootstrap.ps1`](../../infra/bootstrap.ps1#L136-L190), [`docs/adr/0015-multi-environment-gcp-isolation-and-least-privilege-iam.md`](../adr/0015-multi-environment-gcp-isolation-and-least-privilege-iam.md#L26-L46) |
| **Enabled GCP APIs** | `AppInfrastructure` enables 9 APIs (`artifactregistry`, `run`, `compute`, `drive`, `appsmarket`, `gsuiteaddons`, `gmail`, `docs`, `sheets`). `infra/bootstrap.ps1` enables `iamcredentials`, `cloudresourcemanager`, `iam`, `serviceusage`, `storage`. | [`infra/pulumi/app-infrastructure.ts`](../../infra/pulumi/app-infrastructure.ts#L147-L157), [`infra/bootstrap.ps1`](../../infra/bootstrap.ps1#L101-L107) |
| **Declarative Pulumi + CI flow** | `.github/workflows/deploy.yml` builds/pushes Docker images to Artifact Registry (`us-east4`), runs `pulumi/actions@v7` (`up`) against `infra/pulumi/`, reads Pulumi outputs (`serviceUrl`), renders `infra/deployment.json` from `infra/deployment.template.json`, and deploys the `Workspace Addon`. | [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml#L82-L186), [`infra/pulumi/index.ts`](../../infra/pulumi/index.ts#L6-L20), [`infra/deployment-manifest.ts`](../../infra/deployment-manifest.ts#L63-L137) |
| **Internal OAuth Consent Screen** | Production uses `User Type: INTERNAL` and intentionally leaves `Application home page`, `Authorized domains`, and links blank on the OAuth Consent Screen to avoid uncompletable Google Search Console domain verification checks (e.g., on `github.com`). | [`docs/deployment-and-release.md`](../deployment-and-release.md#L152-L163) |
| **Local dev tunneling** | `infra/tunnel.ps1` spins up an `https://...` ngrok tunnel for `infra/deployment.json` updates during local development. | [`infra/tunnel.ps1`](../../infra/tunnel.ps1#L66-L197) |

---

## 2. Origin, HTTPS, `openLinkUrlPrefixes`, and OAuth/GIS Requirements

The Picker hosting target must satisfy three Google security boundaries simultaneously:

1. **Workspace Add-on Manifest (`addOns.common.openLinkUrlPrefixes`)**:
   - Alternate-runtime HTTP Workspace Add-ons use the same deployment resource structure (`addOns.common.openLinkUrlPrefixes`) to allowlist outbound links opened via `OpenLink` ([Google Workspace Add-ons Manifests](https://developers.google.com/workspace/add-ons/concepts/manifests), [Alternate Runtimes](https://developers.google.com/workspace/add-ons/guides/alternate-runtimes)).
   - Every entry must use `https://` (HTTP is rewritten/disallowed as a source scheme), include a full domain name, and include a **non-empty path** (e.g., `https://example.com/`, not `https://example.com`) ([Google Workspace Add-ons Manifests](https://developers.google.com/workspace/add-ons/concepts/manifests)).
   - At most a single leading subdomain wildcard (`https://*.example.com/`) is allowed; multiple or mid-host wildcards fail manifest validation ([Google Workspace Add-ons Manifests](https://developers.google.com/workspace/add-ons/concepts/manifests)).
   - Currently, [`infra/deployment-manifest.ts`](../../infra/deployment-manifest.ts#L13-L33) and [`infra/deployment.template.json`](../../infra/deployment.template.json#L9-L33) do not yet include `openLinkUrlPrefixes`; once added, CI can inject the environment's Picker URL from Pulumi stack outputs just like `{{BASE_URL}}`.

2. **Google Identity Services (GIS) / OAuth 2.0 `Authorized JavaScript origins`**:
   - Browser-based GIS flows require registering the exact **origin** (`scheme://host[:port]`, **no path**, **no trailing slash**, **no wildcards** such as `https://*.run.app`) on the OAuth 2.0 Web Client ID; mismatches fail with `origin_mismatch` ([Using OAuth 2.0 for Web Server Applications](https://developers.google.com/identity/protocols/oauth2/web-server), [Get a Google API Client ID](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid), [Setting up OAuth 2.0](https://support.google.com/cloud/answer/6158849)).
   - Remote origins must use `https://`; only `http://localhost[:port]` and `127.0.0.1[:port]` are exempted for local development ([Using OAuth 2.0 for Web Server Applications](https://developers.google.com/identity/protocols/oauth2/web-server)).
   - **Shared-origin security requirement**: Because OAuth Authorized JavaScript origins authorize an entire `scheme://host[:port]` (ignoring path), hosting the Picker page on a multi-tenant path-style origin like `https://storage.googleapis.com/<bucket>/` would authorize **every public GCS bucket on `storage.googleapis.com`** to use the project's OAuth client ID — making a dedicated per-environment origin mandatory.
   - **Internal OAuth Consent Screen & Search Console note**: Apps configured with `User Type: INTERNAL` skip public Google OAuth app verification ([Configure the OAuth consent screen](https://developers.google.com/workspace/guides/configure-oauth-consent), [OAuth App Verification Help](https://support.google.com/cloud/answer/10311615)). Google Cloud allows Google-managed platform origins (`https://<service>-<hash>-<region>.a.run.app` or `https://<project>.web.app`) in an OAuth Web Client's **Authorized JavaScript origins**; however, whether the Google Auth Platform Console triggers a Search Console ownership prompt when adding `*.run.app` vs. `*.web.app` to a client ID while **Authorized domains** is blank ([`docs/deployment-and-release.md`](../deployment-and-release.md#L160)) should be confirmed live during dev provisioning (#488).

3. **Google Picker API (`PickerBuilder.setOrigin` & Browser API Key Referrer Restrictions)**:
   - When embedded or communicating across frames, `PickerBuilder.setOrigin(window.location.protocol + '//' + window.location.host)` sets the container origin for `postMessage` communication with the Google Picker iframe hosted on `docs.google.com` ([Google Picker Overview](https://developers.google.com/workspace/drive/picker/guides/overview), [Google Picker Reference](https://developers.google.com/workspace/drive/picker/reference/picker)).
   - If HTTP referrer restrictions are applied to the Browser API Key (`developerKey`), Google documents that **both** the app's Picker page origin (e.g., `https://<picker-host>/*`) **and** `https://docs.google.com/*` must be allowlisted, or Picker fails with *"API developer key is invalid"* ([Google Picker Overview](https://developers.google.com/workspace/drive/picker/guides/overview)).

---

## 3. Side-by-Side Comparison Matrix

| Dimension | Minimal Separate Public Cloud Run Static Container *(Recommended)* | Firebase Hosting | Cloud Storage + HTTPS Load Balancer |
| :--- | :--- | :--- | :--- |
| **Preserves ADR-0015 Private Backend** | **Yes.** Main service IAM untouched; separate service is public (`invokerIamDisabled: true` or `allUsers`), running with zero-privilege SA. | **Yes.** Main service IAM untouched; static assets hosted outside Cloud Run. | **Yes.** Main service IAM untouched; static assets served from a dedicated GCS bucket + BackendBucket. |
| **ADR-0015 `ci-deployer` IAM Changes** | **None.** Reuses `roles/run.admin`, `roles/artifactregistry.admin`, `roles/iam.serviceAccountUser`. | **Requires expansion.** Needs `roles/firebasehosting.admin` + `roles/firebase.admin` (plus `resourcemanager.projects.update` / `firebase.projects.update` to add Firebase to GCP projects). | **Requires expansion.** `ci-deployer` only has `roles/storage.admin` on `gs://<project>-pulumi-state`; needs `roles/compute.loadBalancerAdmin` / `networkAdmin` / `securityAdmin` + new bucket `roles/storage.admin`. |
| **New GCP APIs Required** | **None** (`run`, `artifactregistry`, `iam` already enabled). | `firebase.googleapis.com`, `firebasehosting.googleapis.com` (plus linking project to Firebase). | Uses already-enabled `compute.googleapis.com` and `storage.googleapis.com` (or `certificatemanager.googleapis.com`). |
| **HTTPS & Dedicated Per-Env Origin** | **Automatic.** Google-managed TLS on `https://<svc>-<projectNumber>.us-east4.run.app` and `*.a.run.app`; isolated per project (`dev` vs `prod`); **no custom domain needed**. | **Automatic.** Google-managed TLS on `https://<projectId>.web.app` & `*.firebaseapp.com`; isolated per project (`dev` vs `prod`); **no custom domain needed**. | **Requires custom domain + external DNS.** `ManagedSslCertificate` requires DNS A/AAAA records; raw IPs cannot get Google-managed certs and are banned in OAuth JS origins; cert + GFE propagation takes up to ~60–90 min. |
| **`openLinkUrlPrefixes` & OAuth/GIS Support** | Full `https://` origin with trailing `/` prefix; exact origin registerable in OAuth Web Client ID; works cleanly with `setOrigin()`. | Full `https://` origin with trailing `/` prefix; exact origin (`<project>.web.app`) registerable in OAuth Web Client ID. | Works once custom domain + SSL cert are active; **raw GCS without LB fails** (CNAME `c.storage.googleapis.com` is HTTP-only; `storage.googleapis.com/<bucket>` is a shared multi-tenant origin). |
| **Pulumi Maintainability (`infra/pulumi/`)** | **High.** 1 `gcp.cloudrunv2.Service` resource in `AppInfrastructure`; exports `pickerUrl` directly; 100% Pulumi-converged. | **Split tooling.** `gcp.firebase.HostingVersion` **does not support uploading static files**; requires Firebase CLI (`firebase deploy --only hosting`) or custom REST API (`populateFiles`) outside Pulumi. | **High boilerplate.** Requires ~6–7 Compute resources (`Bucket`, `BucketIAMMember`, `BackendBucket`, `URLMap`, `ManagedSslCertificate`, `TargetHttpsProxy`, `GlobalForwardingRule`) plus asset upload (`BucketObject` / `gcloud storage cp`) and external DNS management. |
| **Monthly Cost (`us-east4`, internal team traffic)** | **~\$0.00/mo** (`minInstanceCount: 0`, request-based billing within free tier: 2M req, 180k vCPU-s, 360k GiB-s/mo). | **~\$0.00/mo** (within 10 GB storage + 10 GB/mo transfer free quota on Spark or Blaze). | **~\$18.25+/mo per env (~\$36.50+/mo total)** fixed baseline just for External ALB forwarding rule (`$0.025/hr` for 1–5 rules), plus CDN egress (`$0.080/GiB`), fill (`$0.01/GiB`), lookups (`$0.0075/10k`), and GCS storage/ops. |
| **Cold Starts / Latency** | Sub-second cold start after idle (`minInstanceCount: 0`) with `nginx:alpine`/`caddy:alpine` + Startup CPU Boost. | **Zero cold start** (global edge CDN). | **Zero cold start** (global edge CDN when `enableCdn: true`). |
| **Org Policy (`iam.allowedPolicyMemberDomains`)** | **Resilient.** `invokerIamDisabled: true` (GA) allows public access without `allUsers` IAM binding. | **Unaffected** by Cloud Run / GCS `allUsers` IAM policies (public hosting is inherent to Firebase Hosting). | **Fragile.** Bucket `allUsers` (`roles/storage.objectViewer`) is blocked if `storage.publicAccessPrevention` or `iam.allowedPolicyMemberDomains` is enforced unless private BackendBucket access / org exceptions are used. |

---

## 4. Deep Dive by Option

### Option A: Minimal Separate Public Cloud Run Static Container *(Recommended)*

**How it works:**
Deploy a second, dedicated Cloud Run v2 service per environment (e.g., `inc-io-docs-picker-dev` in `inc-io-docs-dev` and `inc-io-docs-picker-prod` in `inc-io-docs-prod`) alongside the private `Workspace Addon` backend. The container runs a tiny static HTTP server (`nginx:alpine`, `caddy:alpine`, or Cloud Run's `static24` nginx runtime) serving only the Picker HTML/JS/CSS and public runtime config.

- **HTTPS & Origin Support**:
  - Cloud Run provisions Google-managed TLS certificates and enforces HTTPS on all default `run.app` endpoints, automatically redirecting HTTP to HTTPS ([Invoking with an HTTPS request](https://cloud.google.com/run/docs/triggering/https-request)).
  - Cloud Run v2 assigns both a deterministic URL (`https://<serviceName>-<projectNumber>.<region>.run.app`, when the service name fits DNS segment rules <= 63 chars) and the hash-based `service.uri` (`*.a.run.app`) ([Invoking with an HTTPS request](https://cloud.google.com/run/docs/triggering/https-request)).
  - Because `dev` and `prod` deploy into isolated GCP projects (`inc-io-docs-dev` vs. `inc-io-docs-prod`), each environment gets a distinct HTTPS origin (`https://<picker-url>/`) with zero custom domain setup.
- **ADR-0015 Preservation & Org Policy Resilience**:
  - The main backend service (`inc-io-docs-dev` / `inc-io-docs-prod`) remains private and IAM-protected (`roles/run.invoker` limited to `addon-invoker` and `gcp-sa-gsuiteaddons`).
  - The static Picker service can use the zero-privilege `addon-runtime` SA (or a dedicated zero-privilege `picker-runtime` SA) and holds no secrets.
  - Public access can be enabled via Cloud Run's GA `invokerIamDisabled: true` (`run.googleapis.com/invoker-iam-disabled` / `--no-invoker-iam-check`) on `gcp.cloudrunv2.Service`, which bypasses the `roles/run.invoker` check without creating an `allUsers` IAM binding — avoiding `FAILED_PRECONDITION` errors under Workspace Domain-Restricted Sharing (`constraints/iam.allowedPolicyMemberDomains`) ([Allowing public (unauthenticated) access in Cloud Run](https://cloud.google.com/run/docs/authenticating/public), [Pulumi `gcp.cloudrunv2.Service`](https://www.pulumi.com/registry/packages/gcp/api-docs/cloudrunv2/service/)).
  - Required permissions (`run.services.create`, `run.services.update`, `run.services.setIamPolicy`) are all included in `roles/run.admin` ([Allowing public access](https://cloud.google.com/run/docs/authenticating/public), [Cloud Run IAM Roles](https://cloud.google.com/run/docs/reference/iam/roles)), which `ci-deployer` already holds in [`infra/bootstrap.ps1`](../../infra/bootstrap.ps1#L180).
- **Pulumi Maintainability**:
  - Fits cleanly inside `AppInfrastructure` ([`infra/pulumi/app-infrastructure.ts`](../../infra/pulumi/app-infrastructure.ts)) using resources and provider patterns already tested in [`infra/pulumi/app-infrastructure.test.ts`](../../infra/pulumi/app-infrastructure.test.ts): one additional `gcp.cloudrunv2.Service` reusing the existing Artifact Registry repository (`inc-io-docs`), exporting `pickerUrl`.
  - Non-secret public Picker settings (`PICKER_OAUTH_CLIENT_ID`, `PICKER_API_KEY`, `PICKER_APP_ID`) can be passed via Cloud Run `envs` from Pulumi (mirroring `workspaceAddonOauthClientId` in [`infra/pulumi/app-infrastructure.ts`](../../infra/pulumi/app-infrastructure.ts#L270-L281)), written into a static `/config.json` (or `config.js`) at container startup before `nginx`/`caddy` starts, keeping the container image immutable across environments.
- **Cost (`us-east4`, Tier 1)**:
  - With request-based billing (default) and `minInstanceCount: 0`, idle instances incur **\$0** ([Cloud Run pricing](https://cloud.google.com/run/pricing)).
  - Monthly billing-account free tier covers **2,000,000 requests**, **180,000 vCPU-seconds**, and **360,000 GiB-seconds**; beyond free tier in `us-east4` (Tier 1), rates are **\$0.00002400/vCPU-s**, **\$0.00000250/GiB-s**, and **\$0.40/1M requests** ([Cloud Run pricing](https://cloud.google.com/run/pricing)).
  - Resource sizing note: Cloud Run Gen 2 requires a minimum of **512 MiB** memory; Gen 1 supports down to **128 MiB**, while fractional CPU (`< 1 vCPU`, down to `0.08 vCPU`) requires Gen 1, request-based billing, and `maxInstanceRequestConcurrency: 1` ([Memory limits](https://cloud.google.com/run/docs/configuring/services/memory-limits), [Configure CPU](https://cloud.google.com/run/docs/configuring/services/cpu)). Keeping `1 vCPU` + `512 MiB` (Gen 2 default) allows normal concurrency (`80` default) and remains well inside the monthly free tier for tiny static responses.
- **Operational Trade-offs**:
  - *Cold start*: When scaled to zero, the first request after idle pays container cold start latency. Using `nginx:alpine` or `caddy:alpine` with Startup CPU Boost keeps cold starts sub-second, and users only hit it upon clicking the `openLink` action (already accompanied by OAuth/Picker iframe load).
  - *Image pipeline*: Adds a small static `Dockerfile.picker` (or multi-target `Dockerfile`) build/push step to [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml), reusing the existing Docker/Artifact Registry login and tag steps.

---

### Option B: Firebase Hosting

**How it works:**
Enable Firebase on `inc-io-docs-dev` and `inc-io-docs-prod` (`firebase.googleapis.com`, `firebasehosting.googleapis.com`) and deploy the static HTML/JS files to Firebase Hosting's global CDN.

- **HTTPS & Origin Support**:
  - Every Firebase Hosting site receives two free, dedicated, Google-managed HTTPS domains out of the box: `https://<projectId>.web.app` and `https://<projectId>.firebaseapp.com` (e.g., `https://inc-io-docs-dev.web.app` and `https://inc-io-docs-prod.web.app`) ([Firebase Hosting custom domains & default sites](https://firebase.google.com/docs/hosting/custom-domain), [Firebase Hosting docs](https://firebase.google.com/docs/hosting)).
  - Both origins satisfy `openLinkUrlPrefixes`, OAuth `Authorized JavaScript origins`, and Google Picker `setOrigin()` cleanly without purchasing a custom domain.
- **Pulumi Maintainability (Major Friction)**:
  - `@pulumi/gcp` exposes `gcp.firebase.Project`, `gcp.firebase.HostingSite`, `gcp.firebase.HostingVersion`, and `gcp.firebase.HostingRelease`, **however Pulumi's official `gcp.firebase.HostingVersion` documentation explicitly warns that *"Static files are not supported at the moment"*** — `HostingVersion` only manages configuration (`redirects`, `rewrites`, `headers`) ([Pulumi `gcp.firebase.HostingVersion`](https://www.pulumi.com/registry/packages/gcp/api-docs/firebase/hostingversion/)).
  - Deploying static HTML/JS requires an external deployment tool outside Pulumi: either `firebase deploy --only hosting` (Firebase CLI, which supports ADC/WIF tokens) ([Firebase CLI CI docs](https://firebase.google.com/docs/cli)) or a custom script calling the Firebase Hosting REST API (`versions.create` → `versions.populateFiles` with SHA-256 hashes of gzipped assets → upload gzipped blobs to `uploadUrl` → `PATCH` status `FINALIZED` → `releases.create`) ([Firebase Hosting REST API](https://firebase.google.com/docs/reference/hosting/rest)).
  - Injecting per-environment config (`client_id`, `api_key`, `app_id`) must also happen in a separate build/generate step before `firebase deploy` rather than via Pulumi resource env vars.
- **ADR-0015 & IAM Impact**:
  - Adding Firebase to an existing GCP project requires `firebase.googleapis.com` + `firebasehosting.googleapis.com`, and `projects.addFirebase` requires `firebase.projects.update` and `resourcemanager.projects.update` ([Add Firebase to your project](https://firebase.google.com/docs/projects/add-firebase)).
  - CI deployments require granting `roles/firebasehosting.admin` (and `roles/firebase.admin` / `roles/serviceusage.apiKeysViewer` depending on CLI/project bootstrap usage) to `ci-deployer` ([Firebase product-level predefined roles](https://firebase.google.com/docs/projects/iam/roles-predefined-product)), requiring updates to [`infra/bootstrap.ps1`](../../infra/bootstrap.ps1#L175-L183) and an amendment to [ADR-0015](../adr/0015-multi-environment-gcp-isolation-and-least-privilege-iam.md#L26-L30).
- **Cost**:
  - Since `inc-io-docs-dev` and `inc-io-docs-prod` are billing-enabled GCP projects, Firebase uses the **Blaze plan** (pay-as-you-go), which retains the full no-cost quota of **10 GB storage** and **10 GB/month data transfer**, charging **\$0.026/GB/mo** storage and **\$0.15/GB** transfer only beyond 10 GB ([Firebase Pricing](https://firebase.google.com/pricing)). For a tiny Picker page, cost is **\$0.00/month**.
- **Verdict**: Cleanest *runtime* serving layer (zero cold start, global CDN, free `.web.app` HTTPS), but an awkward *operational/IaC* fit for this repo because it introduces a second deployment engine alongside Pulumi and requires expanding ADR-0015's `ci-deployer` IAM boundary.

---

### Option C: Cloud Storage + HTTPS Load Balancer (+ Cloud CDN)

**How it works:**
Host static assets in a Cloud Storage bucket backed by a Global External Application Load Balancer (`gcp.compute.BackendBucket` → `URLMap` → `TargetHttpsProxy` + `ManagedSslCertificate` → `GlobalForwardingRule`) and Cloud CDN.

- **HTTPS & Origin Support**:
  - Direct GCS CNAME hosting (`c.storage.googleapis.com`) **supports HTTP only**, which fails `openLinkUrlPrefixes` (`https://` required) and OAuth `Authorized JavaScript origins` (`https://` required for non-localhost origins) ([Hosting a static website in Cloud Storage](https://cloud.google.com/storage/docs/hosting-static-website), [Using OAuth 2.0 for Web Server Applications](https://developers.google.com/identity/protocols/oauth2/web-server)).
  - Adding a Global External Application Load Balancer enables HTTPS, **but requires owning a custom domain and configuring external DNS A/AAAA records** pointing to the forwarding rule IP before Google-managed SSL certificates can provision ([Hosting a static website in Cloud Storage](https://cloud.google.com/storage/docs/hosting-static-website), [Google-managed SSL certificates](https://cloud.google.com/load-balancing/docs/ssl-certificates/google-managed-certs)).
  - Certificate provisioning takes up to **60 minutes** after DNS propagation, plus up to **30 minutes** to propagate to all Google Front Ends ([Google-managed SSL certificates](https://cloud.google.com/load-balancing/docs/ssl-certificates/google-managed-certs)).
- **Pulumi Maintainability & ADR-0015 Impact**:
  - Highest IaC surface area: requires ~6–7 Compute + Storage resources in Pulumi (`gcp.storage.Bucket`, `gcp.storage.BucketIAMMember`, `gcp.compute.BackendBucket`, `gcp.compute.URLMap`, `gcp.compute.ManagedSslCertificate`, `gcp.compute.TargetHttpsProxy`, `gcp.compute.GlobalForwardingRule`) ([Pulumi `gcp.compute.BackendBucket`](https://www.pulumi.com/registry/packages/gcp/api-docs/compute/backendbucket/), [`ManagedSslCertificate`](https://www.pulumi.com/registry/packages/gcp/api-docs/compute/managedsslcertificate/), [`GlobalForwardingRule`](https://www.pulumi.com/registry/packages/gcp/api-docs/compute/globalforwardingrule/)), plus asset uploads (`gcp.storage.BucketObject` or `gcloud storage cp`).
  - Violates ADR-0015's current `ci-deployer` IAM ceiling: `ci-deployer` only has `roles/storage.admin` on `gs://<project>-pulumi-state` ([`infra/bootstrap.ps1`](../../infra/bootstrap.ps1#L136-L140)), so creating/updating buckets and Load Balancer resources requires adding Compute Load Balancer/Network/Security roles and bucket-scoped `roles/storage.admin` on the static bucket.
  - Also requires disabling `storage.publicAccessPrevention` and granting `allUsers` `roles/storage.objectViewer` on the bucket (unless configuring private origin auth), which conflicts with Domain-Restricted Sharing (`constraints/iam.allowedPolicyMemberDomains`) or org-level Public Access Prevention policies ([Hosting a static website in Cloud Storage](https://cloud.google.com/storage/docs/hosting-static-website)).
- **Cost (`us-east4`)**:
  - **Minimum fixed cost ~\$18.25/month per environment (~\$36.50/month for `dev` + `prod`) even at zero traffic**, driven by the External Application Load Balancer forwarding rule rate of **\$0.025/hour** (first 1–5 forwarding rules) ([VPC Network Pricing](https://cloud.google.com/vpc/network-pricing)). (An unused reserved static external IPv4 incurs **\$0.010/hr**, though an in-use IPv4 on forwarding rules has its own billing rules — see [VPC Network Pricing](https://cloud.google.com/vpc/network-pricing)).
  - Variable usage adds Cloud CDN egress (**\$0.080/GiB** North America/Europe), cache fill (**\$0.01/GiB**), cache lookups (**\$0.0075/10,000 requests**), and GCS `us-east4` Standard storage (**\$0.020/GB/mo**), Class B ops (**\$0.0004/1,000**), and origin egress (**\$0.12/GB** if uncached) ([Cloud CDN Pricing](https://cloud.google.com/cdn/pricing), [Cloud Storage Pricing](https://cloud.google.com/storage/pricing)).
- **Verdict**: Over-engineered and unnecessarily expensive (~\$36.50+/mo across two environments) for a tiny internal Picker HTML/JS page, plus adds a hard custom-domain/DNS dependency.

### Why Raw Cloud Storage (Without Load Balancer) Is Disqualified

Using raw GCS URLs directly without a Load Balancer is unsuitable for three primary-documented reasons:
1. **Path-style URL (`https://storage.googleapis.com/<bucket>/picker.html`) shares one multi-tenant origin** across all Google Cloud customers' public buckets; registering `https://storage.googleapis.com` as an OAuth `Authorized JavaScript origin` breaks origin isolation, and direct API URLs ignore `mainPageSuffix` ([Hosting a static website in Cloud Storage](https://cloud.google.com/storage/docs/hosting-static-website), [Accessing public data](https://cloud.google.com/storage/docs/access-public-data)).
2. **Custom domain CNAME (`c.storage.googleapis.com`) is HTTP-only**, failing both `openLinkUrlPrefixes` (`https://` required) and OAuth `Authorized JavaScript origins` (`https://` required) ([Hosting a static website in Cloud Storage](https://cloud.google.com/storage/docs/hosting-static-website), [Using OAuth 2.0 for Web Server Applications](https://developers.google.com/identity/protocols/oauth2/web-server)).
3. **Bucket-specific virtual-hosted endpoint (`https://<bucket>.storage.googleapis.com/picker.html`)** provides a dedicated hostname, but still omits directory-index `mainPageSuffix` website behavior, exposes XML/API object semantics, requires `allUsers` public bucket access (blocked by `storage.publicAccessPrevention` / `iam.allowedPolicyMemberDomains`), and requires expanding `ci-deployer`'s bucket-scoped IAM beyond `gs://<project>-pulumi-state` ([Accessing public data](https://cloud.google.com/storage/docs/access-public-data), [`infra/bootstrap.ps1`](../../infra/bootstrap.ps1#L136-L140)).

---

## 5. Implementation Blueprint (Recommended Path: Separate Public Cloud Run Static Container)

If #491 confirms the separate public Cloud Run static container:

1. **Pulumi (`infra/pulumi/app-infrastructure.ts` & `infra/pulumi/index.ts`)**:
   - Add an optional/dedicated public static `gcp.cloudrunv2.Service` (e.g., `inc-io-docs-picker-dev` / `inc-io-docs-picker-prod`) using the same zero-privilege `addon-runtime` SA (or dedicated zero-privilege `picker-runtime` SA) and the existing `inc-io-docs` Artifact Registry repo.
   - Set `ingress: "INGRESS_TRAFFIC_ALL"`, `invokerIamDisabled: true` (preventing org-policy `allUsers` rejections while leaving the main `Workspace Addon` Cloud Run service strictly IAM-protected), `minInstanceCount: 0`, and non-secret `envs` (`PICKER_OAUTH_CLIENT_ID`, `PICKER_API_KEY`, `PICKER_APP_ID`).
   - Export `pickerUrl` alongside `serviceUrl`.
2. **Static Container (`Dockerfile.picker` or multi-stage target)**:
   - Minimal `nginx:alpine` or `caddy:alpine` image (~10–25 MB) with a tiny entrypoint that writes `/config.json` (or `config.js`) from container env vars on boot and serves static HTML/JS with `Cache-Control` headers.
3. **Manifest & CI/CD (`infra/deployment-manifest.ts`, `infra/deployment.template.json`, `.github/workflows/deploy.yml`)**:
   - Build and push the Picker image alongside the backend image in `.github/workflows/deploy.yml` (reusing existing `artifactregistry.admin` / `docker push` auth).
   - Read `pickerUrl` from Pulumi outputs and substitute `{{PICKER_URL}}` into `addOns.common.openLinkUrlPrefixes` (e.g., `["{{PICKER_URL}}/"]`).
4. **Local Development (`infra/tunnel.ps1`)**:
   - During local feasibility testing (#489), the Picker static files can be served over `http://localhost:<port>` (natively exempt from HTTPS in OAuth `Authorized JavaScript origins`) or tunneled via `https://...` in `infra/tunnel.ps1` for `openLinkUrlPrefixes`, while deployed `dev` and `prod` keep the public static container completely separate from the private backend.

---

## 6. Sources

### Official Google Cloud, Firebase, Google Workspace & Pulumi Documentation
- Google Cloud Run — Allowing public (unauthenticated) access (`--no-invoker-iam-check` / `invoker-iam-disabled`, Domain-Restricted Sharing, required permissions): https://cloud.google.com/run/docs/authenticating/public
- Google Cloud Run — Invoking with an HTTPS request (deterministic `run.app` vs. hash-based `.a.run.app` URLs, managed TLS): https://cloud.google.com/run/docs/triggering/https-request
- Google Cloud Run — Pricing (Tier 1 `us-east4` request-based rates & monthly free tier): https://cloud.google.com/run/pricing
- Google Cloud Run — Memory limits (Gen 1 `128 MiB` vs. Gen 2 `512 MiB` minimums): https://cloud.google.com/run/docs/configuring/services/memory-limits
- Google Cloud Run — Configure CPU (fractional `< 1 vCPU` concurrency `1` & Gen 1 rules): https://cloud.google.com/run/docs/configuring/services/cpu
- Google Cloud Run — IAM roles (`roles/run.admin`, `roles/run.invoker`): https://cloud.google.com/run/docs/reference/iam/roles
- Google Cloud Storage — Hosting a static website (`mainPageSuffix`, HTTP-only CNAME `c.storage.googleapis.com`, HTTPS via Load Balancer): https://cloud.google.com/storage/docs/hosting-static-website
- Google Cloud Storage — Accessing public data (virtual-hosted vs. path-style endpoints): https://cloud.google.com/storage/docs/access-public-data
- Google Cloud Storage — Pricing (`us-east4` Standard storage, Class B ops, internet egress): https://cloud.google.com/storage/pricing
- Google Cloud Load Balancing — Google-managed SSL certificates (domain requirements, 60+30 min provisioning/propagation): https://cloud.google.com/load-balancing/docs/ssl-certificates/google-managed-certs
- Google Cloud VPC — Network pricing (External ALB forwarding rule `$0.025/hr`, static IP rates): https://cloud.google.com/vpc/network-pricing
- Google Cloud CDN — Pricing (cache egress, cache fill, cache lookups): https://cloud.google.com/cdn/pricing
- Firebase — Hosting documentation: https://firebase.google.com/docs/hosting
- Firebase — Connect a custom domain (default `.web.app` / `.firebaseapp.com` sites & SSL): https://firebase.google.com/docs/hosting/custom-domain
- Firebase — Pricing (Spark vs. Blaze plan, 10 GB storage + 10 GB/mo transfer free quota): https://firebase.google.com/pricing
- Firebase — Hosting REST API (`versions`, `populateFiles`, `releases`): https://firebase.google.com/docs/reference/hosting/rest
- Firebase — Add Firebase to your project (`projects.addFirebase` permissions): https://firebase.google.com/docs/projects/add-firebase
- Firebase — Product-level predefined IAM roles (`roles/firebasehosting.admin`, `roles/firebase.admin`): https://firebase.google.com/docs/projects/iam/roles-predefined-product
- Firebase CLI — CI/CD deployment & ADC/WIF auth: https://firebase.google.com/docs/cli
- Google Workspace Add-ons — Manifests (`openLinkUrlPrefixes` HTTPS, path, wildcard rules): https://developers.google.com/workspace/add-ons/concepts/manifests
- Google Workspace Add-ons — Alternate runtimes: https://developers.google.com/workspace/add-ons/guides/alternate-runtimes
- Google Drive Picker — Overview (`setOrigin`, `docs.google.com/*` API key restriction): https://developers.google.com/workspace/drive/picker/guides/overview
- Google Drive Picker — Reference (`PickerBuilder.setOrigin`): https://developers.google.com/workspace/drive/picker/reference/picker
- Google Identity — Using OAuth 2.0 for Web Server Applications (HTTPS, `localhost` exception, no wildcards/paths): https://developers.google.com/identity/protocols/oauth2/web-server
- Google Identity Services — Get a Google API Client ID: https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid
- Google Workspace — Configure the OAuth consent screen (`Internal` user type): https://developers.google.com/workspace/guides/configure-oauth-consent
- Google Cloud Help — Setting up OAuth 2.0 / Authorized domains & Search Console verification: https://support.google.com/cloud/answer/6158849 and https://support.google.com/cloud/answer/10311615
- Pulumi GCP Registry — `gcp.cloudrunv2.Service` (`invokerIamDisabled`, `uri`): https://www.pulumi.com/registry/packages/gcp/api-docs/cloudrunv2/service/
- Pulumi GCP Registry — `gcp.firebase.HostingVersion` (no static file upload support): https://www.pulumi.com/registry/packages/gcp/api-docs/firebase/hostingversion/
- Pulumi GCP Registry — Compute Load Balancer resources: https://www.pulumi.com/registry/packages/gcp/api-docs/compute/backendbucket/, https://www.pulumi.com/registry/packages/gcp/api-docs/compute/managedsslcertificate/, https://www.pulumi.com/registry/packages/gcp/api-docs/compute/globalforwardingrule/

### Repository Files Inspected
- [`docs/adr/0015-multi-environment-gcp-isolation-and-least-privilege-iam.md`](../adr/0015-multi-environment-gcp-isolation-and-least-privilege-iam.md)
- [`infra/pulumi/app-infrastructure.ts`](../../infra/pulumi/app-infrastructure.ts)
- [`infra/pulumi/index.ts`](../../infra/pulumi/index.ts)
- [`infra/pulumi/app-infrastructure.test.ts`](../../infra/pulumi/app-infrastructure.test.ts)
- [`infra/bootstrap.ps1`](../../infra/bootstrap.ps1)
- [`infra/deployment-manifest.ts`](../../infra/deployment-manifest.ts)
- [`infra/deployment.template.json`](../../infra/deployment.template.json)
- [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml)
- [`docs/deployment-and-release.md`](../deployment-and-release.md)
- [`infra/tunnel.ps1`](../../infra/tunnel.ps1)
