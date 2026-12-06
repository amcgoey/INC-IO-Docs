# INC-IO Docs Picker

Standalone static HTTP server and browser client for the Google Picker `openLink` overlay.

See [ADR 0030](../docs/adr/0030-public-static-picker-cloud-run-service.md) for why this service runs separately from the private `Workspace Addon` backend and intentionally omits `Cross-Origin-Opener-Policy` (`COOP`) and `Cross-Origin-Embedder-Policy` (`COEP`) headers so `window.close()` triggers `onClose: 'RELOAD'`.

## Endpoints

| Path | Method | Description |
| :--- | :--- | :--- |
| `/` | `GET`, `HEAD` | Picker HTML shell (`index.html`) |
| `/main.js`, `/picker-app.js`, `/drive-api.js`, `/query.js`, `/styles.css` | `GET`, `HEAD` | Static browser client modules and stylesheet |
| `/config.json` | `GET`, `HEAD` | Public runtime config (`clientId`, `apiKey`, `appId`, `env`) with `Cache-Control: no-store` |

All other paths return `404`; non-`GET`/`HEAD` methods return `405`.

## Environment Variables

Validated at startup by `loadConfig()` in [`src/server/config.ts`](src/server/config.ts):

- `PICKER_OAUTH_CLIENT_ID` (required): Google OAuth 2.0 Web Client ID for GIS token acquisition.
- `PICKER_API_KEY` (required): Google Picker browser API key.
- `PICKER_APP_ID` (required): GCP project number passed to Google Picker `setAppId`.
- `PICKER_ENV` (required): `'dev'` or `'prod'`.
- `PORT` (optional, default `8080`): HTTP listen port (`0`–`65535`).

## Commands

```bash
npm --prefix picker ci
npm --prefix picker run typecheck
npm --prefix picker test
npm --prefix picker run build
npm --prefix picker start
```

Container build (zero `node_modules` in the final `node:22-slim` stage):

```bash
docker build ./picker
```
