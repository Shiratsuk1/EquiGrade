import { describe, expect, it, vi } from "vitest";

const webContentsViewCalls: Array<Record<string, unknown>> = [];

vi.mock("electron", () => {
  class MockWebContentsView {
    readonly webContents = {
      session: {
        cookies: {
          on: vi.fn(),
          removeListener: vi.fn(),
          get: vi.fn(async () => []),
          set: vi.fn(async () => undefined),
          flushStore: vi.fn(async () => undefined)
        },
        flushStorageData: vi.fn()
      },
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      isDestroyed: vi.fn(() => false),
      debugger: {
        isAttached: vi.fn(() => false),
        detach: vi.fn()
      },
      close: vi.fn(),
      send: vi.fn(),
      getURL: vi.fn(() => ""),
      getTitle: vi.fn(() => ""),
      isLoading: vi.fn(() => false),
      navigationHistory: {
        canGoBack: vi.fn(() => false),
        canGoForward: vi.fn(() => false)
      }
    };

    constructor(options: Record<string, unknown>) {
      webContentsViewCalls.push(options);
    }

    setBounds = vi.fn();
  }

  return {
    app: {
      getPath: vi.fn(() => "C:\\temp\\hengzhun-test-user-data"),
      getAppPath: vi.fn(() => "C:\\temp\\hengzhun-test-app"),
      isPackaged: false
    },
    BrowserWindow: class {},
    WebContentsView: MockWebContentsView,
    dialog: { showSaveDialog: vi.fn() },
    safeStorage: {
      isEncryptionAvailable: vi.fn(() => false),
      encryptString: vi.fn((text: string) => Buffer.from(text)),
      decryptString: vi.fn((buf: Buffer) => buf.toString())
    }
  };
});

import { EmbeddedBrowserSession } from "./browserSession.js";

function createFakeWindow() {
  return {
    isDestroyed: vi.fn(() => false),
    getContentBounds: vi.fn(() => ({ x: 0, y: 0, width: 1280, height: 800 })),
    contentView: {
      addChildView: vi.fn(),
      removeChildView: vi.fn()
    },
    webContents: {
      isDestroyed: vi.fn(() => false),
      send: vi.fn()
    }
  } as unknown as ConstructorParameters<typeof EmbeddedBrowserSession>[0]["window"];
}

describe("EmbeddedBrowserSession WebContentsView background throttling", () => {
  it("disables backgroundThrottling for normal native target sessions", () => {
    webContentsViewCalls.length = 0;
    const session = new EmbeddedBrowserSession({
      window: createFakeWindow(),
      preloadPath: "C:\\temp\\preload.js",
      homeUrl: "https://www.zhixue.com/"
    });

    try {
      expect(webContentsViewCalls).toHaveLength(1);
      const webPreferences = webContentsViewCalls[0].webPreferences as Record<string, unknown>;
      expect(webPreferences.offscreen).toBe(false);
      expect(webPreferences.backgroundThrottling).toBe(false);
    } finally {
      session.dispose();
    }
  });

  it("keeps backgroundThrottling disabled for offscreen inspection sessions", () => {
    webContentsViewCalls.length = 0;
    const session = new EmbeddedBrowserSession({
      window: createFakeWindow(),
      preloadPath: "C:\\temp\\preload.js",
      homeUrl: "https://www.zhixue.com/",
      offscreenRendering: true
    });

    try {
      expect(webContentsViewCalls).toHaveLength(1);
      const webPreferences = webContentsViewCalls[0].webPreferences as Record<string, unknown>;
      expect(webPreferences.offscreen).toBe(true);
      expect(webPreferences.backgroundThrottling).toBe(false);
    } finally {
      session.dispose();
    }
  });
});
