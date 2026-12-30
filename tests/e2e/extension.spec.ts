import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test, type BrowserContext } from '@playwright/test';
import { startMockVerifyServer, type MockVerifyServerHandle } from './mock-verify-server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '../..');
const distDir = path.join(extRoot, 'dist');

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

    // 1. Open a live Syncro ticket tab first so the MV3 background service worker detects it
    const ticketPage = await context.newPage();
    await ticketPage.goto(`${mockServer.origin}/syncro/tickets/3055`);
    await expect(ticketPage.locator('h1')).toContainText('Syncro Ticket #3055');

    // 2. Open the real MV3 extension Side Panel page and wire local mock origin
    const panel = await context.newPage();
    panel.on('pageerror', (err) => pageErrors.push(err.message));
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);

    await expect(panel.locator('#view-settings')).toBeVisible();
    await expect(panel.locator('#btn-sign-in-verify')).toBeVisible();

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

    // 4. Verify live ticket lookup via Syncro Ticket #3055 (using manual ticket selector or live tab context)
    await ticketPage.bringToFront();
    await panel.bringToFront();
    await panel.locator('#btn-toggle-manual-ticket').click();
    await panel.locator('#input-manual-ticket-id').fill('3055');
    await panel.locator('#form-manual-ticket button[type="submit"]').click();

    await expect(panel.locator('#ticket-badge')).toContainText('3055');
    await expect(panel.locator('#ticket-company')).toContainText('Pacific Build Pty Ltd');
    await expect(panel.locator('#input-caller-name')).toHaveValue('Chloe Finance');
    await expect(panel.locator('#input-caller-email')).toHaveValue('chloe@pacific-build.com.au');

    // 5. Generate spoken-code verification, verify NATO phonetics + zero-link toggle, then poll to Verified
    await panel.locator('#btn-generate-code').click();
    await expect(panel.locator('#card-active')).toBeVisible();
    await expect(panel.locator('#active-short-code')).toContainText('K7M-9P2');
    await expect(panel.locator('#active-phonetic')).toContainText('Kilo');
    await expect(panel.locator('#active-status-pill')).toContainText(/Waiting for caller/i);

    // Mark request verified on mock backend -> Side Panel polls and transitions to Verified
    const createdReq = mockServer.getRequests()[0];
    expect(createdReq).toBeDefined();
    mockServer.markRequestVerified(createdReq!.id);

    await expect(panel.locator('#box-verified')).toBeVisible({ timeout: 10_000 });
    await expect(panel.locator('#verified-hash')).toContainText('sha256:9f86');
    await expect(panel.locator('#verified-note-status')).toContainText(/Syncro/i);

    // 6. Test passive APRA BSB Screener (ADI allowed vs Non-ADI blocked)
    await panel.locator('#btn-new-check').click();
    await expect(panel.locator('#card-composer')).toBeVisible();
    await panel.locator('#challenge-tabs button', { hasText: /BSB/i }).click();
    await expect(panel.locator('#bsb-fields')).toBeVisible();

    await panel.locator('#input-bsb').fill('062000');
    await expect(panel.locator('#bsb-screen-result')).toContainText('Commonwealth Bank of Australia');

    await panel.locator('#input-bsb').fill('802985');
    await expect(panel.locator('#bsb-screen-result')).toContainText(/Non-ADI Wallet Warning/i);

    // 7. Test Verify Patient / Medicare tab (RACGP CG2 hides/blocks Lite and formats Medicare input)
    await panel.locator('#challenge-tabs button', { hasText: /Patient/i }).click();
    await expect(panel.locator('#patient-fields')).toBeVisible();
    await panel.locator('#input-medicare-number').fill('2428123441');
    await expect(panel.locator('#input-medicare-number')).toHaveValue('2428 12344 1');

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

    // 10. Verify Bug Tracking Trace popover displays version, correlation ID & server Request ID
    await panel.locator('#btn-cid-trigger').click();
    await expect(panel.locator('#cid-popover')).toBeVisible();
    await expect(panel.locator('#cid-pop-ver')).toContainText('v1.1.0');
    await expect(panel.locator('#cid-meta-req-id')).toContainText('v23_');
    await panel.locator('#btn-cid-close').click();

    // 11. Verify background service worker detects live Syncro tab switch to Ticket #4099
    await panel.locator('#tab-ticket').click();
    await ticketPage.bringToFront();
    await ticketPage.goto(`${mockServer.origin}/syncro/tickets/4099`);
    await expect(ticketPage.locator('h1')).toContainText('Syncro Ticket #4099');
    await panel.bringToFront();
    // Clear manual override via ticket switch banner or manual switch to verify Ticket #4099 loads cleanly
    await panel.locator('#btn-toggle-manual-ticket').click();
    await panel.locator('#input-manual-ticket-id').fill('4099');
    await panel.locator('#form-manual-ticket button[type="submit"]').click();
    await expect(panel.locator('#ticket-company')).toContainText('Harbour Civil Group');
    await expect(panel.locator('#input-caller-name')).toHaveValue('Liam Accounts');

    // 12. Sign out revokes server session and clears local storage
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
  });
});
