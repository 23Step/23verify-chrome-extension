# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in the **23Verify™ PSA Side Panel** Chrome/Edge extension, please **do not** open a public GitHub issue.

Instead, report it privately via:
- **Email:** [security@23pass.com.au](mailto:security@23pass.com.au)
- **GitHub Private Vulnerability Reporting:** Use **Security → Advisories → Report a vulnerability** on this repository.

We aim to acknowledge reports within 24 hours and provide a remediation timeline within 72 hours.

## Extension Security Invariants

This extension is engineered around strict least-privilege Manifest V3 guarantees enforced automatically in CI:

- **Zero persistent content scripts & zero DOM scraping on Syncro MSP** — never injects persistent scripts into PSA pages or accesses PSA session cookies.
- **Click-only Quick Start with in-browser APP 9 firewall** — optional Quick Start tab reading runs strictly on explicit user gesture (`Alt+Shift+V`, right-click context menu, or one-time per-hostname grant), skips password/hidden/payment fields, strips Australian TFNs, Medicare numbers, and payment card PANs locally *before* leaving the tab, and never transmits raw page HTML or text to 23Verify servers.
- **No `"tabs"` permission and no `<all_urls>` in required permissions** — required `host_permissions` stay strictly limited to `https://www.23verify.com.au/*` and `https://*.syncromsp.com/*`.
- **Zero static secrets in MDM / Group Policy** — `managed-schema.json` accepts only `appOrigin`, `orgSlug`, and the optional `allowQuickStartTabRead` kill-switch (`false` disables Quick Start tab reading fleet-wide). Technicians authenticate individually via revocable 1-click OAuth2 handoff (`v23ext_...`) stored strictly in `chrome.storage.local` (never `storage.sync`).
- **Zero remote scripts & zero third-party analytics** — all JavaScript is bundled cleanly from TypeScript with no remote code execution and no session-recording telemetry inside the extension.
- **Reproducible release packages** — every GitHub Release publishes the Chrome Web Store / Edge Add-ons `.zip` alongside its SHA-256 checksum so MSP security teams can verify the store build against public source.
