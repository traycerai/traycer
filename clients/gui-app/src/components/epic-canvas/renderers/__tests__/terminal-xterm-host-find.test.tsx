import {
  toggleTerminalKeyBarModifier,
  resetTerminalKeyBarLatchForTests,
} from "@/lib/terminals/terminal-key-bar-latch";
import { act, StrictMode, useState } from "react";
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  onTestFinished,
} from "vitest";
import { toast } from "sonner";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import {
  cleanup,
  fireEvent,
  render as renderUi,
  type RenderResult,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { TerminalXtermHost } from "@/components/epic-canvas/renderers/terminal-tile-xterm";
import { TerminalGridMeasureProbe } from "@/components/epic-canvas/renderers/terminal-grid-measure-probe";
import {
  __disposeAllXtermHostsForTests,
  __getXtermHostEntryForTests,
  reconcileXtermHostAfterLayoutTransition,
} from "@/components/epic-canvas/renderers/xterm-host-registry";
import { useFindInPageStore } from "@/stores/find-in-page/find-in-page-store";
import { useTerminalFindStore } from "@/stores/find-in-page/terminal-find-store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useTileFindStore } from "@/stores/tile-find";
import type { TerminalDataWriter } from "@/stores/terminals/terminal-session-store";
import type { TerminalTileFindKind } from "@/components/epic-canvas/renderers/terminal-tile-find-adapter";
import {
  focusTerminalInstance,
  resetTerminalFocusRegistryForTests,
} from "@/lib/terminals/terminal-focus-registry";
import { PaneActivationFocusIntentContext } from "@/components/epic-canvas/pane-activation";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ReactNode } from "react";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";

/**
 * Every link surface below reaches the external-link bridge mutation, which
 * needs a `QueryClientProvider` above it.
 */
function render(ui: ReactNode): RenderResult {
  return renderUi(ui, { wrapper: WithTestQueryClient });
}

type Disposable = {
  readonly dispose: () => void;
};

interface SearchResult {
  readonly resultIndex: number;
  readonly resultCount: number;
}

type SearchResultListener = (result: SearchResult) => void;

type MockTerminalInstance = {
  readonly focus: Mock;
  readonly paste: Mock;
  readonly textarea: HTMLTextAreaElement;
  readonly isDisposed: () => boolean;
};

type MockSearchAddonInstance = {
  readonly findNext: Mock;
  readonly findPrevious: Mock;
  readonly clearDecorations: Mock;
  emitResults(result: SearchResult): void;
};

const xtermMocks = vi.hoisted(() => ({
  terminals: [] as MockTerminalInstance[],
  searchAddons: [] as MockSearchAddonInstance[],
  // Ordered log of repaint-relevant engine calls, used to assert the reshow
  // repair runs `clearTextureAtlas` BEFORE `refresh`.
  repaintLog: [] as string[],
}));

const runnerHostMocks = vi.hoisted(() => ({
  openExternalLink: vi.fn(() => Promise.resolve()),
  resolveDroppedFilePaths: vi.fn(() =>
    Promise.resolve([] as readonly string[]),
  ),
  copyDroppedFilePaths: vi.fn((paths: readonly string[]) =>
    Promise.resolve(paths),
  ),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    openExternalLink: runnerHostMocks.openExternalLink,
    fileDrops: {
      resolveDroppedFilePaths: runnerHostMocks.resolveDroppedFilePaths,
      copyDroppedFilePaths: runnerHostMocks.copyDroppedFilePaths,
    },
  }),
}));

vi.mock("@/lib/terminal-theme", () => ({
  useTerminalTheme: () => ({}),
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class MockTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    readonly buffer = { active: { baseY: 0, length: 24 } };
    // Real cell-width behaviour is covered in
    // terminal-xterm-host-unicode-width.test.tsx against a real Terminal; here
    // the addon just needs somewhere to register.
    readonly unicode = { activeVersion: "6", register: vi.fn() };
    readonly textarea = document.createElement("textarea");
    readonly focus = vi.fn(() => this.textarea.focus());
    readonly paste = vi.fn((data: string) => {
      this.dataListeners.forEach((listener) => {
        listener(`\x1b[200~${data}\x1b[201~`);
      });
    });
    private readonly dataListeners: Array<(data: string) => void> = [];
    private disposed = false;

    constructor(options: Record<string, unknown>) {
      this.options = options;
      this.textarea.addEventListener("keydown", (event) => {
        if (event.key.length !== 1) return;
        this.dataListeners.forEach((listener) => listener(event.key));
      });
      xtermMocks.terminals.push(this);
    }

    loadAddon(addon: { activate: (terminal: unknown) => void } | object): void {
      if ("activate" in addon && typeof addon.activate === "function") {
        addon.activate(this);
      }
    }

    open(container: HTMLElement): void {
      container.appendChild(this.textarea);
      setTimeout(() => {
        if (this.disposed) {
          throw new TypeError(
            "Cannot read properties of undefined (reading 'dimensions')",
          );
        }
      }, 0);
    }

    attachCustomKeyEventHandler(
      _handler: (event: KeyboardEvent) => boolean,
    ): void {}

    onData(listener: (data: string) => void): Disposable {
      this.dataListeners.push(listener);
      return {
        dispose: vi.fn(() => {
          const index = this.dataListeners.indexOf(listener);
          if (index >= 0) {
            this.dataListeners.splice(index, 1);
          }
        }),
      };
    }

    onRender(_listener: () => void): Disposable {
      return { dispose: vi.fn() };
    }

    write(chunk: string, callback: (() => void) | undefined): void {
      if (chunk.includes("\x1b[6n")) {
        this.dataListeners.forEach((listener) => {
          listener("\x1b[16;39R");
        });
      }
      // Real xterm answers OSC 11 colour queries with its themed background.
      if (chunk.includes("\x1b]11;?")) {
        this.dataListeners.forEach((listener) => {
          listener("\x1b]11;rgb:ffff/ffff/ffff\x07");
        });
      }
      if (callback !== undefined) {
        callback();
      }
    }

    resize(cols: number, rows: number): void {
      this.cols = cols;
      this.rows = rows;
    }

    refresh(_start: number, _end: number): void {
      xtermMocks.repaintLog.push("refresh");
    }

    isDisposed(): boolean {
      return this.disposed;
    }

    dispose(): void {
      this.disposed = true;
    }
  },
}));

vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class MockSearchAddon {
    readonly findNext = vi.fn(() => true);
    readonly findPrevious = vi.fn(() => true);
    readonly clearDecorations = vi.fn();
    private readonly resultListeners: SearchResultListener[] = [];

    constructor() {
      xtermMocks.searchAddons.push(this);
    }

    onDidChangeResults(listener: SearchResultListener): Disposable {
      this.resultListeners.push(listener);
      return {
        dispose: vi.fn(() => {
          const index = this.resultListeners.indexOf(listener);
          if (index >= 0) {
            this.resultListeners.splice(index, 1);
          }
        }),
      };
    }

    emitResults(result: SearchResult): void {
      this.resultListeners.forEach((listener) => listener(result));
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
    constructor(_handler: (event: MouseEvent, uri: string) => void) {}
  },
}));

