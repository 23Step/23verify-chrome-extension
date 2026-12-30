# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in the **23Verify™ PSA Side Panel** Chrome/Edge extension, please **do not** open a public GitHub issue.

Instead, report it privately via:
- **Email:** [security@23pass.com.au](mailto:security@23pass.com.au)
- **GitHub Private Vulnerability Reporting:** Use **Security → Advisories → Report a vulnerability** on this repository.

We aim to acknowledge reports within 24 hours and provide a remediation timeline within 72 hours.

## Extension Security Invariants

This extension is engineered around strict least-privilege Manifest V3 guarantees enforced automatically in CI:

- **Zero DOM scraping & zero persistent content scripts** — never injects scripts into PSA pages or accesses PSA session cookies.
- **No `"tabs"` permission and no `<all_urls>`** — required `host_permissions` in store builds are limited strictly to `https://www.23verify.com.au/*` and `https://*.syncromsp.com/*`. Unrelated browser tabs are completely invisible to the extension.
- **Zero static secrets in MDM / Group Policy** — `managed-schema.json` accepts only `appOrigin` and `orgSlug`; technicians authenticate individually via revocable 1-click OAuth2 handoff (`v23ext_...`) stored strictly in `chrome.storage.local` (never `storage.sync`).
- **Zero remote scripts & zero third-party analytics** — all JavaScript is bundled cleanly from TypeScript with no remote code execution and no session-recording telemetry inside the extension.
- **Reproducible release packages** — every GitHub Release publishes the Chrome Web Store / Edge Add-ons `.zip` alongside its SHA-256 checksum so MSP security teams can verify the store build against public source.
