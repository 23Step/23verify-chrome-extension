import type { PsaDetectedContext } from './types.js';

const SYNCRO_CLOUD_HOST_RE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.syncromsp\.com$/i;
const SYNCRO_TICKET_PATH_RE = /^\/tickets\/(\d+)(?:\/|$)/i;
const LOCAL_SANDBOX_SYNCRO_PATH_RE = /^\/syncro\/tickets\/(\d+)(?:\/|$)/i;

const EMPTY_CONTEXT: PsaDetectedContext = {
  provider: null,
  onPsaDomain: false,
  subdomain: null,
  ticketId: null,
  source: 'none',
};

/**
 * Extracts PSA ticket context purely from a browser tab URL (zero DOM inspection).
 * Currently supports Syncro MSP (`https://<subdomain>.syncromsp.com/tickets/<id>`)
 * plus local development sandbox routes (`http://localhost:<port>/syncro/tickets/<id>`).
 */
export function detectPsaContextFromUrl(rawUrl: string | null | undefined): PsaDetectedContext {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return { ...EMPTY_CONTEXT };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ...EMPTY_CONTEXT };
  }

  const host = parsed.hostname.toLowerCase();

  // 1. Live Syncro MSP Cloud (`https://<subdomain>.syncromsp.com/...`)
  if (parsed.protocol === 'https:') {
    const hostMatch = host.match(SYNCRO_CLOUD_HOST_RE);
    if (hostMatch?.[1]) {
      const subdomain = hostMatch[1].toLowerCase();
      const ticketMatch = parsed.pathname.match(SYNCRO_TICKET_PATH_RE);
      return {
        provider: 'syncro',
        onPsaDomain: true,
        subdomain,
        ticketId: ticketMatch?.[1] ?? null,
        source: 'syncro_cloud',
      };
    }
  }

  // 2. Local PSA Sandbox (`http://127.0.0.1:<port>/syncro/tickets/<id>`)
  const isLoopback = host === 'localhost' || host === '127.0.0.1';
  if (isLoopback && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    const localMatch = parsed.pathname.match(LOCAL_SANDBOX_SYNCRO_PATH_RE);
    if (localMatch?.[1]) {
      return {
        provider: 'syncro',
        onPsaDomain: true,
        subdomain: 'sandbox',
        ticketId: localMatch[1],
        source: 'local_sandbox',
      };
    }
  }

  return { ...EMPTY_CONTEXT };
}

export function isSameDetectedContext(a: PsaDetectedContext, b: PsaDetectedContext): boolean {
  return (
    a.provider === b.provider &&
    a.onPsaDomain === b.onPsaDomain &&
    a.subdomain === b.subdomain &&
    a.ticketId === b.ticketId &&
    a.source === b.source
  );
}
