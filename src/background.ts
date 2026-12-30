import { detectPsaContextFromUrl } from './psa-url-detector.js';
import type { ExtensionMessage, PsaDetectedContext } from './types.js';

async function configureSidePanelBehavior(): Promise<void> {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch {
    // Older Chromium builds may not expose setPanelBehavior; default_path still works.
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
        title: 'Open 23Verify™ PSA Side Panel',
      });
    }
  } catch {
    // Tab may have closed before badge update completed.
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

async function syncActiveTabAndNotify(): Promise<void> {
  const { tabId, context } = await resolveActiveTabContext();
  await updateTabBadge(tabId, context);
  await broadcastContext(context);
}

chrome.runtime.onInstalled.addListener(() => {
  void configureSidePanelBehavior();
  void syncActiveTabAndNotify();
});

chrome.runtime.onStartup.addListener(() => {
  void configureSidePanelBehavior();
  void syncActiveTabAndNotify();
});

// Ensure panel opens on action click whenever the MV3 worker wakes up.
void configureSidePanelBehavior();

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
  return false;
});
