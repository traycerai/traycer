import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserViewportGeometry } from "@traycer/protocol/host/browser/viewport";
import type {
  BrowserViewElectronViewport,
  BrowserViewNativeTabCapability,
} from "@traycer-clients/shared/platform/browser-view";
import type { BrowserAnnotationTheme } from "../../../../ipc-contracts/browser-annotation-types";
import { RunnerHostEvent } from "../../../../ipc-contracts/ipc-channels";
import {
  ANNOTATION_BINDING_NAME,
  callGuestHook,
} from "../../annotation/browser-annotation-overlay-script";
import type { BrowserViewWebContents } from "../../browser-view-port";
import type { BrowserDebugLease } from "../../debug/browser-debug-session";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import { isRecord } from "../../guards";
import {
  requireSurface,
  toTileKey,
  type BrowserViewEntry,
  type BrowserViewSend,
} from "../browser-view-entry";
import { BrowserViewAnnotationHost } from "../browser-view-annotation-host";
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

/** Sends presentations like the real window but never acknowledges one. */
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

class PhoneDensityWebContents extends FakeWebContents {
  zoomFactorCalls: number[] = [];
  private zoom = 1;
  private presentedWidth = 800;
  private presentedHeight = 600;
  private densityMetrics: {
    readonly width: number;
    readonly height: number;
    readonly deviceScaleFactor: number;
    readonly scale: number;
  } | null = null;
  evalExpressions: string[] = [];

  constructor(
    private readonly readDisplayScale: () => number,
    private pageKind: PhoneDensityPageKind,
  ) {
    super();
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

  executeJavaScript(script: string, _userGesture: boolean): Promise<unknown> {
    this.evalExpressions.push(script);
    const metrics = this.densityMetrics;
    if (metrics === null) {
      return Promise.resolve({
        width: this.presentedWidth,
        height: this.presentedHeight,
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

function createPhoneDensityViewportHarness(input: {
  readonly initialDisplayScale: number;
  readonly pageKind: PhoneDensityPageKind;
}): {
  readonly entry: BrowserViewEntry;
  readonly webContents: PhoneDensityWebContents;
  readonly viewport: BrowserViewViewport;
  readonly presentations: PhoneDensityPresentation[];
  readonly setDisplayScale: (scale: number) => void;
  readonly onPresentation: (
    callback: ((presentation: PhoneDensityPresentation) => void) | null,
  ) => void;
  /** Guest draw holds, releases and presentations, in order. */
  readonly events: string[];
} {
  const events: string[] = [];
  let displayScale = input.initialDisplayScale;
  const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
  const debugSessions = new BrowserViewDebugSessions({
    onDetached: () => undefined,
    isOnScreen: () => false,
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
        });
      });
      return true;
    },
    () => false,
    () => false,
    () => ({ release: () => undefined }),
  );
  viewport.configurePhoneDensity({
    ensureDebugSession: (entry) => debugSessions.ensure(entry),
    displayScaleFactor: () => displayScale,
  });
  const entry = createEntry(webContents);
  entries.register(entry);
  return {
    entry,
    webContents,
    viewport,
    presentations,
    setDisplayScale: (scale: number) => {
      displayScale = scale;
    },
    onPresentation: (callback) => {
      presentationCallback = callback;
    },
    events,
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

  it("never clears the density override when the window refuses the smaller box", async () => {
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

    // The rollback sets the phone's metrics again; no clear went before it.
    expect(metricsSent()).not.toContain("Emulation.clearDeviceMetricsOverride");
    expect(
      harness.webContents.debugger.commands.findLast(
        (command) => command.method === "Emulation.setDeviceMetricsOverride",
      )?.params["deviceScaleFactor"],
    ).toBeCloseTo(PHONE_DENSITY_DPR, 6);
    expect(metricsSent().at(-1)).toBe("Emulation.setDeviceMetricsOverride");
    expect(harness.viewport.effectiveSurfaceScale(harness.entry)).toBeCloseTo(
      PHONE_DENSITY_DPR,
      6,
    );
  });
});
