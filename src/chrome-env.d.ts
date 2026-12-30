declare namespace chrome {
  namespace runtime {
    interface MessageSender {
      id?: string;
      url?: string;
      tab?: tabs.Tab;
    }
    interface RuntimeEvent<T extends (...args: never[]) => unknown> {
      addListener(callback: T): void;
      removeListener(callback: T): void;
    }
    const lastError: { message?: string } | undefined;
    function sendMessage<T = unknown>(message: unknown): Promise<T>;
    function getManifest(): { version: string; name: string };
    const onInstalled: RuntimeEvent<(details: { reason: string }) => void>;
    const onStartup: RuntimeEvent<() => void>;
    const onMessage: RuntimeEvent<
      (
        message: unknown,
        sender: MessageSender,
        sendResponse: (response?: unknown) => void,
      ) => boolean | void
    >;
  }

  namespace action {
    function setBadgeText(details: { text: string; tabId?: number }): Promise<void>;
    function setBadgeBackgroundColor(details: { color: string; tabId?: number }): Promise<void>;
    const setBadgeTextColor:
      | ((details: { color: string; tabId?: number }) => Promise<void>)
      | undefined;
    function setTitle(details: { title: string; tabId?: number }): Promise<void>;
  }

  namespace sidePanel {
    function setPanelBehavior(behavior: { openPanelOnActionClick?: boolean }): Promise<void>;
    function setOptions(options: {
      tabId?: number;
      path?: string;
      enabled?: boolean;
    }): Promise<void>;
    function open(options: { tabId?: number; windowId?: number }): Promise<void>;
  }

  namespace tabs {
    interface Tab {
      id?: number;
      windowId?: number;
      active?: boolean;
      url?: string;
      title?: string;
    }
    interface TabChangeInfo {
      status?: string;
      url?: string;
    }
    interface TabActiveInfo {
      tabId: number;
      windowId: number;
    }
    function query(queryInfo: {
      active?: boolean;
      currentWindow?: boolean;
      lastFocusedWindow?: boolean;
    }): Promise<Tab[]>;
    function get(tabId: number): Promise<Tab>;
    function create(createProperties: { url: string }): Promise<Tab>;
    const onActivated: runtime.RuntimeEvent<(activeInfo: TabActiveInfo) => void>;
    const onUpdated: runtime.RuntimeEvent<
      (tabId: number, changeInfo: TabChangeInfo, tab: Tab) => void
    >;
  }

  namespace windows {
    const WINDOW_ID_NONE: number;
    const onFocusChanged: runtime.RuntimeEvent<(windowId: number) => void>;
  }

  namespace storage {
    interface StorageArea {
      get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    }
    const local: StorageArea;
    const managed: StorageArea;
    const session: StorageArea | undefined;
    const onChanged: runtime.RuntimeEvent<
      (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
    >;
  }

  namespace permissions {
    function contains(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
    function request(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
  }

  namespace scripting {
    interface InjectionResult<T = unknown> {
      frameId: number;
      result?: T;
    }
    function executeScript<T = unknown>(injection: {
      target: { tabId: number; allFrames?: boolean };
      func: () => T;
    }): Promise<InjectionResult<T>[]>;
  }

  namespace contextMenus {
    interface CreateProperties {
      id: string;
      title: string;
      contexts?: string[];
    }
    interface OnClickData {
      menuItemId: string | number;
      selectionText?: string;
      pageUrl?: string;
    }
    function create(createProperties: CreateProperties, callback?: () => void): void;
    function removeAll(callback?: () => void): Promise<void> | void;
    const onClicked: runtime.RuntimeEvent<(info: OnClickData, tab?: tabs.Tab) => void>;
  }

  namespace commands {
    const onCommand: runtime.RuntimeEvent<(command: string, tab?: tabs.Tab) => void>;
  }
}
