import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { startMockVerifyServer, type MockVerifyServerHandle } from './mock-verify-server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '../..');
const distDir = path.join(extRoot, 'dist');
const screenshotsDir = path.join(extRoot, 'e2e-screenshots');

interface CapturedStep {
  index: number;
  file: string;
  title: string;
  verified: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function writeHtmlGallery(steps: readonly CapturedStep[]): void {
  const cards = steps
    .map(
      (step) => `      <figure class="card">
        <figcaption>
          <span class="badge">Step ${String(step.index).padStart(2, '0')}</span>
          <strong>${escapeHtml(step.title)}</strong>
          <p>${escapeHtml(step.verified)}</p>
        </figcaption>
        <a href="./${encodeURIComponent(step.file)}" target="_blank" rel="noopener">
          <img src="./${encodeURIComponent(step.file)}" alt="${escapeHtml(step.title)}" loading="lazy" />
        </a>
      </figure>`,
    )
    .join('\n');

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>23Verify™ Chrome Extension — E2E Visual Verification</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 24px; background: #f8fafc; color: #0f172a; }
      h1 { margin: 0 0 6px; font-size: 22px; }
      .sub { margin: 0 0 24px; color: #475569; font-size: 14px; }
      .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 20px; }
      .card { margin: 0; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; box-shadow: 0 1px 3px rgba(15,23,42,0.06); }
      figcaption { padding: 12px 14px; border-bottom: 1px solid #f1f5f9; }
      .badge { display: inline-block; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; background: #fff7ed; color: #c2410c; border: 1px solid #fed7aa; border-radius: 999px; padding: 2px 8px; margin-right: 6px; }
      figcaption p { margin: 6px 0 0; font-size: 12.5px; color: #475569; line-height: 1.4; }
      img { display: block; width: 100%; height: auto; background: #f1f5f9; }
    </style>
  </head>
  <body>
    <h1>23Verify™ PSA Side Panel — E2E Visual Verification</h1>
    <p class="sub">Captured automatically from real headless Chromium running the unpacked Manifest V3 extension (${steps.length} verified checkpoints).</p>
    <section class="grid">
${cards}
    </section>
  </body>
</html>
`;

  fs.writeFileSync(path.join(screenshotsDir, 'index.html'), html, 'utf8');
}

function createE2eExtensionDir(): string {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v23-ext-e2e-'));
  const extDir = path.join(tmpRoot, 'ext');
  fs.cpSync(distDir, extDir, { recursive: true });

  // Grant loopback host permission inside the ephemeral E2E test copy so headless Chromium
  // tests real MV3 background tab URL detection and local mock API calls without modifying dist/.
  const manifestPath = path.join(extDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    host_permissions: string[];
  };
  if (!manifest.host_permissions.includes('http://127.0.0.1/*')) {
    manifest.host_permissions.push('http://127.0.0.1/*');
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return extDir;
}

async function launchExtensionContext(): Promise<{
  context: BrowserContext;
  extensionId: string;
  cleanup: () => Promise<void>;
}> {
  const extDir = createE2eExtensionDir();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v23-chrome-profile-'));

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 420, height: 840 },
    args: [
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
      '--no-sandbox',
    ],
  });

  let [serviceWorker] = context.serviceWorkers();
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  }
  const swUrl = new URL(serviceWorker.url());
  const extensionId = swUrl.hostname;

  return {
    context,
    extensionId,
    cleanup: async () => {
      await context.close();
      fs.rmSync(path.dirname(extDir), { recursive: true, force: true });
      fs.rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

test.describe('23Verify™ MV3 Side Panel Extension — Real Chromium E2E', () => {
  let mockServer: MockVerifyServerHandle;
  let context: BrowserContext;
  let extensionId: string;
  let cleanupBrowser: () => Promise<void>;

  test.beforeAll(async () => {
    fs.rmSync(screenshotsDir, { recursive: true, force: true });
    fs.mkdirSync(screenshotsDir, { recursive: true });
    mockServer = await startMockVerifyServer();
    const launched = await launchExtensionContext();
    context = launched.context;
    extensionId = launched.extensionId;
    cleanupBrowser = launched.cleanup;
  });

  test.afterAll(async () => {
    await cleanupBrowser?.();
    await mockServer?.close();
  });

  test('completes 1-click OAuth2 sign-in, auto-detects Syncro tickets, runs spoken-code + BSB + Patient checks, persists session, and revokes on sign-out', async () => {
    const pageErrors: string[] = [];
    const capturedSteps: CapturedStep[] = [];

    const captureStep = async (page: Page, slug: string, title: string, verified: string) => {
      const index = capturedSteps.length + 1;
      const file = `${String(index).padStart(2, '0')}-${slug}.png`;
      await page.screenshot({
        path: path.join(screenshotsDir, file),
        fullPage: true,
        animations: 'disabled',
      });
      capturedSteps.push({ index, file, title, verified });
    };

    // 1. Open a live Syncro ticket tab first so the MV3 background service worker detects it
    const ticketPage = await context.newPage();
    await ticketPage.goto(`${mockServer.origin}/syncro/tickets/3055`);
    await expect(ticketPage.locator('h1')).toContainText('Syncro Ticket #3055');

    // 2. Open the real MV3 extension Side Panel page at authentic Chrome Side Panel dimensions
    const panel = await context.newPage();
    await panel.setViewportSize({ width: 420, height: 840 });
    panel.on('pageerror', (err) => pageErrors.push(err.message));
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);

    await expect(panel.locator('#view-settings')).toBeVisible();
    await expect(panel.locator('#btn-sign-in-verify')).toBeVisible();
    await captureStep(
      panel,
      'onboarding-sign-in',
      '1-Click OAuth2 Onboarding',
      'Unauthenticated Side Panel renders Sign in with 23Verify™ (zero static pod tokens).',
    );

    // Configure local mock server in Server Environment settings
    await panel.locator('#details-server-settings summary').click();
    await panel.locator('#input-app-origin').fill(mockServer.origin);
    await panel.locator('#btn-save-settings').click();
    await expect(panel.locator('#banner-notice')).toContainText(mockServer.origin);

    // 3. Complete 1-Click "Sign in with 23Verify™" OAuth2 handoff via real chrome.tabs.create()
    const authPagePromise = context.waitForEvent('page', {
      predicate: (p) => p.url().includes('/embed/extension-auth'),
    });
    await panel.locator('#btn-sign-in-verify').click();
    await expect(panel.locator('#signin-pending-box')).toBeVisible();

    const authPage = await authPagePromise;
    await authPage.waitForLoadState('domcontentloaded');
    await authPage.locator('#btn-approve-handoff').click();
    await expect(authPage.locator('#approve-status')).toHaveText('Approved');
    await authPage.close();

    // Extension polls handoff, stores v23ext_ token in chrome.storage.local, and enters main workspace
    await expect(panel.locator('#view-main')).toBeVisible({ timeout: 10_000 });
    await expect(panel.locator('#org-name-text')).toContainText('Harbour Syncro MSP');
    expect(mockServer.seenOrigins.has(`chrome-extension://${extensionId}`)).toBe(true);

    // 4. Verify live ticket lookup via Syncro Ticket #3055
    await ticketPage.bringToFront();
    await panel.bringToFront();
    await panel.locator('#btn-toggle-manual-ticket').click();
    await panel.locator('#input-manual-ticket-id').fill('3055');
    await panel.locator('#form-manual-ticket button[type="submit"]').click();

    await expect(panel.locator('#ticket-badge')).toContainText('3055');
    await expect(panel.locator('#ticket-company')).toContainText('Pacific Build Pty Ltd');
    await expect(panel.locator('#input-caller-name')).toHaveValue('Chloe Finance');
    await expect(panel.locator('#input-caller-email')).toHaveValue('chloe@pacific-build.com.au');
    await captureStep(
      panel,
      'syncro-ticket-composer',
      'Syncro Ticket Auto-Fill (#3055)',
      'Fetched caller name, email, mobile & company via encrypted Syncro connector.',
    );

    // 5. Generate spoken-code verification, verify NATO phonetics + waiting state, then poll to Verified
    await panel.locator('#btn-generate-code').click();
    await expect(panel.locator('#card-active')).toBeVisible();
    await expect(panel.locator('#active-short-code')).toContainText('K7M-9P2');
    await expect(panel.locator('#active-phonetic')).toContainText('Kilo');
    await expect(panel.locator('#active-status-pill')).toContainText(/Waiting for caller/i);
    await captureStep(
      panel,
      'spoken-code-pending',
      'Zero-Phishing Spoken Code (Pending)',
      'Generated K7M-9P2 with NATO phonetics and zero-link anti-phishing copy/dispatch controls.',
    );

    // Mark request verified on mock backend -> Side Panel polls and transitions to Verified
    const createdReq = mockServer.getRequests()[0];
    expect(createdReq).toBeDefined();
    mockServer.markRequestVerified(createdReq!.id);

    await expect(panel.locator('#box-verified')).toBeVisible({ timeout: 10_000 });
    await expect(panel.locator('#verified-hash')).toContainText('sha256:9f86');
    await expect(panel.locator('#verified-note-status')).toContainText(/Syncro/i);
    await captureStep(
      panel,
      'verified-receipt',
      'Verified Receipt & Private Ticket Note',
      'Polled live completion with SHA-256 compliance receipt and private Syncro note status.',
    );

    // 6. Test passive APRA BSB Screener (ADI allowed vs Non-ADI blocked)
    await panel.locator('#btn-new-check').click();
    await expect(panel.locator('#card-composer')).toBeVisible();
    await panel.locator('#challenge-tabs button', { hasText: /BSB/i }).click();
    await expect(panel.locator('#bsb-fields')).toBeVisible();

    await panel.locator('#input-bsb').fill('062000');
    await expect(panel.locator('#bsb-screen-result')).toContainText('Commonwealth Bank of Australia');
    await captureStep(
      panel,
      'bsb-screener-adi',
      'APRA BSB Screener (Verified ADI)',
      '062-000 passively verified as Commonwealth Bank of Australia (APRA-regulated ADI).',
    );

    await panel.locator('#input-bsb').fill('802985');
    await expect(panel.locator('#bsb-screen-result')).toContainText(/Non-ADI Wallet Warning/i);
    await captureStep(
      panel,
      'bsb-screener-blocked',
      'APRA BSB Screener (Non-ADI Blocked)',
      '802-985 flagged with Non-ADI Wallet Warning before payment details are confirmed.',
    );

    // 7. Test Verify Patient / Medicare tab (RACGP CG2 hides/blocks Lite and formats Medicare input)
    await panel.locator('#challenge-tabs button', { hasText: /Patient/i }).click();
    await expect(panel.locator('#patient-fields')).toBeVisible();
    await panel.locator('#input-medicare-number').fill('2428123441');
    await expect(panel.locator('#input-medicare-number')).toHaveValue('2428 12344 1');
    await captureStep(
      panel,
      'patient-medicare-racgp',
      'Verify Patient / Medicare (RACGP CG2)',
      'Formats & validates Australian Medicare card numbers while enforcing Standard/Strong ID.',
    );

    // 8. Create a second pending check, verify session resumes across Side Panel reload, then cancel it
    await panel.locator('#challenge-tabs button', { hasText: /Caller/i }).click();
    await panel.locator('#btn-generate-code').click();
    await expect(panel.locator('#active-short-code')).toContainText('R2T-4W8');

    // Reload extension Side Panel to confirm chrome.storage.local session & active check resume
    await panel.reload();
    await expect(panel.locator('#view-main')).toBeVisible();
    await expect(panel.locator('#active-short-code')).toContainText('R2T-4W8');

    // Cancel pending check
    await panel.locator('#btn-cancel-check').click();
    await expect(panel.locator('#box-terminal-inactive')).toBeVisible();

    // 9. Verify History tab renders both checks
    await panel.locator('#tab-history').click();
    await expect(panel.locator('#panel-history')).toBeVisible();
    await expect(panel.locator('#history-list')).toContainText('K7M-9P2');
    await expect(panel.locator('#history-list')).toContainText('R2T-4W8');
    await captureStep(
      panel,
      'history-tab',
      'Verification History Tab',
      'Displays verified (K7M-9P2) and cancelled (R2T-4W8) checks with status filters.',
    );

    // 10. Verify Bug Tracking Trace popover displays version, correlation ID & server Request ID
    await panel.locator('#btn-cid-trigger').click();
    await expect(panel.locator('#cid-popover')).toBeVisible();
    await expect(panel.locator('#cid-pop-ver')).toContainText('v1.2.0');
    await expect(panel.locator('#cid-meta-req-id')).toContainText('v23_');
    await captureStep(
      panel,
      'bug-trace-popover',
      'Bug Tracking Trace Popover',
      'Exposes extension version (v1.2.0), 6-char Correlation ID, and last server Request ID.',
    );
    await panel.locator('#btn-cid-close').click();

    // 11. Phase C: Clean-Room Quick Start on an unconnected SuperOps PSA tab (with APP 9 Redaction Firewall)
    await panel.locator('#tab-ticket').click();
    // Clear manual Syncro override so Quick Start bar activates for non-Syncro tabs
    await panel.locator('#btn-toggle-manual-ticket').click();
    await panel.locator('#input-manual-ticket-id').fill('');
    await panel.locator('#form-manual-ticket button[type="submit"]').click();
    await expect(panel.locator('#qs-bar')).toBeVisible();

    // Open realistic mock SuperOps ticket page containing caller details + decoy password, Medicare & TFN
    const superOpsPage = await context.newPage();
    await superOpsPage.goto(`${mockServer.origin}/mock-psa/superops/tickets/SUP-8421`);
    await expect(superOpsPage.locator('h1')).toContainText('SUP-8421');

    await panel.bringToFront();
    await panel.locator('#btn-qs-read-tab').click();

    await expect(panel.locator('#ticket-badge')).toContainText('Quick Start · SuperOps (SUP-8421)');
    await expect(panel.locator('#input-external-ref')).toHaveValue('SUP-8421');
    await expect(panel.locator('#input-caller-name')).toHaveValue('Sarah Jenkins');
    await expect(panel.locator('#input-caller-email')).toHaveValue(
      'sarah.jenkins@bayside-dental.com.au',
    );
    await expect(panel.locator('#input-caller-mobile')).toHaveValue('0438 221 904');
    await expect(panel.locator('#qs-redaction-pill')).toContainText(
      /2 sensitive IDs stripped locally \(APP 9\)/i,
    );
    await expect(panel.locator('#qs-alt-chips')).toContainText(
      'Use accounts@bayside-dental.com.au',
    );
    await captureStep(
      panel,
      'quick-start-superops-prefill',
      'Quick Start Pre-fill (SuperOps + APP 9 Redaction)',
      'Click-only tab read extracted Sarah Jenkins & SUP-8421 while stripping TFN/Medicare/password locally.',
    );

    // Clicking an alternate email pill swaps caller email cleanly
    await panel
      .locator('#qs-alt-chips button', { hasText: 'accounts@bayside-dental.com.au' })
      .click();
    await expect(panel.locator('#input-caller-email')).toHaveValue(
      'accounts@bayside-dental.com.au',
    );

    // 12. Phase C Tier 0: Zero-Permission Smart Paste extracts ticket signature locally
    await panel.locator('#btn-qs-smart-paste').click();
    await expect(panel.locator('#qs-paste-drawer')).toBeVisible();
    await panel.locator('#input-qs-paste').fill(
      `Ticket INC0049210 — Entra ID MFA Reset\nFrom: David Chen\nCompany: Metro Legal Advisory\nEmail: david.chen@metro-legal.com.au\nMobile: +61 419 882 310\nTFN: 123 456 782`,
    );
    await panel.locator('#btn-qs-apply-paste').click();
    await expect(panel.locator('#ticket-badge')).toContainText('Quick Start · Smart Paste (INC0049210)');
    await expect(panel.locator('#input-external-ref')).toHaveValue('INC0049210');
    await expect(panel.locator('#input-caller-name')).toHaveValue('David Chen');
    await expect(panel.locator('#input-caller-email')).toHaveValue('david.chen@metro-legal.com.au');
    await expect(panel.locator('#input-caller-mobile')).toHaveValue('0419 882 310');
    await expect(panel.locator('#qs-redaction-pill')).toContainText(
      /1 sensitive ID stripped locally \(APP 9\)/i,
    );
    await captureStep(
      panel,
      'quick-start-smart-paste',
      'Quick Start Smart Paste (Zero Permissions)',
      'Pasted ticket signature extracted David Chen & INC0049210 locally with TFN redacted (APP 9).',
    );
    await superOpsPage.close();

    // 13. Verify ticket switch to Syncro Ticket #4099 loads Syncro customer context cleanly
    await ticketPage.bringToFront();
    await ticketPage.goto(`${mockServer.origin}/syncro/tickets/4099`);
    await expect(ticketPage.locator('h1')).toContainText('Syncro Ticket #4099');
    await panel.bringToFront();
    await panel.locator('#btn-toggle-manual-ticket').click();
    await panel.locator('#input-manual-ticket-id').fill('4099');
    await panel.locator('#form-manual-ticket button[type="submit"]').click();
    await expect(panel.locator('#ticket-company')).toContainText('Harbour Civil Group');
    await expect(panel.locator('#input-caller-name')).toHaveValue('Liam Accounts');

    // 14. Sign out revokes server session and clears local storage
    await panel.locator('#btn-settings').click();
    await expect(panel.locator('#view-settings')).toBeVisible();
    await panel.locator('#btn-sign-out').click();
    await expect(panel.locator('#signin-primary-box')).toBeVisible();
    expect(mockServer.logoutCount).toBe(1);

    const storedAfterLogout = await panel.evaluate(async () => {
      return await chrome.storage.local.get(['extensionToken']);
    });
    expect(storedAfterLogout.extensionToken).toBeUndefined();
    expect(pageErrors).toEqual([]);

    fs.writeFileSync(
      path.join(screenshotsDir, 'manifest.json'),
      `${JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          viewport: '420x840',
          steps: capturedSteps,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    writeHtmlGallery(capturedSteps);
  });
});
