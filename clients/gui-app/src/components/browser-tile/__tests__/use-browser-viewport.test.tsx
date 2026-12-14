import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, useSyncExternalStore, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  OpenViewBinding,
  OpenViewConfirmation,
} from "@traycer/protocol/host/open-view";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  TaskAdmission,
  TaskPresentationContext,
  type TaskPresentation,
} from "@/lib/registries/task-presentation";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import {
  browserGuestOverlay,
  clearBrowserGuestTilePlacement,
  setBrowserGuestTilePlacement,
  startPersistentBrowserGuestHost,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { setMobileApp } from "@/lib/mobile-app";
import { setNativeKeyboardSnapshot } from "@/lib/native-keyboard";
import { readVirtualKeyboardInset } from "@/hooks/ui/use-virtual-keyboard-inset";
import { BrowserViewportToolbar } from "../browser-viewport-toolbar";
import { BrowserViewportHandles } from "../browser-viewport-handles";
import {
  BrowserReleaseButton,
  BrowserViewportFrame,
} from "../browser-viewport-frame";
import { OverGuestPage } from "../over-guest-page";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import {
  PaneSurfaceActivityContext,
  type PaneSurfaceActivity,
} from "@/components/epic-tabs/pane-visibility-context";
import { useBrowserViewport } from "../use-browser-viewport";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

const desktopWindowId = vi.hoisted(() => ({ value: "window-a" }));
const coordinatorSnapshot = vi.hoisted(() => ({
  value: null as BrowserSessionsState | null,
}));
const pointerSnapshot = vi.hoisted(() => ({ coarse: false }));

const viewportResizeObservers: ControllableViewportResizeObserver[] = [];
const activeTaskAdmissions: TaskAdmission[] = [];
const viewportGuestCleanups: Array<() => void> = [];

class ControllableViewportResizeObserver implements ResizeObserver {
  readonly callback: ResizeObserverCallback;
  private target: Element | null = null;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    viewportResizeObservers.push(this);
  }

  observe(target: Element): void {
    this.target = target;
  }

  unobserve(): void {}

  disconnect(): void {}

  trigger(): void {
    if (this.target === null) throw new Error("viewport target is not mounted");
    this.callback([], this);
  }
}

class TestVirtualKeyboard extends EventTarget {
  boundingRect = { height: 0 };
  overlaysContent = false;
}

class TestVisualViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
  scale = 1;
}

function triggerLastViewportResize(): void {
  const observer = viewportResizeObservers.at(-1);
  if (observer === undefined)
    throw new Error("viewport observer is not mounted");
  observer.trigger();
}

vi.mock("@/lib/windows/desktop-window-id", () => ({
  useDesktopWindowId: () => desktopWindowId.value,
  readDesktopWindowId: () => desktopWindowId.value,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => pointerSnapshot.coarse,
}));

vi.mock(
  "@/lib/browser-view/sessions/browser-sessions-coordinator",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/lib/browser-view/sessions/browser-sessions-coordinator")
      >();
    return {
      ...actual,
      browserSessionsCoordinatorState: () => coordinatorSnapshot.value,
    };
  },
);

function viewportState(): BrowserViewportState {
  return {
    sessionId: "session-1",
    tabId: "tab-1",
    intent: { mode: "fit" },
    applied: null,
    revision: 1,
    source: "user",
    fitOwnerId: null,
    touch: false,
  };
}

function readOnlyViewportState(): BrowserViewportState {
  return {
    ...viewportState(),
    applied: { width: 390, height: 312, dpr: 1 },
  };
}

function fixedViewportState(): BrowserViewportState {
  return {
    ...viewportState(),
    intent: { mode: "fixed", width: 390, height: 844 },
    applied: { width: 390, height: 844, dpr: 1 },
  };
}

type SessionsStateArgs =
  | [
      setViewport: BrowserSessionsState["setViewport"],
      viewport: BrowserViewportState,
      reportViewport: BrowserSessionsState["reportViewport"],
    ]
  | [
      setViewport: BrowserSessionsState["setViewport"],
      viewport: BrowserViewportState,
      reportViewport: BrowserSessionsState["reportViewport"],
      nativeShape: boolean,
    ];

function sessionsState(...args: SessionsStateArgs): BrowserSessionsState {
  const [setViewport, viewport, reportViewport, nativeShape] = args;
  return {
    viewports: { "tab-1": viewport },
    supportsNativeBrowserShape: nativeShape === true,
    setViewport,
    reportViewport,
    hostId: "host-1",
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: true,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 1,
    items: [],
    errorMessage: null,
    retry: () => undefined,
    openTab: () => Promise.reject(new Error("unused")),
    prepareOpenTab: () => {
      throw new Error("unused");
    },
    closeTab: () => Promise.resolve(),
    attachTab: () => Promise.resolve(),
    moveTab: () => Promise.resolve(),
  };
}

function ViewportProbe(): ReactElement {
  const presentation = useBrowserViewport({
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    instanceId: "instance-1",
    registrationId: null,
    visible: true,
    disabled: false,
    pageZoom: 1,
    native: true,
  });
  const controller = presentation.controller;
  if (controller === null) {
    return <output data-testid="missing">missing</output>;
  }
  return (
    <>
      <button type="button" onClick={controller.open}>
        Open viewport
      </button>
      <button
        type="button"
        onClick={() => void controller.reset().catch(() => undefined)}
      >
        Reset viewport
      </button>
      <button
        type="button"
        onClick={() =>
          void controller.resize(1, 1, null).catch(() => undefined)
        }
      >
        Invalid viewport
      </button>
      <button
        type="button"
        onClick={() =>
          void controller.resize(640, 480, null).catch(() => undefined)
        }
      >
        Resize viewport
      </button>
      <button
        type="button"
        onClick={() =>
          void controller.resize(640, 480, null).catch(() => undefined)
        }
      >
        Resize A
      </button>
      <button
        type="button"
        onClick={() =>
          void controller.resize(800, 600, null).catch(() => undefined)
        }
      >
        Resize B
      </button>
      <output data-testid="expanded">
        {controller.expanded ? "expanded" : "collapsed"}
      </output>
      <output data-testid="error">{controller.error ?? ""}</output>
    </>
  );
}

function ToolbarProbe(): ReactElement {
  const { controller } = useBrowserViewport({
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    instanceId: "instance-1",
    registrationId: null,
    visible: true,
    disabled: false,
    pageZoom: 1,
    native: false,
  });
  return (
    <>
      <BrowserViewportToolbar controller={controller} />
      <output data-testid="toolbar-size">
        {controller?.size === null || controller === null
          ? "none"
          : `${controller.size.width}x${controller.size.height}`}
      </output>
    </>
  );
}

function renderProbe(setViewport: BrowserSessionsState["setViewport"]): void {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <BrowserSessionsContext.Provider
        value={sessionsState(setViewport, viewportState(), () => undefined)}
      >
        <ViewportProbe />
      </BrowserSessionsContext.Provider>
    </QueryClientProvider>,
  );
}

interface MeasuredViewportProbeProps {
  readonly instanceId: string;
  readonly pageZoom: number;
  readonly registrationId: string | null;
  readonly visible: boolean;
}

function MeasuredViewportProbe(
  input: MeasuredViewportProbeProps,
): ReactElement {
  const { areaRef, controller } = useBrowserViewport({
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    instanceId: input.instanceId,
    registrationId: input.registrationId,
    visible: input.visible,
    disabled: false,
    pageZoom: input.pageZoom,
    native: true,
  });
  if (controller === null) {
    return <output data-testid="missing">missing</output>;
  }
  return (
    <>
      <div data-testid="viewport-measurement" ref={areaRef} />
      <input aria-label="Editable browser field" />
      <button type="button" onClick={controller.claim}>
        Claim measured viewport
      </button>
      <button
        type="button"
        onClick={() =>
          void controller.resize(1, 1, null).catch(() => undefined)
        }
      >
        Invalid measured viewport
      </button>
      <output data-testid="measured-error">{controller.error ?? ""}</output>
    </>
  );
}

function toolbarProbeTree(
  queryClient: QueryClient,
  setViewport: BrowserSessionsState["setViewport"],
  viewport: BrowserViewportState,
): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserSessionsContext.Provider
        value={sessionsState(setViewport, viewport, () => undefined)}
      >
        <ToolbarProbe />
      </BrowserSessionsContext.Provider>
    </QueryClientProvider>
  );
}

