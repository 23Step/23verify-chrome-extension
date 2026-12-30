import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildCopyBlurb } from '../../src/blurb.js';
import { buildFallbackExtensionCatalog } from '../../src/challenges.js';
import type {
  PodBsbScreenResponse,
  PsaPodContextResponse,
  PsaPodTicketContextDto,
  VerifyRequestPublicDto,
} from '../../src/types.js';

const EXTENSION_ORIGIN_RE = /^(?:chrome-extension|extension):\/\/[a-p]{32}$/i;

export interface MockVerifyServerHandle {
  origin: string;
  extensionToken: string;
  seenOrigins: Set<string>;
  logoutCount: number;
  postedNotes: Array<{ requestId: string; ticketId: string | null }>;
  approveLatestHandoff(): void;
  markRequestVerified(requestId: string): void;
  getRequests(): VerifyRequestPublicDto[];
  close(): Promise<void>;
}

const TICKETS: Record<string, PsaPodTicketContextDto> = {
  '3055': {
    psa_provider: 'syncro',
    ticket_id: '3055',
    ticket_number: 'T-3055',
    unsaved_ticket: false,
    lookup_source: 'psa_api',
    lookup_warning: null,
    caller_name: 'Chloe Finance',
    caller_email: 'chloe@pacific-build.com.au',
    caller_mobile: '0414 555 888',
    company_name: 'Pacific Build Pty Ltd',
    ticket_summary: 'Reset Microsoft 365 MFA after new handset',
    tech_name: 'Alex Morgan',
    ticket_status: 'In Progress',
    ticket_type: 'Security / MFA',
    ticket_priority: 'High',
  },
  '4099': {
    psa_provider: 'syncro',
    ticket_id: '4099',
    ticket_number: 'T-4099',
    unsaved_ticket: false,
    lookup_source: 'psa_api',
    lookup_warning: null,
    caller_name: 'Liam Accounts',
    caller_email: 'liam@harbour-civil.com.au',
    caller_mobile: '0422 111 909',
    company_name: 'Harbour Civil Group',
    ticket_summary: 'Confirm supplier BSB bank detail change',
    tech_name: 'Alex Morgan',
    ticket_status: 'New',
    ticket_type: 'Finance / BSB',
    ticket_priority: 'Urgent',
  },
};

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text) as Record<string, unknown>);
      } catch {
        resolve({});
      }
    });
  });
}

