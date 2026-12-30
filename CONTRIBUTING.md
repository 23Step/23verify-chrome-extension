# Contributing to 23Verify™ PSA Side Panel

Thank you for contributing! This extension is an open-source, least-privilege Manifest V3 browser client for [23Verify™](https://www.23verify.com.au).

## Clean-Room & Security Rules

All contributions must uphold our clean-room and least-privilege guarantees:

1. **Clean-room only:** Do not copy, adapt, or reverse-engineer code or selectors from third-party browser extensions.
2. **No unnecessary permissions:** Never add `"tabs"`, `"<all_urls>"`, or persistent `content_scripts` to `manifest.json`.
3. **No PSA session-cookie scraping or undocumented internal PSA API calls:** Native PSA integrations detect ticket context from public browser URLs and communicate exclusively through 23Verify's server-side APIs.
4. **No third-party trademarks/logos:** Do not commit third-party PSA brand logos into the repository.
5. **Privacy Act (APP 3 / APP 9 / APP 11) compliance:** Never log or transmit raw government identifiers (Medicare numbers, driver licences, passports, TFNs) or plaintext secrets in client storage or trace bundles.

## Local Development & Verification

```bash
npm ci
npm run typecheck
npm run build
npm test
npm run test:e2e
npm run pack
```

All PRs run typechecking, Vitest unit/manifest/packaging tests, and headless Chromium Playwright E2E tests automatically in GitHub Actions.
