# 23Verify™ Chrome & Edge Side Panel Extension

[![CI](https://github.com/23Step/23verify-chrome-extension/actions/workflows/ci.yml/badge.svg)](https://github.com/23Step/23verify-chrome-extension/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)

Zero-phishing spoken-code caller, Australian BSB, high-risk action, and RACGP CG2 patient/Medicare verification docked natively beside **Syncro MSP** tickets — powered by **[23Verify™](https://www.23verify.com.au)** and **[23Pass™](https://www.23pass.com.au)**.

## Security & Least-Privilege Architecture

- **Manifest V3 Side Panel (`chrome.sidePanel`, Chrome 116+ / Edge 116+)** — stays docked beside PSA tickets and auto-follows ticket navigation (`/tickets/<id>`).
- **Zero DOM scraping on Syncro MSP** — never injects persistent content scripts or touches PSA session cookies.
- **Clean-Room Quick Start for any web PSA / CRM** — optional user-triggered **Read Tab** (`Alt+Shift+V`, right-click context menu, or per-host one-time opt-in) plus zero-permission **Smart Paste**, protected by an in-browser **APP 3 / APP 9 / APP 11 redaction firewall** (strips TFNs, Medicare numbers, payment cards, and password fields before leaving the tab).
- **No `"tabs"` permission and no `<all_urls>` in required permissions** — required `host_permissions` stay strictly limited to `https://www.23verify.com.au/*` and `https://*.syncromsp.com/*`.
- **Enterprise Managed Storage (`managed-schema.json`)** — push `orgSlug`, `appOrigin`, and optional `allowQuickStartTabRead: false` kill-switch silently across technician fleets via Microsoft Intune, Chrome Enterprise, or Edge Group Policy with **zero static secrets**.
- **Revocable per-technician OAuth2 sessions (`chrome.storage.local`)** — technicians sign in once via 23Pass™ Passkey, Google, Microsoft, or Enterprise SSO; tokens never touch `storage.sync` and revoke immediately on sign-out or SCIM/Team offboarding.
- **Zero remote scripts & zero extension analytics** — all JS is compiled directly from TypeScript (`src/*.ts`) with no obfuscation and no telemetry scripts.

## Load Unpacked Locally

1. Install dependencies and build:
   ```bash
   npm ci
   npm run build
   ```
2. Open **`chrome://extensions`** (or **`edge://extensions`**).
3. Toggle **Developer mode** ON (top right).
4. Click **Load unpacked** and select the generated `dist/` directory.
5. Pin **23Verify™ PSA Side Panel**, click the toolbar icon, and click **Sign in with 23Verify™**.
6. Open any Syncro MSP ticket (`https://<your-subdomain>.syncromsp.com/tickets/<id>`) to auto-detect the ticket ID, verify callers/patients/BSBs, and write private internal ticket notes (`hidden: true`, `do_not_email: true`).

## Enterprise Fleet Deployment (Intune / Chrome Enterprise / Edge)

Deploy silently via `ExtensionInstallForcelist` and push Managed Storage policy matching [`managed-schema.json`](./managed-schema.json):

```json
{
  "appOrigin": "https://www.23verify.com.au",
  "orgSlug": "your-msp-slug",
  "allowQuickStartTabRead": true
}
```

Technicians sign in once via **Sign in with 23Verify™** (23Pass™ / Google / Microsoft / Enterprise SSO) — zero shared org secrets to distribute or rotate across Intune / GPO.

## Testing & Verification

```bash
npm run typecheck   # Strict TypeScript check for src/ and tests/
npm test            # Vitest unit, manifest invariant, and production zip verification tests
npm run test:e2e    # Real Chromium Playwright E2E tests + visual screenshot gallery (e2e-screenshots/index.html)
```

Every pull request automatically publishes an inline **E2E Visual Verification** screenshot gallery comment (plus a GitHub Actions Job Summary and downloadable `e2e-visual-screenshots` HTML gallery artifact) so reviewers can inspect every tested Side Panel state directly on GitHub.

## Package for Chrome Web Store & Edge Add-ons

```bash
npm run pack
# Outputs:
#   dist-zip/23verify-chrome-extension-v1.1.0.zip
#   dist-zip/23verify-chrome-extension-v1.1.0.zip.sha256
```

`npm run pack` automatically strips development/localhost `optional_host_permissions` (`dev.23verify.com.au`, `localhost`, `127.0.0.1`) and OS metadata files (`.DS_Store`) from the production store package while keeping `npm run build` (`dist/`) ready for local development and Playwright E2E testing.

## Roadmap

- **Phase A (Shipped — v1.1.0):** Standalone OSS repo, Chrome Web Store & Edge Add-ons hardened production bundle, full unit + Chromium Playwright E2E regression CI with inline visual PR galleries.
- **Phase C (Current — v1.2.0):** Clean-room, click-only **Quick Start** mode for unconnected PSAs & web apps (SuperOps, Kaseya BMS, Gorelo, NinjaOne, Zendesk, Freshservice, Jira SM, ServiceNow, generic CRMs) with in-browser APP 9 redaction firewall, zero-permission Smart Paste, and Intune `allowQuickStartTabRead` kill-switch.
- **Phase B (Incremental):** Native URL-only adapters + encrypted server connectors for Atera, HaloPSA, Datto Autotask, ConnectWise PSA, and additional MSP PSAs as each integration is validated end-to-end.

## Trademarks & Non-Affiliation

23Verify™ and 23Pass™ are trademarks of 23Pass Pty Ltd. Syncro MSP and all other third-party PSA names are trademarks of their respective owners. This extension is an independent integration and is not affiliated with or endorsed by third-party PSA vendors.

## License

Licensed under the [Apache License 2.0](./LICENSE).
