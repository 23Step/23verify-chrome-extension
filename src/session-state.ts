import type {
  ExtensionPanelTab,
  ExtensionPersistedSessionState,
  VerifyRequestPublicDto,
} from './types.js';

export const COMPOSE_SELECTION_SENTINEL = '__compose__';
export const STANDALONE_TICKET_KEY = '__standalone__';
export const MAX_SELECTED_TICKETS_MEMORY = 40;
export const SESSION_RESUME_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function buildOrgSessionKey(appOrigin: string, orgSlug: string): string {
  const origin = (appOrigin || '').trim().replace(/\/+$/, '').toLowerCase();
  const slug = (orgSlug || '').trim().toLowerCase();
  return `${origin}|${slug}`;
}

export function createDefaultSessionState(orgKey: string, nowMs = Date.now()): ExtensionPersistedSessionState {
  return {
    orgKey,
    activeTab: 'ticket',
    lastViewedRequestId: null,
    lastViewedTicketId: null,
    selectedByTicket: {},
    manualTicketId: null,
    blurbMode: 'zero_link',
    updatedAt: nowMs,
  };
}

export function sanitizePersistedSessionState(
  raw: unknown,
  expectedOrgKey: string,
  nowMs = Date.now(),
): ExtensionPersistedSessionState {
  const fallback = createDefaultSessionState(expectedOrgKey, nowMs);
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Record<string, unknown>;
  const storedOrgKey = typeof obj.orgKey === 'string' ? obj.orgKey : '';
  if (!storedOrgKey || (expectedOrgKey && storedOrgKey !== expectedOrgKey)) {
    return fallback;
  }

  const activeTab: ExtensionPanelTab = obj.activeTab === 'history' ? 'history' : 'ticket';
  const lastViewedRequestId =
    typeof obj.lastViewedRequestId === 'string' && obj.lastViewedRequestId.trim()
      ? obj.lastViewedRequestId.trim()
      : null;
  const lastViewedTicketId =
    typeof obj.lastViewedTicketId === 'string' && obj.lastViewedTicketId.trim()
      ? obj.lastViewedTicketId.trim()
      : null;
  const manualTicketId =
    typeof obj.manualTicketId === 'string' && /^\d+$/.test(obj.manualTicketId.trim())
      ? obj.manualTicketId.trim()
      : null;
  const blurbMode: 'zero_link' | 'standard' =
    obj.blurbMode === 'standard' ? 'standard' : 'zero_link';
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : nowMs;

  const selectedByTicket: Record<string, string> = {};
  if (obj.selectedByTicket && typeof obj.selectedByTicket === 'object') {
    const entries = Object.entries(obj.selectedByTicket as Record<string, unknown>).slice(
      -MAX_SELECTED_TICKETS_MEMORY,
    );
    for (const [k, v] of entries) {
      if (typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()) {
        selectedByTicket[k.trim()] = v.trim();
      }
    }
  }

  return {
    orgKey: storedOrgKey,
    activeTab,
    lastViewedRequestId,
    lastViewedTicketId,
    selectedByTicket,
    manualTicketId,
    blurbMode,
    updatedAt,
  };
}

export function recordTicketSelection(
  session: ExtensionPersistedSessionState,
  ticketId: string | null,
  selection: string,
  nowMs = Date.now(),
): ExtensionPersistedSessionState {
  const key = ticketId?.trim() || STANDALONE_TICKET_KEY;
  const nextMap: Record<string, string> = { ...session.selectedByTicket };
  // Re-insert so the most recently used key sits at the end for LRU trimming.
  delete nextMap[key];
  nextMap[key] = selection;
  const keys = Object.keys(nextMap);
  if (keys.length > MAX_SELECTED_TICKETS_MEMORY) {
    for (const staleKey of keys.slice(0, keys.length - MAX_SELECTED_TICKETS_MEMORY)) {
      delete nextMap[staleKey];
    }
  }
  const isCompose = selection === COMPOSE_SELECTION_SENTINEL;
  return {
    ...session,
    selectedByTicket: nextMap,
    lastViewedRequestId: isCompose ? null : selection,
    lastViewedTicketId: isCompose ? null : ticketId?.trim() || null,
    updatedAt: nowMs,
  };
}

export function isEffectivelyPending(req: VerifyRequestPublicDto, nowMs = Date.now()): boolean {
  if (req.status !== 'pending') return false;
  const expMs = Date.parse(req.expires_at);
  return !Number.isFinite(expMs) || expMs > nowMs;
}

export type TicketResumeResolution =
  | { kind: 'request'; request: VerifyRequestPublicDto }
  | { kind: 'fetch_by_id'; requestId: string }
  | { kind: 'compose' };

/**
 * Resolves which verification request (or compose form) should be displayed when
 * opening the side panel or switching to a Syncro ticket.
 *
 * Priorities:
 * - On a Syncro ticket:
 *   1. If the user explicitly clicked "+ New Verify" for this ticket (`__compose__`), keep compose.
 *   2. If the user previously selected/created a request for this ticket, restore it
 *      (even if it completed or expired while the panel was closed or while on another ticket).
 *   3. Otherwise, auto-resume the newest pending check on this ticket (if any).
 *   4. Otherwise, open the composer (with existing historical ticket checks still clickable above).
 * - Outside a Syncro ticket (standalone / M365 Admin / Syncro dashboard):
 *   1. Restore `lastViewedRequestId` if present and fresh (within 24h) — whether still pending or newly finished.
 *   2. Otherwise, auto-resume a pending standalone check unless user explicitly chose `__compose__`.
 *   3. Otherwise, open the composer.
 */
