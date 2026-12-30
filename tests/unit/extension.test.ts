import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ExtensionApiError,
  createPodApiClient,
  pollExtensionAuth,
  startExtensionAuth,
} from '../../src/api-client.js';
import { buildCopyBlurb, formatSpokenCodePhonetic } from '../../src/blurb.js';
import {
  buildFallbackExtensionCatalog,
  getExtensionAllowedStrengths,
  renderExtensionActionSummary,
  renderExtensionFieldValue,
  resolveExtensionBuiltinFieldMode,
  resolveSelectedExtensionChallenge,
} from '../../src/challenges.js';
import {
  VERIFY23_CORRELATION_HEADER,
  VERIFY23_REQUEST_ID_HEADER,
  formatExtensionBugReportBundle,
  generateShortCorrelationId,
  getExtensionVersion,
  getLastServerRequestId,
  getOrCreateExtensionCorrelationId,
  normalizeShortCorrelationId,
  resetExtensionTraceStateForTests,
} from '../../src/correlation.js';
import {
  formatAustralianMedicareInput,
  maskAustralianMedicareNumber,
  normalizeAustralianMedicareNumber,
} from '../../src/medicare.js';
import { detectPsaContextFromUrl, isSameDetectedContext } from '../../src/psa-url-detector.js';
import {
  COMPOSE_SELECTION_SENTINEL,
  MAX_SELECTED_TICKETS_MEMORY,
  buildOrgSessionKey,
  createDefaultSessionState,
  formatRelativeTime,
  getOtherPendingRequests,
  getVerifyKindLabel,
  getVerifyStatusLabel,
  mergeRequestIntoList,
  recordTicketSelection,
  resolveInitialRequestForTicket,
  sanitizePersistedSessionState,
  upsertActivePendingList,
} from '../../src/session-state.js';
import {
  DEFAULT_VERIFY_ORIGIN,
  isValidExtensionTokenFormat,
  normalizeVerifyAppOrigin,
} from '../../src/storage.js';
import type { SurfaceChallengeOption, VerifyRequestPublicDto } from '../../src/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '../..');

function makeRequest(overrides: Partial<VerifyRequestPublicDto> = {}): VerifyRequestPublicDto {
  return {
    id: overrides.id ?? 'vreq_1',
    short_code: overrides.short_code ?? 'K7M-9P2',
    kind: overrides.kind ?? 'caller_verify',
    status: overrides.status ?? 'pending',
    action_summary: overrides.action_summary ?? 'Verify caller',
    external_ref: overrides.external_ref ?? 'T-3055',
    confirm_url: overrides.confirm_url ?? 'https://www.23verify.com.au/c/K7M-9P2',
    required_strength: overrides.required_strength ?? 'standard',
    expires_at: overrides.expires_at ?? new Date(Date.now() + 30 * 60_000).toISOString(),
    created_at: overrides.created_at ?? new Date().toISOString(),
    psa_provider: overrides.psa_provider ?? 'syncro',
    psa_ticket_id: overrides.psa_ticket_id ?? '3055',
    ...overrides,
  };
}