vi.mock("@xterm/addon-canvas", () => ({
  CanvasAddon: class MockCanvasAddon {
    clearTextureAtlas(): void {
      xtermMocks.repaintLog.push("clearAtlas");
    }

    dispose(): void {}
  },
}));

interface ScopedTerminalHostProps {
  readonly tileKind: TerminalTileFindKind;
  readonly instanceId: string;
  readonly sessionId: string;
  readonly tileId: string;
  readonly isActive: boolean;
  readonly keepAlive: boolean;
}

function ScopedTerminalHost(props: ScopedTerminalHostProps) {
  const node = createTerminalNode({
    tileKind: props.tileKind,
    instanceId: props.instanceId,
    sessionId: props.sessionId,
  });
  const viewTabId = `view-${props.tileId}`;
  const findTargetId = props.isActive
    ? `${props.tileKind}:${viewTabId}:${props.tileId}:${props.sessionId}`
    : null;
  return (
    <TileFindScope
      node={node}
      viewTabId={viewTabId}
      tileId={props.tileId}
      epicId="epic-1"
      isActive={props.isActive}
    >
      <TerminalXtermHost
        sessionId={props.sessionId}
        hostId="host-1"
        tileKind={props.tileKind}
        instanceId={props.instanceId}
        effectiveCols={80}
        effectiveRows={24}
        onUserInput={vi.fn()}
        onContainerResize={vi.fn()}
        onWriterReady={vi.fn()}
        shouldFocusOnActivePane={props.isActive}
        registerImperativeFocus
        findTargetId={findTargetId}
        keepAlive={props.keepAlive}
        chrome="padded"
        onTerminalReady={null}
      />
    </TileFindScope>
  );
}

function createTerminalNode(args: {
  readonly tileKind: TerminalTileFindKind;
  readonly instanceId: string;
  readonly sessionId: string;
}): EpicCanvasTileRef {
  return {
    id: args.sessionId,
    instanceId: args.instanceId,
    type: args.tileKind,
    name: "Terminal",
    titleSource: "manual",
    hostId: "host-1",
    cwd: "/tmp",
  };
}

function getSearchAddon(index: number): MockSearchAddonInstance {
  const addon = xtermMocks.searchAddons.at(index);
  if (addon === undefined) {
    throw new Error(`Expected search addon at index ${index}`);
  }
  return addon;
}

function renderPlainHost(shouldFocusOnActivePane: boolean): void {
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
      shouldFocusOnActivePane={shouldFocusOnActivePane}
      registerImperativeFocus
      findTargetId={null}
      keepAlive={false}
      chrome="padded"
      onTerminalReady={null}
    />,
  );
}

