import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserViewportGeometry } from "@traycer/protocol/host/browser/viewport";
import type {
  BrowserViewElectronViewport,
  BrowserViewNativeTabCapability,
} from "@traycer-clients/shared/platform/browser-view";
import { RunnerHostEvent } from "../../../../ipc-contracts/ipc-channels";
import type { BrowserViewWebContents } from "../../browser-view-port";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import type { BrowserViewEntry } from "../browser-view-entry";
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
  let viewport: BrowserViewViewport;
  viewport = new BrowserViewViewport(
    entries,
    annotations,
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
    },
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
} {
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
  const presentedIntents: unknown[] = [];
  const drawingHolds: string[] = [];
  const releases: string[] = [];
  const viewport = new BrowserViewViewport(
    entries,
    annotations,
    (windowId, channel, payload) => {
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
    },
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
  return { entry, viewport, presentedIntents, drawingHolds, releases };
}

/** Acknowledges every presentation, refusing a Fit and applying a fixed size. */
function createFitRefusingViewport(readback: BrowserViewportGeometry): {
  readonly entry: BrowserViewEntry;
  readonly viewport: BrowserViewViewport;
  readonly presentedIntents: unknown[];
} {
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
  const presentedIntents: unknown[] = [];
  let viewport: BrowserViewViewport;
  viewport = new BrowserViewViewport(
    entries,
    annotations,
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
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions,
      send: () => false,
      drawHolds: new BrowserViewDrawHolds(() => false),
    });
    const viewport = new BrowserViewViewport(
      entries,
      annotations,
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
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions: new BrowserViewDebugSessions({
        onDetached: () => undefined,
        isOnScreen: () => false,
      }),
      send: () => false,
      drawHolds: new BrowserViewDrawHolds(() => false),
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
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions: new BrowserViewDebugSessions({
        onDetached: () => undefined,
        isOnScreen: () => false,
      }),
      send: () => false,
      drawHolds: new BrowserViewDrawHolds(() => false),
    });
    const entry = createEntry(
      new ReadbackWebContents(viewportInput().geometry, undefined),
    );
    entries.register(entry);
    const releases: string[] = [];
    const viewport = new BrowserViewViewport(
      entries,
      annotations,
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
    const annotations = new BrowserViewAnnotationHost({
      entries,
      debugSessions: new BrowserViewDebugSessions({
        onDetached: () => undefined,
        isOnScreen: () => false,
      }),
      send: () => false,
      drawHolds: new BrowserViewDrawHolds(() => false),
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
    const webContents = new DelayedLayoutWebContents(
      starting,
      pane,
      2,
      () => presentedIntents.length > 0,
    );
    const setup = createUnacknowledgedViewport(
      starting,
      () => false,
      true,
      webContents,
    );
    presentedIntents = setup.presentedIntents;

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
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(25);
    await expect(applying).resolves.toEqual(pane);
    expect(webContents.postPresentationReads).toBe(2);
    expect(setup.presentedIntents).toEqual([{ mode: "fit" }]);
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
    const { entry, viewport, presentedIntents } = createUnacknowledgedViewport(
      starting,
      () => false,
      true,
      null,
    );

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
  });
});