describe('23Verify™ Chrome & Edge MV3 Extension — Unit & Security Invariants', () => {
  it('detects Syncro MSP ticket URLs accurately and rejects spoofed or non-Syncro hosts', () => {
    expect(detectPsaContextFromUrl('https://harbour.syncromsp.com/tickets/3055')).toEqual({
      provider: 'syncro',
      onPsaDomain: true,
      subdomain: 'harbour',
      ticketId: '3055',
      source: 'syncro_cloud',
    });

    expect(
      detectPsaContextFromUrl('https://acme-msp.syncromsp.com/tickets/98765/edit?tab=notes#top'),
    ).toEqual({
      provider: 'syncro',
      onPsaDomain: true,
      subdomain: 'acme-msp',
      ticketId: '98765',
      source: 'syncro_cloud',
    });

    expect(detectPsaContextFromUrl('https://harbour.syncromsp.com/tickets')).toEqual({
      provider: 'syncro',
      onPsaDomain: true,
      subdomain: 'harbour',
      ticketId: null,
      source: 'syncro_cloud',
    });

    expect(detectPsaContextFromUrl('http://127.0.0.1:4199/syncro/tickets/3055')).toEqual({
      provider: 'syncro',
      onPsaDomain: true,
      subdomain: 'sandbox',
      ticketId: '3055',
      source: 'local_sandbox',
    });

    expect(
      isSameDetectedContext(
        detectPsaContextFromUrl('https://harbour.syncromsp.com/tickets/3055'),
        detectPsaContextFromUrl('https://harbour.syncromsp.com/tickets/3055?tab=notes'),
      ),
    ).toBe(true);

    for (const untrusted of [
      'http://harbour.syncromsp.com/tickets/3055',
      'https://evil-syncromsp.com/tickets/3055',
      'https://harbour.syncromsp.com.evil.example/tickets/3055',
      'https://mail.google.com/mail/u/0/#inbox',
      'https://www.commbank.com.au/',
      'javascript:alert(1)',
      '',
      null,
    ]) {
      expect(detectPsaContextFromUrl(untrusted)).toEqual({
        provider: null,
        onPsaDomain: false,
        subdomain: null,
        ticketId: null,
        source: 'none',
      });
    }
  });

  it('enforces zero-link anti-phishing blurbs, NATO phonetics, origin allowlisting, token validation, and APP 9 Medicare masking', () => {
    const zeroLink = buildCopyBlurb({
      orgName: 'Harbour IT MSP',
      shortCode: 'K7M-9P2',
      confirmUrl: 'https://www.23verify.com.au/c/K7M-9P2',
      codeDomain: 'https://23verify.com.au',
      actionSummary: 'Reset Microsoft 365 MFA',
      externalRef: 'T-3055',
      mode: 'zero_link',
    });
    expect(zeroLink).toContain('23verify.com.au');
    expect(zeroLink).toContain('K7M-9P2');
    expect(zeroLink).not.toMatch(/https?:\/\//i);

    const standard = buildCopyBlurb({
      orgName: 'Harbour IT MSP',
      shortCode: 'K7M-9P2',
      confirmUrl: 'https://www.23verify.com.au/c/K7M-9P2',
      codeDomain: 'https://23verify.com.au',
      actionSummary: 'Reset Microsoft 365 MFA',
      mode: 'standard',
    });
    expect(standard).toContain('https://www.23verify.com.au/c/K7M-9P2');
    expect(formatSpokenCodePhonetic('K7M-9P2')).toBe('Kilo · 7 · Mike — 9 · Papa · 2');

    expect(normalizeVerifyAppOrigin('https://www.23verify.com.au/')).toBe(DEFAULT_VERIFY_ORIGIN);
    expect(normalizeVerifyAppOrigin('https://dev.23verify.com.au')).toBe('https://dev.23verify.com.au');
    expect(normalizeVerifyAppOrigin('http://127.0.0.1:5174')).toBe('http://127.0.0.1:5174');
    expect(normalizeVerifyAppOrigin('https://phishing.example.com')).toBe(DEFAULT_VERIFY_ORIGIN);

    expect(isValidExtensionTokenFormat('v23ext_' + 'a'.repeat(32))).toBe(true);
    expect(isValidExtensionTokenFormat('v23pod_AbCd1234EfGh5678')).toBe(false);
    expect(isValidExtensionTokenFormat('sk_verify_not_an_ext_token')).toBe(false);

    expect(formatAustralianMedicareInput('2428123441')).toBe('2428 12344 1');
    const medOk = normalizeAustralianMedicareNumber('2428 12344 1');
    expect(medOk.ok).toBe(true);
    if (medOk.ok) {
      expect(medOk.issueNumber).toBe(1);
      expect(maskAustralianMedicareNumber(medOk.digits10, '2')).toBe('•••• •••44 1 / IRN 2');
    }
    expect(normalizeAustralianMedicareNumber('2428 12345 1').ok).toBe(false);
    expect(normalizeAustralianMedicareNumber('1428 12343 1').ok).toBe(false);
  });

  it('resolves challenge policies, strengths, and custom playbook template variables', () => {
    const fallback = buildFallbackExtensionCatalog(true);
    expect(fallback.items.map((i) => i.id)).toEqual([
      'caller_verify',
      'bsb_verify',
      'action_approval',
      'patient_verify',
    ]);

    const patientOpt = resolveSelectedExtensionChallenge(fallback, 'builtin:patient_verify');
    expect(patientOpt?.kind).toBe('patient_verify');
    expect(getExtensionAllowedStrengths(fallback, 'patient_verify')).toEqual([
      'standard',
      'strong',
    ]);

    const customOption: SurfaceChallengeOption = {
      type: 'custom',
      id: 'tpl_mfa_reset',
      kind: 'action_approval',
      label: 'M365 MFA Reset',
      description: 'Require Strong 3FA before resetting MFA',
      action_summary_template: 'Reset M365 MFA for {{company_name}} ({{ticket_number}}) {{caller_name}}',
      default_strength: 'strong',
      require_hardware_key: false,
      allow_biometric: true,
      biometric_only: false,
      allowed_countries: ['AU'],
      require_medicare: false,
      allow_returning_passkey: true,
      min_age: null,
      expires_in_minutes: 15,
      builtin_fields: { amount_aud: 'hidden', caller_name: 'readonly' },
      fields: [{ label: 'Company', default_value: '{{company_name}}', required: true }],
      allow_ad_hoc_custom_fields: false,
    };

    const ticketCtx = {
      psa_provider: 'syncro',
      ticket_id: '3055',
      ticket_number: 'T-3055',
      unsaved_ticket: false,
      lookup_source: 'psa_api' as const,
      lookup_warning: null,
      caller_name: 'Chloe Finance',
      caller_email: 'chloe@pacific-build.com.au',
      caller_mobile: '0414 555 888',
      company_name: 'Pacific Build Pty Ltd',
      ticket_summary: 'Reset MFA',
      tech_name: 'Alex',
    };

    // Action summaries intentionally strip caller PII tokens ({{caller_name}}) while resolving ticket metadata
    expect(
      renderExtensionActionSummary(customOption.action_summary_template, ticketCtx, '3055'),
    ).toBe('Reset M365 MFA for Pacific Build Pty Ltd (T-3055)');
    expect(renderExtensionFieldValue('{{company_name}}', ticketCtx, '3055')?.value).toBe(
      'Pacific Build Pty Ltd',
    );
    expect(resolveExtensionBuiltinFieldMode(customOption, 'amount_aud')).toBe('hidden');
    expect(resolveExtensionBuiltinFieldMode(customOption, 'caller_name')).toBe('readonly');
  });

  it('persists and sanitizes multi-verify ticket resume state cleanly', () => {
    const orgKey = buildOrgSessionKey('https://www.23verify.com.au', 'harbour-msp');
    let state = createDefaultSessionState(orgKey);

    for (let i = 1; i <= MAX_SELECTED_TICKETS_MEMORY + 5; i++) {
      state = recordTicketSelection(state, String(i), `vreq_${i}`);
    }
    expect(Object.keys(state.selectedByTicket).length).toBeLessThanOrEqual(
      MAX_SELECTED_TICKETS_MEMORY,
    );

    const pendingReq = makeRequest({ id: 'vreq_open', status: 'pending' });
    const verifiedReq = makeRequest({ id: 'vreq_done', status: 'verified' });
    const merged = mergeRequestIntoList([verifiedReq], pendingReq);
    expect(merged[0]?.id).toBe('vreq_open');

    expect(
      resolveInitialRequestForTicket({
        ticketId: '3055',
        ticketRequests: [verifiedReq, pendingReq],
        activeRequests: [pendingReq],
        session: recordTicketSelection(
          createDefaultSessionState(orgKey),
          '3055',
          COMPOSE_SELECTION_SENTINEL,
        ),
      }),
    ).toEqual({ kind: 'compose' });

    expect(
      resolveInitialRequestForTicket({
        ticketId: '3055',
        ticketRequests: [verifiedReq, pendingReq],
        activeRequests: [pendingReq],
        session: createDefaultSessionState(orgKey),
      }),
    ).toEqual({ kind: 'request', request: pendingReq });

    const activeList = upsertActivePendingList([], pendingReq);
    expect(getOtherPendingRequests(activeList, '3055', null)).toHaveLength(0);
    expect(getOtherPendingRequests(activeList, '9999', null)).toHaveLength(1);

    const sanitized = sanitizePersistedSessionState(
      { orgKey, activeTab: 'invalid', blurbMode: 'bad', selectedByTicket: { '3055': 'vreq_1' } },
      orgKey,
    );
    expect(sanitized.activeTab).toBe('ticket');
    expect(sanitized.blurbMode).toBe('zero_link');
    expect(sanitized.selectedByTicket['3055']).toBe('vreq_1');

    expect(getVerifyKindLabel('patient_verify')).toMatch(/Patient/i);
    expect(getVerifyStatusLabel('verified')).toMatch(/Verified/i);
    expect(formatRelativeTime(new Date(Date.now() - 120_000).toISOString())).toMatch(/m ago/i);
  });

  it('tracks correlation IDs, echoes trace headers, redacts bug report routes, and wraps API errors', async () => {
    resetExtensionTraceStateForTests();
    const cid = generateShortCorrelationId();
    expect(normalizeShortCorrelationId(cid)).toBe(cid);
    expect(getOrCreateExtensionCorrelationId()).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(getExtensionVersion()).toBeTruthy();

    const seenHeaders: Array<{ url: string; method: string; headers: Headers; credentials?: RequestCredentials }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      seenHeaders.push({
        url,
        method: (init?.method ?? 'GET').toUpperCase(),
        headers: new Headers(init?.headers),
        credentials: init?.credentials,
      });

      if (url.endsWith('/extension-auth/start')) {
        return new Response(
          JSON.stringify({
            handoff_id: 'exth_123',
            poll_secret: 'sec_123',
            authorize_url: 'https://www.23verify.com.au/embed/extension-auth?handoff=exth_123',
            expires_at: new Date(Date.now() + 300_000).toISOString(),
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              [VERIFY23_REQUEST_ID_HEADER]: 'v23_abcdef0123456789',
            },
          },
        );
      }

      if (url.endsWith('/extension-auth/poll')) {
        return new Response(
          JSON.stringify({
            status: 'approved',
            extension_token: 'v23ext_' + 'z'.repeat(36),
            org: { id: 'org_1', name: 'Harbour MSP', slug: 'harbour-msp', plan_tier: 'business' },
            user: { id: 'usr_1', display_name: 'Alex Tech', email: 'alex@harbour.com.au' },
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              [VERIFY23_REQUEST_ID_HEADER]: 'v23_1111222233334444',
            },
          },
        );
      }

      return new Response(
        JSON.stringify({ error: 'Token revoked', code: 'token_revoked' }),
        {
          status: 401,
          headers: {
            'Content-Type': 'application/json',
            [VERIFY23_REQUEST_ID_HEADER]: 'v23_9999888877776666',
          },
        },
      );
    };

    const started = await startExtensionAuth('https://www.23verify.com.au', mockFetch, {
      orgSlug: 'harbour-msp',
    });
    expect(started.handoff_id).toBe('exth_123');

    const polled = await pollExtensionAuth(
      'https://www.23verify.com.au',
      { handoffId: started.handoff_id, pollSecret: started.poll_secret },
      mockFetch,
    );
    expect(polled.status).toBe('approved');
    if (polled.status !== 'approved') throw new Error('expected approved');

    const client = createPodApiClient({
      appOrigin: 'https://www.23verify.com.au',
      extensionToken: polled.extension_token,
      orgSlug: 'harbour-msp',
      fetchImpl: mockFetch,
    });

    let err: unknown = null;
    try {
      await client.getContext({ psa: 'syncro', ticketId: '3055' });
    } catch (caught) {
      err = caught;
    }

    expect(err).toBeInstanceOf(ExtensionApiError);
    const apiErr = err as ExtensionApiError;
    expect(apiErr.status).toBe(401);
    expect(apiErr.code).toBe('token_revoked');
    expect(apiErr.requestId).toBe('v23_9999888877776666');
    expect(getLastServerRequestId()).toBe('v23_9999888877776666');

    const ctxCall = seenHeaders.find((c) => c.url.includes('/api/v1/psa-pod/context'));
    expect(ctxCall?.credentials).toBe('omit');
    expect(ctxCall?.headers.get('authorization')).toBe(`Bearer ${polled.extension_token}`);
    expect(ctxCall?.headers.get('x-23verify-extension-token')).toBe(polled.extension_token);
    expect(ctxCall?.headers.get(VERIFY23_CORRELATION_HEADER)).toBeTruthy();

    const bundle = formatExtensionBugReportBundle({
      correlationId: getOrCreateExtensionCorrelationId(),
      requestId: apiErr.requestId,
      version: 'v1.1.0',
      host: 'www.23verify.com.au',
      route: '/sidepanel/ticket?token=secret#frag',
      viewport: '380x840',
      userAgent: 'ChromeTest/130',
      timestamp: '2026-12-30T15:00:00.000Z',
    });
    expect(bundle).toContain('23Verify Bug Trace');
    expect(bundle).toContain('Route: /sidepanel/ticket');
    expect(bundle).not.toContain('token=secret');
    expect(bundle).not.toContain('#frag');
  });

  it('enforces least-privilege MV3 manifest, secret-free managed schema, valid PNG icons, and no remote scripts', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(extRoot, 'manifest.json'), 'utf8'),
    ) as {
      manifest_version: number;
      version: string;
      minimum_chrome_version?: string;
      permissions: string[];
      host_permissions: string[];
      content_scripts?: unknown[];
      side_panel?: { default_path?: string };
      storage?: { managed_schema?: string };
      icons: Record<string, string>;
    };
    const pkg = JSON.parse(
      fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8'),
    ) as { version: string };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.minimum_chrome_version).toBe('116');
    expect(manifest.permissions).toEqual([
      'sidePanel',
      'storage',
      'activeTab',
      'scripting',
      'contextMenus',
    ]);
    expect(manifest.permissions).not.toContain('tabs');
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.host_permissions).toEqual([
      'https://www.23verify.com.au/*',
      'https://*.syncromsp.com/*',
    ]);
    expect(manifest.side_panel?.default_path).toBe('sidepanel.html');
    expect(manifest.storage?.managed_schema).toBe('managed-schema.json');

    const schema = JSON.parse(
      fs.readFileSync(path.join(extRoot, 'managed-schema.json'), 'utf8'),
    ) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual([
      'appOrigin',
      'orgSlug',
      'allowQuickStartTabRead',
    ]);

    for (const relIconPath of Object.values(manifest.icons)) {
      const fullIconPath = path.join(extRoot, 'public', relIconPath);
      expect(fs.existsSync(fullIconPath)).toBe(true);
      const buf = fs.readFileSync(fullIconPath);
      expect(buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    }

    const html = fs.readFileSync(path.join(extRoot, 'public', 'sidepanel.html'), 'utf8');
    expect(html).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
    expect(html).toContain('<script type="module" src="sidepanel.js"></script>');
    expect(html).toContain('id="btn-cid-trigger"');
    expect(html).toContain('id="cid-popover"');
  });

  it('produces a clean production Chrome Web Store zip without dev/localhost origins or OS junk', () => {
    execFileSync('node', [path.join(extRoot, 'scripts/build.mjs')], { cwd: extRoot, stdio: 'pipe' });
    execFileSync('node', [path.join(extRoot, 'scripts/pack.mjs')], { cwd: extRoot, stdio: 'pipe' });

    const pkg = JSON.parse(
      fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8'),
    ) as { version: string };
    const zipPath = path.join(extRoot, 'dist-zip', `23verify-chrome-extension-v${pkg.version}.zip`);
    const shaPath = `${zipPath}.sha256`;

    expect(fs.existsSync(zipPath)).toBe(true);
    expect(fs.existsSync(shaPath)).toBe(true);

    const listing = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' })
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    expect(listing).toContain('manifest.json');
    expect(listing).toContain('managed-schema.json');
    expect(listing).toContain('background.js');
    expect(listing).toContain('sidepanel.html');
    expect(listing).toContain('sidepanel.css');
    expect(listing).toContain('sidepanel.js');
    expect(listing).toContain('icons/icon-128.png');
    expect(listing.some((entry) => entry.includes('.DS_Store'))).toBe(false);
    expect(listing.some((entry) => entry.endsWith('.ts'))).toBe(false);
    expect(listing.some((entry) => entry.endsWith('.map'))).toBe(false);

    const packedManifest = JSON.parse(
      execFileSync('unzip', ['-p', zipPath, 'manifest.json'], { encoding: 'utf8' }),
    ) as {
      minimum_chrome_version?: string;
      host_permissions: string[];
      optional_host_permissions?: string[];
    };

    expect(packedManifest.minimum_chrome_version).toBe('116');
    expect(packedManifest.host_permissions).toEqual([
      'https://www.23verify.com.au/*',
      'https://*.syncromsp.com/*',
    ]);
    // Store package keeps only clean optional https://*/* for per-host Quick Start opt-in
    // and strips all dev/localhost origins
    expect(packedManifest.optional_host_permissions).toEqual(['https://*/*']);

    const expectedSha = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
    const recordedSha = fs.readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0];
    expect(recordedSha).toBe(expectedSha);
  });
});
