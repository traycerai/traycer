import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  useLayoutEffect,
  useRef,
  type ReactElement,
  type RefObject,
} from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
  type Mock,
} from "vitest";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import { setNativeKeyboardSnapshot } from "@/lib/native-keyboard";
import { readVirtualKeyboardInset } from "@/hooks/ui/use-virtual-keyboard-inset";
import { BrowserViewportToolbar } from "../browser-viewport-toolbar";
import { BrowserViewportHandles } from "../browser-viewport-handles";
import { BrowserViewportFrame } from "../browser-viewport-frame";
import type { KeyboardBandPan } from "@/lib/browser-view/sessions/screencast-controller";
import {
  armViaGesture,
  mountController,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  BrowserTileToolbar,
  BrowserTileToolbarCompact,
} from "@/components/epic-canvas/renderers/browser-tile-toolbar";
import type {
  TileChromeCapabilities,
  TileController,
} from "@/components/epic-canvas/renderers/tile-controller";
import {
  readBrowserGuestViewport,
  startPersistentBrowserGuestHost,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { useTileFindStore } from "@/stores/tile-find";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import {
  PaneSurfaceActivityContext,
  type PaneSurfaceActivity,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  useBrowserViewport,
  type BrowserViewportController,
} from "../use-browser-viewport";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

/** `null` is a phone or a web page. */
const desktopWindowId = vi.hoisted((): { value: string | null } => ({
  value: "window-a",
}));
const coordinatorSnapshot = vi.hoisted(() => ({
  value: null as BrowserSessionsState | null,
}));
const pointerSnapshot = vi.hoisted(() => ({ coarse: false }));

const viewportResizeObservers: ControllableViewportResizeObserver[] = [];

class ControllableViewportResizeObserver implements ResizeObserver {
  readonly callback: ResizeObserverCallback;
  private target: Element | null = null;
  private observing = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    viewportResizeObservers.push(this);
  }

  observe(target: Element): void {
    this.target = target;
    this.observing = true;
  }

  unobserve(): void {}

  disconnect(): void {
    this.observing = false;
  }

  trigger(): void {
    if (this.target === null) throw new Error("viewport target is not mounted");
    if (this.observing) this.callback([], this);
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

/** The window's rotation signal, for a runtime without `screen.orientation`. */
function rotatePhone(): void {
  window.dispatchEvent(new Event("orientationchange"));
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
  isCoarsePointer: () => pointerSnapshot.coarse,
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

/** The tab is one an agent is acting on, so another viewer's hold keeps the agent's size. */
function agentDrivenSessions(
  sessions: BrowserSessionsState,
): BrowserSessionsState {
  return {
    ...sessions,
    items: [
      sessionInfo({
        sessionId: "session-1",
        hostId: "host-1",
        tabs: [tabInfo({ tabId: "tab-1", agentDriven: true })],
      }),
    ],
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
      <button
        type="button"
        onClick={(event) => controller?.open?.(event.currentTarget)}
      >
        Open size controls
      </button>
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
      <button
        type="button"
        onClick={(event) => controller.open?.(event.currentTarget)}
      >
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
        <button
          type="button"
          onClick={(event) => controller.open?.(event.currentTarget)}
        >
          Open size controls
        </button>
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
    <>
      <button
        type="button"
        onClick={(event) => controller.open?.(event.currentTarget)}
      >
        Open size controls
      </button>
      <div
        data-testid="viewport-scroll"
        ref={scrollRef}
        onFocusCapture={onInteraction}
        onPointerDownCapture={onInteraction}
      >
        <div data-testid="measurement-area" ref={areaRef} />
        <BrowserViewportToolbar controller={controller} />
      </div>
    </>
  );
}

interface FieldRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function NativeFrameProbe(input: {
  readonly focusRect: FieldRect | null;
  readonly caretRect: FieldRect | null;
  readonly focusTarget: string | null;
  readonly keyboardPanRef: RefObject<KeyboardBandPan | null> | null;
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
        controlsDisabled={false}
        viewport={viewport}
        surfaceRef={null}
        focusRect={input.focusRect}
        caretRect={input.caretRect}
        focusTarget={input.focusTarget}
        keyboardPanRef={input.keyboardPanRef}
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

const KEYBOARD_BAND_PX = 200;
/** What the keyboard-covered box can scroll: its content past its 600 px height. */
const BOX_ROOM_PX = 80;

/**
 * A native frame on a phone whose keyboard is up, beside a controller that
 * shares the frame's pan, as the tile wires them. The box is 600 px tall with
 * `room` to scroll; its frame follows the box's scroll as in a browser.
 */
function keyboardUpFrame(initial: {
  readonly focusRect: FieldRect | null;
  readonly caretRect: FieldRect | null;
  readonly focusTarget: string | null;
  readonly room: number;
}) {
  return mountKeyboardUpFrame(initial, false);
}

function mountKeyboardUpFrame(
  initial: {
    readonly focusRect: FieldRect | null;
    readonly caretRect: FieldRect | null;
    readonly focusTarget: string | null;
    readonly room: number;
  },
  nativeTouch: boolean,
): {
  readonly scroll: HTMLDivElement;
  readonly mounted: MountedController;
  readonly show: (
    focusRect: FieldRect | null,
    caretRect: FieldRect | null,
    focusTarget: string | null,
  ) => void;
} {
  setNativeKeyboardSnapshot({ open: false, transitioning: false }, 0);
  vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  const mounted = scrollableController(nativeTouch);
  const queryClient = new QueryClient();
  const tree = (
    focusRect: FieldRect | null,
    caretRect: FieldRect | null,
    focusTarget: string | null,
  ) => (
    <QueryClientProvider client={queryClient}>
      <BrowserSessionsContext.Provider
        value={sessionsState(
          vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
          fixedViewportState(),
          () => undefined,
          true,
        )}
      >
        <NativeFrameProbe
          focusRect={focusRect}
          caretRect={caretRect}
          focusTarget={focusTarget}
          keyboardPanRef={mounted.keyboardPanRef}
        />
      </BrowserSessionsContext.Provider>
    </QueryClientProvider>
  );
  const view = render(
    tree(initial.focusRect, initial.caretRect, initial.focusTarget),
  );
  const root = screen.getByTestId("native-frame-root");
  const scroll = root.querySelector(".overflow-auto");
  const frame = screen.getByTestId("native-frame-content").parentElement;
  if (!(scroll instanceof HTMLDivElement) || !(frame instanceof HTMLDivElement))
    throw new Error("expected native viewport frame elements");
  Object.defineProperty(scroll, "scrollHeight", {
    configurable: true,
    value: 600 + initial.room,
  });
  vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 400),
  );
  vi.spyOn(frame, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, -scroll.scrollTop, 390, 844),
  );
  return {
    scroll,
    mounted,
    show: (focusRect, caretRect, focusTarget) =>
      view.rerender(tree(focusRect, caretRect, focusTarget)),
  };
}

/** A controller on a painted video tab, armed, on translated or native touch. */
function scrollableController(nativeTouch: boolean): MountedController {
  const mounted = mountController({
    readHostIsMac: () => null,
    readNativeTouch: () => nativeTouch,
  });
  mounted.setVideoPainting(true);
  mounted.controller.setCaptureMode("video");
  mounted.controller.noteViewportEpoch(4);
  armViaGesture(mounted, 1);
  return mounted;
}

function raiseKeyboard(): void {
  act(() =>
    setNativeKeyboardSnapshot(
      { open: true, transitioning: false },
      KEYBOARD_BAND_PX,
    ),
  );
}

/** A finger down at `from`, then one move to each of `stops`, then up where it ended. */
function dragFingerThrough(
  overlay: HTMLElement,
  from: number,
  stops: readonly number[],
): void {
  const finger = {
    pointerId: 3,
    pointerType: "touch",
    isPrimary: true,
    clientX: 200,
    detail: 0,
  };
  fireEvent.pointerDown(overlay, {
    ...finger,
    clientY: from,
    button: 0,
    buttons: 1,
  });
  for (const clientY of stops)
    fireEvent.pointerMove(overlay, {
      ...finger,
      clientY,
      button: 0,
      buttons: 1,
    });
  fireEvent.pointerUp(overlay, {
    ...finger,
    clientY: stops[stops.length - 1] ?? from,
    button: 0,
    buttons: 0,
  });
}

function wheelDeltas(mounted: MountedController): number[] {
  return mounted.sent.flatMap((frame) =>
    frame.kind === "pointer" && frame.type === "wheel" ? [frame.deltaY] : [],
  );
}

const sumOf = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

/** The box keeps whole pixels, as WebKit does: a write rounds. */
function keepWholePixels(scroll: HTMLElement): void {
  let top = 0;
  Object.defineProperty(scroll, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = Math.round(value);
    },
  });
}

