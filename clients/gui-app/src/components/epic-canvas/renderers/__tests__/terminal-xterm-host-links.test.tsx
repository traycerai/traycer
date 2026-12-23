import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { TerminalXtermHost } from "@/components/epic-canvas/renderers/terminal-tile-xterm";
import { __disposeAllXtermHostsForTests } from "@/components/epic-canvas/renderers/xterm-host-registry";
import { LinkTargetProvider } from "@/lib/links/link-target-provider";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { BrowserSessionsSnapshotProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import { createSingleTileCanvas } from "@/stores/epics/canvas/actions";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isBrowserSessionTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { isMac } from "@/lib/keybindings/platform";
import {
  epicScope,
  fakePrepareOpenTab,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

type LinkActivate = (event: MouseEvent, uri: string) => void;

type CapturedOptions = {
  linkHandler?: { activate: LinkActivate };
};

type MockTerminalInstance = {
  readonly options: CapturedOptions;
  readonly buffer: {
    readonly active: { type: "normal" | "alternate" };
  };
  readonly scrollPages: Mock;
  readonly scrollToTop: Mock;
  readonly scrollToBottom: Mock;
};

const VIEW_TAB_ID = "terminal-view-tab";
const SOURCE_TILE: EpicCanvasTileRef = {
  id: "terminal-source-ticket",
  instanceId: "terminal-source-ticket-instance",
  type: "ticket",
  name: "Ticket",
  hostId: "host-terminal",
};

const xtermMocks = vi.hoisted(() => ({
  terminals: [] as MockTerminalInstance[],
  customKeyHandlers: [] as Array<(event: KeyboardEvent) => boolean>,
  webLinksHandlers: [] as LinkActivate[],
  openExternalLink: vi.fn(() => Promise.resolve()),
  openTab: vi.fn<BrowserSessionsState["openTab"]>(() =>
    Promise.resolve({
      sessionId: "session-terminal",
      tabId: "tab-terminal",
      handoffToken: null,
    }),
  ),
}));

// Platform-dependent keyboard behavior (plain Home/End scroll history on macOS
// only) needs both branches testable; jsdom always reports non-mac.
const platformMock = vi.hoisted(() => ({ isMac: false }));
vi.mock("@/lib/keybindings/platform", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/keybindings/platform")>();
  return { ...actual, isMac: () => platformMock.isMac };
});

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    openExternalLink: xtermMocks.openExternalLink,
  }),
}));

// The link seam reaches the desktop bridge through `RunnerHostContext`, which
// this suite has no provider for; the terminal's own `useRunnerHost` mock
// above covers its file-drop wiring only.
vi.mock("@/lib/links/open-external-link", () => ({
  useOpenExternalLink: () => ({
    isPending: false,
    mutateAsync: xtermMocks.openExternalLink,
  }),
}));

vi.mock("@/lib/terminal-theme", () => ({
  useTerminalTheme: () => ({}),
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class MockTerminal {
    cols = 80;
    rows = 24;
    options: CapturedOptions & Record<string, unknown>;
    readonly buffer = {
      active: { baseY: 0, length: 24, type: "normal" as const },
    };
    // Real cell-width behaviour is covered in
    // terminal-xterm-host-unicode-width.test.tsx against a real Terminal; here
    // the addon just needs somewhere to register.
    readonly unicode = { activeVersion: "6", register: vi.fn() };
    readonly focus = vi.fn();
    readonly scrollPages = vi.fn();
    readonly scrollToTop = vi.fn();
    readonly scrollToBottom = vi.fn();

    constructor(options: Record<string, unknown>) {
      this.options = options;
      xtermMocks.terminals.push(this);
    }

    loadAddon(addon: { activate: (terminal: unknown) => void } | object): void {
      if ("activate" in addon && typeof addon.activate === "function") {
        addon.activate(this);
      }
    }

    open(_container: HTMLElement): void {}

    attachCustomKeyEventHandler(
      handler: (event: KeyboardEvent) => boolean,
    ): void {
      xtermMocks.customKeyHandlers.push(handler);
    }

    onData(_listener: (data: string) => void): { dispose: () => void } {
      return { dispose: vi.fn() };
    }

    onRender(_listener: () => void): { dispose: () => void } {
      return { dispose: vi.fn() };
    }

    write(_chunk: string): void {}

    resize(cols: number, rows: number): void {
      this.cols = cols;
      this.rows = rows;
    }

    refresh(_start: number, _end: number): void {}

    dispose(): void {}
  },
}));

vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class MockSearchAddon {
    readonly findNext = vi.fn(() => true);
    readonly findPrevious = vi.fn(() => true);
    readonly clearDecorations = vi.fn();

    onDidChangeResults(_listener: () => void): { dispose: () => void } {
      return { dispose: vi.fn() };
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class MockFitAddon {
    proposeDimensions(): undefined {
      return undefined;
    }

    fit(): void {}
  },
}));

vi.mock("@xterm/addon-clipboard", () => ({
  ClipboardAddon: class MockClipboardAddon {},
}));

vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class MockWebLinksAddon {
    constructor(handler: LinkActivate) {
      xtermMocks.webLinksHandlers.push(handler);
    }
  },
}));

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class MockWebglAddon {
    onContextLoss(_listener: () => void): { dispose: () => void } {
      return { dispose: vi.fn() };
    }

    clearTextureAtlas(): void {}

    dispose(): void {}
  },
}));

function renderHost(): void {
  render(
    <TerminalXtermHost
      sessionId="test-session"
      hostId="host-1"
      tileKind="terminal"
      instanceId="test-instance"
      effectiveCols={80}
      effectiveRows={24}
      onUserInput={vi.fn()}
      onContainerResize={vi.fn()}
      onWriterReady={vi.fn()}
      shouldFocusOnActivePane={false}
      registerImperativeFocus
      findTargetId={null}
      keepAlive={false}
      chrome="padded"
      onTerminalReady={null}
    />,
  );
}

function renderHostWithBrowserRouting(): void {
  const canvas = createSingleTileCanvas(SOURCE_TILE);
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: {
        tabId: VIEW_TAB_ID,
        epicId: "epic-terminal",
        name: "Terminal",
      },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: canvas,
    },
  });
  const sessions: BrowserSessionsState = {
    hostId: SOURCE_TILE.hostId,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 0,
    items: [],
    viewports: {},
    setViewport: () => Promise.reject(new Error("not used")),
    reportViewport: () => undefined,
    errorMessage: null,
    retry: () => undefined,
    openTab: xtermMocks.openTab,
    prepareOpenTab: fakePrepareOpenTab({
      hostId: () => SOURCE_TILE.hostId,
      scope: epicScope("epic-terminal"),
      openTab: xtermMocks.openTab,
    }),
    closeTab: () => Promise.resolve(),
    attachTab: () => Promise.reject(new Error("not used")),
    moveTab: () => Promise.reject(new Error("not used")),
  };
  render(
    <BrowserSessionsContext.Provider value={sessions}>
      {/* The click-time reader lives on the snapshot context. */}
      <BrowserSessionsSnapshotProvider value={sessions}>
        <LinkTargetProvider epicId="epic-terminal" viewTabId={VIEW_TAB_ID}>
          <TerminalXtermHost
            hostId={SOURCE_TILE.hostId}
            sessionId="test-session"
            tileKind="terminal"
            instanceId="test-instance"
            effectiveCols={80}
            effectiveRows={24}
            onUserInput={vi.fn()}
            onContainerResize={vi.fn()}
            onWriterReady={vi.fn()}
            onTerminalReady={null}
            shouldFocusOnActivePane={false}
            registerImperativeFocus
            findTargetId={null}
            keepAlive={false}
            chrome="padded"
          />
        </LinkTargetProvider>
      </BrowserSessionsSnapshotProvider>
    </BrowserSessionsContext.Provider>,
  );
}

