import {
  act,
  StrictMode,
  useEffect,
  useLayoutEffect,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  cleanup,
  render as renderUi,
  type RenderResult,
} from "@testing-library/react";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { TerminalXtermHost } from "@/components/epic-canvas/renderers/terminal-tile-xterm";
import {
  __disposeAllXtermHostsForTests,
  __getXtermHostEntryForTests,
  acquireXtermHost,
  XTERM_CANVAS_DISPOSE_DELAY_MS,
  type XtermHostEntry,
} from "@/components/epic-canvas/renderers/xterm-host-registry";
import {
  __getTerminalSessionRegistryForTests,
  disposeAllTerminalSessions,
} from "@/lib/registries/terminal-session-registry";
import {
  createTerminalSessionStore,
  type TerminalSessionStoreHandle,
} from "@/stores/terminals/terminal-session-store";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import { resetTerminalFocusRegistryForTests } from "@/lib/terminals/terminal-focus-registry";

function render(ui: ReactNode): RenderResult {
  return renderUi(ui, { wrapper: WithTestQueryClient });
}

type Disposable = {
  readonly dispose: () => void;
};

type MockCanvasAddonInstance = {
  readonly dispose: Mock;
  readonly clearTextureAtlas: Mock;
  readonly isDisposed: () => boolean;
};

type MockTerminalInstance = {
  readonly refresh: Mock;
  readonly isDisposed: () => boolean;
};

const xtermMocks = vi.hoisted(() => ({
  terminals: [] as MockTerminalInstance[],
  canvasAddons: [] as MockCanvasAddonInstance[],
  // Fit measures through the renderer selected by activation and disposal.
  canvasRendererInstalled: false,
  // Only changes to the box in CSS pixels should change the reported grid.
  availableWidthPx: 800,
  // Simulate a partial loadAddon failure.
  failNextActivationAfterInstall: false,
}));

// Canvas floors charWidth × DPR, while DOM keeps fractions. At DPR 2 an
// 8.4 CSS px glyph takes 8 px on canvas. In 800 px that gives 100 columns
// on canvas and 95 in DOM.
const CANVAS_CELL_WIDTH_PX = 8;
const DOM_CELL_WIDTH_PX = 8.4;