interface MeasuredViewportTreeOptions {
  readonly activity: PaneSurfaceActivity;
  readonly probe: MeasuredViewportProbeProps;
}

function measuredViewportTree(
  queryClient: QueryClient,
  sessions: BrowserSessionsState,
  options: MeasuredViewportTreeOptions,
): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserSessionsContext.Provider value={sessions}>
        <PaneSurfaceActivityContext.Provider value={options.activity}>
          <MeasuredViewportProbe {...options.probe} />
        </PaneSurfaceActivityContext.Provider>
      </BrowserSessionsContext.Provider>
    </QueryClientProvider>
  );
}

function ReadOnlyViewportProbe(): ReactElement {
  const { areaRef, controller, paintedSize } = useBrowserViewport({
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    instanceId: "instance-1",
    registrationId: null,
    visible: true,
    disabled: true,
    pageZoom: 1,
    native: false,
  });
  if (controller === null) {
    return <output data-testid="missing">missing</output>;
  }
  return (
    <>
      <div data-testid="measurement-area" ref={areaRef} />
      <button type="button" onClick={controller.open}>
        Open viewport
      </button>
      <button
        type="button"
        onClick={() => void controller.reset().catch(() => undefined)}
      >
        Reset viewport
      </button>
      <button
        type="button"
        onClick={() =>
          void controller.resize(640, 480, null).catch(() => undefined)
        }
      >
        Resize viewport
      </button>
      <button type="button" onClick={controller.claim}>
        Claim viewport
      </button>
      <output data-testid="disabled">{String(controller.disabled)}</output>
      <output data-testid="painted-width">
        {paintedSize?.width ?? "none"}
      </output>
      <output data-testid="error">{controller.error ?? ""}</output>
    </>
  );
}

function renderReadOnlyProbe(
  setViewport: BrowserSessionsState["setViewport"],
  reportViewport: BrowserSessionsState["reportViewport"],
): void {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <BrowserSessionsContext.Provider
        value={sessionsState(
          setViewport,
          readOnlyViewportState(),
          reportViewport,
        )}
      >
        <ReadOnlyViewportProbe />
      </BrowserSessionsContext.Provider>
    </QueryClientProvider>,
  );
}

function PreviewScaleProbe(): ReactElement {
  const { areaRef, controller, guestViewport, paintedSize, scrollRef } =
    useBrowserViewport({
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      instanceId: "instance-1",
      registrationId: null,
      visible: true,
      disabled: false,
      pageZoom: 1,
      native: true,
    });
  if (controller === null) {
    return <output data-testid="missing">missing</output>;
  }
  return (
    <div data-testid="measurement-area" ref={areaRef}>
      <div data-testid="scroll-area" ref={scrollRef}>
        <BrowserViewportToolbar controller={controller} />
        <BrowserViewportHandles controller={controller} scrollRef={scrollRef} />
        <button type="button" onClick={() => controller.setPreviewScale(1.5)}>
          Set 150% preview scale
        </button>
        <button type="button" onClick={() => controller.setPreviewScale(0.5)}>
          Set 50% preview scale
        </button>
        <button
          type="button"
          onClick={() => void controller.reset().catch(() => undefined)}
        >
          Reset preview scale
        </button>
        <output data-testid="preview-scale-setting">
          {controller.previewScaleSetting === null
            ? "auto"
            : String(controller.previewScaleSetting)}
        </output>
        <output data-testid="preview-expanded">
          {controller.expanded ? "expanded" : "collapsed"}
        </output>
        <output data-testid="resize-scale">{controller.resizeScale}</output>
        <output data-testid="guest-size">
          {guestViewport === null
            ? "none"
            : `${guestViewport.width}x${guestViewport.height}`}
        </output>
        <output data-testid="guest-auto-fit">
          {guestViewport === null ? "none" : String(guestViewport.autoFit)}
        </output>
        <output data-testid="painted-size">
          {paintedSize === null
            ? "none"
            : `${paintedSize.width}x${paintedSize.height}`}
        </output>
      </div>
    </div>
  );
}

function renderPreviewScaleProbe(
  setViewport: BrowserSessionsState["setViewport"],
): void {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <BrowserSessionsContext.Provider
        value={sessionsState(
          setViewport,
          fixedViewportState(),
          () => undefined,
        )}
      >
        <PreviewScaleProbe />
      </BrowserSessionsContext.Provider>
    </QueryClientProvider>,
  );
}

function InteractionProbe(): ReactElement {
  const { areaRef, controller, onInteraction, scrollRef } = useBrowserViewport({
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    instanceId: "instance-1",
    registrationId: null,
    visible: true,
    disabled: false,
    pageZoom: 1,
    native: false,
  });
  if (controller === null) {
    return <output data-testid="missing">missing</output>;
  }
  return (
    <div
      data-testid="viewport-scroll"
      ref={scrollRef}
      onFocusCapture={onInteraction}
      onPointerDownCapture={onInteraction}
    >
      <div data-testid="measurement-area" ref={areaRef} />
      <BrowserViewportToolbar controller={controller} />
    </div>
  );
}

function NativeFrameProbe(input: {
  readonly focusRect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
}): ReactElement {
  const viewport = useBrowserViewport({
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    instanceId: "native-frame",
    registrationId: null,
    visible: true,
    disabled: false,
    pageZoom: 1,
    native: true,
  });
  return (
    <div data-testid="native-frame-root">
      <BrowserViewportFrame
        viewport={viewport}
        surfaceRef={null}
        focusRect={input.focusRect}
      >
        <div data-testid="native-frame-content" />
      </BrowserViewportFrame>
      <output data-testid="native-preview-scale">
        {viewport.controller?.previewScale ?? "none"}
      </output>
      <output data-testid="native-preview-scale-setting">
        {viewport.controller?.previewScaleSetting ?? "auto"}
      </output>
    </div>
  );
}