describe("<TerminalXtermHost /> link handling", () => {
  afterEach(() => {
    platformMock.isMac = false;
    cleanup();
    __disposeAllXtermHostsForTests();
    xtermMocks.terminals.length = 0;
    xtermMocks.customKeyHandlers.length = 0;
    xtermMocks.webLinksHandlers.length = 0;
    xtermMocks.openExternalLink.mockClear();
    xtermMocks.openTab.mockClear();
    useEpicCanvasStore.setState({ canvasByTabId: {}, tabsById: {} });
    useSettingsStore.setState({
      linkOpen: {
        default: "in-app",
        markdown: "in-app",
        terminal: "in-app",
        github: "in-app",
        image: "in-app",
      },
      browserDevOrigins: [],
    });
  });

  // OSC 8 hyperlinks (e.g. Codex's OAuth sign-in URL) flow through xterm's
  // built-in OscLinkProvider, which falls back to a dead `window.open` confirm
  // dialog unless `options.linkHandler` is set. Guard that we set it and route
  // it to the host browser.
  it("routes OSC 8 hyperlinks through the host browser via linkHandler", async () => {
    renderHost();

    await waitFor(() => {
      expect(xtermMocks.terminals[0]?.options.linkHandler).toBeDefined();
    });

    const linkHandler = xtermMocks.terminals[0].options.linkHandler;
    if (linkHandler === undefined) {
      throw new Error("OSC 8 linkHandler was not registered");
    }

    linkHandler.activate(
      new MouseEvent("click"),
      "https://auth.openai.com/oauth",
    );

    expect(xtermMocks.openExternalLink).toHaveBeenCalledWith(
      "https://auth.openai.com/oauth",
    );
  });

  it("routes plain-text URLs through the host browser via WebLinksAddon", async () => {
    renderHost();

    await waitFor(() => {
      expect(xtermMocks.webLinksHandlers[0]).toBeDefined();
    });

    xtermMocks.webLinksHandlers[0](
      new MouseEvent("click"),
      "https://example.test/plain",
    );

    expect(xtermMocks.openExternalLink).toHaveBeenCalledWith(
      "https://example.test/plain",
    );
  });

  it("opens plain-text URLs through the host and places its session pointer", async () => {
    renderHostWithBrowserRouting();

    await waitFor(() => {
      expect(xtermMocks.webLinksHandlers[0]).toBeDefined();
    });

    xtermMocks.webLinksHandlers[0](
      new MouseEvent("click"),
      "http://localhost:5173/plain",
    );

    expect(xtermMocks.openTab).toHaveBeenCalledWith(
      null,
      "http://localhost:5173/plain",
    );
    expect(xtermMocks.openExternalLink).not.toHaveBeenCalled();
    await waitFor(() => {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID];
      expect(
        Object.values(canvas?.tilesByInstanceId ?? {}).filter(
          (tile) => tile !== undefined && isBrowserSessionTileRef(tile),
        ),
      ).toMatchObject([
        {
          type: "browser-session",
          hostId: SOURCE_TILE.hostId,
          sessionId: "session-terminal",
          tabId: "tab-terminal",
        },
      ]);
    });
    expect(useSettingsStore.getState().browserDevOrigins).toEqual([
      "http://localhost:5173",
    ]);
  });

  it("scrolls terminal history instead of sending Page Up and Page Down to the PTY", async () => {
    renderHost();

    await waitFor(() => {
      expect(xtermMocks.customKeyHandlers[0]).toBeDefined();
    });

    const handler = xtermMocks.customKeyHandlers[0];
    const pageUp = new KeyboardEvent("keydown", { key: "PageUp" });
    const pageDown = new KeyboardEvent("keydown", { key: "PageDown" });
    const preventPageUpDefault = vi.spyOn(pageUp, "preventDefault");
    const stopPageUpPropagation = vi.spyOn(pageUp, "stopPropagation");
    const preventPageDownDefault = vi.spyOn(pageDown, "preventDefault");
    const stopPageDownPropagation = vi.spyOn(pageDown, "stopPropagation");

    expect(handler(pageUp)).toBe(false);
    expect(handler(pageDown)).toBe(false);

    expect(xtermMocks.terminals[0].scrollPages).toHaveBeenNthCalledWith(1, -1);
    expect(xtermMocks.terminals[0].scrollPages).toHaveBeenNthCalledWith(2, 1);
    expect(preventPageUpDefault).toHaveBeenCalledTimes(1);
    expect(stopPageUpPropagation).toHaveBeenCalledTimes(1);
    expect(preventPageDownDefault).toHaveBeenCalledTimes(1);
    expect(stopPageDownPropagation).toHaveBeenCalledTimes(1);
  });

  it("passes Page Up and Page Down through on the alternate buffer", async () => {
    renderHost();

    await waitFor(() => {
      expect(xtermMocks.customKeyHandlers[0]).toBeDefined();
    });

    const terminal = xtermMocks.terminals[0];
    terminal.buffer.active.type = "alternate";
    const handler = xtermMocks.customKeyHandlers[0];
    const pageUp = new KeyboardEvent("keydown", { key: "PageUp" });
    const pageDown = new KeyboardEvent("keydown", { key: "PageDown" });

    expect(handler(pageUp)).toBe(true);
    expect(handler(pageDown)).toBe(true);
    expect(terminal.scrollPages).not.toHaveBeenCalled();
  });

  it("scrolls to terminal history boundaries and passes the chords through on the alternate buffer", async () => {
    renderHost();

    await waitFor(() => {
      expect(xtermMocks.customKeyHandlers[0]).toBeDefined();
    });

    const terminal = xtermMocks.terminals[0];
    const handler = xtermMocks.customKeyHandlers[0];
    const platformModifier = isMac() ? { metaKey: true } : { ctrlKey: true };
    const homeCode = isMac() ? "ArrowLeft" : "Home";
    const endCode = isMac() ? "ArrowRight" : "End";

    expect(
      handler(new KeyboardEvent("keydown", { key: "End", code: endCode })),
    ).toBe(true);
    expect(terminal.scrollToBottom).not.toHaveBeenCalled();

    expect(
      handler(
        new KeyboardEvent("keydown", {
          key: "Home",
          code: homeCode,
          ...platformModifier,
        }),
      ),
    ).toBe(false);
    expect(
      handler(
        new KeyboardEvent("keydown", {
          key: "End",
          code: endCode,
          ...platformModifier,
        }),
      ),
    ).toBe(false);
    expect(terminal.scrollToTop).toHaveBeenCalledTimes(1);
    expect(terminal.scrollToBottom).toHaveBeenCalledTimes(1);

    terminal.buffer.active.type = "alternate";
    expect(
      handler(
        new KeyboardEvent("keydown", {
          key: "Home",
          code: homeCode,
          ...platformModifier,
        }),
      ),
    ).toBe(true);
    expect(
      handler(
        new KeyboardEvent("keydown", {
          key: "End",
          code: endCode,
          ...platformModifier,
        }),
      ),
    ).toBe(true);
    expect(terminal.scrollToTop).toHaveBeenCalledTimes(1);
    expect(terminal.scrollToBottom).toHaveBeenCalledTimes(1);
  });

  it("scrolls history with plain Home/End on macOS and passes them through on the alternate buffer", async () => {
    platformMock.isMac = true;
    renderHost();

    await waitFor(() => {
      expect(xtermMocks.customKeyHandlers[0]).toBeDefined();
    });

    const terminal = xtermMocks.terminals[0];
    const handler = xtermMocks.customKeyHandlers[0];

    expect(
      handler(new KeyboardEvent("keydown", { key: "Home", code: "Home" })),
    ).toBe(false);
    expect(terminal.scrollToTop).toHaveBeenCalledTimes(1);
    expect(
      handler(new KeyboardEvent("keydown", { key: "End", code: "End" })),
    ).toBe(false);
    expect(terminal.scrollToBottom).toHaveBeenCalledTimes(1);

    // Shift+Home is a selection/passthrough chord, not a scroll command.
    expect(
      handler(
        new KeyboardEvent("keydown", {
          key: "Home",
          code: "Home",
          shiftKey: true,
        }),
      ),
    ).toBe(true);
    expect(terminal.scrollToTop).toHaveBeenCalledTimes(1);

    terminal.buffer.active.type = "alternate";
    expect(
      handler(new KeyboardEvent("keydown", { key: "Home", code: "Home" })),
    ).toBe(true);
    expect(
      handler(new KeyboardEvent("keydown", { key: "End", code: "End" })),
    ).toBe(true);
    expect(terminal.scrollToTop).toHaveBeenCalledTimes(1);
    expect(terminal.scrollToBottom).toHaveBeenCalledTimes(1);
  });

  it("keeps plain Home/End as shell line-edit keys off macOS", async () => {
    renderHost();

    await waitFor(() => {
      expect(xtermMocks.customKeyHandlers[0]).toBeDefined();
    });

    const terminal = xtermMocks.terminals[0];
    const handler = xtermMocks.customKeyHandlers[0];

    expect(
      handler(new KeyboardEvent("keydown", { key: "Home", code: "Home" })),
    ).toBe(true);
    expect(
      handler(new KeyboardEvent("keydown", { key: "End", code: "End" })),
    ).toBe(true);
    expect(terminal.scrollToTop).not.toHaveBeenCalled();
    expect(terminal.scrollToBottom).not.toHaveBeenCalled();
  });
});