function proposedColsForCurrentRenderer(): number {
  const cellWidth = xtermMocks.canvasRendererInstalled
    ? CANVAS_CELL_WIDTH_PX
    : DOM_CELL_WIDTH_PX;
  return Math.floor(xtermMocks.availableWidthPx / cellWidth);
}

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
    readonly unicode = { activeVersion: "6", register: vi.fn() };
    readonly textarea = document.createElement("textarea");
    readonly focus = vi.fn(() => this.textarea.focus());
    readonly refresh = vi.fn((_start: number, _end: number) => {
      this.renderListeners.forEach((listener) => {
        listener();
      });
    });
    private readonly dataListeners: Array<(data: string) => void> = [];
    private readonly renderListeners: Array<() => void> = [];
    private disposed = false;

    constructor(options: Record<string, unknown>) {
      this.options = options;
      xtermMocks.terminals.push(this);
    }

    loadAddon(addon: { activate: (terminal: unknown) => void } | object): void {
      if ("activate" in addon && typeof addon.activate === "function") {
        addon.activate(this);
      }
    }

    open(container: HTMLElement): void {
      // Measurable so a fit during a renderer swap WOULD reach
      // `onContainerResize` if the engine reported a grid. jsdom boxes are 0x0.
      Object.defineProperty(container, "clientWidth", {
        configurable: true,
        value: 800,
      });
      Object.defineProperty(container, "clientHeight", {
        configurable: true,
        value: 600,
      });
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

    onRender(listener: () => void): Disposable {
      this.renderListeners.push(listener);
      return {
        dispose: vi.fn(() => {
          const index = this.renderListeners.indexOf(listener);
          if (index >= 0) {
            this.renderListeners.splice(index, 1);
          }
        }),
      };
    }

    write(_chunk: string, callback: (() => void) | undefined): void {
      if (callback !== undefined) {
        callback();
      }
    }

    resize(cols: number, rows: number): void {
      this.cols = cols;
      this.rows = rows;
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

    onDidChangeResults(_listener: () => void): Disposable {
      return { dispose: vi.fn() };
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class MockFitAddon {
    proposeDimensions(): { readonly cols: number; readonly rows: number } {
      // A fixed width would let deduplication mask a renderer-driven resize.
      return { cols: proposedColsForCurrentRenderer(), rows: 24 };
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
    readonly clearTextureAtlas = vi.fn();
    readonly dispose = vi.fn(() => {
      this.disposed = true;
      xtermMocks.canvasRendererInstalled = false;
    });
    private disposed = false;

    constructor() {
      xtermMocks.canvasAddons.push(this);
    }

    activate(_terminal: unknown): void {
      // Order matches the real addon: the renderer is installed BEFORE the
      // disposable that would restore the DOM one is registered, so a throw
      // here leaves canvas state behind for the caller's catch to clean up.
      xtermMocks.canvasRendererInstalled = true;
      if (xtermMocks.failNextActivationAfterInstall) {
        xtermMocks.failNextActivationAfterInstall = false;
        throw new Error("canvas activation failed after install");
      }
    }

    isDisposed(): boolean {
      return this.disposed;
    }
  },
}));

function HostUnderVisibility(props: {
  readonly paneVisible: boolean;
  readonly tabSelected: boolean;
  readonly instanceId: string;
  readonly onContainerResize: (cols: number, rows: number) => void;
  readonly keepAlive: boolean;
}): ReactNode {
  return (
    <PaneVisibilityContext value={props.paneVisible}>
      <TabBodySelectedContext value={props.tabSelected}>
        <TerminalXtermHost
          sessionId={`${props.instanceId}-session`}
          hostId="host-1"
          scope="scope-1"
          tileKind="terminal"
          instanceId={props.instanceId}
          // Echo the initial canvas fit. A mismatch would trigger unrelated
          // grid recovery reports.
          effectiveCols={100}
          effectiveRows={24}
          onUserInput={vi.fn()}
          onContainerResize={props.onContainerResize}
          onWriterReady={vi.fn()}
          shouldFocusOnActivePane={false}
          registerImperativeFocus
          findTargetId={null}
          keepAlive={props.keepAlive}
          chrome="padded"
          onTerminalReady={null}
        />
      </TabBodySelectedContext>
    </PaneVisibilityContext>
  );
}

function requireEntry(instanceId: string): XtermHostEntry {
  const entry = __getXtermHostEntryForTests(instanceId);
  if (entry === null) {
    throw new Error(`Expected a registered xterm engine for ${instanceId}`);
  }
  return entry;
}

function createLiveSessionHandle(
  sessionId: string,
): TerminalSessionStoreHandle {
  return createTerminalSessionStore({
    scope: { kind: "epic", epicId: "epic-1" },
    sessionId,
    cols: 80,
    rows: 24,
    reattachMode: "fresh",
    viewer: "presentation",
    streamClientFactory: () => ({
      supportsViewerFrames: () => false,
      sendAction: () => undefined,
      close: () => undefined,
    }),
  });
}

function requireCanvasAddon(index: number): MockCanvasAddonInstance {
  const addon = xtermMocks.canvasAddons.at(index);
  if (addon === undefined) {
    throw new Error(`Expected canvas addon at index ${index}`);
  }
  return addon;
}

describe("<TerminalXtermHost /> presentation-gated canvases", () => {
  afterEach(() => {
    cleanup();
    resetTerminalFocusRegistryForTests();
    __disposeAllXtermHostsForTests();
    disposeAllTerminalSessions();
    vi.useRealTimers();
    xtermMocks.terminals.length = 0;
    xtermMocks.canvasAddons.length = 0;
    xtermMocks.canvasRendererInstalled = false;
    xtermMocks.availableWidthPx = 800;
    xtermMocks.failNextActivationAfterInstall = false;
    runnerHostMocks.openExternalLink.mockClear();
    runnerHostMocks.resolveDroppedFilePaths.mockReset();
    runnerHostMocks.resolveDroppedFilePaths.mockResolvedValue([]);
    runnerHostMocks.copyDroppedFilePaths.mockReset();
    runnerHostMocks.copyDroppedFilePaths.mockImplementation((paths) =>
      Promise.resolve(paths),
    );
  });

  describe("a mounted tab whose computer changes", () => {
    const instanceId = "terminal-a";

    function mountScreen(scope: string | null) {
      const registry = __getTerminalSessionRegistryForTests();
      const open = () =>
        registry.acquire(
          instanceId,
          () => createLiveSessionHandle(`${instanceId}-session`),
          "host-1",
          "presentation",
        );
      const screenOf = (
        handle: TerminalSessionStoreHandle,
        shown: string | null,
      ) => (
        <TerminalXtermHost
          sessionId={handle.sessionId}
          hostId="host-1"
          scope={shown}
          tileKind="terminal"
          instanceId={instanceId}
          effectiveCols={100}
          effectiveRows={24}
          onUserInput={handle.store.getState().writeInput}
          onContainerResize={vi.fn()}
          onWriterReady={handle.store.getState().setWriter}
          shouldFocusOnActivePane={false}
          registerImperativeFocus
          findTargetId={null}
          keepAlive
          chrome="padded"
          onTerminalReady={null}
        />
      );
      const old = open();
      const typedBefore = vi.spyOn(old.store.getState(), "writeInput");
      const view = render(screenOf(old, scope));
      return {
        engine: requireEntry(instanceId),
        typedBefore,
        replaceHandle: (nextScope: string | null) => {
          registry.forceRelease(instanceId);
          const fresh = open();
          const setWriter = vi.spyOn(fresh.store.getState(), "setWriter");
          const typed = vi.spyOn(fresh.store.getState(), "writeInput");
          view.rerender(screenOf(fresh, nextScope));
          return { setWriter, typed };
        },
        move: () => view.rerender(screenOf(old, scope)),
      };
    }

    it("shows another owner's terminal on a screen of its own, with its own writer", () => {
      vi.useFakeTimers();
      const { engine, replaceHandle, typedBefore } = mountScreen("scope-1");
      const dispose = vi.spyOn(engine.term, "dispose");

      const { setWriter, typed } = replaceHandle("scope-2");

      const shown = requireEntry(instanceId);
      expect(shown).not.toBe(engine);
      expect(shown.scope).toBe("scope-2");
      expect(setWriter).toHaveBeenCalledExactlyOnceWith(shown.writerProxy);
      expect(engine.containerEl.isConnected).toBe(false);
      shown.live.onUserInput("x");
      expect(typed).toHaveBeenCalledExactlyOnceWith("x");
      expect(typedBefore).not.toHaveBeenCalled();
      vi.runAllTimers();
      expect(dispose).toHaveBeenCalled();
    });

    it("never hands the old screen to a measurement for another owner", () => {
      const { engine } = mountScreen("scope-1");
      cleanup();
      expect(requireEntry(instanceId)).toBe(engine);

      expect(() =>
        acquireXtermHost(instanceId, "scope-2", () => {
          throw new Error("a new one is built");
        }),
      ).toThrow("a new one is built");
    });

    it("keeps the screen and its scrollback while whose terminal it is stays", () => {
      const { engine, move } = mountScreen("scope-1");
      move();
      expect(requireEntry(instanceId)).toBe(engine);
    });
  });

  it("a host born hidden never allocates a canvas addon", () => {
    const instanceId = "born-hidden-instance";
    expect(__getXtermHostEntryForTests(instanceId)).toBeNull();
    expect(xtermMocks.canvasAddons).toHaveLength(0);

    render(
      <HostUnderVisibility
        paneVisible={false}
        tabSelected
        instanceId={instanceId}
        onContainerResize={vi.fn()}
        keepAlive
      />,
    );

    const entry = requireEntry(instanceId);
    expect(entry.rendererController.currentCanvas()).toBeNull();
    expect(xtermMocks.canvasAddons).toHaveLength(0);
  });

  it("deselection within a visible pane unpresents the canvas and restores it on reselect", () => {
    vi.useFakeTimers();
    const instanceId = "tab-deselect-instance";
    const onContainerResize = vi.fn();

    const rendered = render(
      <HostUnderVisibility
        paneVisible
        tabSelected
        instanceId={instanceId}
        onContainerResize={onContainerResize}
        keepAlive
      />,
    );

    const entry = requireEntry(instanceId);
    const canvasBefore = entry.rendererController.currentCanvas();
    expect(canvasBefore).not.toBeNull();
    expect(xtermMocks.canvasAddons).toHaveLength(1);

    rendered.rerender(
      <HostUnderVisibility
        paneVisible
        tabSelected={false}
        instanceId={instanceId}
        onContainerResize={onContainerResize}
        keepAlive
      />,
    );

    expect(entry.rendererController.currentCanvas()).toBe(canvasBefore);
    act(() => {
      vi.advanceTimersByTime(XTERM_CANVAS_DISPOSE_DELAY_MS - 1);
    });
    expect(entry.rendererController.currentCanvas()).toBe(canvasBefore);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(entry.rendererController.currentCanvas()).toBeNull();
    expect(requireCanvasAddon(0).isDisposed()).toBe(true);

    rendered.rerender(
      <HostUnderVisibility
        paneVisible
        tabSelected
        instanceId={instanceId}
        onContainerResize={onContainerResize}
        keepAlive
      />,
    );

    const canvasAfter = entry.rendererController.currentCanvas();
    expect(canvasAfter).not.toBeNull();
    expect(canvasAfter).not.toBe(canvasBefore);
    expect(xtermMocks.canvasAddons).toHaveLength(2);
  });

  it("a kept-alive engine released while presented drops its canvas but keeps the engine", () => {
    // Releasing a presented host must decrement its count or the disposal
    // grace period never starts.
    vi.useFakeTimers();
    const instanceId = "released-keep-alive-instance";
    const registry = __getTerminalSessionRegistryForTests();
    // A live handle keeps the engine alive, isolating renderer disposal.
    registry.acquire(
      instanceId,
      () => createLiveSessionHandle(`${instanceId}-session`),
      "host-1",
      "presentation",
    );

    const rendered = render(
      <HostUnderVisibility
        paneVisible
        tabSelected
        instanceId={instanceId}
        onContainerResize={vi.fn()}
        keepAlive
      />,
    );

    const entry = requireEntry(instanceId);
    const canvasBefore = entry.rendererController.currentCanvas();
    expect(canvasBefore).not.toBeNull();
    expect(requireCanvasAddon(0).isDisposed()).toBe(false);

    rendered.unmount();

    expect(__getXtermHostEntryForTests(instanceId)).toBe(entry);
    expect(entry.rendererController.currentCanvas()).toBe(canvasBefore);
    act(() => {
      vi.advanceTimersByTime(XTERM_CANVAS_DISPOSE_DELAY_MS - 1);
    });
    expect(entry.rendererController.currentCanvas()).toBe(canvasBefore);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(__getXtermHostEntryForTests(instanceId)).toBe(entry);
    expect(entry.rendererController.currentCanvas()).toBeNull();
    expect(requireCanvasAddon(0).isDisposed()).toBe(true);
    expect(xtermMocks.canvasAddons).toHaveLength(1);
  });

  it("a renderer swap never reports a grid to the host, but a real resize still does", () => {
    // Reporting the temporary DOM width would change the host minimum for
    // other clients and could resize the PTY twice per hide/show cycle.
    vi.useFakeTimers();
    const instanceId = "no-round-trip-instance";
    const onContainerResize = vi.fn();

    const rendered = render(
      <HostUnderVisibility
        paneVisible
        tabSelected
        instanceId={instanceId}
        onContainerResize={onContainerResize}
        keepAlive
      />,
    );

    const entry = requireEntry(instanceId);
    const canvasBefore = entry.rendererController.currentCanvas();
    expect(canvasBefore).not.toBeNull();
    // Confirm the spy saw the initial canvas fit.
    expect(onContainerResize).toHaveBeenCalledWith(100, 24);
    onContainerResize.mockClear();

    rendered.rerender(
      <HostUnderVisibility
        paneVisible
        tabSelected={false}
        instanceId={instanceId}
        onContainerResize={onContainerResize}
        keepAlive
      />,
    );
    act(() => {
      vi.advanceTimersByTime(XTERM_CANVAS_DISPOSE_DELAY_MS);
    });

    expect(entry.rendererController.currentCanvas()).toBeNull();
    expect(xtermMocks.canvasRendererInstalled).toBe(false);
    expect(proposedColsForCurrentRenderer()).toBe(95);
    expect(onContainerResize).toHaveBeenCalledTimes(0);

    // Even a ResizeObserver fit must stay silent on a temporary renderer.
    act(() => {
      entry.controls.fitToContainer();
      vi.runOnlyPendingTimers();
    });
    expect(onContainerResize).toHaveBeenCalledTimes(0);

    rendered.rerender(
      <HostUnderVisibility
        paneVisible
        tabSelected
        instanceId={instanceId}
        onContainerResize={onContainerResize}
        keepAlive
      />,
    );
    const canvasAfter = entry.rendererController.currentCanvas();
    expect(canvasAfter).not.toBeNull();
    expect(canvasAfter).not.toBe(canvasBefore);
    expect(onContainerResize).toHaveBeenCalledTimes(0);

    // A real resize rules out a dead reporting path.
    xtermMocks.availableWidthPx = 400;
    act(() => {
      entry.controls.fitToContainer();
      vi.runOnlyPendingTimers();
    });
    expect(onContainerResize).toHaveBeenCalledTimes(1);
    expect(onContainerResize).toHaveBeenCalledWith(50, 24);
  });

  it("observes the restored canvas from a later layout effect, before passive effects run", () => {
    // By the time rerender returns both effects have run. A later sibling’s
    // layout effect sees restoration before any passive effect can run.
    vi.useFakeTimers();
    const instanceId = "layout-ordering-instance";
    const seen: Array<{ readonly phase: string; readonly hasCanvas: boolean }> =
      [];

    const hasLiveCanvas = (): boolean => {
      const observed = __getXtermHostEntryForTests(instanceId);
      if (observed === null) return false;
      return observed.rendererController.currentCanvas() !== null;
    };

    function PresentationObserver(): ReactNode {
      useLayoutEffect(() => {
        seen.push({ phase: "layout", hasCanvas: hasLiveCanvas() });
      });
      useEffect(() => {
        seen.push({ phase: "passive", hasCanvas: hasLiveCanvas() });
      });
      return null;
    }

    function Scene(props: { readonly tabSelected: boolean }): ReactNode {
      return (
        <>
          <HostUnderVisibility
            paneVisible
            tabSelected={props.tabSelected}
            instanceId={instanceId}
            onContainerResize={vi.fn()}
            keepAlive
          />
          <PresentationObserver />
        </>
      );
    }

    const rendered = render(<Scene tabSelected />);
    const entry = requireEntry(instanceId);
    expect(entry.rendererController.currentCanvas()).not.toBeNull();

    // Dispose first to distinguish restoration from the initial load.
    rendered.rerender(<Scene tabSelected={false} />);
    act(() => {
      vi.advanceTimersByTime(XTERM_CANVAS_DISPOSE_DELAY_MS);
    });
    expect(entry.rendererController.currentCanvas()).toBeNull();

    seen.length = 0;
    rendered.rerender(<Scene tabSelected />);

    expect(seen.map((entrySeen) => entrySeen.phase)).toEqual([
      "layout",
      "passive",
    ]);
    expect(seen).toEqual([
      { phase: "layout", hasCanvas: true },
      { phase: "passive", hasCanvas: true },
    ]);
  });

  it("disposes a canvas addon whose activation throws after installing its renderer", () => {
    // loadAddon stores the addon before activation. If installation throws
    // before registering DOM restoration, the engine must clean up.
    xtermMocks.failNextActivationAfterInstall = true;
    const instanceId = "activation-failure-instance";

    const rendered = render(
      <HostUnderVisibility
        paneVisible
        tabSelected
        instanceId={instanceId}
        onContainerResize={vi.fn()}
        keepAlive
      />,
    );

    const addon = requireCanvasAddon(0);
    expect(addon.dispose).toHaveBeenCalledTimes(1);
    expect(addon.isDisposed()).toBe(true);

    const entry = requireEntry(instanceId);
    expect(entry.rendererController.currentCanvas()).toBeNull();
    // Permanent DOM fallback makes the grid stable again.
    expect(entry.rendererController.isRendererSettled()).toBe(true);

    rendered.rerender(
      <HostUnderVisibility
        paneVisible
        tabSelected={false}
        instanceId={instanceId}
        onContainerResize={vi.fn()}
        keepAlive
      />,
    );
    rendered.rerender(
      <HostUnderVisibility
        paneVisible
        tabSelected
        instanceId={instanceId}
        onContainerResize={vi.fn()}
        keepAlive
      />,
    );
    expect(xtermMocks.canvasAddons).toHaveLength(1);
  });

  it("StrictMode double mount keeps the same canvas addon and never disposes it", () => {
    vi.useFakeTimers();
    const instanceId = "strict-mode-instance";

    render(
      <StrictMode>
        <HostUnderVisibility
          paneVisible
          tabSelected
          instanceId={instanceId}
          onContainerResize={vi.fn()}
          keepAlive={false}
        />
      </StrictMode>,
    );

    expect(xtermMocks.canvasAddons).toHaveLength(1);
    const addon = requireCanvasAddon(0);
    expect(addon.isDisposed()).toBe(false);
    const entry = requireEntry(instanceId);
    expect(entry.rendererController.currentCanvas()).toBe(addon);

    expect(() => {
      act(() => {
        vi.runOnlyPendingTimers();
      });
    }).not.toThrow();
    expect(addon.isDisposed()).toBe(false);
    expect(entry.rendererController.currentCanvas()).toBe(addon);
    expect(xtermMocks.canvasAddons).toHaveLength(1);
  });
});