describe("<TerminalXtermHost /> terminal find", () => {
  afterEach(() => {
    cleanup();
    resetTerminalFocusRegistryForTests();
    resetTerminalKeyBarLatchForTests();
    __disposeAllXtermHostsForTests();
    resetNegotiatedManifests();
    vi.useRealTimers();
    xtermMocks.terminals.length = 0;
    xtermMocks.searchAddons.length = 0;
    xtermMocks.repaintLog.length = 0;
    runnerHostMocks.openExternalLink.mockClear();
    runnerHostMocks.resolveDroppedFilePaths.mockReset();
    runnerHostMocks.resolveDroppedFilePaths.mockResolvedValue([]);
    runnerHostMocks.copyDroppedFilePaths.mockReset();
    runnerHostMocks.copyDroppedFilePaths.mockImplementation((paths) =>
      Promise.resolve(paths),
    );
    useTerminalFindStore.setState({ activeController: null });
    useFindInPageStore.setState({
      isOpen: false,
      query: "",
      matches: null,
      matchCase: false,
      advanceForwardNonce: 0,
      advanceBackwardNonce: 0,
      focusRequestNonce: 0,
    });
    useTileFindStore.getState().resetForTests();
  });

  it("keeps landing focus parked through the real measurement-probe to live-host handoff", async () => {
    const instanceId = "landing-focus-instance";
    const sessionId = "landing-focus-session";
    const onLiveInput = vi.fn();

    focusTerminalInstance(instanceId);
    const rendered = render(
      <TerminalGridMeasureProbe
        sessionId={sessionId}
        hostId="host-1"
        instanceId={instanceId}
        tileKind="terminal"
        chrome="flush"
        onMeasured={vi.fn()}
      />,
    );

    await waitFor(() => expect(xtermMocks.terminals).toHaveLength(1));
    const terminal = xtermMocks.terminals[0];
    expect(terminal.focus).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(terminal.textarea);

    rendered.rerender(
      <TerminalXtermHost
        sessionId={sessionId}
        hostId="host-1"
        tileKind="terminal"
        instanceId={instanceId}
        effectiveCols={80}
        effectiveRows={24}
        onUserInput={onLiveInput}
        onContainerResize={vi.fn()}
        onWriterReady={vi.fn()}
        shouldFocusOnActivePane={false}
        registerImperativeFocus
        findTargetId={null}
        keepAlive
        chrome="flush"
        onTerminalReady={null}
      />,
    );

    await waitFor(() => expect(document.activeElement).toBe(terminal.textarea));
    expect(terminal.focus).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(terminal.textarea, { key: "x", code: "KeyX" });
    expect(onLiveInput).toHaveBeenCalledWith("x");
  });

  it("reuses one xterm engine across a StrictMode remount, then disposes it once on unmount", () => {
    vi.useFakeTimers();

    const rendered = render(
      <StrictMode>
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
          findTargetId="terminal:test"
          keepAlive={false}
          chrome="padded"
          onTerminalReady={null}
        />
      </StrictMode>,
    );

    // StrictMode mounts → unmounts → remounts synchronously. The unmount's
    // disposal is deferred (a macrotask), so the remount's re-acquire cancels
    // it and reclaims the SAME engine instead of building a fresh one. Eager
    // disposal here is the blank-terminal-on-refresh bug: it throws away the
    // engine that already rendered the one-shot host snapshot.
    expect(xtermMocks.terminals).toHaveLength(1);
    expect(() => vi.runOnlyPendingTimers()).not.toThrow();
    expect(xtermMocks.terminals[0].isDisposed()).toBe(false);

    // A real unmount has no remount to cancel the deferred disposal, so the
    // engine is torn down. The startup Viewport timer must still drain first
    // without throwing.
    rendered.unmount();
    expect(() => vi.runAllTimers()).not.toThrow();
    expect(xtermMocks.terminals[0].isDisposed()).toBe(true);
  });

  it("reconciles a registered engine after a layout transition and ignores a missing one", () => {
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
    const entry = __getXtermHostEntryForTests("test-instance");
    if (entry === null) throw new Error("Expected a registered xterm engine");
    const reconcile = vi.spyOn(entry.controls, "reconcileWithHost");

    reconcileXtermHostAfterLayoutTransition("test-instance");

    expect(reconcile).toHaveBeenCalledOnce();
    expect(reconcile).toHaveBeenCalledWith(entry.term.cols, entry.term.rows);
    expect(() =>
      reconcileXtermHostAfterLayoutTransition("missing-instance"),
    ).not.toThrow();
  });

  function terminalProps() {
    return {
      sessionId: "test-session",
      hostId: "host-1",
      tileKind: "terminal",
      instanceId: "test-instance",
      effectiveCols: 80,
      effectiveRows: 24,
      onUserInput: vi.fn(),
      onContainerResize: vi.fn(),
      onWriterReady: vi.fn(),
      shouldFocusOnActivePane: false,
      registerImperativeFocus: true,
      findTargetId: "terminal:test",
      keepAlive: false,
      chrome: "padded",
      onTerminalReady: null,
    } as const;
  }

  it("applies this terminal's Ctrl latch to the next typed key only", () => {
    const props = terminalProps();
    render(<TerminalXtermHost {...props} />);
    toggleTerminalKeyBarModifier(props.instanceId, "ctrl");
    const { textarea } = xtermMocks.terminals[0];
    fireEvent.keyDown(textarea, { key: "c" });
    fireEvent.keyDown(textarea, { key: "c" });
    expect(props.onUserInput.mock.calls).toEqual([["\x03"], ["c"]]);
  });

  it("clears the glyph atlas before refreshing when a hidden pane becomes visible", () => {
    const hostProps = terminalProps();
    const rendered = render(
      <PaneVisibilityContext value={false}>
        <TerminalXtermHost {...hostProps} />
      </PaneVisibilityContext>,
    );

    // Hidden on mount: the visible-pane repair must not have run yet.
    expect(xtermMocks.repaintLog).not.toContain("refresh");

    // Drop the mount-time atlas/theme churn so the assertion isolates the
    // reshow path.
    xtermMocks.repaintLog.length = 0;

    act(() => {
      rendered.rerender(
        <PaneVisibilityContext value>
          <TerminalXtermHost {...hostProps} />
        </PaneVisibilityContext>,
      );
    });

    // Two repaints, in this order. This host was born hidden and never held an
    // addon, so the first refresh is the FIRST presentation loading one - not a
    // restoration after disposal, which is covered in
    // terminal-xterm-host-presentation.test.tsx. What this pins is the call
    // ORDER of the two effects:
    //   1. the presentation gate loads the canvas addon and repaints into it;
    //   2. the reshow repair then clears the (possibly invalidated) glyph atlas
    //      BEFORE forcing its own full repaint, so every cell re-rasterizes in
    //      the current theme instead of painting from a stale/cleared atlas -
    //      the blank-grid / default-color regression after returning from
    //      `display:none`.
    // Deliberately NOT evidence that the restore happens before paint: the
    // presentation effect is declared ahead of the repair, so this sequence
    // would hold even if it were passive. The layout-vs-passive claim is pinned
    // by the ordering observer in the presentation suite, and first-frame
    // pixels only by the live render check.
    expect(xtermMocks.repaintLog).toEqual(["refresh", "clearAtlas", "refresh"]);
  });

  it("repairs both visible split terminals while only the focused member owns find and DOM focus", () => {
    vi.useFakeTimers();
    render(
      <>
        <PaneSurfaceActivityContext.Provider
          value={{ visible: true, focused: true }}
        >
          <PaneVisibilityContext value>
            <TerminalXtermHost
              sessionId="split-left"
              hostId="host-1"
              tileKind="terminal"
              instanceId="split-left-instance"
              effectiveCols={80}
              effectiveRows={24}
              onUserInput={vi.fn()}
              onContainerResize={vi.fn()}
              onWriterReady={vi.fn()}
              shouldFocusOnActivePane
              registerImperativeFocus
              findTargetId="terminal:split-left"
              keepAlive={false}
              chrome="padded"
              onTerminalReady={null}
            />
          </PaneVisibilityContext>
        </PaneSurfaceActivityContext.Provider>
        <PaneSurfaceActivityContext.Provider
          value={{ visible: true, focused: false }}
        >
          <PaneVisibilityContext value>
            <TerminalXtermHost
              sessionId="split-right"
              hostId="host-1"
              tileKind="terminal"
              instanceId="split-right-instance"
              effectiveCols={80}
              effectiveRows={24}
              onUserInput={vi.fn()}
              onContainerResize={vi.fn()}
              onWriterReady={vi.fn()}
              shouldFocusOnActivePane
              registerImperativeFocus
              findTargetId="terminal:split-right"
              keepAlive={false}
              chrome="padded"
              onTerminalReady={null}
            />
          </PaneVisibilityContext>
        </PaneSurfaceActivityContext.Provider>
      </>,
    );

    // Both split members mount presented, so each one's presentation layout
    // effect loads a canvas addon and repaints (the two leading refreshes, both
    // before paint) and each one's passive reshow repair then clears its atlas
    // and repaints again. Neither pane's presentation is suppressed by the
    // other's - being unfocused is not being unpresented.
    expect(xtermMocks.repaintLog).toEqual([
      "refresh",
      "refresh",
      "clearAtlas",
      "refresh",
      "clearAtlas",
      "refresh",
    ]);
    act(() => {
      vi.runAllTimers();
    });
    expect(xtermMocks.terminals[0]?.focus).toHaveBeenCalledTimes(1);
    expect(xtermMocks.terminals[1]?.focus).not.toHaveBeenCalled();
    expect(useTerminalFindStore.getState().activeController?.id).toBe(
      "terminal:split-left",
    );
  });

  it("searches the terminal without taking focus from the find input", async () => {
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
        shouldFocusOnActivePane
        registerImperativeFocus
        findTargetId="terminal:test"
        keepAlive={false}
        chrome="padded"
        onTerminalReady={null}
      />,
    );

    await waitFor(() => {
      expect(useTerminalFindStore.getState().activeController).not.toBeNull();
    });

    const controller = useTerminalFindStore.getState().activeController;
    if (controller === null) {
      throw new Error("Terminal find controller was not registered");
    }
    xtermMocks.terminals[0].focus.mockClear();

    controller.findNext("needle", false, false);

    expect(xtermMocks.searchAddons[0].findNext).toHaveBeenCalledWith(
      "needle",
      expect.objectContaining({ incremental: false }),
    );
    expect(xtermMocks.terminals[0].focus).not.toHaveBeenCalled();
  });

  it("publishes legacy terminal result events to the global find store", async () => {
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
        shouldFocusOnActivePane
        registerImperativeFocus
        findTargetId="terminal:test"
        keepAlive={false}
        chrome="padded"
        onTerminalReady={null}
      />,
    );

    await waitFor(() => {
      expect(useTerminalFindStore.getState().activeController).not.toBeNull();
    });

    const controller = useTerminalFindStore.getState().activeController;
    if (controller === null) {
      throw new Error("Terminal find controller was not registered");
    }

    act(() => {
      controller.findNext("needle", false, false);
      getSearchAddon(0).emitResults({ resultIndex: 1, resultCount: 4 });
    });

    expect(useFindInPageStore.getState().matches).toEqual({
      current: 2,
      total: 4,
    });
  });

  it("delegates tile-local terminal search commands to xterm", async () => {
    render(
      <ScopedTerminalHost
        tileKind="terminal"
        instanceId="terminal-instance"
        sessionId="terminal-session"
        tileId="terminal-pane"
        isActive
        keepAlive={false}
      />,
    );

    await waitFor(() => {
      expect(
        useTileFindStore.getState().targetsByTileInstanceId["terminal-instance"]
          ?.adapter.tileKind,
      ).toBe("terminal");
    });

    act(() => {
      useTileFindStore.getState().openForTile("terminal-instance");
      useTileFindStore.getState().setQuery("terminal-instance", "Needle");
      useTileFindStore.getState().setMatchCase("terminal-instance", true);
      useTileFindStore.getState().search("terminal-instance");
    });

    const addon = getSearchAddon(0);
    expect(addon.findNext).toHaveBeenCalledWith(
      "Needle",
      expect.objectContaining({
        caseSensitive: true,
        incremental: true,
      }),
    );
    expect(useFindInPageStore.getState().matches).toBeNull();

    act(() => {
      addon.emitResults({ resultIndex: 1, resultCount: 3 });
    });

    expect(
      useTileFindStore.getState().uiByTileInstanceId["terminal-instance"]
        ?.lastSnapshot,
    ).toMatchObject({
      status: "ready",
      query: "Needle",
      matchCase: true,
      current: 2,
      total: 3,
      exactHighlight: "painted",
    });
    expect(useFindInPageStore.getState().matches).toBeNull();

    act(() => {
      useTileFindStore.getState().next("terminal-instance");
    });
    expect(addon.findNext).toHaveBeenLastCalledWith(
      "Needle",
      expect.objectContaining({
        caseSensitive: true,
        incremental: false,
      }),
    );

    act(() => {
      useTileFindStore.getState().previous("terminal-instance");
    });
    expect(addon.findPrevious).toHaveBeenCalledWith(
      "Needle",
      expect.objectContaining({
        caseSensitive: true,
        incremental: false,
      }),
    );

    act(() => {
      useTileFindStore.getState().close("terminal-instance");
    });
    expect(addon.clearDecorations).toHaveBeenCalledTimes(1);
    expect(
      useTileFindStore.getState().uiByTileInstanceId["terminal-instance"]
        ?.lastSnapshot,
    ).toMatchObject({
      status: "idle",
      query: "",
      current: 0,
      total: 0,
    });

    const findNextCallCount = addon.findNext.mock.calls.length;
    const findPreviousCallCount = addon.findPrevious.mock.calls.length;
    act(() => {
      useTileFindStore.getState().next("terminal-instance");
      useTileFindStore.getState().previous("terminal-instance");
    });
    expect(addon.findNext).toHaveBeenCalledTimes(findNextCallCount);
    expect(addon.findPrevious).toHaveBeenCalledTimes(findPreviousCallCount);
  });

  it("does not let an inactive terminal adapter registered last own tile find", async () => {
    render(
      <>
        <ScopedTerminalHost
          tileKind="terminal"
          instanceId="active-terminal-instance"
          sessionId="active-terminal-session"
          tileId="active-pane"
          isActive
          keepAlive={false}
        />
        <ScopedTerminalHost
          tileKind="terminal"
          instanceId="inactive-terminal-instance"
          sessionId="inactive-terminal-session"
          tileId="inactive-pane"
          isActive={false}
          keepAlive={false}
        />
      </>,
    );

    await waitFor(() => {
      expect(
        useTileFindStore.getState().targetsByTileInstanceId[
          "inactive-terminal-instance"
        ],
      ).toBeDefined();
    });

    expect(useTileFindStore.getState().activeOwner).toMatchObject({
      tileInstanceId: "active-terminal-instance",
      tileKind: "terminal",
    });

    act(() => {
      useTileFindStore.getState().openActiveOwner();
      useTileFindStore
        .getState()
        .setQuery("active-terminal-instance", "needle");
      useTileFindStore.getState().search("active-terminal-instance");
    });

    expect(getSearchAddon(0).findNext).toHaveBeenCalledWith(
      "needle",
      expect.objectContaining({ incremental: true }),
    );
    expect(getSearchAddon(1).findNext).not.toHaveBeenCalled();
  });

  it("forwards direct tile search results for an inactive terminal", async () => {
    render(
      <>
        <ScopedTerminalHost
          tileKind="terminal"
          instanceId="active-terminal-instance"
          sessionId="active-terminal-session"
          tileId="active-pane"
          isActive
          keepAlive={false}
        />
        <ScopedTerminalHost
          tileKind="terminal"
          instanceId="inactive-terminal-instance"
          sessionId="inactive-terminal-session"
          tileId="inactive-pane"
          isActive={false}
          keepAlive={false}
        />
      </>,
    );

    await waitFor(() => {
      expect(
        useTileFindStore.getState().targetsByTileInstanceId[
          "inactive-terminal-instance"
        ],
      ).toBeDefined();
    });

    const inactiveAddon = getSearchAddon(1);
    act(() => {
      useTileFindStore.getState().openForTile("inactive-terminal-instance");
      useTileFindStore
        .getState()
        .setQuery("inactive-terminal-instance", "needle");
      useTileFindStore.getState().search("inactive-terminal-instance");
      inactiveAddon.emitResults({ resultIndex: 0, resultCount: 2 });
    });

    expect(inactiveAddon.findNext).toHaveBeenCalledWith(
      "needle",
      expect.objectContaining({ incremental: true }),
    );
    expect(
      useTileFindStore.getState().uiByTileInstanceId[
        "inactive-terminal-instance"
      ]?.lastSnapshot,
    ).toMatchObject({
      status: "ready",
      query: "needle",
      current: 1,
      total: 2,
      exactHighlight: "painted",
    });
    expect(useFindInPageStore.getState().matches).toBeNull();
  });

  it("keeps legacy terminal results out of tile-local snapshots", async () => {
    render(
      <ScopedTerminalHost
        tileKind="terminal"
        instanceId="terminal-instance"
        sessionId="terminal-session"
        tileId="terminal-pane"
        isActive
        keepAlive={false}
      />,
    );

    await waitFor(() => {
      expect(
        useTileFindStore.getState().targetsByTileInstanceId[
          "terminal-instance"
        ],
      ).toBeDefined();
      expect(useTerminalFindStore.getState().activeController).not.toBeNull();
    });

    const addon = getSearchAddon(0);
    act(() => {
      useTileFindStore.getState().setQuery("terminal-instance", "Needle");
      useTileFindStore.getState().search("terminal-instance");
      addon.emitResults({ resultIndex: 1, resultCount: 3 });
    });
    const tileSnapshotBefore =
      useTileFindStore.getState().uiByTileInstanceId["terminal-instance"]
        ?.lastSnapshot;
    expect(tileSnapshotBefore).toMatchObject({
      query: "Needle",
      current: 2,
      total: 3,
    });

    const controller = useTerminalFindStore.getState().activeController;
    if (controller === null) {
      throw new Error("Terminal find controller was not registered");
    }

    act(() => {
      controller.findNext("legacy", false, false);
      addon.emitResults({ resultIndex: 4, resultCount: 8 });
    });

    expect(useFindInPageStore.getState().matches).toEqual({
      current: 5,
      total: 8,
    });
    expect(
      useTileFindStore.getState().uiByTileInstanceId["terminal-instance"]
        ?.lastSnapshot,
    ).toBe(tileSnapshotBefore);
  });

  it("clears retained xterm search callbacks on unmount and reattaches cleanly", async () => {
    const firstRender = render(
      <ScopedTerminalHost
        tileKind="terminal"
        instanceId="retained-terminal-instance"
        sessionId="retained-terminal-session"
        tileId="retained-pane"
        isActive
        keepAlive
      />,
    );

    await waitFor(() => {
      expect(
        useTileFindStore.getState().targetsByTileInstanceId[
          "retained-terminal-instance"
        ],
      ).toBeDefined();
    });

    const retainedEntry = __getXtermHostEntryForTests(
      "retained-terminal-instance",
    );
    if (retainedEntry === null) {
      throw new Error("Expected retained xterm host entry");
    }
    const firstSearchResultsCallback = retainedEntry.live.onSearchResults;
    expect(retainedEntry.live.getFindTargetId()).not.toBeNull();

    firstRender.unmount();

    expect(__getXtermHostEntryForTests("retained-terminal-instance")).toBe(
      retainedEntry,
    );
    expect(retainedEntry.live.getFindTargetId()).toBeNull();
    expect(retainedEntry.live.onSearchResults).not.toBe(
      firstSearchResultsCallback,
    );

    const secondRender = render(
      <ScopedTerminalHost
        tileKind="terminal"
        instanceId="retained-terminal-instance"
        sessionId="retained-terminal-session"
        tileId="retained-pane"
        isActive
        keepAlive
      />,
    );

    await waitFor(() => {
      expect(
        useTileFindStore.getState().targetsByTileInstanceId[
          "retained-terminal-instance"
        ],
      ).toBeDefined();
    });
    expect(__getXtermHostEntryForTests("retained-terminal-instance")).toBe(
      retainedEntry,
    );
    expect(retainedEntry.live.getFindTargetId()).not.toBeNull();
    expect(retainedEntry.live.onSearchResults).not.toBe(
      firstSearchResultsCallback,
    );

    act(() => {
      useTileFindStore
        .getState()
        .setQuery("retained-terminal-instance", "after");
      useTileFindStore.getState().search("retained-terminal-instance");
      getSearchAddon(0).emitResults({ resultIndex: 1, resultCount: 2 });
    });

    expect(
      useTileFindStore.getState().uiByTileInstanceId[
        "retained-terminal-instance"
      ]?.lastSnapshot,
    ).toMatchObject({
      query: "after",
      current: 2,
      total: 2,
    });

    secondRender.unmount();
  });

  it("focuses the active terminal when its pane becomes visible", async () => {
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
        shouldFocusOnActivePane
        registerImperativeFocus
        findTargetId="terminal:test"
        keepAlive={false}
        chrome="padded"
        onTerminalReady={null}
      />,
    );

    await waitFor(() => {
      expect(xtermMocks.terminals[0].focus).toHaveBeenCalledTimes(1);
    });
  });

  it("suppresses xterm responses generated during snapshot replay only", async () => {
    const onUserInput = vi.fn();
    let writer: TerminalDataWriter | null = null;

    render(
      <TerminalXtermHost
        sessionId="test-session"
        hostId="host-1"
        tileKind="terminal"
        instanceId="test-instance"
        effectiveCols={80}
        effectiveRows={24}
        onUserInput={onUserInput}
        onContainerResize={vi.fn()}
        onWriterReady={(nextWriter) => {
          writer = nextWriter;
        }}
        shouldFocusOnActivePane={false}
        registerImperativeFocus
        findTargetId={null}
        keepAlive={false}
        chrome="padded"
        onTerminalReady={null}
      />,
    );

    await waitFor(() => {
      expect(writer).not.toBeNull();
    });
    const getWriter = (): TerminalDataWriter => {
      if (writer === null) {
        throw new Error("Expected terminal writer");
      }
      return writer;
    };

    getWriter()({
      kind: "snapshot",
      chunk: "\x1b[6n",
      cols: 80,
      rows: 24,
      onAckable: () => {},
    });
    expect(onUserInput).not.toHaveBeenCalled();

    getWriter()({ kind: "live", chunk: "\x1b[6n", onAckable: () => {} });
    expect(onUserInput).toHaveBeenCalledWith("\x1b[16;39R");
  });

  it("never forwards xterm's OSC 10/11 colour reports as user input", async () => {
    // The HOST is the single authority for colour queries (it answers with
    // the session's spawn-time themeHint). A live query still reaches this
    // client's xterm through the output stream and xterm generates a reply;
    // forwarding it would race the host's answer with one reply per attached
    // viewer, each reporting its own theme. Suppression is gated on the host
    // actually having the responder (terminal.create@2.1+), so the test
    // seeds the negotiated manifest a real handshake would have recorded.
    recordNegotiatedHostManifest("host-1", {
      "terminal.create": { major: 2, minor: 1 },
    });
    const onUserInput = vi.fn();
    let writer: TerminalDataWriter | null = null;

    render(
      <TerminalXtermHost
        sessionId="test-session"
        hostId="host-1"
        tileKind="terminal"
        instanceId="test-instance"
        effectiveCols={80}
        effectiveRows={24}
        onUserInput={onUserInput}
        onContainerResize={vi.fn()}
        onWriterReady={(nextWriter) => {
          writer = nextWriter;
        }}
        shouldFocusOnActivePane={false}
        registerImperativeFocus
        findTargetId={null}
        keepAlive={false}
        chrome="padded"
        onTerminalReady={null}
      />,
    );

    await waitFor(() => {
      expect(writer).not.toBeNull();
    });
    const getWriter = (): TerminalDataWriter => {
      if (writer === null) {
        throw new Error("Expected terminal writer");
      }
      return writer;
    };

    getWriter()({ kind: "live", chunk: "\x1b]11;?\x07", onAckable: () => {} });
    expect(onUserInput).not.toHaveBeenCalled();

    // Genuine input keeps flowing untouched.
    getWriter()({ kind: "live", chunk: "\x1b[6n", onAckable: () => {} });
    expect(onUserInput).toHaveBeenCalledWith("\x1b[16;39R");

    // The filter matches only the report grammar xterm generates: an OSC
    // 10/11 QUERY or colour-SET arriving as genuine user input (a paste)
    // must reach the PTY untouched.
    onUserInput.mockClear();
    xtermMocks.terminals[0].paste("\x1b]11;#112233\x07");
    expect(onUserInput).toHaveBeenCalledWith(
      "\x1b[200~\x1b]11;#112233\x07\x1b[201~",
    );

    // Even a byte-exact colour REPORT pasted while the terminal is idle is
    // user input, not a generated reply: replies only ever surface while a
    // live output chunk is mid-parse, and the filter is gated on that window.
    onUserInput.mockClear();
    xtermMocks.terminals[0].paste("\x1b]11;rgb:1111/2222/3333\x07");
    expect(onUserInput).toHaveBeenCalledWith(
      "\x1b[200~\x1b]11;rgb:1111/2222/3333\x07\x1b[201~",
    );
  });

  it("keeps forwarding colour replies to a host without the OSC responder", async () => {
    // A pre-terminal.create@2.1 host has no host-side answer for OSC 10/11.
    // This viewer's xterm reply - late-query-only and per-viewer as it is -
    // is the only answer a probing TUI gets there, so suppression must not
    // engage.
    recordNegotiatedHostManifest("host-1", {
      "terminal.create": { major: 2, minor: 0 },
    });
    const onUserInput = vi.fn();
    let writer: TerminalDataWriter | null = null;

    render(
      <TerminalXtermHost
        sessionId="test-session"
        hostId="host-1"
        tileKind="terminal"
        instanceId="test-instance"
        effectiveCols={80}
        effectiveRows={24}
        onUserInput={onUserInput}
        onContainerResize={vi.fn()}
        onWriterReady={(nextWriter) => {
          writer = nextWriter;
        }}
        shouldFocusOnActivePane={false}
        registerImperativeFocus
        findTargetId={null}
        keepAlive={false}
        chrome="padded"
        onTerminalReady={null}
      />,
    );

    await waitFor(() => {
      expect(writer).not.toBeNull();
    });
    const getWriter = (): TerminalDataWriter => {
      if (writer === null) {
        throw new Error("Expected terminal writer");
      }
      return writer;
    };

    getWriter()({ kind: "live", chunk: "\x1b]11;?\x07", onAckable: () => {} });
    expect(onUserInput).toHaveBeenCalledWith("\x1b]11;rgb:ffff/ffff/ffff\x07");
  });

  it("resets the buffer before replaying a reconnect snapshot", async () => {
    // A transport reconnect re-sends a full snapshot into the same kept-alive
    // engine that still holds pre-disconnect content. The engine must reset the
    // buffer before replaying so the authoritative snapshot lands clean instead
    // of colliding with the stale screen (the dropped-tail / lost-theme bug).
    // We assert this indirectly: replaying identical content twice leaves the
    // cursor in the SAME place only if the second snapshot reset first; without
    // a reset the second snapshot would append and the cursor would advance.
    const inputReports: string[] = [];
    const onUserInput = vi.fn((data: string) => {
      inputReports.push(data);
    });
    let writer: TerminalDataWriter | null = null;

    render(
      <TerminalXtermHost
        sessionId="test-session-reset"
        hostId="host-1"
        tileKind="terminal"
        instanceId="test-instance-reset"
        effectiveCols={80}
        effectiveRows={24}
        onUserInput={onUserInput}
        onContainerResize={vi.fn()}
        onWriterReady={(nextWriter) => {
          writer = nextWriter;
        }}
        shouldFocusOnActivePane={false}
        registerImperativeFocus
        findTargetId={null}
        keepAlive={false}
        chrome="padded"
        onTerminalReady={null}
      />,
    );

    await waitFor(() => {
      expect(writer).not.toBeNull();
    });
    const getWriter = (): TerminalDataWriter => {
      if (writer === null) {
        throw new Error("Expected terminal writer");
      }
      return writer;
    };

    // First snapshot: prints content and ends with a cursor-position query.
    getWriter()({
      kind: "snapshot",
      chunk: "hello world\x1b[6n",
      cols: 80,
      rows: 24,
      onAckable: () => {},
    });
    getWriter()({ kind: "live", chunk: "\x1b[6n", onAckable: () => {} });
    const afterFirst = inputReports.at(-1);
    expect(afterFirst).toBeDefined();

    // Reconnect: the SAME content replayed. With a reset the cursor lands in the
    // same spot; without a reset it would append after the first copy.
    getWriter()({
      kind: "snapshot",
      chunk: "hello world\x1b[6n",
      cols: 80,
      rows: 24,
      onAckable: () => {},
    });
    getWriter()({ kind: "live", chunk: "\x1b[6n", onAckable: () => {} });
    const afterReconnect = inputReports.at(-1);

    expect(afterReconnect).toBe(afterFirst);
  });

  it("resets the buffer before replaying a reconnect snapshot given as Uint8Array (terminal.subscribe@1.2)", async () => {
    // Same reset-before-replay guarantee as the string case above, but for a
    // `@1.2` binary connection's `Uint8Array` snapshot chunk - exercises
    // `prependResetEscape`'s byte-concatenation path against a real xterm
    // engine instead of just checking the produced bytes in isolation.
    const inputReports: string[] = [];
    const onUserInput = vi.fn((data: string) => {
      inputReports.push(data);
    });
    let writer: TerminalDataWriter | null = null;

    render(
      <TerminalXtermHost
        sessionId="test-session-reset-binary"
        hostId="host-1"
        tileKind="terminal"
        instanceId="test-instance-reset-binary"
        effectiveCols={80}
        effectiveRows={24}
        onUserInput={onUserInput}
        onContainerResize={vi.fn()}
        onWriterReady={(nextWriter) => {
          writer = nextWriter;
        }}
        shouldFocusOnActivePane={false}
        registerImperativeFocus
        findTargetId={null}
        keepAlive={false}
        chrome="padded"
        onTerminalReady={null}
      />,
    );

    await waitFor(() => {
      expect(writer).not.toBeNull();
    });
    const getWriter = (): TerminalDataWriter => {
      if (writer === null) {
        throw new Error("Expected terminal writer");
      }
      return writer;
    };

    const snapshotBytes = new TextEncoder().encode("hello world\x1b[6n");

    getWriter()({
      kind: "snapshot",
      chunk: snapshotBytes,
      cols: 80,
      rows: 24,
      onAckable: () => {},
    });
    getWriter()({ kind: "live", chunk: "\x1b[6n", onAckable: () => {} });
    const afterFirst = inputReports.at(-1);
    expect(afterFirst).toBeDefined();

    // Reconnect: the SAME bytes replayed. With a correctly-prepended reset
    // the cursor lands in the same spot; without one (or with corrupted
    // reset bytes) it would append after the first copy or garble entirely.
    getWriter()({
      kind: "snapshot",
      chunk: snapshotBytes,
      cols: 80,
      rows: 24,
      onAckable: () => {},
    });
    getWriter()({ kind: "live", chunk: "\x1b[6n", onAckable: () => {} });
    const afterReconnect = inputReports.at(-1);

    expect(afterReconnect).toBe(afterFirst);
  });

  it("focuses the active terminal when a retained hidden pane becomes visible", async () => {
    const { rerender } = render(
      <PaneVisibilityContext.Provider value={false}>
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
          shouldFocusOnActivePane
          registerImperativeFocus
          findTargetId="terminal:test"
          keepAlive={false}
          chrome="padded"
          onTerminalReady={null}
        />
      </PaneVisibilityContext.Provider>,
    );

    await waitFor(() => {
      expect(xtermMocks.terminals).toHaveLength(1);
    });
    expect(xtermMocks.terminals[0].focus).not.toHaveBeenCalled();

    rerender(
      <PaneVisibilityContext.Provider value>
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
          shouldFocusOnActivePane
          registerImperativeFocus
          findTargetId="terminal:test"
          keepAlive={false}
          chrome="padded"
          onTerminalReady={null}
        />
      </PaneVisibilityContext.Provider>,
    );

    await waitFor(() => {
      expect(xtermMocks.terminals[0].focus).toHaveBeenCalledTimes(1);
    });
  });

  it("does not focus inactive terminal tiles in the visible pane", async () => {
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

    await waitFor(() => {
      expect(xtermMocks.terminals).toHaveLength(1);
    });
    expect(xtermMocks.terminals[0].focus).not.toHaveBeenCalled();
  });

  it("focuses a terminal that becomes the active tile while its pane is already visible", async () => {
    const { rerender } = render(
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

    await waitFor(() => {
      expect(xtermMocks.terminals).toHaveLength(1);
    });
    expect(xtermMocks.terminals[0].focus).not.toHaveBeenCalled();

    rerender(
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
        shouldFocusOnActivePane
        registerImperativeFocus
        findTargetId="terminal:test"
        keepAlive={false}
        chrome="padded"
        onTerminalReady={null}
      />,
    );

    await waitFor(() => {
      expect(xtermMocks.terminals[0].focus).toHaveBeenCalledTimes(1);
    });
  });

  it("focuses an activated terminal after the clicked tab's own focus settles", async () => {
    const focusOrder: string[] = [];

    function ActivationHarness() {
      const [active, setActive] = useState(false);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              // Native pointer focus lands on the tab before its click handler
              // commits the active terminal pane.
              focusOrder.push("tab");
              setActive(true);
            }}
          >
            Activate terminal tab
          </button>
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
            shouldFocusOnActivePane={active}
            registerImperativeFocus
            findTargetId={active ? "terminal:test" : null}
            keepAlive={false}
            chrome="padded"
            onTerminalReady={null}
          />
        </>
      );
    }

    render(<ActivationHarness />);

    expect(xtermMocks.terminals).toHaveLength(1);
    xtermMocks.terminals[0].focus.mockImplementation(() => {
      focusOrder.push("terminal");
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Activate terminal tab" }),
    );

    await waitFor(() => {
      expect(focusOrder).toEqual(["tab", "terminal"]);
    });
  });

  it("does not steal focus from the control that activated the terminal pane", async () => {
    vi.useFakeTimers();
    const shouldYieldAutoFocus = vi.fn(() => true);

    function ActivationHarness() {
      const [active, setActive] = useState(false);
      return (
        <PaneActivationFocusIntentContext.Provider
          value={{
            mark: () => undefined,
            shouldYieldAutoFocus,
          }}
        >
          <button type="button" onClick={() => setActive(true)}>
            Open terminal control
          </button>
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
            shouldFocusOnActivePane={active}
            registerImperativeFocus
            findTargetId={active ? "terminal:test" : null}
            keepAlive={false}
            chrome="padded"
            onTerminalReady={null}
          />
        </PaneActivationFocusIntentContext.Provider>
      );
    }

    render(<ActivationHarness />);
    const button = screen.getByRole("button", {
      name: "Open terminal control",
    });
    button.focus();
    fireEvent.click(button);

    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });

    expect(shouldYieldAutoFocus).toHaveBeenCalledTimes(1);
    expect(xtermMocks.terminals[0].focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
  });

  it("pastes dropped file paths through xterm's paste path", async () => {
    const onUserInput = vi.fn();
    const screenshotPath =
      "/Users/tgill/Desktop/Screenshot 2026-06-03 at 1.17.17\u202fAM.png";
    runnerHostMocks.resolveDroppedFilePaths.mockResolvedValue([screenshotPath]);

    render(
      <TerminalXtermHost
        sessionId="test-session"
        hostId="host-1"
        tileKind="terminal"
        instanceId="test-instance"
        effectiveCols={80}
        effectiveRows={24}
        onUserInput={onUserInput}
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

    const dropTarget = screen.getByTestId("terminal-xterm-host").parentElement;
    if (dropTarget === null) {
      throw new Error("Terminal drop target was not mounted");
    }

    fireEvent.drop(dropTarget, {
      dataTransfer: {
        types: ["Files"],
        files: [new File(["image"], "Screenshot.png", { type: "image/png" })],
        items: [],
        dropEffect: "copy",
      },
    });

    await waitFor(() => {
      expect(xtermMocks.terminals[0].paste).toHaveBeenCalledWith(
        "/Users/tgill/Desktop/Screenshot\\ 2026-06-03\\ at\\ 1.17.17\\\u202fAM.png",
      );
      expect(onUserInput).toHaveBeenCalledWith(
        "\x1b[200~/Users/tgill/Desktop/Screenshot\\ 2026-06-03\\ at\\ 1.17.17\\\u202fAM.png\x1b[201~",
      );
    });
    expect(onUserInput.mock.calls[0]?.[0]).not.toContain("'");
    expect(xtermMocks.terminals[0].focus).toHaveBeenCalledTimes(1);
  });

  it.each(["terminal"] satisfies readonly TerminalTileFindKind[])(
    "pastes copied file paths through xterm for %s tiles",
    async (tileKind) => {
      const onUserInput = vi.fn();
      const copiedPath = "/Users/tgill/Documents/agent notes.md";
      const copiedFile = new File(["notes"], "agent notes.md", {
        type: "text/markdown",
      });
      runnerHostMocks.resolveDroppedFilePaths.mockResolvedValue([copiedPath]);

      render(
        <TerminalXtermHost
          sessionId="test-session"
          hostId="host-1"
          tileKind={tileKind}
          instanceId="test-instance"
          effectiveCols={80}
          effectiveRows={24}
          onUserInput={onUserInput}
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

      const pasteTarget = screen.getByTestId("terminal-xterm-host");

      fireEvent.paste(pasteTarget, {
        clipboardData: {
          types: ["Files"],
          files: [copiedFile],
          items: [],
        },
      });

      await waitFor(() => {
        expect(runnerHostMocks.resolveDroppedFilePaths).toHaveBeenCalledWith([
          copiedFile,
        ]);
        expect(xtermMocks.terminals[0].paste).toHaveBeenCalledWith(
          "/Users/tgill/Documents/agent\\ notes.md",
        );
        expect(onUserInput).toHaveBeenCalledWith(
          "\x1b[200~/Users/tgill/Documents/agent\\ notes.md\x1b[201~",
        );
      });
      expect(xtermMocks.terminals[0].focus).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      shell: "the desktop app",
      phone: false,
      web: false,
      touch: false,
      focusCalls: 1,
    },
    {
      shell: "the phone app",
      phone: true,
      web: false,
      touch: false,
      focusCalls: 0,
    },
    {
      shell: "a phone's browser",
      phone: false,
      web: true,
      touch: true,
      focusCalls: 0,
    },
    {
      shell: "the website with a mouse",
      phone: false,
      web: true,
      touch: false,
      focusCalls: 1,
    },
    {
      shell: "a touch-screen desktop",
      phone: false,
      web: false,
      touch: true,
      focusCalls: 1,
    },
  ])(
    "takes focus on pane activation in $shell unless a tap is needed",
    ({ phone, web, touch, focusCalls }) => {
      vi.useFakeTimers();
      const real = window.matchMedia.bind(window);
      vi.stubGlobal("matchMedia", (query: string) =>
        query === "(pointer: coarse)"
          ? { ...real(query), matches: touch }
          : real(query),
      );
      setMobileApp(phone);
      setWebApp(web);
      onTestFinished(() => {
        setMobileApp(false);
        setWebApp(false);
        vi.unstubAllGlobals();
      });
      renderPlainHost(true);

      act(() => {
        vi.runAllTimers();
      });

      expect(xtermMocks.terminals[0]?.focus).toHaveBeenCalledTimes(focusCalls);
    },
  );

  it("says so on the website when a dropped file has no path", async () => {
    setWebApp(true);
    const error = vi.spyOn(toast, "error");
    try {
      renderPlainHost(false);
      const dropTarget = screen.getByTestId(
        "terminal-xterm-host",
      ).parentElement;
      if (dropTarget === null) {
        throw new Error("Terminal drop target was not mounted");
      }

      fireEvent.drop(dropTarget, {
        dataTransfer: {
          types: ["Files"],
          files: [new File(["notes"], "notes.md")],
          items: [],
          dropEffect: "copy",
        },
      });

      await waitFor(() => {
        expect(error).toHaveBeenCalledWith(
          "Files can't be dropped into a terminal here. Attach them in the chat.",
        );
      });
      expect(xtermMocks.terminals[0].paste).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
      setWebApp(false);
    }
  });

  it.each([
    { web: true, leftToTheShell: true },
    { web: false, leftToTheShell: false },
  ])(
    "lets a paste holding text and a file through on the website only (web: $web)",
    ({ web, leftToTheShell }) => {
      setWebApp(web);
      try {
        renderPlainHost(false);
        const notPrevented = fireEvent.paste(
          screen.getByTestId("terminal-xterm-host"),
          {
            clipboardData: {
              types: ["Files", "text/plain"],
              files: [new File(["notes"], "notes.md")],
              items: [],
              getData: (type: string) => (type === "text/plain" ? "hi" : ""),
            },
          },
        );

        expect(notPrevented).toBe(leftToTheShell);
      } finally {
        setWebApp(false);
      }
    },
  );

  it("copies ephemeral file URL clipboard data into a stable path before pasting", async () => {
    const onUserInput = vi.fn();
    const stablePath =
      "/tmp/traycer-dropped-files/20260603-uuid-Screenshot-2026-06-03-at-1.17.17-AM.png";
    runnerHostMocks.copyDroppedFilePaths.mockResolvedValue([stablePath]);

    render(
      <TerminalXtermHost
        sessionId="test-session"
        hostId="host-1"
        tileKind="terminal"
        instanceId="test-instance"
        effectiveCols={80}
        effectiveRows={24}
        onUserInput={onUserInput}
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

    fireEvent.paste(screen.getByTestId("terminal-xterm-host"), {
      clipboardData: {
        types: ["Files", "text/uri-list"],
        files: [],
        items: [],
        getData: (type: string) =>
          type === "text/uri-list"
            ? "file:///Users/tgill/Desktop/Screenshot%202026-06-03%20at%201.17.17%E2%80%AFAM.png"
            : "",
      },
    });

    await waitFor(() => {
      expect(xtermMocks.terminals[0].paste).toHaveBeenCalledWith(stablePath);
    });
    expect(runnerHostMocks.copyDroppedFilePaths).toHaveBeenCalledWith([
      "/Users/tgill/Desktop/Screenshot 2026-06-03 at 1.17.17\u202fAM.png",
    ]);
    expect(runnerHostMocks.resolveDroppedFilePaths).not.toHaveBeenCalled();
    expect(onUserInput).toHaveBeenCalledWith(`\x1b[200~${stablePath}\x1b[201~`);
  });

  it("copies ephemeral file URL drops into a stable path before pasting", async () => {
    const onUserInput = vi.fn();
    const stablePath =
      "/tmp/traycer-dropped-files/20260603-uuid-Screenshot-2026-06-03-at-1.17.17-AM.png";
    runnerHostMocks.copyDroppedFilePaths.mockResolvedValue([stablePath]);

    render(
      <TerminalXtermHost
        sessionId="test-session"
        hostId="host-1"
        tileKind="terminal"
        instanceId="test-instance"
        effectiveCols={80}
        effectiveRows={24}
        onUserInput={onUserInput}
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

    const dropTarget = screen.getByTestId("terminal-xterm-host").parentElement;
    if (dropTarget === null) {
      throw new Error("Terminal drop target was not mounted");
    }

    fireEvent.drop(dropTarget, {
      dataTransfer: {
        types: ["Files", "text/uri-list"],
        files: [],
        items: [],
        dropEffect: "copy",
        getData: (type: string) =>
          type === "text/uri-list"
            ? "file:///Users/tgill/Desktop/Screenshot%202026-06-03%20at%201.17.17%E2%80%AFAM.png"
            : "",
      },
    });

    await waitFor(() => {
      expect(xtermMocks.terminals[0].paste).toHaveBeenCalledWith(stablePath);
    });
    expect(runnerHostMocks.copyDroppedFilePaths).toHaveBeenCalledWith([
      "/Users/tgill/Desktop/Screenshot 2026-06-03 at 1.17.17\u202fAM.png",
    ]);
    expect(runnerHostMocks.resolveDroppedFilePaths).not.toHaveBeenCalled();
    expect(onUserInput).toHaveBeenCalledWith(`\x1b[200~${stablePath}\x1b[201~`);
  });
});