afterEach(() => {
  cleanup();
  desktopWindowId.value = "window-a";
  Reflect.deleteProperty(navigator, "virtualKeyboard");
  Reflect.deleteProperty(window, "visualViewport");
  Reflect.deleteProperty(window.screen, "orientation");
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

/** A phone or desktop pane whose size a test sets, then announces with `triggerLastViewportResize`. */
function stubMutablePane(
  width: number,
  height: number,
): {
  width: number;
  height: number;
} {
  const size = { width, height };
  vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => size.width,
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    () => size.height,
  );
  return size;
}

function renderMeasured(
  instanceId: string,
  reportViewport: BrowserSessionsState["reportViewport"],
  touch: boolean,
): void {
  render(
    measuredViewportTree(
      new QueryClient(),
      sessionsState(
        vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
        { ...viewportState(), touch },
        reportViewport,
        true,
      ),
      {
        activity: { visible: true, focused: false },
        probe: { instanceId, pageZoom: 1, registrationId: null, visible: true },
      },
    ),
  );
}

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

    // A split-view or pane resize changes the width without a rotation: the
    // phone keeps the size it reported.
    width = 700;
    height = 600;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    width = 640;
    height = 520;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);

    // A rotation reports the pane's size once it has settled, whichever of the
    // signal and the resize arrives first.
    width = 700;
    height = 600;
    rotatePhone();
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
      geometry: { width: 700, height: 600, touch: true },
    });

    // Returning to a width seen before uses the pane's current height, not the
    // height reported for that width earlier.
    width = 640;
    height = 520;
    act(() => triggerLastViewportResize());
    rotatePhone();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(reportViewport).toHaveBeenCalledTimes(3);
    expect(reportViewport.mock.calls[2]?.[0].geometry).toMatchObject({
      width: 640,
      height: 520,
      touch: true,
    });
  });

  it("follows screen.orientation changes when the runtime has it", async () => {
    vi.useFakeTimers();
    pointerSnapshot.coarse = true;
    const orientation = new EventTarget();
    Object.defineProperty(window.screen, "orientation", {
      configurable: true,
      value: orientation,
    });
    const pane = stubMutablePane(640, 800);
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    renderMeasured("screen-orientation", reportViewport, true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);

    pane.width = 800;
    pane.height = 640;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);

    act(() => {
      orientation.dispatchEvent(new Event("change"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    expect(reportViewport.mock.calls[1]?.[0].geometry).toMatchObject({
      width: 800,
      height: 640,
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

  it("holds a fine-pointer report while a splitter is captured and sends the final size on release", async () => {
    vi.useFakeTimers();
    const pane = stubMutablePane(640, 480);
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    renderMeasured("splitter-size", reportViewport, false);
    expect(reportViewport).toHaveBeenCalledTimes(1);

    const splitter = document.createElement("div");
    splitter.setAttribute("role", "separator");
    document.body.append(splitter);
    act(() => {
      splitter.dispatchEvent(
        new PointerEvent("gotpointercapture", { bubbles: true, pointerId: 9 }),
      );
    });
    pane.width = 700;
    pane.height = 520;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    pane.width = 760;
    pane.height = 540;
    act(() => triggerLastViewportResize());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);

    act(() => {
      splitter.dispatchEvent(
        new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 9 }),
      );
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    expect(reportViewport.mock.calls[1]?.[0]).toMatchObject({
      claim: false,
      geometry: { width: 760, height: 540, touch: false },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(reportViewport).toHaveBeenCalledTimes(2);
    splitter.remove();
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

  it("reports a native rotation once while the keyboard stays open, and no keyboard or width change alone", async () => {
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
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    rotatePhone();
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

    // A stable open keyboard may rotate without another plugin event; the
    // rotation still reports once, after the pane finishes sizing.
    width = 760;
    height = 520;
    rotatePhone();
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

  it("reports a keyboard-closed native rotation once after its initial report", async () => {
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
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    rotatePhone();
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

  it("reports a web rotation without waiting for an editable field to blur, and ignores a width change alone", async () => {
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
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(reportViewport).toHaveBeenCalledTimes(1);
    rotatePhone();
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

  // The website's shell gives the covered strip up, so there the remote page
  // keeps the height the keyboard took from the tile.
  it.each([
    { web: false, settledHeight: 390 },
    { web: true, settledHeight: 800 },
  ])(
    "coalesces a phone web rotation and keyboard height stagger into its settled shape (website: $web)",
    async ({ web, settledHeight }) => {
      setWebApp(web);
      onTestFinished(() => setWebApp(false));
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
      rotatePhone();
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
        height: settledHeight,
        touch: true,
      });
      act(() => editableField.blur());
    },
  );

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

  it("drops a closed draft and reopens with the latest agent dimensions", () => {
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
    const editorWidth = (): HTMLInputElement | null =>
      screen.queryByRole<HTMLInputElement>("spinbutton", {
        name: "Viewport width",
      });
    expect(editorWidth()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open size controls" }));
    const width = screen.getByRole<HTMLInputElement>("spinbutton", {
      name: "Viewport width",
    });
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "640" } });
    expect(width.value).toBe("640");

    fireEvent.click(
      screen.getByRole("button", { name: "Close size controls" }),
    );
    expect(editorWidth()).toBeNull();

    view.rerender(toolbarProbeTree(queryClient, setViewport, fitUpdate));
    view.rerender(toolbarProbeTree(queryClient, setViewport, fixedUpdate));
    expect(editorWidth()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open size controls" }));
    expect(editorWidth()?.value).toBe("412");
    expect(
      screen.getByRole<HTMLInputElement>("spinbutton", {
        name: "Viewport height",
      }).value,
    ).toBe("915");
    expect(screen.getByTestId("toolbar-size").textContent).toBe("412x915");
    expect(setViewport).not.toHaveBeenCalled();
  });

  it("keeps an open editor open through an agent's size changes, in both directions", () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const queryClient = new QueryClient();
    const agentFit = {
      ...viewportState(),
      revision: 2,
      source: "agent",
    } satisfies BrowserViewportState;
    const agentFixed = {
      ...agentFit,
      intent: { mode: "fixed", width: 412, height: 915 },
      applied: { width: 412, height: 915, dpr: 1 },
      revision: 3,
    } satisfies BrowserViewportState;
    const view = render(
      toolbarProbeTree(queryClient, setViewport, viewportState()),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open size controls" }));

    for (const update of [agentFixed, agentFit]) {
      view.rerender(toolbarProbeTree(queryClient, setViewport, update));
      expect(
        screen.getByRole("button", { name: "Close size controls" }),
      ).toBeTruthy();
    }
    expect(setViewport).not.toHaveBeenCalled();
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

    fireEvent.click(screen.getByRole("button", { name: "Open size controls" }));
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

  it("leaves a fixed size's editor shut until asked, and closing it keeps Fixed and sends nothing", () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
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
          <PreviewScaleProbe />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );
    const expanded = (): string | null =>
      screen.getByTestId("preview-expanded").textContent;
    expect(expanded()).toBe("collapsed");
    expect(
      screen.queryByRole("spinbutton", { name: "Viewport width" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open size controls" }));
    expect(expanded()).toBe("expanded");
    expect(
      screen.getByRole("spinbutton", { name: "Viewport width" }),
    ).toBeTruthy();
    reportViewport.mockClear();

    fireEvent.click(
      screen.getByRole("button", { name: "Close size controls" }),
    );

    expect(expanded()).toBe("collapsed");
    expect(
      screen.queryByRole("spinbutton", { name: "Viewport width" }),
    ).toBeNull();
    expect(screen.getByTestId("guest-size").textContent).toBe("390x844");
    expect(setViewport).not.toHaveBeenCalled();
    expect(reportViewport).not.toHaveBeenCalled();
  });

  it("keeps viewport controls local while another viewer holds an agent's tab", () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider
          value={agentDrivenSessions(
            sessionsState(
              setViewport,
              { ...fixedViewportState(), fitOwnerId: "another-viewer" },
              () => undefined,
              true,
            ),
          )}
        >
          <PreviewScaleProbe />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open size controls" }));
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

  it("applies a size picked on a person's own tab held by another viewer, and claims it", async () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserSessionsContext.Provider
          value={sessionsState(
            setViewport,
            { ...fixedViewportState(), fitOwnerId: "another-viewer" },
            reportViewport,
            true,
          )}
        >
          <PreviewScaleProbe />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>,
    );
    reportViewport.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "Open size controls" }));
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Viewport dimensions" }),
      { button: 0 },
    );
    const desktopPreset = screen.getByRole("menuitem", { name: /Desktop/ });
    expect(desktopPreset.hasAttribute("data-disabled")).toBe(false);
    fireEvent.click(desktopPreset);

    await waitFor(() => {
      expect(setViewport).toHaveBeenCalledWith(
        "session-1",
        "tab-1",
        expect.objectContaining({ mode: "fixed" }),
      );
    });
    await waitFor(() => {
      expect(reportViewport).toHaveBeenCalledWith(
        expect.objectContaining({ claim: true }),
      );
    });
  });

  it("drops the preview scale of a viewer the agent's size holds when another viewer takes the tab at the same size", () => {
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
      Promise.resolve(),
    );
    const queryClient = new QueryClient();
    const heldBy = (fitOwnerId: string) =>
      agentDrivenSessions(
        sessionsState(
          setViewport,
          { ...fixedViewportState(), fitOwnerId },
          () => undefined,
          true,
        ),
      );
    const tree = (fitOwnerId: string): ReactElement => (
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider value={heldBy(fitOwnerId)}>
          <PreviewScaleProbe />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>
    );
    const view = render(tree("desktop-a"));
    fireEvent.click(screen.getByRole("button", { name: "Open size controls" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Set 150% preview scale" }),
    );
    expect(screen.getByTestId("preview-scale-setting").textContent).toBe("1.5");

    view.rerender(tree("desktop-a"));
    expect(screen.getByTestId("preview-scale-setting").textContent).toBe("1.5");
    view.rerender(tree("desktop-b"));
    expect(screen.getByTestId("preview-scale-setting").textContent).toBe(
      "auto",
    );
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
          value={agentDrivenSessions(
            sessionsState(
              setViewport,
              fixedViewportState(),
              reportViewport,
              true,
            ),
          )}
        >
          <NativeFrameProbe
            focusRect={null}
            caretRect={null}
            focusTarget={null}
            keyboardPanRef={null}
          />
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
              caretRect={null}
              focusTarget={null}
              keyboardPanRef={null}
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

  it("claims on a phone at once with its measured size, before the passive settle", () => {
    vi.useFakeTimers();
    pointerSnapshot.coarse = true;
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    render(
      measuredViewportTree(
        new QueryClient(),
        sessionsState(
          vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
          { ...viewportState(), fitOwnerId: "another-viewer" },
          reportViewport,
          true,
        ),
        {
          activity: { visible: true, focused: false },
          probe: {
            instanceId: "immediate-claim",
            pageZoom: 1,
            registrationId: null,
            visible: true,
          },
        },
      ),
    );
    expect(reportViewport).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Claim measured viewport" }),
    );

    expect(reportViewport.mock.calls.map(([report]) => report)).toMatchObject([
      { claim: true, geometry: { width: 640, height: 480, touch: true } },
    ]);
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
          <NativeFrameProbe
            focusRect={focusRect}
            caretRect={null}
            focusTarget={null}
            keyboardPanRef={null}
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

  it("pans the box under the keyboard first and sends only what it could not take as a wheel", () => {
    const { scroll, mounted } = keyboardUpFrame({
      focusRect: null,
      caretRect: null,
      focusTarget: null,
      room: BOX_ROOM_PX,
    });
    raiseKeyboard();

    dragFingerThrough(mounted.overlay, 400, [280]);

    expect(scroll.scrollTop).toBe(BOX_ROOM_PX);
    expect(wheelDeltas(mounted)).toEqual([120 - BOX_ROOM_PX]);
  });

  it("clamps the box at its top and sends the rest of a drag down to the page", () => {
    const { scroll, mounted } = keyboardUpFrame({
      focusRect: null,
      caretRect: null,
      focusTarget: null,
      room: BOX_ROOM_PX,
    });
    raiseKeyboard();
    scroll.scrollTop = 30;

    dragFingerThrough(mounted.overlay, 400, [450]);

    expect(scroll.scrollTop).toBe(0);
    expect(wheelDeltas(mounted)).toEqual([-20]);
  });

  it("sends the whole drag as a wheel and leaves the box alone while no keyboard is up", () => {
    const { scroll, mounted } = keyboardUpFrame({
      focusRect: null,
      caretRect: null,
      focusTarget: null,
      room: BOX_ROOM_PX,
    });
    scroll.scrollTop = 20;

    dragFingerThrough(mounted.overlay, 400, [280]);

    expect(scroll.scrollTop).toBe(20);
    expect(wheelDeltas(mounted)).toEqual([120]);
  });

  it("keeps small moves in the band, though the box holds whole pixels", () => {
    const { scroll, mounted } = keyboardUpFrame({
      focusRect: null,
      caretRect: null,
      focusTarget: null,
      room: 336,
    });
    keepWholePixels(scroll);
    scroll.scrollTop = 200;
    raiseKeyboard();

    // Past the slop in one move, then twenty moves of a third of a pixel.
    const small = Array.from(
      { length: 20 },
      (_, index) => 108 - (index + 1) / 3,
    );
    dragFingerThrough(mounted.overlay, 120, [108, ...small]);

    expect(scroll.scrollTop).toBe(Math.round(200 + 12 + 20 / 3));
    expect(wheelDeltas(mounted)).toEqual([]);
  });

  it("gives the page the exact remainder once the band is at its end", () => {
    const { scroll, mounted } = keyboardUpFrame({
      focusRect: null,
      caretRect: null,
      focusTarget: null,
      room: BOX_ROOM_PX,
    });
    raiseKeyboard();

    dragFingerThrough(mounted.overlay, 400, [354.5, 309, 263.5]);

    expect(scroll.scrollTop).toBe(BOX_ROOM_PX);
    expect(sumOf(wheelDeltas(mounted))).toBeCloseTo(136.5 - BOX_ROOM_PX, 6);
  });

  it("leaves the box where the drag put it when the page scrolls under the focused field", () => {
    const field = { x: 10, y: 600, width: 30, height: 50 };
    const { scroll, mounted, show } = keyboardUpFrame({
      focusRect: field,
      caretRect: null,
      focusTarget: "field-1",
      room: 600,
    });
    raiseKeyboard();
    expect(scroll.scrollTop).toBeGreaterThan(0);
    const panned = scroll.scrollTop;

    // The drag takes the box to its top and scrolls the page up with what is
    // left; the reader republishes the field lower on the page.
    dragFingerThrough(mounted.overlay, 100, [100 + panned + 134]);
    show({ ...field, y: field.y + 134 }, null, "field-1");

    expect(scroll.scrollTop).toBe(0);
    expect(wheelDeltas(mounted)).toEqual([-134]);
  });

  it("pans another field into view when it takes focus", () => {
    const { scroll, show } = keyboardUpFrame({
      focusRect: { x: 10, y: 100, width: 30, height: 50 },
      caretRect: null,
      focusTarget: "field-1",
      room: 600,
    });
    raiseKeyboard();
    expect(scroll.scrollTop).toBe(0);

    show({ x: 10, y: 600, width: 30, height: 50 }, null, "field-2");

    expect(scroll.scrollTop).toBeGreaterThan(0);
  });

  it("pans to the caret when it moves a whole line lower in a tall field", () => {
    const field = { x: 10, y: 100, width: 30, height: 700 };
    const { scroll, show } = keyboardUpFrame({
      focusRect: field,
      caretRect: { x: 12, y: 150, width: 2, height: 20 },
      focusTarget: "field-1",
      room: 600,
    });
    raiseKeyboard();
    expect(scroll.scrollTop).toBe(0);

    show(field, { x: 12, y: 750, width: 2, height: 20 }, "field-1");

    expect(scroll.scrollTop).toBeGreaterThan(0);
  });

  it("does not pan again when the caret line wobbles by less than a pixel as the page scrolls", () => {
    const { scroll, show } = keyboardUpFrame({
      focusRect: { x: 10, y: 600, width: 30, height: 50 },
      caretRect: { x: 12, y: 610, width: 2, height: 20 },
      focusTarget: "field-1",
      room: 600,
    });
    raiseKeyboard();
    const panned = scroll.scrollTop;
    expect(panned).toBeGreaterThan(0);

    // The page scrolls under the field, 26 px in all, a step at a time. The
    // reader places the caret and the field from one moving top, so their
    // distance wobbles in its last bits.
    for (let step = 1; step <= 20; step += 1) {
      const moved = 1.3 * step;
      show(
        { x: 10, y: 600 + moved, width: 30, height: 50 },
        { x: 12, y: 610 + moved + (step % 2) * 1e-9, width: 2, height: 20 },
        "field-1",
      );
    }

    expect(scroll.scrollTop).toBe(panned);
  });

  it("carries a flick's glide from the band into the page", () => {
    const { scroll, mounted } = keyboardUpFrame({
      focusRect: null,
      caretRect: null,
      focusTarget: null,
      room: BOX_ROOM_PX,
    });
    raiseKeyboard();
    const reference = scrollableController(false);
    vi.useFakeTimers({
      toFake: [
        "Date",
        "performance",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "setTimeout",
        "clearTimeout",
      ],
    });

    const flick = (overlay: HTMLElement, onGlideTick: () => void): void => {
      const finger = {
        pointerId: 3,
        pointerType: "touch",
        isPrimary: true,
        clientX: 200,
        detail: 0,
      };
      fireEvent.pointerDown(overlay, {
        ...finger,
        clientY: 400,
        button: 0,
        buttons: 1,
      });
      for (let step = 1; step <= 4; step += 1) {
        vi.advanceTimersByTime(16);
        fireEvent.pointerMove(overlay, {
          ...finger,
          clientY: 400 - 10 * step,
          button: 0,
          buttons: 1,
        });
      }
      vi.advanceTimersByTime(8);
      fireEvent.pointerUp(overlay, {
        ...finger,
        clientY: 360,
        button: 0,
        buttons: 0,
      });
      for (let tick = 0; tick < 300; tick += 1) {
        vi.advanceTimersByTime(16);
        onGlideTick();
      }
    };
    let boxAtFirstGlideWheel: number | null = null;
    flick(mounted.overlay, () => {
      if (boxAtFirstGlideWheel === null && wheelDeltas(mounted).length > 0)
        boxAtFirstGlideWheel = scroll.scrollTop;
    });
    flick(reference.overlay, () => undefined);

    // The band took its room, and the page got what the glide had left: the
    // two together are what the glide gives a page with no keyboard.
    expect(boxAtFirstGlideWheel).toBe(BOX_ROOM_PX);
    expect(scroll.scrollTop).toBe(BOX_ROOM_PX);
    expect(sumOf(wheelDeltas(reference))).toBeGreaterThan(BOX_ROOM_PX);
    // The two glides are not tick for tick the same, so they agree
    // to within a pixel.
    expect(
      Math.abs(
        scroll.scrollTop +
          sumOf(wheelDeltas(mounted)) -
          sumOf(wheelDeltas(reference)),
      ),
    ).toBeLessThan(1);
  });

  it("pans the keyboard band on a native touch drag and cancels on lift so the page is not clicked", () => {
    const { scroll, mounted } = mountKeyboardUpFrame(
      {
        focusRect: null,
        caretRect: null,
        focusTarget: null,
        room: BOX_ROOM_PX,
      },
      true,
    );
    raiseKeyboard();
    mounted.sent.length = 0;

    // 60 px upward drag fits entirely inside BOX_ROOM_PX (80 px).
    dragFingerThrough(mounted.overlay, 400, [370, 340]);

    expect(scroll.scrollTop).toBe(60);
    const types = mounted.sent.flatMap((frame) =>
      frame.kind === "pointer" ? [frame.type] : [],
    );
    expect(types).toEqual(["touchStart", "touchCancel"]);
  });

  it("exhausts the keyboard band on a native touch drag and sends native moves and end for the remainder", () => {
    const { scroll, mounted } = mountKeyboardUpFrame(
      {
        focusRect: null,
        caretRect: null,
        focusTarget: null,
        room: BOX_ROOM_PX,
      },
      true,
    );
    raiseKeyboard();
    mounted.sent.length = 0;

    // 180 px upward drag: first 50 px stay inside BOX_ROOM_PX (80 px), then 130 px exhaust the band and move on the page.
    dragFingerThrough(mounted.overlay, 400, [350, 290, 220]);

    expect(scroll.scrollTop).toBe(BOX_ROOM_PX);
    const types = mounted.sent.flatMap((frame) =>
      frame.kind === "pointer" ? [frame.type] : [],
    );
    expect(types).toEqual(["touchStart", "touchMove", "touchMove", "touchEnd"]);
  });

  it("leaves the keyboard band alone for a native tap and for a two-finger pinch", () => {
    const { scroll, mounted } = mountKeyboardUpFrame(
      {
        focusRect: null,
        caretRect: null,
        focusTarget: null,
        room: BOX_ROOM_PX,
      },
      true,
    );
    raiseKeyboard();
    mounted.sent.length = 0;

    // Tap inside slop (< 8 px): must not pan and must send touchEnd.
    dragFingerThrough(mounted.overlay, 400, [398]);
    expect(scroll.scrollTop).toBe(0);
    expect(
      mounted.sent.flatMap((frame) =>
        frame.kind === "pointer" ? [frame.type] : [],
      ),
    ).toEqual(["touchStart", "touchMove", "touchEnd"]);

    // Two-finger pinch: must not pan the keyboard band.
    mounted.sent.length = 0;
    fireEvent.pointerDown(mounted.overlay, {
      pointerId: 10,
      pointerType: "touch",
      isPrimary: true,
      clientX: 160,
      clientY: 400,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerDown(mounted.overlay, {
      pointerId: 11,
      pointerType: "touch",
      isPrimary: false,
      clientX: 240,
      clientY: 400,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerMove(mounted.overlay, {
      pointerId: 10,
      pointerType: "touch",
      isPrimary: true,
      clientX: 100,
      clientY: 320,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerUp(mounted.overlay, {
      pointerId: 10,
      pointerType: "touch",
      isPrimary: true,
      clientX: 100,
      clientY: 320,
      button: 0,
      buttons: 0,
    });
    fireEvent.pointerUp(mounted.overlay, {
      pointerId: 11,
      pointerType: "touch",
      isPrimary: false,
      clientX: 240,
      clientY: 400,
      button: 0,
      buttons: 0,
    });
    expect(scroll.scrollTop).toBe(0);
    expect(
      mounted.sent.flatMap((frame) =>
        frame.kind === "pointer" ? [frame.type] : [],
      ),
    ).toEqual([
      "touchStart",
      "touchStart",
      "touchMove",
      "touchEnd",
      "touchEnd",
    ]);
  });

  it("ends each finger with its own touchEnd when a second finger joins a drag the keyboard band absorbed", () => {
    const { scroll, mounted } = mountKeyboardUpFrame(
      {
        focusRect: null,
        caretRect: null,
        focusTarget: null,
        room: BOX_ROOM_PX,
      },
      true,
    );
    raiseKeyboard();
    mounted.sent.length = 0;
    const first = { pointerId: 3, pointerType: "touch", isPrimary: true };
    const second = { pointerId: 4, pointerType: "touch", isPrimary: false };

    fireEvent.pointerDown(mounted.overlay, {
      ...first,
      clientX: 200,
      clientY: 400,
      button: 0,
      buttons: 1,
    });
    for (const clientY of [370, 340])
      fireEvent.pointerMove(mounted.overlay, {
        ...first,
        clientX: 200,
        clientY,
        button: 0,
        buttons: 1,
      });
    expect(scroll.scrollTop).toBe(60);
    fireEvent.pointerDown(mounted.overlay, {
      ...second,
      clientX: 240,
      clientY: 400,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerUp(mounted.overlay, {
      ...first,
      clientX: 200,
      clientY: 340,
      button: 0,
      buttons: 0,
    });
    const afterFirstLift = mounted.sent.flatMap((frame) =>
      frame.kind === "pointer" ? [[frame.type, frame.touchId] as const] : [],
    );
    fireEvent.pointerUp(mounted.overlay, {
      ...second,
      clientX: 240,
      clientY: 400,
      button: 0,
      buttons: 0,
    });
    const touches = mounted.sent.flatMap((frame) =>
      frame.kind === "pointer" ? [[frame.type, frame.touchId] as const] : [],
    );

    const firstId = touches[0]?.[1];
    const secondId = touches[1]?.[1];
    expect([firstId, secondId]).toEqual([
      expect.any(Number),
      expect.any(Number),
    ]);
    expect(firstId).not.toBe(secondId);
    expect(afterFirstLift).toEqual([
      ["touchStart", firstId],
      ["touchStart", secondId],
      ["touchEnd", firstId],
    ]);
    expect(touches).toEqual([...afterFirstLift, ["touchEnd", secondId]]);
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

    expect(screen.getByTestId("preview-expanded").textContent).toBe(
      "collapsed",
    );
    fireEvent.click(screen.getByRole("button", { name: "Open size controls" }));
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
        "expanded",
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
    fireEvent.click(screen.getByRole("button", { name: "Open size controls" }));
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
});

describe("useBrowserViewport opening a tab on a device", () => {
  const FIT = { width: 640, height: 480 };

  function openedTree(input: {
    readonly focused: boolean;
    readonly reportViewport: BrowserSessionsState["reportViewport"];
    readonly connectionGeneration: number;
    readonly queryClient: QueryClient;
  }): ReactElement {
    return measuredViewportTree(
      input.queryClient,
      {
        ...sessionsState(
          vi.fn<BrowserSessionsState["setViewport"]>(() => Promise.resolve()),
          { ...viewportState(), fitOwnerId: "another-viewer" },
          input.reportViewport,
          true,
        ),
        connectionGeneration: input.connectionGeneration,
      },
      {
        activity: { visible: true, focused: input.focused },
        probe: {
          instanceId: "opened-here",
          pageZoom: 1,
          registrationId: "registration-opened-here",
          visible: true,
        },
      },
    );
  }

  beforeEach(() => {
    stubMutablePane(FIT.width, FIT.height);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  it.each([true, false])(
    "fits a focused open immediately (touch %s)",
    async (touch) => {
      vi.useFakeTimers();
      pointerSnapshot.coarse = touch;
      const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
      render(
        openedTree({
          focused: true,
          reportViewport,
          connectionGeneration: 1,
          queryClient: new QueryClient(),
        }),
      );

      expect(reportViewport.mock.calls[0]?.[0]).toMatchObject({
        claim: true,
        geometry: { ...FIT, touch },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(reportViewport.mock.calls.slice(1)).toEqual([]);
    },
  );

  it("measures without claiming for a background mount, a window or phone return, and a reconnect", () => {
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const queryClient = new QueryClient();
    const tree = (focused: boolean, connectionGeneration: number) =>
      openedTree({
        focused,
        reportViewport,
        connectionGeneration,
        queryClient,
      });
    const view = render(tree(false, 1));
    expect(reportViewport.mock.calls[0]?.[0]).toMatchObject({
      claim: false,
      geometry: FIT,
    });

    const visibility = vi.spyOn(Document.prototype, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new FocusEvent("focusout"));
    window.dispatchEvent(new FocusEvent("focusin"));
    reportViewport.mockClear();
    view.rerender(tree(true, 1));
    expect(reportViewport.mock.calls.filter(([r]) => r.claim)).toEqual([]);

    reportViewport.mockClear();
    view.rerender(tree(true, 2));
    act(() => triggerLastViewportResize());
    expect(reportViewport.mock.calls.map(([report]) => report)).toMatchObject([
      { claim: false, geometry: FIT },
    ]);
  });

  it.each([
    {
      change: "turned while it was away",
      size: { width: 800, height: 400 },
      after: [FIT, { width: 800, height: 400 }],
    },
    {
      change: "given another height only",
      size: { width: FIT.width, height: 400 },
      after: [FIT],
    },
  ])(
    "reports a phone pane $change after a reconnect, never claiming",
    async ({ size, after }) => {
      vi.useFakeTimers();
      pointerSnapshot.coarse = true;
      const pane = stubMutablePane(FIT.width, FIT.height);
      const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
      const queryClient = new QueryClient();
      const tree = (connectionGeneration: number) =>
        openedTree({
          focused: false,
          reportViewport,
          connectionGeneration,
          queryClient,
        });
      const settle = () => act(() => vi.advanceTimersByTimeAsync(1_000));
      const view = render(tree(1));
      await settle();
      reportViewport.mockClear();

      Object.assign(pane, size);
      view.rerender(tree(2));
      // The last shape goes out at once; a new one waits to settle.
      expect(reportViewport.mock.calls.map(([report]) => report)).toMatchObject(
        [{ claim: false, geometry: FIT }],
      );
      await settle();

      expect(reportViewport.mock.calls.map(([report]) => report)).toMatchObject(
        after.map((geometry) => ({ claim: false, geometry })),
      );
    },
  );
});

describe("useBrowserViewport tile chrome never resizes the page", () => {
  const FULL = { width: 373, height: 632 };
  const ROW = 38;
  const ALERT = 20;
  const NOTICE = 23;
  const PADDING = 48;
  const FIND_NODE = {
    instanceId: "find-tile",
    id: "tab-1",
    type: "browser-session",
  } as const;
  const VIEWER = JSON.stringify(["window-a", "chrome-tile"]);
  const LOCAL = {
    tabId: "tab-1",
    agentDriven: false,
    sharedInput: false,
    notice: false,
    native: true,
    focused: true,
    visible: true,
    disabled: false,
    /** The tile's page is a registered window guest, which the host can ask. */
    guest: false,
  };
  const GUEST_REGISTRATION = "chrome-guest";
  const CHROME_CAPABILITIES: TileChromeCapabilities = {
    navigate: false,
    back: false,
    forward: false,
    reload: false,
    stop: false,
    zoom: true,
    devtools: false,
    find: false,
    siteInfo: false,
    annotate: false,
  };
  // jsdom has no layout: the pane keeps its full size and the scroller loses
  // whatever chrome is mounted above it.
  const layout: {
    width: number;
    height: number;
    scroll: HTMLElement | null;
    surface: HTMLElement | null;
    // Track every guest layout, including intermediate commits between reports.
    log: Array<
      | "claim"
      | {
          guest: number | null;
          guestHeight: number | null;
          painted: number | null;
          frame: number;
        }
    >;
  } = { ...FULL, scroll: null, surface: null, log: [] };

  function chromeHeight(): number {
    const has = (selector: string): boolean =>
      document.querySelector(selector) !== null;
    return (
      (has("fieldset > [data-viewport-controls]") ? ROW : 0) +
      (has('[role="alert"]') ? ALERT : 0) +
      (has('[data-testid="notice"]') ? NOTICE : 0)
    );
  }

  function tileController(
    viewport: BrowserViewportController | null,
  ): TileController {
    return {
      viewport,
      capabilities: CHROME_CAPABILITIES,
      profile: "primary",
      computerName: null,
      url: "https://example.com",
      addressValue: "https://example.com",
      selectAddressOnFocus: false,
      setAddressInput: () => undefined,
      focusAddress: () => undefined,
      canGoBack: false,
      canGoForward: false,
      zoomPercent: 100,
      disabled: false,
      zoomLocked: false,
      annotation: null,
      onNavigate: () => undefined,
      onAddressChange: () => undefined,
      onAddressFocusChange: () => undefined,
      onAddressRevert: null,
      onBack: () => undefined,
      onForward: () => undefined,
      onReload: () => undefined,
      onStop: () => undefined,
      onZoomOut: () => undefined,
      onZoomIn: () => undefined,
      onResetZoom: () => undefined,
      onOpenDevTools: () => undefined,
      onClearSite: () => undefined,
    };
  }

  function ChromeTile(props: {
    readonly native: boolean;
    readonly notice: boolean;
    readonly visible: boolean;
    readonly disabled: boolean;
    readonly guest: boolean;
    readonly tabId: string;
  }): ReactElement {
    const viewport = useBrowserViewport({
      hostId: "host-1",
      sessionId: "session-1",
      tabId: props.tabId,
      instanceId: "chrome-tile",
      registrationId: props.guest ? GUEST_REGISTRATION : null,
      visible: props.visible,
      disabled: props.disabled,
      pageZoom: 1,
      native: props.native,
    });
    const { controller, scrollRef } = viewport;
    const surface = useRef<HTMLDivElement | null>(null);
    useLayoutEffect(() => {
      layout.scroll = scrollRef.current;
      layout.surface = surface.current;
    }, [scrollRef]);
    const guest = viewport.guestViewport?.width ?? null;
    const guestHeight = viewport.guestViewport?.height ?? null;
    const painted = viewport.paintedSize?.width ?? null;
    useLayoutEffect(() => {
      const frame = parseFloat(surface.current?.style.width ?? "");
      layout.log.push({ guest, guestHeight, painted, frame });
    });
    return (
      <TooltipProvider>
        <div
          onFocusCapture={viewport.onInteraction}
          onPointerDownCapture={viewport.onInteraction}
        >
          <div className="flex">
            {props.native ? (
              <BrowserTileToolbar
                controller={tileController(controller)}
                loading={false}
                pictureInPicture={null}
              />
            ) : (
              <BrowserTileToolbarCompact
                controller={tileController(controller)}
                loading={false}
                openOnPhone={null}
              />
            )}
          </div>
          <BrowserViewportFrame
            controlsDisabled={!props.native && viewport.inputDisabled}
            viewport={viewport}
            surfaceRef={surface}
            focusTarget={null}
            keyboardPanRef={null}
            notice={
              props.notice ? (
                <div data-testid="notice">Continuing streamed</div>
              ) : null
            }
          >
            <div data-testid="page" />
          </BrowserViewportFrame>
          <output data-testid="input-disabled">
            {String(viewport.inputDisabled)}
          </output>
          <output data-testid="scale">
            {controller?.previewScale ?? "none"}
          </output>
          <output data-testid="guest">
            {viewport.guestViewport === null
              ? "none"
              : `${viewport.guestViewport.width}x${viewport.guestViewport.height}`}
          </output>
        </div>
      </TooltipProvider>
    );
  }

  interface Calls {
    readonly setViewport: Mock<BrowserSessionsState["setViewport"]>;
    readonly reportViewport: Mock<BrowserSessionsState["reportViewport"]>;
  }
  type Report = Parameters<BrowserSessionsState["reportViewport"]>[0];
  type Setup = typeof LOCAL;

  function fitState(holder: boolean, revision: number): BrowserViewportState {
    return {
      ...viewportState(),
      applied: { ...FULL, dpr: 1 },
      fitOwnerId: holder ? VIEWER : "another-viewer",
      revision,
    };
  }

  function fixedState(
    holder: boolean,
    revision: number,
    size: { width: number; height: number },
  ): BrowserViewportState {
    return {
      ...viewportState(),
      intent: { mode: "fixed", ...size },
      applied: { ...size, dpr: 1 },
      fitOwnerId: holder ? VIEWER : "another-viewer",
      revision,
    };
  }

  function tree(
    queryClient: QueryClient,
    calls: Calls,
    next: {
      readonly viewport: BrowserViewportState | null;
      readonly generation: number;
      readonly setup: Setup;
    },
  ): ReactElement {
    const { viewport, generation, setup } = next;
    const sessions: BrowserSessionsState = {
      ...sessionsState(
        calls.setViewport,
        viewport ?? viewportState(),
        calls.reportViewport,
        true,
      ),
      viewports:
        viewport === null
          ? {}
          : { [setup.tabId]: { ...viewport, tabId: setup.tabId } },
      connectionGeneration: generation,
      supportsSharedAgentInput: setup.sharedInput,
      items: [
        sessionInfo({
          sessionId: "session-1",
          hostId: "host-1",
          openedBy: "user",
          tabs: [
            tabInfo({ tabId: setup.tabId, agentDriven: setup.agentDriven }),
          ],
        }),
      ],
    };
    coordinatorSnapshot.value = sessions;
    return (
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider value={sessions}>
          <PaneSurfaceActivityContext.Provider
            value={{ visible: true, focused: setup.focused }}
          >
            <TileFindScope
              node={FIND_NODE}
              viewTabId="view-tab"
              tileId="tile-1"
              epicId="epic-1"
              isActive
            >
              <ChromeTile
                native={setup.native}
                notice={setup.notice}
                visible={setup.visible}
                disabled={setup.disabled}
                guest={setup.guest}
                tabId={setup.tabId}
              />
            </TileFindScope>
          </PaneSurfaceActivityContext.Provider>
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>
    );
  }

  async function settle(): Promise<void> {
    await act(async () => {
      for (const observer of [...viewportResizeObservers]) observer.trigger();
      await vi.advanceTimersByTimeAsync(1_000);
    });
  }

  async function mount(
    viewport: BrowserViewportState | null,
    setup: Setup,
  ): Promise<{
    readonly calls: Calls;
    readonly reports: () => Report[];
    readonly rerender: (
      next: BrowserViewportState | null,
      generation: number,
      setup: Setup,
    ) => Promise<void>;
  }> {
    const calls: Calls = {
      setViewport: vi.fn<BrowserSessionsState["setViewport"]>(() =>
        Promise.resolve(),
      ),
      reportViewport: vi.fn<BrowserSessionsState["reportViewport"]>(
        (report) => {
          if (report.claim) layout.log.push("claim");
        },
      ),
    };
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const view = render(
      tree(queryClient, calls, { viewport, generation: 1, setup }),
    );
    await settle();
    return {
      calls,
      reports: () => calls.reportViewport.mock.calls.map(([report]) => report),
      rerender: (next, generation, nextSetup) => {
        view.rerender(
          tree(queryClient, calls, {
            viewport: next,
            generation,
            setup: nextSetup,
          }),
        );
        return settle();
      },
    };
  }

  const scale = (): number => Number(screen.getByTestId("scale").textContent);

  /** Presses the real trigger the way a person does, then lets layout settle. */
  async function openRow(): Promise<void> {
    const trigger = screen.getByRole("button", { name: "Responsive viewport" });
    fireEvent.focus(trigger);
    fireEvent.pointerDown(trigger, { button: 0 });
    fireEvent.click(trigger);
    await settle();
  }

  /** Chooses an entry of the real dimensions menu. */
  function pickFromMenu(item: RegExp | string): void {
    act(() => {
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Viewport dimensions" }),
        { button: 0 },
      );
    });
    act(() => {
      fireEvent.click(screen.getByRole("menuitem", { name: item }));
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    layout.width = FULL.width;
    layout.height = FULL.height;
    layout.scroll = null;
    layout.surface = null;
    layout.log = [];
    vi.stubGlobal("ResizeObserver", ControllableViewportResizeObserver);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => layout.width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      function (this: HTMLElement): number {
        return this === layout.scroll
          ? layout.height - chromeHeight()
          : layout.height;
      },
    );
  });

  it.each([
    { holder: true, native: true },
    { holder: false, native: true },
    { holder: true, native: false },
  ])(
    "opens the row in Fit with nothing sent and fits the same page in the smaller box ($holder holder, native $native)",
    async ({ holder, native }) => {
      const { calls, reports } = await mount(fitState(holder, 1), {
        ...LOCAL,
        native,
      });
      calls.reportViewport.mockClear();

      await openRow();

      expect(
        screen.getByRole("button", { name: "Close size controls" }),
      ).toBeTruthy();
      expect(calls.setViewport).not.toHaveBeenCalled();
      expect(reports()).toEqual([]);
      // The box left by the row and padding; the scaled page fits inside it.
      const box = {
        width: FULL.width - PADDING,
        height: FULL.height - ROW - PADDING,
      };
      expect(screen.getByTestId("guest").textContent).toBe("373x632");
      const painted = layout.surface;
      expect(painted).not.toBeNull();
      const width = parseFloat(painted?.style.width ?? "");
      const height = parseFloat(painted?.style.height ?? "");
      expect(width).toBeLessThanOrEqual(box.width + 1);
      expect(height).toBeLessThanOrEqual(box.height + 1);
      expect(width / height).toBeCloseTo(FULL.width / FULL.height, 1);
      expect(scale()).toBeCloseTo(height / FULL.height, 2);
    },
  );

  it("returns focus to More after closing size controls opened there", async () => {
    await mount(fitState(true, 1), LOCAL);
    const toggle = screen.getByRole("button", { name: "Responsive viewport" });
    if (!toggle.parentElement) throw new Error("Missing responsive group");
    toggle.parentElement.style.display = "none";
    const more = screen.getByRole("button", { name: "More browser controls" });
    fireEvent.pointerDown(more, { button: 0 });
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Responsive viewport" }),
    );
    await settle();
    const close = screen.getByRole("button", { name: "Close size controls" });
    act(() => close.focus());
    fireEvent.click(close);
    await settle();
    expect(document.activeElement).toBe(more);
  });

  it("leaves focus in a text input outside the size controls when they close", async () => {
    await mount(fitState(true, 1), LOCAL);
    await openRow();
    const typing = document.createElement("textarea");
    document.body.append(typing);
    try {
      act(() => typing.focus());

      fireEvent.click(
        screen.getByRole("button", { name: "Close size controls" }),
      );
      await settle();

      expect(document.activeElement).toBe(typing);
    } finally {
      typing.remove();
    }
  });

  it("returns focus to the toggle when the size controls close with focus inside them", async () => {
    await mount(fitState(true, 1), LOCAL);
    await openRow();
    const close = screen.getByRole("button", { name: "Close size controls" });
    expect(close.closest("[data-viewport-controls]")).not.toBeNull();
    act(() => close.focus());

    fireEvent.click(close);
    await settle();

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Responsive viewport" }),
    );
  });

  it.each([true, false])(
    "dismisses a settled Fit row locally with Close size controls at 373x632 (holder %s)",
    async (holder) => {
      const { calls, reports } = await mount(fitState(holder, 1), LOCAL);
      calls.reportViewport.mockClear();
      await openRow();

      fireEvent.click(
        screen.getByRole("button", { name: "Close size controls" }),
      );
      await settle();

      expect(
        screen.queryByRole("button", { name: "Close size controls" }),
      ).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Responsive viewport" }),
      );
      expect(scale()).toBe(1);
      expect(calls.setViewport).not.toHaveBeenCalled();
      expect(reports()).toEqual([]);
    },
  );

  it.each([true, false])(
    "sends one Fit from a fixed size with the full closed-area geometry (holder %s)",
    async (holder) => {
      const { calls, reports, rerender } = await mount(
        fixedState(holder, 1, { width: 390, height: 844 }),
        LOCAL,
      );
      await openRow();

      pickFromMenu("Fit to pane");
      await settle();

      expect(calls.setViewport).toHaveBeenCalledTimes(1);
      expect(calls.setViewport).toHaveBeenCalledWith("session-1", "tab-1", {
        mode: "fit",
      });
      expect(reports().filter((report) => report.claim)).toHaveLength(
        holder ? 0 : 1,
      );
      if (!holder)
        expect(
          Math.max(...calls.reportViewport.mock.invocationCallOrder),
        ).toBeLessThan(calls.setViewport.mock.invocationCallOrder[0]);

      await rerender(fitState(true, 2), 1, LOCAL);

      expect(
        screen.queryByRole("button", { name: "Close size controls" }),
      ).toBeNull();
      expect(calls.setViewport).toHaveBeenCalledTimes(1);
      for (const report of reports())
        expect(report.geometry).toMatchObject(FULL);
      expect(reports()).toHaveLength(holder ? 1 : 2);
    },
  );

  it.each([true, false])(
    "emits one fixed intent for a preset and no report from the row (holder %s)",
    async (holder) => {
      const { calls, reports, rerender } = await mount(
        fitState(holder, 1),
        LOCAL,
      );
      calls.reportViewport.mockClear();
      await openRow();

      pickFromMenu(/iPhone SE/);
      await settle();

      expect(calls.setViewport).toHaveBeenCalledTimes(1);
      expect(calls.setViewport).toHaveBeenCalledWith("session-1", "tab-1", {
        mode: "fixed",
        width: 375,
        height: 667,
      });
      expect(reports().filter((report) => report.claim)).toHaveLength(
        holder ? 0 : 1,
      );

      await rerender(
        fixedState(true, 2, { width: 375, height: 667 }),
        1,
        LOCAL,
      );

      expect(calls.setViewport).toHaveBeenCalledTimes(1);
      for (const report of reports())
        expect(report.geometry).toMatchObject(FULL);
      expect(reports()).toHaveLength(holder ? 0 : 1);
    },
  );

  it.each([true, false])(
    "reports a finished desktop resize once while the row is open (holder %s)",
    async (holder) => {
      const { calls, reports } = await mount(fitState(holder, 1), LOCAL);
      await openRow();
      calls.reportViewport.mockClear();

      layout.width = 300;
      await settle();

      expect(reports()).toMatchObject([
        { claim: false, geometry: { width: 300, height: FULL.height } },
      ]);
      expect(calls.setViewport).not.toHaveBeenCalled();
    },
  );

  it("keeps the page size while row error text appears, changes and clears", async () => {
    const { calls, reports } = await mount(fitState(true, 1), LOCAL);
    calls.reportViewport.mockClear();
    await openRow();

    const width = screen.getByRole("spinbutton", { name: "Viewport width" });
    fireEvent.focus(width);
    for (const invalid of ["1", "2"]) {
      fireEvent.change(width, { target: { value: invalid } });
      act(() => {
        fireEvent.keyDown(width, { key: "Enter" });
      });
      await settle();
      expect(screen.getByRole("alert")).toBeTruthy();
    }
    fireEvent.change(width, { target: { value: "500" } });
    await settle();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls.setViewport).not.toHaveBeenCalled();
    expect(reports()).toEqual([]);
  });

  it.each([true, false])(
    "opens a fixed size's editor only on request and closes it with no page change (holder %s)",
    async (holder) => {
      const { calls, reports } = await mount(
        fixedState(holder, 1, { width: 390, height: 844 }),
        LOCAL,
      );
      const closed = scale();
      calls.reportViewport.mockClear();
      expect(
        screen.queryByRole("button", { name: "Close size controls" }),
      ).toBeNull();
      expect(
        screen.queryByRole("spinbutton", { name: "Viewport width" }),
      ).toBeNull();

      await openRow();
      expect(
        screen.getByRole("spinbutton", { name: "Viewport width" }),
      ).toBeTruthy();

      fireEvent.click(
        screen.getByRole("button", { name: "Close size controls" }),
      );
      await settle();

      expect(
        screen.queryByRole("spinbutton", { name: "Viewport width" }),
      ).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Responsive viewport" }),
      );
      expect(scale()).toBe(closed);
      expect(screen.getByTestId("guest").textContent).toBe("390x844");
      expect(calls.setViewport).not.toHaveBeenCalled();
      expect(reports()).toEqual([]);
    },
  );

  it("keeps a size the agent chose through a press, and fits the pane by itself when the agent's step ends", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const agentHeld = { ...LOCAL, agentDriven: true };
    const fixed = (revision: number): BrowserViewportState =>
      fixedState(false, revision, { width: 390, height: 844 });
    const { calls, reports, rerender } = await mount(fixed(1), agentHeld);

    fireEvent.pointerDown(screen.getByTestId("page"));
    await settle();

    expect(reports().filter((report) => report.claim)).toEqual([]);
    expect(screen.getByTestId("guest").textContent).toBe("390x844");

    await rerender(fixed(2), 1, LOCAL);

    expect(reports().filter((report) => report.claim)).toMatchObject([
      { geometry: FULL },
    ]);
    expect(calls.setViewport).not.toHaveBeenCalled();
  });

  it("claims the pane at once while an agent works on a tab it chose no size for, and leaves the page's size to the host", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    layout.width = 301;
    const acting = { ...LOCAL, agentDriven: true };
    const { reports, rerender } = await mount(fitState(false, 1), acting);
    const pane = { width: 301, height: FULL.height };
    const guest = () => screen.getByTestId("guest").textContent;

    expect(reports()).toMatchObject([{ claim: true, geometry: pane }]);
    expect(guest()).toBe("373x632");

    // The host names the new holder before the size lands.
    await rerender(fitState(true, 2), 1, acting);
    expect(guest()).toBe("373x632");

    await rerender(
      { ...fitState(true, 3), applied: { ...pane, dpr: 1 } },
      1,
      acting,
    );
    expect(guest()).toBe("301x632");
    expect(reports()).toHaveLength(1);
  });

  it("only reports a resized pane while an agent acts, without the usual delay, and follows it again once the step ends", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const acting = { ...LOCAL, agentDriven: true };
    const { calls, reports, rerender } = await mount(fitState(true, 1), acting);
    calls.reportViewport.mockClear();

    layout.width = 301;
    act(() => {
      for (const observer of [...viewportResizeObservers]) observer.trigger();
    });
    expect(reports()).toMatchObject([
      { claim: false, geometry: { width: 301, height: FULL.height } },
    ]);
    await settle();
    expect(screen.getByTestId("guest").textContent).toBe("373x632");

    await rerender(fitState(true, 1), 1, LOCAL);
    expect(screen.getByTestId("guest").textContent).toBe("none");
    expect(reports()).toHaveLength(1);
  });

  describe("an agent starting on a pane resized since the host last applied a size", () => {
    const ACTING = { ...LOCAL, agentDriven: true };
    const PANE = { width: 301, height: FULL.height };
    const guest = () => screen.getByTestId("guest").textContent;

    /** The pane becomes 301 wide; the 250 ms report has not gone yet. */
    function resizePane(): void {
      layout.width = PANE.width;
      act(() => {
        for (const observer of [...viewportResizeObservers]) observer.trigger();
      });
    }

    /** This pane's Fit, resized, with an agent starting before the report. */
    async function agentStartsAfterResize() {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const mounted = await mount(fitState(true, 1), LOCAL);
      resizePane();
      await mounted.rerender(fitState(true, 1), 1, ACTING);
      return mounted;
    }

    it("keeps the pane's size on the page while the host's applied size is unchanged", async () => {
      await agentStartsAfterResize();

      expect(guest()).toBe("301x632");
      await settle();
      expect(guest()).toBe("301x632");
    });

    it("never draws the old size, from the resize until the host applies the pane's and the step ends", async () => {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const { rerender } = await mount(fitState(true, 1), LOCAL);
      const resizedAt = layout.log.length;
      resizePane();
      await rerender(fitState(true, 1), 1, ACTING);
      const confirmed = { ...fitState(true, 2), applied: { ...PANE, dpr: 1 } };
      await rerender(confirmed, 1, ACTING);
      expect(guest()).toBe("301x632");

      await rerender(confirmed, 1, LOCAL);

      // This pane's own Fit again: the page follows the pane itself.
      expect(guest()).toBe("none");
      const drawn = layout.log
        .slice(resizedAt)
        .flatMap((entry) => (entry === "claim" ? [] : [entry.guest]));
      expect(drawn).toContain(PANE.width);
      expect(drawn).not.toContain(FULL.width);
    });

    it("shows a size the agent chooses at once, and does not go back to the pane's when the host returns to the first size", async () => {
      const { rerender } = await agentStartsAfterResize();
      expect(guest()).toBe("301x632");

      await rerender(
        fixedState(true, 2, { width: 390, height: 844 }),
        1,
        ACTING,
      );
      expect(guest()).toBe("390x844");

      await rerender(fitState(true, 3), 1, ACTING);
      expect(guest()).toBe("373x632");
    });

    it("gives the kept size up for good when the host applies another size to the Fit", async () => {
      const { rerender } = await agentStartsAfterResize();
      expect(guest()).toBe("301x632");

      await rerender(
        { ...fitState(true, 2), applied: { width: 390, height: 844, dpr: 1 } },
        1,
        ACTING,
      );
      expect(guest()).toBe("390x844");

      await rerender(fitState(true, 3), 1, ACTING);
      expect(guest()).toBe("373x632");
    });

    it("keeps the pane's size through a new state that applies the same numbers", async () => {
      const { rerender } = await agentStartsAfterResize();

      await rerender(fitState(true, 2), 1, ACTING);

      expect(guest()).toBe("301x632");
    });

    it.each([
      {
        ending: "the tab is hidden",
        generation: 1,
        setup: { ...ACTING, visible: false },
      },
      {
        ending: "the viewer can no longer change the size",
        generation: 1,
        setup: { ...ACTING, disabled: true },
      },
      {
        ending: "the connection is a new one",
        generation: 2,
        setup: ACTING,
      },
    ])("shows the applied size once $ending", async ({ generation, setup }) => {
      const { rerender } = await agentStartsAfterResize();
      expect(guest()).toBe("301x632");

      await rerender(fitState(true, 1), generation, setup);

      expect(guest()).toBe("373x632");
    });

    /** A window guest for the tile's page, and the request main sends it. */
    function windowGuest() {
      // jsdom has no animations; the guest host waits on one for a drawn frame.
      Object.defineProperty(Element.prototype, "animate", {
        configurable: true,
        value: () => ({ ready: Promise.resolve() }),
      });
      onTestFinished(() => {
        Reflect.deleteProperty(Element.prototype, "animate");
      });
      const bridge = new FakeBrowserViewBridge({});
      onTestFinished(
        startPersistentBrowserGuestHost(bridge, {
          pointerDown: () => undefined,
          focus: () => undefined,
        }),
      );
      bridge.emitGuestMountRequested({
        registrationId: GUEST_REGISTRATION,
        partition: "persist:chrome",
      });
      const webview = document.querySelector("webview");
      if (!(webview instanceof HTMLElement)) throw new Error("no guest page");
      /** Asks for the Fit at `FULL` when no request is supplied. */
      const askForFullSize = (
        revision: number,
        request:
          | {
              readonly width: number;
              readonly height: number;
              readonly intent: BrowserViewportState["intent"];
              readonly remoteHolder: boolean;
              readonly densityScale?: number;
              readonly phoneFit?: boolean;
            }
          | undefined,
      ): void => {
        const next =
          request ??
          ({
            width: FULL.width,
            height: FULL.height,
            intent: { mode: "fit" },
            remoteHolder: false,
          } as const);
        Object.defineProperties(webview, {
          offsetWidth: { configurable: true, value: next.width },
          offsetHeight: { configurable: true, value: next.height },
        });
        const viewportRequest = {
          requestId: "fit-again",
          registrationId: GUEST_REGISTRATION,
          revision,
          ...next,
          zoom: 1,
        };
        bridge.emitGuestViewportRequested(viewportRequest);
      };
      const setFitHeld = (requestId: string, holdScale: boolean): void => {
        bridge.emitGuestViewportRequested({
          registrationId: GUEST_REGISTRATION,
          requestId,
          holdScale,
        });
      };
      return { bridge, askForFullSize, setFitHeld, requestId: "fit-again" };
    }

    it.each([
      {
        label: "remote desktop",
        area: { width: 80, height: 137 },
        phoneFit: false,
        intent: { mode: "fit" },
        expected: "below",
      },
      {
        label: "fixed remote viewport",
        area: { width: 80, height: 137 },
        phoneFit: false,
        intent: { mode: "fixed", width: 400, height: 680 },
        expected: "below",
      },
      {
        label: "phone Fit exactly at .25",
        area: { width: 100, height: 260 },
        phoneFit: true,
        intent: { mode: "fit" },
        expected: "cutoff",
      },
      {
        label: "phone Fit just below .25",
        area: { width: 99, height: 260 },
        phoneFit: true,
        intent: { mode: "fit" },
        expected: "clipped",
      },
    ] as const)(
      "applies the clip threshold to $label",
      async ({ area, phoneFit, intent, expected }) => {
        layout.width = area.width;
        layout.height = area.height;
        const { askForFullSize } = windowGuest();
        await mount(fitState(true, 1), { ...LOCAL, guest: true });
        await act(async () => {
          askForFullSize(2, {
            width: 400,
            height: 680,
            intent,
            remoteHolder: true,
            ...(phoneFit ? { phoneFit: true } : {}),
          });
          await Promise.resolve();
        });
        await settle();

        const scroll = layout.scroll;
        if (!(scroll instanceof HTMLDivElement))
          throw new Error("expected the native viewport scroller");
        const frame = layout.surface;
        if (frame === null) throw new Error("expected the painted guest frame");
        if (expected === "clipped") {
          expect(scale()).toBe(1);
          expect(frame.style.width).toBe("400px");
          expect(frame.style.height).toBe("680px");
          expect(scroll.classList.contains("overflow-clip")).toBe(true);
          expect(scroll.querySelector(".justify-start")).not.toBeNull();
        } else {
          if (expected === "cutoff") expect(scale()).toBe(0.25);
          else expect(scale()).toBeLessThan(0.25);
          expect(frame.style.width).toBe(`${400 * scale()}px`);
          expect(scroll.classList.contains("overflow-auto")).toBe(true);
        }
      },
    );

    it.each(["innerWidth", "innerHeight"] as const)(
      "leaves full scale on unsafe %s and waits for both a settled window and the finger",
      async (axis) => {
        layout.width = 160;
        layout.height = 275;
        const { askForFullSize, setFitHeld, requestId } = windowGuest();
        const limit = axis === "innerWidth" ? 403 : 683;
        const before = window[axis];
        onTestFinished(() => {
          window[axis] = before;
        });
        const resize = (size: number) =>
          act(() => {
            window[axis] = size;
            window.dispatchEvent(new Event("resize"));
          });
        window[axis] = limit;
        await mount(fitState(false, 1), { ...LOCAL, guest: true });
        act(() =>
          askForFullSize(2, {
            width: 801,
            height: 1361,
            intent: { mode: "fit" },
            remoteHolder: true,
            densityScale: 2,
            phoneFit: true,
          }),
        );
        await settle();
        expect(scale()).toBe(1);
        act(() => setFitHeld(requestId, true));
        resize(limit - 1);
        const normal = scale();
        expect(normal).toBeLessThan(0.5);
        resize(limit + 1);
        await settle();
        expect(scale()).toBe(normal);
        act(() => setFitHeld(requestId, false));
        await settle();
        expect(scale()).toBe(1);
        resize(limit - 2);
        resize(limit + 2);
        await act(() => vi.advanceTimersByTimeAsync(100));
        expect(scale()).toBe(normal);
        resize(limit - 2);
        await settle();
        expect(scale()).toBe(normal);
        resize(limit);
        await settle();
        expect(scale()).toBe(1);
      },
    );

    it("drops a held phone preview on disconnect while hidden and stays fitted on uncover", async () => {
      layout.width = 160;
      layout.height = 275;
      const { askForFullSize, setFitHeld, requestId } = windowGuest();
      const setup = { ...LOCAL, guest: true };
      const { rerender } = await mount(fitState(false, 1), setup);
      act(() =>
        askForFullSize(2, {
          width: 800,
          height: 1360,
          intent: { mode: "fit" },
          remoteHolder: true,
          densityScale: 2,
          phoneFit: true,
        }),
      );
      const active = {
        ...fitState(false, 2),
        touch: true,
        applied: { width: 400, height: 680, dpr: 2 },
      };
      await rerender(active, 1, setup);
      expect(scale()).toBe(1);
      act(() => setFitHeld(requestId, true));
      const hidden = { ...setup, visible: false };
      await rerender(active, 1, hidden);
      const released = { ...active, fitOwnerId: null, touch: false };
      await rerender(released, 1, hidden);
      act(() => setFitHeld(requestId, true));
      await rerender(released, 1, setup);
      expect(readBrowserGuestViewport(GUEST_REGISTRATION)).toMatchObject({
        phoneFit: false,
        heldFit: null,
      });
      expect(scale()).toBeLessThan(0.5);
    });

    it("keeps a failed capture on ordinary Fit until the next attachment", async () => {
      layout.width = 160;
      layout.height = 275;
      const { bridge, askForFullSize, requestId, setFitHeld } = windowGuest();
      await mount(fitState(false, 1), { ...LOCAL, guest: true });
      const block = (revision: number, fitBlocked: boolean) =>
        act(() =>
          bridge.emitGuestViewportRequested({
            registrationId: GUEST_REGISTRATION,
            requestId,
            revision,
            fitBlocked,
          }),
        );
      act(() =>
        askForFullSize(2, {
          width: 800,
          height: 1360,
          intent: { mode: "fit" },
          remoteHolder: true,
          densityScale: 2,
          phoneFit: true,
        }),
      );
      await settle();
      block(1, true);
      expect(scale()).toBe(1);
      act(() => setFitHeld(requestId, true));
      block(2, true);
      await settle();
      expect(scale()).toBeLessThan(0.5);
      act(() => setFitHeld(requestId, false));
      layout.width = 155;
      await settle();
      expect(scale()).toBeLessThan(0.5);
      block(2, false);
      await settle();
      expect(scale()).toBe(1);
    });

    it("resizes k=2 phone Fit into and out of clipped presentation", async () => {
      layout.width = 160;
      layout.height = 275;
      const { askForFullSize } = windowGuest();
      await mount(fitState(true, 1), { ...LOCAL, guest: true });
      await act(async () => {
        askForFullSize(2, {
          width: 800,
          height: 1360,
          intent: { mode: "fit" },
          remoteHolder: true,
          densityScale: 2,
          phoneFit: true,
        });
        await Promise.resolve();
      });
      await settle();

      const scroll = layout.scroll;
      const frame = layout.surface;
      if (!(scroll instanceof HTMLDivElement) || frame === null)
        throw new Error("expected the painted native viewport");
      expect(scale()).toBe(1);
      expect(frame.style.width).toBe("400px");
      expect(scroll.classList.contains("overflow-clip")).toBe(true);

      layout.width = 220;
      layout.height = 380;
      await settle();
      expect(scale()).toBeGreaterThan(0.25);
      expect(frame.style.width).toBe(`${400 * scale()}px`);
      expect(scroll.classList.contains("overflow-auto")).toBe(true);
      expect(scroll.querySelector(".justify-center")).not.toBeNull();

      layout.width = 160;
      layout.height = 275;
      await settle();
      expect(scale()).toBe(1);
      expect(frame.style.width).toBe("400px");
      expect(scroll.classList.contains("overflow-clip")).toBe(true);
    });

    it("holds clipped phone Fit through resize until its matching release", async () => {
      layout.width = 160;
      layout.height = 275;
      const { askForFullSize, setFitHeld, requestId } = windowGuest();
      await mount(fitState(true, 1), { ...LOCAL, guest: true });
      await act(async () => {
        askForFullSize(2, {
          width: 800,
          height: 1360,
          intent: { mode: "fit" },
          remoteHolder: true,
          densityScale: 2,
          phoneFit: true,
        });
        await Promise.resolve();
      });
      await settle();

      const scroll = layout.scroll;
      const frame = layout.surface;
      if (!(scroll instanceof HTMLDivElement) || frame === null)
        throw new Error("expected the painted native viewport");
      act(() => setFitHeld(requestId, true));
      await settle();
      expect(readBrowserGuestViewport(GUEST_REGISTRATION)?.heldFit).toEqual({
        scale: 1,
        clipped: true,
      });

      layout.width = 220;
      layout.height = 380;
      await settle();
      expect(scale()).toBe(1);
      expect(frame.style.width).toBe("400px");
      expect(scroll.classList.contains("overflow-clip")).toBe(true);

      act(() => setFitHeld("older-fit", false));
      await settle();
      expect(readBrowserGuestViewport(GUEST_REGISTRATION)?.heldFit).toEqual({
        scale: 1,
        clipped: true,
      });
      expect(scale()).toBe(1);

      act(() => setFitHeld(requestId, false));
      await settle();
      expect(readBrowserGuestViewport(GUEST_REGISTRATION)?.heldFit).toBeNull();
      expect(scale()).toBeGreaterThan(0.25);
      expect(frame.style.width).toBe(`${400 * scale()}px`);
      expect(scroll.classList.contains("overflow-auto")).toBe(true);
    });

    it("keeps explicit preview scale and fixed remote viewport requests outside phone clipping", async () => {
      layout.width = 80;
      layout.height = 137;
      const { askForFullSize } = windowGuest();
      await mount(fitState(true, 1), { ...LOCAL, guest: true });
      await openRow();
      act(() => {
        fireEvent.pointerDown(
          screen.getByRole("button", { name: "Preview scale" }),
          { button: 0 },
        );
      });
      act(() => {
        fireEvent.click(screen.getByRole("menuitemradio", { name: "50%" }));
      });
      await settle();

      await act(async () => {
        askForFullSize(2, {
          width: 400,
          height: 680,
          intent: { mode: "fit" },
          remoteHolder: true,
          phoneFit: true,
        });
        await Promise.resolve();
      });
      await settle();
      expect(scale()).toBe(0.5);
    });

    it("gives the kept size up when the window is asked for the applied size again", async () => {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const { askForFullSize } = windowGuest();
      const own = { ...LOCAL, guest: true };
      const acting = { ...ACTING, guest: true };
      const { rerender } = await mount(fitState(true, 1), own);
      resizePane();
      await rerender(fitState(true, 1), 1, acting);
      expect(guest()).toBe("301x632");

      // The pane goes back, and main asks ahead of the host's next state.
      layout.width = FULL.width;
      await act(async () => {
        askForFullSize(2, undefined);
        await Promise.resolve();
      });
      await settle();
      expect(guest()).toBe("373x632");

      // The state the request waited for, with the same applied size, ends it.
      await rerender(fitState(true, 2), 1, acting);
      expect(readBrowserGuestViewport(GUEST_REGISTRATION)).toBeNull();
      expect(guest()).toBe("373x632");
    });

    it("leaves another viewer's Fit at the applied size", async () => {
      const { rerender } = await mount(fitState(false, 1), LOCAL);
      resizePane();

      await rerender(fitState(false, 1), 1, ACTING);

      expect(guest()).toBe("373x632");
    });

    it("draws the tile when the viewport state arrives after an agent has started", async () => {
      const { rerender } = await mount(null, ACTING);
      expect(guest()).toBe("none");

      await rerender(fitState(true, 1), 1, ACTING);

      expect(guest()).toBe("373x632");
    });
  });

  it("repeats a claim the host did not take once the agent's step ends, and then stops", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { reports, rerender } = await mount(fitState(false, 1), {
      ...LOCAL,
      agentDriven: true,
    });
    const claims = (): number =>
      reports().filter((report) => report.claim).length;
    await rerender(fitState(false, 1), 1, { ...LOCAL, agentDriven: true });
    expect(claims()).toBe(1);

    await rerender(fitState(false, 1), 1, LOCAL);
    expect(claims()).toBe(2);
    expect(screen.getByTestId("guest").textContent).toBe("none");

    await rerender(fitState(true, 2), 1, LOCAL);
    expect(claims()).toBe(2);
  });

  it.each([
    { name: "a Fit the host confirmed", holder: true },
    { name: "a claim the host has not answered", holder: false },
  ])(
    "shows a size the agent chooses over $name, and takes the Fit back once its step ends",
    async ({ holder }) => {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const acting = { ...LOCAL, agentDriven: true };
      const { reports, rerender } = await mount(fitState(false, 1), acting);
      const claims = (): number =>
        reports().filter((report) => report.claim).length;
      if (holder) await rerender(fitState(true, 2), 1, acting);
      const chosen: BrowserViewportState = {
        ...fixedState(false, 4, { width: 390, height: 844 }),
        fitOwnerId: null,
      };

      // The host lets the holder go before the chosen size lands.
      await rerender({ ...fitState(false, 3), fitOwnerId: null }, 1, acting);
      await rerender(chosen, 1, acting);
      expect(claims()).toBe(1);
      expect(screen.getByTestId("guest").textContent).toBe("390x844");

      await rerender(chosen, 1, LOCAL);
      expect(claims()).toBe(2);
    },
  );

  describe.each([
    { pane: "a native pane", native: true, windowId: "window-a" },
    { pane: "a streamed desktop pane", native: false, windowId: "window-a" },
    { pane: "a streamed phone or web pane", native: false, windowId: null },
  ])("another viewer taking the tab from $pane", ({ native, windowId }) => {
    it.each([
      {
        name: "a press while the agent's chosen size holds",
        press: true,
        width: FULL.width,
      },
      {
        name: "opening the pane while it holds",
        press: false,
        width: FULL.width,
      },
      { name: "opening a pane that has no size yet", press: false, width: 0 },
    ])(
      "leaves the tab to a viewer that takes it after $name",
      async ({ press, width }) => {
        desktopWindowId.value = windowId;
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        layout.width = width;
        const idle = { ...LOCAL, native };
        const acting = { ...idle, agentDriven: true };
        const chosen: BrowserViewportState = {
          ...fixedState(false, 2, { width: 390, height: 844 }),
          fitOwnerId: null,
        };
        const { reports, rerender } = await mount(chosen, acting);
        if (press) fireEvent.pointerDown(screen.getByTestId("page"));

        const taken = { ...fitState(false, 3), fitOwnerId: "phone" };
        await rerender(taken, 1, acting);
        layout.width = FULL.width;
        act(() => {
          for (const observer of [...viewportResizeObservers])
            observer.trigger();
        });
        await rerender(taken, 1, idle);

        expect(reports()).not.toEqual([]);
        expect(reports().filter((report) => report.claim)).toEqual([]);
      },
    );
  });

  describe("a streamed pane opened while an agent acts", () => {
    const STREAM = { ...LOCAL, native: false };
    const ACTING = { ...STREAM, agentDriven: true };
    const DEFAULT_SIZE = fitState(false, 1);
    const AGENT_SIZE = fixedState(false, 1, { width: 390, height: 844 });

    async function openedDuringStep(state: BrowserViewportState) {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const mounted = await mount(state, ACTING);
      const claims = () => mounted.reports().filter((report) => report.claim);
      return { ...mounted, claims };
    }

    it("asks once at once in the desktop app, and once more when the step ends if the host refused", async () => {
      const { claims, rerender } = await openedDuringStep(DEFAULT_SIZE);
      expect(claims()).toMatchObject([{ geometry: FULL }]);

      await rerender(DEFAULT_SIZE, 1, ACTING);
      expect(claims()).toHaveLength(1);

      await rerender(DEFAULT_SIZE, 1, STREAM);
      expect(claims()).toMatchObject([{ geometry: FULL }, { geometry: FULL }]);
    });

    it("asks nothing more once the host gave the desktop app the tab during the step", async () => {
      const { claims, rerender } = await openedDuringStep(DEFAULT_SIZE);

      await rerender(fitState(true, 2), 1, ACTING);
      await rerender(fitState(true, 2), 1, STREAM);
      await rerender(fitState(false, 3), 1, STREAM);

      expect(claims()).toHaveLength(1);
    });

    it("fits the pane again after a second step that began before the host took the claim the first one held back", async () => {
      desktopWindowId.value = null;
      const { claims, rerender } = await openedDuringStep(DEFAULT_SIZE);
      await rerender(DEFAULT_SIZE, 1, STREAM);
      expect(claims()).toHaveLength(1);

      await rerender(DEFAULT_SIZE, 1, ACTING);
      expect(claims()).toHaveLength(1);
      await rerender(DEFAULT_SIZE, 1, STREAM);

      expect(claims()).toHaveLength(2);
    });

    it.each([
      {
        app: "the desktop app",
        windowId: "window-a",
        size: "a size the agent chose",
        state: AGENT_SIZE,
      },
      {
        app: "a phone or web page",
        windowId: null,
        size: "the default size",
        state: DEFAULT_SIZE,
      },
      {
        app: "a phone or web page",
        windowId: null,
        size: "a size the agent chose",
        state: AGENT_SIZE,
      },
    ])(
      "fits the pane in $app at $size only when the step ends, with no press",
      async ({ windowId, state }) => {
        desktopWindowId.value = windowId;
        const { claims, rerender } = await openedDuringStep(state);
        expect(claims()).toEqual([]);

        await rerender(state, 1, STREAM);

        expect(claims()).toMatchObject([{ geometry: FULL }]);
      },
    );

    it("asks no second time when the pane loses and regains focus during the step", async () => {
      const { claims, rerender } = await openedDuringStep(DEFAULT_SIZE);

      await rerender(DEFAULT_SIZE, 1, { ...ACTING, focused: false });
      await rerender(DEFAULT_SIZE, 1, ACTING);

      expect(claims()).toHaveLength(1);
    });

    it("asks once more on a connection renewed during the step", async () => {
      const { claims, rerender } = await openedDuringStep(DEFAULT_SIZE);

      await rerender(DEFAULT_SIZE, 2, ACTING);

      expect(claims()).toHaveLength(2);
    });

    it("asks again at the same size when the pane is opened anew during a later step", async () => {
      const { claims, rerender } = await openedDuringStep(DEFAULT_SIZE);
      // Hidden as the first step ends, so that nothing stays owed.
      await rerender(DEFAULT_SIZE, 1, { ...STREAM, visible: false });
      await rerender(DEFAULT_SIZE, 1, { ...ACTING, visible: false });
      expect(claims()).toHaveLength(1);

      await rerender(DEFAULT_SIZE, 1, ACTING);

      expect(claims()).toHaveLength(2);
    });

    it.each([
      { app: "the desktop app", windowId: "window-a", asked: 1 },
      { app: "a phone or web page", windowId: null, asked: 0 },
    ])(
      "claims nothing more in $app when the step ends on a tab another viewer took during it",
      async ({ windowId, asked }) => {
        desktopWindowId.value = windowId;
        const { claims, rerender } = await openedDuringStep(DEFAULT_SIZE);
        const taken = { ...fitState(false, 2), fitOwnerId: "phone" };

        await rerender(taken, 1, ACTING);
        await rerender(taken, 1, STREAM);

        expect(claims()).toHaveLength(asked);
      },
    );

    it.each([
      {
        app: "the desktop app",
        windowId: "window-a",
        asked: 1,
        presses: "asks once during the step, however often pressed, and once",
      },
      {
        app: "a phone or web page",
        windowId: null,
        asked: 0,
        presses:
          "asks nothing during the step, however often pressed, and once",
      },
    ])(
      "after a press in $app $presses when it ends",
      async ({ windowId, asked }) => {
        desktopWindowId.value = windowId;
        const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
        const { reports, rerender } = await mount(DEFAULT_SIZE, ACTING);
        const claims = () => reports().filter((report) => report.claim);
        expect(claims()).toEqual([]);
        focus.mockReturnValue(true);

        fireEvent.pointerDown(screen.getByTestId("page"));
        await settle();
        fireEvent.pointerDown(screen.getByTestId("page"));
        await settle();
        expect(claims()).toHaveLength(asked);

        await rerender(DEFAULT_SIZE, 1, STREAM);

        expect(claims()).toHaveLength(asked + 1);
      },
    );

    it.each([
      {
        claim: "a claim the host had not answered",
        confirmed: false,
        holder: "another-viewer",
      },
      {
        claim: "the Fit this pane held until the agent's size ended it",
        confirmed: true,
        holder: null,
      },
    ])(
      "takes up $claim again when the step ends",
      async ({ confirmed, holder }) => {
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        const { reports, rerender } = await mount(DEFAULT_SIZE, STREAM);
        const claims = () => reports().filter((report) => report.claim);
        if (confirmed) await rerender(fitState(true, 2), 1, STREAM);
        expect(claims()).toHaveLength(1);
        const chosen: BrowserViewportState = {
          ...AGENT_SIZE,
          revision: 3,
          fitOwnerId: holder,
        };

        await rerender(chosen, 1, ACTING);
        expect(claims()).toHaveLength(1);
        await rerender(chosen, 1, STREAM);

        expect(claims()).toHaveLength(2);
      },
    );

    it("leaves the Fit this pane held with a phone that takes it during the step", async () => {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const { reports, rerender } = await mount(DEFAULT_SIZE, STREAM);
      const claims = () => reports().filter((report) => report.claim);
      await rerender(fitState(true, 2), 1, STREAM);
      await rerender(fitState(true, 2), 1, ACTING);
      const taken = { ...fitState(false, 3), fitOwnerId: "phone" };

      await rerender(taken, 1, ACTING);
      await rerender(taken, 1, STREAM);

      expect(claims()).toHaveLength(1);
    });

    it("only reports a pane resized during the step, once it settles, and fits the last size when the step ends", async () => {
      const { reports, rerender } = await openedDuringStep(DEFAULT_SIZE);
      const before = reports().length;
      const last = { width: FULL.width + 20, height: FULL.height };

      for (let width = FULL.width + 1; width <= last.width; width += 1) {
        layout.width = width;
        act(() => {
          for (const observer of [...viewportResizeObservers])
            observer.trigger();
        });
      }
      expect(reports().slice(before)).toEqual([]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(reports().slice(before)).toMatchObject([
        { claim: false, geometry: last },
      ]);

      await rerender(DEFAULT_SIZE, 1, STREAM);

      expect(reports().slice(before + 1)).toMatchObject([
        { claim: true, geometry: last },
      ]);
    });

    describe.each([
      {
        pane: "a streamed desktop pane",
        native: false,
        windowId: "window-a",
        state: DEFAULT_SIZE,
      },
      {
        pane: "a streamed phone or web pane",
        native: false,
        windowId: null,
        state: DEFAULT_SIZE,
      },
      {
        pane: "a native pane at a size the agent chose",
        native: true,
        windowId: "window-a",
        state: AGENT_SIZE,
      },
    ])(
      "$pane whose focus moves to another pane",
      ({ native, windowId, state }) => {
        const idle = { ...LOCAL, native };
        const acting = { ...idle, agentDriven: true };
        const away = { ...acting, focused: false };
        const ended = { ...idle, focused: false };

        /** Opened during a step, with the focus gone to another pane since. */
        async function movedOn() {
          desktopWindowId.value = windowId;
          vi.spyOn(document, "hasFocus").mockReturnValue(true);
          const { reports, rerender } = await mount(state, acting);
          await rerender(state, 1, away);
          const before = reports().filter((report) => report.claim).length;
          const claimsSince = () =>
            reports()
              .filter((report) => report.claim)
              .slice(before);
          return { claimsSince, rerender };
        }

        it("fits the pane when the step ends, with no press and no focus back", async () => {
          const { claimsSince, rerender } = await movedOn();

          await rerender(state, 1, ended);

          expect(claimsSince()).toMatchObject([{ geometry: FULL }]);
        });

        it.each([
          { phone: "still has the tab", later: "phone" },
          { phone: "is gone again", later: null },
        ])(
          "claims nothing when a phone that took the tab $phone as the step ends",
          async ({ later }) => {
            const { claimsSince, rerender } = await movedOn();
            const held = (holder: string | null, revision: number) => ({
              ...state,
              fitOwnerId: holder,
              revision,
            });

            await rerender(held("phone", 2), 1, away);
            await rerender(held(later, 3), 1, away);
            await rerender(held(later, 3), 1, ended);

            expect(claimsSince()).toEqual([]);
          },
        );

        it("claims nothing when it is hidden before the step ends, nor when shown again", async () => {
          const { claimsSince, rerender } = await movedOn();

          await rerender(state, 1, { ...away, visible: false });
          await rerender(state, 1, { ...ended, visible: false });
          expect(claimsSince()).toEqual([]);
          await rerender(state, 1, ended);

          expect(claimsSince()).toEqual([]);
        });

        it("claims nothing for another tab the tile shows when that tab's step ends", async () => {
          const { claimsSince, rerender } = await movedOn();

          await rerender(state, 1, { ...away, tabId: "tab-2" });
          await rerender(state, 1, { ...ended, tabId: "tab-2" });

          expect(claimsSince()).toEqual([]);
        });

        it("claims nothing once it has a size if no step held its opening back", async () => {
          desktopWindowId.value = windowId;
          vi.spyOn(document, "hasFocus").mockReturnValue(true);
          layout.width = 0;
          const { reports, rerender } = await mount(state, idle);
          await rerender(state, 1, ended);

          layout.width = FULL.width;
          await settle();

          expect(reports()).not.toEqual([]);
          expect(reports().filter((report) => report.claim)).toEqual([]);
        });

        it("claims nothing when the step ends if nobody ever focused it", async () => {
          desktopWindowId.value = windowId;
          vi.spyOn(document, "hasFocus").mockReturnValue(true);
          const { reports, rerender } = await mount(state, away);

          await rerender(state, 1, ended);

          expect(reports().filter((report) => report.claim)).toEqual([]);
        });
      },
    );

    it("sends no Fit after a size the person picks while the opening is still owed", async () => {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      layout.width = 0;
      const { calls, reports, rerender } = await mount(DEFAULT_SIZE, {
        ...LOCAL,
        agentDriven: true,
      });
      await rerender(DEFAULT_SIZE, 1, LOCAL);
      await openRow();
      pickFromMenu(/iPhone SE/);
      await settle();
      expect(calls.setViewport).toHaveBeenCalledTimes(1);

      layout.width = FULL.width;
      await settle();

      expect(reports()).not.toEqual([]);
      expect(reports().filter((report) => report.claim)).toEqual([]);
    });
  });

  it("paints the agent's size scaled into the pane while an agent holds the size", async () => {
    await mount(fixedState(false, 1, { width: 746, height: 1264 }), {
      ...LOCAL,
      agentDriven: true,
    });

    expect(screen.getByTestId("guest").textContent).toBe("746x1264");
    const width = parseFloat(layout.surface?.style.width ?? "");
    const height = parseFloat(layout.surface?.style.height ?? "");
    expect(scale()).toBeLessThan(1);
    expect(width).toBeCloseTo(746 * scale(), 1);
    expect(height).toBeCloseTo(1264 * scale(), 1);
  });

  it.each([
    { name: "a host at 2.10", sharedInput: true, disabled: "false" },
    { name: "a host below 2.10", sharedInput: false, disabled: "true" },
  ])(
    "reports inputDisabled $disabled on an agent-driven tab this viewer does not hold, with no Take over button ($name)",
    async ({ sharedInput, disabled }) => {
      await mount(fixedState(false, 1, { width: 390, height: 844 }), {
        ...LOCAL,
        agentDriven: true,
        sharedInput,
      });

      expect(screen.getByTestId("input-disabled").textContent).toBe(disabled);
      expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
    },
  );

  it("advertises the unchanged geometry once on reconnect with the row open", async () => {
    const { calls, reports, rerender } = await mount(fitState(true, 1), LOCAL);
    await openRow();
    calls.reportViewport.mockClear();

    await rerender(fitState(true, 1), 2, LOCAL);

    expect(reports()).toMatchObject([{ claim: false, geometry: FULL }]);
    expect(calls.setViewport).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "a fixed tab",
      state: fixedState(true, 1, { width: 390, height: 844 }),
      row: false,
    },
    { name: "an open responsive row", state: fitState(true, 1), row: true },
  ])(
    "leaves the page alone while Find appears and disappears over $name",
    async ({ state, row }) => {
      useTileFindStore.getState().resetForTests();
      const { calls, reports } = await mount(state, LOCAL);
      if (row) await openRow();
      const before = reports().length;

      act(() => {
        useTileFindStore.getState().openForTile(FIND_NODE.instanceId);
      });
      await settle();
      expect(screen.getByRole("button", { name: "Close find" })).toBeTruthy();
      act(() => {
        useTileFindStore.getState().close(FIND_NODE.instanceId);
      });
      await settle();

      expect(screen.queryByRole("button", { name: "Close find" })).toBeNull();
      expect(reports()[0]?.geometry).toMatchObject(FULL);
      expect(reports()).toHaveLength(before);
      expect(calls.setViewport).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: "a dismissed row in Fit", state: fitState(true, 1) },
    {
      name: "a fixed size",
      state: fixedState(true, 1, { width: 390, height: 844 }),
    },
  ])(
    "changes only the preview when a notice comes and goes over $name",
    async ({ state }) => {
      const stream = { ...LOCAL, native: false };
      const { calls, reports, rerender } = await mount(state, stream);
      const without = scale();

      await rerender(state, 1, { ...stream, notice: true });
      expect(screen.getByTestId("notice")).toBeTruthy();
      expect(scale()).toBeLessThan(without);

      await rerender(state, 1, stream);
      expect(scale()).toBe(without);
      expect(calls.setViewport).not.toHaveBeenCalled();
      expect(reports()).toHaveLength(1);
      expect(reports()[0]?.geometry).toMatchObject(FULL);
    },
  );

  /** Widths this tile painted or asked its guest for in every commit after its first claim. */
  function widthsAfterClaim(): number[] {
    const claimed = layout.log.indexOf("claim");
    expect(claimed).toBeGreaterThanOrEqual(0);
    const commits = layout.log
      .slice(claimed + 1)
      .flatMap((entry) => (entry === "claim" ? [] : [entry]));
    expect(commits.length).toBeGreaterThan(0);
    return commits
      .flatMap((entry) => [entry.guest, entry.painted, entry.frame])
      .filter(
        (width): width is number => width !== null && !Number.isNaN(width),
      );
  }

  const MINE = { width: 301, height: FULL.height };
  const staleOther = (revision: number): BrowserViewportState =>
    fitState(false, revision);

  it.each([
    { name: "stale at mount", first: staleOther(1), then: null },
    {
      name: "stale after no owner",
      first: { ...fitState(true, 1), fitOwnerId: null, applied: null },
      then: staleOther(2),
    },
    { name: "stale after no state", first: null, then: staleOther(2) },
  ])(
    "shows only this viewer's Fit from its opening claim until confirmed, never another holder's size ($name)",
    async ({ first, then }) => {
      layout.width = MINE.width;
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const { reports, rerender } = await mount(first, LOCAL);
      if (then !== null) await rerender(then, 1, LOCAL);
      expect(layout.log).not.toContainEqual(
        expect.objectContaining({ guest: FULL.width }),
      );

      expect(reports().filter((report) => report.claim)).toMatchObject([
        { geometry: MINE },
      ]);
      expect(screen.getByTestId("guest").textContent).toBe("none");
      expect(widthsAfterClaim()).not.toContain(FULL.width);

      await rerender(
        { ...fitState(true, 3), applied: { ...MINE, dpr: 1 } },
        1,
        LOCAL,
      );
      expect(widthsAfterClaim()).not.toContain(FULL.width);

      // Another viewer taking the tab afterwards is genuine and still wins.
      await rerender(staleOther(4), 1, LOCAL);
      expect(screen.getByTestId("guest").textContent).toBe("373x632");
    },
  );

  it("follows a real other holder in a background mount until this viewer claims", async () => {
    layout.width = MINE.width;
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { reports } = await mount(staleOther(1), {
      ...LOCAL,
      focused: false,
    });

    expect(reports().filter((report) => report.claim)).toEqual([]);
    expect(screen.getByTestId("guest").textContent).toBe("373x632");

    fireEvent.pointerDown(screen.getByTestId("page"));
    await settle();

    expect(reports().filter((report) => report.claim)).toMatchObject([
      { geometry: MINE },
    ]);
    expect(screen.getByTestId("guest").textContent).toBe("none");
    expect(widthsAfterClaim()).not.toContain(FULL.width);
  });

  const IPHONE_SE = { mode: "fixed", width: 375, height: 667 };

  it("keeps the renderer on the previous Fit through a preset claim and holder echo before any native apply", async () => {
    layout.width = 301;
    const previous = fitState(false, 1);
    const { calls, reports, rerender } = await mount(previous, LOCAL);
    const held = Promise.withResolvers<void>();
    calls.setViewport.mockImplementation(() => held.promise);
    await openRow();

    pickFromMenu(/iPhone SE/);
    await settle();
    // The host publishes the holder before it applies the fixed size.
    await rerender({ ...previous, fitOwnerId: VIEWER, revision: 2 }, 1, LOCAL);

    expect(reports().filter((report) => report.claim)).toMatchObject([
      { geometry: { width: 301 } },
    ]);
    expect(calls.setViewport).toHaveBeenCalledWith(
      "session-1",
      "tab-1",
      IPHONE_SE,
    );
    const guests = layout.log
      .slice(layout.log.indexOf("claim") + 1)
      .flatMap((entry) => (entry === "claim" ? [] : [entry.guest]));
    expect(guests.length).toBeGreaterThan(0);
    for (const guest of guests) expect(guest).toBe(FULL.width);

    held.resolve();
    await rerender(fixedState(true, 3, { width: 375, height: 667 }), 1, LOCAL);
    expect(screen.getByTestId("guest").textContent).toBe("375x667");
  });

  it("sends Fit to pane after an earlier preset whose reply is still pending", async () => {
    const setup = { ...LOCAL, native: false };
    const { calls, rerender } = await mount(fitState(true, 1), setup);
    const preset = Promise.withResolvers<void>();
    const fit = Promise.withResolvers<void>();
    calls.setViewport
      .mockReturnValueOnce(preset.promise)
      .mockReturnValueOnce(fit.promise);
    await openRow();
    pickFromMenu(/iPhone SE/);
    await settle();

    pickFromMenu("Fit to pane");
    await settle();
    expect(calls.setViewport.mock.calls.map(([, , intent]) => intent)).toEqual([
      IPHONE_SE,
      { mode: "fit" },
    ]);

    preset.resolve();
    await rerender(fixedState(true, 2, { width: 375, height: 667 }), 1, setup);
    fit.resolve();
    await rerender(fitState(true, 3), 1, setup);
    expect(
      screen.queryByRole("button", { name: "Viewport dimensions" }),
    ).toBeNull();
  });

  it("keeps preview controls usable on an agent-held fixed tab and scales locally", async () => {
    const { calls, reports } = await mount(
      fixedState(false, 1, { width: 390, height: 844 }),
      { ...LOCAL, agentDriven: true },
    );
    calls.reportViewport.mockClear();
    await openRow();

    for (const name of [
      "Preview scale",
      "Viewport dimensions",
      "Lock aspect ratio",
    ])
      expect(screen.getByRole("button", { name }).matches(":disabled")).toBe(
        false,
      );
    expect(
      screen
        .getByRole("spinbutton", { name: "Viewport width" })
        .matches(":disabled"),
    ).toBe(true);

    act(() => {
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Preview scale" }),
        {
          button: 0,
        },
      );
    });
    act(() => {
      fireEvent.click(screen.getByRole("menuitemradio", { name: "50%" }));
    });
    await settle();

    expect(scale()).toBe(0.5);
    expect(calls.setViewport).not.toHaveBeenCalled();
    expect(reports()).toEqual([]);

    fireEvent.click(
      screen.getByRole("button", { name: "Close size controls" }),
    );
    await settle();

    expect(
      screen.queryByRole("spinbutton", { name: "Viewport width" }),
    ).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Responsive viewport" }),
    );
    expect(calls.setViewport).not.toHaveBeenCalled();
    expect(reports()).toEqual([]);
  });

  describe("a Fit from a fixed size's editor that is still in flight", () => {
    const responsive = (): HTMLElement =>
      screen.getByRole("button", { name: "Responsive viewport" });
    const closeButton = (): HTMLElement | null =>
      screen.queryByRole("button", { name: "Close size controls" });

    async function mountWithFitInFlight() {
      const mounted = await mount(
        fixedState(true, 1, { width: 390, height: 844 }),
        LOCAL,
      );
      const fit = Promise.withResolvers<void>();
      mounted.calls.setViewport.mockReturnValueOnce(fit.promise);
      await openRow();
      pickFromMenu("Fit to pane");
      await settle();
      expect(mounted.calls.setViewport).toHaveBeenCalledTimes(1);
      expect(mounted.calls.setViewport).toHaveBeenCalledWith(
        "session-1",
        "tab-1",
        { mode: "fit" },
      );
      return { ...mounted, fit };
    }

    it("keeps the editor open, and closes it with the Fit's own answer", async () => {
      const { calls, rerender, fit } = await mountWithFitInFlight();
      expect(closeButton()).not.toBeNull();

      fit.resolve();
      await rerender(fitState(true, 2), 1, LOCAL);

      expect(closeButton()).toBeNull();
      expect(
        screen.queryByRole("spinbutton", { name: "Viewport width" }),
      ).toBeNull();
      expect(document.activeElement).toBe(responsive());
      expect(calls.setViewport).toHaveBeenCalledTimes(1);
    });

    it("leaves an editor reopened from the same trigger open, with its focused field", async () => {
      const { calls, fit } = await mountWithFitInFlight();

      fireEvent.click(
        screen.getByRole("button", { name: "Close size controls" }),
      );
      await settle();
      expect(closeButton()).toBeNull();
      await openRow();
      const width = screen.getByRole("spinbutton", { name: "Viewport width" });
      act(() => width.focus());
      expect(document.activeElement).toBe(width);

      fit.resolve();
      await settle();

      expect(closeButton()).not.toBeNull();
      expect(screen.getByRole("spinbutton", { name: "Viewport width" })).toBe(
        width,
      );
      expect(document.activeElement).toBe(width);
      expect(calls.setViewport).toHaveBeenCalledTimes(1);
    });

    function PairedTile(props: {
      readonly tabId: string;
      readonly instanceId: string;
      readonly testId: string;
    }): ReactElement {
      const viewport = useBrowserViewport({
        hostId: "host-1",
        sessionId: "session-1",
        tabId: props.tabId,
        instanceId: props.instanceId,
        registrationId: null,
        visible: true,
        disabled: false,
        pageZoom: 1,
        native: true,
      });
      return (
        <section data-testid={props.testId}>
          <BrowserTileToolbar
            controller={tileController(viewport.controller)}
            loading={false}
            pictureInPicture={null}
          />
          <BrowserViewportFrame
            controlsDisabled={false}
            viewport={viewport}
            surfaceRef={null}
            focusTarget={null}
            keyboardPanRef={null}
          >
            <div />
          </BrowserViewportFrame>
        </section>
      );
    }

    it("leaves another tile's focused size field alone when this tile's Fit answers", async () => {
      const VIEWER_B = JSON.stringify(["window-a", "tile-b"]);
      const stateA = fixedState(true, 1, { width: 390, height: 844 });
      const stateB: BrowserViewportState = {
        ...fixedState(true, 1, { width: 360, height: 640 }),
        tabId: "tab-2",
        fitOwnerId: VIEWER_B,
      };
      const setViewport = vi.fn<BrowserSessionsState["setViewport"]>(() =>
        Promise.resolve(),
      );
      const fit = Promise.withResolvers<void>();
      setViewport.mockReturnValueOnce(fit.promise);
      const sessions: BrowserSessionsState = {
        ...sessionsState(setViewport, stateA, vi.fn(), true),
        viewports: { "tab-1": stateA, "tab-2": stateB },
        items: [
          sessionInfo({
            sessionId: "session-1",
            hostId: "host-1",
            openedBy: "user",
            tabs: [
              tabInfo({ tabId: "tab-1", agentDriven: false }),
              tabInfo({ tabId: "tab-2", agentDriven: false }),
            ],
          }),
        ],
      };
      coordinatorSnapshot.value = sessions;
      render(
        <QueryClientProvider client={new QueryClient()}>
          <BrowserSessionsContext.Provider value={sessions}>
            <PaneSurfaceActivityContext.Provider
              value={{ visible: true, focused: true }}
            >
              {[
                { tabId: "tab-1", instanceId: "chrome-tile", testId: "tile-a" },
                { tabId: "tab-2", instanceId: "tile-b", testId: "tile-b" },
              ].map((tile) => (
                <TileFindScope
                  key={tile.testId}
                  node={{ ...FIND_NODE, instanceId: `find-${tile.testId}` }}
                  viewTabId="view-tab"
                  tileId={tile.testId}
                  epicId="epic-1"
                  isActive
                >
                  <PairedTile {...tile} />
                </TileFindScope>
              ))}
            </PaneSurfaceActivityContext.Provider>
          </BrowserSessionsContext.Provider>
        </QueryClientProvider>,
      );
      await settle();
      const tileA = within(screen.getByTestId("tile-a"));
      const tileB = within(screen.getByTestId("tile-b"));
      const pressToggle = async (tile: typeof tileA): Promise<void> => {
        const toggle = tile.getByRole("button", {
          name: "Responsive viewport",
        });
        fireEvent.focus(toggle);
        fireEvent.pointerDown(toggle, { button: 0 });
        fireEvent.click(toggle);
        await settle();
      };

      await pressToggle(tileA);
      pickFromMenu("Fit to pane");
      await settle();
      expect(setViewport).toHaveBeenCalledExactlyOnceWith(
        "session-1",
        "tab-1",
        {
          mode: "fit",
        },
      );
      await pressToggle(tileB);
      const width = tileB.getByRole("spinbutton", { name: "Viewport width" });
      act(() => width.focus());

      fit.resolve();
      await settle();

      expect(document.activeElement).toBe(width);
      expect(
        tileA.queryByRole("button", { name: "Close size controls" }),
      ).toBeNull();
    });

    it("does not pull focus back to the trigger after Close alone", async () => {
      const { calls, fit } = await mountWithFitInFlight();

      fireEvent.click(
        screen.getByRole("button", { name: "Close size controls" }),
      );
      await settle();
      expect(document.activeElement).toBe(responsive());
      const more = screen.getByRole("button", {
        name: "More browser controls",
      });
      act(() => more.focus());
      expect(document.activeElement).toBe(more);

      fit.resolve();
      await settle();

      expect(document.activeElement).toBe(more);
      expect(closeButton()).toBeNull();
      expect(calls.setViewport).toHaveBeenCalledTimes(1);
    });
  });
});
