import { detectPsaContextFromUrl } from './psa-url-detector.js';
import {
  collectQuickStartPageInput,
  extractQuickStartFromPayload,
} from './quick-start-extractor.js';
import { loadExtensionConfig } from './storage.js';
import type {
  ExtensionMessage,
  PsaDetectedContext,
  QuickStartReadResponse,
  QuickStartSnapshot,
} from './types.js';

const CONTEXT_MENU_QUICK_START_ID = 'v23_quick_start_verify';
const QUICK_START_COMMAND_ID = 'quick-start-read';
const PENDING_QUICK_START_SESSION_KEY = 'v23PendingQuickStart';

async function configureSidePanelBehavior(): Promise<void> {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch {
    // Older Chromium builds may not expose setPanelBehavior; default_path still works.
  }
}

function registerContextMenus(): void {
  try {
    if (!chrome.contextMenus) return;
    const createMenu = () => {
      chrome.contextMenus.create(
        {
          id: CONTEXT_MENU_QUICK_START_ID,
          title: 'Verify caller in 23Verify™ (Quick Start)',
          contexts: ['page', 'selection'],
        },
        () => {
          // Swallow duplicate ID errors during service worker restarts.
          void chrome.runtime.lastError;
        },
      );
    };
    const maybePromise = chrome.contextMenus.removeAll(createMenu);
    if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
      void (maybePromise as Promise<void>).catch(() => undefined);
    }
  } catch {
    // Ignore in environments where contextMenus is unavailable.
  }
}

async function updateTabBadge(tabId: number | undefined, context: PsaDetectedContext): Promise<void> {
  if (typeof tabId !== 'number') return;
  try {
    if (context.provider === 'syncro' && context.ticketId) {
      await chrome.action.setBadgeText({ tabId, text: 'SY' });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: '#EA580C' });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ tabId, color: '#FFFFFF' });
      }
      await chrome.action.setTitle({
        tabId,
        title: `23Verify™ — Syncro Ticket #${context.ticketId}`,
      });
    } else if (context.onPsaDomain) {
      await chrome.action.setBadgeText({ tabId, text: '•' });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: '#0F172A' });
      await chrome.action.setTitle({
        tabId,
        title: '23Verify™ — Open a Syncro ticket to auto-fill caller details',
      });
    } else {
      await chrome.action.setBadgeText({ tabId, text: '' });
      await chrome.action.setTitle({
        tabId,
        title: 'Open 23Verify™ PSA Side Panel (Alt+Shift+V for Quick Start)',
      });
    }
  } catch {
    // Tab may have closed before badge update completed.
  }
}

function isInspectableWebUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  return /^https?:\/\//i.test(rawUrl);
}

async function resolveTargetWebTab(explicitTab?: chrome.tabs.Tab): Promise<chrome.tabs.Tab | null> {
  if (explicitTab?.id !== undefined && (!explicitTab.url || isInspectableWebUrl(explicitTab.url))) {
    return explicitTab;
  }

  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTab?.id !== undefined) {
      // If active tab is NOT an internal extension/chrome page, use it directly
      // (Note: when `activeTab` is not yet granted, `activeTab.url` may be undefined on normal web pages).
      if (!activeTab.url || isInspectableWebUrl(activeTab.url)) {
        return activeTab;
      }
    }

    // Fallback when sidepanel.html itself is focused as a full tab (e.g. detached tab or E2E runner):
    // find the most recently opened web tab in the current window.
    const windowTabs = await chrome.tabs.query({ lastFocusedWindow: true });
    const webTabs = windowTabs.filter(
      (t) => typeof t.id === 'number' && isInspectableWebUrl(t.url),
    );
    return webTabs[webTabs.length - 1] ?? null;
  } catch {
    return null;
  }
}

async function resolveActiveTabContext(): Promise<{
  tabId?: number;
  context: PsaDetectedContext;
}> {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const context = detectPsaContextFromUrl(activeTab?.url);
    return { tabId: activeTab?.id, context };
  } catch {
    return { context: detectPsaContextFromUrl(null) };
  }
}

async function broadcastContext(context: PsaDetectedContext): Promise<void> {
  const msg: ExtensionMessage = { type: 'v23:active_ticket_changed', context };
  try {
    await chrome.runtime.sendMessage(msg);
  } catch {
    // No side panel listener currently open — expected when panel is closed.
  }
}

async function storePendingQuickStart(snapshot: QuickStartSnapshot): Promise<void> {
  try {
    if (chrome.storage.session) {
      await chrome.storage.session.set({ [PENDING_QUICK_START_SESSION_KEY]: snapshot });
    }
  } catch {
    // Ignore if session storage is unavailable.
  }
}

async function consumePendingQuickStart(): Promise<QuickStartSnapshot | null> {
  try {
    if (!chrome.storage.session) return null;
    const data = await chrome.storage.session.get([PENDING_QUICK_START_SESSION_KEY]);
    const raw = data?.[PENDING_QUICK_START_SESSION_KEY] as QuickStartSnapshot | undefined;
    if (!raw || typeof raw !== 'object') return null;
    await chrome.storage.session.remove([PENDING_QUICK_START_SESSION_KEY]);
    return raw;
  } catch {
    return null;
  }
}

