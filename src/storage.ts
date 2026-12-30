import {
  createDefaultSessionState,
  sanitizePersistedSessionState,
} from './session-state.js';
import type { ExtensionConfig, ExtensionPersistedSessionState } from './types.js';

export const DEFAULT_VERIFY_ORIGIN = 'https://www.23verify.com.au';
const SESSION_STATE_STORAGE_KEY = 'v23SessionState';

const ALLOWED_LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

export function normalizeVerifyAppOrigin(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_VERIFY_ORIGIN;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'https:' && (host === 'www.23verify.com.au' || host === 'dev.23verify.com.au')) {
      return parsed.origin;
    }
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      ALLOWED_LOCAL_HOSTS.has(host)
    ) {
      return parsed.origin;
    }
  } catch {
    // fall through
  }
  return DEFAULT_VERIFY_ORIGIN;
}

export function isValidExtensionTokenFormat(raw: string | null | undefined): boolean {
  const clean = (raw ?? '').trim();
  return clean.startsWith('v23ext_') && clean.length >= 32;
}

export function hasConfiguredAuth(config: Pick<ExtensionConfig, 'extensionToken'>): boolean {
  return Boolean(config.extensionToken);
}

function readString(obj: Record<string, unknown> | null | undefined, key: string): string {
  const val = obj?.[key];
  return typeof val === 'string' ? val.trim() : '';
}

/**
 * Loads extension settings with Enterprise Managed Storage (`chrome.storage.managed`)
 * taking strict precedence over local browser profile storage (`chrome.storage.local`).
 * Never uses `chrome.storage.sync` so tokens stay local to the work profile.
 */
export async function loadExtensionConfig(): Promise<ExtensionConfig> {
  let managed: Record<string, unknown> = {};
  try {
    managed =
      (await chrome.storage.managed.get(['appOrigin', 'orgSlug', 'allowQuickStartTabRead'])) ?? {};
  } catch {
    managed = {};
  }

  let local: Record<string, unknown> = {};
  try {
    local =
      (await chrome.storage.local.get([
        'appOrigin',
        'orgSlug',
        'extensionToken',
        'userDisplayName',
        'userEmail',
      ])) ?? {};
  } catch {
    local = {};
  }

  const managedOrigin = readString(managed, 'appOrigin');
  const managedOrgSlug = readString(managed, 'orgSlug');
  const hasManagedQuickStart = typeof managed.allowQuickStartTabRead === 'boolean';
  const allowQuickStartTabRead = hasManagedQuickStart
    ? (managed.allowQuickStartTabRead as boolean)
    : true;

  const localOrigin = readString(local, 'appOrigin');
  const localOrgSlug = readString(local, 'orgSlug');
  const localExtensionToken = readString(local, 'extensionToken');
  const localUserDisplayName = readString(local, 'userDisplayName');
  const localUserEmail = readString(local, 'userEmail');

  return {
    appOrigin: normalizeVerifyAppOrigin(managedOrigin || localOrigin || DEFAULT_VERIFY_ORIGIN),
    orgSlug: managedOrgSlug || localOrgSlug,
    extensionToken: localExtensionToken,
    userDisplayName: localUserDisplayName,
    userEmail: localUserEmail,
    allowQuickStartTabRead,
    managedFields: {
      appOrigin: Boolean(managedOrigin),
      orgSlug: Boolean(managedOrgSlug),
      allowQuickStartTabRead: hasManagedQuickStart,
    },
  };
}

export async function saveLocalExtensionConfig(input: {
  appOrigin?: string;
  orgSlug?: string;
  extensionToken?: string;
  userDisplayName?: string;
  userEmail?: string;
}): Promise<void> {
  const next: Record<string, string> = {};
  if (input.appOrigin !== undefined) {
    next.appOrigin = normalizeVerifyAppOrigin(input.appOrigin);
  }
  if (input.orgSlug !== undefined) {
    next.orgSlug = input.orgSlug.trim();
  }
  if (input.extensionToken !== undefined) {
    next.extensionToken = input.extensionToken.trim();
  }
  if (input.userDisplayName !== undefined) {
    next.userDisplayName = input.userDisplayName.trim();
  }
  if (input.userEmail !== undefined) {
    next.userEmail = input.userEmail.trim();
  }
  await chrome.storage.local.set(next);
}

export async function clearLocalExtensionSession(): Promise<void> {
  await chrome.storage.local.remove([
    'extensionToken',
    'userDisplayName',
    'userEmail',
    SESSION_STATE_STORAGE_KEY,
  ]);
}

/**
 * Loads non-PII UI resume state (last viewed request ID, per-ticket selected check IDs,
 * active tab, blurb mode) scoped to the active org/server key.
 */
export async function loadExtensionSessionState(
  orgKey: string,
): Promise<ExtensionPersistedSessionState> {
  if (!orgKey) return createDefaultSessionState('');
  try {
    const stored = (await chrome.storage.local.get([SESSION_STATE_STORAGE_KEY])) ?? {};
    return sanitizePersistedSessionState(stored[SESSION_STATE_STORAGE_KEY], orgKey);
  } catch {
    return createDefaultSessionState(orgKey);
  }
}

export async function saveExtensionSessionState(
  session: ExtensionPersistedSessionState,
): Promise<void> {
  if (!session.orgKey) return;
  try {
    await chrome.storage.local.set({ [SESSION_STATE_STORAGE_KEY]: session });
  } catch {
    // Ignore transient storage errors in restricted environments.
  }
}

export async function clearExtensionSessionState(): Promise<void> {
  try {
    await chrome.storage.local.remove([SESSION_STATE_STORAGE_KEY]);
  } catch {
    // Ignore storage cleanup errors.
  }
}

export async function ensureOriginHostPermission(origin: string): Promise<boolean> {
  const normalized = normalizeVerifyAppOrigin(origin);
  if (normalized === DEFAULT_VERIFY_ORIGIN) return true;
  const pattern = `${normalized}/*`;
  try {
    const already = await chrome.permissions.contains({ origins: [pattern] });
    if (already) return true;
    return await chrome.permissions.request({ origins: [pattern] });
  } catch {
    return false;
  }
}

/**
 * Requests optional host permission scoped strictly to a single HTTPS hostname
 * (never `<all_urls>`) so technicians can opt in to Quick Start on one PSA tenant.
 */
export async function requestQuickStartHostPermission(rawOrigin: string): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(isLoopback && parsed.protocol === 'http:')) {
    return false;
  }
  const pattern = `${parsed.origin}/*`;
  try {
    const already = await chrome.permissions.contains({ origins: [pattern] });
    if (already) return true;
    return await chrome.permissions.request({ origins: [pattern] });
  } catch {
    return false;
  }
}