export function resolveInitialRequestForTicket(input: {
  ticketId: string | null;
  ticketRequests: readonly VerifyRequestPublicDto[];
  activeRequests: readonly VerifyRequestPublicDto[];
  session: ExtensionPersistedSessionState;
  nowMs?: number;
}): TicketResumeResolution {
  const nowMs = input.nowMs ?? Date.now();
  const ticketId = input.ticketId?.trim() || null;
  const sessionIsFresh = nowMs - input.session.updatedAt <= SESSION_RESUME_MAX_AGE_MS;

  if (ticketId) {
    const saved = input.session.selectedByTicket[ticketId];
    if (saved === COMPOSE_SELECTION_SENTINEL) {
      return { kind: 'compose' };
    }
    if (saved) {
      const fromTicket = input.ticketRequests.find((r) => r.id === saved);
      if (fromTicket) return { kind: 'request', request: fromTicket };
      const fromActive = input.activeRequests.find(
        (r) => r.id === saved && r.psa_ticket_id === ticketId,
      );
      if (fromActive) return { kind: 'request', request: fromActive };
      if (sessionIsFresh) {
        return { kind: 'fetch_by_id', requestId: saved };
      }
    }

    const newestPending =
      input.ticketRequests.find((r) => isEffectivelyPending(r, nowMs)) ??
      input.activeRequests.find(
        (r) => r.psa_ticket_id === ticketId && isEffectivelyPending(r, nowMs),
      );
    if (newestPending) {
      return { kind: 'request', request: newestPending };
    }
    return { kind: 'compose' };
  }

  // Non-ticket tab (e.g. standalone check, M365 Admin, Syncro list)
  const standaloneSaved = input.session.selectedByTicket[STANDALONE_TICKET_KEY];
  if (input.session.lastViewedRequestId && sessionIsFresh) {
    const foundActive = input.activeRequests.find((r) => r.id === input.session.lastViewedRequestId);
    if (foundActive) return { kind: 'request', request: foundActive };
    return { kind: 'fetch_by_id', requestId: input.session.lastViewedRequestId };
  }
  if (standaloneSaved && standaloneSaved !== COMPOSE_SELECTION_SENTINEL && sessionIsFresh) {
    const foundActive = input.activeRequests.find((r) => r.id === standaloneSaved);
    if (foundActive) return { kind: 'request', request: foundActive };
    return { kind: 'fetch_by_id', requestId: standaloneSaved };
  }
  if (standaloneSaved !== COMPOSE_SELECTION_SENTINEL) {
    const standalonePending = input.activeRequests.find(
      (r) => !r.psa_ticket_id && isEffectivelyPending(r, nowMs),
    );
    if (standalonePending) {
      return { kind: 'request', request: standalonePending };
    }
  }
  return { kind: 'compose' };
}

function getRequestSortMs(req: VerifyRequestPublicDto): number {
  const ts = Date.parse(req.created_at ?? req.verified_at ?? req.expires_at);
  return Number.isFinite(ts) ? ts : 0;
}

export function mergeRequestIntoList(
  list: readonly VerifyRequestPublicDto[],
  req: VerifyRequestPublicDto,
  maxLen = 50,
): VerifyRequestPublicDto[] {
  const filtered = list.filter((item) => item.id !== req.id);
  const combined = [req, ...filtered];
  combined.sort((a, b) => getRequestSortMs(b) - getRequestSortMs(a));
  return combined.slice(0, maxLen);
}

export function upsertActivePendingList(
  list: readonly VerifyRequestPublicDto[],
  req: VerifyRequestPublicDto,
  nowMs = Date.now(),
): VerifyRequestPublicDto[] {
  const filtered = list.filter((item) => item.id !== req.id);
  if (!isEffectivelyPending(req, nowMs)) {
    return filtered;
  }
  return mergeRequestIntoList(filtered, req, 25);
}

export function getOtherPendingRequests(
  activeRequests: readonly VerifyRequestPublicDto[],
  currentTicketId: string | null,
  viewedRequestId: string | null,
  nowMs = Date.now(),
): VerifyRequestPublicDto[] {
  const cleanTicket = currentTicketId?.trim() || null;
  return activeRequests.filter((req) => {
    if (!isEffectivelyPending(req, nowMs)) return false;
    if (viewedRequestId && req.id === viewedRequestId) return false;
    if (cleanTicket && req.psa_ticket_id === cleanTicket) return false;
    return true;
  });
}

export function formatRelativeTime(isoString: string | null | undefined, nowMs = Date.now()): string {
  if (!isoString) return '';
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.round((nowMs - ts) / 1000);
  if (diffSec < 45) return 'Just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  const d = new Date(ts);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getDate()} ${months[d.getMonth()]}`;
}

export function getVerifyStatusLabel(
  status: VerifyRequestPublicDto['status'],
  kind?: string,
): string {
  if (status === 'pending') return kind === 'patient_verify' ? 'Waiting for patient' : 'Pending';
  if (status === 'verified') return 'Verified';
  if (status === 'failed') return 'Mismatch';
  if (status === 'expired') return 'Expired';
  return 'Cancelled';
}

export function getVerifyKindLabel(kind: string, templateName?: string | null): string {
  if (templateName?.trim()) return templateName.trim();
  if (kind === 'bsb_verify') return 'BSB / Bank';
  if (kind === 'action_approval') return 'Action Approval';
  if (kind === 'patient_verify') return 'Patient / Medicare';
  return 'Caller Verify';
}
