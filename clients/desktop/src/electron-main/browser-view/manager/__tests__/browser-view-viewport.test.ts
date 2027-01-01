import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { BrowserViewportGeometry } from "@traycer/protocol/host/browser/viewport";
import type { MouseInputEvent, Point } from "electron";
import type {
  BrowserViewElectronViewport,
  BrowserViewNativeTabCapability,
} from "@traycer-clients/shared/platform/browser-view";
import type { BrowserAnnotationTheme } from "../../../../ipc-contracts/browser-annotation-types";
import {
  GUEST_FRAMES_KEY,
  PRELOAD_WORLD_ID,
} from "../../../../ipc-contracts/guest-frames";
import { GUEST_FRAME_PRESS_CHANNEL } from "../../../../ipc-contracts/guest-frame-press-channel";
import { log } from "../../../app/logger";
import { RunnerHostEvent } from "../../../../ipc-contracts/ipc-channels";
import {
  ANNOTATION_BINDING_NAME,
  callGuestHook,
} from "../../annotation/browser-annotation-overlay-script";
import type {
  BrowserViewWebContents,
  BrowserViewWebSource,
} from "../../browser-view-port";
import type { BrowserDebugLease } from "../../debug/browser-debug-session";
import {
  commandKey,
  FakeWebContents,
  type RecordedCommand,
} from "../../debug/__tests__/browser-debug-session-test-support";
import { isRecord } from "../../guards";
import {
  requireSurface,
  toTileKey,
  type BrowserViewEntry,
  type BrowserViewSend,
} from "../browser-view-entry";
import { BrowserViewAgentFocus } from "../browser-view-agent-focus";
import { BrowserViewAnnotationHost } from "../browser-view-annotation-host";
import { BrowserViewChords } from "../browser-view-chords";
import { BrowserViewEntryFactory } from "../browser-view-entry-factory";
import { BrowserViewFind } from "../browser-view-find";
import { BrowserViewGuestThrottling } from "../browser-view-guest-throttling";
import {
  BrowserViewMouseAim,
  type AimedMouse,
} from "../browser-view-mouse-aim";
import { BrowserViewPopups } from "../browser-view-popups";
import { BrowserViewUserActivation } from "../browser-view-user-activation";
import {
  BrowserViewEntryRegistry,
  type BrowserViewEntryKey,
} from "../browser-view-entry-registry";
import { BrowserViewDebugSessions } from "../debug-session-for";
import { BrowserViewDrawHolds } from "../browser-view-draw-holds";
import { NativeBrowserViewLifecycle } from "../native-browser-view-lifecycle";
import { BrowserViewViewport } from "../browser-view-viewport";
import {
  holdBackgroundRendering,
  isBackgroundRenderingRequired,
  type BackgroundRenderingTarget,
} from "../../../windows/background-rendering";

class RejectingWebContents extends FakeWebContents {
  executeJavaScript(_script: string, _userGesture: boolean): Promise<unknown> {
    return Promise.reject(new Error("initial geometry script rejected"));
  }
}

class ReadbackWebContents extends FakeWebContents {
  constructor(
    private readonly geometry: BrowserViewportGeometry,
    private readonly operations: string[] | undefined,
  ) {
    super();
  }

  executeJavaScript(_script: string, _userGesture: boolean): Promise<unknown> {
    this.operations?.push("measurement");
    return Promise.resolve(this.geometry);
  }
}

class DelayedLayoutWebContents extends FakeWebContents {
  prePresentationReads = 0;
  postPresentationReads = 0;

  constructor(
    private readonly starting: BrowserViewportGeometry,
    private readonly laidOut: BrowserViewportGeometry,
    private readonly laidOutOnPostRead: number,
    private readonly hasPresented: () => boolean,
  ) {
    super();
  }

  executeJavaScript(_script: string, _userGesture: boolean): Promise<unknown> {
    if (!this.hasPresented()) {
      this.prePresentationReads += 1;
      return Promise.resolve(this.starting);
    }
    this.postPresentationReads += 1;
    return Promise.resolve(
      this.postPresentationReads >= this.laidOutOnPostRead
        ? this.laidOut
        : this.starting,
    );
  }
}

class ZoomScaledReadbackWebContents extends FakeWebContents {
  private zoom = 1;

  constructor(private geometry: BrowserViewportGeometry) {
    super();
  }

  present(width: number, height: number): void {
    this.geometry = { ...this.geometry, width, height };
  }

  executeJavaScript(_script: string, _userGesture: boolean): Promise<unknown> {
    return Promise.resolve({
      ...this.geometry,
      width: Math.round(this.geometry.width / this.zoom),
      height: Math.round(this.geometry.height / this.zoom),
    });
  }

  getZoomFactor(): number {
    return this.zoom;
  }

  setZoomFactor(zoom: number): void {
    this.zoom = zoom;
  }
}

/** How often the page was asked whether another is embedded at a point. */
function pointAsks(
  scripts: MockInstance<
    BrowserViewWebContents["executeJavaScriptInIsolatedWorld"]
  >,
): number {
  return scripts.mock.calls.filter(([, sources]) =>
    sources.some((source) => source.code.includes("isFrameAt(")),
  ).length;
}

function createEntry(webContents: BrowserViewWebContents): BrowserViewEntry {
  const key: BrowserViewEntryKey = {
    windowId: "window-1",
    viewTabId: "view-tab-1",
    paneId: "pane-1",
    tileInstanceId: "tile-1",
    pageSessionId: "page-1",
  };
  const capability: BrowserViewNativeTabCapability = {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    registrationId: "registration-1",
  };
  const lifecycle = new NativeBrowserViewLifecycle();
  lifecycle.completeProvisioning(capability, null);
  lifecycle.accept();
  return {
    surface: key,
    surfaceBindingId: "binding-1",
    guestKey: "guest-1",
    identity: {
      key: capability,
      ...capability,
      lifecycleWindowId: "window-1",
      ensuredOnConnectionId: null,
      lifecycle,
    },
    profile: "primary",
    partition: "persist:traycer-browser",
    webContents,
    listeners: {},
    desiredVisible: true,
    requestedUrl: "https://example.test/",
    currentUrl: "https://example.test/",
    currentTitle: "Example",
    status: "ready",
    statusReason: null,
    navigationAttempt: 0,
    findState: {
      appRequestId: 0,
      query: "",
      matchCase: false,
      sessionsByElectronRequestId: new Map(),
    },
    certificateError: null,
    debugSession: null,
    seedLease: null,
    agentCdpLease: null,
    annotationSession: null,
    devToolsWindow: null,
    rendererResetPending: false,
    internalNavigation: false,
    succeededByReplacement: false,
    closePromise: null,
  };
}

function viewportInput(): BrowserViewElectronViewport {
  const geometry: BrowserViewportGeometry = {
    width: 390,
    height: 844,
    dpr: 1,
  };
  return {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    registrationId: "registration-1",
    connectionId: "connection-1",
    revision: 1,
    intent: { mode: "fixed", width: 390, height: 844 },
    geometry,
    touch: false,
    remoteHolder: false,
  };
}

function createAcknowledgingViewport(
  entries: BrowserViewEntryRegistry<BrowserViewEntry>,
  annotations: BrowserViewAnnotationHost,
  order: string[],
  isScreenLocked: () => boolean,
  isWindowHeldDrawing: (windowId: string) => boolean,
  holdWindowDrawing: (windowId: string) => { release(): void },
): BrowserViewViewport {
  const send: BrowserViewSend = (windowId, channel, payload) => {
    if (channel !== RunnerHostEvent.browserViewGuestViewportRequested)
      return true;
    if (
      typeof payload !== "object" ||
      payload === null ||
      !("requestId" in payload) ||
      typeof payload.requestId !== "string" ||
      !("registrationId" in payload) ||
      typeof payload.registrationId !== "string" ||
      !("revision" in payload) ||
      typeof payload.revision !== "number"
    )
      return false;
    order.push("presentation");
    const { requestId, registrationId, revision } = payload;
    // The renderer answers after a drawn frame, never inside the send.
    queueMicrotask(() => {
      viewport.reportPresentation(windowId, {
        requestId,
        registrationId,
        revision,
        applied: true,
        squeeze: 1,
        corner: { x: 0, y: 0 },
      });
    });
    return true;
  };
  const viewport = new BrowserViewViewport(
    entries,
    annotations,
    new BrowserViewDrawHolds(send),
    send,
    isScreenLocked,
    isWindowHeldDrawing,
    holdWindowDrawing,
  );
  return viewport;
}

const SCREEN_LOCKED_MESSAGE =
  "The screen is locked, so the browser cannot show a new viewport until it is unlocked.";

function createUnacknowledgedViewport(
  readback: BrowserViewportGeometry,
  isScreenLocked: () => boolean,
  acknowledgePresentations: boolean,
  customWebContents: BrowserViewWebContents | null,
): {
  readonly entry: BrowserViewEntry;
  readonly viewport: BrowserViewViewport;
  readonly presentedIntents: unknown[];
  readonly drawingHolds: string[];
  readonly releases: string[];
  readonly guestDrawEvents: string[];
  readonly isGuestHeldDrawn: () => boolean;
} {
  const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
  const presentedIntents: unknown[] = [];
  const drawingHolds: string[] = [];
  const releases: string[] = [];
  const guestDrawEvents: string[] = [];
  let activeGuestHolds = 0;
  const send: BrowserViewSend = (windowId, channel, payload) => {
    if (channel === RunnerHostEvent.browserViewGuestDrawHoldRequested) {
      activeGuestHolds += 1;
      guestDrawEvents.push("guest-hold");
      return true;
    }
    if (channel === RunnerHostEvent.browserViewGuestDrawHoldReleased) {
      activeGuestHolds = Math.max(0, activeGuestHolds - 1);
      guestDrawEvents.push("guest-release");
      return true;
    }
    if (
      channel === RunnerHostEvent.browserViewGuestViewportRequested &&
      typeof payload === "object" &&
      payload !== null &&
      "intent" in payload
    ) {
      if (
        customWebContents instanceof ZoomScaledReadbackWebContents &&
        "width" in payload &&
        typeof payload.width === "number" &&
        "height" in payload &&
        typeof payload.height === "number"
      )
        customWebContents.present(payload.width, payload.height);
      presentedIntents.push(payload.intent);
      if (
        acknowledgePresentations &&
        "requestId" in payload &&
        typeof payload.requestId === "string" &&
        "registrationId" in payload &&
        typeof payload.registrationId === "string" &&
        "revision" in payload &&
        typeof payload.revision === "number"
      ) {
        const requestId = payload.requestId;
        const registrationId = payload.registrationId;
        const revision = payload.revision;
        queueMicrotask(() => {
          viewport.reportPresentation(windowId, {
            requestId,
            registrationId,
            revision,
            applied: true,
            squeeze: 1,
            corner: { x: 0, y: 0 },
          });
        });
      }
    }
    return true;
  };
  const drawHolds = new BrowserViewDrawHolds(send);
  const annotations = new BrowserViewAnnotationHost({
    entries,
    debugSessions: new BrowserViewDebugSessions({
      onDetached: () => undefined,
      isOnScreen: () => false,
      isPageChanging: () => false,
    }),
    send: () => false,
    drawHolds,
  });
  const viewport = new BrowserViewViewport(
    entries,
    annotations,
    drawHolds,
    send,
    isScreenLocked,
    () => false,
    (windowId) => {
      drawingHolds.push(windowId);
      return { release: () => releases.push(windowId) };
    },
  );
  const entry = createEntry(
    customWebContents ?? new ReadbackWebContents(readback, undefined),
  );
  entries.register(entry);
  return {
    entry,
    viewport,
    presentedIntents,
    drawingHolds,
    releases,
    guestDrawEvents,
    isGuestHeldDrawn: () => activeGuestHolds > 0,
  };
}

/** Acknowledges every presentation, refusing a Fit and applying a fixed size. */
function createFitRefusingViewport(readback: BrowserViewportGeometry): {
  readonly entry: BrowserViewEntry;
  readonly viewport: BrowserViewViewport;
  readonly presentedIntents: unknown[];
} {
  const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
  const drawHolds = new BrowserViewDrawHolds(() => false);
  const annotations = new BrowserViewAnnotationHost({
    entries,
    debugSessions: new BrowserViewDebugSessions({
      onDetached: () => undefined,
      isOnScreen: () => false,
      isPageChanging: () => false,
    }),
    send: () => false,
    drawHolds,
  });
  const presentedIntents: unknown[] = [];
  let viewport: BrowserViewViewport;
  viewport = new BrowserViewViewport(
    entries,
    annotations,
    drawHolds,
    (windowId, channel, payload) => {
      if (channel !== RunnerHostEvent.browserViewGuestViewportRequested)
        return true;
      if (
        typeof payload !== "object" ||
        payload === null ||
        !("requestId" in payload) ||
        typeof payload.requestId !== "string" ||
        !("registrationId" in payload) ||
        typeof payload.registrationId !== "string" ||
        !("revision" in payload) ||
        typeof payload.revision !== "number" ||
        !("intent" in payload) ||
        typeof payload.intent !== "object" ||
        payload.intent === null ||
        !("mode" in payload.intent)
      )
        return false;
      presentedIntents.push(payload.intent);
      viewport.reportPresentation(windowId, {
        requestId: payload.requestId,
        registrationId: payload.registrationId,
        revision: payload.revision,
        applied: payload.intent.mode === "fixed",
        squeeze: 1,
        corner: { x: 0, y: 0 },
      });
      return true;
    },
    () => false,
    () => false,
    () => ({ release: () => undefined }),
  );
  const entry = createEntry(new ReadbackWebContents(readback, undefined));
  entries.register(entry);
  return { entry, viewport, presentedIntents };
}

describe("BrowserViewViewport", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("preserves the first geometry script error instead of masking it in rollback", async () => {
    const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
    const debugSessions = new BrowserViewDebugSessions({
      onDetached: () => undefined,
      isOnScreen: () => false,
      isPageChanging: () => false,
    });
    const drawHolds = new BrowserViewDrawHolds(() => false);
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions,
      send: () => false,
      drawHolds,
    });
    const viewport = new BrowserViewViewport(
      entries,
      annotations,
      drawHolds,
      () => false,
      () => false,
      () => false,
      () => ({ release: () => undefined }),
    );
    const entry = createEntry(new RejectingWebContents());
    entries.register(entry);

    await expect(viewport.apply(entry, viewportInput())).rejects.toThrow(
      "initial geometry script rejected",
    );
  });

  it("waits for the device metrics clear before presentation and measurement", async () => {
    const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
    const debugSessions = new BrowserViewDebugSessions({
      onDetached: () => undefined,
      isOnScreen: () => false,
      isPageChanging: () => false,
    });
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions,
      send: () => false,
      drawHolds: new BrowserViewDrawHolds(() => false),
    });
    const readback: BrowserViewportGeometry = {
      width: 412,
      height: 732,
      dpr: 1.25,
    };
    const order: string[] = [];
    const webContents = new ReadbackWebContents(readback, order);
    const viewport = createAcknowledgingViewport(
      entries,
      annotations,
      order,
      () => false,
      () => false,
      () => ({ release: () => undefined }),
    );
    const entry = createEntry(webContents);
    // Only a tab something holds a debugger lease on has an override to clear.
    await debugSessions.ensure(entry).acquire().ready();
    const input = {
      ...viewportInput(),
      intent: { mode: "fixed", width: 412, height: 732 },
      geometry: { width: 412, height: 732, dpr: 1 },
    } satisfies BrowserViewElectronViewport;
    entries.register(entry);
    await expect(viewport.apply(entry, input)).resolves.toEqual(readback);
    order.length = 0;

    let clearSentResolve!: () => void;
    const clearSent = new Promise<void>((resolve) => {
      clearSentResolve = resolve;
    });
    webContents.debugger.deferResponse(
      "Emulation.clearDeviceMetricsOverride",
      undefined,
    );
    webContents.debugger.onSendCommand = (command) => {
      order.push(`debug:${command.method}`);
      if (command.method === "Emulation.clearDeviceMetricsOverride") {
        clearSentResolve();
      }
    };
    const applying = viewport.apply(entry, { ...input, revision: 2 });
    await clearSent;
    expect(order).toEqual(["debug:Emulation.clearDeviceMetricsOverride"]);
    webContents.debugger.resolveResponse(
      "Emulation.clearDeviceMetricsOverride",
      undefined,
      {},
    );
    await expect(applying).resolves.toEqual(readback);
    const clearIndex = order.indexOf(
      "debug:Emulation.clearDeviceMetricsOverride",
    );
    const presentationIndex = order.indexOf("presentation");
    const measurementIndex = order.indexOf("measurement");
    expect(clearIndex).toBeGreaterThanOrEqual(0);
    expect(presentationIndex).toBeGreaterThan(clearIndex);
    expect(measurementIndex).toBeGreaterThan(presentationIndex);
    expect(
      webContents.debugger.commands.some(
        (command) => command.method === "Emulation.setDeviceMetricsOverride",
      ),
    ).toBe(false);
  });

  it("fits a tab with no debugger lease without attaching one", async () => {
    const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions: new BrowserViewDebugSessions({
        onDetached: () => undefined,
        isOnScreen: () => false,
        isPageChanging: () => false,
      }),
      send: () => false,
      drawHolds: new BrowserViewDrawHolds(() => false),
    });
    const readback: BrowserViewportGeometry = {
      width: 800,
      height: 600,
      dpr: 1,
    };
    const webContents = new ReadbackWebContents(readback, undefined);
    const viewport = createAcknowledgingViewport(
      entries,
      annotations,
      [],
      () => false,
      () => false,
      () => ({ release: () => undefined }),
    );
    const entry = createEntry(webContents);
    entries.register(entry);

    await expect(
      viewport.apply(entry, {
        ...viewportInput(),
        intent: { mode: "fit" },
        geometry: readback,
      }),
    ).resolves.toEqual(readback);
    expect(webContents.debugger.attached).toBe(false);
    expect(webContents.debugger.commands).toEqual([]);
  });

  it("reads back a remote holder viewport without waiting for a drawn frame", async () => {
    const readback: BrowserViewportGeometry = {
      width: 720,
      height: 540,
      dpr: 2,
    };
    const { entry, viewport, presentedIntents, drawingHolds, releases } =
      createUnacknowledgedViewport(readback, () => true, true, null);
    await expect(
      viewport.apply(entry, {
        ...viewportInput(),
        intent: { mode: "fit" },
        geometry: readback,
        remoteHolder: true,
      }),
    ).resolves.toEqual(readback);
    expect(presentedIntents).toEqual([{ mode: "fit" }]);
    expect(releases).toEqual([]);
    expect(drawingHolds).toEqual([]);
  });

  it.each([
    { remoteHolder: true, width: 390, height: 844 },
    { remoteHolder: false, width: 260, height: 563 },
  ])(
    "keeps Fit at $width by $height after navigating to 150% zoom with remoteHolder=$remoteHolder",
    async ({ remoteHolder, width, height }) => {
      const input = viewportInput();
      const webContents = new ZoomScaledReadbackWebContents(input.geometry);
      const { viewport, entry } = createUnacknowledgedViewport(
        input.geometry,
        () => false,
        true,
        webContents,
      );
      await viewport.apply(entry, {
        ...input,
        intent: { mode: "fit" },
        remoteHolder,
      });

      webContents.setZoomFactor(1.5);
      await viewport.refreshAfterNavigation(entry);

      expect(webContents.getZoomFactor()).toBe(1.5);
      const css = await webContents.executeJavaScript("", false);
      expect(css).toMatchObject({ width, height });
    },
  );

  it.each([
    { zoom: 1.5, applied: 1.5 },
    // 390 CSS pixels need 97.5 native pixels at this zoom.
    { zoom: 0.25, applied: 1 },
  ])(
    "uses zoom $applied for a fixed remote size after navigating to a site at $zoom",
    async ({ zoom, applied }) => {
      const input = { ...viewportInput(), remoteHolder: true };
      const webContents = new ZoomScaledReadbackWebContents(input.geometry);
      const held = createUnacknowledgedViewport(
        input.geometry,
        () => false,
        true,
        webContents,
      );
      await held.viewport.apply(held.entry, input);
      webContents.setZoomFactor(zoom);
      await expect(
        held.viewport.refreshAfterNavigation(held.entry),
      ).resolves.toBe(zoom !== applied);
      expect(webContents.getZoomFactor()).toBe(applied);
    },
  );

  it("accepts the nearest size a remote Fit can get when device pixels round it", async () => {
    const requested: BrowserViewportGeometry = {
      width: 720,
      height: 540,
      dpr: 2,
    };
    const nearest: BrowserViewportGeometry = {
      width: 719,
      height: 541,
      dpr: 2,
    };
    const { entry, viewport } = createUnacknowledgedViewport(
      nearest,
      () => false,
      true,
      null,
    );

    await expect(
      viewport.apply(entry, {
        ...viewportInput(),
        intent: { mode: "fit" },
        geometry: requested,
        remoteHolder: true,
      }),
    ).resolves.toEqual(nearest);
  });

  it("still requires the exact size for a fixed remote viewport", async () => {
    const requested: BrowserViewportGeometry = {
      width: 720,
      height: 540,
      dpr: 2,
    };
    const { entry, viewport } = createUnacknowledgedViewport(
      { width: 719, height: 540, dpr: 2 },
      () => false,
      true,
      null,
    );

    await expect(
      viewport.apply(entry, {
        ...viewportInput(),
        intent: { mode: "fixed", width: 720, height: 540 },
        geometry: requested,
        remoteHolder: true,
      }),
    ).rejects.toThrow("cannot be represented exactly");
  });

  it("does not wait for a frame while the screen is locked", async () => {
    vi.useFakeTimers();
    const readback: BrowserViewportGeometry = {
      width: 800,
      height: 600,
      dpr: 1,
    };
    const { entry, viewport, presentedIntents, releases } =
      createUnacknowledgedViewport(readback, () => true, false, null);
    let failure: unknown = null;
    void viewport
      .apply(entry, {
        ...viewportInput(),
        intent: { mode: "fit" },
        geometry: readback,
      })
      .catch((error: unknown) => {
        failure = error;
      });

    await vi.advanceTimersByTimeAsync(0);

    expect(failure).toHaveProperty("message", SCREEN_LOCKED_MESSAGE);
    expect(presentedIntents).toEqual([{ mode: "fit" }]);
    expect(releases).toEqual(["window-1"]);
  });

  it("holds window drawing until a presentation is acknowledged", async () => {
    const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
    const drawHolds = new BrowserViewDrawHolds(() => false);
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions: new BrowserViewDebugSessions({
        onDetached: () => undefined,
        isOnScreen: () => false,
        isPageChanging: () => false,
      }),
      send: () => false,
      drawHolds,
    });
    const entry = createEntry(
      new ReadbackWebContents(viewportInput().geometry, undefined),
    );
    entries.register(entry);
    const operations: string[] = [];
    let viewport: BrowserViewViewport;
    viewport = new BrowserViewViewport(
      entries,
      annotations,
      drawHolds,
      (windowId, channel, payload) => {
        if (channel === RunnerHostEvent.browserViewGuestViewportRequested) {
          operations.push("presentation");
          if (
            typeof payload === "object" &&
            payload !== null &&
            "requestId" in payload &&
            typeof payload.requestId === "string" &&
            "registrationId" in payload &&
            typeof payload.registrationId === "string" &&
            "revision" in payload &&
            typeof payload.revision === "number"
          ) {
            const { requestId, registrationId, revision } = payload;
            queueMicrotask(() => {
              viewport.reportPresentation(windowId, {
                requestId,
                registrationId,
                revision,
                applied: true,
                squeeze: 1,
                corner: { x: 0, y: 0 },
              });
            });
          }
        }
        return true;
      },
      () => false,
      () => false,
      (windowId) => {
        operations.push(`held:${windowId}`);
        return {
          release: () => operations.push(`released:${windowId}`),
        };
      },
    );

    await expect(viewport.apply(entry, viewportInput())).resolves.toEqual(
      viewportInput().geometry,
    );

    expect(operations).toEqual([
      "held:window-1",
      "presentation",
      "released:window-1",
    ]);
  });

  it("releases window drawing when a pending presentation times out", async () => {
    vi.useFakeTimers();
    const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
    const drawHolds = new BrowserViewDrawHolds(() => false);
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions: new BrowserViewDebugSessions({
        onDetached: () => undefined,
        isOnScreen: () => false,
        isPageChanging: () => false,
      }),
      send: () => false,
      drawHolds,
    });
    const entry = createEntry(
      new ReadbackWebContents(viewportInput().geometry, undefined),
    );
    entries.register(entry);
    const releases: string[] = [];
    const viewport = new BrowserViewViewport(
      entries,
      annotations,
      drawHolds,
      () => true,
      () => false,
      () => false,
      (windowId) => ({ release: () => releases.push(windowId) }),
    );
    const applying = viewport.apply(entry, {
      ...viewportInput(),
      intent: { mode: "fit" },
    });
    const rejection = expect(applying).rejects.toThrow(
      /did not (apply|confirm) its viewport in time/,
    );

    await vi.advanceTimersByTimeAsync(4_000);
    await rejection;

    expect(releases).toEqual(["window-1"]);
  });

  it("releases window drawing when the entry is forgotten during a presentation", async () => {
    const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
    const drawHolds = new BrowserViewDrawHolds(() => false);
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions: new BrowserViewDebugSessions({
        onDetached: () => undefined,
        isOnScreen: () => false,
        isPageChanging: () => false,
      }),
      send: () => false,
      drawHolds,
    });
    const entry = createEntry(
      new ReadbackWebContents(viewportInput().geometry, undefined),
    );
    entries.register(entry);
    let viewport: BrowserViewViewport;
    const releases: string[] = [];
    const presentationSent = Promise.withResolvers<void>();
    viewport = new BrowserViewViewport(
      entries,
      annotations,
      drawHolds,
      (_windowId, channel) => {
        if (channel === RunnerHostEvent.browserViewGuestViewportRequested)
          presentationSent.resolve();
        return true;
      },
      () => false,
      () => false,
      (windowId) => ({ release: () => releases.push(windowId) }),
    );
    const applying = viewport.apply(entry, {
      ...viewportInput(),
      intent: { mode: "fit" },
    });
    const rejection = expect(applying).rejects.toThrow(
      "closed during viewport resize",
    );
    await presentationSent.promise;
    viewport.forget(entry);

    await rejection;

    expect(releases).toEqual(["window-1"]);
  });

  it("confirms a viewport applied while the screen is locked if the window is held drawing", async () => {
    const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions: new BrowserViewDebugSessions({
        onDetached: () => undefined,
        isOnScreen: () => false,
        isPageChanging: () => false,
      }),
      send: () => false,
      drawHolds: new BrowserViewDrawHolds(() => false),
    });
    const readback: BrowserViewportGeometry = {
      width: 390,
      height: 844,
      dpr: 1,
    };
    let throttling = true;
    const hostWindow: BackgroundRenderingTarget = {
      isDestroyed: () => false,
      getBackgroundThrottling: () => throttling,
      setBackgroundThrottling: (allowed) => {
        throttling = allowed;
      },
    };
    const hold = holdBackgroundRendering(hostWindow);
    const order: string[] = [];
    const viewport = createAcknowledgingViewport(
      entries,
      annotations,
      order,
      () => true,
      (windowId) =>
        windowId === "window-1" && isBackgroundRenderingRequired(hostWindow),
      () => ({ release: () => undefined }),
    );
    const entry = createEntry(new ReadbackWebContents(readback, undefined));
    entries.register(entry);

    await expect(viewport.apply(entry, viewportInput())).resolves.toEqual(
      readback,
    );
    expect(order).toEqual(["presentation"]);
    hold.release();
  });

  it("holds a locked window drawing so a fixed viewport can be acknowledged", async () => {
    const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions: new BrowserViewDebugSessions({
        onDetached: () => undefined,
        isOnScreen: () => false,
        isPageChanging: () => false,
      }),
      send: () => false,
      drawHolds: new BrowserViewDrawHolds(() => false),
    });
    const readback: BrowserViewportGeometry = {
      width: 390,
      height: 844,
      dpr: 1,
    };
    let throttling = true;
    const hostWindow: BackgroundRenderingTarget = {
      isDestroyed: () => false,
      getBackgroundThrottling: () => throttling,
      setBackgroundThrottling: (allowed) => {
        throttling = allowed;
      },
    };
    const entry = createEntry(new ReadbackWebContents(readback, undefined));
    entries.register(entry);
    const viewport = createAcknowledgingViewport(
      entries,
      annotations,
      [],
      () => true,
      (windowId) =>
        windowId === "window-1" && isBackgroundRenderingRequired(hostWindow),
      () => holdBackgroundRendering(hostWindow),
    );

    await expect(viewport.apply(entry, viewportInput())).resolves.toEqual(
      readback,
    );

    expect(throttling).toBe(true);
  });

  it("does not roll back a Fit the window never acknowledges", async () => {
    vi.useFakeTimers();
    const readback: BrowserViewportGeometry = {
      width: 800,
      height: 600,
      dpr: 1,
    };
    const { entry, viewport, presentedIntents } = createUnacknowledgedViewport(
      readback,
      () => false,
      false,
      null,
    );
    const rejection = expect(
      viewport.apply(entry, {
        ...viewportInput(),
        intent: { mode: "fit" },
        geometry: readback,
      }),
    ).rejects.toThrow(/did not (apply|confirm) its viewport in time\./);

    await vi.advanceTimersByTimeAsync(10_000);
    await rejection;

    expect(presentedIntents).toEqual([{ mode: "fit" }]);
  });

  it("rolls a Fit back when the guest refuses it rather than failing to draw it", async () => {
    const fixedReadback: BrowserViewportGeometry = {
      width: 390,
      height: 844,
      dpr: 1,
    };
    const { entry, viewport, presentedIntents } =
      createFitRefusingViewport(fixedReadback);

    await expect(viewport.apply(entry, viewportInput())).resolves.toEqual(
      fixedReadback,
    );
    await expect(
      viewport.apply(entry, {
        ...viewportInput(),
        revision: 2,
        intent: { mode: "fit" },
        geometry: fixedReadback,
      }),
    ).rejects.toThrow("The browser guest could not apply its viewport.");

    expect(presentedIntents).toEqual([
      { mode: "fixed", width: 390, height: 844 },
      { mode: "fit" },
      { mode: "fixed", width: 390, height: 844 },
    ]);
  });

  it("reports why a fixed resize failed when its rollback cannot be drawn either", async () => {
    const readback: BrowserViewportGeometry = {
      width: 800,
      height: 600,
      dpr: 1,
    };
    const { entry, viewport, presentedIntents } = createUnacknowledgedViewport(
      readback,
      () => true,
      false,
      null,
    );

    await expect(viewport.apply(entry, viewportInput())).rejects.toThrow(
      SCREEN_LOCKED_MESSAGE,
    );

    expect(presentedIntents).toEqual([
      { mode: "fixed", width: 390, height: 844 },
      { mode: "fit" },
    ]);
  });

  it("waits for a local Fit guest to lay out to the pane size before resolving", async () => {
    vi.useFakeTimers();
    const starting: BrowserViewportGeometry = {
      width: 1280,
      height: 800,
      dpr: 1,
    };
    const pane: BrowserViewportGeometry = {
      width: 437,
      height: 666,
      dpr: 1,
    };
    let presentedIntents: readonly unknown[] = [];
    let isGuestHeldDrawn = (): boolean => false;
    const webContents = new DelayedLayoutWebContents(
      starting,
      pane,
      2,
      () => presentedIntents.length > 0 && isGuestHeldDrawn(),
    );
    const setup = createUnacknowledgedViewport(
      starting,
      () => false,
      true,
      webContents,
    );
    presentedIntents = setup.presentedIntents;
    isGuestHeldDrawn = setup.isGuestHeldDrawn;

    let settled = false;
    const applying = setup.viewport.apply(setup.entry, {
      ...viewportInput(),
      intent: { mode: "fit" },
      geometry: pane,
    });
    void applying.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(webContents.prePresentationReads).toBe(1);
    expect(webContents.postPresentationReads).toBe(1);
    expect(setup.guestDrawEvents).toEqual(["guest-hold"]);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(25);
    await expect(applying).resolves.toEqual(pane);
    expect(webContents.postPresentationReads).toBe(2);
    expect(setup.presentedIntents).toEqual([{ mode: "fit" }]);
    expect(setup.guestDrawEvents).toEqual(["guest-hold", "guest-release"]);
  });

  it("times out a local Fit whose guest stays at its starting size without rolling it back", async () => {
    vi.useFakeTimers();
    const starting: BrowserViewportGeometry = {
      width: 1280,
      height: 800,
      dpr: 1,
    };
    const pane: BrowserViewportGeometry = {
      width: 437,
      height: 666,
      dpr: 1,
    };
    const { entry, viewport, presentedIntents, guestDrawEvents } =
      createUnacknowledgedViewport(starting, () => false, true, null);

    let settled = false;
    const applying = viewport.apply(entry, {
      ...viewportInput(),
      intent: { mode: "fit" },
      geometry: pane,
    });
    void applying.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await vi.advanceTimersByTimeAsync(3_999);
    expect(settled).toBe(false);

    const rejection = expect(applying).rejects.toThrow(
      "The browser did not apply its viewport in time.",
    );
    await vi.advanceTimersByTimeAsync(1);
    await rejection;

    expect(presentedIntents).toEqual([{ mode: "fit" }]);
    expect(guestDrawEvents).toEqual(["guest-hold", "guest-release"]);
  });
});

const ANNOTATION_THEME: BrowserAnnotationTheme = {
  appearance: "dark",
  background: "#111111",
  foreground: "#eeeeee",
  popover: "#222222",
  popoverForeground: "#eeeeee",
  mutedForeground: "#aaaaaa",
  border: "#444444",
  input: "#333333",
  ring: "#888888",
  primary: "#ffffff",
  primaryForeground: "#000000",
  accent: "#555555",
  accentForeground: "#ffffff",
  destructive: "#ff0000",
  warning: "#ffaa00",
  warningForeground: "#000000",
  fontFamily: "Inter",
};

const ANNOTATION_ATTACH_PAYLOAD = {
  targetChatId: "chat-target-1",
  marks: [
    {
      id: "el-1",
      kind: "element" as const,
      bounds: { x: 20, y: 40, width: 120, height: 40 },
      selector: "#target",
    },
  ],
  elements: [
    {
      selector: "#target",
      tagName: "div",
      elementId: "target",
      classNames: [],
      textPreview: "target",
      ariaRole: null,
      accessibleName: null,
      boundingBox: {
        x: 20,
        y: 40,
        width: 120,
        height: 40,
        top: 40,
        right: 140,
        bottom: 80,
        left: 20,
      },
      computedStyles: [],
    },
  ],
  comment: "keep this open",
  unionRect: { x: 20, y: 40, width: 120, height: 40 },
};

const ANNOTATION_RESET_EXPRESSION = callGuestHook(
  "__traycerAnnotationResetAfterAttach",
  [],
);

const ANNOTATION_CAPTURE_FAILED_EXPRESSION = callGuestHook(
  "__traycerAnnotationCaptureFailed",
  [],
);

type ViewportOverrides = Partial<
  Pick<
    BrowserViewElectronViewport,
    "intent" | "geometry" | "touch" | "remoteHolder"
  >
>;

interface AnnotatedViewportHarness {
  readonly entry: BrowserViewEntry;
  readonly webContents: ZoomScaledReadbackWebContents;
  readonly debugSessions: BrowserViewDebugSessions;
  readonly annotations: BrowserViewAnnotationHost;
  readonly viewport: BrowserViewViewport;
  readonly attachedAnnotationIds: string[];
  readonly annotationEvents: unknown[];
  readonly presentedIntents: unknown[];
  readonly order: string[];
  readonly setScreenLocked: (locked: boolean) => void;
  readonly startAnnotationWithMark: () => Promise<void>;
  readonly emitAttachRequested: () => void;
  readonly waitForAttachedSend: () => Promise<string>;
  readonly prepareAttachEvaluationCount: () => number;
}

function createAnnotatedViewportHarness(
  initialGeometry: BrowserViewportGeometry,
  autoAcknowledgeAttach: boolean,
): AnnotatedViewportHarness {
  const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
  const debugSessions = new BrowserViewDebugSessions({
    onDetached: () => undefined,
    isOnScreen: () => false,
    isPageChanging: () => false,
  });
  const webContents = new ZoomScaledReadbackWebContents(initialGeometry);
  const attachedAnnotationIds: string[] = [];
  const annotationEvents: unknown[] = [];
  const presentedIntents: unknown[] = [];
  const order: string[] = [];
  const attachedSendWaiters: Array<(annotationId: string) => void> = [];
  let screenLocked = false;

  webContents.debugger.responses.set("Page.getFrameTree", {
    frameTree: { frame: { id: "FRAME-1", url: "https://example.test/" } },
  });
  webContents.debugger.responses.set("Page.createIsolatedWorld", {
    executionContextId: 77,
  });
  webContents.debugger.responses.set(
    "Runtime.evaluate:globalThis.__traycerAnnotationPrepareAttach?.()",
    { result: { value: ANNOTATION_ATTACH_PAYLOAD } },
  );
  webContents.debugger.responses.set(
    "Runtime.evaluate:traycerAnnotationViewport",
    { result: { value: { width: 800, height: 600 } } },
  );
  webContents.debugger.responses.set("Runtime.evaluate", {
    result: { value: true },
  });
  webContents.debugger.onSendCommand = (command) => {
    if (command.method !== "Runtime.evaluate") return;
    if (command.params.expression === ANNOTATION_RESET_EXPRESSION) {
      order.push("reset-after-attach");
    } else if (
      command.params.expression === ANNOTATION_CAPTURE_FAILED_EXPRESSION
    ) {
      order.push("capture-failed");
    }
  };

  let annotations!: BrowserViewAnnotationHost;
  let viewport!: BrowserViewViewport;

  const send: BrowserViewSend = (windowId, channel, payload) => {
    if (
      channel === RunnerHostEvent.browserViewAnnotationEvent &&
      isRecord(payload) &&
      "event" in payload
    ) {
      annotationEvents.push(payload.event);
      return true;
    }
    if (
      channel === RunnerHostEvent.browserViewAnnotationAttached &&
      isRecord(payload) &&
      isRecord(payload.payload) &&
      typeof payload.payload.annotationId === "string"
    ) {
      const annotationId = payload.payload.annotationId;
      attachedAnnotationIds.push(annotationId);
      order.push("attached-sent");
      for (const resolve of attachedSendWaiters.splice(0)) {
        resolve(annotationId);
      }
      if (autoAcknowledgeAttach) {
        queueMicrotask(() => {
          annotations.reportAttachResult(windowId, {
            annotationId,
            status: "attached",
          });
        });
      }
      return true;
    }
    if (
      channel === RunnerHostEvent.browserViewGuestViewportRequested &&
      isRecord(payload) &&
      typeof payload.requestId === "string" &&
      typeof payload.registrationId === "string" &&
      typeof payload.revision === "number" &&
      typeof payload.width === "number" &&
      typeof payload.height === "number" &&
      "intent" in payload
    ) {
      if (!screenLocked) {
        webContents.present(payload.width, payload.height);
        presentedIntents.push(payload.intent);
        order.push("presentation");
        const { requestId, registrationId, revision } = payload;
        queueMicrotask(() => {
          viewport.reportPresentation(windowId, {
            requestId,
            registrationId,
            revision,
            applied: true,
            squeeze: 1,
            corner: { x: 0, y: 0 },
          });
        });
      }
      return true;
    }
    return true;
  };

  const drawHolds = new BrowserViewDrawHolds(() => false);
  annotations = new BrowserViewAnnotationHost({
    entries,
    debugSessions,
    send,
    drawHolds,
  });
  viewport = new BrowserViewViewport(
    entries,
    annotations,
    drawHolds,
    send,
    () => screenLocked,
    () => false,
    () => ({ release: () => undefined }),
  );
  const entry = createEntry(webContents);
  entries.register(entry);

  const emitBinding = (payload: unknown): void => {
    webContents.debugger.emitMessage(
      "Runtime.bindingCalled",
      {
        name: ANNOTATION_BINDING_NAME,
        payload: JSON.stringify(payload),
        executionContextId: 77,
      },
      undefined,
    );
  };

  return {
    entry,
    webContents,
    debugSessions,
    annotations,
    viewport,
    attachedAnnotationIds,
    annotationEvents,
    presentedIntents,
    order,
    setScreenLocked: (locked) => {
      screenLocked = locked;
    },
    startAnnotationWithMark: async () => {
      const result = await annotations.start("window-1", {
        ...toTileKey(requireSurface(entry)),
        theme: ANNOTATION_THEME,
      });
      expect(result).toEqual({ ok: true });
      emitBinding({ type: "stateChanged", mode: "select", markCount: 1 });
    },
    emitAttachRequested: () => {
      emitBinding({
        type: "attachRequested",
        payload: ANNOTATION_ATTACH_PAYLOAD,
      });
    },
    waitForAttachedSend: () => {
      const existing = attachedAnnotationIds[0];
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise((resolve) => {
        attachedSendWaiters.push(resolve);
      });
    },
    prepareAttachEvaluationCount: () =>
      webContents.debugger.commands.filter(
        (command) =>
          command.method === "Runtime.evaluate" &&
          command.params.expression ===
            "globalThis.__traycerAnnotationPrepareAttach?.()",
      ).length,
  };
}

describe("BrowserViewViewport annotation preservation", () => {
  const activeHosts: BrowserViewAnnotationHost[] = [];
  const activeLeases: BrowserDebugLease[] = [];

  afterEach(() => {
    for (const host of activeHosts.splice(0)) host.dispose();
    for (const lease of activeLeases.splice(0)) lease.release();
    vi.useRealTimers();
  });

  it("keeps an active annotation session with marks open across initial and subsequent local Fit resizes without capturing", async () => {
    const initial: BrowserViewportGeometry = {
      width: 1_000,
      height: 700,
      dpr: 1,
    };
    const firstFit: BrowserViewportGeometry = {
      width: 820,
      height: 700,
      dpr: 1,
    };
    const secondFit: BrowserViewportGeometry = {
      width: 640,
      height: 700,
      dpr: 1,
    };
    const harness = createAnnotatedViewportHarness(initial, true);
    activeHosts.push(harness.annotations);
    await harness.startAnnotationWithMark();
    const session = harness.entry.annotationSession;
    if (session === null) throw new Error("expected active annotation session");
    expect(session.zoomLocked()).toBe(true);

    // First local Fit resize from confirmed === null.
    await expect(
      harness.viewport.apply(harness.entry, {
        ...viewportInput(),
        intent: { mode: "fit" },
        geometry: firstFit,
      }),
    ).resolves.toEqual(firstFit);

    expect(harness.webContents.captureCount).toBe(0);
    expect(harness.attachedAnnotationIds).toEqual([]);
    expect(harness.prepareAttachEvaluationCount()).toBe(0);
    expect(harness.entry.annotationSession).toBe(session);
    expect(session.isActive()).toBe(true);
    expect(session.zoomLocked()).toBe(true);
    expect(harness.annotationEvents).toEqual([
      { type: "stateChanged", mode: "select", markCount: 1 },
    ]);

    // Subsequent local Fit -> Fit resize.
    await expect(
      harness.viewport.apply(harness.entry, {
        ...viewportInput(),
        revision: 2,
        intent: { mode: "fit" },
        geometry: secondFit,
      }),
    ).resolves.toEqual(secondFit);

    expect(harness.webContents.captureCount).toBe(0);
    expect(harness.attachedAnnotationIds).toEqual([]);
    expect(harness.prepareAttachEvaluationCount()).toBe(0);
    expect(harness.entry.annotationSession).toBe(session);
    expect(session.isActive()).toBe(true);
    expect(session.zoomLocked()).toBe(true);
    expect(harness.annotationEvents).toEqual([
      { type: "stateChanged", mode: "select", markCount: 1 },
    ]);
  });

  it("waits for an in-flight manual capture before landing a local Fit resize without starting a second capture or ending the session", async () => {
    vi.useFakeTimers();
    const initial: BrowserViewportGeometry = {
      width: 900,
      height: 700,
      dpr: 1,
    };
    const resized: BrowserViewportGeometry = {
      width: 640,
      height: 700,
      dpr: 1,
    };
    const harness = createAnnotatedViewportHarness(initial, false);
    activeHosts.push(harness.annotations);
    await harness.startAnnotationWithMark();
    const session = harness.entry.annotationSession;
    if (session === null) throw new Error("expected active annotation session");

    harness.emitAttachRequested();
    const annotationId = await harness.waitForAttachedSend();
    expect(harness.webContents.captureCount).toBe(1);

    let settled = false;
    const applying = harness.viewport
      .apply(harness.entry, {
        ...viewportInput(),
        intent: { mode: "fit" },
        geometry: resized,
      })
      .finally(() => {
        settled = true;
      });

    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    expect(harness.presentedIntents).toEqual([]);

    harness.annotations.reportAttachResult("window-1", {
      annotationId,
      status: "attached",
    });

    await expect(applying).resolves.toEqual(resized);
    expect(harness.order).toEqual([
      "attached-sent",
      "reset-after-attach",
      "presentation",
    ]);
    expect(harness.webContents.captureCount).toBe(1);
    expect(harness.attachedAnnotationIds).toEqual([annotationId]);
    expect(harness.prepareAttachEvaluationCount()).toBe(0);
    expect(harness.entry.annotationSession).toBe(session);
    expect(session.isActive()).toBe(true);
    expect(harness.annotationEvents).toEqual([
      { type: "stateChanged", mode: "select", markCount: 1 },
    ]);
  });

  it("lands a local Fit resize after an in-flight manual capture fails without starting a second capture or ending the session", async () => {
    vi.useFakeTimers();
    const initial: BrowserViewportGeometry = {
      width: 900,
      height: 700,
      dpr: 1,
    };
    const resized: BrowserViewportGeometry = {
      width: 640,
      height: 700,
      dpr: 1,
    };
    const harness = createAnnotatedViewportHarness(initial, false);
    activeHosts.push(harness.annotations);
    await harness.startAnnotationWithMark();
    const session = harness.entry.annotationSession;
    if (session === null) throw new Error("expected active annotation session");

    harness.emitAttachRequested();
    const annotationId = await harness.waitForAttachedSend();
    expect(harness.webContents.captureCount).toBe(1);

    let settled = false;
    const applying = harness.viewport
      .apply(harness.entry, {
        ...viewportInput(),
        intent: { mode: "fit" },
        geometry: resized,
      })
      .finally(() => {
        settled = true;
      });

    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    expect(harness.presentedIntents).toEqual([]);

    harness.annotations.reportAttachResult("window-1", {
      annotationId,
      status: "failed",
    });

    await expect(applying).resolves.toEqual(resized);
    expect(harness.order).toEqual([
      "attached-sent",
      "capture-failed",
      "presentation",
    ]);
    expect(harness.webContents.captureCount).toBe(1);
    expect(harness.prepareAttachEvaluationCount()).toBe(0);
    expect(harness.entry.annotationSession).toBe(session);
    expect(session.isActive()).toBe(true);
    expect(session.zoomLocked()).toBe(true);
    expect(harness.annotationEvents).toEqual([
      { type: "stateChanged", mode: "select", markCount: 1 },
    ]);
  });

  it("rejects a local Fit resize if an in-flight manual capture hangs past the 10 s preservation timeout", async () => {
    vi.useFakeTimers();
    const initial: BrowserViewportGeometry = {
      width: 900,
      height: 700,
      dpr: 1,
    };
    const resized: BrowserViewportGeometry = {
      width: 640,
      height: 700,
      dpr: 1,
    };
    const harness = createAnnotatedViewportHarness(initial, false);
    activeHosts.push(harness.annotations);
    await harness.startAnnotationWithMark();
    const session = harness.entry.annotationSession;
    if (session === null) throw new Error("expected active annotation session");

    harness.webContents.deferCaptures = true;
    harness.emitAttachRequested();
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.webContents.captureCount).toBe(1);

    let settled = false;
    const applying = harness.viewport
      .apply(harness.entry, {
        ...viewportInput(),
        intent: { mode: "fit" },
        geometry: resized,
      })
      .finally(() => {
        settled = true;
      });

    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    expect(harness.presentedIntents).toEqual([]);

    const rejection = expect(applying).rejects.toThrow(
      "Saving the annotation took too long. The viewport was not changed.",
    );
    await vi.advanceTimersByTimeAsync(1);
    await rejection;

    expect(harness.presentedIntents).toEqual([]);
    expect(harness.webContents.captureCount).toBe(1);
    expect(harness.entry.annotationSession).toBe(session);
    expect(session.isActive()).toBe(true);
  });

  it("preserves and ends an active annotation session when local Fit recovers from a failure-cleared viewport, then stays open on subsequent Fit resizes", async () => {
    const fixed = viewportInput().geometry;
    const recovered: BrowserViewportGeometry = {
      width: 900,
      height: 700,
      dpr: 1,
    };
    const nextFit: BrowserViewportGeometry = {
      width: 640,
      height: 700,
      dpr: 1,
    };
    const harness = createAnnotatedViewportHarness(fixed, true);
    activeHosts.push(harness.annotations);

    await expect(
      harness.viewport.apply(harness.entry, viewportInput()),
    ).resolves.toEqual(fixed);

    // An undrawn Fit clears state.confirmed and marks unconfirmedAfterFailure.
    harness.setScreenLocked(true);
    await expect(
      harness.viewport.apply(harness.entry, {
        ...viewportInput(),
        revision: 2,
        intent: { mode: "fit" },
        geometry: recovered,
      }),
    ).rejects.toThrow(SCREEN_LOCKED_MESSAGE);
    harness.setScreenLocked(false);

    // Hold a peer debugger lease so the debugger stays attached across
    // annotation teardown while confirmed === null reads pre-land geometry.
    const lease = harness.debugSessions.ensure(harness.entry).acquire();
    activeLeases.push(lease);
    await lease.ready();

    await harness.startAnnotationWithMark();
    harness.order.length = 0;

    await expect(
      harness.viewport.apply(harness.entry, {
        ...viewportInput(),
        revision: 3,
        intent: { mode: "fit" },
        geometry: recovered,
      }),
    ).resolves.toEqual(recovered);

    expect(harness.webContents.captureCount).toBe(1);
    expect(harness.attachedAnnotationIds).toHaveLength(1);
    expect(harness.entry.annotationSession).toBeNull();
    expect(harness.annotationEvents).toEqual([
      { type: "stateChanged", mode: "select", markCount: 1 },
      { type: "ended", reason: "replaced" },
    ]);
    expect(harness.order).toEqual([
      "attached-sent",
      "reset-after-attach",
      "presentation",
    ]);

    // Once recovery confirms local Fit, subsequent local Fit resizes stay open.
    await harness.startAnnotationWithMark();
    const reopened = harness.entry.annotationSession;
    if (reopened === null) throw new Error("expected reopened session");
    await expect(
      harness.viewport.apply(harness.entry, {
        ...viewportInput(),
        revision: 4,
        intent: { mode: "fit" },
        geometry: nextFit,
      }),
    ).resolves.toEqual(nextFit);

    expect(harness.webContents.captureCount).toBe(1);
    expect(harness.entry.annotationSession).toBe(reopened);
    expect(reopened.isActive()).toBe(true);
  });

  it("preserves and ends an active annotation session when an initial Fit viewport enables touch", async () => {
    const geometry: BrowserViewportGeometry = {
      width: 900,
      height: 700,
      dpr: 1,
    };
    const harness = createAnnotatedViewportHarness(geometry, true);
    activeHosts.push(harness.annotations);

    // Hold a peer debugger lease so the debugger stays attached across
    // annotation teardown while confirmed === null reads pre-land geometry.
    const lease = harness.debugSessions.ensure(harness.entry).acquire();
    activeLeases.push(lease);
    await lease.ready();

    await harness.startAnnotationWithMark();
    harness.order.length = 0;

    await expect(
      harness.viewport.apply(harness.entry, {
        ...viewportInput(),
        intent: { mode: "fit" },
        geometry,
        touch: true,
      }),
    ).resolves.toEqual(geometry);

    expect(harness.webContents.captureCount).toBe(1);
    expect(harness.attachedAnnotationIds).toHaveLength(1);
    expect(harness.entry.annotationSession).toBeNull();
    expect(harness.annotationEvents).toEqual([
      { type: "stateChanged", mode: "select", markCount: 1 },
      { type: "ended", reason: "replaced" },
    ]);
    expect(harness.order).toEqual([
      "attached-sent",
      "reset-after-attach",
      "presentation",
    ]);
    expect(
      harness.webContents.debugger.commands.some(
        (command) =>
          command.method === "Emulation.setTouchEmulationEnabled" &&
          command.params.enabled === true,
      ),
    ).toBe(true);
  });

  it.each<{
    readonly name: string;
    readonly initial: ViewportOverrides;
    readonly next: ViewportOverrides;
  }>([
    {
      name: "fit -> fixed",
      initial: {
        intent: { mode: "fit" },
        geometry: { width: 900, height: 700, dpr: 1 },
      },
      next: {},
    },
    {
      name: "fixed -> fit",
      initial: {},
      next: {
        intent: { mode: "fit" },
        geometry: { width: 900, height: 700, dpr: 1 },
      },
    },
    {
      name: "local fit -> remoteHolder fit",
      initial: {
        intent: { mode: "fit" },
        geometry: { width: 900, height: 700, dpr: 1 },
      },
      next: {
        intent: { mode: "fit" },
        geometry: { width: 720, height: 540, dpr: 1 },
        remoteHolder: true,
      },
    },
    {
      name: "remoteHolder fit -> local fit",
      initial: {
        intent: { mode: "fit" },
        geometry: { width: 720, height: 540, dpr: 1 },
        remoteHolder: true,
      },
      next: {
        intent: { mode: "fit" },
        geometry: { width: 900, height: 700, dpr: 1 },
      },
    },
    {
      name: "touch toggle in local fit",
      initial: {
        intent: { mode: "fit" },
        geometry: { width: 900, height: 700, dpr: 1 },
      },
      next: {
        intent: { mode: "fit" },
        geometry: { width: 900, height: 700, dpr: 1 },
        touch: true,
      },
    },
  ])(
    "preserves and ends the annotation session on $name",
    async ({ initial, next }) => {
      const initialInput: BrowserViewElectronViewport = {
        ...viewportInput(),
        ...initial,
      };
      const nextInput: BrowserViewElectronViewport = {
        ...viewportInput(),
        revision: 2,
        ...next,
      };
      const harness = createAnnotatedViewportHarness(
        initialInput.geometry,
        true,
      );
      activeHosts.push(harness.annotations);
      await harness.viewport.apply(harness.entry, initialInput);
      await harness.startAnnotationWithMark();
      harness.order.length = 0;

      await expect(
        harness.viewport.apply(harness.entry, nextInput),
      ).resolves.toEqual(nextInput.geometry);

      expect(harness.webContents.captureCount).toBe(1);
      expect(harness.attachedAnnotationIds).toHaveLength(1);
      expect(harness.entry.annotationSession).toBeNull();
      expect(harness.annotationEvents).toEqual([
        { type: "stateChanged", mode: "select", markCount: 1 },
        { type: "ended", reason: "replaced" },
      ]);
      expect(harness.order).toEqual([
        "attached-sent",
        "reset-after-attach",
        "presentation",
      ]);
    },
  );
});

type PhoneDensityPageKind = "responsive" | "no-meta-desktop" | "pinched-2x";

/** A frame of the tab's page, as Electron lists them. */
interface FakeFrame {
  /** The renderer it lives in. */
  readonly processId: number;
  readonly parent: FakeFrame | null;
  readonly isDestroyed: () => boolean;
}

/** The tab's page with no other page embedded in it. */
const LONE_FRAME: FakeFrame = {
  processId: 1,
  parent: null,
  isDestroyed: () => false,
};

class PhoneDensityWebContents extends FakeWebContents {
  zoomFactorCalls: number[] = [];
  /** The tab's main frame and every frame in it. */
  readonly frames: FakeFrame[] = [LONE_FRAME];
  private zoom = 1;
  /** The app window's zoom, once the fake models one. */
  private windowZoom: number | null = null;
  private presentedWidth = 800;
  private presentedHeight = 600;
  private densityMetrics: {
    readonly width: number;
    readonly height: number;
    readonly deviceScaleFactor: number;
    readonly scale: number;
  } | null = null;
  evalExpressions: string[] = [];
  readonly readingCalls: Array<{
    readonly worldId: number;
    readonly method: string;
  }> = [];
  private readingCallHandler:
    | ((method: string, source: string) => void)
    | null = null;

  onReadingCall(
    handler: ((method: string, source: string) => void) | null,
  ): void {
    this.readingCallHandler = handler;
  }

  constructor(
    private readonly readDisplayScale: () => number,
    private pageKind: PhoneDensityPageKind,
  ) {
    super();
    // Set apart from the class: a fake cannot be a whole `WebFrameMain`.
    Object.defineProperty(this, "mainFrame", {
      value: {
        processId: 1,
        isDestroyed: () => false,
        framesInSubtree: this.frames,
        executeJavaScript: (script: string, userGesture: boolean) =>
          this.executeJavaScript(script, userGesture),
      },
    });
    this.debugger.onSendCommand = (command) => {
      if (command.method === "Emulation.setDeviceMetricsOverride") {
        const width = command.params["width"];
        const height = command.params["height"];
        const deviceScaleFactor = command.params["deviceScaleFactor"];
        const scale = command.params["scale"];
        if (
          typeof width === "number" &&
          typeof height === "number" &&
          typeof deviceScaleFactor === "number" &&
          typeof scale === "number"
        ) {
          this.densityMetrics = { width, height, deviceScaleFactor, scale };
        }
      } else if (command.method === "Emulation.clearDeviceMetricsOverride") {
        this.densityMetrics = null;
      }
    };
  }

  present(width: number, height: number): void {
    this.presentedWidth = width;
    this.presentedHeight = height;
  }

  /** A tab starts at its window's zoom, as Electron opens it. */
  openInZoomedWindow(zoom: number): void {
    this.windowZoom = zoom;
    this.zoom = zoom;
  }

  simulateOriginZoom(factor: number): void {
    this.zoom = factor;
  }

  setPageKind(kind: PhoneDensityPageKind): void {
    this.pageKind = kind;
  }

  getZoomFactor(): number {
    return this.zoom;
  }

  setZoomFactor(factor: number): void {
    this.zoomFactorCalls.push(factor);
    this.zoom = factor;
  }

  /** Nothing is embedded under a resting mouse, unless a test says so. */
  executeJavaScriptInIsolatedWorld(
    worldId: number,
    scripts: readonly BrowserViewWebSource[],
    _userGesture: boolean,
  ): Promise<unknown> {
    let handledReadingPlaceCall = false;
    for (const source of scripts) {
      const method = source.code.match(
        /globalThis\.traycerReadingPlace\?\.(begin|finish|cancel)\(/,
      )?.[1];
      if (method === undefined) continue;
      this.readingCalls.push({ worldId, method });
      handledReadingPlaceCall = true;
      this.readingCallHandler?.(method, source.code);
    }
    return Promise.resolve(handledReadingPlaceCall);
  }

  executeJavaScript(script: string, _userGesture: boolean): Promise<unknown> {
    this.evalExpressions.push(script);
    const metrics = this.densityMetrics;
    if (metrics === null) {
      const pageZoom =
        this.windowZoom === null ? 1 : this.zoom / this.windowZoom;
      return Promise.resolve({
        width: Math.round(this.presentedWidth / pageZoom),
        height: Math.round(this.presentedHeight / pageZoom),
        dpr: this.readDisplayScale() * this.zoom,
      });
    }
    const dpr = Math.round(metrics.deviceScaleFactor * 1_000_000) / 1_000_000;
    if (this.pageKind === "no-meta-desktop") {
      // Chromium lays a desktop page without a viewport meta tag out at 980px
      // wide while visualViewport scales it down to fit the 390px phone box.
      const scale = metrics.width / 980;
      const vvWidth = 980;
      const vvHeight = metrics.height / scale;
      if (script.includes("visualViewport")) {
        return Promise.resolve({
          width: Math.round(vvWidth * scale),
          height: Math.round(vvHeight * scale),
          dpr,
        });
      }
      return Promise.resolve({
        width: 980,
        height: Math.round(vvHeight),
        dpr,
      });
    }
    if (this.pageKind === "pinched-2x") {
      const pinchScale = 2;
      const vvWidth = metrics.width / pinchScale;
      const vvHeight = metrics.height / pinchScale;
      if (script.includes("visualViewport")) {
        return Promise.resolve({
          width: Math.round(vvWidth * pinchScale),
          height: Math.round(vvHeight * pinchScale),
          dpr,
        });
      }
      return Promise.resolve({
        width: metrics.width,
        height: metrics.height,
        dpr,
      });
    }
    return Promise.resolve({
      width: metrics.width,
      height: metrics.height,
      dpr,
    });
  }
}

interface PhoneDensityPresentation {
  readonly requestId: string;
  readonly registrationId: string;
  readonly revision: number;
  readonly width: number;
  readonly height: number;
  readonly zoom: number;
  readonly remoteHolder: boolean;
  readonly densityScale?: number;
}

function onReadingPlaceBegin(
  webContents: PhoneDensityWebContents,
  callback: () => void,
): void {
  webContents.onReadingCall((method) => {
    if (method === "begin") callback();
  });
}

function createPhoneDensityViewportHarness(input: {
  readonly initialDisplayScale: number;
  readonly pageKind: PhoneDensityPageKind;
}): {
  readonly entry: BrowserViewEntry;
  readonly webContents: PhoneDensityWebContents;
  readonly viewport: BrowserViewViewport;
  readonly presentations: PhoneDensityPresentation[];
  readonly fitBlocks: boolean[];
  readonly scaleHolds: Array<{
    readonly registrationId: string;
    readonly requestId: string;
    readonly holdScale: boolean;
  }>;
  readonly setDisplayScale: (scale: number) => void;
  readonly onPresentation: (
    callback: ((presentation: PhoneDensityPresentation) => void) | null,
  ) => void;
  /** Guest draw holds, releases and presentations, in order. */
  readonly events: string[];
  /** Where the system's pointer is. */
  readonly setPointer: (point: Point) => void;
  /** `isRescaling` as each `onRescaled` found it. */
  readonly rescales: boolean[];
  readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>;
  /** How much the window's pane squeezes the page from now on. */
  readonly setSqueeze: (squeeze: number) => void;
  /** Hears of each held press the viewport drops. */
  readonly onPressDropped: (callback: () => void) => void;
  /** Where the window says it draws the page, in its own pixels, if it does. */
  readonly setDrawnCorner: (corner: Point | null) => void;
  /** Puts the tab in a window at this zoom, its page at the same place. */
  readonly setWindowZoom: (zoom: number) => void;
  /** Hears of each time the viewport reports the layout lost. */
  readonly onLayoutLost: (callback: () => void) => void;
  /** Whether the app's window has the focus, as it does until told otherwise. */
  readonly setWindowFocused: (focused: boolean) => void;
  /** From now on the window cannot say where it is on the screen. */
  readonly loseWindow: () => void;
  /** The window's own page, whose mouse the viewport reads. */
  readonly windowPage: EventEmitter;
} {
  const events: string[] = [];
  const rescales: boolean[] = [];
  let pointer: Point = { x: 0, y: 0 };
  let displayScale = input.initialDisplayScale;
  let squeeze = 1;
  // The window's page starts at (100, 50) on the screen, so it draws the
  // guest at (200, 100) there.
  let windowOrigin: Point | null = { x: 100, y: 50 };
  let drawnCorner: Point | null = { x: 100, y: 50 };
  let layoutLost = (): void => undefined;
  let windowZoom = 1;
  let isWindowFocused = true;
  let pressDropped = (): void => undefined;
  const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
  const debugSessions = new BrowserViewDebugSessions({
    onDetached: () => undefined,
    isOnScreen: () => false,
    isPageChanging: () => false,
  });
  const annotations = new BrowserViewAnnotationHost({
    entries,
    debugSessions,
    send: () => false,
    drawHolds: new BrowserViewDrawHolds(() => false),
  });
  const webContents = new PhoneDensityWebContents(
    () => displayScale,
    input.pageKind,
  );
  const presentations: PhoneDensityPresentation[] = [];
  const fitBlocks: boolean[] = [];
  const scaleHolds: Array<{
    readonly registrationId: string;
    readonly requestId: string;
    readonly holdScale: boolean;
  }> = [];
  let presentationCallback:
    | ((presentation: PhoneDensityPresentation) => void)
    | null = null;
  let viewport!: BrowserViewViewport;
  viewport = new BrowserViewViewport(
    entries,
    annotations,
    new BrowserViewDrawHolds((_windowId, channel) => {
      if (channel === RunnerHostEvent.browserViewGuestDrawHoldRequested)
        events.push("guest-hold");
      if (channel === RunnerHostEvent.browserViewGuestDrawHoldReleased)
        events.push("guest-release");
      return true;
    }),
    (windowId, channel, payload) => {
      if (
        channel === RunnerHostEvent.browserViewGuestViewportRequested &&
        isRecord(payload) &&
        typeof payload.registrationId === "string" &&
        typeof payload.requestId === "string" &&
        typeof payload.fitBlocked === "boolean" &&
        !("width" in payload)
      ) {
        fitBlocks.push(payload.fitBlocked);
        return true;
      }
      if (
        channel === RunnerHostEvent.browserViewGuestViewportRequested &&
        isRecord(payload) &&
        typeof payload.registrationId === "string" &&
        typeof payload.requestId === "string" &&
        typeof payload.holdScale === "boolean"
      ) {
        scaleHolds.push({
          registrationId: payload.registrationId,
          requestId: payload.requestId,
          holdScale: payload.holdScale,
        });
        return true;
      }
      if (
        channel !== RunnerHostEvent.browserViewGuestViewportRequested ||
        !isRecord(payload) ||
        typeof payload.requestId !== "string" ||
        typeof payload.registrationId !== "string" ||
        typeof payload.revision !== "number" ||
        typeof payload.width !== "number" ||
        typeof payload.height !== "number" ||
        typeof payload.zoom !== "number" ||
        typeof payload.remoteHolder !== "boolean"
      ) {
        return false;
      }
      const presentation: PhoneDensityPresentation = {
        requestId: payload.requestId,
        registrationId: payload.registrationId,
        revision: payload.revision,
        width: payload.width,
        height: payload.height,
        zoom: payload.zoom,
        remoteHolder: payload.remoteHolder,
        ...(typeof payload.densityScale === "number"
          ? { densityScale: payload.densityScale }
          : {}),
      };
      webContents.present(presentation.width, presentation.height);
      presentations.push(presentation);
      events.push("present");
      presentationCallback?.(presentation);
      queueMicrotask(() => {
        viewport.reportPresentation(windowId, {
          requestId: presentation.requestId,
          registrationId: presentation.registrationId,
          revision: presentation.revision,
          applied: true,
          squeeze,
          corner: drawnCorner,
        });
      });
      return true;
    },
    () => false,
    () => false,
    () => ({ release: () => undefined }),
  );
  const windowPage = new EventEmitter();
  viewport.configurePhoneDensity({
    windowPage: (windowId) => (windowId === "window-1" ? windowPage : null),
    ensureDebugSession: (entry) => debugSessions.ensure(entry),
    displayScaleFactor: () => displayScale,
    pointerScreenPoint: () => pointer,
    windowScreenPoint: (_windowId, point) =>
      windowOrigin === null
        ? null
        : {
            x: windowOrigin.x + point.x * windowZoom,
            y: windowOrigin.y + point.y * windowZoom,
          },
    windowZoom: () => windowZoom,
    isWindowFocused: () => isWindowFocused,
    onRescaled: (rescaled) => {
      rescales.push(viewport.isRescaling(rescaled));
    },
    onPressDropped: () => pressDropped(),
    onLayoutLost: () => layoutLost(),
  });
  const entry = createEntry(webContents);
  entries.register(entry);
  return {
    entry,
    webContents,
    viewport,
    presentations,
    scaleHolds,
    fitBlocks,
    setDisplayScale: (scale: number) => {
      displayScale = scale;
    },
    onPresentation: (callback) => {
      presentationCallback = callback;
    },
    events,
    setPointer: (point) => {
      pointer = point;
    },
    rescales,
    entries,
    setSqueeze: (next) => {
      squeeze = next;
    },
    onPressDropped: (callback) => {
      pressDropped = callback;
    },
    setDrawnCorner: (corner) => {
      drawnCorner = corner;
    },
    onLayoutLost: (callback) => {
      layoutLost = callback;
    },
    setWindowZoom: (zoom) => {
      windowZoom = zoom;
      drawnCorner = { x: 100 / zoom, y: 50 / zoom };
      webContents.openInZoomedWindow(zoom);
    },
    setWindowFocused: (focused) => {
      isWindowFocused = focused;
    },
    loseWindow: () => {
      windowOrigin = null;
    },
    windowPage,
  };
}

describe("BrowserViewViewport phone density", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const PHONE_DENSITY_DPR = 2.509915;
  const PHONE_INPUT: BrowserViewElectronViewport = {
    ...viewportInput(),
    intent: { mode: "fit" },
    geometry: { width: 390, height: 844, dpr: PHONE_DENSITY_DPR },
    touch: false,
    remoteHolder: true,
    phoneDensity: true,
  };

  it.each([
    {
      displayScale: 1,
      expectedK: PHONE_DENSITY_DPR,
      expectedWidth: 979,
      expectedHeight: 2_118,
    },
    {
      displayScale: 2,
      expectedK: PHONE_DENSITY_DPR / 2,
      expectedWidth: 489,
      expectedHeight: 1_059,
    },
  ] as const)(
    "applies Emulation density metrics and enlarged surface on displayScaleFactor=$displayScale with zero setZoomFactor calls",
    async ({ displayScale, expectedK, expectedWidth, expectedHeight }) => {
      const harness = createPhoneDensityViewportHarness({
        initialDisplayScale: displayScale,
        pageKind: "responsive",
      });

      const applied = await harness.viewport.apply(harness.entry, PHONE_INPUT);

      expect(applied).toEqual({
        width: 390,
        height: 844,
        dpr: PHONE_DENSITY_DPR,
      });
      expect(harness.webContents.zoomFactorCalls).toEqual([]);
      expect(harness.webContents.debugger.attached).toBe(true);
      expect(
        harness.webContents.debugger.commands.filter(
          (command) => command.method === "Page.enable",
        ),
      ).toEqual([]);
      const overrideCommand = harness.webContents.debugger.commands.findLast(
        (command) => command.method === "Emulation.setDeviceMetricsOverride",
      );
      expect(overrideCommand).toBeDefined();
      expect(overrideCommand?.params).toMatchObject({
        width: 390,
        height: 844,
        mobile: true,
      });
      expect(overrideCommand?.params["deviceScaleFactor"]).toBeCloseTo(
        PHONE_DENSITY_DPR,
        6,
      );
      expect(overrideCommand?.params["scale"]).toBeCloseTo(expectedK, 6);

      const presented = harness.presentations.at(-1);
      expect(presented?.width).toBe(expectedWidth);
      expect(presented?.height).toBe(expectedHeight);
      expect(presented?.densityScale).toBeCloseTo(expectedK, 6);

      expect(harness.viewport.effectiveSurfaceScale(harness.entry)).toBeCloseTo(
        expectedK,
        6,
      );
      expect(
        harness.viewport.effectiveDevicePixelRatio(harness.entry, displayScale),
      ).toBeCloseTo(PHONE_DENSITY_DPR, 6);
    },
  );

  it.each(["no-meta-desktop", "pinched-2x"] as const)(
    "settles 390x844 immediately via visualViewport on a %s page",
    async (pageKind) => {
      vi.useFakeTimers();
      const harness = createPhoneDensityViewportHarness({
        initialDisplayScale: 1,
        pageKind,
      });

      let settled = false;
      const applying = harness.viewport
        .apply(harness.entry, PHONE_INPUT)
        .then((result) => {
          settled = true;
          return result;
        });

      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(true);
      await expect(applying).resolves.toEqual({
        width: 390,
        height: 844,
        dpr: PHONE_DENSITY_DPR,
      });
      expect(harness.webContents.evalExpressions).toHaveLength(2);
      expect(harness.webContents.evalExpressions[1]).toContain(
        "visualViewport",
      );
    },
  );

  it("uses k=1 with no Emulation override or densityScale when displayScaleFactor >= target dpr", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 2,
      pageKind: "responsive",
    });

    const applied = await harness.viewport.apply(harness.entry, {
      ...PHONE_INPUT,
      geometry: { width: 1_024, height: 1_366, dpr: 1.217551 },
    });

    expect(applied).toEqual({ width: 1_024, height: 1_366, dpr: 2 });
    expect(harness.webContents.debugger.attached).toBe(false);
    expect(
      harness.webContents.debugger.commands.filter(
        (command) => command.method === "Emulation.setDeviceMetricsOverride",
      ),
    ).toEqual([]);
    expect(harness.presentations).toHaveLength(1);
    expect(harness.presentations[0]?.width).toBe(1_024);
    expect(harness.presentations[0]?.height).toBe(1_366);
    expect(harness.presentations[0]?.densityScale).toBeUndefined();
    expect(harness.viewport.effectiveSurfaceScale(harness.entry)).toBe(1);
    expect(harness.viewport.effectiveDevicePixelRatio(harness.entry, 2)).toBe(
      2,
    );
  });

  it.each([
    {
      label: "holds the place",
      pageScrollAfterFirstResize: null,
      expectedTop: 150,
    },
    {
      label: "leaves a later page scroll alone",
      pageScrollAfterFirstResize: 21,
      expectedTop: 21,
    },
  ] as const)(
    "$label after a same-aspect desktop reflow",
    async ({ pageScrollAfterFirstResize, expectedTop }) => {
      const harness = createPhoneDensityViewportHarness({
        initialDisplayScale: 1,
        pageKind: "responsive",
      });
      const initial = { ...viewportInput(), remoteHolder: false };
      await harness.viewport.apply(harness.entry, initial);
      harness.webContents.readingCalls.length = 0;

      const document = {
        scrollingElement: {},
        body: null,
        createRange: () => ({}),
      };
      let pictureRect = { top: 70, bottom: 170, width: 100, height: 100 };
      const picture = {
        nodeType: 1,
        ownerDocument: document,
        childNodes: [],
        scrollTop: 0,
        isConnected: true,
        getBoundingClientRect: () => pictureRect,
      };
      let panelScrollLeft = 37;
      let panelScrollTop = 100;
      const scrolls: Array<{ left?: number; top: number; behavior: string }> =
        [];
      const panel = {
        nodeType: 1,
        ownerDocument: document,
        childNodes: [picture],
        get scrollLeft() {
          return panelScrollLeft;
        },
        set scrollLeft(value: number) {
          panelScrollLeft = value;
        },
        get scrollTop() {
          return panelScrollTop;
        },
        set scrollTop(value: number) {
          panelScrollTop = value;
        },
        clientHeight: 100,
        scrollHeight: 1_000,
        isConnected: true,
        getBoundingClientRect: () => ({
          top: 100,
          bottom: 200,
          width: 200,
          height: 100,
        }),
        scroll: (options: { left?: number; top: number; behavior: string }) => {
          scrolls.push(options);
          if (options.left !== undefined) panelScrollLeft = options.left;
          panelScrollTop = options.top;
        },
      };
      let previousWidth = 0;
      let held: { resized: () => void; restore: () => void } | null = null;
      let innerWidth = initial.geometry.width;
      const world = {
        document,
        visualViewport: { offsetTop: 0, offsetLeft: 0 },
        get innerWidth() {
          return innerWidth;
        },
        innerHeight: initial.geometry.height,
        devicePixelRatio: 1,
        getComputedStyle: () => ({
          display: "block",
          position: "static",
          overflowY: "visible",
          whiteSpace: "normal",
        }),
        traycerReadingPlace: {
          begin: (
            _id: string,
            _deadline: number,
            oldWidth: number,
            capture: (
              boxes: (typeof panel)[],
              valid: (box: typeof panel) => boolean,
            ) => {
              resized: () => void;
              restore: () => void;
            },
          ) => {
            previousWidth = oldWidth;
            held = capture([panel], () => true);
          },
          finish: (_id: string, width: number) => {
            innerWidth = width;
            panel.scrollLeft = 0;
            panel.scrollTop = 140;
            pictureRect = { top: 50, bottom: 250, width: 200, height: 200 };
            if (held === null)
              throw new Error("expected the desktop place callback");
            held.resized();
            if (pageScrollAfterFirstResize !== null) {
              panel.scrollTop = pageScrollAfterFirstResize;
              held.resized();
            }
            held.restore();
          },
        },
      };
      harness.webContents.onReadingCall((method, source) => {
        if (method === "begin" || method === "finish")
          runInNewContext(source, world);
      });

      const geometry = { width: 430, height: 932, dpr: 1 };
      const landed = await harness.viewport.apply(harness.entry, {
        ...initial,
        revision: 2,
        geometry,
        intent: {
          mode: "fixed",
          width: geometry.width,
          height: geometry.height,
        },
        remoteHolder: true,
      });

      expect(landed).toEqual(geometry);
      expect(harness.webContents.readingCalls).toEqual([
        { worldId: 999, method: "begin" },
        { worldId: 999, method: "finish" },
      ]);
      expect(previousWidth).toBe(initial.geometry.width);
      expect(panel.scrollTop).toBe(expectedTop);
      expect(panel.scrollLeft).toBe(0);
      expect(scrolls).toEqual(
        pageScrollAfterFirstResize === null
          ? [{ top: 150, behavior: "instant" }]
          : [],
      );
    },
  );

  it("preserves a responsive reading place on a successful phone-to-desktop landing", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 1,
      pageKind: "responsive",
    });
    const initial = { ...viewportInput(), remoteHolder: true };
    await harness.viewport.apply(harness.entry, initial);
    harness.webContents.readingCalls.length = 0;

    const landed = await harness.viewport.apply(harness.entry, {
      ...initial,
      revision: 2,
      remoteHolder: false,
    });

    expect(landed).toEqual(initial.geometry);
    expect(harness.webContents.readingCalls).toEqual([
      { worldId: 999, method: "begin" },
      { worldId: 999, method: "finish" },
    ]);
  });

  it("cancels a reading restoration when the public viewport path abandons it mid-landing", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 1,
      pageKind: "responsive",
    });
    const initial = { ...viewportInput(), remoteHolder: false };
    await harness.viewport.apply(harness.entry, initial);
    harness.webContents.readingCalls.length = 0;
    onReadingPlaceBegin(harness.webContents, () => {
      harness.viewport.abandonReadingPlace(harness.entry);
    });

    await harness.viewport.apply(harness.entry, {
      ...initial,
      revision: 2,
      remoteHolder: true,
    });

    expect(harness.webContents.readingCalls).toEqual([
      { worldId: 999, method: "begin" },
      { worldId: 999, method: "cancel" },
    ]);
  });

  it("does not restore a reading place while a finger is down during a viewport landing", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 1,
      pageKind: "responsive",
    });
    const initial = { ...viewportInput(), remoteHolder: false, touch: true };
    await harness.viewport.apply(harness.entry, initial);
    harness.webContents.readingCalls.length = 0;
    const debugSession = harness.entry.debugSession;
    if (debugSession === null) throw new Error("expected a debug session");
    let touchBusyWasChecked = false;
    onReadingPlaceBegin(harness.webContents, () => {
      vi.spyOn(debugSession, "isTouchBusy").mockImplementation(() => {
        touchBusyWasChecked = true;
        return true;
      });
    });

    try {
      const landed = await harness.viewport.apply(harness.entry, {
        ...initial,
        revision: 2,
        remoteHolder: true,
      });

      expect(landed).toEqual(initial.geometry);
      expect(touchBusyWasChecked).toBe(true);
      expect(harness.webContents.readingCalls).toEqual([
        { worldId: 999, method: "begin" },
        { worldId: 999, method: "cancel" },
      ]);
    } finally {
      vi.mocked(debugSession.isTouchBusy).mockRestore();
    }
  });

  it("cancels a pending reading restoration when the window receives a held mouse press", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 1,
      pageKind: "responsive",
    });
    const initial = { ...viewportInput(), remoteHolder: false };
    await harness.viewport.apply(harness.entry, initial);
    harness.webContents.readingCalls.length = 0;
    onReadingPlaceBegin(harness.webContents, () => {
      harness.windowPage.emit(
        "before-mouse-event",
        {},
        {
          type: "mouseDown",
          button: "left",
          x: 20,
          y: 30,
          globalX: 20,
          globalY: 30,
        },
      );
    });

    await harness.viewport.apply(harness.entry, {
      ...initial,
      revision: 2,
      remoteHolder: true,
    });

    expect(harness.webContents.readingCalls).toEqual([
      { worldId: 999, method: "begin" },
      { worldId: 999, method: "cancel" },
    ]);
  });

  it.each([
    { label: "phone release", remoteHolder: true },
    { label: "desktop takeover", remoteHolder: false },
  ] as const)(
    "clears Emulation override, releases bare density lease, and restores scale on $label",
    async ({ remoteHolder }) => {
      const harness = createPhoneDensityViewportHarness({
        initialDisplayScale: 1,
        pageKind: "responsive",
      });

      await harness.viewport.apply(harness.entry, PHONE_INPUT);
      expect(harness.webContents.debugger.attached).toBe(true);

      const cleared = await harness.viewport.apply(harness.entry, {
        ...PHONE_INPUT,
        revision: 2,
        geometry: { width: 390, height: 844, dpr: 1 },
        remoteHolder,
        phoneDensity: false,
      });

      expect(cleared).toEqual({ width: 390, height: 844, dpr: 1 });
      expect(
        harness.webContents.debugger.commands.some(
          (command) =>
            command.method === "Emulation.clearDeviceMetricsOverride",
        ),
      ).toBe(true);
      expect(harness.webContents.debugger.attached).toBe(false);
      const lastPresented = harness.presentations.at(-1);
      expect(lastPresented?.densityScale).toBeUndefined();
      expect(lastPresented?.width).toBe(390);
      expect(lastPresented?.height).toBe(844);
      expect(harness.viewport.effectiveSurfaceScale(harness.entry)).toBe(1);
      expect(harness.viewport.effectiveDevicePixelRatio(harness.entry, 1)).toBe(
        1,
      );
      expect(harness.webContents.zoomFactorCalls).toEqual([]);
    },
  );

  it("re-lands active phoneDensity on refreshDisplayScale and never calls setZoomFactor on refreshAfterNavigation", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 1,
      pageKind: "responsive",
    });

    await harness.viewport.apply(harness.entry, PHONE_INPUT);
    expect(harness.presentations).toHaveLength(1);
    expect(harness.presentations[0]?.densityScale).toBeCloseTo(
      PHONE_DENSITY_DPR,
      6,
    );

    let resolveReland!: (presentation: PhoneDensityPresentation) => void;
    const relandPresented = new Promise<PhoneDensityPresentation>((resolve) => {
      resolveReland = resolve;
    });
    harness.onPresentation((presentation) => {
      resolveReland(presentation);
    });

    harness.setDisplayScale(2);
    harness.viewport.refreshDisplayScale();
    const relanded = await relandPresented;
    expect(relanded.width).toBe(489);
    expect(relanded.height).toBe(1_059);
    expect(relanded.densityScale).toBeCloseTo(PHONE_DENSITY_DPR / 2, 6);

    // Wait for refreshDisplayScale's work item to finish via refreshAfterNavigation,
    // while simulating Chromium applying a saved origin zoom on navigation.
    harness.webContents.simulateOriginZoom(1.5);
    await expect(
      harness.viewport.refreshAfterNavigation(harness.entry),
    ).resolves.toBe(false);

    expect(harness.webContents.zoomFactorCalls).toEqual([]);
    expect(harness.viewport.effectiveSurfaceScale(harness.entry)).toBeCloseTo(
      PHONE_DENSITY_DPR / 2,
      6,
    );
    expect(
      harness.viewport.effectiveDevicePixelRatio(harness.entry, 2),
    ).toBeCloseTo(PHONE_DENSITY_DPR, 6);
  });

  it("drops the density when a display scale refresh is refused, and lands in full on the next request", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 1,
      pageKind: "responsive",
    });
    const browserDebugger = harness.webContents.debugger;
    await harness.viewport.apply(harness.entry, PHONE_INPUT);

    browserDebugger.failures.set(
      "Emulation.setDeviceMetricsOverride",
      new Error("Density refused"),
    );
    harness.setDisplayScale(2);
    harness.viewport.refreshDisplayScale();
    // Queued behind the refresh, so it settles after the refusal is handled.
    await expect(
      harness.viewport.refreshAfterNavigation(harness.entry),
    ).resolves.toBe(false);

    expect(harness.viewport.effectiveSurfaceScale(harness.entry)).toBe(1);
    expect(harness.viewport.effectiveDevicePixelRatio(harness.entry, 2)).toBe(
      2,
    );
    expect(browserDebugger.commands.at(-1)?.method).toBe(
      "Emulation.clearDeviceMetricsOverride",
    );
    expect(browserDebugger.attached).toBe(false);

    browserDebugger.failures.delete("Emulation.setDeviceMetricsOverride");
    await harness.viewport.apply(harness.entry, {
      ...PHONE_INPUT,
      revision: 2,
    });
    expect(harness.presentations.at(-1)?.densityScale).toBeCloseTo(
      PHONE_DENSITY_DPR / 2,
      6,
    );
    expect(harness.viewport.effectiveSurfaceScale(harness.entry)).toBeCloseTo(
      PHONE_DENSITY_DPR / 2,
      6,
    );
  });

  it.each([
    {
      label: "the next display scale refresh",
      reland: (
        viewport: BrowserViewViewport,
        _guest: PhoneDensityWebContents,
      ) => viewport.refreshDisplayScale(),
    },
    {
      label: "a navigation that resized the guest",
      reland: (
        _viewport: BrowserViewViewport,
        guest: PhoneDensityWebContents,
      ) => guest.present(800, 600),
    },
  ])(
    "lands the asked dpr again on $label after a display outranked it",
    async ({ reland }) => {
      const harness = createPhoneDensityViewportHarness({
        initialDisplayScale: 1,
        pageKind: "responsive",
      });
      await harness.viewport.apply(harness.entry, {
        ...PHONE_INPUT,
        geometry: { width: 390, height: 844, dpr: 2.5 },
      });

      harness.setDisplayScale(3);
      harness.viewport.refreshDisplayScale();
      await expect(
        harness.viewport.refreshAfterNavigation(harness.entry),
      ).resolves.toBe(false);
      expect(harness.viewport.effectiveSurfaceScale(harness.entry)).toBe(1);

      harness.setDisplayScale(1);
      reland(harness.viewport, harness.webContents);
      await expect(
        harness.viewport.refreshAfterNavigation(harness.entry),
      ).resolves.toBe(false);

      expect(
        harness.webContents.debugger.commands.findLast(
          (command) => command.method === "Emulation.setDeviceMetricsOverride",
        )?.params,
      ).toMatchObject({ deviceScaleFactor: 2.5, scale: 2.5 });
      expect(harness.viewport.effectiveSurfaceScale(harness.entry)).toBe(2.5);
    },
  );

  /** A confirmed phone-density tab, and the release that lays it out without. */
  it("holds the guest drawn while a phone-density box is presented and read back, then releases it once", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 1,
      pageKind: "responsive",
    });
    const read = harness.webContents.executeJavaScript.bind(
      harness.webContents,
    );
    vi.spyOn(harness.webContents, "executeJavaScript").mockImplementation(
      (script, userGesture) => {
        // The read before the first box only measures the starting size.
        if (harness.events.includes("present")) harness.events.push("readback");
        return read(script, userGesture);
      },
    );

    await harness.viewport.apply(harness.entry, PHONE_INPUT);

    expect(harness.events).toEqual([
      "guest-hold",
      "present",
      "readback",
      "guest-release",
    ]);
  });

  it("releases a phone-density resize's draw hold when the density never reads back", async () => {
    vi.useFakeTimers();
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 1,
      pageKind: "responsive",
    });
    vi.spyOn(harness.webContents, "executeJavaScript").mockResolvedValue({
      width: 800,
      height: 600,
      dpr: 1,
    });

    const rejected = expect(
      harness.viewport.apply(harness.entry, PHONE_INPUT),
    ).rejects.toThrow("The browser did not apply its viewport in time.");
    await vi.advanceTimersByTimeAsync(3_999);
    expect(harness.events).toEqual(["guest-hold", "present"]);

    // The limit, then the readback's own 25 ms wait, which sees it passed.
    await vi.advanceTimersByTimeAsync(26);
    await rejected;
    // The second box is the rollback to the earlier size.
    expect(harness.events).toEqual([
      "guest-hold",
      "present",
      "present",
      "guest-release",
    ]);
  });

  async function phoneDensityTabBeingReleased() {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 1,
      pageKind: "responsive",
    });
    await harness.viewport.apply(harness.entry, PHONE_INPUT);
    const confirmed = harness.webContents.debugger.commands.length;
    const report = harness.viewport.reportPresentation.bind(harness.viewport);
    /** Metrics commands sent since the phone's density was confirmed. */
    const metricsSent = (): string[] =>
      harness.webContents.debugger.commands
        .slice(confirmed)
        .map((command) => command.method)
        .filter((method) => method.endsWith("DeviceMetricsOverride"));
    const release = (): Promise<BrowserViewportGeometry> =>
      harness.viewport.apply(harness.entry, {
        ...PHONE_INPUT,
        revision: 2,
        geometry: { width: 390, height: 844, dpr: 1 },
        phoneDensity: false,
      });
    return { harness, report, metricsSent, release };
  }

  it("clears the density override only once the window has applied the smaller box", async () => {
    const { harness, report, metricsSent, release } =
      await phoneDensityTabBeingReleased();
    const atRequest: string[][] = [];
    const atAcknowledgement: string[][] = [];
    harness.onPresentation(() => atRequest.push(metricsSent()));
    vi.spyOn(harness.viewport, "reportPresentation").mockImplementation(
      (windowId, result) => {
        atAcknowledgement.push(metricsSent());
        report(windowId, result);
      },
    );

    await release();

    expect(atRequest).toEqual([[]]);
    expect(atAcknowledgement).toEqual([[]]);
    expect(metricsSent()).toEqual(["Emulation.clearDeviceMetricsOverride"]);
  });

  it("clears a handed-back tab's density while the guest is still held drawn for its first box", async () => {
    const { harness, release } = await phoneDensityTabBeingReleased();
    const respond = harness.webContents.debugger.onSendCommand;
    harness.webContents.debugger.onSendCommand = (command) => {
      if (command.method === "Emulation.clearDeviceMetricsOverride")
        harness.events.push("clear");
      respond?.(command);
    };
    harness.events.splice(0);

    await release();

    expect(harness.events).toEqual([
      "guest-hold",
      "present",
      "clear",
      "guest-release",
    ]);
  });

  it("clears the density override only once the rollback has set it again, when the window refuses the smaller box", async () => {
    const { harness, report, metricsSent, release } =
      await phoneDensityTabBeingReleased();
    let refusals = 0;
    vi.spyOn(harness.viewport, "reportPresentation").mockImplementation(
      (windowId, result) => {
        const applied = refusals > 0;
        refusals += 1;
        report(windowId, { ...result, applied });
      },
    );

    await expect(release()).rejects.toThrow(
      "The browser guest could not apply its viewport.",
    );

    // The rollback sets the phone's metrics again, and only then is the
    // layout given up.
    expect(metricsSent().indexOf("Emulation.clearDeviceMetricsOverride")).toBe(
      metricsSent().length - 1,
    );
    expect(metricsSent().at(-2)).toBe("Emulation.setDeviceMetricsOverride");
    expect(
      harness.webContents.debugger.commands.findLast(
        (command) => command.method === "Emulation.setDeviceMetricsOverride",
      )?.params["deviceScaleFactor"],
    ).toBeCloseTo(PHONE_DENSITY_DPR, 6);
    expect(harness.viewport.effectiveSurfaceScale(harness.entry)).toBe(1);
  });

  it("clears the density override when a turn of the phone fails and the rollback works, and lands the next request in full", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 2,
      pageKind: "responsive",
    });
    const { viewport, entry, webContents } = harness;
    const lastMetrics = () =>
      webContents.debugger.commands.findLast((command) =>
        command.method.endsWith("DeviceMetricsOverride"),
      );
    await viewport.apply(entry, PHONE_INPUT);
    const turned = {
      ...PHONE_INPUT,
      geometry: { width: 844, height: 390, dpr: PHONE_DENSITY_DPR },
    };
    refuseBoxes(viewport, 1);

    await expect(
      viewport.apply(entry, { ...turned, revision: 2 }),
    ).rejects.toThrow("The browser guest could not apply its viewport.");

    expect(lastMetrics()?.method).toBe("Emulation.clearDeviceMetricsOverride");
    expect(viewport.effectiveSurfaceScale(entry)).toBe(1);

    await expect(
      viewport.apply(entry, { ...turned, revision: 3 }),
    ).resolves.toMatchObject({ width: 844, height: 390 });
    expect(lastMetrics()).toMatchObject({
      method: "Emulation.setDeviceMetricsOverride",
      params: { width: 844, height: 390 },
    });
    expect(viewport.effectiveSurfaceScale(entry)).toBeCloseTo(
      PHONE_DENSITY_DPR / 2,
      6,
    );
  });

  /**
   * A phone's tab with another site's page in it and a page inside that one,
   * living in the renderer `process`. The tab's page reads dpr 2, and a width
   * `widthOff` from the one it was given.
   */
  function nestedFrameTab(process: number, widthOff: number) {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 2,
      pageKind: "responsive",
    });
    const { webContents } = harness;
    const main: FakeFrame = {
      processId: 1,
      parent: null,
      isDestroyed: () => false,
    };
    const child: FakeFrame = {
      processId: 2,
      parent: main,
      isDestroyed: () => false,
    };
    webContents.frames.splice(0, 1, main, child, {
      processId: process,
      parent: child,
      isDestroyed: () => false,
    });
    const read = webContents.executeJavaScript.bind(webContents);
    vi.spyOn(webContents, "executeJavaScript").mockImplementation(
      async (script, userGesture) => {
        const geometry = await read(script, userGesture);
        if (!isRecord(geometry) || typeof geometry.width !== "number")
          throw new Error("expected a geometry");
        return { ...geometry, width: geometry.width + widthOff, dpr: 2 };
      },
    );
    return harness;
  }

  const NESTED_INPUT: BrowserViewElectronViewport = {
    ...PHONE_INPUT,
    geometry: { width: 390, height: 844, dpr: 2.5 },
  };

  it("lands and reports the target dpr where a page of the tab's own site sits inside another site's page", async () => {
    const { viewport, entry } = nestedFrameTab(1, 0);

    await expect(viewport.apply(entry, NESTED_INPUT)).resolves.toEqual({
      width: 390,
      height: 844,
      dpr: 2.5,
    });
  });

  it.each([
    { when: "the innermost page is of a third site", process: 3, widthOff: 0 },
    { when: "the width is wrong", process: 1, widthOff: 20 },
  ])(
    "does not take a dpr of 2 for 2.5 in a nested page when $when",
    async ({ process, widthOff }) => {
      vi.useFakeTimers();
      const { viewport, entry } = nestedFrameTab(process, widthOff);

      const refused = expect(
        viewport.apply(entry, NESTED_INPUT),
      ).rejects.toThrow("The browser did not apply its viewport in time.");
      await vi.advanceTimersByTimeAsync(10_000);

      await refused;
    },
  );

  const ON_POINTER: Point = { x: 0, y: 0 };
  /** The phone's enlargement on the 2x display of `phoneHeldTab`. */
  const ENLARGED = PHONE_DENSITY_DPR / 2;
  /** Where the pointer of `phoneHeldTab` is after one `move`, on the tab. */
  const ON_THE_TAB: Point = { x: 510, y: 400 };
  const OFF_THE_TAB: Point = { x: 2_000, y: 400 };

  /**
   * Lets what is sent from here reach the page. The way there is all
   * promises, so it is over by the next task.
   */
  async function sending(): Promise<void> {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    else await new Promise((resolve) => setImmediate(resolve));
  }

  /** A tab the phone holds on a 2x display, and the person's mouse. */
  function phoneHeldTab(touch: boolean) {
    return phoneHeldTabInWindow(touch, 1);
  }

  /** {@link phoneHeldTab} in an app window at `windowZoom`. */
  async function phoneHeldTabInWindow(touch: boolean, windowZoom: number) {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 2,
      pageKind: "responsive",
    });
    harness.setWindowZoom(windowZoom);
    await harness.viewport.apply(harness.entry, { ...PHONE_INPUT, touch });
    const { debugSession } = harness.entry;
    if (debugSession === null) throw new Error("expected a debug session");
    let lifted: PromiseWithResolvers<void> | null = null;
    const finger = {
      land: (): void => {
        lifted = Promise.withResolvers<void>();
      },
      /** Resolves once whoever waited for the lift has heard of it. */
      lift: (): Promise<void> => {
        const waited = lifted;
        if (waited === null) throw new Error("no finger is down");
        lifted = null;
        waited.resolve();
        return waited.promise;
      },
    };
    vi.spyOn(debugSession, "isTouchBusy").mockImplementation(
      () => lifted !== null,
    );
    vi.spyOn(debugSession, "whenTouchSettled").mockImplementation(
      () => lifted?.promise ?? Promise.resolve(),
    );
    let pointer: Point = { x: 500, y: 400 };
    harness.setPointer(pointer);
    let lostPress = false;
    /** The page's listener, as the entry factory wires it. */
    const hear = (event: MouseInputEvent): void => {
      const sender = harness.viewport.takeGuestMouse(
        harness.entry,
        event,
        null,
      );
      if (sender !== "taken")
        lostPress = harness.viewport.noteGuestMouse(
          harness.entry,
          event,
          sender,
        );
    };
    // A press or release sent from here comes by the listener again.
    vi.spyOn(harness.webContents, "sendInputEvent").mockImplementation(hear);
    const send = (
      type: MouseInputEvent["type"],
      at: Point,
      offset: Point,
    ): boolean => {
      lostPress = false;
      hear({
        type,
        x: at.x,
        y: at.y,
        globalX: pointer.x + offset.x,
        globalY: pointer.y + offset.y,
      });
      return lostPress;
    };
    /** An event the page hears `offset` away from the system's pointer. */
    const mouse = (type: MouseInputEvent["type"], offset: Point): boolean =>
      send(type, { x: 10, y: 10 }, offset);
    /** An event at the system's pointer, `at` this place in the page. */
    const mouseAt = (type: MouseInputEvent["type"], at: Point): boolean =>
      send(type, at, ON_POINTER);
    /** The system's pointer goes there, and no page hears of it. */
    const pointTo = (point: Point): void => {
      pointer = point;
      harness.setPointer(pointer);
    };
    const movePointer = (): void =>
      pointTo({ x: pointer.x + 10, y: pointer.y });
    /** The person moves the mouse over the page. */
    const move = (): void => {
      // A move counts against an earlier reading of the pointer.
      mouse("mouseMove", ON_POINTER);
      movePointer();
      mouse("mouseMove", ON_POINTER);
    };
    /** Resolves once whatever the mouse queued has run. */
    const settled = () =>
      harness.viewport.refreshAfterNavigation(harness.entry);
    const scale = () => harness.viewport.effectiveSurfaceScale(harness.entry);
    const after = async (ms: number): Promise<number> => {
      await vi.advanceTimersByTimeAsync(ms);
      await settled();
      return scale();
    };
    return {
      harness,
      finger,
      mouse,
      mouseAt,
      pointTo,
      movePointer,
      move,
      settled,
      scale,
      after,
    };
  }

  /**
   * Puts the tab's own debug session back behind `phoneHeldTab`'s pretend
   * finger, held and ready as a viewer's input finds it.
   */
  async function withRealTouches(entry: BrowserViewEntry) {
    const { debugSession } = entry;
    if (debugSession === null) throw new Error("expected a debug session");
    vi.mocked(debugSession.isTouchBusy).mockRestore();
    vi.mocked(debugSession.whenTouchSettled).mockRestore();
    await debugSession.acquire().ready();
    return (type: "touchStart" | "touchEnd") =>
      debugSession.dispatch(
        { kind: "root" },
        {
          kind: "cdpDispatchTouchEvent",
          type,
          touchPoints: type === "touchStart" ? [{ id: 1, x: 100, y: 200 }] : [],
          modifiers: null,
          timestamp: null,
          frameDocument: null,
        },
      );
  }

  /** Holds the page's next answer about its geometry until it is let go. */
  function holdNextRead(webContents: PhoneDensityWebContents) {
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    const read = webContents.executeJavaScript.bind(webContents);
    vi.spyOn(webContents, "executeJavaScript").mockImplementationOnce(
      async (script, userGesture) => {
        asked.resolve();
        await answer.promise;
        return read(script, userGesture);
      },
    );
    return { asked: asked.promise, letGo: answer.resolve };
  }

  /** Has the window refuse the next `count` boxes it is asked for. */
  function refuseBoxes(viewport: BrowserViewViewport, count: number): void {
    const report = viewport.reportPresentation.bind(viewport);
    let left = count;
    vi.spyOn(viewport, "reportPresentation").mockImplementation(
      (windowId, result) => {
        report(windowId, { ...result, applied: left <= 0 });
        left -= 1;
      },
    );
  }

  it("keeps the phone density when a person moves over a clipped phone Fit", async () => {
    const tab = await phoneHeldTab(false);
    const request = tab.harness.presentations.at(-1);
    if (request === undefined)
      throw new Error("expected the phone Fit request");
    const presentationsBefore = tab.harness.presentations.length;
    const sameAck = {
      requestId: request.requestId,
      registrationId: request.registrationId,
      revision: request.revision,
      applied: true,
      squeeze: 1,
      corner: { x: 0, y: 0 },
    };

    tab.harness.viewport.reportPresentation("window-1", {
      ...sameAck,
      clipped: true,
    });
    tab.move();
    await tab.settled();

    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
    expect(tab.harness.presentations).toHaveLength(presentationsBefore);
  });

  it("keeps a superseded density drawing out of the replacement capture proof", async () => {
    const { viewport, entry, webContents, presentations, fitBlocks } = (
      await phoneHeldTab(false)
    ).harness;
    const debug = entry.debugSession;
    if (!debug) throw new Error("missing density session");
    const capture = viewport.attachPhoneFit(entry);
    const override = debug.setViewportDensityOverride.bind(debug);
    const asked = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    vi.spyOn(debug, "setViewportDensityOverride").mockImplementationOnce(
      async (input) => {
        await override(input);
        asked.resolve();
        await done.promise;
      },
    );
    const first = viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: PHONE_INPUT.revision + 1,
    });
    const superseded = expect(first).rejects.toThrow("superseded");
    await asked.promise;
    const read = holdNextRead(webContents);
    const next = viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: PHONE_INPUT.revision + 2,
    });
    done.resolve();
    await read.asked;
    const request = presentations.at(-1);
    if (!request) throw new Error("missing drawing");
    expect(request.revision).toBe(PHONE_INPUT.revision + 1);
    viewport.reportPresentation("window-1", {
      requestId: request.requestId,
      revision: request.revision,
      registrationId: request.registrationId,
      corner: { x: 0, y: 0 },
      applied: true,
      clipped: true,
      squeeze: 1,
    });
    capture.probe(
      "window.__traycerCaptureHelper.matchesViewport(390, 844)",
    )?.();
    read.letGo();
    await superseded;
    await next;
    expect(fitBlocks).toEqual([]);
  });

  it("returns to ordinary Fit once per capture and rejects late size checks", async () => {
    const { viewport, entry, presentations, fitBlocks } = (
      await phoneHeldTab(false)
    ).harness;
    const markClipped = () => {
      const request = presentations.at(-1);
      if (!request) throw new Error("missing presentation");
      viewport.reportPresentation("window-1", {
        requestId: request.requestId,
        revision: request.revision,
        registrationId: request.registrationId,
        corner: { x: 0, y: 0 },
        applied: true,
        clipped: true,
        squeeze: 1,
      });
    };
    markClipped();
    const check = "window.__traycerCaptureHelper.matchesViewport(390, 844)";
    const first = viewport.attachPhoneFit(entry);
    expect(
      first.probe("window.__traycerCaptureHelper.matchesViewport(391, 844)"),
    ).toBeNull();
    const old = first.probe(check);
    if (!old) throw new Error("missing original probe");
    const second = viewport.attachPhoneFit(entry);
    first.detach();
    old();
    expect(fitBlocks).toEqual([]);
    const current = second.probe(check);
    if (!current) throw new Error("missing current probe");
    current();
    expect(second.probe(check)).toBeNull();
    expect(fitBlocks).toEqual([true]);
    second.detach();
    const third = viewport.attachPhoneFit(entry);
    expect(fitBlocks).toEqual([true, false]);
    const replaced = third.probe(check);
    if (!replaced) throw new Error("missing fresh probe");
    const next = viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: PHONE_INPUT.revision + 1,
    });
    expect(third.probe(check)).toBeNull();
    replaced();
    await next;
    markClipped();
    expect(third.probe(check)).not.toBeNull();
    expect(fitBlocks).toEqual([true, false]);
  });

  it("keeps hover rescale pending until a held scroll gesture ends", async () => {
    const tab = await phoneHeldTab(false);
    const { entry, viewport, presentations, webContents, scaleHolds } =
      tab.harness;
    const request = presentations.at(-1);
    if (request === undefined)
      throw new Error("expected the phone Fit request");
    const hold = {
      registrationId: request.registrationId,
      requestId: request.requestId,
    };
    const before = presentations.length;
    const metricsBefore = webContents.debugger.commands.filter(
      ({ method }) => method === "Emulation.setDeviceMetricsOverride",
    ).length;

    tab.finger.land();
    viewport.observeGuestTouch(entry, "touchStart");
    viewport.observeGuestTouch(entry, "gestureScrollBegin");
    tab.move();
    await tab.settled();
    expect(presentations).toHaveLength(before);
    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);

    await tab.finger.lift();
    await tab.settled();
    expect(presentations).toHaveLength(before);
    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
    expect(
      webContents.debugger.commands.filter(
        ({ method }) => method === "Emulation.setDeviceMetricsOverride",
      ),
    ).toHaveLength(metricsBefore);

    viewport.observeGuestTouch(entry, "gestureScrollEnd");
    await tab.settled();
    expect(presentations).toHaveLength(before + 1);
    expect(tab.scale()).toBe(1);
    expect(scaleHolds).toEqual([
      { ...hold, holdScale: true },
      { ...hold, holdScale: false },
    ]);
  });

  it("releases a cancelled scroll without a gestureScrollEnd", async () => {
    const tab = await phoneHeldTab(false);
    const { entry, viewport, presentations, scaleHolds } = tab.harness;
    const request = presentations.at(-1);
    if (request === undefined)
      throw new Error("expected the phone Fit request");
    const hold = {
      registrationId: request.registrationId,
      requestId: request.requestId,
    };

    tab.finger.land();
    viewport.observeGuestTouch(entry, "touchStart");
    viewport.observeGuestTouch(entry, "gestureScrollBegin");
    viewport.observeGuestTouch(entry, "touchCancel");
    await tab.settled();
    expect(scaleHolds).toEqual([{ ...hold, holdScale: true }]);

    await tab.finger.lift();
    await tab.settled();
    expect(scaleHolds).toEqual([
      { ...hold, holdScale: true },
      { ...hold, holdScale: false },
    ]);
  });

  it("ignores a pending release after a newer viewport", async () => {
    const tab = await phoneHeldTab(false);
    const { entry, viewport, presentations, scaleHolds } = tab.harness;
    const request = presentations.at(-1);
    if (request === undefined)
      throw new Error("expected the phone Fit request");
    viewport.reportPresentation("window-1", {
      requestId: request.requestId,
      registrationId: request.registrationId,
      revision: request.revision,
      applied: true,
      squeeze: 1,
      corner: { x: 0, y: 0 },
      clipped: true,
    });
    const hold = {
      registrationId: request.registrationId,
      requestId: request.requestId,
    };

    tab.finger.land();
    viewport.observeGuestTouch(entry, "touchStart");
    viewport.observeGuestTouch(entry, "gestureScrollBegin");
    viewport.observeGuestTouch(entry, "gestureScrollEnd");
    await tab.settled();
    expect(scaleHolds).toEqual([{ ...hold, holdScale: true }]);

    await viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: request.revision + 1,
      geometry: { ...PHONE_INPUT.geometry, width: 391 },
      touch: true,
    });
    const newerRequest = presentations.at(-1);
    if (newerRequest === undefined)
      throw new Error("expected the newer viewport");
    expect(newerRequest.revision).toBe(request.revision + 1);
    expect(newerRequest.width).not.toBe(request.width);

    await tab.finger.lift();
    await tab.settled();
    expect(scaleHolds).toEqual([{ ...hold, holdScale: true }]);
  });

  it("takes the enlargement off in one step for the person's move, keeping the phone's layout", async () => {
    const tab = await phoneHeldTab(false);
    const { commands } = tab.harness.webContents.debugger;
    const commandsBefore = commands.length;
    const presentedBefore = tab.harness.presentations.length;

    tab.move();
    await tab.settled();

    const metrics = commands
      .slice(commandsBefore)
      .filter((command) => command.method.endsWith("DeviceMetricsOverride"));
    // The override is only ever set again, never cleared.
    expect(metrics.map((command) => command.method)).not.toContain(
      "Emulation.clearDeviceMetricsOverride",
    );
    expect(metrics.at(-1)?.params).toMatchObject({
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      scale: 1,
      mobile: true,
    });
    expect(tab.harness.presentations.slice(presentedBefore)).toEqual([
      expect.objectContaining({ width: 390, height: 844, densityScale: 1 }),
    ]);
    expect(tab.scale()).toBe(1);
  });

  it("takes the enlargement off for the person's move while the page still loads", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { webContents } = tab.harness;
    const { mainFrame } = tab.harness.entry.webContents;
    if (!mainFrame) throw new Error("expected a main frame");
    const read = webContents.executeJavaScript.bind(webContents);
    // Electron keeps a script given to the web contents until the load ends.
    vi.spyOn(webContents, "executeJavaScript").mockImplementation(
      () => new Promise(() => {}),
    );
    vi.spyOn(mainFrame, "executeJavaScript").mockImplementation((script) =>
      read(script, false),
    );

    tab.move();
    await sending();

    expect(tab.scale()).toBe(1);
  });

  /** The phone holds the tab with touch on, and then its page stops answering. */
  async function failASizeChange(request: {
    readonly remoteHolder: boolean;
    readonly touch: boolean;
    readonly dpr: number;
  }) {
    vi.useFakeTimers();
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 2,
      pageKind: "responsive",
    });
    const held = {
      ...PHONE_INPUT,
      touch: true,
      geometry: { ...PHONE_INPUT.geometry, dpr: request.dpr },
    };
    await harness.viewport.apply(harness.entry, held);
    const { mainFrame } = harness.entry.webContents;
    if (!mainFrame) throw new Error("expected a main frame");
    vi.spyOn(mainFrame, "executeJavaScript").mockImplementation(
      () => new Promise(() => {}),
    );
    const before = harness.webContents.debugger.commands.length;
    const failed = expect(
      harness.viewport.apply(harness.entry, {
        ...held,
        remoteHolder: request.remoteHolder,
        touch: request.touch,
        geometry: { ...held.geometry, width: 400 },
        revision: held.revision + 1,
      }),
    ).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(30_000);
    await failed;
    return harness.webContents.debugger.commands.slice(before);
  }

  function touchSwitches(commands: readonly RecordedCommand[]) {
    return commands.filter(
      ({ method }) => method === "Emulation.setTouchEmulationEnabled",
    );
  }

  it("turns touch off when the desktop takes the tab back from a page that does not answer", async () => {
    const commands = await failASizeChange({
      remoteHolder: false,
      touch: false,
      dpr: PHONE_INPUT.geometry.dpr,
    });

    expect(touchSwitches(commands).at(-1)?.params).toMatchObject({
      enabled: false,
    });
  });

  it("leaves touch on when the phone's own new size is not answered", async () => {
    const commands = await failASizeChange({
      remoteHolder: true,
      touch: true,
      dpr: PHONE_INPUT.geometry.dpr,
    });

    expect(touchSwitches(commands)).not.toContainEqual(
      expect.objectContaining({
        params: expect.objectContaining({ enabled: false }),
      }),
    );
  });

  it("takes the phone's zoom off, too, when the phone's screen is no sharper than the computer's", async () => {
    const commands = await failASizeChange({
      remoteHolder: false,
      touch: false,
      dpr: 2,
    });

    const zoomOff = commands.findIndex(
      ({ method, params }) =>
        method === "Emulation.setPageScaleFactor" &&
        params?.pageScaleFactor === 1,
    );
    const touchOff = commands.findIndex(
      ({ method, params }) =>
        method === "Emulation.setTouchEmulationEnabled" &&
        params?.enabled === false,
    );
    expect(zoomOff).toBeGreaterThanOrEqual(0);
    expect(touchOff).toBeGreaterThan(zoomOff);
  });

  it("leaves the zoom alone when the phone's own new size is not answered", async () => {
    const commands = await failASizeChange({
      remoteHolder: true,
      touch: true,
      dpr: 2,
    });

    expect(commands).not.toContainEqual(
      expect.objectContaining({
        method: "Emulation.setPageScaleFactor",
        params: { pageScaleFactor: 1 },
      }),
    );
  });

  it("asks the next page for its size when a change of page loses the answer", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 2,
      pageKind: "responsive",
    });
    const { mainFrame } = harness.entry.webContents;
    if (!mainFrame) throw new Error("expected a main frame");
    const asked = Promise.withResolvers<void>();
    vi.spyOn(mainFrame, "executeJavaScript").mockImplementationOnce(() => {
      asked.resolve();
      return new Promise(() => {});
    });
    const applying = harness.viewport.apply(harness.entry, PHONE_INPUT);
    await asked.promise;

    harness.viewport.noteDocumentReplaced(harness.entry);

    await expect(applying).resolves.toEqual(PHONE_INPUT.geometry);
  });

  it("keeps the next layout's read askable when the read of one that gave up gives up too", async () => {
    vi.useFakeTimers();
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 2,
      pageKind: "responsive",
    });
    const { mainFrame } = harness.entry.webContents;
    if (!mainFrame) throw new Error("expected a main frame");
    const read = harness.webContents.executeJavaScript.bind(
      harness.webContents,
    );
    // The size before the layout, then never the one the layout asks for.
    const asked = vi
      .spyOn(mainFrame, "executeJavaScript")
      .mockImplementationOnce((script) => read(script, false))
      .mockResolvedValue({ width: 1, height: 1, dpr: 1 });
    const refused = harness.viewport.apply(harness.entry, PHONE_INPUT).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(3_500);
    asked.mockImplementation(() => new Promise(() => {}));
    // The layout gives up at 4 s and the earlier one is landed again, whose
    // read waits until 8 s. The first layout's last read gives up at 7.5 s.
    await vi.advanceTimersByTimeAsync(4_250);
    const before = asked.mock.calls.length;
    asked.mockImplementation((script) => read(script, false));

    harness.viewport.noteDocumentReplaced(harness.entry);

    expect(asked).toHaveBeenCalledTimes(before + 1);
    // No more time passes: the earlier layout lands on this answer.
    expect(await refused).toMatchObject({
      message: "The browser did not apply its viewport in time.",
    });
  });

  it("leaves the enlargement off after a leave with the pointer still on the tab", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    tab.move();
    await tab.settled();

    tab.mouse("mouseLeave", ON_POINTER);

    expect(await tab.after(1_500)).toBe(1);
    expect(await tab.after(2_999)).toBe(1);
    // The request's box, and the one without the enlargement.
    expect(tab.harness.presentations).toHaveLength(2);
  });

  it("enlarges the page again at the first look after the pointer is off the tab", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    tab.move();
    await tab.settled();

    tab.pointTo(OFF_THE_TAB);

    expect(await tab.after(1_499)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
    expect(tab.harness.presentations.at(-1)).toMatchObject({
      width: 489,
      height: 1_059,
      densityScale: ENLARGED,
    });
  });

  it("enlarges the page again at the first look 4.5 s after the pointer last moved", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    tab.move();
    await tab.settled();

    expect(await tab.after(4_499)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  it("counts a pointer that moved on the tab without an event as moved", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    tab.move();
    await tab.settled();
    expect(await tab.after(1_000)).toBe(1);

    tab.movePointer();

    // Seen at 1.5 s, so the 4.5 s end with the look at 6 s.
    expect(await tab.after(4_999)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  it("starts the 4.5 s again on each move", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);

    tab.move();
    expect(await tab.after(4_499)).toBe(1);
    tab.move();
    expect(await tab.after(4_499)).toBe(1);
    tab.move();
    expect(await tab.after(4_499)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  // The tab's box is 390 x 844 from (410, 200): the pointer at (510, 400) is
  // over the page's point 100 across and 200 down, which the enlarged page
  // hears as `ENLARGED` times that.
  it.each([
    { label: "1 px inside its left edge", to: { x: 411, y: 600 }, scale: 1 },
    {
      label: "1 px past its left edge",
      to: { x: 409, y: 600 },
      scale: ENLARGED,
    },
    { label: "1 px inside its right edge", to: { x: 799, y: 600 }, scale: 1 },
    {
      label: "1 px past its right edge",
      to: { x: 801, y: 600 },
      scale: ENLARGED,
    },
    { label: "1 px inside its top edge", to: { x: 600, y: 201 }, scale: 1 },
    {
      label: "1 px past its top edge",
      to: { x: 600, y: 199 },
      scale: ENLARGED,
    },
    {
      label: "1 px inside its bottom edge",
      to: { x: 600, y: 1_043 },
      scale: 1,
    },
    {
      label: "1 px past its bottom edge",
      to: { x: 600, y: 1_045 },
      scale: ENLARGED,
    },
  ])(
    "takes the pointer $label for on the tab, or off it",
    async ({ to, scale }) => {
      vi.useFakeTimers();
      const tab = await phoneHeldTab(false);
      // The window reports the page where its events show it: (410, 200).
      tab.harness.setDrawnCorner({ x: 310, y: 150 });
      tab.mouse("mouseMove", ON_POINTER);
      tab.movePointer();
      tab.mouseAt("mouseMove", { x: 100 * ENLARGED, y: 200 * ENLARGED });
      await tab.settled();

      tab.pointTo(to);

      expect(await tab.after(1_500)).toBeCloseTo(scale, 6);
    },
  );

  /**
   * A tab in a window at 125%, its page's corner at (410, 200) on the screen
   * and so 487.5 wide there. The mouse was last heard of near its left edge.
   */
  async function mouseSeenInZoomedWindow() {
    vi.useFakeTimers();
    const tab = await phoneHeldTabInWindow(false, 1.25);
    tab.move();
    await tab.settled();
    // 39 across and 200 down the page, which the window draws 1.25 times as far.
    tab.pointTo({ x: 410 + 39 * 1.25, y: 450 });
    tab.mouseAt("mouseMove", { x: 39, y: 200 });
    return tab;
  }

  it("counts a mouse resting near the right edge of a page a zoomed window draws", async () => {
    const tab = await mouseSeenInZoomedWindow();

    // 90% across the page, with no event to say so.
    tab.pointTo({ x: 410 + 0.9 * 487.5, y: 450 });

    expect(await tab.after(5_000)).toBe(1);
    expect(await tab.after(1_000)).toBeCloseTo(ENLARGED, 6);
  });

  it("counts a mouse just right of that page for off the tab", async () => {
    const tab = await mouseSeenInZoomedWindow();

    tab.pointTo({ x: 410 + 487.5 + 2, y: 450 });

    expect(await tab.after(1_500)).toBeCloseTo(ENLARGED, 6);
  });

  it("works the tab's box out again on the next visit", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    tab.move();
    await tab.settled();
    tab.pointTo(OFF_THE_TAB);
    expect(await tab.after(1_500)).toBeCloseTo(ENLARGED, 6);

    // The tab is now where the pointer is, as the window reports it too.
    tab.harness.setDrawnCorner({ x: 1_900, y: 342 });
    tab.move();

    expect(await tab.after(1_500)).toBe(1);
  });

  it("measures the tab by the phone's new shape once it turns under the mouse", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { viewport, entry } = tab.harness;
    // The page's corner is at (410, 200).
    tab.mouse("mouseMove", ON_POINTER);
    tab.movePointer();
    tab.mouseAt("mouseMove", { x: 100 * ENLARGED, y: 200 * ENLARGED });
    await tab.settled();
    await viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: 2,
      geometry: { width: 844, height: 390, dpr: PHONE_DENSITY_DPR },
    });

    // 600 across the turned page, where the upright box does not reach.
    tab.pointTo({ x: 1_010, y: 400 });
    tab.mouseAt("mouseMove", { x: 600, y: 200 });

    expect(await tab.after(1_500)).toBe(1);
    expect(await tab.after(2_999)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  it.each([
    { label: "on the tab", to: ON_THE_TAB, rest: 4_500 },
    { label: "off the tab", to: OFF_THE_TAB, rest: 1_500 },
  ])(
    "does not look while a button is down, then from the release, with the pointer $label",
    async ({ to, rest }) => {
      vi.useFakeTimers();
      const tab = await phoneHeldTab(false);
      tab.move();
      await tab.settled();
      tab.mouse("mouseDown", ON_POINTER);
      tab.pointTo(to);
      expect(await tab.after(60_000)).toBe(1);

      tab.mouse("mouseUp", ON_POINTER);

      expect(await tab.after(rest - 1)).toBe(1);
      expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
    },
  );

  interface MouseCase {
    readonly label: string;
    /** The page reported the pointer's place before. */
    readonly read: boolean;
    /** The system's pointer moved since. */
    readonly moved: boolean;
    readonly type: MouseInputEvent["type"];
    readonly offset: Point;
  }

  async function phoneHeldTabAfter(input: MouseCase) {
    const tab = await phoneHeldTab(false);
    if (input.read) tab.mouse("mouseMove", ON_POINTER);
    if (input.moved) tab.movePointer();
    tab.mouse(input.type, input.offset);
    await tab.settled();
    // A new request lands unenlarged when the mouse counts as in use: a press
    // starts no switch of its own.
    await tab.harness.viewport.apply(tab.harness.entry, {
      ...PHONE_INPUT,
      touch: false,
      revision: 2,
    });
    return tab;
  }

  const PERSONS: readonly MouseCase[] = [
    {
      label: "a move 64 px across from the pointer",
      read: true,
      moved: true,
      type: "mouseMove",
      offset: { x: 64, y: 0 },
    },
    {
      label: "a move 64 px down from the pointer",
      read: true,
      moved: true,
      type: "mouseMove",
      offset: { x: 0, y: -64 },
    },
    {
      label: "a press 4 px across from a pointer that stayed put",
      read: true,
      moved: false,
      type: "mouseDown",
      offset: { x: -4, y: 0 },
    },
    {
      label: "a press 4 px down, with no earlier reading of the pointer",
      read: false,
      moved: false,
      type: "mouseDown",
      offset: { x: 0, y: 4 },
    },
  ];

  it.each(PERSONS)("takes $label for the person's", async (input) => {
    const tab = await phoneHeldTabAfter(input);

    expect(tab.scale()).toBe(1);
  });

  const NOT_PERSONS: readonly MouseCase[] = [
    {
      label: "a first move, with no earlier reading of the pointer",
      read: false,
      moved: false,
      type: "mouseMove",
      offset: ON_POINTER,
    },
    {
      label: "a move while the pointer stayed put",
      read: true,
      moved: false,
      type: "mouseMove",
      offset: ON_POINTER,
    },
    {
      label: "a move 65 px across from the pointer",
      read: true,
      moved: true,
      type: "mouseMove",
      offset: { x: -65, y: 0 },
    },
    {
      label: "a move 65 px down from the pointer",
      read: true,
      moved: true,
      type: "mouseMove",
      offset: { x: 0, y: 65 },
    },
    {
      label: "a press 5 px across from the pointer",
      read: true,
      moved: true,
      type: "mouseDown",
      offset: { x: 5, y: 0 },
    },
    {
      label: "a press 5 px down from the pointer",
      read: true,
      moved: true,
      type: "mouseDown",
      offset: { x: 0, y: -5 },
    },
    {
      label: "a leave from a page the person never used",
      read: true,
      moved: true,
      type: "mouseLeave",
      offset: ON_POINTER,
    },
  ];

  it.each([
    { label: "a leave", type: "mouseLeave" as const },
    { label: "a wheel step", type: "mouseWheel" as const },
  ])(
    "takes a move for another's when $label already read the pointer there",
    async ({ type }) => {
      const tab = await phoneHeldTab(false);
      tab.mouse("mouseMove", ON_POINTER);
      tab.movePointer();
      tab.mouse(type, { x: 200, y: 0 });
      tab.mouse("mouseMove", ON_POINTER);
      await tab.settled();

      expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
      expect(tab.harness.rescales).toEqual([]);
    },
  );

  it.each([
    { label: "a press", types: ["mouseDown", "mouseUp"] as const },
    { label: "a wheel step", types: ["mouseWheel"] as const },
  ])("starts no switch for $label", async ({ types }) => {
    const tab = await phoneHeldTab(false);

    for (const type of types) tab.mouse(type, ON_POINTER);
    await tab.settled();

    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
    expect(tab.harness.rescales).toEqual([]);
  });

  it("sends a press after the switch queued before it, and starts no switch while the page has it", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const sent = vi.mocked(tab.harness.webContents.sendInputEvent);

    // The page answers where the press is after the switch: it was asked for
    // after the switch's own read of the page.
    const lookup = Promise.withResolvers<boolean>();
    vi.spyOn(
      tab.harness.webContents,
      "executeJavaScriptInIsolatedWorld",
    ).mockReturnValueOnce(lookup.promise);

    // Pressed before the switch the move asked for has had its turn.
    tab.move();
    tab.mouse("mouseDown", ON_POINTER);
    await tab.settled();
    // The page has not got the press, so it can change size under it.
    expect(tab.scale()).toBe(1);
    expect(sent).not.toHaveBeenCalled();
    lookup.resolve(false);
    await sending();

    // The pointer is at 310,300 of the page, whose corner the window reports
    // at 200,100.
    const down = expect.objectContaining({ type: "mouseDown", x: 310, y: 300 });
    expect(sent.mock.calls).toEqual([[down]]);
    // A mouse at rest this long brings the enlargement back, but not now.
    expect(await tab.after(15_000)).toBe(1);

    tab.mouse("mouseUp", ON_POINTER);
    await sending();

    expect(sent.mock.calls).toEqual([
      [down],
      [expect.objectContaining({ type: "mouseUp", x: 310, y: 300 })],
    ]);
    expect(await tab.after(15_000)).toBeCloseTo(ENLARGED, 6);
  });

  it("keeps reading the pointer while the desktop holds the tab", async () => {
    const tab = await phoneHeldTab(false);
    const { viewport, entry } = tab.harness;
    tab.mouse("mouseMove", ON_POINTER);
    await viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: 2,
      remoteHolder: false,
      phoneDensity: false,
    });
    tab.movePointer();
    tab.mouse("mouseMove", ON_POINTER);
    await viewport.apply(entry, { ...PHONE_INPUT, revision: 3 });

    // The pointer has not moved since, so this one is not the person's.
    tab.mouse("mouseMove", ON_POINTER);
    await tab.settled();

    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
  });

  it.each(NOT_PERSONS)("keeps the enlargement on for $label", async (input) => {
    const tab = await phoneHeldTabAfter(input);

    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
    expect(tab.harness.rescales).toEqual([]);
  });

  it.each([
    {
      label: "a viewer holds the tab without phone density",
      remoteHolder: true,
      phoneDensity: false,
    },
    {
      label: "the desktop holds the tab again",
      remoteHolder: false,
      phoneDensity: true,
    },
  ])(
    "does not count the mouse while $label",
    async ({ remoteHolder, phoneDensity }) => {
      const tab = await phoneHeldTab(false);
      const { viewport, entry, presentations } = tab.harness;
      await viewport.apply(entry, {
        ...PHONE_INPUT,
        revision: 2,
        remoteHolder,
        phoneDensity,
      });

      tab.move();
      tab.mouse("mouseDown", ON_POINTER);
      tab.mouse("mouseUp", ON_POINTER);
      await viewport.apply(entry, { ...PHONE_INPUT, revision: 3 });

      expect(presentations.at(-1)?.densityScale).toBeCloseTo(ENLARGED, 6);
      expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
    },
  );

  /** The person presses, the desktop takes the tab, and the press may end. */
  async function pressedAsTheDesktopTookTheTab(release: boolean) {
    const tab = await phoneHeldTab(false);
    const { viewport, entry } = tab.harness;
    tab.move();
    await tab.settled();
    tab.mouse("mouseDown", ON_POINTER);
    await viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: 2,
      remoteHolder: false,
      phoneDensity: false,
    });
    if (release) tab.mouse("mouseUp", ON_POINTER);
    const phoneTakesTheTab = () =>
      viewport.apply(entry, { ...PHONE_INPUT, revision: 3 });
    return { tab, phoneTakesTheTab };
  }

  it.each([
    { label: "its release, which goes unread", release: true },
    { label: "no release at all", release: false },
  ])(
    "gives the phone its enlargement back after a press the desktop took the tab under, with $label",
    async ({ release }) => {
      const { tab, phoneTakesTheTab } =
        await pressedAsTheDesktopTookTheTab(release);
      tab.pointTo(OFF_THE_TAB);

      await phoneTakesTheTab();

      expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
      expect(tab.harness.presentations.at(-1)?.densityScale).toBeCloseTo(
        ENLARGED,
        6,
      );
    },
  );

  it("enlarges for the phone that takes the tab back with the mouse still over it, until the mouse moves", async () => {
    const { tab, phoneTakesTheTab } = await pressedAsTheDesktopTookTheTab(true);

    await phoneTakesTheTab();
    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);

    tab.move();
    await tab.settled();
    expect(tab.scale()).toBe(1);
  });

  it("gives the phone its enlargement back after a release that went unread because a change failed altogether", async () => {
    const tab = await phoneHeldTab(false);
    const { viewport, entry } = tab.harness;
    tab.move();
    await tab.settled();
    tab.mouse("mouseDown", ON_POINTER);
    // The phone is turned, and the window refuses that and the way back.
    refuseBoxes(viewport, 2);
    await expect(
      viewport.apply(entry, {
        ...PHONE_INPUT,
        revision: 2,
        geometry: { width: 844, height: 390, dpr: PHONE_DENSITY_DPR },
      }),
    ).rejects.toThrow("could not be restored");
    tab.mouse("mouseUp", ON_POINTER);
    tab.pointTo(OFF_THE_TAB);

    await viewport.apply(entry, { ...PHONE_INPUT, revision: 3 });

    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
  });

  it("keeps the mouse in use through a new request from the phone that holds the tab", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { viewport, entry, presentations } = tab.harness;
    tab.move();
    await tab.settled();

    // The phone is turned.
    await viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: 2,
      geometry: { width: 844, height: 390, dpr: PHONE_DENSITY_DPR },
    });

    expect(tab.scale()).toBe(1);
    expect(presentations.at(-1)).toMatchObject({
      width: 844,
      height: 390,
      densityScale: 1,
    });
    // And it is still watched.
    tab.pointTo(OFF_THE_TAB);
    expect(await tab.after(1_500)).toBeCloseTo(ENLARGED, 6);
  });

  it("does not switch under a finger that is down, and makes one change once it lifts", async () => {
    const tab = await phoneHeldTab(false);
    tab.finger.land();
    for (let moves = 0; moves < 5; moves += 1) tab.move();
    await tab.settled();
    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
    expect(tab.harness.presentations).toHaveLength(1);

    await tab.finger.lift();
    await tab.settled();

    expect(tab.scale()).toBe(1);
    expect(tab.harness.presentations).toHaveLength(2);
    expect(tab.harness.rescales).toEqual([false]);
  });

  it.each([
    { label: "rests on the tab", to: ON_THE_TAB, rest: 10_500 },
    { label: "goes off the tab", to: OFF_THE_TAB, rest: 1_500 },
  ])(
    "enlarges again at the lift when the mouse $label while a finger is down",
    async ({ to, rest }) => {
      vi.useFakeTimers();
      const tab = await phoneHeldTab(false);
      tab.move();
      await tab.settled();
      tab.finger.land();
      tab.pointTo(to);
      expect(await tab.after(rest)).toBe(1);
      expect(await tab.after(60_000)).toBe(1);

      await tab.finger.lift();
      await tab.settled();

      expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
    },
  );

  it("switches when the mouse comes back to where it rested, with its moves handled once it is there again", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    // An earlier visit: the mouse rests on a point, then leaves the page.
    tab.move();
    await tab.settled();
    tab.pointTo(OFF_THE_TAB);
    tab.mouse("mouseLeave", ON_POINTER);
    expect(await tab.after(1_500)).toBeCloseTo(ENLARGED, 6);

    tab.pointTo(ON_THE_TAB);
    tab.mouse("mouseMove", ON_POINTER);
    tab.mouse("mouseMove", ON_POINTER);
    await tab.settled();

    expect(tab.scale()).toBe(1);
  });

  it.each([{ touch: false }, { touch: true }])(
    "keeps the phone's layout held while unenlarged, with touch $touch",
    async ({ touch }) => {
      const tab = await phoneHeldTab(touch);
      const { webContents } = tab.harness;
      const limits = vi.spyOn(webContents, "setVisualZoomLevelLimits");
      webContents.simulateOriginZoom(1.25);
      const readsBefore = webContents.evalExpressions.length;

      tab.move();
      await tab.settled();

      expect(tab.scale()).toBe(1);
      const reads = webContents.evalExpressions.slice(readsBefore);
      expect(reads.length).toBeGreaterThan(0);
      expect(
        reads.filter((script) => !script.includes("visualViewport")),
      ).toEqual([]);
      expect(limits).not.toHaveBeenCalledWith(1, 5);
      expect(webContents.debugger.attached).toBe(true);
    },
  );

  it("answers a Fit that arrives while the mouse is in use with the phone's dpr, and enlarges it once the pointer is off the tab", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { viewport, entry, presentations } = tab.harness;
    tab.move();
    await tab.settled();

    await expect(
      viewport.apply(entry, {
        ...PHONE_INPUT,
        revision: 2,
        geometry: { width: 400, height: 800, dpr: PHONE_DENSITY_DPR },
      }),
    ).resolves.toEqual({ width: 400, height: 800, dpr: PHONE_DENSITY_DPR });
    expect(presentations.at(-1)).toMatchObject({
      width: 400,
      height: 800,
      densityScale: 1,
    });
    expect(viewport.effectiveDevicePixelRatio(entry, 2)).toBeCloseTo(
      PHONE_DENSITY_DPR,
      6,
    );

    tab.pointTo(OFF_THE_TAB);

    expect(await tab.after(1_500)).toBeCloseTo(ENLARGED, 6);
    expect(presentations.at(-1)).toMatchObject({
      width: 502,
      height: 1_004,
      densityScale: ENLARGED,
    });
  });

  it("goes back to the enlargement when the window refuses the switch", async () => {
    const tab = await phoneHeldTab(false);
    const { viewport, webContents, presentations } = tab.harness;
    const presentedBefore = presentations.length;
    refuseBoxes(viewport, 1);

    tab.move();
    await tab.settled();

    expect(
      presentations.slice(presentedBefore).map((box) => box.densityScale),
    ).toEqual([1, ENLARGED]);
    expect(
      webContents.debugger.commands.findLast(
        (command) => command.method === "Emulation.setDeviceMetricsOverride",
      )?.params,
    ).toMatchObject({ scale: ENLARGED });
    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
  });

  it("drops the density when the way back fails too, until the next request", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { viewport, entry, webContents, presentations } = tab.harness;
    webContents.simulateOriginZoom(1.25);
    // The switch, the way back, and the phone's size asked for once more.
    refuseBoxes(viewport, 3);

    tab.move();
    await tab.after(60_000);

    // Without a density these are the page's own zoom on the 2x display.
    expect(tab.scale()).toBe(1.25);
    expect(viewport.effectiveDevicePixelRatio(entry, 2)).toBe(2.5);
    expect(
      webContents.debugger.commands.findLast((command) =>
        command.method.endsWith("DeviceMetricsOverride"),
      )?.method,
    ).toBe("Emulation.clearDeviceMetricsOverride");
    expect(webContents.debugger.attached).toBe(false);
    // Unconfirmed: neither the mouse's rest nor a display change lands it.
    const presented = presentations.length;
    await tab.after(10_500);
    viewport.refreshDisplayScale();
    await tab.settled();
    expect(presentations).toHaveLength(presented);

    await viewport.apply(entry, { ...PHONE_INPUT, revision: 2 });
    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
  });

  it("tries a refused enlargement again, with no further event", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { viewport, presentations } = tab.harness;
    tab.move();
    await tab.settled();
    const presentedBefore = presentations.length;
    refuseBoxes(viewport, 1);

    tab.pointTo(OFF_THE_TAB);
    await tab.after(1_500);
    await tab.settled();

    expect(
      presentations.slice(presentedBefore).map((box) => box.densityScale),
    ).toEqual([ENLARGED, 1, ENLARGED]);
    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
  });

  it("stops after three refused enlargements, until the next event", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { viewport, presentations } = tab.harness;
    tab.move();
    await tab.settled();
    const presentedBefore = presentations.length;
    // The window takes the unenlarged box and refuses the enlarged one.
    const report = viewport.reportPresentation.bind(viewport);
    vi.spyOn(viewport, "reportPresentation").mockImplementation(
      (windowId, result) => {
        const applied = presentations.at(-1)?.densityScale === 1;
        report(windowId, { ...result, applied });
      },
    );
    const tries = (): number =>
      presentations
        .slice(presentedBefore)
        .filter((box) => box.densityScale === ENLARGED).length;

    tab.pointTo(OFF_THE_TAB);
    await tab.after(1_500);
    await tab.after(60_000);

    expect(tries()).toBe(3);
    expect(tab.scale()).toBe(1);
    // The mouse visits the tab and leaves again.
    tab.pointTo(ON_THE_TAB);
    tab.move();
    tab.pointTo(OFF_THE_TAB);
    await tab.after(1_500);
    await tab.after(60_000);
    expect(tries()).toBe(4);
  });

  /** The densities of the boxes asked for since `before`. */
  function densitiesSince(
    presentations: readonly PhoneDensityPresentation[],
    before: number,
  ) {
    return presentations.slice(before).map((box) => box.densityScale);
  }

  /** Keeps the window's first answer; the first `refusals` are refusals. */
  function keepFirstAnswer(viewport: BrowserViewViewport, refusals: number) {
    const report = viewport.reportPresentation.bind(viewport);
    const asked = Promise.withResolvers<() => void>();
    let left = refusals;
    let keeping = true;
    vi.spyOn(viewport, "reportPresentation").mockImplementation(
      (windowId, result) => {
        const answer = (): void => {
          report(windowId, { ...result, applied: left <= 0 });
          left -= 1;
        };
        if (!keeping) return answer();
        keeping = false;
        asked.resolve(answer);
      },
    );
    return asked.promise;
  }

  it("lands once more when the app's zoom changes while a phone is taking the tab", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 2,
      pageKind: "responsive",
    });
    const { viewport, entry, presentations } = harness;
    harness.setWindowZoom(1);
    // The first box is being asked for, so its size is already worked out.
    harness.onPresentation(() => {
      harness.onPresentation(null);
      harness.setWindowZoom(1.25);
      viewport.refreshDisplayScale();
    });

    await viewport.apply(entry, PHONE_INPUT);
    // Each waits behind the work queued before it.
    await viewport.refreshAfterNavigation(entry);
    await viewport.refreshAfterNavigation(entry);
    await viewport.refreshAfterNavigation(entry);

    const boxScale = ENLARGED / 1.25;
    expect(presentations).toEqual([
      expect.objectContaining({
        densityScale: expect.closeTo(ENLARGED, 6),
      }),
      expect.objectContaining({
        width: Math.round(PHONE_INPUT.geometry.width * boxScale),
        height: Math.round(PHONE_INPUT.geometry.height * boxScale),
        densityScale: expect.closeTo(boxScale, 6),
      }),
    ]);
  });

  it("enlarges in one more landing when the mouse leaves just as the enlargement starts to come off", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { viewport, entry, presentations } = tab.harness;
    const { debugSession } = entry;
    if (debugSession === null) throw new Error("expected a debug session");
    const before = presentations.length;
    // Called as the switch begins, before it has recorded its new density: the
    // next look finds the mouse gone, and sees nothing to change yet.
    vi.spyOn(debugSession, "holdTouchStart").mockImplementationOnce(() => {
      tab.pointTo(OFF_THE_TAB);
      vi.advanceTimersByTime(1_500);
    });

    tab.move();
    // Each waits behind the work queued before it.
    await tab.settled();
    await tab.settled();
    await tab.settled();

    expect(presentations.slice(before).map((box) => box.densityScale)).toEqual([
      1,
      expect.closeTo(ENLARGED, 6),
    ]);
  });

  it("makes a takeover wait for one unanswered page read, however many moves asked for a change", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { viewport, entry, webContents } = tab.harness;
    const read = webContents.executeJavaScript.bind(webContents);
    let sizeReads = 0;
    // The phone's size read goes unanswered; the desktop's own is answered.
    vi.spyOn(webContents, "executeJavaScript").mockImplementation(
      (script, userGesture) => {
        if (!script.includes("visualViewport"))
          return read(script, userGesture);
        sizeReads += 1;
        return Promise.withResolvers<never>().promise;
      },
    );
    // Some before the change's turn comes, some while it reads.
    tab.move();
    tab.move();
    tab.move();
    await vi.advanceTimersByTimeAsync(0);
    expect(sizeReads).toBe(1);
    tab.move();
    tab.move();
    tab.move();

    let hasLanded = false;
    void viewport
      .apply(entry, { ...PHONE_INPUT, revision: 2, remoteHolder: false })
      .then(() => {
        hasLanded = true;
      });
    await vi.advanceTimersByTimeAsync(4_000);

    expect(hasLanded).toBe(true);
    expect(sizeReads).toBe(1);
  });

  it("looks again for a change that came while the page was being read", async () => {
    const tab = await phoneHeldTab(false);
    const { viewport, presentations, webContents } = tab.harness;
    const read = webContents.executeJavaScript.bind(webContents);
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    const steps: string[] = [];
    vi.spyOn(webContents, "executeJavaScript").mockImplementation(
      async (script, userGesture) => {
        steps.push("read");
        if (steps.length === 1) {
          asked.resolve();
          await answer.promise;
        }
        return read(script, userGesture);
      },
    );
    tab.harness.onPresentation(() => steps.push("present"));
    tab.harness.setDisplayScale(1);
    viewport.refreshDisplayScale();
    await asked.promise;

    tab.harness.setDisplayScale(1.5);
    viewport.refreshDisplayScale();
    answer.resolve();
    await tab.settled();

    // The held look and its landing's read back, which already has the newest
    // scale; then the second look, and last the read this wait makes itself.
    expect(steps).toEqual(["read", "present", "read", "read", "read"]);
    expect(presentations.at(-1)?.densityScale).toBeCloseTo(
      PHONE_DENSITY_DPR / 1.5,
      6,
    );
  });

  it("asks for the phone's size once more after a switch and its way back both fail", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { viewport, presentations, webContents } = tab.harness;
    const before = presentations.length;
    refuseBoxes(viewport, 2);

    tab.move();
    await tab.settled();
    await tab.settled();

    // The switch, the way back, then the phone's size once more.
    expect(densitiesSince(presentations, before)).toHaveLength(3);
    expect(
      webContents.debugger.commands.findLast(
        (command) => command.method === "Emulation.setDeviceMetricsOverride",
      )?.params,
    ).toMatchObject({ width: 390, height: 844 });
  });

  it("warns once and asks nothing more when the phone's size fails again", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(log, "warn");
    const tab = await phoneHeldTab(false);
    const { viewport, presentations } = tab.harness;
    const before = presentations.length;
    refuseBoxes(viewport, 3);

    tab.move();
    await tab.after(1_000);
    await tab.after(60_000);
    viewport.refreshDisplayScale();
    await tab.settled();

    // The fourth box is the refused request's own way back.
    expect(densitiesSince(presentations, before)).toHaveLength(4);
    expect(
      warn.mock.calls.filter(
        ([message]) =>
          message === "[browser-view] phone density could not be restored",
      ),
    ).toHaveLength(1);
    warn.mockRestore();
  });

  it("asks for nothing extra when the phone has sent a newer size meanwhile", async () => {
    const tab = await phoneHeldTab(false);
    const { viewport, entry, presentations, webContents } = tab.harness;
    const before = presentations.length;
    const asked = keepFirstAnswer(viewport, 2);

    tab.move();
    const answer = await asked;
    const newer = viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: 2,
      geometry: { width: 400, height: 800, dpr: PHONE_DENSITY_DPR },
    });
    answer();
    await newer;
    await tab.settled();
    await tab.settled();

    // The switch, the way back, and the newer size: nothing after it.
    expect(densitiesSince(presentations, before)).toHaveLength(3);
    expect(
      webContents.debugger.commands.findLast(
        (command) => command.method === "Emulation.setDeviceMetricsOverride",
      )?.params,
    ).toMatchObject({ width: 400, height: 800 });
  });

  it("reports the layout lost before a touch held for the failed switch runs", async () => {
    const tab = await phoneHeldTab(true);
    const { viewport, webContents, onLayoutLost } = tab.harness;
    const touch = await withRealTouches(tab.harness.entry);
    const touches = () =>
      webContents.debugger.commands.filter(
        (command) => command.method === "Input.dispatchTouchEvent",
      );
    /** How many touches the page had been sent at each report. */
    const sentBefore: number[] = [];
    onLayoutLost(() => sentBefore.push(touches().length));
    const asked = keepFirstAnswer(viewport, 2);

    tab.move();
    const answer = await asked;
    const finger = touch("touchStart");
    await new Promise((resolve) => setImmediate(resolve));
    answer();
    await tab.settled();
    await finger;

    expect(sentBefore).toEqual([0]);
    expect(touches()).toHaveLength(1);
  });

  it.each([
    { label: "", isAskedAgain: false },
    { label: ", with a newer request waiting", isAskedAgain: true },
  ])(
    "holds a first finger until the phone's layout is back after a switch and its way back fail$label",
    async ({ isAskedAgain }) => {
      const tab = await phoneHeldTab(true);
      const { viewport, entry, webContents } = tab.harness;
      const touch = await withRealTouches(entry);
      const touches = () =>
        webContents.debugger.commands.filter(
          (command) => command.method === "Input.dispatchTouchEvent",
        );
      // The switch and its way back are refused; the box asked for after them
      // is answered only when the test says.
      const report = viewport.reportPresentation.bind(viewport);
      const first = Promise.withResolvers<() => void>();
      const third = Promise.withResolvers<() => void>();
      let asked = 0;
      vi.spyOn(viewport, "reportPresentation").mockImplementation(
        (windowId, result) => {
          const answer = (applied: boolean): void | Promise<void> =>
            report(windowId, { ...result, applied });
          asked += 1;
          if (asked === 1) first.resolve(() => answer(false));
          else if (asked === 2) answer(false);
          else if (asked === 3) third.resolve(() => answer(true));
          else answer(true);
        },
      );

      tab.move();
      const refuse = await first.promise;
      const newer = isAskedAgain
        ? viewport.apply(entry, { ...PHONE_INPUT, touch: true, revision: 2 })
        : null;
      const finger = touch("touchStart");
      refuse();
      const restore = await third.promise;
      await new Promise((resolve) => setImmediate(resolve));
      expect(touches()).toEqual([]);

      restore();
      await newer;
      await tab.settled();
      await finger;

      expect(touches().map((command) => command.params["touchPoints"])).toEqual(
        [[expect.objectContaining({ x: 100 * ENLARGED, y: 200 * ENLARGED })]],
      );
    },
  );

  it("asks a window at 125% for a sharp phone's box in its own pixels, the page's override unchanged", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 2,
      pageKind: "responsive",
    });
    harness.setWindowZoom(1.25);

    await expect(
      harness.viewport.apply(harness.entry, {
        ...PHONE_INPUT,
        geometry: { width: 412, height: 751, dpr: 2.5 },
      }),
    ).resolves.toMatchObject({ width: 412, height: 751 });

    expect(harness.presentations.at(-1)).toMatchObject({
      width: 412,
      height: 751,
      densityScale: 1,
    });
    expect(
      harness.webContents.debugger.commands.findLast(
        (command) => command.method === "Emulation.setDeviceMetricsOverride",
      )?.params,
    ).toMatchObject({ width: 412, height: 751, scale: 1.25 });
  });

  it.each([
    {
      label: "an ordinary phone",
      geometry: { width: 412, height: 751, dpr: 2 },
      remoteHolder: true,
    },
    {
      label: "the desktop itself",
      geometry: { width: 920, height: 680, dpr: 2 },
      remoteHolder: false,
    },
  ])(
    "lands $label's size in a window at 125%, asking for its box at zoom 1",
    async ({ geometry, remoteHolder }) => {
      const harness = createPhoneDensityViewportHarness({
        initialDisplayScale: 2,
        pageKind: "responsive",
      });
      harness.setWindowZoom(1.25);
      const { width, height } = geometry;

      await expect(
        harness.viewport.apply(harness.entry, {
          ...PHONE_INPUT,
          geometry,
          remoteHolder,
          phoneDensity: false,
        }),
      ).resolves.toMatchObject({ width, height });

      expect(harness.presentations.at(-1)).toMatchObject({
        width,
        height,
        zoom: 1,
      });
    },
  );

  it("reports no layout lost when a tab with no density is torn down", async () => {
    const harness = createPhoneDensityViewportHarness({
      initialDisplayScale: 2,
      pageKind: "responsive",
    });
    const { viewport, entry } = harness;
    const lost = vi.fn();
    harness.onLayoutLost(lost);
    const desktop = {
      ...PHONE_INPUT,
      remoteHolder: false,
      phoneDensity: false,
    };
    await viewport.apply(entry, desktop);
    refuseBoxes(viewport, 2);

    await expect(
      viewport.apply(entry, {
        ...desktop,
        revision: 2,
        geometry: { width: 800, height: 600, dpr: 2 },
      }),
    ).rejects.toThrow("could not be restored");

    expect(lost).not.toHaveBeenCalled();
  });

  it("lets a newer request win over a switch still waiting its turn", async () => {
    const tab = await phoneHeldTab(false);
    const { viewport, entry, presentations } = tab.harness;
    const presentedBefore = presentations.length;

    tab.move();
    await viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: 2,
      geometry: { width: 390, height: 844, dpr: 1 },
      phoneDensity: false,
    });

    expect(
      presentations.slice(presentedBefore).map((box) => box.densityScale),
    ).toEqual([undefined]);
  });

  type IsFrameAt = (x: number, y: number) => boolean;

  const overAnEmbeddedPage: IsFrameAt = () => true;
  const overTheTabsOwnPage: IsFrameAt = () => false;

  /** Has the page's preload answer what the mouse is on with `isFrameAt`. */
  function answerFrom(
    webContents: PhoneDensityWebContents,
    isFrameAt: IsFrameAt,
  ) {
    return vi
      .spyOn(webContents, "executeJavaScriptInIsolatedWorld")
      .mockImplementation((_worldId, scripts) =>
        Promise.resolve(
          runInNewContext(scripts.map((script) => script.code).join(";"), {
            [GUEST_FRAMES_KEY]: { isFrameAt },
          }),
        ),
      );
  }

  /** A phone-held tab, the mouse come to rest on its page just now. */
  async function restingOver(isFrameAt: IsFrameAt) {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const asks = answerFrom(tab.harness.webContents, isFrameAt);
    tab.move();
    await tab.settled();
    return { ...tab, asks };
  }

  it("leaves the enlargement off while the mouse rests over an embedded page", async () => {
    const tab = await restingOver(overAnEmbeddedPage);

    expect(await tab.after(10_500)).toBe(1);
    expect(await tab.after(19_500)).toBe(1);
  });

  it("brings the enlargement back for a mouse at rest over the page's own button", async () => {
    const tab = await restingOver(overTheTabsOwnPage);

    expect(await tab.after(4_499)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  it("waits 10 s for a mouse that moves again right after a rest", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    tab.move();
    await tab.settled();
    expect(await tab.after(4_500)).toBeCloseTo(ENLARGED, 6);

    tab.move();
    await tab.settled();

    expect(await tab.after(4_500)).toBe(1);
    // The look comes every 1.5 s.
    expect(await tab.after(5_999)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  it("waits 4.5 s again for a mouse that moves 10 s after the enlargement came back", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    tab.move();
    await tab.settled();
    // Back at 4.5 s, then 10 s more.
    expect(await tab.after(14_500)).toBeCloseTo(ENLARGED, 6);

    tab.move();
    await tab.settled();

    expect(await tab.after(4_499)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  it("waits 4.5 s for a mouse that comes back right after it left the tab", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    tab.move();
    await tab.settled();
    tab.pointTo(OFF_THE_TAB);
    expect(await tab.after(1_500)).toBeCloseTo(ENLARGED, 6);

    tab.pointTo(ON_THE_TAB);
    tab.move();
    await tab.settled();

    expect(await tab.after(4_499)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  it("asks again after another rest, and enlarges once the frame is gone", async () => {
    let isFrame = true;
    const tab = await restingOver(() => isFrame);
    expect(await tab.after(4_500)).toBe(1);

    isFrame = false;

    expect(await tab.after(4_499)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  it("brings the enlargement back when the page does not answer in time", async () => {
    const tab = await restingOver(overAnEmbeddedPage);
    tab.asks.mockReturnValue(Promise.withResolvers<boolean>().promise);

    expect(await tab.after(4_500)).toBe(1);
    expect(await tab.after(3_999)).toBe(1);
    // The checks went on meanwhile, without asking a second time.
    expect(pointAsks(tab.asks)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  it("brings the enlargement back when the page cannot be asked", async () => {
    const tab = await restingOver(overAnEmbeddedPage);
    tab.asks.mockRejectedValue(new Error("The page is gone."));

    expect(await tab.after(4_499)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  it("enlarges at the next check when the mouse leaves with the question open, whatever the late answer", async () => {
    const tab = await restingOver(overTheTabsOwnPage);
    const answer = Promise.withResolvers<boolean>();
    tab.asks.mockReturnValueOnce(answer.promise);
    expect(await tab.after(4_500)).toBe(1);

    tab.pointTo(OFF_THE_TAB);
    expect(await tab.after(1_500)).toBeCloseTo(ENLARGED, 6);
    const presented = tab.harness.presentations.length;
    answer.resolve(true);

    expect(await tab.after(20_000)).toBeCloseTo(ENLARGED, 6);
    expect(tab.harness.presentations).toHaveLength(presented);
    expect(pointAsks(tab.asks)).toBe(1);
  });

  it("does not take an answer asked for before a phone took the tab anew", async () => {
    const tab = await restingOver(overTheTabsOwnPage);
    const answer = Promise.withResolvers<boolean>();
    tab.asks.mockReturnValueOnce(answer.promise);
    expect(await tab.after(4_500)).toBe(1);
    const { viewport, entry } = tab.harness;
    await viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: 2,
      remoteHolder: false,
    });
    await viewport.apply(entry, { ...PHONE_INPUT, revision: 3 });
    tab.move();
    await tab.settled();
    expect(tab.scale()).toBe(1);

    // On its way past the spot the page was asked about.
    tab.pointTo({ x: 510, y: 400 });
    answer.resolve(false);

    expect(await tab.after(1_000)).toBe(1);
  });

  it.each([
    {
      label: "moves with no event to say so",
      pointerTo: { x: 520, y: 400 },
      events: [],
    },
    {
      label: "presses and lets go where it rests",
      pointerTo: ON_THE_TAB,
      events: ["mouseDown", "mouseUp"] as const,
    },
  ])(
    "does not enlarge for a late answer once the mouse $label",
    async ({ pointerTo, events }) => {
      const tab = await restingOver(overTheTabsOwnPage);
      const answer = Promise.withResolvers<boolean>();
      tab.asks.mockReturnValueOnce(answer.promise);
      expect(await tab.after(4_500)).toBe(1);

      tab.pointTo(pointerTo);
      for (const type of events) tab.mouse(type, ON_POINTER);
      answer.resolve(false);

      expect(await tab.after(1_000)).toBe(1);
      // The rest is counted again from there.
      expect(await tab.after(3_000)).toBe(1);
      expect(await tab.after(3_000)).toBeCloseTo(ENLARGED, 6);
    },
  );

  it("enlarges a tab that is not shown, whatever is under the mouse", async () => {
    const tab = await restingOver(overAnEmbeddedPage);
    tab.harness.entry.desiredVisible = false;

    expect(await tab.after(4_499)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  it("enlarges behind another program's window, whatever is under the mouse", async () => {
    const tab = await restingOver(overAnEmbeddedPage);
    tab.harness.setWindowFocused(false);

    expect(await tab.after(4_499)).toBe(1);
    expect(await tab.after(1)).toBeCloseTo(ENLARGED, 6);
  });

  // The pointer is 310 px across and 300 down the page as the screen has it.
  it.each([
    { windowZoom: 1, x: 310, y: 300 },
    { windowZoom: 1.25, x: 248, y: 240 },
  ])(
    "asks the page about the spot under the mouse, at window zoom $windowZoom",
    async ({ windowZoom, x, y }) => {
      vi.useFakeTimers();
      const tab = await phoneHeldTabInWindow(false, windowZoom);
      answerFrom(tab.harness.webContents, (atX, atY) => atX === x && atY === y);
      tab.move();
      await tab.settled();

      expect(await tab.after(10_500)).toBe(1);
    },
  );

  describe("a page that hangs", () => {
    const PHONE_TOUCH = { ...PHONE_INPUT, touch: true };
    const COMPUTER_FIT: BrowserViewElectronViewport = {
      ...viewportInput(),
      intent: { mode: "fit" },
      geometry: { width: 900, height: 700, dpr: 2 },
      revision: 2,
    };
    const TOUCH_SWITCH = "Emulation.setTouchEmulationEnabled";
    const PAGE_SCALE = "Emulation.setPageScaleFactor";

    async function tabHeldByPhone() {
      vi.useFakeTimers();
      const harness = createPhoneDensityViewportHarness({
        initialDisplayScale: 2,
        pageKind: "responsive",
      });
      await harness.viewport.apply(harness.entry, PHONE_TOUCH);
      const { commands } = harness.webContents.debugger;
      commands.splice(0);
      return {
        ...harness,
        debug: harness.webContents.debugger,
        touchSwitches: () =>
          commands
            .filter(({ method }) => method === TOUCH_SWITCH)
            .map(({ params }) => params["enabled"]),
        apply: (input: BrowserViewElectronViewport) => {
          const ended = vi.fn();
          const applied = harness.viewport.apply(harness.entry, input);
          applied.then(
            () => ended("landed"),
            () => ended("refused"),
          );
          return { applied, ended };
        },
      };
    }

    it("hands the tab back within the limit, and turns touch off once it runs again", async () => {
      const tab = await tabHeldByPhone();
      tab.debug.deferResponse(PAGE_SCALE, undefined);

      const { applied, ended } = tab.apply(COMPUTER_FIT);
      await vi.advanceTimersByTimeAsync(4_100);

      expect(ended).toHaveBeenCalledWith("landed");
      expect(await applied).toEqual(COMPUTER_FIT.geometry);
      expect(tab.touchSwitches()).toEqual([]);

      tab.debug.resolveResponse(PAGE_SCALE, undefined, {});
      await vi.advanceTimersByTimeAsync(0);

      expect(tab.touchSwitches()).toEqual([false]);
      expect(tab.debug.isAttached()).toBe(false);
    });

    it("lands the size of a phone that comes back while the page still hangs", async () => {
      const tab = await tabHeldByPhone();
      tab.debug.deferResponse(PAGE_SCALE, undefined);
      const handBack = tab.apply(COMPUTER_FIT);
      await vi.advanceTimersByTimeAsync(100);
      const { mainFrame } = tab.entry.webContents;
      if (!mainFrame) throw new Error("expected a main frame");
      const reads = vi
        .spyOn(mainFrame, "executeJavaScript")
        .mockImplementation(() => new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(4_000);
      expect(handBack.ended).toHaveBeenCalledWith("landed");

      const { applied, ended } = tab.apply({ ...PHONE_TOUCH, revision: 3 });
      await vi.advanceTimersByTimeAsync(10_000);

      expect(ended).not.toHaveBeenCalled();

      reads.mockRestore();
      tab.debug.resolveResponse(PAGE_SCALE, undefined, {});
      await vi.advanceTimersByTimeAsync(0);

      expect(await applied).toEqual(PHONE_INPUT.geometry);
      expect(tab.touchSwitches()).toEqual([false, true]);
      expect(tab.viewport.isTouchConfirmed(tab.entry)).toBe(true);
    });

    it("turns touch on after the late end for a phone that comes back within the limit", async () => {
      const tab = await tabHeldByPhone();
      tab.debug.deferResponse(PAGE_SCALE, undefined);
      const handBack = tab.apply(COMPUTER_FIT);
      await vi.advanceTimersByTimeAsync(1_000);
      const { applied } = tab.apply({ ...PHONE_TOUCH, revision: 3 });
      await vi.advanceTimersByTimeAsync(10_000);

      expect(tab.touchSwitches()).toEqual([]);

      tab.debug.resolveResponse(PAGE_SCALE, undefined, {});
      await vi.advanceTimersByTimeAsync(0);

      expect(handBack.ended).toHaveBeenCalledWith("refused");
      expect(await applied).toEqual(PHONE_INPUT.geometry);
      expect(tab.touchSwitches()[0]).toBe(false);
      expect(tab.touchSwitches().at(-1)).toBe(true);
      expect(tab.viewport.isTouchConfirmed(tab.entry)).toBe(true);
    });

    it("turns touch off at the next layout where that failed after the limit", async () => {
      const warn = vi.spyOn(log, "warn");
      const tab = await tabHeldByPhone();
      tab.debug.deferResponse(TOUCH_SWITCH, undefined);
      const { ended } = tab.apply(COMPUTER_FIT);
      await vi.advanceTimersByTimeAsync(4_100);
      expect(ended).toHaveBeenCalledWith("landed");
      warn.mockClear();

      tab.debug.rejectResponse(TOUCH_SWITCH, undefined, new Error("refused"));
      await vi.advanceTimersByTimeAsync(0);

      expect(tab.touchSwitches()).toEqual([false]);
      expect(tab.debug.isAttached()).toBe(true);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        "[browser-view] touch may be on until the next layout",
        expect.anything(),
      );

      await tab.apply({ ...COMPUTER_FIT, revision: 3 }).applied;

      expect(tab.touchSwitches()).toEqual([false, false]);
      expect(tab.debug.isAttached()).toBe(false);
    });

    it("lands a phone's size by itself once the page takes its touch", async () => {
      vi.useFakeTimers();
      const harness = createPhoneDensityViewportHarness({
        initialDisplayScale: 2,
        pageKind: "responsive",
      });
      const { debugger: debug } = harness.webContents;
      debug.deferResponse(TOUCH_SWITCH, undefined);
      const applied = harness.viewport.apply(harness.entry, PHONE_TOUCH);
      const refused = vi.fn();
      applied.catch(refused);
      await vi.advanceTimersByTimeAsync(14_000);

      expect(refused).not.toHaveBeenCalled();

      debug.resolveResponse(TOUCH_SWITCH, undefined, {});
      await vi.advanceTimersByTimeAsync(0);

      expect(await applied).toEqual(PHONE_INPUT.geometry);
      expect(harness.viewport.isTouchConfirmed(harness.entry)).toBe(true);
    });
  });

  describe("looking for pages embedded in closed shadow roots", () => {
    const QUESTION = "question-1";
    /** Another desktop app's window has the tab: no touch, no phone density. */
    const DESKTOP_HOLDER: BrowserViewElectronViewport = {
      ...viewportInput(),
      remoteHolder: true,
    };

    /** Each look starts by asking the preload for its question's name. */
    function watchLooks(webContents: PhoneDensityWebContents) {
      const looked = vi.fn((): Promise<unknown> => Promise.resolve(QUESTION));
      vi.spyOn(
        webContents,
        "executeJavaScriptInIsolatedWorld",
      ).mockImplementation((worldId, scripts) =>
        worldId === PRELOAD_WORLD_ID &&
        scripts[0]?.code === `${GUEST_FRAMES_KEY}.question`
          ? looked()
          : Promise.resolve(false),
      );
      return looked;
    }

    function untakenTab() {
      return createPhoneDensityViewportHarness({
        initialDisplayScale: 1,
        pageKind: "responsive",
      });
    }

    it.each([
      { by: "its density", input: PHONE_INPUT },
      {
        by: "touch alone",
        input: { ...viewportInput(), remoteHolder: true, touch: true },
      },
    ])(
      "looks once in a tab a phone takes by $by, the debugger attached",
      async ({ input }) => {
        const { viewport, entry, webContents } = untakenTab();
        const attached: boolean[] = [];
        watchLooks(webContents).mockImplementation(() => {
          attached.push(webContents.debugger.attached);
          return Promise.resolve(QUESTION);
        });
        webContents.debugger.responses.set(
          commandKey("Target.getTargets", undefined),
          { targetInfos: [{ type: "iframe", targetId: "embedded" }] },
        );

        await viewport.apply(entry, input);
        await sending();

        expect(attached).toEqual([true]);
        expect(
          webContents.debugger.commands
            .filter((command) => command.method === "Runtime.callFunctionOn")
            .map((command) => command.params["arguments"]),
        ).toEqual([[{ value: QUESTION }]]);
      },
    );

    it("looks once in a tab another desktop app takes, and detaches the debugger again", async () => {
      const { viewport, entry, webContents } = untakenTab();
      const looked = watchLooks(webContents);
      const detach = vi.spyOn(webContents.debugger, "detach");
      webContents.debugger.responses.set(
        commandKey("Target.getTargets", undefined),
        { targetInfos: [{ type: "iframe", targetId: "embedded" }] },
      );

      await viewport.apply(entry, DESKTOP_HOLDER);
      await sending();

      expect(looked).toHaveBeenCalledTimes(1);
      expect(
        webContents.debugger.commands
          .filter((command) => command.method === "Runtime.callFunctionOn")
          .map((command) => command.params["arguments"]),
      ).toEqual([[{ value: QUESTION }]]);
      expect(detach).toHaveBeenCalledTimes(1);
      expect(webContents.debugger.attached).toBe(false);
    });

    it("looks again when a frame navigates while that app has the tab, and detaches again", async () => {
      const { viewport, entry, webContents } = untakenTab();
      const looked = watchLooks(webContents);
      const detach = vi.spyOn(webContents.debugger, "detach");
      await viewport.apply(entry, DESKTOP_HOLDER);
      await sending();

      // What a frame's commit calls.
      viewport.findClosedFrames(entry);
      await sending();

      expect(looked).toHaveBeenCalledTimes(2);
      expect(detach).toHaveBeenCalledTimes(2);
      expect(webContents.debugger.attached).toBe(false);
    });

    it("detaches the debugger once a look for that app has gone unanswered too long", async () => {
      const { viewport, entry, webContents } = untakenTab();
      await viewport.apply(entry, DESKTOP_HOLDER);
      await sending();
      vi.useFakeTimers();
      watchLooks(webContents);
      webContents.debugger.deferResponse("Target.getTargets", undefined);

      viewport.findClosedFrames(entry);
      await sending();
      expect(webContents.debugger.attached).toBe(true);
      await vi.advanceTimersByTimeAsync(4_000);

      expect(webContents.debugger.attached).toBe(false);
    });

    it("attaches no debugger for a look whose tab was given back before the page answered", async () => {
      const { viewport, entry, webContents } = untakenTab();
      const answer = Promise.withResolvers<unknown>();
      const looked = watchLooks(webContents).mockReturnValueOnce(
        answer.promise,
      );
      const attach = vi.spyOn(webContents.debugger, "attach");
      await viewport.apply(entry, DESKTOP_HOLDER);
      await viewport.apply(entry, { ...viewportInput(), revision: 2 });
      expect(looked).toHaveBeenCalledTimes(1);

      answer.resolve(QUESTION);
      await sending();

      expect(attach).not.toHaveBeenCalled();
    });

    it("never looks in a tab no device holds, also after a frame navigates", async () => {
      const { viewport, entry, webContents } = untakenTab();
      const looked = watchLooks(webContents);
      const attach = vi.spyOn(webContents.debugger, "attach");

      await viewport.apply(entry, viewportInput());
      // What a frame's commit calls.
      viewport.findClosedFrames(entry);
      await sending();

      expect(looked).not.toHaveBeenCalled();
      expect(attach).not.toHaveBeenCalled();
    });

    it("makes one look of the calls before it starts, and one more of those made while it runs", async () => {
      const { viewport, entry, webContents } = untakenTab();
      await viewport.apply(entry, PHONE_INPUT);
      await sending();
      const running = Promise.withResolvers<unknown>();
      const looked = watchLooks(webContents).mockReturnValueOnce(
        running.promise,
      );

      viewport.findClosedFrames(entry);
      viewport.findClosedFrames(entry);
      viewport.findClosedFrames(entry);
      await sending();
      expect(looked).toHaveBeenCalledTimes(1);

      viewport.findClosedFrames(entry);
      viewport.findClosedFrames(entry);
      await sending();
      expect(looked).toHaveBeenCalledTimes(1);

      running.resolve(QUESTION);
      await sending();
      expect(looked).toHaveBeenCalledTimes(2);
    });

    it("lands the resize when a look fails, and looks again later", async () => {
      const { viewport, entry, webContents } = untakenTab();
      const looked = watchLooks(webContents).mockRejectedValueOnce(
        new Error("The page is gone."),
      );

      await expect(viewport.apply(entry, PHONE_INPUT)).resolves.toEqual(
        PHONE_INPUT.geometry,
      );
      await sending();
      viewport.findClosedFrames(entry);
      await sending();

      expect(looked).toHaveBeenCalledTimes(2);
    });

    it("looks again once the debugger has left a look unanswered for too long", async () => {
      const { viewport, entry, webContents } = untakenTab();
      await viewport.apply(entry, PHONE_INPUT);
      await sending();
      vi.useFakeTimers();
      watchLooks(webContents);
      webContents.debugger.deferResponse("Target.getTargets", undefined);

      viewport.findClosedFrames(entry);
      await vi.advanceTimersByTimeAsync(4_000);
      viewport.findClosedFrames(entry);
      await sending();

      expect(
        webContents.debugger.commands.filter(
          (command) => command.method === "Target.getTargets",
        ),
      ).toHaveLength(2);
    });
  });

  it.each([1, 1.25])(
    "has the debugger scale scroll by the box without the window's zoom, at window zoom %s",
    async (windowZoom) => {
      const tab = await phoneHeldTabInWindow(false, windowZoom);

      expect(tab.harness.entry.debugSession?.currentGuestScale()).toBeCloseTo(
        windowZoom / ENLARGED,
        6,
      );
    },
  );

  it("lands once more when the app's zoom changes under a phone-held tab", async () => {
    const tab = await phoneHeldTab(false);
    const { viewport, presentations } = tab.harness;
    const before = presentations.length;
    tab.harness.setWindowZoom(1.25);

    viewport.refreshDisplayScale();
    await tab.settled();
    viewport.refreshDisplayScale();
    await tab.settled();

    const boxScale = ENLARGED / 1.25;
    expect(presentations.slice(before)).toEqual([
      expect.objectContaining({
        width: Math.round(PHONE_INPUT.geometry.width * boxScale),
        height: Math.round(PHONE_INPUT.geometry.height * boxScale),
        densityScale: expect.closeTo(boxScale, 6),
      }),
    ]);
  });

  it.each([
    {
      change: "the app's zoom",
      make: (harness: { setWindowZoom: (zoom: number) => void }): void => {
        harness.setWindowZoom(1.25);
      },
      densityScale: ENLARGED / 1.25,
    },
    {
      change: "the display's scale",
      make: (harness: { setDisplayScale: (scale: number) => void }): void => {
        harness.setDisplayScale(1);
      },
      densityScale: PHONE_DENSITY_DPR,
    },
  ])(
    "lands a change of $change only after the finger lifts",
    async ({ make, densityScale }) => {
      const tab = await phoneHeldTab(true);
      const { viewport, presentations } = tab.harness;
      const before = presentations.length;
      tab.finger.land();

      make(tab.harness);
      viewport.refreshDisplayScale();
      await tab.settled();
      expect(presentations).toHaveLength(before);

      await tab.finger.lift();
      await tab.settled();

      expect(presentations.slice(before)).toEqual([
        expect.objectContaining({
          densityScale: expect.closeTo(densityScale, 6),
        }),
      ]);
    },
  );

  it("starts no debugger for a tab closed while its density change was failing", async () => {
    const tab = await phoneHeldTab(false);
    const { viewport, entry, entries, rescales } = tab.harness;
    const session = entry.debugSession;
    const rescaledBefore = rescales.length;
    tab.harness.onPresentation(() => {
      tab.harness.onPresentation(null);
      viewport.forget(entry);
      entries.remove(entry);
      session?.dispose();
      entry.debugSession = null;
    });

    tab.harness.setDisplayScale(1);
    viewport.refreshDisplayScale();
    await vi.waitFor(() =>
      expect(rescales.length).toBeGreaterThan(rescaledBefore),
    );

    expect(entry.debugSession).toBeNull();
    expect(viewport.landedSize(entry)).toBeNull();
  });

  it("gives a new hold's first refusal its retry after three in the hold before", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { viewport, entry, presentations } = tab.harness;
    const before = presentations.length;
    // Every other box, so that each way back lands.
    const report = viewport.reportPresentation.bind(viewport);
    let answered = 0;
    const refusing = vi
      .spyOn(viewport, "reportPresentation")
      .mockImplementation((windowId, result) => {
        report(windowId, { ...result, applied: answered % 2 === 1 });
        answered += 1;
      });
    tab.move();
    await tab.settled();
    await tab.settled();
    await tab.settled();
    // Three tries and their ways back, and no fourth.
    expect(presentations.length - before).toBe(6);
    refusing.mockRestore();

    // The phone lets the tab go and takes it again.
    await viewport.apply(entry, {
      ...PHONE_INPUT,
      revision: 2,
      remoteHolder: false,
    });
    await viewport.apply(entry, { ...PHONE_INPUT, revision: 3 });
    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
    refuseBoxes(viewport, 1);
    tab.move();
    await tab.settled();
    await tab.settled();

    expect(tab.scale()).toBe(1);
  });

  it("stops waiting for the mouse to rest once the tab is forgotten", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    tab.move();
    await tab.settled();
    expect(vi.getTimerCount()).toBe(1);

    tab.harness.viewport.forget(tab.harness.entry);

    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { label: "lands", refusals: 0, readBack: true },
    { label: "is refused and goes back", refusals: 1, readBack: true },
    { label: "fails altogether", refusals: 2, readBack: false },
  ])(
    "reports rescaling all through a switch that $label, and its end once",
    async ({ refusals, readBack }) => {
      const tab = await phoneHeldTab(false);
      const { viewport, entry, webContents, rescales } = tab.harness;
      const seen: string[] = [];
      const see = (step: string): void => {
        if (rescales.length === 0)
          seen.push(`${step}:${viewport.isRescaling(entry)}`);
      };
      const respond = webContents.debugger.onSendCommand;
      webContents.debugger.onSendCommand = (command) => {
        if (command.method === "Emulation.setDeviceMetricsOverride")
          see("override");
        respond?.(command);
      };
      tab.harness.onPresentation(() => see("present"));
      const read = webContents.executeJavaScript.bind(webContents);
      vi.spyOn(webContents, "executeJavaScript").mockImplementation(
        (script, userGesture) => {
          see("read");
          return read(script, userGesture);
        },
      );
      refuseBoxes(viewport, refusals);
      expect(viewport.isRescaling(entry)).toBe(false);

      tab.move();
      await tab.settled();

      expect(seen).toContain("override:true");
      expect(seen).toContain("present:true");
      expect(seen.includes("read:true")).toBe(readBack);
      // The one read before the switch begins lets the page catch up.
      expect(seen.filter((step) => step.endsWith(":false"))).toEqual([
        "read:false",
      ]);
      expect(rescales).toEqual([false]);
      expect(viewport.isRescaling(entry)).toBe(false);
    },
  );

  it.each([
    { label: "lands", refusals: 0, sent: [{ x: 100, y: 200 }] },
    {
      label: "is refused and goes back",
      refusals: 1,
      sent: [{ x: 100 * ENLARGED, y: 200 * ENLARGED }],
    },
    // The phone's size is asked for again and lands before the finger goes.
    {
      label: "fails altogether",
      refusals: 2,
      sent: [{ x: 100 * ENLARGED, y: 200 * ENLARGED }],
    },
  ])(
    "holds a first finger that arrives during a switch that $label until it is over",
    async ({ refusals, sent }) => {
      const tab = await phoneHeldTab(true);
      const { viewport, webContents } = tab.harness;
      const touch = await withRealTouches(tab.harness.entry);
      // The window keeps its first answer until the finger is on its way.
      const report = viewport.reportPresentation.bind(viewport);
      const asked = Promise.withResolvers<() => void>();
      let left = refusals;
      let keeping = true;
      vi.spyOn(viewport, "reportPresentation").mockImplementation(
        (windowId, result) => {
          const answer = (): void => {
            report(windowId, { ...result, applied: left <= 0 });
            left -= 1;
          };
          if (!keeping) return answer();
          keeping = false;
          asked.resolve(answer);
        },
      );
      const { commands } = webContents.debugger;
      const touches = () =>
        commands.filter(
          (command) => command.method === "Input.dispatchTouchEvent",
        );

      tab.move();
      const answer = await asked.promise;
      const finger = touch("touchStart");
      await new Promise((resolve) => setImmediate(resolve));
      expect(touches()).toEqual([]);

      answer();
      await tab.settled();

      await expect(finger).resolves.toMatchObject({ ok: true });
      expect(touches().map((command) => command.params["touchPoints"])).toEqual(
        sent.map((point) => [expect.objectContaining(point)]),
      );
    },
  );

  it.each([
    {
      label: "the release of a press that never came",
      events: [{ type: "mouseUp" as const, offset: ON_POINTER }],
      lost: [true],
    },
    {
      label: "a press and its release",
      events: [
        { type: "mouseDown" as const, offset: ON_POINTER },
        { type: "mouseUp" as const, offset: ON_POINTER },
      ],
      lost: [false, false],
    },
    {
      // An agent's click lands where the system's pointer is not.
      label: "a release away from the pointer",
      events: [{ type: "mouseUp" as const, offset: { x: 5, y: 0 } }],
      lost: [false],
    },
  ])(
    "says whether a press was lost, while the mouse is in use: $label",
    async ({ events, lost }) => {
      const tab = await phoneHeldTab(false);
      tab.move();
      await tab.settled();

      expect(events.map(({ type, offset }) => tab.mouse(type, offset))).toEqual(
        lost,
      );
    },
  );

  it.each([
    { label: "the person's", offset: ON_POINTER, lost: true },
    {
      // An agent's click lands where the system's pointer is not.
      label: "one away from the pointer",
      offset: { x: 5, y: 0 },
      lost: false,
    },
  ])(
    "takes a release for a lost press with no mouse in use only if it is the person's: $label",
    async ({ offset, lost }) => {
      const tab = await phoneHeldTab(false);

      expect(tab.mouse("mouseUp", offset)).toBe(lost);
    },
  );

  it("lets go of a button on any release, however far the pointer has gone by then", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    tab.move();
    await tab.settled();
    tab.mouse("mouseDown", ON_POINTER);
    tab.movePointer();

    // Read late: the pointer is 10 px past where the button came up.
    expect(tab.mouse("mouseUp", { x: -10, y: 0 })).toBe(false);
    tab.pointTo(OFF_THE_TAB);

    expect(await tab.after(1_500)).toBeCloseTo(ENLARGED, 6);
  });

  it("lands the new display's density while the enlargement is off for the mouse, and enlarges by that display's afterwards", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(false);
    const { viewport, entry, webContents } = tab.harness;
    const landed = () =>
      webContents.debugger.commands.findLast(
        (command) => command.method === "Emulation.setDeviceMetricsOverride",
      )?.params;
    tab.move();
    await tab.settled();
    expect(landed()).toMatchObject({ deviceScaleFactor: 2, scale: 1 });

    tab.harness.setDisplayScale(1);
    viewport.refreshDisplayScale();
    await tab.settled();

    expect(landed()).toMatchObject({ deviceScaleFactor: 1, scale: 1 });
    // The phone is still to be told its own dpr.
    expect(viewport.effectiveDevicePixelRatio(entry, 1)).toBeCloseTo(
      PHONE_DENSITY_DPR,
      6,
    );
    tab.pointTo(OFF_THE_TAB);
    expect(await tab.after(1_500)).toBeCloseTo(PHONE_DENSITY_DPR, 6);
    expect(landed()).toMatchObject({
      deviceScaleFactor: expect.closeTo(PHONE_DENSITY_DPR, 6),
      scale: expect.closeTo(PHONE_DENSITY_DPR, 6),
    });
  });

  it("switches no sooner than 350 ms after a finger lifts, for the tap still on its way", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(true);
    const touch = await withRealTouches(tab.harness.entry);
    await touch("touchStart");
    await touch("touchEnd");

    tab.move();

    expect(await tab.after(349)).toBeCloseTo(ENLARGED, 6);
    expect(tab.harness.rescales).toEqual([]);
    expect(await tab.after(1)).toBe(1);
  });

  it("starts the 350 ms again for a second tap inside them", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(true);
    const touch = await withRealTouches(tab.harness.entry);
    await touch("touchStart");
    await touch("touchEnd");
    tab.move();
    expect(await tab.after(200)).toBeCloseTo(ENLARGED, 6);

    await touch("touchStart");
    await touch("touchEnd");

    expect(await tab.after(349)).toBeCloseTo(ENLARGED, 6);
    expect(await tab.after(1)).toBe(1);
  });

  it("switches at once when no touch came before", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(true);
    await withRealTouches(tab.harness.entry);

    tab.move();
    await tab.settled();

    expect(tab.scale()).toBe(1);
  });

  it("holds a switch back for a finger that lands while the page is asked for its geometry", async () => {
    vi.useFakeTimers();
    const tab = await phoneHeldTab(true);
    const touch = await withRealTouches(tab.harness.entry);
    const read = holdNextRead(tab.harness.webContents);
    tab.move();
    await read.asked;

    await touch("touchStart");
    read.letGo();
    await tab.settled();

    expect(tab.scale()).toBeCloseTo(ENLARGED, 6);
    expect(tab.harness.rescales).toEqual([]);
    await touch("touchEnd");
    expect(await tab.after(350)).toBe(1);
  });

  it("switches all the same when the page cannot be asked", async () => {
    const tab = await phoneHeldTab(false);
    vi.spyOn(
      tab.harness.webContents,
      "executeJavaScript",
    ).mockRejectedValueOnce(new Error("the page is busy"));

    tab.move();
    await tab.settled();

    expect(tab.scale()).toBe(1);
  });

  describe("the person's press while the page changes scale", () => {
    /** The screen point of the page's corner. */
    const CORNER: Point = { x: 200, y: 100 };
    /** A point of the page, in its own unenlarged pixels. */
    const UNDER: Point = { x: 200, y: 300 };

    interface Aim {
      /** The phone's dpr: on the 2x display the page is enlarged by half it. */
      readonly dpr: number;
      /** How much the window's pane squeezes the page. */
      readonly squeeze: number;
      /** The mouse has moved onto the page. */
      readonly moved: boolean;
      /** The window can say where it draws the page. */
      readonly shown: boolean;
      /** The app window's own zoom. */
      readonly windowZoom: number;
    }

    const PLAIN: Aim = {
      dpr: 2.5,
      squeeze: 1,
      moved: true,
      shown: true,
      windowZoom: 1,
    };

    /**
     * A phone-held tab with its page's mouse events wired as the app wires
     * them, and the person's mouse over it.
     */
    async function aimedTab({
      dpr,
      squeeze,
      moved,
      shown,
      windowZoom,
    }: Aim): Promise<AimedTab> {
      const harness = createPhoneDensityViewportHarness({
        initialDisplayScale: 2,
        pageKind: "responsive",
      });
      const { viewport, entry, webContents, entries } = harness;
      harness.setSqueeze(squeeze);
      harness.setWindowZoom(windowZoom);
      if (!shown) harness.loseWindow();
      const observed: string[] = [];
      harness.onPressDropped(() => observed.push("dropped press"));
      const debugSessions = new BrowserViewDebugSessions({
        onDetached: () => undefined,
        isOnScreen: () => false,
        isPageChanging: () => false,
      });
      const send = (): boolean => false;
      const isRemoteDebuggingOn = (): boolean => false;
      const agentFocus = new BrowserViewAgentFocus({
        entries,
        debugSessions,
        getWindow: () => null,
        isRemoteDebuggingOn,
        send,
      });
      const popups = new BrowserViewPopups({
        createPopupWindowOptions: () => ({}),
        createPopupWindow: () => {
          throw new Error("popup windows are not created in this test");
        },
        registerPopupWebContents: () => undefined,
        send,
        reportConnectorRefusal: () => undefined,
      });
      new BrowserViewEntryFactory({
        entries,
        throttling: new BrowserViewGuestThrottling(),
        annotations: new BrowserViewAnnotationHost({
          entries,
          send,
          debugSessions,
          drawHolds: new BrowserViewDrawHolds(send),
        }),
        find: new BrowserViewFind({ entries, send }),
        popups,
        chords: new BrowserViewChords({
          getWindow: () => null,
          hostPlatform: "darwin",
          send,
        }),
        observePrimaryProfileOrigin: () => undefined,
        setStatus: () => undefined,
        emitStatus: () => undefined,
        pageZoom: (tabEntry) => viewport.pageZoom(tabEntry),
        requestZoom: () => undefined,
        refreshViewport: () => undefined,
        agentFocus,
        emitFocus: () => undefined,
        closeEntry: () => undefined,
        noteCrashedGuest: () => undefined,
        observeDesktopInput: (_entry, trigger) => observed.push(trigger),
        observeGuestScroll: () => undefined,
        observeGuestTouch: () => undefined,
        takeGuestMouse: (_entry, mouse, pressSender) =>
          viewport.takeGuestMouse(entry, mouse, pressSender),
        findClosedFrames: (tabEntry) => viewport.findClosedFrames(tabEntry),
        takeMisroutedPress: (_entry, press) =>
          viewport.takeMisroutedPress(entry, press),
        observeGuestMouse: (_entry, mouse, sender) =>
          viewport.noteGuestMouse(entry, mouse, sender),
        isRemoteDebuggingOn,
        observeNavigation: () => undefined,
        userActivation: new BrowserViewUserActivation(
          () => 0,
          isRemoteDebuggingOn,
        ),
      }).createFromWebContents(
        "https://example.test",
        entry.identity,
        "primary",
        "persist:traycer-browser",
        webContents,
        null,
      );

      /** The presses and releases the page got, in order. */
      const reached: MouseInputEvent[] = [];
      const deliver = (mouse: MouseInputEvent): void => {
        let stopped = false;
        webContents.emit(
          "before-mouse-event",
          {
            get defaultPrevented() {
              return stopped;
            },
            preventDefault: (): void => {
              stopped = true;
            },
          },
          mouse,
        );
        if (!stopped && mouse.type !== "mouseMove") reached.push(mouse);
      };
      // What is sent to a page passes the same listener as what Chromium makes.
      const sent = vi
        .spyOn(webContents, "sendInputEvent")
        .mockImplementation(deliver);

      /** Delivers an agent's event: the guard marks its press as one. */
      const deliverAgents = (mouse: MouseInputEvent): void => {
        if (mouse.type === "mouseDown")
          vi.spyOn(agentFocus, "takePress").mockReturnValueOnce({
            injected: true,
            sender: "other",
          });
        deliver(mouse);
      };

      let under = UNDER;
      let pointer: Point = { x: 0, y: 0 };
      /** Puts the system's pointer over this point of the page. */
      const pointAt = (point: Point): void => {
        under = point;
        pointer = {
          x: CORNER.x + point.x * squeeze * windowZoom,
          y: CORNER.y + point.y * squeeze * windowZoom,
        };
        harness.setPointer(pointer);
      };
      /** The person's event, placed as Chromium does by a page at `scale`. */
      const event = (
        type: "mouseMove" | "mouseDown" | "mouseUp",
        scale: number,
      ): MouseInputEvent => ({
        type,
        button: "left",
        x: Math.round(under.x * scale),
        y: Math.round(under.y * scale),
        globalX: pointer.x,
        globalY: pointer.y,
      });
      const press = (scale: number): MouseInputEvent => {
        const mouse = event("mouseDown", scale);
        deliver(mouse);
        return mouse;
      };
      const release = (scale: number): MouseInputEvent => {
        const mouse = event("mouseUp", scale);
        deliver(mouse);
        return mouse;
      };
      /** The person moves the mouse onto `UNDER`, over a page at `scale`. */
      const moveOnto = (scale: number): void => {
        pointAt({ x: UNDER.x - 20, y: UNDER.y });
        deliver(event("mouseMove", scale));
        pointAt(UNDER);
        deliver(event("mouseMove", scale));
      };
      const settled = async (): Promise<void> => {
        await viewport.refreshAfterNavigation(entry);
        await sending();
      };
      /**
       * Keeps the window's next answer until it is given, `applied` or not;
       * later ones are `after`.
       */
      const keepAnswer = (after: boolean) => {
        const report = viewport.reportPresentation.bind(viewport);
        const asked = Promise.withResolvers<(applied: boolean) => void>();
        let keeping = true;
        vi.spyOn(viewport, "reportPresentation").mockImplementation(
          (windowId, result) => {
            if (!keeping)
              return report(windowId, { ...result, applied: after });
            keeping = false;
            asked.resolve((applied) =>
              report(windowId, { ...result, applied }),
            );
          },
        );
        return asked.promise;
      };

      await viewport.apply(entry, {
        ...PHONE_INPUT,
        geometry: { width: 390, height: 844, dpr },
      });
      const enlarged = dpr / 2;
      pointAt(UNDER);
      if (moved) moveOnto(enlarged);
      return {
        tryPopup: () =>
          popups.handleWindowOpen(
            {
              surface: entry.surface,
              guest: new WeakRef(entry),
              currentUrl: "https://example.test",
              takeTileActivation: null,
            },
            {
              url: "https://example.test/w",
              features: "width=400",
              frameName: "",
              disposition: "new-window",
            },
            webContents,
          ).action,
        harness,
        enlarged,
        reached,
        sent,
        observed,
        deliver,
        deliverAgents,
        event,
        press,
        release,
        pointAt,
        moveOnto,
        settled,
        keepAnswer,
      };
    }

    interface AimedTab {
      readonly tryPopup: () => string;
      readonly harness: {
        readonly viewport: BrowserViewViewport;
        readonly entry: BrowserViewEntry;
        readonly entries: BrowserViewEntryRegistry<BrowserViewEntry>;
        readonly setPointer: (point: Point) => void;
        readonly setDisplayScale: (scale: number) => void;
        readonly setDrawnCorner: (corner: Point | null) => void;
        readonly setSqueeze: (squeeze: number) => void;
        readonly setWindowZoom: (zoom: number) => void;
        readonly presentations: PhoneDensityPresentation[];
        readonly webContents: PhoneDensityWebContents;
        readonly onLayoutLost: (callback: () => void) => void;
        readonly windowPage: EventEmitter;
      };
      readonly enlarged: number;
      /** The presses and releases the page got, in order. */
      readonly reached: MouseInputEvent[];
      /** What was sent to the page from here. */
      readonly sent: MockInstance<(mouse: MouseInputEvent) => void>;
      /** What the desktop was told of the person. */
      readonly observed: string[];
      readonly deliver: (mouse: MouseInputEvent) => void;
      readonly deliverAgents: (mouse: MouseInputEvent) => void;
      readonly event: (
        type: "mouseMove" | "mouseDown" | "mouseUp",
        scale: number,
      ) => MouseInputEvent;
      readonly press: (scale: number) => MouseInputEvent;
      readonly release: (scale: number) => MouseInputEvent;
      readonly pointAt: (point: Point) => void;
      readonly moveOnto: (scale: number) => void;
      readonly settled: () => Promise<void>;
      readonly keepAnswer: (
        after: boolean,
      ) => Promise<(applied: boolean) => void>;
    }

    /** Where the page is to get the person's press and release, at `scale`. */
    function clickAt(point: Point, scale: number) {
      const at = {
        x: Math.round(point.x * scale),
        y: Math.round(point.y * scale),
      };
      return [
        expect.objectContaining({
          ...at,
          type: "mouseDown",
          modifiers: ["leftbuttondown"],
        }),
        expect.objectContaining({ ...at, type: "mouseUp" }),
      ];
    }

    /** The switch the mouse asked for, with the window yet to answer it. */
    async function takingOff(tab: AimedTab) {
      // `aimedTab` has moved the mouse; its switch has not had its turn.
      const answer = await tab.keepAnswer(true);
      return { answer, from: tab.enlarged, to: 1 };
    }

    /** The switch back after a rest, with the window yet to answer it. */
    async function puttingBack(tab: AimedTab) {
      await tab.settled();
      tab.moveOnto(1);
      const asked = tab.keepAnswer(true);
      await vi.advanceTimersByTimeAsync(4_500);
      return { answer: await asked, from: 1, to: tab.enlarged };
    }

    it.each([
      { label: "comes off, from 1.25", dpr: 2.5, start: takingOff },
      { label: "comes off, from 1.5", dpr: 3, start: takingOff },
      { label: "goes back on, to 1.25", dpr: 2.5, start: puttingBack },
      { label: "goes back on, to 1.5", dpr: 3, start: puttingBack },
    ])(
      "holds a press and its release while the enlargement $label, and sends both once after",
      async ({ dpr, start }) => {
        vi.useFakeTimers();
        const tab = await aimedTab({ ...PLAIN, dpr });
        const { answer, from, to } = await start(tab);

        tab.press(from);
        tab.release(from);

        expect(tab.reached).toEqual([]);
        expect(tab.sent).not.toHaveBeenCalled();
        answer(true);
        await tab.settled();
        expect(tab.reached).toEqual(clickAt(UNDER, to));
        expect(tab.sent).toHaveBeenCalledTimes(2);
      },
    );

    it("sends a press that still carries the old scale's point after the switch again, at the right one", async () => {
      const tab = await aimedTab(PLAIN);
      await tab.settled();

      tab.press(tab.enlarged);
      tab.release(tab.enlarged);
      await sending();

      expect(tab.reached).toEqual(clickAt(UNDER, 1));
      expect(tab.sent).toHaveBeenCalledTimes(2);
    });

    it("lets a press at the right point pass untouched after the switch", async () => {
      const tab = await aimedTab(PLAIN);
      await tab.settled();

      const down = tab.press(1);
      const up = tab.release(1);

      expect(tab.reached).toHaveLength(2);
      expect(tab.reached[0]).toBe(down);
      expect(tab.reached[1]).toBe(up);
      expect(tab.sent).not.toHaveBeenCalled();
    });

    it("sends a release at the old scale's point again after a press that passed", async () => {
      const tab = await aimedTab(PLAIN);
      await tab.settled();
      const down = tab.press(1);

      tab.release(tab.enlarged);
      await sending();

      expect(tab.reached).toEqual([
        down,
        expect.objectContaining({ type: "mouseUp", x: 200, y: 300 }),
      ]);
      expect(tab.sent).toHaveBeenCalledTimes(1);
    });

    it("places a press in a squeezed pane by the pointer, which moved since the last move", async () => {
      const tab = await aimedTab({ ...PLAIN, squeeze: 0.6 });
      await tab.settled();
      const moved = { x: 240, y: 340 };
      tab.pointAt(moved);

      tab.press(tab.enlarged);
      tab.release(tab.enlarged);
      await sending();

      expect(tab.reached).toEqual(clickAt(moved, 1));
    });

    /** Each leaves the page with neither layout. */
    const FAILURES = [
      {
        label: "the window refuses the switch and the way back",
        after: false,
        fail: async (answer: (applied: boolean) => void) => answer(false),
        ends: 1,
      },
      {
        label: "the window never answers, and refuses the way back",
        after: false,
        fail: async () => {
          await vi.advanceTimersByTimeAsync(60_000);
        },
        ends: 1,
      },
    ];

    it.each([
      {
        label: "the window refuses the switch",
        fail: async (answer: (applied: boolean) => void) => answer(false),
      },
      {
        label: "the window never answers",
        fail: async () => {
          await vi.advanceTimersByTimeAsync(60_000);
        },
      },
    ])(
      "sends a held click once the old layout is back, when $label",
      async ({ fail }) => {
        vi.useFakeTimers();
        const tab = await aimedTab(PLAIN);
        const answer = await tab.keepAnswer(true);
        tab.press(tab.enlarged);
        tab.release(tab.enlarged);

        await fail(answer);
        await tab.settled();

        expect(tab.reached).toEqual(clickAt(UNDER, tab.enlarged));
        expect(tab.sent).toHaveBeenCalledTimes(2);
        expect(tab.observed).not.toContain("dropped press");
      },
    );

    it.each(FAILURES)(
      "drops a held click and tells the desktop once when $label, and the next click lands",
      async ({ after, fail, ends }) => {
        vi.useFakeTimers();
        const tab = await aimedTab(PLAIN);
        const answer = await tab.keepAnswer(after);
        tab.press(tab.enlarged);
        tab.release(tab.enlarged);

        await fail(answer);
        await tab.settled();

        expect(tab.reached).toEqual([]);
        expect(tab.sent).not.toHaveBeenCalled();
        expect(tab.observed).toEqual(["dropped press"]);
        tab.press(ends);
        tab.release(ends);
        expect(tab.reached).toEqual([
          expect.objectContaining({ type: "mouseDown", x: 200 * ends }),
          expect.objectContaining({ type: "mouseUp", x: 200 * ends }),
        ]);
      },
    );

    it.each(FAILURES)(
      "tells the desktop of a held press once, as $label, and drops the release that comes later",
      async ({ after, fail, ends }) => {
        vi.useFakeTimers();
        const tab = await aimedTab(PLAIN);
        const answer = await tab.keepAnswer(after);
        tab.press(tab.enlarged);
        await fail(answer);
        await tab.settled();
        expect(tab.observed).toEqual(["dropped press"]);
        const noted = vi.spyOn(tab.harness.viewport, "noteGuestMouse");

        // Read late: the pointer is 10 px past where the button came up.
        const up = tab.event("mouseUp", ends);
        tab.harness.setPointer({ x: 410, y: 400 });
        tab.deliver(up);
        await sending();

        expect(tab.reached).toEqual([]);
        expect(tab.sent).not.toHaveBeenCalled();
        expect(noted).not.toHaveBeenCalled();
        expect(tab.observed).toEqual(["dropped press"]);
      },
    );

    it("still sends the release held before a press it drops", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab({ ...PLAIN, moved: false });
      tab.press(tab.enlarged);
      await sending();
      const [press] = clickAt(UNDER, tab.enlarged);
      const asked = tab.keepAnswer(false);
      // With the mouse in use, the phone's next request lands unenlarged.
      const applied = tab.harness.viewport.apply(tab.harness.entry, {
        ...PHONE_INPUT,
        geometry: { width: 390, height: 844, dpr: PLAIN.dpr },
        revision: 2,
      });
      const answer = await asked;

      tab.release(tab.enlarged);
      tab.press(tab.enlarged);
      answer(false);
      await expect(applied).rejects.toThrow();
      // The dropped press's own release.
      tab.release(1);
      await sending();

      expect(tab.reached).toEqual([
        press,
        expect.objectContaining({ type: "mouseUp" }),
      ]);
      expect(tab.observed).toEqual(["press", "dropped press", "release"]);
    });

    it.each([
      {
        label: "before the failure",
        during: ["left", "right"] as const,
        later: [] as const,
      },
      {
        label: "after the failure",
        during: [] as const,
        later: ["left", "right"] as const,
      },
    ])(
      "releases the left button once and drops the right one's click, both coming up $label",
      async ({ during, later }) => {
        vi.useFakeTimers();
        const tab = await aimedTab({ ...PLAIN, moved: false });
        const { viewport, entry } = tab.harness;
        const releases: MouseInputEvent[] = [];
        /** The button comes up over the page, placed by its scale as it is. */
        const comeUp = (button: "left" | "right", scale: number): void => {
          const mouse = { ...tab.event("mouseUp", scale), button };
          releases.push(mouse);
          tab.deliver(mouse);
        };
        tab.press(tab.enlarged);
        await sending();
        const asked = tab.keepAnswer(false);
        const applied = viewport.apply(entry, {
          ...PHONE_INPUT,
          geometry: { width: 390, height: 844, dpr: PLAIN.dpr },
          revision: 2,
        });
        const answer = await asked;
        tab.deliver({
          ...tab.event("mouseDown", tab.enlarged),
          button: "right",
        });
        for (const button of during) comeUp(button, tab.enlarged);

        answer(false);
        await expect(applied).rejects.toThrow();
        for (const button of later)
          comeUp(button, viewport.effectiveSurfaceScale(entry));
        await sending();

        expect(tab.reached.map(({ type, button }) => [type, button])).toEqual([
          ["mouseDown", "left"],
          ["mouseUp", "left"],
        ]);
        // Its press was sent from here, and so is its release.
        expect(tab.reached).not.toContain(releases[0]);
        expect(tab.sent).toHaveBeenCalledTimes(2);
        expect(tab.observed.filter((told) => told === "dropped press")).toEqual(
          ["dropped press"],
        );
      },
    );

    /** An agent's mouse: nowhere near the system's pointer. */
    function agents(
      type: "mouseDown" | "mouseUp",
      button: "left" | "right",
    ): MouseInputEvent {
      return { type, button, x: 40, y: 60, globalX: 0, globalY: 0 };
    }

    it.each(["left", "right"] as const)(
      "passes an agent's %s press and release after a press sent from here whose own release never came",
      async (button) => {
        const tab = await aimedTab(PLAIN);
        await tab.settled();
        tab.press(tab.enlarged);
        await sending();
        expect(tab.sent).toHaveBeenCalledTimes(1);
        const down = agents("mouseDown", button);
        const up = agents("mouseUp", button);

        tab.deliver(down);
        tab.deliver(up);

        expect(tab.reached).toHaveLength(3);
        expect(tab.reached[1]).toBe(down);
        expect(tab.reached[2]).toBe(up);
      },
    );

    it("still sends the person's left release aimed after an agent's right click in between", async () => {
      const tab = await aimedTab(PLAIN);
      await tab.settled();
      tab.press(tab.enlarged);
      await sending();
      // A drag: from here on only the press says the release is to be aimed.
      tab.moveOnto(1);
      const down = agents("mouseDown", "right");
      const up = agents("mouseUp", "right");
      tab.deliver(down);
      tab.deliver(up);

      tab.release(tab.enlarged);
      await sending();

      expect(tab.reached).toEqual([
        expect.objectContaining({ type: "mouseDown", button: "left" }),
        down,
        up,
        expect.objectContaining({
          type: "mouseUp",
          button: "left",
          x: 200,
          y: 300,
        }),
      ]);
    });

    it("passes an agent's right release straight through while the person's left press is held", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      const answer = await tab.keepAnswer(true);
      tab.press(tab.enlarged);
      const up = agents("mouseUp", "right");

      tab.deliver(up);

      expect(tab.reached).toHaveLength(1);
      expect(tab.reached[0]).toBe(up);
      answer(true);
      await tab.settled();
      expect(tab.reached).toEqual([
        up,
        expect.objectContaining({ type: "mouseDown", x: 200, y: 300 }),
      ]);
    });

    it("sends the release of a held press aimed after the pointer had left the press's point", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      const answer = await tab.keepAnswer(true);
      tab.press(tab.enlarged);
      tab.pointAt({ x: UNDER.x + 10, y: UNDER.y });
      answer(true);
      await tab.settled();

      // The old scale's point, read after the pointer had moved on again.
      const up = tab.event("mouseUp", tab.enlarged);
      tab.pointAt({ x: UNDER.x + 20, y: UNDER.y });
      tab.deliver(up);

      expect(tab.reached).toEqual([
        expect.objectContaining({ type: "mouseDown", x: 200, y: 300 }),
        expect.objectContaining({ type: "mouseUp", x: 210, y: 300 }),
      ]);
    });

    it.each([
      {
        order: "the agent's click inside the person's",
        steps: ["P-down", "A-down", "A-up", "P-up"],
      },
      {
        order: "the agent pressing first",
        steps: ["A-down", "P-down", "A-up", "P-up"],
      },
      {
        order: "the person's whole click first",
        steps: ["P-down", "P-up", "A-down", "A-up"],
      },
    ] as const)(
      "passes an agent's click at once during a change and sends the person's held one after it, $order",
      async ({ steps }) => {
        vi.useFakeTimers();
        const tab = await aimedTab(PLAIN);
        const answer = await tab.keepAnswer(true);
        const down = agents("mouseDown", "left");
        const up = agents("mouseUp", "left");

        for (const step of steps) {
          if (step === "A-down") tab.deliver(down);
          else if (step === "A-up") tab.deliver(up);
          else if (step === "P-down") tab.press(tab.enlarged);
          else tab.release(tab.enlarged);
        }

        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(down);
        expect(tab.reached[1]).toBe(up);
        answer(true);
        await tab.settled();
        expect(tab.reached).toEqual([down, up, ...clickAt(UNDER, 1)]);
      },
    );

    it("passes an agent's release at its own point when the change landed after the agent pressed", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      const answer = await tab.keepAnswer(true);
      const down = agents("mouseDown", "left");
      const up = agents("mouseUp", "left");
      tab.press(tab.enlarged);
      tab.deliver(down);
      answer(true);
      await tab.settled();

      tab.deliver(up);
      // A drag: only the person's press says this release is to be aimed.
      tab.moveOnto(1);
      tab.release(tab.enlarged);

      const [press, release] = clickAt(UNDER, 1);
      expect(tab.reached).toEqual([down, press, up, release]);
      expect(tab.reached[2]).toBe(up);
    });

    it("sends aimed a release the pointer had left, held by a change with no agent about", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab({ ...PLAIN, moved: false });
      tab.press(tab.enlarged);
      await sending();
      const [press] = clickAt(UNDER, tab.enlarged);
      const asked = tab.keepAnswer(true);
      const applied = tab.harness.viewport.apply(tab.harness.entry, {
        ...PHONE_INPUT,
        geometry: { width: 390, height: 800, dpr: 3 },
        revision: 2,
      });
      const answer = await asked;
      const up = tab.event("mouseUp", tab.enlarged);
      tab.pointAt({ x: UNDER.x + 10, y: UNDER.y });

      tab.deliver(up);

      expect(tab.reached).toEqual([press]);
      answer(true);
      await applied;
      await tab.settled();
      // With the person's mouse in use the page lands unenlarged.
      expect(tab.reached).toEqual([
        press,
        expect.objectContaining({ type: "mouseUp", x: 200, y: 300 }),
      ]);
    });

    it("never holds the guard's own press, with the pointer in the tab's corner", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      await tab.keepAnswer(true);
      const corner = { x: CORNER.x - 1, y: CORNER.y - 1 };
      tab.harness.setPointer(corner);
      const guard: MouseInputEvent = {
        type: "mouseDown",
        x: -1,
        y: -1,
        globalX: corner.x,
        globalY: corner.y,
      };
      // Electron's own value for it, which its types leave out.
      Reflect.set(guard, "button", "none");

      tab.deliver(guard);

      expect(tab.reached).toHaveLength(1);
      expect(tab.reached[0]).toBe(guard);
    });

    it("drops a click held for a page that was replaced, and still takes the tab", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      const answer = await tab.keepAnswer(true);
      tab.press(tab.enlarged);
      tab.release(tab.enlarged);

      tab.harness.viewport.noteDocumentReplaced(tab.harness.entry);
      answer(true);
      await tab.settled();

      expect(tab.reached).toEqual([]);
      expect(tab.sent).not.toHaveBeenCalled();
      expect(tab.observed).toEqual(["dropped press"]);
    });

    it.each([
      { when: "before the change ends", late: false },
      { when: "after the change ends", late: true },
    ])(
      "swallows the release of a press dropped with its page, coming $when, and passes the next click",
      async ({ late }) => {
        vi.useFakeTimers();
        const tab = await aimedTab(PLAIN);
        const answer = await tab.keepAnswer(true);
        tab.press(tab.enlarged);
        tab.harness.viewport.noteDocumentReplaced(tab.harness.entry);

        if (!late) tab.release(tab.enlarged);
        answer(true);
        await tab.settled();
        if (late) tab.release(1);
        await sending();

        expect(tab.reached).toEqual([]);
        expect(tab.observed).toEqual(["dropped press"]);
        const down = tab.press(1);
        const up = tab.release(1);
        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(down);
        expect(tab.reached[1]).toBe(up);
        expect(tab.sent).not.toHaveBeenCalled();
      },
    );

    it.each([
      { back: "lands", after: true },
      { back: "fails too", after: false },
    ])(
      "lets an agent's release reach the page when the change that holds the person's press fails, and the old layout $back",
      async ({ after }) => {
        vi.useFakeTimers();
        const tab = await aimedTab(PLAIN);
        const answer = await tab.keepAnswer(after);
        const down = agents("mouseDown", "left");
        const up = agents("mouseUp", "left");
        tab.press(tab.enlarged);
        tab.deliver(down);
        tab.deliver(up);
        // At once, with the change yet to be answered.
        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(down);
        expect(tab.reached[1]).toBe(up);
        tab.release(tab.enlarged);

        answer(false);
        await tab.settled();

        expect(tab.reached).toEqual(
          after ? [down, up, ...clickAt(UNDER, tab.enlarged)] : [down, up],
        );
      },
    );

    it.each([
      {
        between: "an agent's left click",
        click: (tab: AimedTab): void => {
          tab.deliver(agents("mouseDown", "left"));
          tab.deliver(agents("mouseUp", "left"));
        },
      },
      {
        between: "the person's right click",
        click: (tab: AimedTab): void => {
          tab.deliver({ ...tab.event("mouseDown", 1), button: "right" });
          tab.deliver({ ...tab.event("mouseUp", 1), button: "right" });
        },
      },
    ])(
      "still counts the person's left button as down after $between",
      async ({ click }) => {
        vi.useFakeTimers();
        const tab = await aimedTab(PLAIN);
        await tab.settled();
        const { viewport, entry } = tab.harness;
        const noted = vi.spyOn(viewport, "noteGuestMouse");
        tab.press(1);
        click(tab);

        // Longer than a mouse at rest takes to bring the enlargement back.
        await vi.advanceTimersByTimeAsync(15_000);
        await tab.settled();
        const scale = viewport.effectiveSurfaceScale(entry);
        tab.release(1);

        expect({
          scale,
          releaseLostItsPress: noted.mock.results.at(-1)?.value,
        }).toEqual({ scale: 1, releaseLostItsPress: false });
      },
    );

    /** The window keeps its answer to a resize until it is given. */
    async function resizing(tab: AimedTab) {
      const asked = tab.keepAnswer(true);
      const applied = tab.harness.viewport.apply(tab.harness.entry, {
        ...PHONE_INPUT,
        geometry: { width: 390, height: 800, dpr: 3 },
        revision: 2,
      });
      const answer = await asked;
      return async (lands: boolean): Promise<void> => {
        answer(lands);
        await applied;
        await tab.settled();
      };
    }

    it("sends a held release whose press the old page got by the end of the change, and lets the button up", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      await tab.settled();
      const down = tab.press(1);
      const end = await resizing(tab);
      tab.release(1);

      tab.harness.viewport.noteDocumentReplaced(tab.harness.entry);
      // It may wait for the change to end: no page holds that press.
      await end(true);

      expect(tab.reached).toEqual([
        down,
        expect.objectContaining({ type: "mouseUp" }),
      ]);
      // Longer than a mouse at rest takes to bring the enlargement back.
      await vi.advanceTimersByTimeAsync(15_000);
      await tab.settled();
      expect(
        tab.harness.viewport.effectiveSurfaceScale(tab.harness.entry),
      ).toBeCloseTo(1.5, 6);
    });

    it("sends the old press's release with its page gone, and drops the press held after it", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      await tab.settled();
      const down = tab.press(1);
      const end = await resizing(tab);
      tab.release(1);
      tab.press(1);

      tab.harness.viewport.noteDocumentReplaced(tab.harness.entry);
      await end(true);
      tab.release(1);

      expect(tab.reached).toEqual([
        down,
        expect.objectContaining({ type: "mouseUp" }),
      ]);
      expect(tab.observed.filter((told) => told === "dropped press")).toEqual([
        "dropped press",
      ]);
    });

    it.each([
      { is: "said to be the person's", pressSender: "person", goes: "taken" },
      { is: "not said to be anyone's", pressSender: null, goes: "other" },
    ] as const)(
      "handles a press away from the pointer during a change when it is $is",
      async ({ pressSender, goes }) => {
        vi.useFakeTimers();
        const tab = await aimedTab(PLAIN);
        const end = await resizing(tab);
        // Made on the move: the pointer is 10 px past it when it is read.
        const down = tab.event("mouseDown", tab.enlarged);
        tab.pointAt({ x: UNDER.x + 10, y: UNDER.y });

        const sender = tab.harness.viewport.takeGuestMouse(
          tab.harness.entry,
          down,
          pressSender,
        );
        await end(true);

        expect(sender).toBe(goes);
        expect(tab.reached).toEqual(
          pressSender === "person"
            ? [expect.objectContaining({ type: "mouseDown", x: 200, y: 300 })]
            : [],
        );
      },
    );

    it("keeps the page's corner through an agent's move near a resting pointer", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab({ ...PLAIN, moved: false });
      const end = await resizing(tab);
      tab.press(tab.enlarged);
      // Still unused, the mouse leaves the page enlarged, by the new dpr.
      await end(true);

      tab.deliver({
        type: "mouseMove",
        x: 40,
        y: 60,
        globalX: CORNER.x + UNDER.x + 20,
        globalY: CORNER.y + UNDER.y,
      });
      tab.release(1.5);

      expect(tab.reached).toEqual(clickAt(UNDER, 1.5));
    });

    it("drops a press held by a navigation's recovery that fails, and holds nothing after", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab({ ...PLAIN, moved: false });
      const { viewport, entry, webContents, setDisplayScale } = tab.harness;
      await tab.settled();
      // The page lost its size, and the recovery lands it by a new display.
      setDisplayScale(1);
      vi.spyOn(webContents, "executeJavaScript").mockResolvedValueOnce({
        width: 100,
        height: 100,
        dpr: 1,
      });
      const asked = tab.keepAnswer(true);
      const recovered = viewport.refreshAfterNavigation(entry);
      const answer = await asked;
      tab.press(tab.enlarged);
      tab.release(tab.enlarged);

      answer(false);
      await expect(recovered).rejects.toThrow();

      expect(tab.reached).toEqual([]);
      expect(tab.observed).toEqual(["dropped press"]);
      // Placed by the display's new scale, where nothing is left to aim.
      tab.press(PLAIN.dpr);
      tab.release(PLAIN.dpr);
      await sending();
      expect(tab.reached).toEqual(clickAt(UNDER, PLAIN.dpr));
    });

    describe("in every order of two drags and a size change", () => {
      // The person's events are read with the pointer on their point, but for
      // a release read late, with the pointer moved on. Left out, as accepted:
      // such a release while an agent holds the same button, which nothing
      // tells apart from the agent's. Two drags of one button also mix inside
      // the page, so this is about what the page is handed. The agent's moves
      // are left out: nothing about the person's click reads them.
      type Button = "left" | "right";
      type PersonStep = "P-down" | "P-move" | "P-up" | "P2-down" | "P2-up";
      type AgentStep = "A-down" | "A-up";
      type Step =
        | PersonStep
        | AgentStep
        | "size-begins"
        | "size-ends"
        | "page-replaced";
      interface Ordering {
        readonly agent: Button;
        /** The change lands, or is refused and the old layout lands or not. */
        readonly change: "lands" | "goes back" | "fails";
        /** `again`: released on time, then pressed and released once more. */
        readonly release: "on time" | "late" | "never" | "again";
        readonly agentReleases: boolean;
        readonly replaced: boolean;
      }

      const DRAG_END: Point = { x: UNDER.x + 40, y: UNDER.y + 20 };
      const PERSON_AT: Record<PersonStep, Point> = {
        "P-down": UNDER,
        "P-move": DRAG_END,
        "P-up": DRAG_END,
        "P2-down": UNDER,
        "P2-up": UNDER,
      };
      const AGENT_AT: Record<AgentStep, Point> = {
        "A-down": { x: 40, y: 60 },
        "A-up": { x: 60, y: 80 },
      };
      const TYPES = {
        "P-down": "mouseDown",
        "P-move": "mouseMove",
        "P-up": "mouseUp",
        "P2-down": "mouseDown",
        "P2-up": "mouseUp",
        "A-down": "mouseDown",
        "A-up": "mouseUp",
      } as const;
      const CLICKS = [
        { down: "P-down", up: "P-up" },
        { down: "P2-down", up: "P2-up" },
      ] as const;

      /** Every merge of `sequences` that keeps each one's own order. */
      function interleavings(
        sequences: ReadonlyArray<readonly Step[]>,
      ): Step[][] {
        if (sequences.every((sequence) => sequence.length === 0)) return [[]];
        return sequences.flatMap((sequence, index) => {
          const [first, ...rest] = sequence;
          if (first === undefined) return [];
          const left = sequences.map((other, at) =>
            at === index ? rest : other,
          );
          return interleavings(left).map((tail) => [first, ...tail]);
        });
      }

      function isPersonStep(step: Step): step is PersonStep {
        return step.startsWith("P");
      }

      function isAgentStep(step: Step): step is AgentStep {
        return step === "A-down" || step === "A-up";
      }

      /** Plays one ordering, then a plain click by each sender. */
      async function play(steps: readonly Step[], ordering: Ordering) {
        const tab = await aimedTab({ ...PLAIN, moved: false });
        const { viewport, entry, presentations, onLayoutLost } = tab.harness;
        // The scale Chromium places the mouse by: the last the window drew.
        let drawn = tab.enlarged;
        const report = viewport.reportPresentation.bind(viewport);
        viewport.reportPresentation = (windowId, result) => {
          if (result.applied)
            drawn =
              presentations.find(
                (presentation) => presentation.requestId === result.requestId,
              )?.densityScale ?? 1;
          report(windowId, result);
        };
        onLayoutLost(() => {
          drawn = 1;
        });
        /** The scale drawn as each event set off for the page. */
        const scales = new Map<MouseInputEvent, number>();
        tab.sent.mockImplementation((mouse) => {
          scales.set(mouse, drawn);
          tab.deliver(mouse);
        });
        const deliver = (mouse: MouseInputEvent): MouseInputEvent => {
          scales.set(mouse, drawn);
          tab.deliver(mouse);
          return mouse;
        };
        const personEvent = (step: PersonStep, button: Button) => {
          tab.pointAt(PERSON_AT[step]);
          // `step` goes with the event into every copy that is sent on.
          return { ...tab.event(TYPES[step], drawn), button, step };
        };
        /** The pointer has moved on by the time the release is read. */
        const lateRelease = () => {
          const up = personEvent("P-up", "left");
          tab.pointAt({ x: DRAG_END.x + 10, y: DRAG_END.y });
          return up;
        };
        const agentEvent = (step: AgentStep, button: Button) => ({
          type: TYPES[step],
          button,
          ...AGENT_AT[step],
          globalX: 0,
          globalY: 0,
          step,
        });
        const stepOf = (mouse: MouseInputEvent): string =>
          "step" in mouse ? String(mouse.step) : "";

        const made = new Map<string, PersonStep>(
          steps.filter(isPersonStep).map((step) => [step, step]),
        );
        const agents: MouseInputEvent[] = [];
        let answer: (applied: boolean) => void = () => undefined;
        let applied = Promise.resolve();
        let isChanging = false;
        /** The person's button events held, and those their page took along. */
        let held: PersonStep[] = [];
        let gone: PersonStep[] = [];
        /** Releases sent after their page: no point of theirs can be right. */
        let orphaned: string[] = [];
        /** How often a held press was given up. */
        let givenUp = 0;
        const holdsPress = (): boolean =>
          held.some((step) => TYPES[step] === "mouseDown");
        for (const step of steps) {
          if (step === "size-begins") {
            const asked = tab.keepAnswer(ordering.change !== "fails");
            applied = viewport
              .apply(entry, {
                ...PHONE_INPUT,
                geometry: { width: 390, height: 800, dpr: 3 },
                revision: 2,
              })
              .then(
                () => undefined,
                () => undefined,
              );
            answer = await asked;
            isChanging = true;
          } else if (step === "page-replaced") {
            viewport.noteDocumentReplaced(entry);
            // A held press goes with its page, and its release with it. A
            // release alone was for a press the page had, and goes at once.
            const alone = (step: PersonStep): boolean =>
              CLICKS.some(
                ({ down, up }) => step === up && !held.includes(down),
              );
            orphaned = held.filter(alone);
            if (holdsPress()) {
              gone = held.filter((step) => !alone(step));
              givenUp += 1;
            }
            held = [];
          } else if (step === "size-ends") {
            if (ordering.change === "fails" && holdsPress()) {
              gone = [...gone, ...held];
              givenUp += 1;
            }
            answer(ordering.change === "lands");
            await applied;
            isChanging = false;
          } else if (isPersonStep(step)) {
            if (isChanging && step !== "P-move") held.push(step);
            deliver(
              step === "P-up" && ordering.release === "late"
                ? lateRelease()
                : personEvent(step, "left"),
            );
          } else if (isAgentStep(step)) {
            agents.push(deliver(agentEvent(step, ordering.agent)));
          }
          if (!isChanging) await tab.settled();
        }

        const problems: string[] = [];
        const got = tab.reached.map((mouse) => ({
          mouse,
          step: stepOf(mouse),
          scale: scales.get(mouse) ?? drawn,
        }));
        const person = got.filter(({ step }) => step.startsWith("P"));
        for (const { mouse, step, scale } of person) {
          if (orphaned.includes(step)) continue;
          // The plain clicks come later, so each of these is a step.
          const at = PERSON_AT[made.get(step) ?? "P-down"];
          const want = `${Math.round(at.x * scale)},${Math.round(at.y * scale)}`;
          if (`${mouse.x},${mouse.y}` !== want)
            problems.push(
              `${step} landed at ${mouse.x},${mouse.y}, not ${want}`,
            );
        }
        const reachedTimes = (wanted: PersonStep): number =>
          person.filter(({ step }) => step === wanted).length;
        for (const { down, up } of CLICKS) {
          if (!steps.includes(down)) continue;
          const presses = gone.includes(down) ? 0 : 1;
          const releases = steps.includes(up) ? presses : 0;
          if (reachedTimes(down) !== presses || reachedTimes(up) !== releases)
            problems.push(
              `person: ${reachedTimes(down)} ${down} and ${reachedTimes(up)} ${up}, not ${presses} and ${releases}`,
            );
        }
        const drops = tab.observed.filter(
          (told) => told === "dropped press",
        ).length;
        if (drops !== givenUp)
          problems.push(`${drops} drops reported, not ${givenUp}`);
        const agentsGot = got.filter(({ step }) => step.startsWith("A"));
        if (
          agentsGot.length !== agents.length ||
          agentsGot.some(({ mouse }, index) => mouse !== agents[index])
        )
          problems.push(
            `agent: sent ${agents.map(stepOf).join(" ")}, page got ${agentsGot
              .map(({ mouse, step }) => `${step}@${mouse.x},${mouse.y}`)
              .join(" ")}`,
          );
        // What the person's click came to, to compare with and without agent.
        const personsClick = [
          ...person.map(({ mouse, step }) => `${step}@${mouse.x},${mouse.y}`),
          `${drops} dropped`,
        ].join(" ");

        await tab.settled();
        for (const button of new Set<Button>(["left", ordering.agent])) {
          for (const sender of ["person", "agent"] as const) {
            const before = tab.reached.length;
            const plain = (["down", "up"] as const).map((half) =>
              deliver(
                sender === "person"
                  ? personEvent(`P-${half}`, button)
                  : agentEvent(`A-${half}`, button),
              ),
            );
            await sending();
            const passed = tab.reached.slice(before);
            // An agent's passes untouched; the person's is sent from here
            // while the page is enlarged, to the same point.
            const isSent = sender === "person" && drawn > 1;
            const isThat = (
              mouse: MouseInputEvent,
              made: MouseInputEvent | undefined,
            ): boolean =>
              isSent
                ? mouse.type === made?.type &&
                  mouse.x === made.x &&
                  mouse.y === made.y
                : mouse === made;
            if (
              passed.length !== 2 ||
              !passed.every((mouse, index) => isThat(mouse, plain[index]))
            )
              problems.push(
                `afterwards the ${sender}'s plain ${button} click came to ${passed
                  .map((mouse) => `${mouse.type}@${mouse.x},${mouse.y}`)
                  .join(" ")}`,
              );
            await tab.settled();
          }
        }
        vi.clearAllTimers();
        return { problems, personsClick };
      }

      const CHANGES = ["lands", "goes back", "fails"] as const;
      // Every release against an agent on the same button. The other button,
      // an agent that never releases, a replaced page and the second press
      // each add one path, so they are not crossed with the rest.
      const ORDERINGS: readonly Ordering[] = CHANGES.flatMap((change) =>
        (
          [
            { release: "on time" },
            { release: "late" },
            { release: "never" },
            { agentReleases: false },
            { replaced: true },
            { replaced: true, release: "never" },
            { agent: "right" },
            // The press held behind a release, with and without its page.
            { release: "again", agentReleases: false },
            { release: "again", agentReleases: false, replaced: true },
          ] as const
        ).map((differs) => ({
          agent: "left" as const,
          change,
          release: "on time" as const,
          agentReleases: true,
          replaced: false,
          ...differs,
        })),
      );

      /** `steps` with the page replaced at each point of the size change. */
      function withPageReplaced(steps: readonly Step[]): Step[][] {
        const begins = steps.indexOf("size-begins");
        return steps
          .slice(begins + 1, steps.indexOf("size-ends") + 1)
          .map((_, at) => steps.toSpliced(begins + 1 + at, 0, "page-replaced"));
      }

      /** A release read late that nothing tells apart from the agent's. */
      function isAccepted(steps: readonly Step[], ordering: Ordering): boolean {
        if (ordering.release !== "late" || ordering.agent !== "left")
          return false;
        const release = steps.indexOf("P-up");
        const agentDown = steps.indexOf("A-down");
        const agentUp = steps.indexOf("A-up");
        return agentDown < release && (agentUp === -1 || agentUp > release);
      }

      function personSteps({ release, replaced }: Ordering): Step[] {
        if (release === "again") return ["P-down", "P-up", "P2-down", "P2-up"];
        // A replaced page is about what was held, which a move never is.
        const drag: Step[] = replaced ? ["P-down"] : ["P-down", "P-move"];
        if (release !== "never") drag.push("P-up");
        return drag;
      }

      it.each(ORDERINGS)(
        "keeps both clicks whole: agent's $agent button, change $change, person's release $release, agent releases $agentReleases, page replaced $replaced",
        async (ordering) => {
          vi.useFakeTimers();
          const agent: Step[] = ["A-down"];
          if (ordering.agentReleases) agent.push("A-up");
          const change: Step[] = ["size-begins", "size-ends"];
          const merged = interleavings([personSteps(ordering), agent, change]);
          const orders = ordering.replaced
            ? merged.flatMap(withPageReplaced)
            : merged;
          const alone = new Map<string, string>();
          const problems: string[] = [];

          for (const steps of orders) {
            if (isAccepted(steps, ordering)) continue;
            const without = steps.filter((step) => !isAgentStep(step));
            const key = without.join(" ");
            let expected = alone.get(key);
            if (expected === undefined) {
              expected = (await play(without, ordering)).personsClick;
              alone.set(key, expected);
            }
            const played = await play(steps, ordering);
            if (played.personsClick !== expected)
              played.problems.push(
                `person's click was "${played.personsClick}", alone "${expected}"`,
              );
            problems.push(
              ...played.problems.map(
                (problem) => `[${steps.join(" ")}] ${problem}`,
              ),
            );
          }

          expect(problems).toEqual([]);
        },
        120_000,
      );
    });

    it("passes an agent's press and release after a dropped press whose own release never came", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      const answer = await tab.keepAnswer(false);
      tab.press(tab.enlarged);
      answer(false);
      await tab.settled();
      expect(tab.observed).toEqual(["dropped press"]);
      const down = agents("mouseDown", "left");
      const up = agents("mouseUp", "left");

      tab.deliver(down);
      tab.deliver(up);

      expect(tab.reached).toHaveLength(2);
      expect(tab.reached[0]).toBe(down);
      expect(tab.reached[1]).toBe(up);
    });

    it.each(FAILURES)(
      "lets the next click pass untouched after a press dropped as $label, whose release never came",
      async ({ after, fail, ends }) => {
        vi.useFakeTimers();
        const tab = await aimedTab(PLAIN);
        const answer = await tab.keepAnswer(after);
        tab.press(tab.enlarged);
        await fail(answer);
        await tab.settled();

        const down = tab.press(ends);
        const up = tab.release(ends);

        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(down);
        expect(tab.reached[1]).toBe(up);
        expect(tab.sent).not.toHaveBeenCalled();
      },
    );

    it("sends a click held by a switch with no mouse move before it by the corner the window reported", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab({ ...PLAIN, moved: false });
      const asked = tab.keepAnswer(true);
      tab.harness.setDisplayScale(1);
      tab.harness.viewport.refreshDisplayScale();
      const answer = await asked;

      tab.press(tab.enlarged);
      tab.release(tab.enlarged);
      answer(true);
      await tab.settled();

      // The 1x display shows the phone's dpr in full.
      expect(tab.reached).toEqual(clickAt(UNDER, 2.5));
    });

    it("tells the desktop of a click held by a switch with no corner known, and sends nothing", async () => {
      const tab = await aimedTab({ ...PLAIN, moved: false, shown: false });
      const asked = tab.keepAnswer(true);
      tab.harness.setDisplayScale(1);
      tab.harness.viewport.refreshDisplayScale();
      const answer = await asked;

      tab.press(tab.enlarged);
      tab.release(tab.enlarged);
      answer(true);
      await tab.settled();

      expect(tab.reached).toEqual([]);
      expect(tab.sent).not.toHaveBeenCalled();
      expect(tab.observed).toEqual(["dropped press"]);
    });

    it.each([
      {
        label: "at its point, with the page's place known",
        press: (tab: AimedTab): void => {
          tab.press(tab.enlarged);
        },
        // Where the restored layout, enlarged again, has the pointer.
        sentAt: { x: 250, y: 375 },
      },
      {
        label: "as it came, with no corner known",
        press: (tab: AimedTab): void => {
          // Read after the pointer had moved on, so it shows no corner.
          const down = tab.event("mouseDown", tab.enlarged);
          tab.harness.setPointer({ x: 410, y: 400 });
          tab.deliver(down);
          tab.pointAt(UNDER);
        },
        sentAt: { x: 250, y: 375 },
      },
    ])(
      "sends a release held alone by a change that fails $label",
      async ({ press, sentAt }) => {
        const tab = await aimedTab({ ...PLAIN, moved: false, shown: false });
        const { viewport, entry } = tab.harness;
        await tab.settled();
        press(tab);
        // It is out before the size changes: only the release is held.
        await sending();
        // The phone's new size, which the window then refuses.
        const asked = tab.keepAnswer(true);
        const resize = viewport.apply(entry, {
          ...PHONE_INPUT,
          revision: 2,
          geometry: { width: 400, height: 800, dpr: 3 },
        });
        const answer = await asked;

        tab.release(tab.enlarged);
        answer(false);
        await expect(resize).rejects.toThrow("could not apply its viewport");

        expect(tab.reached).toEqual([
          expect.objectContaining({ type: "mouseDown" }),
          expect.objectContaining({ type: "mouseUp", ...sentAt }),
        ]);
        expect(tab.observed).toEqual(["press", "release"]);
        // No button is down any more, so the mouse takes the enlargement off.
        tab.moveOnto(tab.enlarged);
        await tab.settled();
        expect(viewport.effectiveSurfaceScale(entry)).toBe(1);
      },
    );

    it("drops a press that had not gone out when a change that fails began, its release with it, and lands the next click", async () => {
      const tab = await aimedTab({ ...PLAIN, moved: false, shown: false });
      const { viewport, entry } = tab.harness;
      await tab.settled();
      tab.press(tab.enlarged);
      // The size changes before the press is out.
      const asked = tab.keepAnswer(true);
      const resize = viewport.apply(entry, {
        ...PHONE_INPUT,
        revision: 2,
        geometry: { width: 400, height: 800, dpr: 3 },
      });
      const answer = await asked;

      tab.release(tab.enlarged);
      answer(false);
      await expect(resize).rejects.toThrow("could not apply its viewport");
      await tab.settled();

      expect(tab.reached).toEqual([]);
      expect(tab.sent).not.toHaveBeenCalled();
      expect(tab.observed).toEqual(["dropped press"]);
      // The failed change gave the layout up: the page is at its own scale.
      expect(viewport.effectiveSurfaceScale(entry)).toBe(1);
      const down = tab.press(1);
      const up = tab.release(1);
      await sending();
      expect(tab.reached).toHaveLength(2);
      expect(tab.reached[0]).toBe(down);
      expect(tab.reached[1]).toBe(up);
    });

    it("sends a click held while the desktop takes the tab by the page's new corner", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      await tab.settled();
      // The mouse rests, and the enlargement comes back.
      await vi.advanceTimersByTimeAsync(10_500);
      await tab.settled();
      tab.press(tab.enlarged);
      tab.release(tab.enlarged);
      await sending();
      // That click takes the tab, and the window draws the page 40 px higher.
      tab.harness.setDrawnCorner({ x: 100, y: 10 });
      const asked = tab.keepAnswer(true);
      const applied = tab.harness.viewport.apply(tab.harness.entry, {
        ...PHONE_INPUT,
        revision: 2,
        geometry: { width: 800, height: 600, dpr: 2 },
        remoteHolder: false,
        phoneDensity: false,
      });
      const answer = await asked;

      tab.press(tab.enlarged);
      tab.release(tab.enlarged);
      answer(true);
      await applied;
      await sending();

      expect(tab.reached).toEqual([
        ...clickAt(UNDER, tab.enlarged),
        ...clickAt({ x: UNDER.x, y: UNDER.y + 40 }, 1),
      ]);
      expect(tab.sent).toHaveBeenCalledTimes(4);
    });

    it("keeps the corner the mouse showed when the window's report has not moved", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab({ ...PLAIN, dpr: 3 });
      tab.pointAt({ x: UNDER.x - 20, y: UNDER.y });
      tab.deliver(tab.event("mouseMove", tab.enlarged));
      tab.pointAt(UNDER);
      // This move puts the page's corner 2 px right of the window's report.
      tab.deliver({
        ...tab.event("mouseMove", tab.enlarged),
        x: (UNDER.x - 2) * tab.enlarged,
      });
      const answer = await tab.keepAnswer(true);

      tab.press(tab.enlarged);
      tab.release(tab.enlarged);
      answer(true);
      await tab.settled();

      expect(tab.reached).toEqual(clickAt({ x: UNDER.x - 2, y: UNDER.y }, 1));
    });

    it("goes by the window's report once the page has moved away and back between two", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      await tab.settled();
      tab.pointAt({ x: UNDER.x - 20, y: UNDER.y });
      tab.deliver(tab.event("mouseMove", 1));
      tab.pointAt(UNDER);
      // This move shows the page 40 px right of where the report had it.
      tab.deliver({ ...tab.event("mouseMove", 1), x: UNDER.x - 40 });
      const asked = tab.keepAnswer(true);
      // The mouse rests; the enlargement's report has the page back.
      await vi.advanceTimersByTimeAsync(4_500);
      const answer = await asked;

      tab.press(1);
      tab.release(1);
      answer(true);
      await tab.settled();

      expect(tab.reached).toEqual(clickAt(UNDER, tab.enlarged));
    });

    it("forgets the corner when the window shows no page, and takes the next report", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      const { viewport, entry, setDrawnCorner } = tab.harness;
      await tab.settled();
      // The events put the corner 2 px right of the report, which stands.
      tab.deliver({ ...tab.event("mouseMove", 1), x: UNDER.x - 2 });
      setDrawnCorner(null);
      await viewport.apply(entry, {
        ...PHONE_INPUT,
        geometry: { width: 390, height: 844, dpr: PLAIN.dpr },
        revision: 2,
      });
      setDrawnCorner({ x: 100, y: 50 });
      const asked = tab.keepAnswer(true);
      await vi.advanceTimersByTimeAsync(4_500);
      const answer = await asked;

      tab.press(1);
      tab.release(1);
      answer(true);
      await tab.settled();

      expect(tab.reached).toEqual(clickAt(UNDER, tab.enlarged));
    });

    /** The desktop's own request: a wide page no phone holds. */
    const DESKTOP_INPUT: BrowserViewElectronViewport = {
      ...PHONE_INPUT,
      geometry: { width: 920, height: 600, dpr: 2 },
      remoteHolder: false,
      phoneDensity: false,
    };
    /** Where the pointer over `UNDER` at 0.9 is on a page nothing squeezes. */
    const UNSQUEEZED: Point = { x: 180, y: 270 };

    /** The page gets `input`'s size, which the pane then draws at `squeeze`. */
    function resize(
      tab: AimedTab,
      input: BrowserViewElectronViewport,
      squeeze: number,
    ) {
      tab.harness.setSqueeze(squeeze);
      return tab.harness.viewport.apply(tab.harness.entry, input);
    }

    /** A phone's tab squeezed to 0.9, unenlarged for the mouse on it. */
    async function squeezedTab() {
      vi.useFakeTimers();
      const tab = await aimedTab({ ...PLAIN, squeeze: 0.9 });
      await tab.settled();
      return tab;
    }

    it("sends a click at the old squeeze's point once, at the new one, after the desktop takes the tab", async () => {
      const tab = await squeezedTab();
      const first = [tab.press(1), tab.release(1)];
      await resize(tab, { ...DESKTOP_INPUT, revision: 2 }, 1);

      tab.press(1);
      tab.release(1);
      await sending();

      expect(tab.reached).toEqual([...first, ...clickAt(UNSQUEEZED, 1)]);
      expect(tab.sent).toHaveBeenCalledTimes(2);
    });

    it("corrects only the release when the press after a resize arrived right", async () => {
      const tab = await squeezedTab();
      await resize(tab, { ...DESKTOP_INPUT, revision: 2 }, 1);

      // Chromium already placed the press by the new squeeze.
      const down = tab.press(0.9);
      tab.release(1);
      await sending();

      expect(tab.reached).toEqual([
        down,
        expect.objectContaining({ type: "mouseUp", ...UNSQUEEZED }),
      ]);
      expect(tab.sent).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        label: "during the change",
        release: async (tab: AimedTab) => {
          const asked = tab.keepAnswer(true);
          const resized = resize(tab, { ...DESKTOP_INPUT, revision: 2 }, 1);
          const answer = await asked;
          const reached = tab.reached.length;
          tab.release(1);
          // Held: the page has only the press so far.
          expect(tab.reached).toHaveLength(reached);
          answer(true);
          await resized;
        },
      },
      {
        label: "after the change",
        release: async (tab: AimedTab) => {
          await resize(tab, { ...DESKTOP_INPUT, revision: 2 }, 1);
          tab.release(1);
        },
      },
    ])(
      "sends the release of a click that straddles a resize at the new point, when it comes $label",
      async ({ release }) => {
        const tab = await squeezedTab();
        const down = tab.press(1);

        await release(tab);
        await sending();

        expect(tab.reached).toEqual([
          down,
          expect.objectContaining({ type: "mouseUp", ...UNSQUEEZED }),
        ]);
        expect(tab.sent).toHaveBeenCalledTimes(1);
      },
    );

    it("holds a click made during a size change until the window has answered", async () => {
      const tab = await squeezedTab();
      const asked = tab.keepAnswer(true);
      const resized = resize(tab, { ...DESKTOP_INPUT, revision: 2 }, 1);
      const answer = await asked;

      tab.press(1);
      tab.release(1);

      expect(tab.reached).toEqual([]);
      answer(true);
      await resized;
      await sending();
      expect(tab.reached).toEqual(clickAt(UNSQUEEZED, 1));
      expect(tab.sent).toHaveBeenCalledTimes(2);
    });

    it("learns no corner from a move that still has the old squeeze's point", async () => {
      const tab = await squeezedTab();
      await resize(tab, { ...DESKTOP_INPUT, revision: 2 }, 1);
      tab.deliver(tab.event("mouseMove", 1));

      tab.press(1);
      tab.release(1);
      await sending();

      expect(tab.reached).toEqual(clickAt(UNSQUEEZED, 1));
    });

    it("holds nothing for a resize of a tab no remote device has before or after", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      await tab.settled();
      await resize(tab, { ...DESKTOP_INPUT, revision: 2 }, 1);
      const asked = tab.keepAnswer(true);
      const resized = resize(
        tab,
        {
          ...DESKTOP_INPUT,
          revision: 3,
          geometry: { width: 800, height: 600, dpr: 2 },
        },
        1,
      );
      const answer = await asked;

      const down = tab.press(1);
      const up = tab.release(1);

      expect(tab.reached).toEqual([down, up]);
      expect(tab.sent).not.toHaveBeenCalled();
      answer(true);
      await resized;
    });

    it("corrects a stale click after a resize of a tab held remotely with no density", async () => {
      const tab = await squeezedTab();
      // A viewer with no density of its own takes the tab from the phone.
      await resize(
        tab,
        {
          ...PHONE_INPUT,
          revision: 2,
          phoneDensity: false,
          geometry: { width: 390, height: 844, dpr: PLAIN.dpr },
        },
        0.9,
      );
      tab.deliver(tab.event("mouseMove", 1));
      await resize(tab, { ...DESKTOP_INPUT, revision: 3 }, 1);

      tab.press(1);
      tab.release(1);
      await sending();

      expect(tab.reached).toEqual(clickAt(UNSQUEEZED, 1));
      expect(tab.sent).toHaveBeenCalledTimes(2);
    });

    it("corrects a click at the old point after the phone takes the tab from the desktop", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      await tab.settled();
      await resize(tab, { ...DESKTOP_INPUT, revision: 2 }, 1);
      // At the display's own dpr, so nothing is enlarged.
      await resize(
        tab,
        {
          ...PHONE_INPUT,
          revision: 3,
          geometry: { width: 390, height: 844, dpr: 2 },
        },
        0.9,
      );

      tab.press(1);
      tab.release(1);
      await sending();

      expect(tab.reached).toEqual(
        clickAt({ x: UNDER.x / 0.9, y: UNDER.y / 0.9 }, 1),
      );
      expect(tab.sent).toHaveBeenCalledTimes(2);
    });

    it("goes by the last corner once small moves of the page add up", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      await tab.settled();
      // The window reports the page 2 px further right, three times over.
      for (const [index, x] of [102, 104, 106].entries()) {
        tab.harness.setDrawnCorner({ x, y: 50 });
        await resize(
          tab,
          {
            ...PHONE_INPUT,
            geometry: { width: 390, height: 844, dpr: PLAIN.dpr },
            revision: index + 2,
          },
          1,
        );
      }
      const asked = tab.keepAnswer(true);
      const resized = resize(tab, { ...DESKTOP_INPUT, revision: 5 }, 1);
      const answer = await asked;

      tab.press(1);
      tab.release(1);
      answer(true);
      await resized;
      await sending();

      // The pointer stayed, so the page's point under it is 6 px further left.
      expect(tab.reached).toHaveLength(2);
      for (const mouse of tab.reached)
        expect(Math.abs(mouse.x - (UNDER.x - 6))).toBeLessThanOrEqual(3);
    });

    it("sends a held click to the point under the still mouse on a sharp phone's page in a window at 125%", async () => {
      const tab = await aimedTab({ ...PLAIN, moved: false, windowZoom: 1.25 });
      const asked = tab.keepAnswer(true);
      tab.harness.setDisplayScale(1);
      tab.harness.viewport.refreshDisplayScale();
      const answer = await asked;

      // Chromium's own point: the pointer's way from the corner, over how
      // much the window draws the box scaled.
      tab.press(tab.enlarged);
      tab.release(tab.enlarged);
      answer(true);
      await tab.settled();

      expect(tab.reached).toEqual(clickAt(UNDER, 2.5));
    });

    it("sends a held click to the point under the still mouse on an ordinary phone's page in a window at 125%", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab({ ...PLAIN, moved: false, windowZoom: 1.25 });
      const ordinary = {
        ...PHONE_INPUT,
        geometry: { width: 390, height: 844, dpr: 2 },
        phoneDensity: false,
      };
      await resize(tab, { ...ordinary, revision: 2 }, 1);
      const asked = tab.keepAnswer(true);
      const resized = resize(
        tab,
        {
          ...ordinary,
          geometry: { width: 390, height: 700, dpr: 2 },
          revision: 3,
        },
        1,
      );
      const answer = await asked;

      // The box's own pixels: 1.25 of them to each of the page's.
      tab.press(1.25);
      tab.release(1.25);
      answer(true);
      await resized;
      await sending();

      expect(tab.reached).toEqual(clickAt(UNDER, 1.25));
    });

    it("neither holds nor moves an agent's press during a switch", async () => {
      const tab = await aimedTab(PLAIN);
      const answer = await tab.keepAnswer(true);
      // Where the system's pointer is not.
      const down = {
        ...tab.event("mouseDown", tab.enlarged),
        x: 40,
        y: 50,
        globalX: 40,
        globalY: 50,
      };
      const up = { ...down, type: "mouseUp" as const };

      tab.deliver(down);
      tab.deliver(up);

      expect(tab.reached).toHaveLength(2);
      expect(tab.reached[0]).toBe(down);
      expect(tab.reached[1]).toBe(up);
      answer(true);
      await tab.settled();
      expect(tab.sent).not.toHaveBeenCalled();
    });

    it("sends nothing for a press held when the tab closes", async () => {
      vi.useFakeTimers();
      const tab = await aimedTab(PLAIN);
      const { viewport, entry, entries } = tab.harness;
      await tab.keepAnswer(true);
      tab.press(tab.enlarged);
      tab.release(tab.enlarged);

      // As the manager closes one.
      viewport.forget(entry);
      entries.remove(entry);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(tab.sent).not.toHaveBeenCalled();
      expect(tab.reached).toEqual([]);
      expect(tab.observed).toEqual([]);
    });

    it.each([
      {
        label: "held during the switch",
        click: async (tab: AimedTab) => {
          const answer = await tab.keepAnswer(true);
          tab.press(tab.enlarged);
          tab.release(tab.enlarged);
          answer(true);
          await tab.settled();
        },
      },
      {
        label: "sent again after it",
        click: async (tab: AimedTab) => {
          await tab.settled();
          tab.press(tab.enlarged);
          tab.release(tab.enlarged);
        },
      },
    ])(
      "has the desktop take the tab once for a press $label",
      async ({ click }) => {
        const tab = await aimedTab(PLAIN);

        await click(tab);
        await sending();

        expect(tab.observed).toEqual(["press", "release"]);
      },
    );

    it.each([
      // The box is 234 x 506.4 from the corner: 390 x 844 squeezed to 0.6.
      { label: "1 px inside its right edge", x: 433, y: 300, scale: 1 },
      { label: "1 px past its right edge", x: 435, y: 300, scale: 1.25 },
      { label: "1 px inside its bottom edge", x: 300, y: 605, scale: 1 },
      { label: "1 px past its bottom edge", x: 300, y: 608, scale: 1.25 },
    ])(
      "takes the pointer $label of a squeezed pane for on the tab, or off it",
      async ({ x, y, scale }) => {
        vi.useFakeTimers();
        const tab = await aimedTab({ ...PLAIN, squeeze: 0.6 });
        await tab.settled();

        tab.harness.setPointer({ x, y });
        await vi.advanceTimersByTimeAsync(1_500);
        await tab.settled();

        expect(
          tab.harness.viewport.effectiveSurfaceScale(tab.harness.entry),
        ).toBeCloseTo(scale, 6);
      },
    );

    it.each([
      {
        label: "is held during a switch",
        press: async (tab: AimedTab) => {
          const answer = await tab.keepAnswer(true);
          tab.press(tab.enlarged);
          return async () => {
            answer(true);
            await tab.settled();
          };
        },
      },
      {
        label: "was sent from here",
        press: async (tab: AimedTab) => {
          await tab.settled();
          tab.press(tab.enlarged);
          await sending();
          return sending;
        },
      },
    ])(
      "takes the release of a press that $label, with the pointer still moving",
      async ({ press }) => {
        const tab = await aimedTab(PLAIN);
        const finish = await press(tab);
        // Read late: the pointer is 10 px past where the button came up.
        const up = tab.event("mouseUp", tab.enlarged);
        tab.harness.setPointer({ x: 410, y: 400 });

        tab.deliver(up);
        await finish();

        expect(tab.reached.map((mouse) => mouse.type)).toEqual([
          "mouseDown",
          "mouseUp",
        ]);
        expect(tab.reached).not.toContain(up);
      },
    );

    it("sends a press where it was pressed and its release where it was let go, both held by one switch", async () => {
      const tab = await aimedTab(PLAIN);
      const answer = await tab.keepAnswer(true);
      const released = { x: UNDER.x + 50, y: UNDER.y };

      tab.press(tab.enlarged);
      tab.pointAt(released);
      tab.release(tab.enlarged);
      answer(true);
      await tab.settled();

      expect(tab.reached).toEqual([
        expect.objectContaining({ type: "mouseDown", x: 200, y: 300 }),
        expect.objectContaining({ type: "mouseUp", x: 250, y: 300 }),
      ]);
      expect(tab.observed).toEqual(["press", "release"]);
    });

    /** One click of a run, `count` in it, as the person makes it. */
    function click(
      tab: AimedTab,
      input: {
        readonly count: number;
        readonly button: "left" | "right";
        readonly scale: number;
      },
    ): void {
      const { count, button, scale } = input;
      tab.deliver({
        ...tab.event("mouseDown", scale),
        button,
        clickCount: count,
      });
      tab.deliver({
        ...tab.event("mouseUp", scale),
        button,
        clickCount: count,
      });
    }

    it.each([
      { label: "both held by the switch", secondAfter: false },
      { label: "the second made after it", secondAfter: true },
    ])(
      "sends both clicks of a double click once, in order: $label",
      async ({ secondAfter }) => {
        const tab = await aimedTab(PLAIN);
        const answer = await tab.keepAnswer(true);
        const first = { count: 1, button: "left", scale: 1.25 } as const;
        const second = { ...first, count: 2 };
        const during = secondAfter ? [first] : [first, second];
        const afterwards = secondAfter ? [second] : [];

        for (const each of during) click(tab, each);
        answer(true);
        await tab.settled();
        for (const each of afterwards) click(tab, each);
        await sending();

        expect(tab.reached).toEqual(
          [
            ["mouseDown", 1],
            ["mouseUp", 1],
            ["mouseDown", 2],
            ["mouseUp", 2],
          ].map(([type, clickCount]) =>
            expect.objectContaining({ type, clickCount, x: 200, y: 300 }),
          ),
        );
      },
    );

    it("sends one press and one release with the right button for a right click across a switch", async () => {
      const tab = await aimedTab(PLAIN);
      const answer = await tab.keepAnswer(true);

      click(tab, { count: 1, button: "right", scale: tab.enlarged });
      answer(true);
      await tab.settled();

      expect(tab.reached).toEqual([
        expect.objectContaining({
          type: "mouseDown",
          button: "right",
          modifiers: ["rightbuttondown"],
          x: 200,
          y: 300,
        }),
        expect.objectContaining({
          type: "mouseUp",
          button: "right",
          x: 200,
          y: 300,
        }),
      ]);
    });

    it("learns where the page is from a first press, when no move came before it", async () => {
      const tab = await aimedTab({ ...PLAIN, moved: false });
      click(tab, { count: 1, button: "left", scale: tab.enlarged });
      await sending();
      // A switch with no move: the mouse counts as in use since that press.
      const asked = tab.keepAnswer(true);
      tab.harness.viewport.refreshDisplayScale();
      const answer = await asked;
      tab.pointAt({ x: 240, y: 340 });

      click(tab, { count: 1, button: "left", scale: tab.enlarged });
      answer(true);
      await tab.settled();

      expect(tab.reached.slice(2)).toEqual(clickAt({ x: 240, y: 340 }, 1));
    });

    it("does not change the next click after a press sent from here whose release never came", async () => {
      const tab = await aimedTab(PLAIN);
      await tab.settled();
      tab.press(tab.enlarged);
      await sending();
      tab.sent.mockClear();

      const down = tab.press(1);
      const up = tab.release(1);

      expect(tab.reached.slice(1)).toHaveLength(2);
      expect(tab.reached[1]).toBe(down);
      expect(tab.reached[2]).toBe(up);
      expect(tab.sent).not.toHaveBeenCalled();
    });

    it.each([
      { when: "during a size change", change: true, moved: true },
      { when: "on the enlarged page", change: false, moved: false },
      { when: "on the page as it is", change: false, moved: true },
    ])(
      "passes an agent's click under the resting pointer untouched $when, and takes the person's next as ever",
      async ({ change, moved }) => {
        vi.useFakeTimers();
        const tab = await aimedTab({ ...PLAIN, moved });
        if (moved) await tab.settled();
        const scale = moved ? 1 : tab.enlarged;
        const end = change ? await resizing(tab) : null;
        const press = tab.event("mouseDown", scale);
        const release = tab.event("mouseUp", scale);

        tab.deliverAgents(press);
        tab.deliverAgents(release);
        await sending();

        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(press);
        expect(tab.reached[1]).toBe(release);
        expect(tab.sent).not.toHaveBeenCalled();
        // The desktop is told of nothing: the tab stays the phone's.
        expect(tab.observed).toEqual([]);

        const down = tab.press(scale);
        const up = tab.release(scale);
        await sending();
        // Held while the page changes size.
        if (end !== null) expect(tab.reached).toHaveLength(2);
        await end?.(true);

        // Sent from here unless the page can take it as it is.
        const isSent = change || !moved;
        expect(tab.reached.slice(2)).toEqual(
          isSent ? clickAt(UNDER, scale) : [down, up],
        );
        expect(tab.sent).toHaveBeenCalledTimes(isSent ? 2 : 0);
        expect(tab.observed).toEqual(["press", "release"]);
      },
    );

    describe("a press the window's own page got", () => {
      /** Where the window's page starts on the screen. */
      const PAGE_ORIGIN: Point = { x: 100, y: 50 };

      /**
       * A phone's tab with the person's mouse on it, and the window's page as
       * main reads it and answers for it.
       */
      async function windowTab(windowZoom: number) {
        const tab = await aimedTab({ ...PLAIN, windowZoom });
        await tab.settled();
        const { viewport, entry, windowPage } = tab.harness;
        const { lifecycleWindowId, registrationId } = entry.identity;
        /** When each of the events below was made. */
        const madeAt = new WeakMap<MouseInputEvent, number>();
        /** The person's event at `at`, as the window's page gets it. */
        const inWindow = (
          type: "mouseDown" | "mouseUp",
          at: Point,
        ): MouseInputEvent => {
          tab.pointAt(at);
          const { globalX = 0, globalY = 0 } = tab.event(type, 1);
          const mouse: MouseInputEvent = {
            type,
            button: "left",
            x: globalX - PAGE_ORIGIN.x,
            y: globalY - PAGE_ORIGIN.y,
            globalX,
            globalY,
          };
          madeAt.set(mouse, Date.now());
          windowPage.emit("before-mouse-event", {}, mouse);
          return mouse;
        };
        /** The window's page says whose `mouse` was, in its own CSS pixels. */
        const answer = (mouse: MouseInputEvent, named: string | null): void => {
          viewport.answerWindowPress(lifecycleWindowId, {
            button: "left",
            pressedAt: madeAt.get(mouse) ?? Number.NaN,
            x: mouse.x / windowZoom,
            y: mouse.y / windowZoom,
            registrationId: named,
          });
        };
        return { ...tab, inWindow, answer, madeAt, registrationId };
      }

      it.each([1, 1.25])(
        "sends the tab a click the window's page got during a size change, once and at the right point, in a window at %s",
        async (windowZoom) => {
          vi.useFakeTimers();
          const tab = await windowTab(windowZoom);
          const end = await resizing(tab);

          const press = tab.inWindow("mouseDown", UNDER);
          tab.inWindow("mouseUp", UNDER);
          tab.answer(press, tab.registrationId);
          await sending();
          expect(tab.reached).toEqual([]);
          await end(true);

          expect(tab.reached).toEqual(clickAt(UNDER, 1));
          expect(tab.sent).toHaveBeenCalledTimes(2);
          // The desktop takes the tab, as for any press of the person's.
          expect(tab.observed).toEqual(["press", "release"]);
        },
      );

      it("sends both when the window's page got the press and the tab the release", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        const end = await resizing(tab);

        const press = tab.inWindow("mouseDown", UNDER);
        tab.release(1);
        tab.answer(press, tab.registrationId);
        await sending();
        expect(tab.reached).toEqual([]);
        await end(true);

        expect(tab.reached).toEqual(clickAt(UNDER, 1));
        expect(tab.observed).toEqual(["press", "release"]);
      });

      it.each([{ release: "the window's page" }, { release: "the tab" }])(
        "sends both when the answer comes after the change, the release in $release",
        async ({ release }) => {
          vi.useFakeTimers();
          const tab = await windowTab(1);
          const end = await resizing(tab);
          const press = tab.inWindow("mouseDown", UNDER);
          if (release === "the tab") tab.release(1);
          else tab.inWindow("mouseUp", UNDER);
          await end(true);
          expect(tab.reached).toEqual([]);

          tab.answer(press, tab.registrationId);
          await sending();

          expect(tab.reached).toEqual(clickAt(UNDER, 1));
          expect(tab.observed).toEqual(["press", "release"]);
        },
      );

      it("sends two clicks at one point in turn, each on its own answer", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        const end = await resizing(tab);
        const presses = [1, 2].map(() => {
          const press = tab.inWindow("mouseDown", UNDER);
          tab.inWindow("mouseUp", UNDER);
          return press;
        });
        await end(true);

        tab.answer(presses[0], tab.registrationId);
        await sending();
        expect(tab.reached).toEqual(clickAt(UNDER, 1));
        tab.answer(presses[1], tab.registrationId);
        await sending();

        expect(tab.reached).toEqual([
          ...clickAt(UNDER, 1),
          ...clickAt(UNDER, 1),
        ]);
      });

      it.each([
        { whose: "the app's own", named: null },
        { whose: "another tab's", named: "registration-other" },
      ])(
        "sends the tab nothing for a press the window's page says is $whose, and leaves the tab the phone's",
        async ({ named }) => {
          vi.useFakeTimers();
          const tab = await windowTab(1);
          const end = await resizing(tab);
          const press = tab.inWindow("mouseDown", UNDER);
          tab.inWindow("mouseUp", UNDER);

          tab.answer(press, named);
          await end(true);

          expect(tab.sent).not.toHaveBeenCalled();
          expect(tab.reached).toEqual([]);
          expect(tab.observed).toEqual([]);
          // The next click on the tab goes through as it is.
          const down = tab.press(1);
          const up = tab.release(1);
          expect(tab.reached).toHaveLength(2);
          expect(tab.reached[0]).toBe(down);
          expect(tab.reached[1]).toBe(up);
        },
      );

      it("sends nothing for a press the window's page never answers for, and nothing on a late answer", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        const press = tab.inWindow("mouseDown", UNDER);
        tab.inWindow("mouseUp", UNDER);
        // A click made meanwhile waits its turn behind the one asked about.
        tab.press(1);
        tab.release(1);
        expect(tab.reached).toEqual([]);

        await vi.advanceTimersByTimeAsync(4_000);
        expect(tab.reached).toEqual(clickAt(UNDER, 1));
        tab.answer(press, tab.registrationId);
        await sending();

        expect(tab.reached).toEqual(clickAt(UNDER, 1));
        expect(tab.sent).toHaveBeenCalledTimes(2);
        expect(tab.observed).toEqual(["press", "release"]);
      });

      it("sends the click at the enlarged scale when the window's page answers after the enlargement is back", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        await vi.advanceTimersByTimeAsync(2_000);
        const press = tab.inWindow("mouseDown", UNDER);
        tab.inWindow("mouseUp", UNDER);

        await vi.advanceTimersByTimeAsync(3_000);
        await tab.settled();
        const { viewport, entry } = tab.harness;
        expect(viewport.effectiveSurfaceScale(entry)).toBe(tab.enlarged);
        expect(tab.sent).not.toHaveBeenCalled();
        tab.answer(press, tab.registrationId);
        await sending();

        expect(tab.reached).toEqual(clickAt(UNDER, tab.enlarged));
        expect(tab.sent).toHaveBeenCalledTimes(2);
      });

      it("queues nothing for a press off the tab, so a click on the tab goes through at once", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        // Past the right edge of the tab's 390 pixels.
        tab.inWindow("mouseDown", { x: 420, y: 300 });
        tab.inWindow("mouseUp", { x: 420, y: 300 });
        tab.pointAt(UNDER);

        const down = tab.press(1);
        const up = tab.release(1);

        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(down);
        expect(tab.reached[1]).toBe(up);
        expect(tab.sent).not.toHaveBeenCalled();
      });

      it.each(["back", "forward"])(
        "queues nothing for the %s button in the window's page over the tab, so a click on the tab goes through at once",
        async (button) => {
          vi.useFakeTimers();
          const tab = await windowTab(1);
          tab.pointAt(UNDER);
          const { globalX = 0, globalY = 0 } = tab.event("mouseDown", 1);
          for (const type of ["mouseDown", "mouseUp"])
            tab.harness.windowPage.emit(
              "before-mouse-event",
              {},
              {
                type,
                button,
                x: globalX - PAGE_ORIGIN.x,
                y: globalY - PAGE_ORIGIN.y,
                globalX,
                globalY,
              },
            );

          const down = tab.press(1);
          const up = tab.release(1);

          expect(tab.reached).toHaveLength(2);
          expect(tab.reached[0]).toBe(down);
          expect(tab.reached[1]).toBe(up);
          expect(tab.sent).not.toHaveBeenCalled();
        },
      );

      it("does nothing with an answer about a press more than 4 s old, and the next one there still gets its own", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        const first = tab.inWindow("mouseDown", UNDER);
        tab.inWindow("mouseUp", UNDER);
        await vi.advanceTimersByTimeAsync(4_100);
        const second = tab.inWindow("mouseDown", UNDER);
        tab.inWindow("mouseUp", UNDER);

        tab.answer(first, null);
        await sending();
        expect(tab.reached).toEqual([]);
        tab.answer(second, tab.registrationId);
        await sending();

        expect(tab.reached).toEqual(clickAt(UNDER, 1));
      });

      it("gives the answer about a press made a second after an unanswered one, at its point, to that press", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        tab.inWindow("mouseDown", UNDER);
        // Let go elsewhere, so that the two clicks can be told apart.
        tab.inWindow("mouseUp", { x: UNDER.x + 30, y: UNDER.y });
        await vi.advanceTimersByTimeAsync(1_000);
        const second = tab.inWindow("mouseDown", UNDER);
        tab.inWindow("mouseUp", UNDER);

        tab.answer(second, tab.registrationId);
        await sending();
        // It waits its turn behind the one still asked about.
        expect(tab.reached).toEqual([]);
        await vi.advanceTimersByTimeAsync(3_000);

        expect(tab.reached).toEqual(clickAt(UNDER, 1));
      });

      it("gives each of two presses at one point its own answer, the first already answered", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        const first = tab.inWindow("mouseDown", UNDER);
        tab.inWindow("mouseUp", UNDER);
        tab.answer(first, null);
        await vi.advanceTimersByTimeAsync(1_000);
        const second = tab.inWindow("mouseDown", UNDER);
        tab.inWindow("mouseUp", UNDER);

        tab.answer(second, tab.registrationId);
        await sending();

        expect(tab.reached).toEqual(clickAt(UNDER, 1));
      });

      it.each([
        { heard: "between the two", firstHeldUp: 0 },
        { heard: "before the first", firstHeldUp: 200 },
      ])(
        "answers the two presses of a double click in turn when main is blocked for 200 ms $heard",
        async ({ firstHeldUp }) => {
          vi.useFakeTimers();
          const tab = await windowTab(1);
          const start = Date.now();
          await vi.advanceTimersByTimeAsync(firstHeldUp);
          const first = tab.inWindow("mouseDown", UNDER);
          tab.inWindow("mouseUp", UNDER);
          await vi.advanceTimersByTimeAsync(200 - firstHeldUp);
          const second = tab.inWindow("mouseDown", UNDER);
          tab.inWindow("mouseUp", UNDER);
          // Made 50 ms apart, whenever main came to hear them.
          tab.madeAt.set(first, start);
          tab.madeAt.set(second, start + 50);

          // The first is the app's and the second the tab's.
          tab.answer(first, null);
          tab.answer(second, tab.registrationId);
          await sending();

          expect(tab.reached).toEqual(clickAt(UNDER, 1));
        },
      );

      it.each([
        { from: 1.25, to: 1 },
        { from: 1, to: 1.25 },
      ])(
        "answers a press when the window's zoom has gone from $from to $to since it was made",
        async ({ from, to }) => {
          vi.useFakeTimers();
          const tab = await windowTab(from);
          const press = tab.inWindow("mouseDown", UNDER);
          tab.inWindow("mouseUp", UNDER);
          tab.harness.setWindowZoom(to);

          tab.answer(press, tab.registrationId);
          await sending();

          expect(tab.reached).toEqual(clickAt(UNDER, 1));
        },
      );

      it("drops a press made before the tab's first layout, with no size to place it by", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        const { viewport, entry } = tab.harness;
        // As before a tab's first layout: a move shows its corner, nothing yet
        // its size.
        viewport.forget(entry);
        const applied = viewport.apply(entry, {
          ...PHONE_INPUT,
          geometry: { width: 390, height: 844, dpr: 2 * tab.enlarged },
        });
        tab.moveOnto(1);

        const press = tab.inWindow("mouseDown", UNDER);
        tab.inWindow("mouseUp", UNDER);
        tab.answer(press, tab.registrationId);
        await applied;
        await tab.settled();

        expect(tab.reached).toEqual([]);
        expect(tab.sent).not.toHaveBeenCalled();
      });

      it("drops a press the window's page reports after the layout was lost, and sends it at no guessed point", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        const { viewport, entry } = tab.harness;
        refuseBoxes(viewport, Number.POSITIVE_INFINITY);
        await expect(
          viewport.apply(entry, {
            ...PHONE_INPUT,
            geometry: { width: 390, height: 800, dpr: 3 },
            revision: 2,
          }),
        ).rejects.toThrow("could not be restored");

        const press = tab.inWindow("mouseDown", UNDER);
        tab.inWindow("mouseUp", UNDER);
        tab.answer(press, tab.registrationId);
        await sending();

        expect(tab.reached).toEqual([]);
        expect(tab.sent).not.toHaveBeenCalled();
      });

      it("sends a release the window's page got at no point of its own when the tab is hidden before it goes out", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        await tab.settled();
        const down = tab.press(1);
        // What the window answers for this change: it no longer draws the tab.
        tab.harness.setDrawnCorner(null);
        const end = await resizing(tab);
        tab.inWindow("mouseUp", UNDER);
        expect(tab.reached).toEqual([down]);

        await end(true);

        expect(tab.reached).toEqual([
          down,
          expect.objectContaining({ type: "mouseUp", x: -1, y: -1 }),
        ]);
      });

      it("sends nothing for a release the window's page got with no press known", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);

        tab.inWindow("mouseUp", UNDER);
        await sending();

        expect(tab.sent).not.toHaveBeenCalled();
        expect(tab.reached).toEqual([]);
        expect(tab.observed).toEqual([]);
      });

      it.each([
        { during: "during a size change", change: true },
        { during: "with no size change", change: false },
      ])(
        "sends nothing when the page is replaced while the press is asked about, $during",
        async ({ change }) => {
          vi.useFakeTimers();
          const tab = await windowTab(1);
          const end = change ? await resizing(tab) : null;
          const press = tab.inWindow("mouseDown", UNDER);
          tab.inWindow("mouseUp", UNDER);

          tab.harness.viewport.noteDocumentReplaced(tab.harness.entry);
          tab.answer(press, tab.registrationId);
          await sending();
          await end?.(true);

          expect(tab.sent).not.toHaveBeenCalled();
          expect(tab.reached).toEqual([]);
          expect(tab.observed).toEqual([]);
        },
      );

      it("gives the press to the tab the window's page names, of two in the window", async () => {
        vi.useFakeTimers();
        const tab = await windowTab(1);
        const { entries, viewport } = tab.harness;
        const webContents = new PhoneDensityWebContents(() => 2, "responsive");
        const made = createEntry(webContents);
        const names = { tabId: "tab-2", registrationId: "registration-2" };
        const second: BrowserViewEntry = {
          ...made,
          guestKey: "guest-2",
          surface: {
            ...requireSurface(made),
            viewTabId: "view-tab-2",
            tileInstanceId: "tile-2",
            pageSessionId: "page-2",
          },
          identity: {
            ...made.identity,
            ...names,
            key: { ...made.identity.key, ...names },
          },
        };
        entries.register(second);
        await viewport.apply(second, { ...PHONE_INPUT, ...names });
        const toSecond = vi.spyOn(webContents, "sendInputEvent");

        const press = tab.inWindow("mouseDown", UNDER);
        tab.inWindow("mouseUp", UNDER);
        tab.answer(press, names.registrationId);
        await sending();

        expect(toSecond.mock.calls.map(([mouse]) => mouse.type)).toEqual([
          "mouseDown",
          "mouseUp",
        ]);
        expect(tab.sent).not.toHaveBeenCalled();
        expect(tab.reached).toEqual([]);
      });
    });

    describe("a release after a change that failed gave the layout up", () => {
      /** A turn of the phone, its answer from the window kept. */
      async function turning(tab: AimedTab, laterLands: boolean) {
        const asked = tab.keepAnswer(laterLands);
        const turned = tab.harness.viewport.apply(tab.harness.entry, {
          ...PHONE_INPUT,
          geometry: { width: 844, height: 390, dpr: PHONE_DENSITY_DPR },
          revision: 2,
        });
        const failed = expect(turned).rejects.toThrow(
          laterLands ? "could not apply its viewport" : "could not be restored",
        );
        const answer = await asked;
        return async (): Promise<void> => {
          answer(false);
          await failed;
          await sending();
        };
      }

      it("sends a release made with no move since at the event's own point", async () => {
        vi.useFakeTimers();
        const tab = await aimedTab(PLAIN);
        const fail = await turning(tab, true);
        tab.press(tab.enlarged);
        await fail();
        expect(tab.reached).toHaveLength(1);

        // The window draws the page elsewhere now, at its own size.
        const release = tab.event("mouseUp", 1);
        tab.deliver({
          ...release,
          globalX: (release.globalX ?? 0) + 30,
          globalY: (release.globalY ?? 0) + 50,
        });
        await sending();

        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[1]).toMatchObject({
          type: "mouseUp",
          x: UNDER.x,
          y: UNDER.y,
        });
      });

      it("sends a release made during the change, and sent after the layout was given up, to the mapped point", async () => {
        vi.useFakeTimers();
        const tab = await aimedTab(PLAIN);
        tab.press(tab.enlarged);
        await sending();
        const fail = await turning(tab, false);
        tab.release(tab.enlarged);
        expect(tab.reached).toHaveLength(1);

        await fail();

        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[1]).toMatchObject({
          type: "mouseUp",
          x: UNDER.x,
          y: UNDER.y,
        });
      });
    });

    describe("after a zoom or a hand-back that the window refuses", () => {
      /** A tab a phone holds without the enlargement, the mouse read on it. */
      async function plainTab() {
        const tab = await aimedTab({ ...PLAIN, moved: false });
        await tab.harness.viewport.apply(tab.harness.entry, {
          ...PHONE_INPUT,
          phoneDensity: false,
          revision: 2,
        });
        await tab.settled();
        return tab;
      }

      /** The person moves onto the tab and clicks, and what was made. */
      async function moveAndClick(tab: AimedTab) {
        tab.moveOnto(1);
        const down = tab.press(1);
        const up = tab.release(1);
        await sending();
        return { down, up };
      }

      it("leaves a later move and click alone when the hand-back fails at 125 % page zoom", async () => {
        vi.useFakeTimers();
        const tab = await plainTab();
        const { viewport, entry } = tab.harness;
        await viewport.setZoom(entry, 1.25);
        await tab.settled();
        refuseBoxes(viewport, Number.POSITIVE_INFINITY);
        await expect(
          viewport.apply(entry, {
            ...PHONE_INPUT,
            phoneDensity: false,
            remoteHolder: false,
            geometry: { width: 800, height: 600, dpr: 2 },
            revision: 3,
          }),
        ).rejects.toThrow("could not be restored");

        const { down, up } = await moveAndClick(tab);

        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(down);
        expect(tab.reached[1]).toBe(up);
        expect(tab.sent).not.toHaveBeenCalled();
      });

      it("leaves a later move and click alone when a page zoom change is refused and the window's box has not changed", async () => {
        vi.useFakeTimers();
        const tab = await plainTab();
        const { viewport, entry, webContents } = tab.harness;
        // The window draws no other box, so the page reads as before.
        vi.spyOn(webContents, "present").mockImplementation(() => undefined);
        refuseBoxes(viewport, 1);
        await expect(viewport.setZoom(entry, 1.25)).rejects.toThrow(
          "could not apply its viewport",
        );

        const { down, up } = await moveAndClick(tab);

        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(down);
        expect(tab.reached[1]).toBe(up);
        expect(tab.sent).not.toHaveBeenCalled();
      });
    });

    describe("over a page embedded from another site", () => {
      /** The embedded page's content, in the tab's own page pixels. */
      const BOX = { x: 150, y: 260, width: 200, height: 200 };
      const INSIDE: Point = UNDER;
      const INSIDE_LATER: Point = { x: UNDER.x + 40, y: UNDER.y + 24 };
      const OUTSIDE: Point = { x: 60, y: 600 };

      type Box = typeof BOX;
      type Side = "frame" | "page";
      type Type = "mouseDown" | "mouseUp";

      const isIn = (box: Box | null, { x, y }: Point): boolean =>
        box !== null &&
        x >= box.x &&
        x < box.x + box.width &&
        y >= box.y &&
        y < box.y + box.height;

      /**
       * A tab with a page from another site in it, as the debugger and the
       * page's scripts see it, and the person's mouse as Chromium hands it on.
       * `enlarged` leaves the page as the phone has it; `plain` has the mouse
       * in use on it, which takes the enlargement off.
       */
      async function embeddedTabIn(
        start: "enlarged" | "plain",
        windowZoom: number,
      ) {
        const tab = await aimedTab({
          ...PLAIN,
          windowZoom,
          moved: start === "plain",
        });
        if (start === "plain") await tab.settled();
        const { viewport, entry, webContents, presentations } = tab.harness;
        /** The scale Chromium places the mouse by: the last the window drew. */
        let drawn = start === "plain" ? 1 : tab.enlarged;
        const report = viewport.reportPresentation.bind(viewport);
        viewport.reportPresentation = (windowId, result) => {
          if (result.applied)
            drawn =
              presentations.find(
                (presentation) => presentation.requestId === result.requestId,
              )?.densityScale ?? 1;
          report(windowId, result);
        };

        let box: Box | null = BOX;
        /** Which page each event set off for, and the scale its point is in. */
        const routes = new Map<
          MouseInputEvent,
          { readonly side: Side; readonly scale: number }
        >();
        tab.sent.mockImplementation((mouse) => {
          routes.set(mouse, { side: "page", scale: drawn });
          tab.deliver(mouse);
        });

        /** Lookups held back until let go: the script's, and the debugger's. */
        let scriptGate: Promise<void> | null = null;
        let hitGate: Promise<unknown> | null = null;
        let dispatchGate: Promise<void> | null = null;
        const hold = (): {
          readonly gate: Promise<void>;
          readonly release: () => void;
        } => {
          const held = Promise.withResolvers<void>();
          return { gate: held.promise, release: () => held.resolve() };
        };
        const script = vi
          .spyOn(webContents, "executeJavaScriptInIsolatedWorld")
          .mockImplementation(async (_worldId, scripts) => {
            const asked = /isFrameAt\((\S+), (\S+)\)/.exec(
              scripts[0]?.code ?? "",
            );
            // A look for closed roots, which this page has none of.
            if (asked === null) return undefined;
            const at = { x: Number(asked[1]), y: Number(asked[2]) };
            const answer = isIn(box, at);
            const gate = scriptGate;
            scriptGate = null;
            await gate;
            return answer;
          });

        /** What the debugger was asked to dispatch. */
        const dispatched: Array<Record<string, unknown>> = [];
        /** How a dispatched event comes by the tab's listener, if it does. */
        const echo = { zoom: 1, isHeard: true, isAnswered: true };
        const fake = webContents.debugger;
        /** The page that answers nothing until it is let go. */
        let silent: {
          readonly page: "main" | "child";
          readonly until: Promise<void>;
        } | null = null;
        const record = fake.sendCommand.bind(fake);
        const quad = (at: Box): number[] => [
          at.x,
          at.y,
          at.x + at.width,
          at.y,
          at.x + at.width,
          at.y + at.height,
          at.x,
          at.y + at.height,
        ];
        const answerTo = (
          method: string,
          params: Record<string, unknown>,
          sessionId: string | undefined,
        ): Promise<unknown> | null => {
          const frameId = sessionId === undefined ? "main" : "child";
          switch (method) {
            case "Page.getLayoutMetrics":
              return Promise.resolve({
                cssVisualViewport: { pageX: 0, pageY: 0, scale: 1 },
              });
            case "DOM.getNodeForLocation": {
              const at = { x: Number(params.x), y: Number(params.y) };
              const isOwner = sessionId === undefined && isIn(box, at);
              const answer = { backendNodeId: isOwner ? 7 : 1, frameId };
              const gate = hitGate;
              hitGate = null;
              return gate === null
                ? Promise.resolve(answer)
                : gate.then(() => answer);
            }
            case "DOM.describeNode":
              return Promise.resolve({
                node:
                  params.backendNodeId === 7
                    ? { nodeName: "IFRAME", frameId: "child" }
                    : { nodeName: "DIV" },
              });
            case "DOM.getBoxModel":
              return box === null
                ? Promise.reject(new Error("No box model"))
                : Promise.resolve({
                    model: {
                      content: quad(box),
                      border: quad(box),
                      width: box.width,
                      height: box.height,
                    },
                  });
            case "Page.getFrameTree":
              return Promise.resolve({
                frameTree: {
                  frame: {
                    id: frameId,
                    url: "https://example.test/",
                    name: "",
                  },
                },
              });
            case "Target.getTargets":
              return Promise.resolve({
                targetInfos:
                  box === null
                    ? []
                    : [
                        {
                          targetId: "child",
                          type: "iframe",
                          url: "https://frame.test/",
                        },
                      ],
              });
            case "Target.attachToTarget":
              return Promise.resolve({ sessionId: "child-session" });
            case "Input.dispatchMouseEvent": {
              dispatched.push({ ...params, sessionId });
              /** The page takes the event: the tab hears it pass. */
              const take = (): Promise<unknown> => {
                if (echo.isHeard) {
                  const mouse: MouseInputEvent = {
                    type:
                      params.type === "mousePressed" ? "mouseDown" : "mouseUp",
                    button: params.button === "right" ? "right" : "left",
                    x: Number(params.x) * echo.zoom,
                    y: Number(params.y) * echo.zoom,
                  };
                  routes.set(mouse, {
                    side: sessionId === undefined ? "page" : "frame",
                    scale: echo.zoom,
                  });
                  tab.deliver(mouse);
                }
                return echo.isAnswered
                  ? Promise.resolve({})
                  : new Promise(() => undefined);
              };
              const gate = dispatchGate;
              dispatchGate = null;
              return gate === null ? take() : gate.then(take);
            }
            default:
              return null;
          }
        };
        fake.sendCommand = (method, params, sessionId) => {
          const recorded = record(method, params, sessionId);
          const answer = (): Promise<unknown> =>
            answerTo(method, params, sessionId) ?? recorded;
          const page = sessionId === undefined ? "main" : "child";
          // A dispatched event is answered as `echo` says, a silent page or not.
          return silent?.page === page && method !== "Input.dispatchMouseEvent"
            ? silent.until.then(answer)
            : answer();
        };

        /** The side whose page got a press that is still down. */
        let captured: Side | null = null;
        /**
         * The person's press or release at `at`, delivered as Chromium hands
         * it to the tab's listener: it finds no embedded page under an
         * enlarged one, and sends a release where the press went.
         */
        const act = (type: Type, at: Point): MouseInputEvent => {
          tab.pointAt(at);
          const side =
            (type === "mouseUp" ? captured : null) ??
            (drawn === 1 && isIn(box, at) ? "frame" : "page");
          const base = tab.event(type, drawn);
          const mouse =
            side === "frame"
              ? { ...base, x: at.x - BOX.x, y: at.y - BOX.y }
              : base;
          routes.set(mouse, { side, scale: side === "frame" ? 1 : drawn });
          const before = tab.reached.length;
          tab.deliver(mouse);
          if (type === "mouseUp") captured = null;
          else if (tab.reached.length > before) captured = side;
          return mouse;
        };

        /**
         * The person's press or release at `at` on an embedded page, given to
         * the tab's own page as Chromium does right after a size change. Its
         * point is as `heardBy` counts it; `clickCount` is Chromium's.
         */
        const stray = (
          type: Type,
          at: Point,
          heardBy: Side,
          clickCount: number,
        ): MouseInputEvent => {
          tab.pointAt(at);
          const base = { ...tab.event(type, drawn), clickCount };
          const mouse =
            heardBy === "frame"
              ? { ...base, x: at.x - BOX.x, y: at.y - BOX.y }
              : base;
          routes.set(mouse, {
            side: heardBy,
            scale: heardBy === "frame" ? 1 : drawn,
          });
          tab.deliver(mouse);
          return mouse;
        };

        /** The press and release events the pages got, in their own pixels. */
        const got = (): string[] =>
          tab.reached.map((mouse) => {
            const route = routes.get(mouse);
            const scale = route?.scale ?? 1;
            return `${route?.side ?? "?"} ${mouse.type} ${Math.round(mouse.x / scale)},${Math.round(mouse.y / scale)}`;
          });

        /** Begins a resize whose answer the window keeps until `end`. */
        const change = async () => {
          const asked = tab.keepAnswer(true);
          const applied = viewport.apply(entry, {
            ...PHONE_INPUT,
            geometry: { width: 390, height: 800, dpr: 3 },
            revision: 2,
          });
          const answer = await asked;
          return async (): Promise<void> => {
            answer(true);
            await applied;
            await tab.settled();
          };
        };

        /** The person's mouse rests off the embedded page, and the scale. */
        const rested = async (): Promise<number> => {
          tab.pointAt(OUTSIDE);
          await vi.advanceTimersByTimeAsync(15_000);
          await tab.settled();
          return viewport.effectiveSurfaceScale(entry);
        };

        return {
          ...tab,
          act,
          stray,
          got,
          change,
          rested,
          dispatched,
          echo,
          script,
          /** The embedded page is taken out of the tab's, or moved. */
          setBox: (next: Box | null): void => {
            const had = box !== null;
            box = next;
            if (had && next === null)
              fake.emitMessage(
                "Target.detachedFromTarget",
                { sessionId: "child-session", targetId: "child" },
                undefined,
              );
          },
          silence: (page: "main" | "child"): (() => void) => {
            const held = hold();
            silent = { page, until: held.gate };
            return held.release;
          },
          holdScript: (): (() => void) => {
            const held = hold();
            scriptGate = held.gate;
            return held.release;
          },
          /** The next event sent to a page is not taken until let go. */
          holdDispatch: (): (() => void) => {
            const held = hold();
            dispatchGate = held.gate;
            return held.release;
          },
          holdHitTest: (): (() => void) => {
            const held = hold();
            hitGate = held.gate;
            return held.release;
          },
        };
      }

      const embeddedTab = (start: "enlarged" | "plain") =>
        embeddedTabIn(start, 1);

      /** What playing a click takes of a tab with an embedded page. */
      interface Embedded {
        readonly act: (type: Type, at: Point) => MouseInputEvent;
        readonly pointAt: (point: Point) => void;
        readonly setBox: (next: Box | null) => void;
        readonly settled: () => Promise<void>;
        readonly change: () => Promise<() => Promise<void>>;
      }

      type Step =
        | { readonly type: Type; readonly at: Point }
        | { readonly type: "move"; readonly at: Point }
        | { readonly type: "removed" };

      /** Where the change begins and ends among `steps`, and no change. */
      function changesAround(
        steps: number,
      ): Array<readonly [number, number] | null> {
        const spans: Array<readonly [number, number] | null> = [null];
        for (let begins = 0; begins <= steps; begins += 1)
          for (let ends = begins; ends <= steps; ends += 1)
            spans.push([begins, ends]);
        return spans;
      }

      async function play(
        tab: Embedded,
        steps: readonly Step[],
        span: readonly [number, number] | null,
      ): Promise<void> {
        let end: (() => Promise<void>) | null = null;
        for (let at = 0; at <= steps.length; at += 1) {
          if (span?.[0] === at) end = await tab.change();
          if (span?.[1] === at) {
            await end?.();
            end = null;
          }
          const step = steps[at];
          if (step === undefined) break;
          if (step.type === "removed") tab.setBox(null);
          else if (step.type === "move") {
            tab.pointAt(step.at);
            // Over an embedded page the tab hears no moves.
          } else tab.act(step.type, step.at);
          if (end === null) await tab.settled();
          else await sending();
        }
      }

      const down = (at: Point): Step => ({ type: "mouseDown", at });
      const up = (at: Point): Step => ({ type: "mouseUp", at });
      /** A point of the tab's page as the embedded page counts it. */
      const inFrame = ({ x, y }: Point): string => `${x - BOX.x},${y - BOX.y}`;
      const onPage = ({ x, y }: Point): string => `${x},${y}`;

      it.each([
        {
          label: "a click on the embedded page",
          steps: [down(INSIDE), up(INSIDE)],
          want: [
            `frame mouseDown ${inFrame(INSIDE)}`,
            `frame mouseUp ${inFrame(INSIDE)}`,
          ],
        },
        {
          label: "a press on the embedded page let go outside it",
          steps: [down(INSIDE), up(OUTSIDE)],
          want: [
            `frame mouseDown ${inFrame(INSIDE)}`,
            `frame mouseUp ${inFrame(OUTSIDE)}`,
          ],
        },
        {
          label: "a press on the tab's own page let go over the embedded one",
          steps: [down(OUTSIDE), up(INSIDE)],
          want: [
            `page mouseDown ${onPage(OUTSIDE)}`,
            `page mouseUp ${onPage(INSIDE)}`,
          ],
        },
        {
          label: "a drag within the embedded page",
          steps: [
            down(INSIDE),
            { type: "move", at: INSIDE_LATER } as const,
            up(INSIDE_LATER),
          ],
          want: [
            `frame mouseDown ${inFrame(INSIDE)}`,
            `frame mouseUp ${inFrame(INSIDE_LATER)}`,
          ],
        },
      ])(
        "hands $label to the page that has it, with a size change at every point",
        async ({ steps, want }) => {
          vi.useFakeTimers();
          const problems: string[] = [];
          for (const start of ["enlarged", "plain"] as const) {
            for (const span of changesAround(steps.length)) {
              const tab = await embeddedTab(start);
              await play(tab, steps, span);
              const got = tab.got();
              if (
                got.join("; ") !== want.join("; ") ||
                tab.observed.includes("dropped press")
              )
                problems.push(
                  `${start}, change ${String(span)}: ${got.join("; ")} [${tab.observed.join(",")}]`,
                );
              vi.clearAllTimers();
            }
          }

          expect(problems).toEqual([]);
        },
      );

      it("passes the release of a press the embedded page got, during a change", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("plain");
        const press = tab.act("mouseDown", INSIDE);
        const end = await tab.change();

        const release = tab.act("mouseUp", INSIDE);

        // Chromium takes it to the page that has the press: it is not held.
        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(press);
        expect(tab.reached[1]).toBe(release);
        await end();
        expect(tab.reached).toHaveLength(2);
        expect(tab.sent).not.toHaveBeenCalled();
        expect(tab.dispatched).toEqual([]);
      });

      it("sends a release outside the embedded page into the session that has the press", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("enlarged");

        tab.act("mouseDown", INSIDE);
        await sending();
        tab.act("mouseUp", OUTSIDE);
        await sending();

        expect(tab.dispatched).toEqual([
          expect.objectContaining({
            type: "mousePressed",
            sessionId: "child-session",
            x: INSIDE.x - BOX.x,
            y: INSIDE.y - BOX.y,
            button: "left",
            buttons: 1,
            clickCount: 1,
          }),
          expect.objectContaining({
            type: "mouseReleased",
            sessionId: "child-session",
            x: OUTSIDE.x - BOX.x,
            y: OUTSIDE.y - BOX.y,
            button: "left",
            buttons: 0,
          }),
        ]);
        expect(tab.sent).not.toHaveBeenCalled();
      });

      it("releases once, to the tab's own page, when the embedded page is removed during a drag, with a size change at every point", async () => {
        vi.useFakeTimers();
        const steps: Step[] = [
          down(INSIDE),
          { type: "removed" },
          up(INSIDE_LATER),
        ];
        const want = [
          `frame mouseDown ${inFrame(INSIDE)}`,
          `page mouseUp ${onPage(INSIDE_LATER)}`,
        ];
        const problems: string[] = [];
        // A press the embedded page got by itself is Chromium's to release.
        for (const span of changesAround(steps.length)) {
          const tab = await embeddedTab("enlarged");
          await play(tab, steps, span);
          // Removed while the change holds the press, the press is the tab's.
          const isGoneFirst = span !== null && span[0] === 0 && span[1] >= 2;
          const expected = isGoneFirst
            ? [`page mouseDown ${onPage(INSIDE)}`, want[1]]
            : want;
          const got = tab.got();
          if (got.join("; ") !== expected.join("; "))
            problems.push(
              `change ${String(span)}: ${got.join("; ")} [${tab.observed.join(",")}]`,
            );
          vi.clearAllTimers();
        }

        expect(problems).toEqual([]);
      });

      it.each([
        { lookup: "the page's script", hold: "holdScript", change: "stays on" },
        { lookup: "the debugger", hold: "holdHitTest", change: "stays on" },
        { lookup: "the page's script", hold: "holdScript", change: "ends" },
        { lookup: "the debugger", hold: "holdHitTest", change: "ends" },
      ] as const)(
        "aims a press again when a change begins while $lookup looks up its point, and $change before the answer",
        async ({ hold, change }) => {
          vi.useFakeTimers();
          const tab = await embeddedTab("enlarged");
          const answer = tab[hold]();
          tab.act("mouseDown", INSIDE);
          await sending();
          const end = await tab.change();
          if (change === "ends") {
            await end();
            expect(tab.dispatched).toEqual([]);
          }

          answer();
          await sending();
          if (change === "stays on") {
            expect(tab.dispatched).toEqual([]);
            await end();
          }

          expect(tab.got()).toEqual([`frame mouseDown ${inFrame(INSIDE)}`]);
          expect(tab.dispatched).toHaveLength(1);
          // Asked again for the layout the page has now.
          expect(pointAsks(tab.script)).toBeGreaterThanOrEqual(2);
          expect(tab.observed).toEqual(["press"]);
        },
      );

      it("sends both of two quick clicks once, in order, when the second is made while the first is going out", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("enlarged");
        const answer = tab.holdScript();

        for (const at of [INSIDE, INSIDE_LATER]) {
          tab.act("mouseDown", at);
          await sending();
          tab.act("mouseUp", at);
        }
        expect(tab.reached).toEqual([]);
        answer();
        await sending();

        expect(tab.got()).toEqual(
          [INSIDE, INSIDE, INSIDE_LATER, INSIDE_LATER].map(
            (at, index) =>
              `frame ${index % 2 === 0 ? "mouseDown" : "mouseUp"} ${inFrame(at)}`,
          ),
        );
        expect(tab.dispatched).toHaveLength(4);
      });

      it("passes an agent's click with the same button while the person's is going out, and sends the person's once", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("enlarged");
        const answer = tab.holdScript();
        tab.act("mouseDown", INSIDE);
        tab.act("mouseUp", INSIDE);
        const agents = (type: Type): MouseInputEvent => ({
          type,
          button: "left",
          x: 40,
          y: 60,
          globalX: 0,
          globalY: 0,
        });
        const press = agents("mouseDown");
        const release = agents("mouseUp");

        tab.deliverAgents(press);
        tab.deliverAgents(release);
        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(press);
        expect(tab.reached[1]).toBe(release);
        answer();
        await sending();

        expect(tab.reached).toHaveLength(4);
        expect(tab.got().slice(2)).toEqual([
          `frame mouseDown ${inFrame(INSIDE)}`,
          `frame mouseUp ${inFrame(INSIDE)}`,
        ]);
        expect(tab.observed).toEqual(["press", "release"]);
      });

      it.each([
        { page: "the tab's own page", at: OUTSIDE },
        { page: "the embedded page", at: INSIDE },
      ])(
        "takes a later identical event for an agent's when the one sent to $page never came back",
        async ({ at }) => {
          vi.useFakeTimers();
          const tab = await embeddedTab("enlarged");
          tab.echo.isHeard = false;
          tab.sent.mockImplementation(() => undefined);
          tab.act("mouseDown", at);
          await sending();
          const sentTo = tab.dispatched[0] ?? tab.sent.mock.calls[0]?.[0];
          const later: MouseInputEvent = {
            type: "mouseDown",
            button: "left",
            x: Number(sentTo?.x),
            y: Number(sentTo?.y),
            globalX: 0,
            globalY: 0,
          };
          const noted = vi.spyOn(tab.harness.viewport, "noteGuestMouse");

          tab.deliver(later);

          expect(tab.reached).toHaveLength(1);
          expect(tab.reached[0]).toBe(later);
          expect(noted.mock.calls.map(([, , sender]) => sender)).toEqual([
            "other",
          ]);
        },
      );

      it("knows its own event in an embedded page at another point than it was sent to, and sends the release on", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("enlarged");
        // A zoom Chromium applies and the host does not know, on a busy page.
        tab.echo.zoom = 1.25;
        tab.echo.isAnswered = false;

        tab.act("mouseDown", INSIDE);
        tab.act("mouseUp", INSIDE);
        await sending();

        // The release did not wait for the busy page to answer the press.
        expect(tab.dispatched.map((event) => event.type)).toEqual([
          "mousePressed",
          "mouseReleased",
        ]);
        expect(tab.observed).toEqual(["press", "release"]);
      });

      it("drops a press whose lookup in the embedded page never answers, sends nothing late, and lets the next click land", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("enlarged");
        const answer = tab.holdHitTest();
        tab.act("mouseDown", INSIDE);
        tab.act("mouseUp", INSIDE);

        await vi.advanceTimersByTimeAsync(4_000);
        expect(tab.observed).toEqual(["dropped press"]);
        tab.act("mouseDown", OUTSIDE);
        tab.act("mouseUp", OUTSIDE);
        await sending();
        answer();
        await sending();

        expect(tab.got()).toEqual([
          `page mouseDown ${onPage(OUTSIDE)}`,
          `page mouseUp ${onPage(OUTSIDE)}`,
        ]);
        expect(tab.dispatched).toEqual([]);
      });

      it("releases on the tab's own page a press that passed there, when a change has moved the embedded page under it", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("plain");
        const press = tab.act("mouseDown", OUTSIDE);
        const end = await tab.change();
        tab.setBox({ x: 20, y: 560, width: 200, height: 200 });
        tab.act("mouseUp", OUTSIDE);

        await end();

        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(press);
        expect(tab.got()[1]).toBe(`page mouseUp ${onPage(OUTSIDE)}`);
        expect(tab.dispatched).toEqual([]);
      });

      it("releases once, off the embedded page, when the page around it never answers at the release", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("enlarged");
        tab.act("mouseDown", INSIDE);
        await sending();
        const answer = tab.silence("main");

        tab.act("mouseUp", INSIDE_LATER);
        await vi.advanceTimersByTimeAsync(4_000);

        const released = [
          expect.objectContaining({ type: "mousePressed" }),
          expect.objectContaining({
            type: "mouseReleased",
            sessionId: "child-session",
            x: -1,
            y: -1,
          }),
        ];
        expect(tab.dispatched).toEqual(released);
        // The read that answers late sends no second release.
        answer();
        await sending();
        expect(tab.dispatched).toEqual(released);
        expect(tab.sent).not.toHaveBeenCalled();
        expect(tab.observed).toEqual(["press", "release"]);
      });

      it("sends no second release when the release went out and only its answer never comes", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("enlarged");
        tab.act("mouseDown", INSIDE);
        await sending();
        tab.echo.isAnswered = false;

        tab.act("mouseUp", INSIDE);
        await sending();
        await vi.advanceTimersByTimeAsync(4_000);

        expect(tab.dispatched.map((event) => event.type)).toEqual([
          "mousePressed",
          "mouseReleased",
        ]);
        expect(tab.sent).not.toHaveBeenCalled();
        expect(tab.observed).toEqual(["press", "release"]);
      });

      it("sends a release to the tab's own page, once, when an embedded page that never answers lies where the press passed", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("plain");
        const press = tab.act("mouseDown", OUTSIDE);
        const end = await tab.change();
        tab.act("mouseUp", OUTSIDE);
        tab.setBox({ x: 20, y: 560, width: 200, height: 200 });
        tab.silence("child");

        await end();
        await vi.advanceTimersByTimeAsync(4_000);

        expect(tab.sent).toHaveBeenCalledTimes(1);
        expect(tab.reached).toHaveLength(2);
        expect(tab.reached[0]).toBe(press);
        expect(tab.got()[1]).toBe(`page mouseUp ${onPage(OUTSIDE)}`);
        expect(tab.dispatched).toEqual([]);
      });

      it("drops a press the debugger cannot take when it is due, and holds no button down", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("enlarged");
        const answer = tab.holdScript();
        tab.act("mouseDown", INSIDE);
        tab.act("mouseUp", INSIDE);
        await sending();
        const fake = tab.harness.webContents.debugger;
        vi.spyOn(fake, "attach").mockImplementation(() => {
          throw new Error("Another debugger is already attached");
        });
        fake.emitDetach("canceled_by_user");

        answer();
        await sending();

        expect(tab.reached).toEqual([]);
        expect(tab.dispatched).toEqual([]);
        expect(tab.observed).toEqual(["dropped press"]);
        // The next click, on the tab's own page, lands.
        tab.act("mouseDown", OUTSIDE);
        tab.act("mouseUp", OUTSIDE);
        await sending();
        expect(tab.got()).toEqual([
          `page mouseDown ${onPage(OUTSIDE)}`,
          `page mouseUp ${onPage(OUTSIDE)}`,
        ]);
      });

      it("lets the button up on the tab's own page when the debugger cannot take the release", async () => {
        vi.useFakeTimers();
        const tab = await embeddedTab("enlarged");
        tab.act("mouseDown", INSIDE);
        await sending();
        const fake = tab.harness.webContents.debugger;
        const attach = vi.spyOn(fake, "attach").mockImplementation(() => {
          throw new Error("Another debugger is already attached");
        });
        fake.emitDetach("canceled_by_user");

        tab.act("mouseUp", INSIDE);
        await sending();
        attach.mockRestore();

        expect(tab.got()).toEqual([
          `frame mouseDown ${inFrame(INSIDE)}`,
          `page mouseUp ${onPage(INSIDE)}`,
        ]);
        // A button still counted as down would keep the enlargement off.
        expect(await tab.rested()).toBeGreaterThan(1);
      });

      describe("a press on the embedded page that the tab's own page got and stopped", () => {
        /** Another point of the embedded page, `dx` to the right of `INSIDE`. */
        const beside = (dx: number): Point => ({
          x: INSIDE.x + dx,
          y: INSIDE.y,
        });

        /** A tab whose page's preload reports a press at `at`. */
        async function reportingTab() {
          const tab = await embeddedTab("plain");
          const reportPress = (
            at: Point,
            button: "left" | "right",
            pressedAt: number,
          ): void =>
            tab.harness.viewport.takeMisroutedPress(tab.harness.entry, {
              button,
              pressedAt,
              ...at,
            });
          return { ...tab, reportPress };
        }

        /** What the embedded page's session is asked to dispatch. */
        const inChild = (
          type: "mousePressed" | "mouseReleased",
          at: Point,
          clickCount: number,
        ) =>
          expect.objectContaining({
            type,
            sessionId: "child-session",
            x: at.x - BOX.x,
            y: at.y - BOX.y,
            button: "left",
            clickCount,
          });

        it.each([
          { delay: 0, spent: true, expected: "deny" },
          { delay: 1100, spent: true, expected: "deny" },
          { delay: 1100, spent: false, expected: "deny" },
          { delay: 100, spent: false, expected: "allow" },
        ])(
          "keeps the original popup allowance on a corrected press ($delay ms, spent $spent)",
          async ({ delay, spent, expected }) => {
            vi.useFakeTimers();
            const tab = await reportingTab();
            tab.stray("mouseDown", INSIDE, "page", 1);
            tab.harness.webContents.emit(
              "input-event",
              {},
              { type: "mouseDown", button: "left" },
            );
            if (spent) expect(tab.tryPopup()).toBe("allow");
            else tab.stray("mouseUp", INSIDE, "page", 1);
            await vi.advanceTimersByTimeAsync(delay);
            tab.reportPress(INSIDE, "left", Date.now() - delay);
            await sending();
            if (spent) {
              tab.stray("mouseUp", INSIDE, "page", 1);
              await sending();
            }
            expect(tab.got()).toEqual([
              `page mouseDown ${onPage(INSIDE)}`,
              ...(spent ? [] : [`page mouseUp ${onPage(INSIDE)}`]),
              `frame mouseDown ${inFrame(INSIDE)}`,
              `frame mouseUp ${inFrame(INSIDE)}`,
            ]);
            expect(tab.tryPopup()).toBe(expected);
            expect(tab.tryPopup()).toBe("deny");
          },
        );

        it("counts a held press once when delivered to the frame", async () => {
          vi.useFakeTimers();
          const tab = await embeddedTab("enlarged");
          const release = tab.holdScript();
          tab.act("mouseDown", INSIDE);
          expect(tab.tryPopup()).toBe("deny");
          release();
          await sending();
          tab.act("mouseUp", INSIDE);
          await sending();
          expect(tab.tryPopup()).toBe("allow");
          expect(tab.tryPopup()).toBe("deny");
        });

        it("sends the embedded page the press and then its release, and the tab's page neither", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();

          tab.stray("mouseDown", INSIDE, "page", 1);
          tab.reportPress(INSIDE, "left", Date.now());
          await sending();
          tab.stray("mouseUp", INSIDE, "page", 1);
          await sending();

          // The tab's page got the press as it came, and its preload stopped it.
          expect(tab.got()).toEqual([
            `page mouseDown ${onPage(INSIDE)}`,
            `frame mouseDown ${inFrame(INSIDE)}`,
            `frame mouseUp ${inFrame(INSIDE)}`,
          ]);
          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE, 1),
            inChild("mouseReleased", INSIDE, 1),
          ]);
          expect(tab.sent).not.toHaveBeenCalled();
          expect(tab.observed).not.toContain("dropped press");
        });

        it.each([
          { heardBy: "page" as const, label: "the tab's page" },
          { heardBy: "frame" as const, label: "the embedded page" },
        ])(
          "makes one click of a press whose release $label heard before the report",
          async ({ heardBy }) => {
            vi.useFakeTimers();
            const tab = await reportingTab();

            tab.stray("mouseDown", INSIDE, "page", 1);
            tab.stray("mouseUp", INSIDE, heardBy, 1);
            tab.reportPress(INSIDE, "left", Date.now());
            await sending();

            expect(tab.got()).toEqual([
              `page mouseDown ${onPage(INSIDE)}`,
              `${heardBy} mouseUp ${heardBy === "page" ? onPage(INSIDE) : inFrame(INSIDE)}`,
              `frame mouseDown ${inFrame(INSIDE)}`,
              `frame mouseUp ${inFrame(INSIDE)}`,
            ]);
            expect(tab.dispatched).toEqual([
              inChild("mousePressed", INSIDE, 1),
              inChild("mouseReleased", INSIDE, 1),
            ]);
            expect(tab.sent).not.toHaveBeenCalled();
          },
        );

        it.each([
          { heard: "between the two", firstHeldUp: 0 },
          { heard: "before the first", firstHeldUp: 200 },
        ])(
          "sends both presses of a double click in turn, each with its count, when main is blocked for 200 ms $heard",
          async ({ firstHeldUp }) => {
            vi.useFakeTimers();
            const tab = await reportingTab();
            const start = Date.now();
            await vi.advanceTimersByTimeAsync(firstHeldUp);
            tab.stray("mouseDown", INSIDE, "page", 1);
            tab.stray("mouseUp", INSIDE, "page", 1);
            await vi.advanceTimersByTimeAsync(200 - firstHeldUp);
            tab.stray("mouseDown", INSIDE, "page", 2);
            tab.stray("mouseUp", INSIDE, "page", 2);

            // Made 50 ms apart; both reports arrive afterwards.
            tab.reportPress(INSIDE, "left", start);
            tab.reportPress(INSIDE, "left", start + 50);
            await sending();

            expect(tab.dispatched).toEqual([
              inChild("mousePressed", INSIDE, 1),
              inChild("mouseReleased", INSIDE, 1),
              inChild("mousePressed", INSIDE, 2),
              inChild("mouseReleased", INSIDE, 2),
            ]);
            expect(tab.sent).not.toHaveBeenCalled();
          },
        );

        it.each([
          { second: "let go", isDown: false },
          { second: "still down", isDown: true },
        ])(
          "drops a press reported after a later one there went straight to the embedded page, the later one $second",
          async ({ isDown }) => {
            vi.useFakeTimers();
            const tab = await reportingTab();
            const firstAt = Date.now();
            tab.stray("mouseDown", INSIDE, "page", 1);
            tab.stray("mouseUp", INSIDE, "page", 1);
            await vi.advanceTimersByTimeAsync(100);
            // Chromium gives this one to the embedded page itself.
            tab.act("mouseDown", INSIDE);
            if (!isDown) tab.act("mouseUp", INSIDE);

            tab.reportPress(INSIDE, "left", firstAt);
            await sending();
            if (isDown) tab.act("mouseUp", INSIDE);
            await sending();

            expect(tab.got()).toEqual([
              `page mouseDown ${onPage(INSIDE)}`,
              `page mouseUp ${onPage(INSIDE)}`,
              `frame mouseDown ${inFrame(INSIDE)}`,
              `frame mouseUp ${inFrame(INSIDE)}`,
            ]);
            expect(tab.dispatched).toEqual([]);
            expect(tab.sent).not.toHaveBeenCalled();
          },
        );

        it("drops a press reported after a later one was held and sent into the embedded page", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();
          const firstAt = Date.now();
          tab.stray("mouseDown", INSIDE, "page", 1);
          tab.stray("mouseUp", INSIDE, "page", 1);
          await vi.advanceTimersByTimeAsync(100);
          // This one waits for a size change, and is aimed from here.
          const end = await tab.change();
          tab.act("mouseDown", INSIDE);
          tab.act("mouseUp", INSIDE);
          await end();
          const second = [
            inChild("mousePressed", INSIDE, 1),
            inChild("mouseReleased", INSIDE, 1),
          ];
          expect(tab.dispatched).toEqual(second);

          tab.reportPress(INSIDE, "left", firstAt);
          await sending();

          expect(tab.dispatched).toEqual(second);
        });

        it("sends two reported presses in turn when the second report comes after the first was sent", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();
          const firstAt = Date.now();
          tab.stray("mouseDown", INSIDE, "page", 1);
          tab.stray("mouseUp", INSIDE, "page", 1);
          await vi.advanceTimersByTimeAsync(100);
          const secondAt = Date.now();
          tab.stray("mouseDown", beside(30), "page", 1);
          tab.stray("mouseUp", beside(30), "page", 1);
          await vi.advanceTimersByTimeAsync(100);

          tab.reportPress(INSIDE, "left", firstAt);
          await sending();
          tab.reportPress(beside(30), "left", secondAt);
          await sending();

          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE, 1),
            inChild("mouseReleased", INSIDE, 1),
            inChild("mousePressed", beside(30), 1),
            inChild("mouseReleased", beside(30), 1),
          ]);
        });

        it("sends the press reported, not an older click at its point that no report was made about", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();
          tab.stray("mouseDown", beside(2), "page", 1);
          tab.stray("mouseUp", beside(2), "page", 1);
          await vi.advanceTimersByTimeAsync(1_000);
          tab.stray("mouseDown", INSIDE, "page", 1);
          tab.stray("mouseUp", INSIDE, "page", 1);

          // Within the slack of both.
          tab.reportPress(beside(1), "left", Date.now());
          await sending();

          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE, 1),
            inChild("mouseReleased", INSIDE, 1),
          ]);
        });

        it.each([
          { early: 20, label: "takes", count: 2 },
          { early: 21, label: "does not take", count: 0 },
        ])(
          "$label a press main heard $early ms before the report's time",
          async ({ early, count }) => {
            vi.useFakeTimers();
            const tab = await reportingTab();
            tab.stray("mouseDown", INSIDE, "page", 1);
            tab.stray("mouseUp", INSIDE, "page", 1);

            tab.reportPress(INSIDE, "left", Date.now() + early);
            await sending();

            expect(tab.dispatched).toHaveLength(count);
          },
        );

        it("does nothing with a report about a press more than 4 s old, and the next one there still gets its own", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();
          const firstAt = Date.now();
          tab.stray("mouseDown", INSIDE, "page", 1);
          tab.stray("mouseUp", INSIDE, "page", 1);
          await vi.advanceTimersByTimeAsync(4_100);
          tab.stray("mouseDown", INSIDE, "page", 1);
          tab.stray("mouseUp", INSIDE, "page", 1);

          tab.reportPress(INSIDE, "left", firstAt);
          await sending();
          expect(tab.dispatched).toEqual([]);
          tab.reportPress(INSIDE, "left", Date.now());
          await sending();

          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE, 1),
            inChild("mouseReleased", INSIDE, 1),
          ]);
        });

        it("finds the press in a window at 80% zoom whose tab's corner is known 2.75 DIP off", async () => {
          vi.useFakeTimers();
          const tab = await embeddedTabIn("enlarged", 0.8);
          const { viewport, entry } = tab.harness;
          // Held by a phone without the enlargement, the tab's page hears the
          // mouse at the window's zoom.
          await viewport.apply(entry, {
            ...PHONE_INPUT,
            phoneDensity: false,
            revision: 2,
          });
          await tab.settled();
          tab.pointAt(OUTSIDE);
          tab.deliver(tab.event("mouseMove", 0.8));
          tab.pointAt(INSIDE);
          // The move that shows main the corner is out by 2.75 DIP.
          const move = tab.event("mouseMove", 0.8);
          tab.deliver({ ...move, x: move.x - 2.75 });

          tab.deliver(tab.event("mouseDown", 0.8));
          tab.deliver(tab.event("mouseUp", 0.8));
          viewport.takeMisroutedPress(entry, {
            button: "left",
            pressedAt: Date.now(),
            ...INSIDE,
          });
          await sending();

          expect(tab.dispatched).toEqual([
            expect.objectContaining({
              type: "mousePressed",
              sessionId: "child-session",
            }),
            expect.objectContaining({
              type: "mouseReleased",
              sessionId: "child-session",
            }),
          ]);
        });

        /** What playing a press that is not to be sent takes of the tab. */
        interface Reporting {
          readonly pointAt: (point: Point) => void;
          readonly event: (type: Type, scale: number) => MouseInputEvent;
          readonly deliverAgents: (mouse: MouseInputEvent) => void;
          readonly stray: (
            type: Type,
            at: Point,
            heardBy: Side,
            clickCount: number,
          ) => MouseInputEvent;
          readonly reportPress: (
            at: Point,
            button: "left" | "right",
            pressedAt: number,
          ) => void;
        }

        it.each([
          {
            label: "an agent's press on the tab's page",
            play: async (tab: Reporting): Promise<void> => {
              tab.pointAt(INSIDE);
              tab.deliverAgents(tab.event("mouseDown", 1));
              tab.deliverAgents(tab.event("mouseUp", 1));
              tab.reportPress(INSIDE, "left", Date.now());
            },
          },
          {
            label: "another point",
            play: async (tab: Reporting): Promise<void> => {
              tab.stray("mouseDown", INSIDE, "page", 1);
              tab.reportPress(beside(10), "left", Date.now());
            },
          },
          {
            label: "another button",
            play: async (tab: Reporting): Promise<void> => {
              tab.stray("mouseDown", INSIDE, "page", 1);
              tab.reportPress(INSIDE, "right", Date.now());
            },
          },
          {
            label: "a press made more than 4 s before",
            play: async (tab: Reporting): Promise<void> => {
              const pressedAt = Date.now();
              tab.stray("mouseDown", INSIDE, "page", 1);
              await vi.advanceTimersByTimeAsync(4_001);
              tab.reportPress(INSIDE, "left", pressedAt);
            },
          },
        ])("sends nothing on a report of $label", async ({ play }) => {
          vi.useFakeTimers();
          const tab = await reportingTab();

          await play(tab);
          await sending();

          expect(tab.sent).not.toHaveBeenCalled();
          expect(tab.dispatched).toEqual([]);
        });

        it("sends nothing on a second report of one press", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();
          tab.stray("mouseDown", INSIDE, "page", 1);
          tab.reportPress(INSIDE, "left", Date.now());
          await sending();

          tab.reportPress(INSIDE, "left", Date.now());
          await sending();
          tab.stray("mouseUp", INSIDE, "page", 1);
          await sending();

          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE, 1),
            inChild("mouseReleased", INSIDE, 1),
          ]);
        });

        it("does nothing on a report for a tab without viewport state, and attaches no debugger", () => {
          const harness = createPhoneDensityViewportHarness({
            initialDisplayScale: 2,
            pageKind: "responsive",
          });
          const attach = vi.spyOn(harness.webContents.debugger, "attach");

          harness.viewport.takeMisroutedPress(harness.entry, {
            button: "left",
            pressedAt: Date.now(),
            ...INSIDE,
          });

          expect(attach).not.toHaveBeenCalled();
          expect(harness.webContents.debugger.attached).toBe(false);
        });

        it("sends an agent's press over the embedded page into that page's session, and nothing on a report about it", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();
          const session = tab.harness.entry.debugSession;
          if (session === null) throw new Error("expected a debug session");
          const lease = session.acquire();
          await lease.ready();

          for (const type of ["mousePressed", "mouseReleased"] as const)
            await session.dispatch(
              { kind: "root" },
              {
                kind: "cdpDispatchMouseEvent",
                type,
                ...INSIDE,
                button: "left",
                clickCount: 1,
                deltaX: null,
                deltaY: null,
              },
            );
          tab.reportPress(INSIDE, "left", Date.now());
          await sending();

          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE, 1),
            inChild("mouseReleased", INSIDE, 1),
          ]);
          expect(tab.sent).not.toHaveBeenCalled();
          lease.release();
        });

        it.each([{ release: "before" }, { release: "after" }])(
          "drops the press and its release, made $release the report, when no embedded page is there any more, and takes the next click",
          async ({ release }) => {
            vi.useFakeTimers();
            const tab = await reportingTab();
            const isEarly = release === "before";

            tab.stray("mouseDown", INSIDE, "page", 1);
            if (isEarly) tab.stray("mouseUp", INSIDE, "page", 1);
            tab.setBox(null);
            tab.reportPress(INSIDE, "left", Date.now());
            await sending();
            if (!isEarly) tab.stray("mouseUp", INSIDE, "page", 1);
            await sending();
            tab.act("mouseDown", OUTSIDE);
            tab.act("mouseUp", OUTSIDE);
            await sending();

            expect(tab.got()).toEqual([
              `page mouseDown ${onPage(INSIDE)}`,
              // One made before the report reached the page as it came.
              ...(isEarly ? [`page mouseUp ${onPage(INSIDE)}`] : []),
              `page mouseDown ${onPage(OUTSIDE)}`,
              `page mouseUp ${onPage(OUTSIDE)}`,
            ]);
            expect(tab.sent).not.toHaveBeenCalled();
            expect(tab.dispatched).toEqual([]);
          },
        );

        it("drops the press and its release when the debugger does not answer within 4 s, and takes the next click", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();
          const answer = tab.silence("main");
          tab.stray("mouseDown", INSIDE, "page", 1);
          tab.reportPress(INSIDE, "left", Date.now());
          tab.stray("mouseUp", INSIDE, "page", 1);

          await vi.advanceTimersByTimeAsync(3_999);
          expect(tab.observed).not.toContain("dropped press");
          await vi.advanceTimersByTimeAsync(1);
          expect(tab.observed).toContain("dropped press");
          answer();
          await sending();
          tab.act("mouseDown", INSIDE);
          tab.act("mouseUp", INSIDE);
          await sending();

          expect(tab.got()).toEqual([
            `page mouseDown ${onPage(INSIDE)}`,
            `frame mouseDown ${inFrame(INSIDE)}`,
            `frame mouseUp ${inFrame(INSIDE)}`,
          ]);
          expect(tab.sent).not.toHaveBeenCalled();
          expect(tab.dispatched).toEqual([]);
        });

        it("sends one press and then one release when the report comes while the release waits for a size change", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();
          tab.stray("mouseDown", INSIDE, "page", 1);
          const end = await tab.change();
          tab.stray("mouseUp", INSIDE, "page", 1);

          tab.reportPress(INSIDE, "left", Date.now());
          await sending();
          expect(tab.dispatched).toEqual([]);
          await end();

          expect(tab.got()).toEqual([
            `page mouseDown ${onPage(INSIDE)}`,
            `frame mouseDown ${inFrame(INSIDE)}`,
            `frame mouseUp ${inFrame(INSIDE)}`,
          ]);
          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE, 1),
            inChild("mouseReleased", INSIDE, 1),
          ]);
          expect(tab.sent).not.toHaveBeenCalled();
        });

        it("sends a reported press and its release before a second click that waits behind the release", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();
          tab.stray("mouseDown", INSIDE, "page", 1);
          const end = await tab.change();
          tab.stray("mouseUp", INSIDE, "page", 1);
          tab.stray("mouseDown", INSIDE, "page", 2);
          tab.stray("mouseUp", INSIDE, "page", 2);

          tab.reportPress(INSIDE, "left", Date.now());
          await sending();
          await end();

          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE, 1),
            inChild("mouseReleased", INSIDE, 1),
            inChild("mousePressed", INSIDE, 2),
            inChild("mouseReleased", INSIDE, 2),
          ]);
        });

        it("sends one press and then one release when the report comes while the release is on its way", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();
          tab.stray("mouseDown", INSIDE, "page", 1);
          const end = await tab.change();
          tab.stray("mouseUp", INSIDE, "page", 1);
          // The page is slow to say what is under the release.
          const answer = tab.holdScript();
          await end();
          expect(tab.sent).not.toHaveBeenCalled();
          expect(tab.dispatched).toEqual([]);

          tab.reportPress(INSIDE, "left", Date.now());
          await sending();
          answer();
          await sending();

          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE, 1),
            inChild("mouseReleased", INSIDE, 1),
          ]);
          expect(tab.sent).not.toHaveBeenCalled();
        });

        it("holds the press while the page changes size, and sends it to the point under the pointer", async () => {
          vi.useFakeTimers();
          const tab = await reportingTab();
          tab.stray("mouseDown", INSIDE, "page", 1);
          // What the window answers for this change: the tab's box has moved.
          tab.harness.setDrawnCorner({ x: 90, y: 40 });
          const end = await tab.change();

          tab.reportPress(INSIDE, "left", Date.now());
          tab.stray("mouseUp", INSIDE, "page", 1);
          await sending();
          expect(tab.dispatched).toEqual([]);
          await end();

          const moved = { x: INSIDE.x + 10, y: INSIDE.y + 10 };
          expect(tab.dispatched).toEqual([
            inChild("mousePressed", moved, 1),
            inChild("mouseReleased", moved, 1),
          ]);
          expect(tab.sent).not.toHaveBeenCalled();
        });

        describe("a report that comes after later events were heard", () => {
          /** A tab whose page's preload reports its presses over the guest's IPC. */
          async function preloadTab() {
            const tab = await reportingTab();
            const report = (at: Point, pressedAt: number): void => {
              tab.harness.webContents.emit(
                "ipc-message",
                { senderFrame: { parent: null } },
                GUEST_FRAME_PRESS_CHANNEL,
                { button: "left", pressedAt, ...at },
              );
            };
            return { ...tab, report };
          }

          /**
           * A click that passed, and a later one that waits for a size change.
           * Main was busy, and hears them all in the same millisecond.
           */
          async function laterClickWaiting() {
            const tab = await preloadTab();
            const firstAt = Date.now();
            tab.stray("mouseDown", INSIDE, "page", 1);
            tab.stray("mouseUp", INSIDE, "page", 1);
            const end = await tab.change();
            tab.stray("mouseDown", beside(30), "page", 1);
            tab.stray("mouseUp", beside(30), "page", 1);
            return { ...tab, firstAt, end };
          }

          const click = (at: Point, clickCount: number) => [
            inChild("mousePressed", at, clickCount),
            inChild("mouseReleased", at, clickCount),
          ];

          it("sends the reported click ahead of the one that waits", async () => {
            vi.useFakeTimers();
            const tab = await laterClickWaiting();

            tab.report(INSIDE, tab.firstAt);
            await tab.end();

            expect(tab.dispatched).toEqual([
              ...click(INSIDE, 1),
              ...click(beside(30), 1),
            ]);
            expect(tab.sent).not.toHaveBeenCalled();
          });

          it("drops the reported click when the later one is already on its way into the embedded page", async () => {
            vi.useFakeTimers();
            const tab = await laterClickWaiting();
            // The page is slow to say what is under the later press.
            const answer = tab.holdScript();
            await tab.end();
            expect(tab.dispatched).toEqual([]);

            tab.report(INSIDE, tab.firstAt);
            answer();
            await sending();

            expect(tab.dispatched).toEqual(click(beside(30), 1));
            expect(tab.sent).not.toHaveBeenCalled();
          });

          it("sends the reported click ahead of a later one when its own release waits too", async () => {
            vi.useFakeTimers();
            const tab = await preloadTab();
            const firstAt = Date.now();
            tab.stray("mouseDown", INSIDE, "page", 1);
            const end = await tab.change();
            tab.stray("mouseUp", INSIDE, "page", 1);
            await vi.advanceTimersByTimeAsync(100);
            tab.stray("mouseDown", beside(30), "page", 1);
            tab.stray("mouseUp", beside(30), "page", 1);

            tab.report(INSIDE, firstAt);
            await end();

            expect(tab.dispatched).toEqual([
              ...click(INSIDE, 1),
              ...click(beside(30), 1),
            ]);
            expect(tab.sent).not.toHaveBeenCalled();
          });

          it("sends a double click in its order when both reports come during one change", async () => {
            vi.useFakeTimers();
            const tab = await preloadTab();
            const firstAt = Date.now();
            tab.stray("mouseDown", INSIDE, "page", 1);
            tab.stray("mouseUp", INSIDE, "page", 1);
            await vi.advanceTimersByTimeAsync(100);
            const secondAt = Date.now();
            tab.stray("mouseDown", INSIDE, "page", 2);
            tab.stray("mouseUp", INSIDE, "page", 2);
            const end = await tab.change();

            tab.report(INSIDE, firstAt);
            tab.report(INSIDE, secondAt);
            await sending();
            expect(tab.dispatched).toEqual([]);
            await end();

            expect(tab.dispatched).toEqual([
              ...click(INSIDE, 1),
              ...click(INSIDE, 2),
            ]);
            expect(tab.sent).not.toHaveBeenCalled();
          });

          it("keeps another button's press between the reported press and its release", async () => {
            vi.useFakeTimers();
            const tab = await preloadTab();
            const right = (type: Type): void => {
              tab.pointAt(beside(30));
              tab.deliver({
                ...tab.event(type, 1),
                button: "right",
                clickCount: 1,
              });
            };
            const rightInChild = (type: "mousePressed" | "mouseReleased") =>
              expect.objectContaining({
                type,
                sessionId: "child-session",
                x: beside(30).x - BOX.x,
                y: beside(30).y - BOX.y,
                button: "right",
                clickCount: 1,
              });
            const firstAt = Date.now();
            tab.stray("mouseDown", INSIDE, "page", 1);
            const end = await tab.change();
            await vi.advanceTimersByTimeAsync(100);
            right("mouseDown");
            await vi.advanceTimersByTimeAsync(100);
            tab.stray("mouseUp", INSIDE, "page", 1);

            tab.report(INSIDE, firstAt);
            await end();
            right("mouseUp");
            await sending();

            expect(tab.dispatched).toEqual([
              inChild("mousePressed", INSIDE, 1),
              rightInChild("mousePressed"),
              inChild("mouseReleased", INSIDE, 1),
              rightInChild("mouseReleased"),
            ]);
            expect(tab.sent).not.toHaveBeenCalled();
          });
        });
      });

      describe("a move heard from the embedded page while it has a press", () => {
        /** What moving the mouse over the embedded page takes of the tab. */
        interface Moving {
          readonly pointAt: (point: Point) => void;
          readonly event: (type: "mouseMove", scale: number) => MouseInputEvent;
          readonly deliver: (mouse: MouseInputEvent) => void;
        }

        /** A move as the tab hears it from the embedded page, from its corner. */
        const moveInFrame = (tab: Moving, at: Point): void => {
          tab.pointAt(at);
          tab.deliver({
            ...tab.event("mouseMove", 1),
            x: at.x - BOX.x,
            y: at.y - BOX.y,
          });
        };

        const inChild = (type: "mousePressed" | "mouseReleased", at: Point) =>
          expect.objectContaining({
            type,
            sessionId: "child-session",
            x: at.x - BOX.x,
            y: at.y - BOX.y,
          });

        it("still maps the release of a press in the embedded page once a failed change gave the layout up", async () => {
          vi.useFakeTimers();
          const tab = await embeddedTab("enlarged");
          tab.act("mouseDown", INSIDE);
          await sending();
          const asked = tab.keepAnswer(true);
          const refused = expect(
            tab.harness.viewport.apply(tab.harness.entry, {
              ...PHONE_INPUT,
              geometry: { width: 390, height: 800, dpr: 3 },
              revision: 2,
            }),
          ).rejects.toThrow("could not apply its viewport");
          (await asked)(false);
          await refused;
          await sending();

          tab.act("mouseUp", INSIDE_LATER);
          await sending();

          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE),
            inChild("mouseReleased", INSIDE_LATER),
          ]);
        });

        it("sends the release of a press held during a size change to the point under the pointer, after a move with the button down", async () => {
          vi.useFakeTimers();
          const tab = await embeddedTab("plain");
          const end = await tab.change();
          tab.act("mouseDown", INSIDE);
          await end();
          expect(tab.dispatched).toEqual([inChild("mousePressed", INSIDE)]);

          moveInFrame(tab, INSIDE_LATER);
          tab.act("mouseUp", INSIDE_LATER);
          await sending();

          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE),
            inChild("mouseReleased", INSIDE_LATER),
          ]);
        });

        it.each([
          { asked: "the page", hold: "holdScript" as const },
          { asked: "the debugger", hold: "holdHitTest" as const },
        ])(
          "sends the release of a held press to the point under the pointer, after a move while $asked is still asked about the press",
          async ({ hold }) => {
            vi.useFakeTimers();
            const tab = await embeddedTab("plain");
            const end = await tab.change();
            tab.act("mouseDown", INSIDE);
            const answer = tab[hold]();
            await end();
            expect(tab.dispatched).toEqual([]);

            moveInFrame(tab, INSIDE_LATER);
            answer();
            await sending();
            tab.act("mouseUp", INSIDE_LATER);
            await sending();

            expect(tab.dispatched).toEqual([
              inChild("mousePressed", INSIDE),
              inChild("mouseReleased", INSIDE_LATER),
            ]);
          },
        );

        it("sends a release that waits behind such a press to the point it was made at, after a move", async () => {
          vi.useFakeTimers();
          const tab = await embeddedTab("plain");
          const end = await tab.change();
          tab.act("mouseDown", INSIDE);
          tab.act("mouseUp", INSIDE);
          // The embedded page is slow to take the press.
          const take = tab.holdDispatch();
          await end();
          expect(tab.dispatched).toEqual([inChild("mousePressed", INSIDE)]);

          moveInFrame(tab, INSIDE_LATER);
          take();
          await sending();

          expect(tab.dispatched).toEqual([
            inChild("mousePressed", INSIDE),
            inChild("mouseReleased", INSIDE),
          ]);
        });
      });
    });

    describe("the corner, as the mouse shows it", () => {
      /** Where an embedded page starts in the tab's. */
      const FRAME: Point = { x: 150, y: 260 };
      const TAB: Point = { x: 0, y: 0 };
      const DRAGGED: Point = { x: 240, y: 340 };
      const ON_PAGE: Point = { x: 60, y: 600 };

      /**
       * The person's event at `at` of the tab's page, as the tab hears it from
       * a process that counts from `origin`.
       */
      const mouseAt = (
        type: "mouseMove" | "mouseDown" | "mouseUp",
        at: Point,
        origin: Point,
      ): MouseInputEvent => ({
        type,
        button: "left",
        x: at.x - origin.x,
        y: at.y - origin.y,
        globalX: CORNER.x + at.x,
        globalY: CORNER.y + at.y,
      });

      /** A page of 390 by 844 drawn at `CORNER`, and what is sent to it. */
      function drawnAim() {
        const sent: AimedMouse[] = [];
        /** Whether what is sent from here goes to an embedded page. */
        const into = { frame: false };
        let gate = Promise.resolve();
        const aim = new BrowserViewMouseAim(
          async (aimed) => {
            const wait = gate;
            sent.push(aimed);
            await wait;
            aimed.onSend(into.frame);
            return true;
          },
          () => undefined,
        );
        aim.noteDrawn(CORNER, 1);
        aim.beginChange({ scale: 1, width: 390, height: 844 }, false);
        aim.endChange(true);
        /** The next send does not go out until let go. */
        const holdNextSend = (): (() => void) => {
          const held = Promise.withResolvers<void>();
          gate = held.promise;
          return () => held.resolve();
        };
        return { aim, sent, into, holdNextSend };
      }

      /** What playing a press takes of the page above. */
      interface Drawn {
        readonly aim: BrowserViewMouseAim;
        readonly into: { frame: boolean };
      }

      it("keeps the corner through a drag in an embedded page, so that a later held press lands where it was made", async () => {
        const { aim, sent } = drawnAim();
        // Both pass as they come: Chromium gave them to the embedded page.
        aim.takeButton(mouseAt("mouseDown", DRAGGED, FRAME), false);
        aim.locate(mouseAt("mouseMove", { x: 270, y: 360 }, FRAME));
        expect(aim.placement()?.corner).toEqual(CORNER);
        aim.takeButton(mouseAt("mouseUp", { x: 270, y: 360 }, FRAME), false);
        expect(sent).toEqual([]);

        // Held, as on an enlarged page.
        aim.takeButton(mouseAt("mouseDown", ON_PAGE, TAB), true);
        await sending();

        expect(sent.map(({ point }) => point)).toEqual([ON_PAGE]);
        expect(sent[0]?.mouse).toMatchObject(ON_PAGE);
      });

      it("keeps the corner while the release is on its way to an embedded page", async () => {
        const { aim, sent, into, holdNextSend } = drawnAim();
        into.frame = true;
        aim.takeButton(mouseAt("mouseDown", DRAGGED, TAB), true);
        await sending();
        const send = holdNextSend();
        aim.takeButton(mouseAt("mouseUp", DRAGGED, FRAME), false);
        await sending();
        expect(sent.map(({ mouse }) => mouse.type)).toEqual([
          "mouseDown",
          "mouseUp",
        ]);

        aim.locate(mouseAt("mouseMove", DRAGGED, FRAME));

        expect(aim.placement()?.corner).toEqual(CORNER);
        send();
        await sending();
      });

      it.each([
        {
          press: "passed as it came",
          play: async ({ aim }: Drawn): Promise<void> => {
            aim.takeButton(mouseAt("mouseDown", DRAGGED, FRAME), false);
            aim.takeButton(mouseAt("mouseUp", DRAGGED, FRAME), false);
          },
        },
        {
          press: "sent from here",
          play: async ({ aim, into }: Drawn): Promise<void> => {
            into.frame = true;
            aim.takeButton(mouseAt("mouseDown", DRAGGED, TAB), true);
            await sending();
            aim.takeButton(mouseAt("mouseUp", DRAGGED, FRAME), false);
            await sending();
          },
        },
      ])(
        "learns the corner from a move again after the release of a press $press",
        async ({ play }) => {
          const drawn = drawnAim();
          await play(drawn);

          // The tab is now 40 to the right.
          drawn.aim.locate({
            ...mouseAt("mouseMove", ON_PAGE, TAB),
            globalX: CORNER.x + ON_PAGE.x + 40,
          });

          expect(drawn.aim.placement()?.corner).toEqual({
            x: CORNER.x + 40,
            y: CORNER.y,
          });
        },
      );
    });
  });
});
