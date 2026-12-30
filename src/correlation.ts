export const SHORT_CORRELATION_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const SHORT_CORRELATION_ID_LENGTH = 6;
export const VERIFY23_CORRELATION_STORAGE_KEY = 'verify23_cid';
export const VERIFY23_CORRELATION_HEADER = 'X-23Verify-Correlation-Id';
export const VERIFY23_REQUEST_ID_HEADER = 'X-23Verify-Request-Id';
export const EXTENSION_FALLBACK_VERSION = '1.1.0';

const SHORT_CORRELATION_ID_RE = /^[A-HJ-NP-Z2-9]{6}$/;

export function normalizeShortCorrelationId(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase();
  return SHORT_CORRELATION_ID_RE.test(cleaned) ? cleaned : null;
}

export function generateShortCorrelationId(length = SHORT_CORRELATION_ID_LENGTH): string {
  const safeLen = Math.max(4, Math.min(16, Math.floor(length)));
  const chars: string[] = [];
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(safeLen);
    cryptoObj.getRandomValues(bytes);
    for (let i = 0; i < safeLen; i += 1) {
      chars.push(SHORT_CORRELATION_ID_ALPHABET[bytes[i]! & 31]!);
    }
    return chars.join('');
  }
  for (let i = 0; i < safeLen; i += 1) {
    const idx = Math.floor(Math.random() * SHORT_CORRELATION_ID_ALPHABET.length);
    chars.push(SHORT_CORRELATION_ID_ALPHABET[idx]!);
  }
  return chars.join('');
}

let cachedCorrelationId: string | null = null;
let lastServerRequestId: string | null = null;
const correlationIdListeners = new Set<(cid: string) => void>();
const serverRequestIdListeners = new Set<(reqId: string | null) => void>();

function notifyCorrelationListeners(cid: string): void {
  for (const listener of correlationIdListeners) {
    try {
      listener(cid);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getOrCreateExtensionCorrelationId(): string {
  if (cachedCorrelationId) return cachedCorrelationId;
  try {
    const storage = (
      globalThis as {
        sessionStorage?: {
          getItem(key: string): string | null;
          setItem(key: string, val: string): void;
        };
      }
    ).sessionStorage;
    if (storage && typeof storage.getItem === 'function') {
      const existing = normalizeShortCorrelationId(storage.getItem(VERIFY23_CORRELATION_STORAGE_KEY));
      if (existing) {
        cachedCorrelationId = existing;
        return existing;
      }
      const next = generateShortCorrelationId();
      storage.setItem(VERIFY23_CORRELATION_STORAGE_KEY, next);
      cachedCorrelationId = next;
      return next;
    }
  } catch {
    // ignore storage errors
  }
  cachedCorrelationId = generateShortCorrelationId();
  return cachedCorrelationId;
}

/**
 * Hydrates/persists the 6-char session Correlation ID in `chrome.storage.session`
 * so closing and reopening the MV3 side panel keeps the same support trace ID
 * across the browser session (cleared automatically when Chrome restarts).
 */
export async function hydrateExtensionCorrelationId(): Promise<string> {
  const initial = getOrCreateExtensionCorrelationId();
  try {
    const sessionArea =
      typeof chrome !== 'undefined' && chrome.storage?.session ? chrome.storage.session : null;
    if (!sessionArea) return initial;

    const stored = (await sessionArea.get([VERIFY23_CORRELATION_STORAGE_KEY])) ?? {};
    const existing = normalizeShortCorrelationId(
      typeof stored[VERIFY23_CORRELATION_STORAGE_KEY] === 'string'
        ? (stored[VERIFY23_CORRELATION_STORAGE_KEY] as string)
        : null,
    );
    if (existing) {
      if (existing !== cachedCorrelationId) {
        cachedCorrelationId = existing;
        try {
          globalThis.sessionStorage?.setItem(VERIFY23_CORRELATION_STORAGE_KEY, existing);
        } catch {
          // ignore
        }
        notifyCorrelationListeners(existing);
      }
      return existing;
    }

    await sessionArea.set({ [VERIFY23_CORRELATION_STORAGE_KEY]: initial });
  } catch {
    // ignore restricted storage errors
  }
  return cachedCorrelationId ?? initial;
}

export function subscribeExtensionCorrelationId(listener: (cid: string) => void): () => void {
  correlationIdListeners.add(listener);
  return () => {
    correlationIdListeners.delete(listener);
  };
}

export function recordLastServerRequestId(raw?: string | null): void {
  if (!raw) return;
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9._:-]{6,80}$/.test(trimmed)) {
    if (lastServerRequestId === trimmed) return;
    lastServerRequestId = trimmed;
    for (const listener of serverRequestIdListeners) {
      try {
        listener(trimmed);
      } catch {
        // ignore subscriber errors
      }
    }
  }
}

export function getLastServerRequestId(): string | null {
  return lastServerRequestId;
}

export function subscribeLastServerRequestId(
  listener: (reqId: string | null) => void,
): () => void {
  serverRequestIdListeners.add(listener);
  return () => {
    serverRequestIdListeners.delete(listener);
  };
}

export function resetExtensionTraceStateForTests(): void {
  cachedCorrelationId = null;
  lastServerRequestId = null;
}

export function getExtensionVersion(): string {
  try {
    const raw =
      typeof chrome !== 'undefined' && typeof chrome.runtime?.getManifest === 'function'
        ? chrome.runtime.getManifest()?.version
        : null;
    const clean = typeof raw === 'string' ? raw.trim().replace(/^v/i, '') : '';
    return `v${clean || EXTENSION_FALLBACK_VERSION}`;
  } catch {
    return `v${EXTENSION_FALLBACK_VERSION}`;
  }
}

export interface ExtensionBugReportBundleInput {
  correlationId: string;
  requestId?: string | null;
  version?: string;
  host?: string | null;
  route?: string | null;
  viewport?: string | null;
  userAgent?: string | null;
  timestamp?: string;
}

/**
 * Formats a compact, PII-free plain-text bug report trace bundle matching the website
 * `NavbarCorrelationId` format (`23Verify Bug Trace`) for clipboard copy.
 * Never includes query parameters, tokens, caller details, or ticket content.
 */
export function formatExtensionBugReportBundle(input: ExtensionBugReportBundleInput): string {
  const safeRoute =
    (input.route ?? '/sidepanel')
      .split('#', 1)[0]!
      .split('?', 1)[0]!
      .trim() || '/sidepanel';
  const rawVer = (input.version || getExtensionVersion()).trim();
  const formattedVer = rawVer.startsWith('ext-') ? rawVer : `ext-${rawVer}`;
  const lines = [
    '23Verify Bug Trace',
    `Correlation ID: ${input.correlationId}`,
    ...(input.requestId ? [`Request ID: ${input.requestId}`] : []),
    `Version: ${formattedVer}`,
    ...(input.host ? [`Host: ${input.host}`] : []),
    `Route: ${safeRoute}`,
    ...(input.viewport ? [`Viewport: ${input.viewport}`] : []),
    ...(input.userAgent ? [`Client: ${input.userAgent}`] : []),
    `Timestamp: ${input.timestamp || new Date().toISOString()}`,
  ];
  return lines.join('\n');
}
