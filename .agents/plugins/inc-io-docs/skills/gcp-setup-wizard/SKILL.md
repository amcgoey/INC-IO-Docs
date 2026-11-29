---
name: gcp-setup-wizard
description: Interactive wizard for provisioning a GCP project, deploying infrastructure, and configuring the Google Workspace Marketplace Add-on listing.
disable-model-invocation: true
---

## 1. Project and Billing

Ask the user to complete these steps in the Google Cloud Console:

1. Create a new Google Cloud project.
2. Link the project to the Master Billing Account.
3. Provide the resulting `PROJECT_ID`.

*Done when*: the user provides `PROJECT_ID` and confirms billing is linked.

## 2. Infrastructure Deployment

Use the provided `PROJECT_ID` to deploy:

1. Run `infra/bootstrap.ps1` with `PROJECT_ID` to provision the state bucket and Workload Identity Federation.
2. Run `npm --prefix infra/pulumi run typecheck` and `npm --prefix infra/pulumi test`.
3. Deploy via `gcloud auth login` + `pulumi up` from `infra/pulumi`, or commit and push to trigger the GitHub Actions pipeline.

*Done when*: the Cloud Run service is active, the state bucket exists, and the WIF pool is configured.

## 3. OAuth Consent Screen

Ask the user to configure the OAuth consent screen in the Google Cloud Console:

1. Open **APIs & Services > OAuth consent screen**.
2. Select **Internal** user type and create the screen.
3. Enter App information ("INC IO Documents") and contact emails.
4. Add the Google Drive API scopes (e.g. `https://www.googleapis.com/auth/drive`).

*Done when*: the user confirms the OAuth consent screen is created with the Drive scopes added.

## 4. Workspace Marketplace SDK

Ask the user to configure the Marketplace listing in the Google Cloud Console:

1. Open **APIs & Services > Library** and enable **Google Workspace Marketplace SDK**.
2. Open the SDK **App Configuration** tab.
3. Select **Google Workspace Add-on** and set it to **Alternate Runtime**.
4. Set the Alternate Runtime URL to the deployed Cloud Run service URL.
5. Set the dedicated invoker service account email (e.g. `addon-invoker@...`).
6. Complete **Store Listing** and install the app via the **Test App** link.

*Done when*: the user confirms the Marketplace SDK App Configuration is saved and the test app is installed in Google Drive.