async function broadcastQuickStart(snapshot: QuickStartSnapshot): Promise<void> {
  const msg: ExtensionMessage = { type: 'v23:quick_start_captured', snapshot };
  try {
    await chrome.runtime.sendMessage(msg);
  } catch {
    // Side panel may still be opening; cache in chrome.storage.session so bootstrap() picks it up.
    await storePendingQuickStart(snapshot);
  }
}

async function captureQuickStartFromTab(
  tab: chrome.tabs.Tab | null,
  selectionFallback?: string,
): Promise<QuickStartReadResponse> {
  const config = await loadExtensionConfig();
  if (!config.allowQuickStartTabRead) {
    return {
      ok: false,
      code: 'policy_disabled',
      error:
        'Quick Start active-tab reading is disabled by your organisation’s Enterprise Managed Storage policy. Use Manual entry or Smart Paste.',
    };
  }

  const targetTab = await resolveTargetWebTab(tab ?? undefined);
  if (!targetTab || typeof targetTab.id !== 'number') {
    return {
      ok: false,
      code: 'no_web_tab',
      error: 'No web page tab is active. Open your PSA or CRM ticket tab and try again.',
    };
  }

  if (targetTab.url && !isInspectableWebUrl(targetTab.url)) {
    return {
      ok: false,
      code: 'restricted_url',
      error: 'Browser internal pages (chrome://, edge://, extensions) cannot be read by Quick Start.',
    };
  }

  let parsedOrigin: string | null = null;
  if (targetTab.url) {
    try {
      parsedOrigin = new URL(targetTab.url).origin;
    } catch {
      parsedOrigin = null;
    }
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: targetTab.id, allFrames: false },
      func: collectQuickStartPageInput,
    });
    const rawPage = results?.[0]?.result;
    if (!rawPage) {
      return {
        ok: false,
        code: 'capture_failed',
        error: 'Unable to read ticket fields from this tab. Try highlighting the caller details or using Smart Paste.',
      };
    }

    if (!rawPage.selectionText && selectionFallback) {
      rawPage.selectionText = selectionFallback.slice(0, 2000);
    }

    const snapshot = extractQuickStartFromPayload(rawPage, {
      excludeEmail: config.userEmail,
    });
    return { ok: true, snapshot };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/permission|cannot access|must request|not been invoked/i.test(msg)) {
      return {
        ok: false,
        code: 'needs_host_permission',
        origin: parsedOrigin,
        error: parsedOrigin
          ? `Grant one-time Quick Start access to ${parsedOrigin}, or press Alt+Shift+V / right-click on the ticket page.`
          : 'Press Alt+Shift+V or right-click on the ticket page → "Verify caller in 23Verify™" to grant one-time activeTab access (no permanent site permission required).',
      };
    }
    return {
      ok: false,
      code: 'capture_failed',
      error: `Could not read active tab: ${msg}`,
    };
  }
}

async function syncActiveTabAndNotify(): Promise<void> {
  const { tabId, context } = await resolveActiveTabContext();
  await updateTabBadge(tabId, context);
  await broadcastContext(context);
}

chrome.runtime.onInstalled.addListener(() => {
  void configureSidePanelBehavior();
  registerContextMenus();
  void syncActiveTabAndNotify();
});

chrome.runtime.onStartup.addListener(() => {
  void configureSidePanelBehavior();
  registerContextMenus();
  void syncActiveTabAndNotify();
});

// Ensure panel & menus are registered whenever the MV3 worker wakes up.
void configureSidePanelBehavior();
registerContextMenus();

if (chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== CONTEXT_MENU_QUICK_START_ID) return;
    if (typeof tab?.windowId === 'number' && chrome.sidePanel?.open) {
      void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => undefined);
    }
    void captureQuickStartFromTab(tab ?? null, info.selectionText).then(async (res) => {
      if (res.ok) {
        await storePendingQuickStart(res.snapshot);
        await broadcastQuickStart(res.snapshot);
      }
    });
  });
}

if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== QUICK_START_COMMAND_ID) return;
    if (typeof tab?.windowId === 'number' && chrome.sidePanel?.open) {
      void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => undefined);
    }
    void captureQuickStartFromTab(tab ?? null).then(async (res) => {
      if (res.ok) {
        await storePendingQuickStart(res.snapshot);
        await broadcastQuickStart(res.snapshot);
      }
    });
  });
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs
    .get(tabId)
    .then(async (tab) => {
      const context = detectPsaContextFromUrl(tab.url);
      await updateTabBadge(tabId, context);
      await broadcastContext(context);
    })
    .catch(() => undefined);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo.url && changeInfo.status !== 'complete') return;
  const context = detectPsaContextFromUrl(changeInfo.url ?? tab.url);
  void updateTabBadge(tabId, context);
  if (tab.active) {
    void broadcastContext(context);
  }
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  void syncActiveTabAndNotify();
});

chrome.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
  const msg = rawMessage as Partial<ExtensionMessage> | null;
  if (msg?.type === 'v23:get_active_ticket') {
    void resolveActiveTabContext().then(({ tabId, context }) => {
      void updateTabBadge(tabId, context);
      sendResponse({ ok: true, context });
    });
    return true;
  }
  if (msg?.type === 'v23:read_active_tab_quick_start') {
    void captureQuickStartFromTab(null).then((res) => {
      sendResponse(res);
    });
    return true;
  }
  if (msg?.type === 'v23:get_pending_quick_start') {
    void consumePendingQuickStart().then((snapshot) => {
      sendResponse({ ok: true, snapshot });
    });
    return true;
  }
  return false;
});