afterEach(() => {
  cleanup();
  while (viewportGuestCleanups.length > 0) {
    viewportGuestCleanups.pop()?.();
  }
  while (activeTaskAdmissions.length > 0) {
    activeTaskAdmissions.pop()?.close("test");
  }
  Reflect.deleteProperty(navigator, "virtualKeyboard");
  Reflect.deleteProperty(window, "visualViewport");
  // The window hand-off is module state; a press ends whatever a test left.
  window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  coordinatorSnapshot.value = null;
  viewportResizeObservers.length = 0;
  pointerSnapshot.coarse = false;
  setMobileApp(false);
  setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("useBrowserViewport", () => {
  it("keeps coarse phone-web shape stable across same-width height changes", async () => {
    vi.useFakeTimers();
    pointerSnapshot.coarse = true;
    let width = 640;
    let height = 280;
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const sessions = sessionsState(
      vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
      { ...viewportState(), touch: true },
      reportViewport,
      true,
    );
    const queryClient = new QueryClient();
    render(
      measuredViewportTree(queryClient, sessions, {
        activity: { visible: true, focused: false },
        probe: {
          instanceId: "coarse-size",
          pageZoom: 1,
          registrationId: null,
          visible: true,
        },
      }),
    );

    expect(reportViewport).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    expect(reportViewport.mock.calls[0]?.[0]).toMatchObject({
      geometry: { width: 640, height: 280, dpr: 1, touch: true },
      claim: false,
    });

    height = 480;
    act(() => triggerLastViewportResize());
    expect(reportViewport).toHaveBeenCalledTimes(1);

    height = 350;
    act(() => triggerLastViewportResize());
    expect(reportViewport).toHaveBeenCalledTimes(1);

    height = 600;
    act(() => triggerLastViewportResize());
    expect(reportViewport).toHaveBeenCalledTimes(1);

    width = 700;
    height = 600;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    expect(reportViewport.mock.calls[1]?.[0].geometry).toMatchObject({
      width: 700,
      height: 600,
      touch: true,
    });

    // Returning to a width seen before rotation uses the current pane height,
    // not the older height previously reported for that width.
    width = 640;
    height = 520;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(3);
    expect(reportViewport.mock.calls[2]?.[0].geometry).toMatchObject({
      width: 640,
      height: 520,
      touch: true,
    });
  });

  it("debounces fine-pointer geometry by 250ms and reports the trailing measurement", async () => {
    vi.useFakeTimers();
    let width = 640;
    let height = 480;
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    render(
      measuredViewportTree(
        new QueryClient(),
        sessionsState(
          vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
          viewportState(),
          reportViewport,
          true,
        ),
        {
          activity: { visible: true, focused: false },
          probe: {
            instanceId: "fine-size",
            pageZoom: 1,
            registrationId: null,
            visible: true,
          },
        },
      ),
    );

    expect(reportViewport).toHaveBeenCalledTimes(1);
    width = 700;
    height = 520;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(249);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    expect(reportViewport.mock.calls[1]?.[0].geometry).toMatchObject({
      width: 700,
      height: 520,
      touch: false,
    });
  });

  it("reports initial native geometry once after keyboard transition and layout settle while the keyboard remains open", async () => {
    vi.useFakeTimers();
    pointerSnapshot.coarse = true;
    setMobileApp(true);
    const width = 640;
    let height = 300;
    setNativeKeyboardSnapshot({ open: true, transitioning: true }, 300);
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    render(
      measuredViewportTree(
        new QueryClient(),
        sessionsState(
          vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
          { ...viewportState(), touch: true },
          reportViewport,
          true,
        ),
        {
          activity: { visible: true, focused: false },
          probe: {
            instanceId: "keyboard-size",
            pageZoom: 1,
            registrationId: null,
            visible: true,
          },
        },
      ),
    );
    expect(reportViewport).not.toHaveBeenCalled();

    height = 500;
    act(() => {
      triggerLastViewportResize();
    });
    expect(reportViewport).not.toHaveBeenCalled();
    act(() =>
      setNativeKeyboardSnapshot({ open: true, transitioning: false }, 300),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(reportViewport).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    expect(reportViewport.mock.calls[0]?.[0].geometry).toMatchObject({
      width: 640,
      height: 800,
    });

    height = 520;
    act(() => triggerLastViewportResize());
    expect(reportViewport).toHaveBeenCalledTimes(1);
    expect(reportViewport.mock.calls[0]?.[0].geometry.height).toBe(800);
  });

  it("settles native rotation once while the keyboard stays open, including no-event and late-event changes", async () => {
    vi.useFakeTimers();
    pointerSnapshot.coarse = true;
    setMobileApp(true);
    let width = 640;
    let height = 800;
    setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    render(
      measuredViewportTree(
        new QueryClient(),
        sessionsState(
          vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
          { ...viewportState(), touch: true },
          reportViewport,
          true,
        ),
        {
          activity: { visible: true, focused: false },
          probe: {
            instanceId: "keyboard-rotation",
            pageZoom: 1,
            registrationId: null,
            visible: true,
          },
        },
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);

    setNativeKeyboardSnapshot({ open: true, transitioning: true }, 300);
    width = 700;
    height = 350;
    act(() => {
      triggerLastViewportResize();
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    height = 500;
    act(() => triggerLastViewportResize());
    expect(reportViewport).toHaveBeenCalledTimes(1);
    act(() =>
      setNativeKeyboardSnapshot({ open: true, transitioning: false }, 300),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    expect(reportViewport.mock.calls[1]?.[0].geometry).toMatchObject({
      width: 700,
      height: 800,
    });

    // A stable open keyboard may rotate without another plugin event; its
    // bounded width settle still reports once, after the pane finishes sizing.
    width = 760;
    height = 520;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(3);
    expect(reportViewport.mock.calls[2]?.[0].geometry).toMatchObject({
      width: 760,
      height: 820,
    });

    // Late will/did notifications must not publish an interim pane shape.
    act(() =>
      setNativeKeyboardSnapshot({ open: true, transitioning: true }, 300),
    );
    height = 470;
    act(() => triggerLastViewportResize());
    act(() =>
      setNativeKeyboardSnapshot({ open: true, transitioning: false }, 300),
    );
    expect(reportViewport).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(reportViewport).toHaveBeenCalledTimes(3);
    expect(reportViewport.mock.calls[2]?.[0].geometry).toMatchObject({
      width: 760,
      height: 820,
    });
  });

  it("settles a keyboard-closed native rotation once after its initial report", async () => {
    vi.useFakeTimers();
    pointerSnapshot.coarse = true;
    setMobileApp(true);
    let width = 640;
    let height = 800;
    setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    render(
      measuredViewportTree(
        new QueryClient(),
        sessionsState(
          vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
          { ...viewportState(), touch: true },
          reportViewport,
          true,
        ),
        {
          activity: { visible: true, focused: false },
          probe: {
            instanceId: "keyboard-closed-rotation",
            pageZoom: 1,
            registrationId: null,
            visible: true,
          },
        },
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(reportViewport).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    expect(reportViewport.mock.calls[0]?.[0].geometry).toMatchObject({
      width: 640,
      height: 800,
      touch: true,
    });

    width = 800;
    height = 800;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    height = 390;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    expect(reportViewport.mock.calls[1]?.[0].geometry).toMatchObject({
      width: 800,
      height: 390,
      touch: true,
    });
  });

  it("reports a stable web width change without waiting indefinitely for an editable field to blur", async () => {
    vi.useFakeTimers();
    pointerSnapshot.coarse = true;
    let width = 640;
    let height = 800;
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    render(
      measuredViewportTree(
        new QueryClient(),
        sessionsState(
          vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
          { ...viewportState(), touch: true },
          reportViewport,
          true,
        ),
        {
          activity: { visible: true, focused: false },
          probe: {
            instanceId: "web-keyboard-size",
            pageZoom: 1,
            registrationId: null,
            visible: true,
          },
        },
      ),
    );
    expect(reportViewport).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    const editableField = screen.getByRole("textbox", {
      name: "Editable browser field",
    });
    act(() => editableField.focus());
    expect(document.activeElement).toBe(editableField);
    width = 700;
    height = 800;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    expect(reportViewport.mock.calls[1]?.[0].geometry).toMatchObject({
      width: 700,
      height: 800,
    });

    // A keyboard open/close or browser chrome resize at the same width does
    // not change the page shape after it has been established for that width.
    height = 500;
    act(() => triggerLastViewportResize());
    expect(reportViewport).toHaveBeenCalledTimes(2);

    act(() => editableField.blur());
    height = 800;
    act(() => triggerLastViewportResize());
    expect(reportViewport).toHaveBeenCalledTimes(2);
  });

  it("coalesces a phone web width and keyboard height stagger into its settled shape", async () => {
    vi.useFakeTimers();
    pointerSnapshot.coarse = true;
    setMobileApp(false);
    let width = 390;
    let height = 800;
    const virtualKeyboard = new TestVirtualKeyboard();
    const visualViewport = new TestVisualViewport();
    Object.defineProperty(navigator, "virtualKeyboard", {
      configurable: true,
      value: virtualKeyboard,
    });
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: visualViewport,
    });
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this === document.documentElement ? 800 : height;
      },
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    render(
      measuredViewportTree(
        new QueryClient(),
        sessionsState(
          vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
          { ...viewportState(), touch: true },
          reportViewport,
          true,
        ),
        {
          activity: { visible: true, focused: false },
          probe: {
            instanceId: "web-width-keyboard-stagger",
            pageZoom: 1,
            registrationId: null,
            visible: true,
          },
        },
      ),
    );

    expect(reportViewport).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    expect(reportViewport.mock.calls[0]?.[0].geometry).toMatchObject({
      width: 390,
      height: 800,
    });
    const editableField = screen.getByRole("textbox", {
      name: "Editable browser field",
    });
    act(() => editableField.focus());
    expect(document.activeElement).toBe(editableField);
    virtualKeyboard.boundingRect = { height: 410 };
    width = 800;
    act(() => triggerLastViewportResize());
    expect(reportViewport).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);

    height = 390;
    visualViewport.height = 390;
    expect(screen.getByTestId("viewport-measurement").clientHeight).toBe(390);
    expect(document.documentElement.clientHeight).toBe(800);
    expect(readVirtualKeyboardInset()).toBe(410);
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    expect(reportViewport.mock.calls[1]?.[0].geometry).toMatchObject({
      width: 800,
      height: 390,
      touch: true,
    });
    act(() => editableField.blur());
  });

  it("settles the first phone-web subscription after an initial height stagger", async () => {
    vi.useFakeTimers();
    pointerSnapshot.coarse = true;
    setMobileApp(false);
    const width = 800;
    let height = 800;
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    render(
      measuredViewportTree(
        new QueryClient(),
        sessionsState(
          vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
          { ...viewportState(), touch: true },
          reportViewport,
          true,
        ),
        {
          activity: { visible: true, focused: false },
          probe: {
            instanceId: "web-initial-stagger",
            pageZoom: 1,
            registrationId: null,
            visible: true,
          },
        },
      ),
    );

    expect(reportViewport).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    height = 390;
    expect(screen.getByTestId("viewport-measurement").clientHeight).toBe(390);
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(reportViewport).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    expect(reportViewport.mock.calls[0]?.[0].geometry).toMatchObject({
      width: 800,
      height: 390,
      touch: true,
    });
  });

  it("validates an invalid resize before claiming the measured Fit viewport", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserSessionsContext.Provider
          value={sessionsState(setViewport, viewportState(), reportViewport)}
        >
          <MeasuredViewportProbe
            instanceId="instance-invalid"
            pageZoom={1}
            registrationId={null}
            visible
          />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );

    triggerLastViewportResize();
    expect(reportViewport.mock.calls.map(([input]) => input.claim)).toEqual([
      false,
    ]);
    fireEvent.click(
      screen.getByRole("button", { name: "Invalid measured viewport" }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("measured-error").textContent).not.toBe("");
    });
    expect(setViewport).not.toHaveBeenCalled();
    expect(
      reportViewport.mock.calls.filter(([input]) => input.claim),
    ).toHaveLength(0);
  });

  it("keeps a newer mutation failure when an older resize rejects later", async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    let callCount = 0;
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() => {
      callCount += 1;
      return (callCount === 1 ? first : second).promise;
    });
    const firstError = new Error("resize A failed late");
    const secondError = new Error("resize B failed first");
    renderProbe(setViewport);

    fireEvent.click(screen.getByRole("button", { name: "Resize A" }));
    fireEvent.click(screen.getByRole("button", { name: "Resize B" }));
    await waitFor(() => expect(setViewport).toHaveBeenCalledTimes(2));

    await act(async () => {
      second.reject(secondError);
      await second.promise.catch(() => undefined);
    });
    await waitFor(() => {
      expect(screen.getByTestId("error").textContent).toContain(
        secondError.message,
      );
    });

    await act(async () => {
      first.reject(firstError);
      await first.promise.catch(() => undefined);
    });
    await waitFor(() => {
      expect(screen.getByTestId("error").textContent).toContain(
        secondError.message,
      );
    });
  });

  it("claims Fit for a focused reopened instance but not a background split viewer", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const oldViewerId = JSON.stringify(["window-a", "instance-old"]);
    const state = {
      ...viewportState(),
      fitOwnerId: oldViewerId,
    } satisfies BrowserViewportState;
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    const queryClient = new QueryClient();
    const view = render(
      measuredViewportTree(
        queryClient,
        sessionsState(setViewport, state, reportViewport),
        {
          activity: { visible: true, focused: true },
          probe: {
            instanceId: "instance-old",
            pageZoom: 1,
            registrationId: "registration-old",
            visible: true,
          },
        },
      ),
    );

    await waitFor(() => {
      expect(
        reportViewport.mock.calls.some(
          ([input]) => input.viewerId === oldViewerId && input.claim,
        ),
      ).toBe(true);
    });

    reportViewport.mockClear();
    view.rerender(
      measuredViewportTree(
        queryClient,
        sessionsState(setViewport, state, reportViewport),
        {
          activity: { visible: true, focused: false },
          probe: {
            instanceId: "instance-new",
            pageZoom: 1,
            registrationId: "registration-new",
            visible: true,
          },
        },
      ),
    );
    triggerLastViewportResize();
    expect(
      reportViewport.mock.calls.filter(([input]) => input.claim),
    ).toHaveLength(0);

    reportViewport.mockClear();
    view.rerender(
      measuredViewportTree(
        queryClient,
        sessionsState(setViewport, state, reportViewport),
        {
          activity: { visible: true, focused: true },
          probe: {
            instanceId: "instance-new",
            pageZoom: 1,
            registrationId: "registration-new",
            visible: true,
          },
        },
      ),
    );
    await waitFor(() => {
      expect(
        reportViewport.mock.calls.some(
          ([input]) =>
            input.viewerId === JSON.stringify(["window-a", "instance-new"]) &&
            input.claim,
        ),
      ).toBe(true);
    });
    expect(setViewport).not.toHaveBeenCalled();
  });

  it("claims when a returning focused pane receives its first valid geometry", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    let width = 0;
    let height = 0;
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
    const queryClient = new QueryClient();
    const view = render(
      measuredViewportTree(
        queryClient,
        sessionsState(setViewport, viewportState(), reportViewport),
        {
          activity: { visible: true, focused: false },
          probe: {
            instanceId: "instance-returning",
            pageZoom: 1,
            registrationId: "registration-returning",
            visible: true,
          },
        },
      ),
    );
    expect(reportViewport).not.toHaveBeenCalled();

    width = 640;
    height = 480;
    view.rerender(
      measuredViewportTree(
        queryClient,
        sessionsState(setViewport, viewportState(), reportViewport),
        {
          activity: { visible: true, focused: true },
          probe: {
            instanceId: "instance-returning",
            pageZoom: 1,
            registrationId: "registration-returning",
            visible: true,
          },
        },
      ),
    );
    await waitFor(() => {
      expect(reportViewport).toHaveBeenCalledWith(
        expect.objectContaining({
          claim: true,
          geometry: { width: 640, height: 480, dpr: 1 },
        }),
      );
    });
  });

  it("does not claim when the window comes back to a focused pane, until a person presses", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    const queryClient = new QueryClient();
    const tree = (focused: boolean): ReactElement =>
      measuredViewportTree(
        queryClient,
        sessionsState(setViewport, viewportState(), reportViewport),
        {
          activity: { visible: true, focused },
          probe: {
            instanceId: "instance-window-return",
            pageZoom: 1,
            registrationId: "registration-window-return",
            visible: true,
          },
        },
      );
    const view = render(tree(false));
    // The window goes behind another app, or the screen locks: the document
    // hides, then shows again with OS focus back and nobody at the keyboard.
    const visibility = vi.spyOn(Document.prototype, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    // The browser hands focus around as the window returns; that is not a
    // person either.
    window.dispatchEvent(new FocusEvent("focusout"));
    window.dispatchEvent(new FocusEvent("focusin"));
    reportViewport.mockClear();

    view.rerender(tree(true));

    await waitFor(() => {
      expect(reportViewport).toHaveBeenCalledWith(
        expect.objectContaining({
          geometry: { width: 640, height: 480, dpr: 1 },
        }),
      );
    });
    expect(reportViewport.mock.calls.filter(([input]) => input.claim)).toEqual(
      [],
    );

    // A press is a person using this window again; the next activation is
    // theirs.
    window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    view.rerender(tree(false));
    reportViewport.mockClear();
    view.rerender(tree(true));

    await waitFor(() => {
      expect(reportViewport).toHaveBeenCalledWith(
        expect.objectContaining({ claim: true }),
      );
    });
  });

  it("drops a latched activation claim when the window leaves and returns before measurement", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    let width = 0;
    let height = 0;
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
    const queryClient = new QueryClient();
    render(
      measuredViewportTree(
        queryClient,
        sessionsState(setViewport, viewportState(), reportViewport),
        {
          activity: { visible: true, focused: true },
          probe: {
            instanceId: "instance-latched-window-return",
            pageZoom: 1,
            registrationId: "registration-latched-window-return",
            visible: true,
          },
        },
      ),
    );
    expect(reportViewport).not.toHaveBeenCalled();

    // Activated with no size yet, then the window hides and shows again
    // before the first measurement arrives.
    const visibility = vi.spyOn(Document.prototype, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    width = 640;
    height = 480;
    await act(async () => {
      triggerLastViewportResize();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(reportViewport).toHaveBeenCalledWith(
        expect.objectContaining({
          claim: false,
          geometry: { width: 640, height: 480, dpr: 1 },
        }),
      );
    });
  });

  it("drops a latched activation claim when OS focus leaves before measurement", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    let width = 0;
    let height = 0;
    let windowFocused = true;
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(document, "hasFocus").mockImplementation(() => windowFocused);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => height,
    );
    const queryClient = new QueryClient();
    render(
      measuredViewportTree(
        queryClient,
        sessionsState(setViewport, viewportState(), reportViewport),
        {
          activity: { visible: true, focused: true },
          probe: {
            instanceId: "instance-os-focus-race",
            pageZoom: 1,
            registrationId: "registration-os-focus-race",
            visible: true,
          },
        },
      ),
    );

    await act(async () => {
      triggerLastViewportResize();
      await Promise.resolve();
    });
    expect(reportViewport).not.toHaveBeenCalled();

    width = 640;
    height = 480;
    windowFocused = false;
    await act(async () => {
      triggerLastViewportResize();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(reportViewport).toHaveBeenCalledWith(
        expect.objectContaining({
          claim: false,
          geometry: { width: 640, height: 480, dpr: 1 },
        }),
      );
    });
  });

  it("keeps a remeasure passive after activation until a focus edge occurs", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    const queryClient = new QueryClient();
    const activity = {
      visible: true,
      focused: true,
    } satisfies PaneSurfaceActivity;
    const state = viewportState();
    const view = render(
      measuredViewportTree(
        queryClient,
        sessionsState(setViewport, state, reportViewport),
        {
          activity,
          probe: {
            instanceId: "instance-remeasure",
            pageZoom: 1,
            registrationId: "registration-remeasure",
            visible: true,
          },
        },
      ),
    );

    await waitFor(() => {
      expect(reportViewport.mock.calls.some(([input]) => input.claim)).toBe(
        true,
      );
    });
    reportViewport.mockClear();

    view.rerender(
      measuredViewportTree(
        queryClient,
        sessionsState(setViewport, state, reportViewport),
        {
          activity,
          probe: {
            instanceId: "instance-remeasure",
            pageZoom: 2,
            registrationId: "registration-remeasure",
            visible: true,
          },
        },
      ),
    );

    await waitFor(() => {
      expect(reportViewport).toHaveBeenCalledWith(
        expect.objectContaining({
          claim: false,
          geometry: { width: 320, height: 240, dpr: 1 },
        }),
      );
    });
    expect(
      reportViewport.mock.calls.filter(([input]) => input.claim),
    ).toHaveLength(0);
  });

  it("drops a hidden draft and reopens with the latest agent dimensions", () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const initial = fixedViewportState();
    const fitUpdate = {
      ...viewportState(),
      revision: 2,
      source: "agent",
    } satisfies BrowserViewportState;
    const fixedUpdate = {
      ...fitUpdate,
      intent: { mode: "fixed", width: 412, height: 915 },
      applied: { width: 412, height: 915, dpr: 1 },
      revision: 3,
    } satisfies BrowserViewportState;
    const view = render(toolbarProbeTree(queryClient, setViewport, initial));

    const width = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Viewport width",
    });
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "640" } });
    expect(width.value).toBe("640");

    view.rerender(toolbarProbeTree(queryClient, setViewport, fitUpdate));
    expect(
      screen.queryByRole("spinbutton", { name: "Viewport width" }),
    ).toBeNull();

    view.rerender(toolbarProbeTree(queryClient, setViewport, fixedUpdate));
    expect(
      screen.getByRole<HTMLInputElement>("spinbutton", {
        name: "Viewport width",
      }).value,
    ).toBe("412");
    expect(
      screen.getByRole<HTMLInputElement>("spinbutton", {
        name: "Viewport height",
      }).value,
    ).toBe("915");
    expect(screen.getByTestId("toolbar-size").textContent).toBe("412x915");
  });

  it("waits for the viewport mutation acknowledgement before expanding", async () => {
    const acknowledgement = Promise.withResolvers<void>();
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(
      () => acknowledgement.promise,
    );

    renderProbe(setViewport);
    fireEvent.click(screen.getByRole("button", { name: "Open viewport" }));

    await waitFor(() => {
      expect(setViewport).toHaveBeenCalledWith("session-1", "tab-1", {
        mode: "fit",
      });
    });
    expect(screen.getByTestId("expanded").textContent).toBe("collapsed");

    await act(async () => {
      acknowledgement.resolve();
      await acknowledgement.promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("expanded").textContent).toBe("expanded");
    });
  });

  it("does not apply a stale open after reset and exposes validation errors", async () => {
    const openAcknowledgement = Promise.withResolvers<void>();
    const resetAcknowledgement = Promise.withResolvers<void>();
    let callCount = 0;
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() => {
      callCount += 1;
      return (callCount === 1 ? openAcknowledgement : resetAcknowledgement)
        .promise;
    });

    renderProbe(setViewport);
    fireEvent.click(screen.getByRole("button", { name: "Open viewport" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset viewport" }));
    await waitFor(() => {
      expect(setViewport).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      openAcknowledgement.resolve();
      await openAcknowledgement.promise;
    });
    expect(screen.getByTestId("expanded").textContent).toBe("collapsed");

    await act(async () => {
      resetAcknowledgement.resolve();
      await resetAcknowledgement.promise;
    });
    expect(screen.getByTestId("expanded").textContent).toBe("collapsed");
    expect(setViewport).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Invalid viewport" }));
    await waitFor(() => {
      expect(screen.getByTestId("error").textContent).not.toBe("");
    });
    expect(setViewport).toHaveBeenCalledTimes(2);
  });

  it("shows a host failure at its rollback revision and hides it after a later update", async () => {
    const rejection = Promise.withResolvers<void>();
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(
      () => rejection.promise,
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const initial = viewportState();
    const view = render(
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider
          value={sessionsState(setViewport, initial, () => undefined)}
        >
          <ViewportProbe />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Resize viewport" }));
    await waitFor(() => {
      expect(setViewport).toHaveBeenCalledWith("session-1", "tab-1", {
        mode: "fixed",
        width: 640,
        height: 480,
      });
    });

    const rollback = {
      ...initial,
      revision: 2,
      applied: { width: 390, height: 844, dpr: 1 },
    } satisfies BrowserViewportState;
    coordinatorSnapshot.value = sessionsState(
      setViewport,
      rollback,
      () => undefined,
    );
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider
          value={sessionsState(setViewport, rollback, () => undefined)}
        >
          <ViewportProbe />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );

    await act(async () => {
      rejection.reject(new Error("viewport was rolled back"));
      await rejection.promise.catch(() => undefined);
    });
    await waitFor(() => {
      expect(screen.getByTestId("error").textContent).toContain(
        "viewport was rolled back",
      );
    });

    const later = { ...rollback, revision: 3 } satisfies BrowserViewportState;
    coordinatorSnapshot.value = sessionsState(
      setViewport,
      later,
      () => undefined,
    );
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider
          value={sessionsState(setViewport, later, () => undefined)}
        >
          <ViewportProbe />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("error").textContent).toBe("");
  });

  it("keeps local measurement while read-only controls cannot report, claim, or mutate", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);

    renderReadOnlyProbe(setViewport, reportViewport);

    await waitFor(() => {
      expect(screen.getByTestId("painted-width").textContent).toBe("390");
    });
    expect(screen.getByTestId("disabled").textContent).toBe("true");
    expect(reportViewport).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Claim viewport" }));
    fireEvent.click(screen.getByRole("button", { name: "Open viewport" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset viewport" }));
    fireEvent.click(screen.getByRole("button", { name: "Resize viewport" }));

    await waitFor(() => {
      expect(screen.getByTestId("error").textContent).toContain(
        "Viewport controls are unavailable",
      );
    });
    expect(setViewport).not.toHaveBeenCalled();
    expect(reportViewport).not.toHaveBeenCalled();
  });

  it("changes preview scale locally and reset returns to auto fit", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      function (this: HTMLElement): number {
        return this.dataset.testid === "scroll-area" ? 590 : 640;
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);

    renderPreviewScaleProbe(setViewport);

    await waitFor(() => {
      expect(screen.getByTestId("guest-size").textContent).toBe("390x844");
      expect(screen.getByTestId("preview-scale-setting").textContent).toBe(
        "auto",
      );
    });
    expect(setViewport).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Set 150% preview scale" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("preview-scale-setting").textContent).toBe(
        "1.5",
      );
      expect(screen.getByTestId("resize-scale").textContent).toBe("1.5");
      expect(screen.getByTestId("guest-size").textContent).toBe("390x844");
      expect(screen.getByTestId("guest-auto-fit").textContent).toBe("false");
      expect(screen.getByTestId("painted-size").textContent).toBe("585x1266");
    });
    expect(setViewport).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Reset preview scale" }),
    );
    await waitFor(() => {
      expect(setViewport).toHaveBeenCalledWith("session-1", "tab-1", {
        mode: "fit",
      });
      expect(screen.getByTestId("preview-scale-setting").textContent).toBe(
        "auto",
      );
      expect(screen.getByTestId("guest-auto-fit").textContent).toBe("true");
    });
  });

  it("keeps watch-only viewport controls local while disabling toolbar and handle mutations", () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider
          value={sessionsState(
            setViewport,
            fixedViewportState(),
            () => undefined,
            true,
          )}
        >
          <PreviewScaleProbe />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Set 150% preview scale" }),
    );
    expect(screen.getByTestId("preview-scale-setting").textContent).toBe("1.5");
    expect(
      screen.queryByRole("button", { name: "Resize viewport width" }),
    ).toBeNull();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Viewport dimensions" }),
      { button: 0 },
    );
    const desktopPreset = screen.getByRole("menuitem", { name: /Desktop/ });
    expect(desktopPreset.hasAttribute("data-disabled")).toBe(true);
    fireEvent.click(desktopPreset);
    expect(setViewport).not.toHaveBeenCalled();
  });

  it("keeps a native pinch preview local to the tile", async () => {
    vi.useFakeTimers();
    pointerSnapshot.coarse = true;
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserSessionsContext.Provider
          value={sessionsState(
            setViewport,
            fixedViewportState(),
            reportViewport,
            true,
          )}
        >
          <NativeFrameProbe focusRect={null} />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    reportViewport.mockClear();
    setViewport.mockClear();
    const initialScale = Number(
      screen.getByTestId("native-preview-scale").textContent,
    );
    const content = screen.getByTestId("native-frame-content");
    fireEvent.pointerDown(content, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerDown(content, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 100,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerMove(content, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 300,
      clientY: 100,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerUp(content, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
      button: 0,
      buttons: 0,
    });
    fireEvent.pointerUp(content, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 300,
      clientY: 100,
      button: 0,
      buttons: 0,
    });

    expect(
      Number(screen.getByTestId("native-preview-scale").textContent),
    ).toBeCloseTo(initialScale * 2, 5);
    expect(
      Number(screen.getByTestId("native-preview-scale-setting").textContent),
    ).toBeCloseTo(initialScale * 2, 5);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(setViewport).not.toHaveBeenCalled();
    expect(reportViewport).not.toHaveBeenCalled();
  });

  it("lets a keyboard-accessible Take over button claim the native shape", () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserSessionsContext.Provider
          value={sessionsState(
            setViewport,
            {
              ...viewportState(),
              applied: { width: 800, height: 600, dpr: 1 },
            },
            reportViewport,
            true,
          )}
        >
          <NativeFrameProbe focusRect={null} />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );
    reportViewport.mockClear();

    const takeOver = screen.getByRole("button", { name: "Take over" });
    act(() => takeOver.focus());
    expect(document.activeElement).toBe(takeOver);
    fireEvent.click(takeOver);

    expect(reportViewport).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ claim: true }),
    );
    expect(setViewport).not.toHaveBeenCalled();
  });

  it.each([1, 2])(
    "does not claim the native viewport on mouse button %i",
    (button) => {
      const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
      const takeOverTab = vi.fn();
      const sessions = {
        ...sessionsState(
          vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
          {
            ...viewportState(),
            applied: { width: 800, height: 600, dpr: 1 },
          },
          reportViewport,
          true,
        ),
        takeOverTab,
      };
      vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
        800,
      );
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
        600,
      );
      render(
        <QueryClientProvider client={new QueryClient()}>
          <BrowserSessionsContext.Provider value={sessions}>
            <NativeFrameProbe focusRect={null} />
          </BrowserSessionsContext.Provider>
        </QueryClientProvider>,
      );
      reportViewport.mockClear();
      const gate = document.querySelector('div[aria-hidden="true"].touch-none');
      if (!(gate instanceof HTMLDivElement))
        throw new Error("expected the native viewport claim gate");

      fireEvent.pointerDown(gate, {
        pointerId: 5,
        pointerType: "mouse",
        button,
        buttons: button === 1 ? 4 : 2,
        clientX: 120,
        clientY: 80,
      });
      fireEvent.pointerUp(gate, {
        pointerId: 5,
        pointerType: "mouse",
        button,
        buttons: 0,
        clientX: 120,
        clientY: 80,
      });

      expect(
        reportViewport.mock.calls.filter(([input]) => input.claim),
      ).toEqual([]);
      expect(takeOverTab).not.toHaveBeenCalled();
    },
  );

  it("leaves wheel handling to the browser on an inline viewport gate", () => {
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserSessionsContext.Provider
          value={sessionsState(
            vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
            {
              ...viewportState(),
              applied: { width: 800, height: 600, dpr: 1 },
            },
            () => undefined,
            true,
          )}
        >
          <NativeFrameProbe focusRect={null} />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );
    const gate = document.querySelector('div[aria-hidden="true"].touch-none');
    const scroll = screen
      .getByTestId("native-frame-root")
      .querySelector(".overflow-auto");
    if (
      !(gate instanceof HTMLDivElement) ||
      !(scroll instanceof HTMLDivElement)
    )
      throw new Error("expected the inline viewport gate and scroller");
    scroll.scrollTop = 23;
    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 45,
    });

    gate.dispatchEvent(wheel);

    expect(wheel.defaultPrevented).toBe(false);
    expect(scroll.scrollTop).toBe(23);
  });

  it.each([
    ["clipped higher field", 150, true],
    ["already visible field", 300, false],
  ] as const)(
    "pans only when the keyboard covers the %s",
    (_label, fieldY, shouldPan) => {
      setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
      vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
        800,
      );
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
        600,
      );
      render(
        <QueryClientProvider client={new QueryClient()}>
          <BrowserSessionsContext.Provider
            value={sessionsState(
              vi.fn<BrowserSessionsState["setViewport"]>(() =>
                Promise.resolve(),
              ),
              fixedViewportState(),
              () => undefined,
              true,
            )}
          >
            <NativeFrameProbe
              focusRect={{ x: 10, y: fieldY, width: 30, height: 50 }}
            />
          </BrowserSessionsContext.Provider>
        </QueryClientProvider>,
      );
      const root = screen.getByTestId("native-frame-root");
      const content = screen.getByTestId("native-frame-content");
      const scroll = root.querySelector(".overflow-auto");
      const frame = content.parentElement;
      if (
        !(scroll instanceof HTMLDivElement) ||
        !(frame instanceof HTMLDivElement)
      )
        throw new Error("expected native viewport frame elements");
      vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 400, 400),
      );
      vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, -200, 390, 844),
      );
      scroll.scrollTop = 200;

      act(() =>
        setNativeKeyboardSnapshot({ open: true, transitioning: false }, 200),
      );

      if (shouldPan) {
        expect(scroll.scrollTop).toBeCloseTo(134, 0);
      } else {
        expect(scroll.scrollTop).toBe(200);
      }
    },
  );

  it("drops a pending plain claim when the tab becomes agent-driven before settle", async () => {
    vi.useFakeTimers();
    pointerSnapshot.coarse = true;
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const takeOverTab = vi.fn();
    const queryClient = new QueryClient();
    const sessionsFor = (agentDriven: boolean): BrowserSessionsState => ({
      ...sessionsState(setViewport, viewportState(), reportViewport, true),
      takeOverTab,
      items: [
        sessionInfo({
          sessionId: "session-1",
          hostId: "host-1",
          tabs: [tabInfo({ tabId: "tab-1", agentDriven })],
        }),
      ],
    });
    const tree = (agentDriven: boolean): ReactElement =>
      measuredViewportTree(queryClient, sessionsFor(agentDriven), {
        activity: { visible: true, focused: false },
        probe: {
          instanceId: "pending-plain-claim",
          pageZoom: 1,
          registrationId: null,
          visible: true,
        },
      });
    const view = render(tree(false));

    fireEvent.click(
      screen.getByRole("button", { name: "Claim measured viewport" }),
    );
    view.rerender(tree(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(reportViewport.mock.calls.map(([input]) => input.claim)).toEqual([
      false,
    ]);
    expect(reportViewport.mock.calls[0]?.[0].geometry).toMatchObject({
      width: 640,
      height: 480,
      touch: true,
    });
    expect(takeOverTab).not.toHaveBeenCalled();
  });

  it("settles unchanged-size touch-mode changes and ignores coarse DPR-only changes", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const sessions = sessionsState(
      vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
      { ...viewportState(), touch: false },
      reportViewport,
      true,
    );
    const queryClient = new QueryClient();
    const tree = (): ReactElement =>
      measuredViewportTree(queryClient, sessions, {
        activity: { visible: true, focused: false },
        probe: {
          instanceId: "touch-mode-change",
          pageZoom: 1,
          registrationId: null,
          visible: true,
        },
      });
    const view = render(tree());
    expect(reportViewport).toHaveBeenCalledTimes(1);
    expect(reportViewport.mock.calls[0]?.[0]).toMatchObject({
      claim: false,
      geometry: { width: 640, height: 480, touch: false },
    });

    pointerSnapshot.coarse = true;
    view.rerender(tree());
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(349);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    expect(reportViewport.mock.calls[1]?.[0]).toMatchObject({
      claim: false,
      geometry: { width: 640, height: 480, touch: true },
    });

    vi.stubGlobal("devicePixelRatio", 2);
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);

    vi.stubGlobal("devicePixelRatio", 1);
    pointerSnapshot.coarse = false;
    view.rerender(tree());
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(249);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reportViewport).toHaveBeenCalledTimes(3);
    expect(reportViewport.mock.calls[2]?.[0]).toMatchObject({
      claim: false,
      geometry: { width: 640, height: 480, dpr: 1, touch: false },
    });
  });

  it.each([
    ["focused field rectangle", { x: 10, y: 600, width: 30, height: 50 }, null],
    ["last tap", null, { clientX: 200, clientY: 600 }],
  ] as const)("pans the keyboard to the %s", (_name, focusRect, tap) => {
    setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserSessionsContext.Provider
          value={sessionsState(
            vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
            fixedViewportState(),
            () => undefined,
            true,
          )}
        >
          <NativeFrameProbe focusRect={focusRect} />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );
    const root = screen.getByTestId("native-frame-root");
    const content = screen.getByTestId("native-frame-content");
    const scroll = root.querySelector(".overflow-auto");
    const frame = content.parentElement;
    if (
      !(scroll instanceof HTMLDivElement) ||
      !(frame instanceof HTMLDivElement)
    )
      throw new Error("expected native viewport frame elements");
    vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 400),
    );
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 390, 800),
    );
    if (tap !== null)
      fireEvent.pointerDown(content, {
        pointerId: 7,
        pointerType: "touch",
        clientX: tap.clientX,
        clientY: tap.clientY,
        button: 0,
        buttons: 1,
      });

    act(() =>
      setNativeKeyboardSnapshot({ open: true, transitioning: false }, 200),
    );

    expect(scroll.scrollTop).toBeGreaterThan(0);
  });

  it("resets a manual preview scale when an agent returns the viewport to Fit", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const queryClient = new QueryClient();
    const fixedAgent = {
      ...fixedViewportState(),
      source: "agent",
    } satisfies BrowserViewportState;
    const view = render(
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider
          value={sessionsState(setViewport, fixedAgent, () => undefined)}
        >
          <PreviewScaleProbe />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("preview-expanded").textContent).toBe(
        "expanded",
      );
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Set 50% preview scale" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("preview-scale-setting").textContent).toBe(
        "0.5",
      );
      expect(screen.getByTestId("guest-auto-fit").textContent).toBe("false");
    });

    const fitAgent = {
      ...fixedAgent,
      applied: null,
      intent: { mode: "fit" },
      revision: fixedAgent.revision + 1,
    } satisfies BrowserViewportState;
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider
          value={sessionsState(setViewport, fitAgent, () => undefined)}
        >
          <PreviewScaleProbe />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("preview-expanded").textContent).toBe(
        "collapsed",
      );
      expect(screen.getByTestId("preview-scale-setting").textContent).toBe(
        "auto",
      );
      expect(screen.getByTestId("guest-size").textContent).toBe("none");
      expect(screen.getByTestId("guest-auto-fit").textContent).toBe("none");
      expect(screen.getByTestId("painted-size").textContent).toBe("none");
    });
  });

  it("does not claim while inspecting toolbar controls but claims a committed resize", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    window.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider
          value={sessionsState(
            setViewport,
            fixedViewportState(),
            reportViewport,
          )}
        >
          <InteractionProbe />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );

    act(() => triggerLastViewportResize());
    await waitFor(() => {
      expect(reportViewport).toHaveBeenCalledWith(
        expect.objectContaining({ claim: false }),
      );
    });
    const scroll = screen.getByTestId("viewport-scroll");
    fireEvent.focus(scroll);
    fireEvent.pointerDown(scroll, { button: 0 });
    const scaleTrigger = screen.getByRole("button", { name: "Preview scale" });
    fireEvent.focus(scaleTrigger);
    fireEvent.pointerDown(scaleTrigger, { button: 0 });
    await waitFor(() => {
      expect(screen.getByRole("menuitemradio", { name: "200%" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "200%" }));

    expect(
      reportViewport.mock.calls.filter(([input]) => input.claim),
    ).toHaveLength(0);

    const width = screen.getByRole("spinbutton", { name: "Viewport width" });
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "500" } });
    fireEvent.keyDown(width, { key: "Enter" });
    await waitFor(() => {
      expect(setViewport).toHaveBeenCalledWith("session-1", "tab-1", {
        mode: "fixed",
        width: 500,
        height: 844,
      });
    });
    expect(
      reportViewport.mock.calls.filter(([input]) => input.claim),
    ).toHaveLength(1);
  });

  function createReadyTaskAdmission(canWrite: boolean): {
    readonly admission: TaskAdmission;
    readonly session: FakeStreamSession;
    readonly subscribe: (listener: () => void) => () => void;
  } {
    const client = new FakeStreamClient(true);
    const listeners = new Set<() => void>();
    const admission = new TaskAdmission({
      epicId: "epic-1",
      hostId: "host-1",
      userId: "viewer-1",
      transport: null,
      retained: client,
      changed: () => {
        for (const listener of listeners) listener();
      },
    });
    activeTaskAdmissions.push(admission);
    const session = client.sessions.at(0);
    if (session === undefined) {
      throw new Error("expected TaskAdmission openView stream");
    }
    session.negotiatedSchemaVersion = { major: 1, minor: 0 };
    const binding: OpenViewBinding = {
      attemptId: "attempt-1",
      viewId: "view-1",
    };
    const confirmation: OpenViewConfirmation = {
      kind: "openViewConfirmed",
      hasBinaryPayload: false,
      confirmationId: "conf-1",
      binding,
      subscriberId: "sub-1",
      readId: null,
      cut: { revision: "1", anchor: "state", window: 0, empty: false },
    };
    session.emit(
      {
        kind: "reserved",
        hasBinaryPayload: false,
        binding,
        subscriberId: "sub-1",
        readId: null,
        preview: null,
      },
      null,
    );
    session.emit(
      {
        kind: "granted",
        hasBinaryPayload: false,
        binding,
        sequence: 0,
        remainingMs: 15_000,
        canDraft: false,
        home: { kind: "local", hostId: "host-1", generation: 1 },
        environmentId: null,
      },
      null,
    );
    admission.opening.confirm(confirmation);
    admission.appliedSnapshot(binding.attemptId, "1");
    const confirmed = admission.presentation.confirmation;
    if (confirmed === null) {
      throw new Error("expected confirmed task admission");
    }
    admission.painted(confirmed);
    session.emit(
      {
        kind: "ready",
        hasBinaryPayload: false,
        binding,
        confirmationId: "conf-1",
        canWrite,
      },
      null,
    );
    return {
      admission,
      session,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  }

  function TaskAdmissionProvider(props: {
    readonly subscribe: (listener: () => void) => () => void;
    readonly getSnapshot: () => TaskPresentation;
    readonly children: ReactElement;
  }): ReactElement {
    const presentation = useSyncExternalStore(
      props.subscribe,
      props.getSnapshot,
      props.getSnapshot,
    );
    return (
      <TaskPresentationContext value={presentation}>
        {props.children}
      </TaskPresentationContext>
    );
  }

  function mountViewportGuestOverlay(registrationId: string): HTMLElement {
    const bridge = new FakeBrowserViewBridge({});
    const stopHost = startPersistentBrowserGuestHost(bridge, {
      pointerDown: () => undefined,
      focus: () => undefined,
    });
    const owner = Symbol("viewport-guest");
    bridge.emitGuestMountRequested({
      registrationId,
      partition: "persist:primary",
    });
    setBrowserGuestTilePlacement(owner, {
      registrationId,
      instanceId: "native-frame",
      viewTabId: "view-1",
      viewTabKind: "epic",
      paneId: "pane-1",
      presented: true,
      viewport: null,
    });
    viewportGuestCleanups.push(() => {
      clearBrowserGuestTilePlacement(owner, registrationId);
      stopHost();
    });
    const overlay = browserGuestOverlay(registrationId);
    if (overlay === null) {
      throw new Error("expected guest overlay portal container");
    }
    return overlay;
  }

  function TaskLockedFrameProbe(input: {
    readonly registrationId: string;
  }): ReactElement {
    const [tick, setTick] = useState(0);
    const viewport = useBrowserViewport({
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      instanceId: "native-frame",
      registrationId: input.registrationId,
      visible: true,
      disabled: false,
      pageZoom: 1,
      native: true,
    });
    return (
      <div data-testid="task-locked-frame-root" data-tick={tick}>
        <BrowserReleaseButton
          shown={viewport.canRelease}
          onRelease={viewport.release}
        />
        <BrowserViewportFrame
          viewport={viewport}
          surfaceRef={null}
          registrationId={input.registrationId}
        >
          <div data-testid="task-locked-frame-content" />
        </BrowserViewportFrame>
        <OverGuestPage registrationId={input.registrationId}>
          <div data-testid="independent-guest-portal">
            Prompt or certificate
          </div>
        </OverGuestPage>
        <button type="button" onClick={viewport.takeOver}>
          Invoke takeOver
        </button>
        <button type="button" onClick={viewport.claim}>
          Invoke claim
        </button>
        <button type="button" onClick={viewport.release}>
          Invoke release
        </button>
        <button
          type="button"
          onClick={() => {
            setTick((current) => current + 1);
            void viewport.controller
              ?.resize(640, 480, null)
              .catch(() => undefined);
          }}
        >
          Invoke resize
        </button>
        <output data-testid="task-locked-state">
          {String(viewport.locked)}
        </output>
        <output data-testid="task-locked-scale">
          {viewport.controller?.previewScale ?? "none"}
        </output>
      </div>
    );
  }

  it("locks viewport actions, Take over portal, and handles under a read-only task while keeping OverGuestPage mounted", async () => {
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const overlay = mountViewportGuestOverlay("reg-readonly");
    const { admission, subscribe } = createReadyTaskAdmission(false);
    expect(admission.presentation.ready).toBe(true);
    expect(admission.opening.canAct()).toBe(false);

    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const takeOverTab = vi.fn();
    const releaseTab = vi.fn();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const sessionsFor = (fitOwnerId: string | null): BrowserSessionsState => ({
      ...sessionsState(
        setViewport,
        { ...fixedViewportState(), fitOwnerId },
        reportViewport,
        true,
      ),
      takeOverTab,
      releaseTab,
      items: [
        sessionInfo({
          sessionId: "session-1",
          hostId: "host-1",
          tabs: [tabInfo({ tabId: "tab-1", agentDriven: true })],
        }),
      ],
    });
    const tree = (fitOwnerId: string | null): ReactElement => (
      <QueryClientProvider client={queryClient}>
        <TaskAdmissionProvider
          subscribe={subscribe}
          getSnapshot={() => admission.presentation}
        >
          <BrowserSessionsContext.Provider value={sessionsFor(fitOwnerId)}>
            <TaskLockedFrameProbe registrationId="reg-readonly" />
          </BrowserSessionsContext.Provider>
        </TaskAdmissionProvider>
      </QueryClientProvider>
    );
    const view = render(tree(null));

    expect(screen.getByTestId("task-locked-state").textContent).toBe("true");
    expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
    expect(
      screen.queryByRole("separator", { name: "Resize viewport width" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Resize viewport from bottom right",
      }),
    ).toBeNull();
    expect(
      overlay.contains(screen.getByTestId("independent-guest-portal")),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Invoke takeOver" }));
    fireEvent.click(screen.getByRole("button", { name: "Invoke claim" }));
    fireEvent.click(screen.getByRole("button", { name: "Invoke resize" }));

    view.rerender(tree(JSON.stringify(["window-a", "native-frame"])));
    expect(
      screen.queryByRole("separator", { name: "Resize viewport width" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Release" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Invoke release" }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(takeOverTab).not.toHaveBeenCalled();
    expect(releaseTab).not.toHaveBeenCalled();
    expect(setViewport).not.toHaveBeenCalled();
    expect(reportViewport.mock.calls.filter(([input]) => input.claim)).toEqual(
      [],
    );
  });

  it("clears pending gestures, unmounts Take over and handles, and blocks mutations when canAct() is withdrawn live", async () => {
    pointerSnapshot.coarse = true;
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    const overlay = mountViewportGuestOverlay("reg-withdraw");

    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const takeOverTab = vi.fn();
    const releaseTab = vi.fn();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const sessionsFor = (fitOwnerId: string | null): BrowserSessionsState => ({
      ...sessionsState(
        setViewport,
        { ...fixedViewportState(), fitOwnerId },
        reportViewport,
        true,
      ),
      takeOverTab,
      releaseTab,
      items: [
        sessionInfo({
          sessionId: "session-1",
          hostId: "host-1",
          tabs: [tabInfo({ tabId: "tab-1", agentDriven: true })],
        }),
      ],
    });

    const first = createReadyTaskAdmission(true);
    expect(first.admission.presentation.ready).toBe(true);
    expect(first.admission.opening.canAct()).toBe(true);
    const view = render(
      <QueryClientProvider client={queryClient}>
        <TaskAdmissionProvider
          subscribe={first.subscribe}
          getSnapshot={() => first.admission.presentation}
        >
          <BrowserSessionsContext.Provider value={sessionsFor(null)}>
            <TaskLockedFrameProbe registrationId="reg-withdraw" />
          </BrowserSessionsContext.Provider>
        </TaskAdmissionProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("task-locked-state").textContent).toBe("false");
    expect(
      overlay.contains(screen.getByRole("button", { name: "Take over" })),
    ).toBe(true);
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskAdmissionProvider
          subscribe={first.subscribe}
          getSnapshot={() => first.admission.presentation}
        >
          <BrowserSessionsContext.Provider
            value={sessionsFor(JSON.stringify(["window-a", "native-frame"]))}
          >
            <TaskLockedFrameProbe registrationId="reg-withdraw" />
          </BrowserSessionsContext.Provider>
        </TaskAdmissionProvider>
      </QueryClientProvider>,
    );
    expect(
      screen.getByRole("separator", { name: "Resize viewport width" }),
    ).toBeTruthy();

    const content = screen.getByTestId("task-locked-frame-content");
    fireEvent.pointerDown(content, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerDown(content, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 100,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerMove(content, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 250,
      clientY: 100,
      button: 0,
      buttons: 1,
    });
    const scaleBeforeWithdrawal =
      screen.getByTestId("task-locked-scale").textContent;
    expect(scaleBeforeWithdrawal).toBe("1.5");
    reportViewport.mockClear();

    act(() => {
      first.session.emit(
        { kind: "closed", hasBinaryPayload: false, reason: "withdrawn" },
        null,
      );
    });

    expect(first.admission.opening.canAct()).toBe(false);
    expect(screen.getByTestId("task-locked-state").textContent).toBe("true");
    expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
    expect(
      overlay.contains(screen.getByTestId("independent-guest-portal")),
    ).toBe(true);

    fireEvent.pointerMove(content, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 300,
      clientY: 100,
      button: 0,
      buttons: 1,
    });
    expect(screen.getByTestId("task-locked-scale").textContent).toBe(
      scaleBeforeWithdrawal,
    );

    fireEvent.click(screen.getByRole("button", { name: "Invoke takeOver" }));
    fireEvent.click(screen.getByRole("button", { name: "Invoke claim" }));
    fireEvent.click(screen.getByRole("button", { name: "Invoke release" }));
    fireEvent.click(screen.getByRole("button", { name: "Invoke resize" }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      screen.queryByRole("separator", { name: "Resize viewport width" }),
    ).toBeNull();
    expect(
      overlay.contains(screen.getByTestId("independent-guest-portal")),
    ).toBe(true);

    expect(takeOverTab).not.toHaveBeenCalled();
    expect(releaseTab).not.toHaveBeenCalled();
    expect(setViewport).not.toHaveBeenCalled();
    expect(reportViewport.mock.calls.filter(([input]) => input.claim)).toEqual(
      [],
    );
  });
});