export async function startMockVerifyServer(): Promise<MockVerifyServerHandle> {
  const extensionToken = `v23ext_${'e2e9'.repeat(10)}`;
  let tokenRevoked = false;
  let requestSeq = 0;
  let reqIdSeq = 0;

  interface HandoffRecord {
    id: string;
    pollSecret: string;
    approved: boolean;
    consumed: boolean;
  }

  const handoffs = new Map<string, HandoffRecord>();
  let latestHandoffId: string | null = null;
  const requests = new Map<string, VerifyRequestPublicDto>();
  const seenOrigins = new Set<string>();
  const postedNotes: Array<{ requestId: string; ticketId: string | null }> = [];
  let logoutCount = 0;
  let origin = '';

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', origin);
    const reqOrigin = (req.headers.origin ?? '').trim();
    const isExtOrigin = EXTENSION_ORIGIN_RE.test(reqOrigin);
    if (isExtOrigin) {
      seenOrigins.add(reqOrigin);
    }

    reqIdSeq += 1;
    const serverReqId = `v23_${String(reqIdSeq).padStart(16, '0')}`;
    const incomingCid = req.headers['x-23verify-correlation-id'];

    const setCorsHeaders = () => {
      if (isExtOrigin) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        res.setHeader('Vary', 'Origin');
        res.setHeader(
          'Access-Control-Expose-Headers',
          'X-23Verify-Request-Id, X-23Verify-Correlation-Id',
        );
      }
      res.setHeader('X-23Verify-Request-Id', serverReqId);
      if (typeof incomingCid === 'string' && incomingCid.trim()) {
        res.setHeader('X-23Verify-Correlation-Id', incomingCid.trim());
      }
    };

    const sendJson = (status: number, body: unknown) => {
      setCorsHeaders();
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (url.pathname.startsWith('/api/v1/psa-pod/') && method === 'OPTIONS') {
      if (!isExtOrigin) {
        res.writeHead(403);
        res.end();
        return;
      }
      setCorsHeaders();
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-23Verify-Extension-Token, X-23Verify-Correlation-Id',
      );
      res.writeHead(204);
      res.end();
      return;
    }

    // Mock Syncro MSP ticket web pages (used to test live MV3 background tab URL detection)
    const syncroPageMatch = url.pathname.match(/^\/syncro\/tickets\/(\d+)$/);
    if (method === 'GET' && syncroPageMatch?.[1]) {
      const id = syncroPageMatch[1];
      const ticket = TICKETS[id];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="en">
  <head><title>Syncro Ticket #${id} — ${ticket?.ticket_summary ?? 'Support Ticket'}</title></head>
  <body>
    <main>
      <h1>Syncro Ticket #${id}</h1>
      <p>${ticket?.company_name ?? 'Syncro Customer'}</p>
    </main>
  </body>
</html>`);
      return;
    }

    // Mock Unconnected SuperOps PSA Ticket page (used to test Phase C Clean-Room Quick Start + APP 9 Firewall)
    if (method === 'GET' && url.pathname === '/mock-psa/superops/tickets/SUP-8421') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="en">
  <head><title>SUP-8421 — Payroll Bank Account Update | SuperOps</title></head>
  <body>
    <header>
      <span>Signed in agent: <a href="mailto:alex@harbour-msp.com.au">alex@harbour-msp.com.au</a></span>
    </header>
    <main>
      <h1>SUP-8421 — Payroll Bank Account Update</h1>
      <dl>
        <dt>Requester</dt><dd>Sarah Jenkins</dd>
        <dt>Company</dt><dd>Bayside Dental Clinic</dd>
      </dl>
      <p>
        Primary: <a href="mailto:sarah.jenkins@bayside-dental.com.au">sarah.jenkins@bayside-dental.com.au</a><br/>
        Billing CC: <a href="mailto:accounts@bayside-dental.com.au">accounts@bayside-dental.com.au</a><br/>
        Mobile: <a href="tel:0438 221 904">0438 221 904</a>
      </p>
      <form>
        <label for="decoy-pw">Admin Password</label>
        <input id="decoy-pw" type="password" name="password" value="DoNotReadSecret99!" />
      </form>
      <section>
        <p>Caller pasted sensitive IDs in ticket note: Medicare 2428 12344 1 and TFN 123 456 782 (must be redacted locally).</p>
      </section>
    </main>
  </body>
</html>`);
      return;
    }

    // Mock 1-click OAuth2 approval web page opened by chrome.tabs.create()
    if (method === 'GET' && url.pathname === '/embed/extension-auth') {
      const handoffId = url.searchParams.get('handoff') ?? '';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="en">
  <head><title>Approve 23Verify™ Extension</title></head>
  <body>
    <h1>Approve 23Verify™ Chrome Side Panel</h1>
    <p id="handoff-id">${handoffId}</p>
    <button id="btn-approve-handoff" type="button" onclick="fetch('/mock/approve?handoff=${encodeURIComponent(handoffId)}',{method:'POST'}).then(()=>{document.getElementById('approve-status').textContent='Approved';})">
      Approve Workspace
    </button>
    <div id="approve-status">Pending</div>
  </body>
</html>`);
      return;
    }

    if (method === 'POST' && url.pathname === '/mock/approve') {
      const handoffId = url.searchParams.get('handoff') ?? '';
      const record = handoffs.get(handoffId);
      if (record) record.approved = true;
      sendJson(200, { approved: Boolean(record) });
      return;
    }

    // 1. OAuth2 extension handoff start
    if (method === 'POST' && url.pathname === '/api/v1/psa-pod/extension-auth/start') {
      if (!isExtOrigin) {
        sendJson(403, { error: 'Extension origin required', code: 'extension_origin_required' });
        return;
      }
      const id = `exth_${Date.now()}_${handoffs.size + 1}`;
      const pollSecret = `psec_${Math.random().toString(36).slice(2, 14)}`;
      handoffs.set(id, { id, pollSecret, approved: false, consumed: false });
      latestHandoffId = id;
      tokenRevoked = false;
      sendJson(200, {
        handoff_id: id,
        poll_secret: pollSecret,
        authorize_url: `${origin}/embed/extension-auth?handoff=${encodeURIComponent(id)}`,
        expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
      });
      return;
    }

    // 2. OAuth2 extension handoff poll
    if (method === 'POST' && url.pathname === '/api/v1/psa-pod/extension-auth/poll') {
      const body = await readJsonBody(req);
      const handoffId = String(body.handoff_id ?? '');
      const pollSecret = String(body.poll_secret ?? '');
      const record = handoffs.get(handoffId);
      if (!record || record.consumed || record.pollSecret !== pollSecret) {
        sendJson(410, { error: 'Sign-in handoff expired or invalid.', code: 'handoff_expired' });
        return;
      }
      if (!record.approved) {
        sendJson(200, { status: 'pending' });
        return;
      }
      record.consumed = true;
      sendJson(200, {
        status: 'approved',
        extension_token: extensionToken,
        org: { id: 'org_harbour', name: 'Harbour Syncro MSP', slug: 'harbour-msp', plan_tier: 'business' },
        user: { id: 'usr_alex', display_name: 'Alex Morgan', email: 'alex@harbour-msp.com.au' },
      });
      return;
    }

    // Require active per-technician extension token for all other /api/v1/psa-pod/* routes
    const tokenHeader = String(req.headers['x-23verify-extension-token'] ?? '').trim();
    if (tokenRevoked || tokenHeader !== extensionToken) {
      sendJson(401, {
        error: 'Your extension session was signed out or revoked. Click Sign in with 23Verify™.',
        code: 'auth_required',
      });
      return;
    }

    // 3. Logout / instant revocation
    if (method === 'POST' && url.pathname === '/api/v1/psa-pod/extension-auth/logout') {
      tokenRevoked = true;
      logoutCount += 1;
      sendJson(200, { ok: true });
      return;
    }

    // 4. Context lookup
    if (method === 'GET' && url.pathname === '/api/v1/psa-pod/context') {
      const ticketId = (url.searchParams.get('ticket_id') ?? '').trim() || null;
      const ticketCtx: PsaPodTicketContextDto =
        (ticketId && TICKETS[ticketId]) || {
          psa_provider: 'syncro',
          ticket_id: ticketId,
          ticket_number: ticketId ? `T-${ticketId}` : null,
          unsaved_ticket: false,
          lookup_source: 'none',
          lookup_warning: ticketId ? `Ticket #${ticketId} not found in mock Syncro.` : null,
          caller_name: null,
          caller_email: null,
          caller_mobile: null,
          company_name: null,
          ticket_summary: null,
          tech_name: 'Alex Morgan',
        };

      const allRequests = Array.from(requests.values()).reverse();
      const ticketRequests = ticketId
        ? allRequests.filter((r) => r.psa_ticket_id === ticketId)
        : [];
      const activeRequests = allRequests.filter((r) => r.status === 'pending');

      const response: PsaPodContextResponse = {
        org: {
          id: 'org_harbour',
          name: 'Harbour Syncro MSP',
          slug: 'harbour-msp',
          plan_tier: 'business',
          verification_tier: 'kyb_verified',
          brand_logo_url: null,
        },
        user: {
          id: 'usr_alex',
          display_name: 'Alex Morgan',
          email: 'alex@harbour-msp.com.au',
        },
        capabilities: {
          can_blind_crm_match: true,
          allow_strong: true,
          can_send_email: true,
          can_send_sms: true,
          dispatch_block_reason: null,
          native_psa_connected: true,
          auto_post_notes: true,
          lifecycle_summary: {
            pending_enabled: true,
            pending_status: 'Awaiting Verification',
            pending_fields_count: 1,
            verified_enabled: true,
            verified_status: 'Verified',
            verified_fields_count: 2,
            failed_enabled: false,
            failed_status: null,
            expired_enabled: false,
            expired_status: null,
          },
        },
        challenges: buildFallbackExtensionCatalog(true),
        code_origin: 'https://23verify.com.au',
        ticket_context: ticketCtx,
        ticket_requests: ticketRequests,
        active_requests: activeRequests,
      };
      sendJson(200, response);
      return;
    }

    // 5. Passive APRA BSB Screener
    if (method === 'POST' && url.pathname === '/api/v1/psa-pod/screen') {
      const body = await readJsonBody(req);
      const rawBsb = String(body.bsb ?? '').replace(/\D/g, '');
      const formatted = rawBsb.length === 6 ? `${rawBsb.slice(0, 3)}-${rawBsb.slice(3)}` : rawBsb;
      let screen: PodBsbScreenResponse;
      if (rawBsb === '062000') {
        screen = {
          bsb: formatted,
          classification: 'apra_adi',
          allowed: true,
          institution: 'Commonwealth Bank of Australia',
          warning: null,
        };
      } else if (rawBsb === '802985') {
        screen = {
          bsb: formatted,
          classification: 'blocked_non_adi',
          allowed: false,
          institution: 'Wise Australia Pty Ltd (Non-ADI)',
          warning: 'Blocked non-ADI remittance rail — confirm directly via verified channel.',
        };
      } else {
        screen = {
          bsb: formatted,
          classification: 'unknown',
          allowed: true,
          institution: null,
          warning: 'Unrecognised BSB — verify carefully.',
        };
      }
      sendJson(200, screen);
      return;
    }

    // 6. List requests (History / Active)
    if (method === 'GET' && url.pathname === '/api/v1/psa-pod/requests') {
      const statusFilter = (url.searchParams.get('status') ?? '').trim();
      const ticketFilter = (url.searchParams.get('ticket_id') ?? '').trim();
      const search = (url.searchParams.get('search') ?? '').trim().toLowerCase();
      const all = Array.from(requests.values()).reverse();
      const filtered = all.filter((r) => {
        if (statusFilter && statusFilter !== 'all' && r.status !== statusFilter) return false;
        if (ticketFilter && r.psa_ticket_id !== ticketFilter) return false;
        if (
          search &&
          !`${r.short_code} ${r.action_summary} ${r.external_ref ?? ''} ${r.recipient_label ?? ''}`
            .toLowerCase()
            .includes(search)
        ) {
          return false;
        }
        return true;
      });

      sendJson(200, {
        requests: filtered,
        pagination: {
          page: 1,
          page_size: 20,
          total: filtered.length,
          total_pages: 1,
          has_next: false,
          has_prev: false,
        },
        summary: {
          total: all.length,
          pending: all.filter((r) => r.status === 'pending').length,
          verified: all.filter((r) => r.status === 'verified').length,
          bsb_verified: all.filter((r) => r.status === 'verified' && r.kind === 'bsb_verify').length,
          expired: all.filter((r) => r.status === 'expired').length,
          cancelled: all.filter((r) => r.status === 'cancelled').length,
          failed: all.filter((r) => r.status === 'failed').length,
        },
        retention: {
          retention_days: 90,
          locked_records_count: 0,
          next_plan_tier: null,
        },
      });
      return;
    }

    // 7. Create spoken-code verification request
    if (method === 'POST' && url.pathname === '/api/v1/psa-pod/requests') {
      const body = await readJsonBody(req);
      const kind = String(body.kind ?? 'caller_verify');
      const requiredStrength = String(body.required_strength ?? 'standard') as
        | 'lite'
        | 'standard'
        | 'strong';

      if (kind === 'patient_verify' && requiredStrength === 'lite') {
        sendJson(400, {
          error: 'RACGP CG2 patient verification requires Standard (Photo ID) or Strong strength.',
          code: 'racgp_strength_required',
        });
        return;
      }

      requestSeq += 1;
      const id = `vreq_e2e_${requestSeq}`;
      const shortCode = requestSeq === 1 ? 'K7M-9P2' : `R${requestSeq}T-4W8`;
      const actionSummary = String(body.action_summary ?? 'Verify caller identity');
      const externalRef = body.external_ref ? String(body.external_ref) : null;
      const confirmUrl = `${origin}/c/${shortCode}`;
      const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();

      const created: VerifyRequestPublicDto = {
        id,
        short_code: shortCode,
        kind,
        status: 'pending',
        action_summary: actionSummary,
        recipient_label: body.recipient_label ? String(body.recipient_label) : null,
        external_ref: externalRef,
        confirm_url: confirmUrl,
        required_strength: requiredStrength,
        verified_strength: null,
        receipt_hash: null,
        require_medicare: Boolean(body.require_medicare),
        expected_bsb_formatted: body.expected_bsb ? String(body.expected_bsb) : null,
        amount_aud: typeof body.amount_aud === 'number' ? body.amount_aud : null,
        expires_at: expiresAt,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        created_by_user_id: 'usr_alex',
        created_by_name: 'Alex Morgan',
        created_by_email: 'alex@harbour-msp.com.au',
        psa_provider: body.psa_provider ? String(body.psa_provider) : null,
        psa_ticket_id: body.psa_ticket_id ? String(body.psa_ticket_id) : null,
        psa_note_posted_at: null,
      };
      requests.set(id, created);

      sendJson(201, {
        request: created,
        copy_blurb_zero_link: buildCopyBlurb({
          orgName: 'Harbour Syncro MSP',
          shortCode,
          confirmUrl,
          codeDomain: '23verify.com.au',
          actionSummary,
          externalRef,
          expiresAtIso: expiresAt,
          mode: 'zero_link',
        }),
        copy_blurb_standard: buildCopyBlurb({
          orgName: 'Harbour Syncro MSP',
          shortCode,
          confirmUrl,
          codeDomain: '23verify.com.au',
          actionSummary,
          externalRef,
          expiresAtIso: expiresAt,
          mode: 'standard',
        }),
      });
      return;
    }

    // 8. Request item endpoints (poll / notify / post-note / cancel)
    const reqMatch = url.pathname.match(
      /^\/api\/v1\/psa-pod\/requests\/([^/]+)(?:\/(notify|post-note|cancel))?$/,
    );
    if (reqMatch?.[1]) {
      const id = decodeURIComponent(reqMatch[1]);
      const action = reqMatch[2];
      const existing = requests.get(id);
      if (!existing) {
        sendJson(404, { error: 'Verification request not found.', code: 'not_found' });
        return;
      }

      if (method === 'GET' && !action) {
        sendJson(200, {
          request: existing,
          psa_internal_note:
            existing.status === 'verified'
              ? `23VERIFY IDENTITY CONFIRMED\nCode: ${existing.short_code}\nReceipt: ${existing.receipt_hash}\nVerify History / Receipt: ${origin}/app/history?request=${existing.id}`
              : `23VERIFY PENDING\nCode: ${existing.short_code}`,
        });
        return;
      }

      if (method === 'POST' && action === 'notify') {
        const body = await readJsonBody(req);
        const channel = String(body.channel ?? 'email_zero_link');
        sendJson(200, {
          channel,
          recipient_masked:
            channel === 'sms_code_only' ? '04•• ••• 888' : 'c••••@pacific-build.com.au',
          dispatched_at: new Date().toISOString(),
        });
        return;
      }

      if (method === 'POST' && action === 'post-note') {
        existing.psa_note_posted_at = new Date().toISOString();
        postedNotes.push({ requestId: existing.id, ticketId: existing.psa_ticket_id ?? null });
        sendJson(200, {
          posted: true,
          provider: 'syncro',
          psa_internal_note: `23VERIFY IDENTITY CONFIRMED\nReceipt: ${existing.receipt_hash}`,
        });
        return;
      }

      if (method === 'POST' && action === 'cancel') {
        existing.status = 'cancelled';
        existing.updated_at = new Date().toISOString();
        sendJson(200, { cancelled: true, request: existing });
        return;
      }
    }

    sendJson(404, { error: `Unhandled route: ${method} ${url.pathname}` });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${addr.port}`;

  return {
    origin,
    extensionToken,
    seenOrigins,
    get logoutCount() {
      return logoutCount;
    },
    postedNotes,
    approveLatestHandoff() {
      if (!latestHandoffId) throw new Error('No pending handoff to approve');
      const rec = handoffs.get(latestHandoffId);
      if (rec) rec.approved = true;
    },
    markRequestVerified(requestId: string) {
      const rec = requests.get(requestId);
      if (!rec) throw new Error(`Unknown request ${requestId}`);
      rec.status = 'verified';
      rec.verified_strength = rec.required_strength;
      rec.verified_at = new Date().toISOString();
      rec.updated_at = rec.verified_at;
      rec.receipt_hash = 'sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
      rec.psa_note_posted_at = rec.verified_at;
    },
    getRequests() {
      return Array.from(requests.values());
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
