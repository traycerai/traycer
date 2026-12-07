import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { log } from "../../app/logger";
import {
  type BrowserCdpCommand,
  BROWSER_DIALOG_MESSAGE_MAX_CHARS,
  BROWSER_DIALOG_URL_MAX_CHARS,
  NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
  NATIVE_POINTER_VIEW_CHANGED_MESSAGE,
  browserSessionsServerFrameSchema,
} from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserCdpResult,
  BrowserSessionsClientFrame,
  BrowserSessionsServerFrame,
  BrowserStorageState,
} from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserViewNativeTabCapability,
  BrowserViewNativeTabStatusChange,
} from "@traycer-clients/shared/platform/browser-view";
import {
  createElectronTabs,
  type BrowserSessionsNativeCapturePort,
  type BrowserSessionsTabPort,
  type ElectronTabsNativeCapture,
  type ElectronTabs,
} from "../browser-sessions-electron-tabs";
import type {
  NativeCaptureSource,
  NativeCaptureSourceSink,
} from "../../browser-view/capture/native-capture-source";
import type { BrowserViewElectronTabCdpDispatch } from "../../browser-view/browser-view-port";
import type {
  BrowserViewNativeDialogEvent,
  BrowserViewNativeTakeover,
} from "../../browser-view/manager/browser-view-native-capture";
import type {
  NativeCaptureStart,
  NativeCaptureStream,
  NativeCaptureStreamHandlers,
} from "../native-capture/native-capture-coordinator";
import { openNativeCaptureStream } from "../native-capture/native-capture-stream";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { NATIVE_CAPTURE_OPEN_METHOD } from "@traycer/protocol/host/browser/native-capture";
import { createTabRecorder } from "./browser-sessions-stream-fixture";

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  describeLogError: (error: unknown) => String(error),
}));

type CreateElectronTabFrame = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "createElectronTab" }
>;
type ReleaseElectronTabFrame = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "releaseElectronTab" }
>;
type CdpRequestFrame = Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "cdpRequest" }
>;

const CREATE: CreateElectronTabFrame = {
  kind: "createElectronTab",
  hasBinaryPayload: false,
  requestId: "request-1",
  sessionId: "session-1",
  tabId: "tab-1",
  requestedUrl: "https://example.com/",
  reason: "agent-open",
  profile: "primary",
  seedStorageState: null,
};

function acceptedFrame(
  registrationId: string,
): Extract<
  BrowserSessionsServerFrame,
  { readonly kind: "electronTabAccepted" }
> {
  return {
    kind: "electronTabAccepted",
    hasBinaryPayload: false,
    requestId: CREATE.requestId,
    sessionId: CREATE.sessionId,
    tabId: CREATE.tabId,
    registrationId,
  };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (cause: unknown) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (cause: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * A tab port that models the guest per (host, session, tab) key the way the
 * browser view manager keeps it: `ensureTab` re-binds the key's live guest,
 * waits for a closing one and then births a fresh registration, and a release
 * marks the guest closing at once and removes it later.
 */
function createGuestStatePort(): {
  readonly port: BrowserSessionsTabPort;
  readonly accepted: BrowserViewNativeTabCapability[];
  readonly liveRegistrations: () => string[];
} {
  interface Guest {
    readonly registrationId: string;
    closing: Promise<void> | null;
  }
  const recorder = createTabRecorder();
  const guests = new Map<string, Guest>();
  const accepted: BrowserViewNativeTabCapability[] = [];
  let births = 0;
  const keyOf = (input: {
    readonly hostId: string;
    readonly sessionId: string;
    readonly tabId: string;
  }): string => `${input.hostId}/${input.sessionId}/${input.tabId}`;
  const startClose = (key: string, guest: Guest): Promise<void> => {
    guest.closing ??= Promise.resolve().then(() => {
      if (guests.get(key) === guest) guests.delete(key);
    });
    return guest.closing;
  };
  const ensure = async (
    input: Parameters<BrowserSessionsTabPort["ensureTab"]>[1],
  ): Promise<BrowserViewNativeTabCapability> => {
    const key = keyOf(input);
    for (;;) {
      const existing = guests.get(key);
      if (existing === undefined) break;
      if (existing.closing === null) {
        return {
          hostId: input.hostId,
          sessionId: input.sessionId,
          tabId: input.tabId,
          registrationId: existing.registrationId,
        };
      }
      await existing.closing;
    }
    births += 1;
    const guest: Guest = { registrationId: `guest-${births}`, closing: null };
    guests.set(key, guest);
    return {
      hostId: input.hostId,
      sessionId: input.sessionId,
      tabId: input.tabId,
      registrationId: guest.registrationId,
    };
  };
  return {
    accepted,
    liveRegistrations: () =>
      [...guests.values()]
        .filter((guest) => guest.closing === null)
        .map((guest) => guest.registrationId),
    port: {
      ...recorder.port,
      ensureTab: (_windowId, input) => ensure(input),
      acceptTab: (input) => {
        accepted.push(input);
        return Promise.resolve();
      },
      releaseTab: async (input) => {
        const key = keyOf(input);
        const guest = guests.get(key);
        if (guest?.registrationId !== input.registrationId) return false;
        await startClose(key, guest);
        return true;
      },
      releaseOrphanTab: async (_windowId, input) => {
        const key = keyOf(input);
        const guest = guests.get(key);
        if (guest === undefined) return null;
        if (
          input.registrationId !== null &&
          guest.registrationId !== input.registrationId
        ) {
          return null;
        }
        await startClose(key, guest);
        return guest.registrationId;
      },
    },
  };
}

const activeElectronTabs = new Set<ElectronTabs>();

interface Harness {
  readonly sent: BrowserSessionsClientFrame[];
  readonly bound: BrowserViewNativeTabCapability[];
  readonly released: BrowserViewNativeTabCapability[];
  readonly electronTabs: ElectronTabs;
}

interface NativeCaptureHarness extends Harness {
  readonly sinks: NativeCaptureSourceSink[];
  readonly starts: NativeCaptureStart[];
  readonly streamHandlers: NativeCaptureStreamHandlers[];
  readonly closes: number[];
  readonly inputResets: BrowserViewNativeTabCapability[];
  readonly openCaptureStream: (index: number | undefined) => void;
  readonly emitDialog: (event: BrowserViewNativeDialogEvent) => void;
  readonly emitTakeover: (event: BrowserViewNativeTakeover) => void;
  /** What the capture source answers for its settled navigation generation. */
  readonly setSettled: (generation: number | null) => void;
  /** What the capture source answers for its newest frame's view. */
  readonly setNewestView: (generation: number | null) => void;
}

function setup(
  tabs: BrowserSessionsTabPort,
  connectionId: () => string | null,
): Harness {
  const sent: BrowserSessionsClientFrame[] = [];
  const bound: BrowserViewNativeTabCapability[] = [];
  const released: BrowserViewNativeTabCapability[] = [];
  const electronTabs = createElectronTabs({
    hostId: "host-1",
    windowId: "window-1",
    remoteRoute: false,
    canAcceptCreate: () => true,
    tabs,
    connectionId,
    sendFrame: (frame) => sent.push(frame),
    onTabBound: (capability) => bound.push(capability),
    onTabReleased: (capability) => released.push(capability),
    onDemandChanged: () => undefined,
    nativeCapture: null,
  });
  activeElectronTabs.add(electronTabs);
  return { sent, bound, released, electronTabs };
}

function setupWithNativeCapture(
  tabs: BrowserSessionsTabPort,
  connectionId: () => string | null,
  available: () => boolean,
  subscribeCaptureStream:
    | ((
        start: NativeCaptureStart,
        handlers: NativeCaptureStreamHandlers,
      ) => NativeCaptureStream)
    | undefined,
): NativeCaptureHarness {
  const sent: BrowserSessionsClientFrame[] = [];
  const bound: BrowserViewNativeTabCapability[] = [];
  const released: BrowserViewNativeTabCapability[] = [];
  const sinks: NativeCaptureSourceSink[] = [];
  const starts: NativeCaptureStart[] = [];
  const streamHandlers: NativeCaptureStreamHandlers[] = [];
  const closes: number[] = [];
  const inputResets: BrowserViewNativeTabCapability[] = [];
  const dialogListeners = new Set<
    (event: BrowserViewNativeDialogEvent) => void
  >();
  const takeoverListeners = new Set<
    (event: BrowserViewNativeTakeover) => void
  >();
  let settled: number | null = 0;
  let newestView: number | null = 0;
  const source: NativeCaptureSource = {
    start: (_params, sink) => {
      sinks.push(sink);
    },
    configure: () => undefined,
    stop: () => undefined,
    settledNavigationGeneration: () => settled,
    newestViewGeneration: () => newestView,
  };
  const port: BrowserSessionsNativeCapturePort = {
    createNativeCaptureSource: () => source,
    onNativeTabDialog: (listener) => {
      dialogListeners.add(listener);
      return () => {
        dialogListeners.delete(listener);
      };
    },
    onNativeTabTakeover: (listener) => {
      takeoverListeners.add(listener);
      return () => {
        takeoverListeners.delete(listener);
      };
    },
    setNativeTabDialogOwner: () => undefined,
    answerNativeTabDialog: () => false,
    resetNativeTabInput: (capability) => inputResets.push(capability),
  };
  const electronTabs = createElectronTabs({
    hostId: "host-1",
    windowId: "window-1",
    remoteRoute: false,
    canAcceptCreate: () => true,
    tabs,
    connectionId,
    sendFrame: (frame) => sent.push(frame),
    onTabBound: (capability) => bound.push(capability),
    onTabReleased: (capability) => released.push(capability),
    onDemandChanged: () => undefined,
    nativeCapture: {
      available,
      port,
      openStream: (start, handlers: NativeCaptureStreamHandlers) => {
        starts.push(start);
        streamHandlers.push(handlers);
        if (subscribeCaptureStream !== undefined) {
          return subscribeCaptureStream(start, handlers);
        }
        return {
          sendFrame: () => undefined,
          sendDrawState: () => undefined,
          close: () => {
            closes.push(start.captureGeneration);
          },
        };
      },
    },
  });
  activeElectronTabs.add(electronTabs);
  return {
    sent,
    bound,
    released,
    electronTabs,
    sinks,
    starts,
    streamHandlers,
    closes,
    inputResets,
    openCaptureStream: (index) => {
      streamHandlers[index ?? streamHandlers.length - 1]?.onOpened();
    },
    emitDialog: (event) => {
      for (const listener of dialogListeners) listener(event);
    },
    emitTakeover: (event) => {
      for (const listener of takeoverListeners) listener(event);
    },
    setSettled: (generation) => {
      settled = generation;
    },
    setNewestView: (generation) => {
      newestView = generation;
    },
  };
}

function provisionedFrames(
  sent: readonly BrowserSessionsClientFrame[],
): readonly BrowserSessionsClientFrame[] {
  return sent.filter((frame) => frame.kind === "electronTabProvisioned");
}

describe("createElectronTabs", () => {
  afterEach(() => {
    for (const tabs of activeElectronTabs) tabs.dispose();
    activeElectronTabs.clear();
  });

  it("declares an available binding, rejects an unaccepted start, and releases an accepted capture on tab release", async () => {
    const recorder = createTabRecorder();
    const h = setupWithNativeCapture(
      recorder.port,
      () => "connection-1",
      () => true,
      undefined,
    );
    h.electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
    const provisioned = h.sent.find(
      (frame) => frame.kind === "electronTabProvisioned",
    );
    expect(provisioned?.kind).toBe("electronTabProvisioned");
    const capability = h.sent.find(
      (frame) => frame.kind === "nativeCaptureBindingCapability",
    );
    expect(capability?.kind).toBe("nativeCaptureBindingCapability");
    expect(
      h.sent.findIndex((frame) => frame.kind === "electronTabProvisioned"),
    ).toBeLessThan(
      h.sent.findIndex(
        (frame) => frame.kind === "nativeCaptureBindingCapability",
      ),
    );

    const startFrame: Extract<
      BrowserSessionsServerFrame,
      { readonly kind: "startNativeCapture" }
    > = {
      kind: "startNativeCapture",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      captureGeneration: 1,
      captureToken: "capture-token-0001",
      format: "jpeg",
      quality: 80,
      maxFramesPerSecond: 30,
      maxWidth: 800,
      maxHeight: 600,
    };
    h.electronTabs.handleFrame(startFrame);
    expect(h.sent.at(-1)).toEqual({
      kind: "nativeCaptureStopped",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      captureGeneration: 1,
      reason: "guest_gone",
    });

    h.electronTabs.handleFrame(acceptedFrame("registration-1"));
    const key: BrowserViewNativeTabCapability = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
    };
    h.emitDialog({
      kind: "opened",
      key,
      dialog: {
        dialogId: "dialog-1",
        type: "prompt",
        message: "m".repeat(BROWSER_DIALOG_MESSAGE_MAX_CHARS + 1),
        defaultPrompt: "d".repeat(BROWSER_DIALOG_MESSAGE_MAX_CHARS + 1),
        url: "https://example.test/".repeat(BROWSER_DIALOG_URL_MAX_CHARS),
      },
    });
    const opened = h.sent.at(-1);
    expect(opened).toMatchObject({
      kind: "electronDialogOpened",
      message: "m".repeat(BROWSER_DIALOG_MESSAGE_MAX_CHARS),
      type: "prompt",
      defaultPrompt: "d".repeat(BROWSER_DIALOG_MESSAGE_MAX_CHARS),
    });
    if (opened?.kind !== "electronDialogOpened")
      throw new Error("expected an opened dialog");
    expect(opened.url).toHaveLength(BROWSER_DIALOG_URL_MAX_CHARS);
    h.emitDialog({
      kind: "closed",
      key,
      dialogId: "dialog-1",
      accepted: true,
      answeredBy: "desktop",
    });
    expect(h.sent.at(-1)).toMatchObject({
      kind: "electronDialogClosed",
      answeredBy: "desktop",
      accepted: true,
    });
    h.emitTakeover({ key, trigger: "pointer" });
    expect(h.sent.some((frame) => frame.kind === "electronTabTakeover")).toBe(
      false,
    );
    h.electronTabs.handleFrame({
      ...startFrame,
      captureGeneration: 2,
      captureToken: "capture-token-0002",
    });
    expect(h.starts).toHaveLength(1);
    expect(h.sinks).toHaveLength(0);
    h.openCaptureStream(undefined);
    expect(h.sinks).toHaveLength(1);
    h.emitTakeover({ key, trigger: "keyboard" });
    expect(h.sent.at(-1)).toEqual({
      kind: "electronTabTakeover",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      trigger: "keyboard",
    });
    h.electronTabs.handleFrame({
      kind: "releaseElectronTab",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
    });
    await vi.waitFor(() =>
      expect(h.sent.at(-1)).toMatchObject({
        kind: "nativeCaptureStopped",
        reason: "guest_gone",
        captureGeneration: 2,
      }),
    );
    expect(h.closes).toEqual([2]);
  });

  it("ignores a resetNativeInput for a stale registration", async () => {
    const recorder = createTabRecorder();
    const h = setupWithNativeCapture(
      recorder.port,
      () => "connection-1",
      () => true,
      undefined,
    );
    h.electronTabs.handleFrame(CREATE);
    await vi.waitFor(() =>
      expect(
        h.sent.some((frame) => frame.kind === "nativeCaptureBindingCapability"),
      ).toBe(true),
    );
    h.electronTabs.handleFrame(acceptedFrame("registration-1"));
    const currentReset = {
      kind: "resetNativeInput",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
    } satisfies BrowserSessionsServerFrame;
    const staleReset = {
      ...currentReset,
      registrationId: "stale-registration",
    } satisfies BrowserSessionsServerFrame;

    h.electronTabs.handleFrame(currentReset);
    h.electronTabs.handleFrame(staleReset);

    expect(h.inputResets).toEqual([
      {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
      },
    ]);
  });

  it("opens each capture generation on a separate socket with its own token", async () => {
    const recorder = createTabRecorder();
    const streamClient = new FakeStreamClient(false);
    const browserSessionsSocket = streamClient.subscribe("browser.sessions", {
      sessionId: "session-1",
    });
    const h = setupWithNativeCapture(
      recorder.port,
      () => "connection-1",
      () => true,
      (start, handlers) =>
        openNativeCaptureStream(streamClient, start, handlers),
    );
    browserSessionsSocket.onServerFrame((envelope) => {
      const parsed = browserSessionsServerFrameSchema.safeParse(envelope);
      if (parsed.success && parsed.data.kind === "startNativeCapture") {
        h.electronTabs.handleFrame(parsed.data);
      }
    });
    h.electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
    h.electronTabs.handleFrame(acceptedFrame("registration-1"));

    const firstStart: Extract<
      BrowserSessionsServerFrame,
      { readonly kind: "startNativeCapture" }
    > = {
      kind: "startNativeCapture",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      captureGeneration: 1,
      captureToken: "capture-token-fixture-0001",
      format: "jpeg",
      quality: 80,
      maxFramesPerSecond: 30,
      maxWidth: 800,
      maxHeight: 600,
    };
    browserSessionsSocket.emit(firstStart, null);

    const secondStart = {
      ...firstStart,
      captureGeneration: 2,
      captureToken: "capture-token-fixture-0002",
    };
    browserSessionsSocket.emit(secondStart, null);

    expect(streamClient.subscribes).toEqual([
      {
        method: "browser.sessions",
        params: { sessionId: "session-1" },
      },
      {
        method: NATIVE_CAPTURE_OPEN_METHOD,
        params: {
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: "registration-1",
          captureGeneration: 1,
          captureToken: "capture-token-fixture-0001",
        },
      },
      {
        method: NATIVE_CAPTURE_OPEN_METHOD,
        params: {
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: "registration-1",
          captureGeneration: 2,
          captureToken: "capture-token-fixture-0002",
        },
      },
    ]);
    expect(streamClient.sessions).toHaveLength(3);
    expect(streamClient.sessions[1]).not.toBe(browserSessionsSocket);
    expect(streamClient.sessions[2]).not.toBe(browserSessionsSocket);
    expect(streamClient.sessions[2]).not.toBe(streamClient.sessions[1]);
  });

  it("reads connectionId at frame-arrival time, not at construction", async () => {
    const recorder = createTabRecorder();
    // Set to the PREVIOUS incarnation at construction and reconnected before
    // the frame arrives: a thunk captured at construction would price the
    // seed against a connection that has acked nothing.
    let connectionId: string | null = "stale-connection";
    const { sent, electronTabs } = setup(recorder.port, () => connectionId);
    connectionId = "connection-1";

    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));

    expect(recorder.ensured).toEqual([
      {
        windowId: "window-1",
        input: {
          hostId: "host-1",
          sessionId: "session-1",
          tabId: "tab-1",
          requestedUrl: "https://example.com/",
          profile: "primary",
          remoteRoute: false,
          seedStorageState: null,
          // The seed is a host->jar write, so main prices it against the
          // stream incarnation that sent it. Read at call time, not
          // captured at construction.
          connectionId: "connection-1",
        },
      },
    ]);
  });

  it("forwards a non-null seed verbatim to ensureTab", async () => {
    const recorder = createTabRecorder();
    const { sent, electronTabs } = setup(recorder.port, () => "connection-1");
    const seed: BrowserStorageState = {
      cookies: [
        {
          name: "session",
          value: "s3cret",
          domain: ".example.com",
          path: "/",
          expires: 4102444800,
          httpOnly: true,
          secure: true,
          sameSite: "Lax",
          partitionKey: null,
        },
      ],
      origins: [],
    };

    electronTabs.handleFrame({ ...CREATE, seedStorageState: seed });
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));

    expect(recorder.ensured[0]?.input.seedStorageState).toBe(seed);
    expect(sent).toHaveLength(1);
  });

  it("ignores a duplicate create with identical content without creating or settling twice", async () => {
    const recorder = createTabRecorder();
    const { sent, electronTabs } = setup(recorder.port, () => "connection-1");

    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    electronTabs.handleFrame({ ...CREATE });
    await Promise.resolve();

    expect(recorder.ensured).toHaveLength(1);
    expect(sent.map((frame) => frame.kind)).toEqual(["electronTabProvisioned"]);
  });

  it("answers identity_violation for a duplicate requestId with different content", async () => {
    const recorder = createTabRecorder();
    const { sent, electronTabs } = setup(recorder.port, () => "connection-1");

    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    electronTabs.handleFrame({
      ...CREATE,
      requestedUrl: "https://example.com/other",
    });
    await Promise.resolve();

    expect(recorder.ensured).toHaveLength(1);
    expect(sent.at(-1)).toEqual({
      kind: "electronTabCreateFailed",
      hasBinaryPayload: false,
      requestId: "request-1",
      sessionId: "session-1",
      tabId: "tab-1",
      code: "identity_violation",
      message:
        "Electron tab identity violation for request request-1, session session-1, tab tab-1.",
    });
  });

  it("answers identity_violation for a second birth on the same tab key when the reason is neither restore nor move", async () => {
    const recorder = createTabRecorder();
    const { sent, electronTabs } = setup(recorder.port, () => "connection-1");

    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    electronTabs.handleFrame({
      ...CREATE,
      requestId: "request-2",
      reason: "agent-open",
    });
    await Promise.resolve();

    expect(recorder.ensured).toHaveLength(1);
    expect(sent.at(-1)).toEqual({
      kind: "electronTabCreateFailed",
      hasBinaryPayload: false,
      requestId: "request-2",
      sessionId: "session-1",
      tabId: "tab-1",
      code: "identity_violation",
      message:
        "Electron tab identity violation for request request-2, session session-1, tab tab-1.",
    });
  });

  it("reauthorizes a retained native tab through an explicit restore birth", async () => {
    const recorder = createTabRecorder();
    const { sent, electronTabs } = setup(recorder.port, () => "connection-1");

    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    electronTabs.handleFrame(acceptedFrame("registration-1"));
    sent.length = 0;

    electronTabs.handleFrame({
      ...CREATE,
      requestId: "request-restore",
      reason: "restore",
    });
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(2));

    expect(provisionedFrames(sent)).toContainEqual(
      expect.objectContaining({
        kind: "electronTabProvisioned",
        requestId: "request-restore",
        tabId: "tab-1",
        registrationId: "registration-2",
      }),
    );
    expect(
      sent.filter((frame) => frame.kind === "electronTabCreateFailed"),
    ).toEqual([]);
  });

  it("accepts a move create for a tab key this window already holds an accepted birth for", async () => {
    const recorder = createTabRecorder();
    const { sent, electronTabs } = setup(recorder.port, () => "connection-1");

    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    electronTabs.handleFrame(acceptedFrame("registration-1"));
    sent.length = 0;

    electronTabs.handleFrame({
      ...CREATE,
      requestId: "request-move",
      reason: "move",
    });
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(2));

    expect(provisionedFrames(sent)).toContainEqual(
      expect.objectContaining({
        kind: "electronTabProvisioned",
        requestId: "request-move",
        tabId: "tab-1",
        registrationId: "registration-2",
      }),
    );
    expect(
      sent.filter((frame) => frame.kind === "electronTabCreateFailed"),
    ).toEqual([]);
  });

  it("retires a transferred guest's birth and fires tabReleased with the old id, so the next create into this window is accepted", async () => {
    const recorder = createTabRecorder();
    const { sent, released, electronTabs } = setup(
      recorder.port,
      () => "connection-1",
    );

    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
    electronTabs.handleFrame(acceptedFrame("registration-1"));

    const releaseCallsBefore = recorder.released.length;
    recorder.emitTransferred({
      key: { hostId: "host-1", sessionId: "session-1", tabId: "tab-1" },
      previousRegistrationId: "registration-1",
      toWindowId: "window-2",
    });

    expect(released).toEqual([
      {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
      },
    ]);
    // A move never sends a release to the port: the guest is still alive
    // under the new window, and this window's job is only to drop what it
    // held, not to close the tab.
    expect(recorder.released).toHaveLength(releaseCallsBefore);
    sent.length = 0;

    // The stale birth is gone, so an ORDINARY create for the same tab key
    // into this window - reason "agent-open", not "restore" or "move" - is
    // accepted rather than answered identity_violation. Before the transfer
    // this exact frame would have been refused (the "neither restore nor
    // move" case above pins that refusal).
    electronTabs.handleFrame({
      ...CREATE,
      requestId: "request-fresh",
      reason: "agent-open",
    });
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(2));
    expect(
      sent.filter((frame) => frame.kind === "electronTabCreateFailed"),
    ).toEqual([]);
  });

  it("does not retire a birth when a transferred event's previousRegistrationId does not match", async () => {
    const recorder = createTabRecorder();
    const { sent, released, electronTabs } = setup(
      recorder.port,
      () => "connection-1",
    );

    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
    electronTabs.handleFrame(acceptedFrame("registration-1"));
    sent.length = 0;

    recorder.emitTransferred({
      key: { hostId: "host-1", sessionId: "session-1", tabId: "tab-1" },
      previousRegistrationId: "registration-does-not-match",
      toWindowId: "window-2",
    });

    expect(released).toEqual([]);

    // The birth is still standing, so a second ordinary create into this
    // window is refused as an identity violation - proof the birth survived.
    electronTabs.handleFrame({
      ...CREATE,
      requestId: "request-2",
      reason: "agent-open",
    });
    await Promise.resolve();
    expect(sent).toEqual([
      {
        kind: "electronTabCreateFailed",
        hasBinaryPayload: false,
        requestId: "request-2",
        sessionId: "session-1",
        tabId: "tab-1",
        code: "identity_violation",
        message:
          "Electron tab identity violation for request request-2, session session-1, tab tab-1.",
      },
    ]);
    expect(released).toEqual([]);
  });

  it("answers identity_violation when the provisioned native key doesn't match the birth", async () => {
    const tabs: BrowserSessionsTabPort = {
      ensureTab: () =>
        Promise.resolve({
          hostId: "host-1",
          sessionId: "session-mismatched",
          tabId: "tab-1",
          registrationId: "registration-1",
        }),
      acceptTab: () => Promise.resolve(),
      releaseTab: () => Promise.resolve(true),
      releaseOrphanTab: () => Promise.resolve(null),
      dispatchElectronTabCdp: () => Promise.reject(new Error("not used")),
      applyElectronTabViewport: () =>
        Promise.resolve({ width: 1, height: 1, dpr: 1 }),
      onNativeTabStatusChange: () => () => undefined,
      onNativeTabTransferred: () => () => undefined,
    };
    const released: BrowserViewNativeTabCapability[] = [];
    const wrapped: BrowserSessionsTabPort = {
      ...tabs,
      releaseTab: (input) => {
        released.push(input);
        return Promise.resolve(true);
      },
    };
    const { sent, electronTabs } = setup(wrapped, () => "connection-1");

    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(released).toHaveLength(1));

    expect(released[0]).toEqual({
      hostId: "host-1",
      sessionId: "session-mismatched",
      tabId: "tab-1",
      registrationId: "registration-1",
    });
    expect(
      sent.filter((frame) => frame.kind === "electronTabProvisioned"),
    ).toEqual([]);
  });

  it("releases only the exact native incarnation and makes replay harmless", async () => {
    const recorder = createTabRecorder();
    const { electronTabs } = setup(recorder.port, () => "connection-1");
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));

    const staleRelease: ReleaseElectronTabFrame = {
      kind: "releaseElectronTab",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-old",
    };
    electronTabs.handleFrame(staleRelease);
    await Promise.resolve();
    expect(recorder.released).toEqual([]);

    const release: ReleaseElectronTabFrame = {
      kind: "releaseElectronTab",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
    };
    electronTabs.handleFrame(release);
    await vi.waitFor(() => expect(recorder.released).toHaveLength(1));
    electronTabs.handleFrame(release);
    await Promise.resolve();

    expect(recorder.released).toEqual([
      {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
      },
    ]);
  });

  it("rolls back a provisioned native guest when its stream disappears before acceptance", async () => {
    const recorder = createTabRecorder();
    const { electronTabs } = setup(recorder.port, () => "connection-1");
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));

    electronTabs.disconnect();

    expect(recorder.released).toEqual([
      {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
      },
    ]);
  });

  it("preserves an accepted native tab when its coordinator is disposed", async () => {
    const recorder = createTabRecorder();
    const { sent, electronTabs } = setup(recorder.port, () => "connection-1");
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    electronTabs.handleFrame(acceptedFrame("registration-1"));

    electronTabs.dispose();

    expect(recorder.released).toEqual([]);
  });

  it("rolls back a native birth that becomes provisioned after its stream closes", async () => {
    const ready = deferred<BrowserViewNativeTabCapability>();
    const released: BrowserViewNativeTabCapability[] = [];
    const tabs: BrowserSessionsTabPort = {
      ensureTab: () => ready.promise,
      acceptTab: () => Promise.resolve(),
      releaseTab: (input) => {
        released.push(input);
        return Promise.resolve(true);
      },
      releaseOrphanTab: () => Promise.resolve(null),
      dispatchElectronTabCdp: () => Promise.reject(new Error("not used")),
      applyElectronTabViewport: () =>
        Promise.resolve({ width: 1, height: 1, dpr: 1 }),
      onNativeTabStatusChange: () => () => undefined,
      onNativeTabTransferred: () => () => undefined,
    };
    const { sent, electronTabs } = setup(tabs, () => "connection-1");
    electronTabs.handleFrame(CREATE);

    electronTabs.dispose();
    ready.resolve({
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
    });

    await vi.waitFor(() => expect(released).toHaveLength(1));
    expect(sent).toEqual([]);
  });

  it("retires a pending birth before disconnect can block its replacement", async () => {
    const first = deferred<BrowserViewNativeTabCapability>();
    let ensureCalls = 0;
    const released: BrowserViewNativeTabCapability[] = [];
    const tabs: BrowserSessionsTabPort = {
      ensureTab: () => {
        ensureCalls += 1;
        if (ensureCalls === 1) return first.promise;
        return Promise.resolve({
          hostId: "host-1",
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: "registration-2",
        });
      },
      acceptTab: () => Promise.resolve(),
      releaseTab: (input) => {
        released.push(input);
        return Promise.resolve(true);
      },
      releaseOrphanTab: () => Promise.resolve(null),
      dispatchElectronTabCdp: () => Promise.reject(new Error("not used")),
      applyElectronTabViewport: () =>
        Promise.resolve({ width: 1, height: 1, dpr: 1 }),
      onNativeTabStatusChange: () => () => undefined,
      onNativeTabTransferred: () => () => undefined,
    };
    const { sent, electronTabs } = setup(tabs, () => "connection-1");

    electronTabs.handleFrame(CREATE);
    electronTabs.disconnect();
    electronTabs.connect();
    electronTabs.handleFrame({
      ...CREATE,
      requestId: "request-restore",
      reason: "restore",
    });

    first.resolve({
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
    });
    await vi.waitFor(() => {
      expect(ensureCalls).toBe(2);
      expect(sent).toContainEqual(
        expect.objectContaining({
          kind: "electronTabProvisioned",
          requestId: "request-restore",
          registrationId: "registration-2",
        }),
      );
      expect(released).toEqual([
        {
          hostId: "host-1",
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: "registration-1",
        },
      ]);
    });
  });

  it("does not report a late native rejection on a closed stream", async () => {
    const ready = deferred<BrowserViewNativeTabCapability>();
    const tabs: BrowserSessionsTabPort = {
      ensureTab: () => ready.promise,
      acceptTab: () => Promise.resolve(),
      releaseTab: () => Promise.resolve(true),
      releaseOrphanTab: () => Promise.resolve(null),
      dispatchElectronTabCdp: () => Promise.reject(new Error("not used")),
      applyElectronTabViewport: () =>
        Promise.resolve({ width: 1, height: 1, dpr: 1 }),
      onNativeTabStatusChange: () => () => undefined,
      onNativeTabTransferred: () => () => undefined,
    };
    const { sent, electronTabs } = setup(tabs, () => "connection-1");
    electronTabs.handleFrame(CREATE);

    electronTabs.dispose();
    ready.reject(new Error("late failure"));
    await Promise.resolve();

    expect(sent).toEqual([]);
  });

  it("calls onTabBound only after acceptance and onTabReleased on exact release", async () => {
    const recorder = createTabRecorder();
    const { bound, released, electronTabs } = setup(
      recorder.port,
      () => "connection-1",
    );
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));

    expect(bound).toEqual([]);
    electronTabs.handleFrame(acceptedFrame("registration-1"));

    const capability: BrowserViewNativeTabCapability = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
    };
    expect(bound).toEqual([capability]);

    electronTabs.handleFrame({
      kind: "releaseElectronTab",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
    });
    await vi.waitFor(() => expect(recorder.released).toHaveLength(1));

    expect(released).toEqual([capability]);
  });

  it("routes Electron CDP by tab identity without requiring acceptance", async () => {
    const dispatched: Array<{
      readonly registrationId: string;
      readonly command: unknown;
    }> = [];
    const tabs: BrowserSessionsTabPort = {
      ensureTab: () =>
        Promise.resolve({
          hostId: "host-1",
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: "registration-1",
        }),
      acceptTab: () => Promise.resolve(),
      releaseTab: () => Promise.resolve(true),
      releaseOrphanTab: () => Promise.resolve(null),
      dispatchElectronTabCdp: (input) => {
        dispatched.push({
          registrationId: input.registrationId,
          command: input.command,
        });
        return Promise.resolve({
          kind: "cdpGetFrameTree",
          ok: true,
          frames: [],
        });
      },
      applyElectronTabViewport: () =>
        Promise.resolve({ width: 1, height: 1, dpr: 1 }),
      onNativeTabStatusChange: () => () => undefined,
      onNativeTabTransferred: () => () => undefined,
    };
    const { sent, electronTabs } = setup(tabs, () => "connection-1");
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    sent.length = 0;

    const cdp: CdpRequestFrame = {
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "cdp-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: { kind: "cdpGetFrameTree" },
    };
    electronTabs.handleFrame(cdp);

    await vi.waitFor(() => {
      expect(dispatched).toEqual([
        {
          registrationId: "registration-1",
          command: { kind: "cdpGetFrameTree" },
        },
      ]);
      expect(sent).toEqual([
        {
          kind: "cdpResult",
          hasBinaryPayload: false,
          requestId: "cdp-1",
          result: { kind: "cdpGetFrameTree", ok: true, frames: [] },
        },
      ]);
    });
  });

  it("reports a mismatched Electron route as tab_not_found, never a tile error", () => {
    const recorder = createTabRecorder();
    const { sent, electronTabs } = setup(recorder.port, () => "connection-1");

    const cdp: CdpRequestFrame = {
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "cdp-missing",
      tabId: "tab-missing",
      registrationId: "registration-missing",
      target: { kind: "root" },
      command: { kind: "cdpGetFrameTree" },
    };
    electronTabs.handleFrame(cdp);

    expect(recorder.cdp).toEqual([]);
    expect(sent).toEqual([
      {
        kind: "cdpResult",
        hasBinaryPayload: false,
        requestId: "cdp-missing",
        result: {
          kind: "cdpGetFrameTree",
          ok: false,
          error: {
            kind: "tab_not_found",
            message: "Electron tab incarnation is not active on this desktop.",
            code: null,
          },
        },
      },
    ]);
  });

  it("lets an aimed pointer, key or text go only while its capture still shows the document and view its frame named, read at the send", async () => {
    const recorder = createTabRecorder();
    const inputs: BrowserViewElectronTabCdpDispatch[] = [];
    const h = setupWithNativeCapture(
      {
        ...recorder.port,
        dispatchElectronTabCdp: (input) => {
          inputs.push(input);
          return Promise.resolve({ kind: "cdpDispatchPointerEvent", ok: true });
        },
      },
      () => "connection-1",
      () => true,
      undefined,
    );
    h.electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
    h.electronTabs.handleFrame(acceptedFrame("registration-1"));
    h.electronTabs.handleFrame({
      kind: "startNativeCapture",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      captureGeneration: 4,
      captureToken: "capture-token-0004",
      format: "jpeg",
      quality: 80,
      maxFramesPerSecond: 30,
      maxWidth: 800,
      maxHeight: 600,
    });
    expect(h.starts).toHaveLength(1);
    h.setSettled(7);
    h.setNewestView(2);
    const pointer = (
      requestId: string,
      frameDocument: {
        captureGeneration: number;
        navigationGeneration: number;
        viewGeneration: number | null;
      } | null,
    ): CdpRequestFrame => ({
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId,
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: {
        kind: "cdpDispatchPointerEvent",
        type: "mousePressed",
        x: 1,
        y: 2,
        button: "left",
        buttons: 1,
        modifiers: 0,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
        frameDocument,
      },
    });
    h.electronTabs.handleFrame(
      pointer("cdp-1", {
        captureGeneration: 4,
        navigationGeneration: 7,
        viewGeneration: null,
      }),
    );
    h.electronTabs.handleFrame(
      pointer("cdp-2", {
        captureGeneration: 3,
        navigationGeneration: 7,
        viewGeneration: null,
      }),
    );
    h.electronTabs.handleFrame(pointer("cdp-3", null));
    h.electronTabs.handleFrame(
      pointer("cdp-4", {
        captureGeneration: 4,
        navigationGeneration: 7,
        viewGeneration: 2,
      }),
    );
    const nativeKey = (
      requestId: string,
      type: "keyDown" | "keyUp",
      frameDocument: {
        captureGeneration: number;
        navigationGeneration: number;
        viewGeneration: number | null;
      } | null,
    ): CdpRequestFrame => ({
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId,
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: {
        kind: "cdpDispatchNativeKeyEvent",
        type,
        key: "a",
        code: "KeyA",
        text: type === "keyDown" ? "a" : null,
        modifiers: 0,
        unmodifiedText: "a",
        windowsVirtualKeyCode: 65,
        location: 0,
        isKeypad: false,
        autoRepeat: false,
        commands: null,
        frameDocument,
      },
    });
    const nativeText = (
      requestId: string,
      frameDocument: {
        captureGeneration: number;
        navigationGeneration: number;
        viewGeneration: number | null;
      } | null,
    ): CdpRequestFrame => ({
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId,
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: { kind: "cdpInsertNativeText", text: "a", frameDocument },
    });
    const currentDocument = {
      captureGeneration: 4,
      navigationGeneration: 7,
      viewGeneration: null,
    };
    h.electronTabs.handleFrame(
      nativeKey("cdp-5", "keyDown", {
        ...currentDocument,
        navigationGeneration: 6,
      }),
    );
    h.electronTabs.handleFrame(
      nativeText("cdp-6", {
        ...currentDocument,
        navigationGeneration: 6,
      }),
    );
    h.electronTabs.handleFrame(nativeKey("cdp-7", "keyUp", null));
    h.electronTabs.handleFrame(nativeText("cdp-8", currentDocument));
    await vi.waitFor(() => expect(inputs).toHaveLength(8));
    const [aimed, earlierCapture, unaimed, aimedAtView] = inputs.map(
      (input) => input.refusal,
    );
    if (
      aimed === undefined ||
      earlierCapture === undefined ||
      unaimed === undefined ||
      aimedAtView === undefined
    ) {
      throw new Error("expected four dispatches");
    }
    expect(aimed()).toBeNull();
    expect(earlierCapture()).toBe(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    expect(unaimed()).toBeNull();
    expect(aimedAtView()).toBeNull();
    const [staleKey, staleText, keyUp, currentText] = inputs
      .slice(4)
      .map((input) => input.refusal);
    expect(staleKey?.()).toBe(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    expect(staleText?.()).toBe(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    expect(keyUp?.()).toBeNull();
    expect(currentText?.()).toBeNull();

    // The page scrolls in place after the request arrived: only a press that
    // named a view is refused, and the send reads it then.
    h.setNewestView(3);
    expect(aimedAtView()).toBe(NATIVE_POINTER_VIEW_CHANGED_MESSAGE);
    expect(aimed()).toBeNull();
    h.setNewestView(null);
    expect(aimedAtView()).toBe(NATIVE_POINTER_VIEW_CHANGED_MESSAGE);
    h.setNewestView(2);
    expect(aimedAtView()).toBeNull();
    // A changed document is named as such, whatever the view.
    h.setSettled(8);
    expect(aimedAtView()).toBe(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    h.setSettled(7);

    // The page moves on after the request arrived: the send reads it then.
    h.setSettled(null);
    expect(aimed()).toBe(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    h.setSettled(8);
    expect(aimed()).toBe(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    h.setSettled(7);
    expect(aimed()).toBeNull();

    h.electronTabs.handleFrame({
      kind: "stopNativeCapture",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      captureGeneration: 4,
    });
    expect(aimed()).toBe(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
    expect(unaimed()).toBeNull();
  });

  it("refuses an aimed pointer event on a desktop that cannot capture", async () => {
    const recorder = createTabRecorder();
    const inputs: BrowserViewElectronTabCdpDispatch[] = [];
    const { sent, electronTabs } = setup(
      {
        ...recorder.port,
        dispatchElectronTabCdp: (input) => {
          inputs.push(input);
          return Promise.resolve({ kind: "cdpDispatchPointerEvent", ok: true });
        },
      },
      () => "connection-1",
    );
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    electronTabs.handleFrame({
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "cdp-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: {
        kind: "cdpDispatchPointerEvent",
        type: "mouseMoved",
        x: 1,
        y: 2,
        button: null,
        buttons: 0,
        modifiers: 0,
        clickCount: null,
        deltaX: null,
        deltaY: null,
        frameDocument: {
          captureGeneration: 1,
          navigationGeneration: 0,
          viewGeneration: null,
        },
      },
    });
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    expect(inputs[0]?.refusal()).toBe(NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE);
  });

  it("drops a CDP result that resolves after the connection generation has moved on", async () => {
    const dispatch = deferred<BrowserCdpResult>();
    const tabs: BrowserSessionsTabPort = {
      ensureTab: () =>
        Promise.resolve({
          hostId: "host-1",
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: "registration-1",
        }),
      acceptTab: () => Promise.resolve(),
      releaseTab: () => Promise.resolve(true),
      releaseOrphanTab: () => Promise.resolve(null),
      dispatchElectronTabCdp: () => dispatch.promise,
      applyElectronTabViewport: () =>
        Promise.resolve({ width: 1, height: 1, dpr: 1 }),
      onNativeTabStatusChange: () => () => undefined,
      onNativeTabTransferred: () => () => undefined,
    };
    const { sent, electronTabs } = setup(tabs, () => "connection-1");
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    electronTabs.handleFrame(acceptedFrame("registration-1"));
    sent.length = 0;

    const cdp: CdpRequestFrame = {
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "cdp-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: { kind: "cdpGetFrameTree" },
    };
    electronTabs.handleFrame(cdp);

    // Bumps the connection generation without retiring the already-accepted
    // birth, so the dispatch in flight now belongs to an obsolete generation.
    electronTabs.disconnect();
    electronTabs.connect();

    dispatch.resolve({ kind: "cdpGetFrameTree", ok: true, frames: [] });
    await Promise.resolve();
    await Promise.resolve();

    expect(sent).toEqual([]);
  });

  it("buffers native status until acceptance, then emits the exact accepted incarnation's status", async () => {
    const recorder = createTabRecorder();
    const { sent, electronTabs } = setup(recorder.port, () => "connection-1");
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));

    recorder.emitStatus({
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      url: "https://example.com/intermediate",
      title: "Intermediate",
      status: "loading",
      reason: null,
      canGoBack: false,
      canGoForward: false,
      zoomPercent: 100,
      navigationAttempt: 0,
      viewed: false,
      userActivated: false,
    });
    recorder.emitStatus({
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      url: "https://example.com/accepted",
      title: "Accepted",
      status: "ready",
      reason: null,
      canGoBack: true,
      canGoForward: false,
      zoomPercent: 100,
      navigationAttempt: 0,
      viewed: true,
      // A replay on accept is not the commit's own report.
      userActivated: true,
    });

    expect(sent.filter((frame) => frame.kind === "electronTabState")).toEqual(
      [],
    );

    electronTabs.handleFrame(acceptedFrame("registration-1"));

    expect(sent.filter((frame) => frame.kind === "electronTabState")).toEqual([
      {
        kind: "electronTabState",
        hasBinaryPayload: false,
        registrationId: "registration-1",
        sessionId: "session-1",
        tabId: "tab-1",
        url: "https://example.com/accepted",
        title: "Accepted",
        status: "ready",
        viewed: true,
        userActivated: false,
      },
    ]);
  });

  it("drops stale native status and forwards the exact accepted incarnation with its userActivated", async () => {
    const recorder = createTabRecorder();
    const { sent, electronTabs } = setup(recorder.port, () => "connection-1");
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    electronTabs.handleFrame(acceptedFrame("registration-1"));
    sent.length = 0;

    const statusFields = {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      url: "https://example.com/next",
      title: "Next",
      status: "ready",
      reason: null,
      canGoBack: true,
      canGoForward: false,
      zoomPercent: 100,
      navigationAttempt: 0,
      viewed: false,
      userActivated: false,
    } as const;
    recorder.emitStatus({
      ...statusFields,
      registrationId: "registration-stale",
    });
    expect(sent).toEqual([]);

    recorder.emitStatus({
      ...statusFields,
      registrationId: "registration-1",
      navigationAttempt: 0,
      viewed: true,
      userActivated: true,
    });
    expect(sent).toEqual([
      expect.objectContaining({
        kind: "electronTabState",
        registrationId: "registration-1",
        viewed: true,
        userActivated: true,
      }),
    ]);
  });
});

describe("releasing a guest the stream holds no birth for", () => {
  afterEach(() => {
    for (const tabs of activeElectronTabs) tabs.dispose();
    activeElectronTabs.clear();
  });

  const release: ReleaseElectronTabFrame = {
    kind: "releaseElectronTab",
    hasBinaryPayload: false,
    sessionId: "session-1",
    tabId: "tab-1",
    registrationId: "registration-9",
  };
  const stale: Extract<
    BrowserSessionsServerFrame,
    { readonly kind: "releaseStaleElectronGuest" }
  > = {
    kind: "releaseStaleElectronGuest",
    hasBinaryPayload: false,
    sessionId: "session-1",
    tabId: "tab-1",
  };

  it("releases the named registration with no birth, and announces it", async () => {
    const recorder = createTabRecorder();
    recorder.orphanAnswer = "registration-9";
    const { released, electronTabs } = setup(
      recorder.port,
      () => "connection-1",
    );
    electronTabs.handleFrame(release);

    expect(recorder.orphanReleases).toEqual([
      {
        windowId: "window-1",
        input: {
          hostId: "host-1",
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: "registration-9",
          connectionId: "connection-1",
        },
      },
    ]);
    await vi.waitFor(() => expect(released).toHaveLength(1));
    expect(released[0]?.registrationId).toBe("registration-9");
  });

  it("announces nothing when the port closed no guest", async () => {
    const recorder = createTabRecorder();
    let answered: Promise<string | null> | null = null;
    const { released, electronTabs } = setup(
      {
        ...recorder.port,
        releaseOrphanTab: (windowId, input) => {
          answered = recorder.port.releaseOrphanTab(windowId, input);
          return answered;
        },
      },
      () => "connection-1",
    );
    electronTabs.handleFrame(release);
    await expect(answered).resolves.toBeNull();

    expect(released).toEqual([]);
  });

  it("releases by key, sparing this connection, on a stale-guest frame with no birth", async () => {
    const recorder = createTabRecorder();
    recorder.orphanAnswer = "registration-3";
    const { released, electronTabs } = setup(
      recorder.port,
      () => "connection-1",
    );
    electronTabs.handleFrame(stale);

    expect(recorder.orphanReleases).toEqual([
      {
        windowId: "window-1",
        input: {
          hostId: "host-1",
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: null,
          connectionId: "connection-1",
        },
      },
    ]);
    await vi.waitFor(() => expect(released).toHaveLength(1));
  });

  it("keeps a guest this connection created when a stale-guest frame follows", async () => {
    const recorder = createTabRecorder();
    const { electronTabs } = setup(recorder.port, () => "connection-1");
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
    electronTabs.handleFrame(stale);

    expect(recorder.orphanReleases).toEqual([]);
    expect(recorder.released).toEqual([]);
  });

  it("births a fresh guest for a create right behind a stale-guest release", async () => {
    const guests = createGuestStatePort();
    const stale1 = await guests.port.ensureTab("window-1", {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestedUrl: "https://example.com/",
      profile: "primary",
      remoteRoute: false,
      seedStorageState: null,
      connectionId: "connection-0",
    });
    const { sent, electronTabs } = setup(guests.port, () => "connection-1");
    electronTabs.handleFrame(stale);
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() =>
      expect(
        sent.some((frame) => frame.kind === "electronTabProvisioned"),
      ).toBe(true),
    );

    const provisioned = sent.filter(
      (frame) => frame.kind === "electronTabProvisioned",
    );
    expect(provisioned).toHaveLength(1);
    expect(provisioned[0]?.registrationId).not.toBe(stale1.registrationId);
    expect(guests.liveRegistrations()).toEqual([
      provisioned[0]?.registrationId,
    ]);
  });

  it("births a fresh guest for a create right behind a released accepted birth", async () => {
    const guests = createGuestStatePort();
    const { sent, electronTabs } = setup(guests.port, () => "connection-1");
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() =>
      expect(
        sent.filter((frame) => frame.kind === "electronTabProvisioned"),
      ).toHaveLength(1),
    );
    const first = sent.find((frame) => frame.kind === "electronTabProvisioned");
    if (first === undefined) throw new Error("no first provisioned frame");
    electronTabs.handleFrame(acceptedFrame(first.registrationId));
    await vi.waitFor(() => expect(guests.accepted).toHaveLength(1));

    electronTabs.handleFrame({
      ...release,
      registrationId: first.registrationId,
    });
    electronTabs.handleFrame({
      ...CREATE,
      requestId: "request-2",
      reason: "restore",
    });
    await vi.waitFor(() =>
      expect(
        sent.filter((frame) => frame.kind === "electronTabProvisioned"),
      ).toHaveLength(2),
    );

    const second = sent
      .filter((frame) => frame.kind === "electronTabProvisioned")
      .at(1);
    expect(second?.requestId).toBe("request-2");
    expect(second?.registrationId).not.toBe(first.registrationId);
    expect(guests.liveRegistrations()).toEqual([second?.registrationId]);
    expect(
      sent.filter((frame) => frame.kind === "electronTabCreateFailed"),
    ).toEqual([]);
  });

  it("holds demand while a released birth's guest is closing", async () => {
    const recorder = createTabRecorder();
    const closing = deferred<boolean>();
    const { electronTabs } = setup(
      { ...recorder.port, releaseTab: () => closing.promise },
      () => "connection-1",
    );
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
    electronTabs.handleFrame(acceptedFrame("registration-1"));
    await vi.waitFor(() => expect(recorder.accepted).toHaveLength(1));

    electronTabs.handleFrame({ ...release, registrationId: "registration-1" });
    expect(electronTabs.hasDemand()).toBe(true);

    closing.resolve(true);
    await vi.waitFor(() => expect(electronTabs.hasDemand()).toBe(false));
  });

  it("holds demand while a stale guest with no birth is closing", async () => {
    const recorder = createTabRecorder();
    const closing = deferred<string | null>();
    const { electronTabs } = setup(
      { ...recorder.port, releaseOrphanTab: () => closing.promise },
      () => "connection-1",
    );

    electronTabs.handleFrame(stale);
    expect(electronTabs.hasDemand()).toBe(true);

    closing.resolve("registration-3");
    await vi.waitFor(() => expect(electronTabs.hasDemand()).toBe(false));
  });

  it("retires a birth from before a reconnect, announcing it once, so a later create for the key is accepted", async () => {
    const recorder = createTabRecorder();
    const { sent, released, electronTabs } = setup(
      recorder.port,
      () => "connection-1",
    );
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
    electronTabs.handleFrame(acceptedFrame("registration-1"));
    await vi.waitFor(() => expect(recorder.accepted).toHaveLength(1));
    electronTabs.disconnect();
    electronTabs.connect();

    electronTabs.handleFrame(stale);
    expect(recorder.orphanReleases).toHaveLength(1);
    expect(recorder.orphanReleases[0]?.input.registrationId).toBeNull();
    // The port closed nothing, so the retired birth's own id is announced.
    await vi.waitFor(() =>
      expect(released.map((key) => key.registrationId)).toEqual([
        "registration-1",
      ]),
    );

    electronTabs.handleFrame({
      ...CREATE,
      requestId: "request-2",
      reason: "agent-open",
    });
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(2));
    expect(
      sent.filter((frame) => frame.kind === "electronTabCreateFailed"),
    ).toEqual([]);
  });
});

describe("remote route placement, seed stripping, and home-computer ownership", () => {
  it("forwards remoteRoute and strips seedStorageState when profile is isolated", async () => {
    const recorder = createTabRecorder();
    const sent: BrowserSessionsClientFrame[] = [];
    const electronTabs = createElectronTabs({
      hostId: "remote-host-1",
      windowId: "window-1",
      remoteRoute: true,
      canAcceptCreate: () => true,
      tabs: recorder.port,
      connectionId: () => "connection-1",
      sendFrame: (frame) => sent.push(frame),
      onTabBound: () => undefined,
      onTabReleased: () => undefined,
      onDemandChanged: () => undefined,
      nativeCapture: null,
    });
    activeElectronTabs.add(electronTabs);

    const seedState = {
      cookies: [
        {
          name: "sid",
          value: "secret",
          domain: ".example.com",
          path: "/",
          expires: -1,
          httpOnly: true,
          secure: true,
          sameSite: "Lax" as const,
          partitionKey: null,
        },
      ],
      origins: [],
    };

    electronTabs.handleFrame({
      ...CREATE,
      requestId: "req-primary",
      sessionId: "sess-primary",
      tabId: "tab-primary",
      profile: "primary",
      seedStorageState: seedState,
    });
    electronTabs.handleFrame({
      ...CREATE,
      requestId: "req-isolated",
      sessionId: "sess-isolated",
      tabId: "tab-isolated",
      profile: "isolated",
      seedStorageState: seedState,
    });

    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(2));
    expect(recorder.ensured[0]?.input).toMatchObject({
      hostId: "remote-host-1",
      profile: "primary",
      remoteRoute: true,
      seedStorageState: seedState,
    });
    expect(recorder.ensured[1]?.input).toMatchObject({
      hostId: "remote-host-1",
      profile: "isolated",
      remoteRoute: true,
      seedStorageState: null,
    });
  });

  it("refuses createElectronTab with native_unavailable when unaccepted", async () => {
    const recorder = createTabRecorder();
    const sent: BrowserSessionsClientFrame[] = [];
    const electronTabs = createElectronTabs({
      hostId: "remote-host-1",
      windowId: "window-1",
      remoteRoute: true,
      canAcceptCreate: () => false,
      tabs: recorder.port,
      connectionId: () => "connection-1",
      sendFrame: (frame) => sent.push(frame),
      onTabBound: () => undefined,
      onTabReleased: () => undefined,
      onDemandChanged: () => undefined,
      nativeCapture: null,
    });
    activeElectronTabs.add(electronTabs);

    electronTabs.handleFrame(CREATE);

    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      kind: "electronTabCreateFailed",
      requestId: CREATE.requestId,
      code: "native_unavailable",
    });
    expect(recorder.ensured).toHaveLength(0);
  });

  it("never honors CDP or viewport commands on a connection other than the tab's home computer", async () => {
    const recorder = createTabRecorder();
    const applyViewportSpy = vi.fn(recorder.port.applyElectronTabViewport);
    const tabs: BrowserSessionsTabPort = {
      ...recorder.port,
      applyElectronTabViewport: applyViewportSpy,
    };
    const homeSent: BrowserSessionsClientFrame[] = [];
    const otherSent: BrowserSessionsClientFrame[] = [];
    const homeTabs = createElectronTabs({
      hostId: "remote-host-a",
      windowId: "window-1",
      remoteRoute: true,
      canAcceptCreate: () => true,
      tabs,
      connectionId: () => "conn-a",
      sendFrame: (frame) => homeSent.push(frame),
      onTabBound: () => undefined,
      onTabReleased: () => undefined,
      onDemandChanged: () => undefined,
      nativeCapture: null,
    });
    const otherTabs = createElectronTabs({
      hostId: "remote-host-b",
      windowId: "window-1",
      remoteRoute: true,
      canAcceptCreate: () => true,
      tabs,
      connectionId: () => "conn-b",
      sendFrame: (frame) => otherSent.push(frame),
      onTabBound: () => undefined,
      onTabReleased: () => undefined,
      onDemandChanged: () => undefined,
      nativeCapture: null,
    });
    activeElectronTabs.add(homeTabs);
    activeElectronTabs.add(otherTabs);

    homeTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
    homeTabs.handleFrame(acceptedFrame("registration-1"));
    await vi.waitFor(() => expect(recorder.accepted).toHaveLength(1));

    otherTabs.handleFrame({
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "cdp-foreign",
      tabId: CREATE.tabId,
      registrationId: "registration-1",
      target: { kind: "root" },
      command: { kind: "cdpGetFrameTree" },
    });
    otherTabs.handleFrame({
      kind: "electronViewportRequest",
      hasBinaryPayload: false,
      requestId: "vp-foreign",
      sessionId: CREATE.sessionId,
      tabId: CREATE.tabId,
      registrationId: "registration-1",
      revision: 1,
      intent: { mode: "fit" },
      geometry: {
        width: 800,
        height: 600,
        dpr: 1,
      },
    });

    await vi.waitFor(() => expect(otherSent).toHaveLength(2));
    expect(otherSent[0]).toMatchObject({
      kind: "cdpResult",
      requestId: "cdp-foreign",
      result: { ok: false, error: { kind: "tab_not_found" } },
    });
    expect(otherSent[1]).toMatchObject({
      kind: "electronViewportResult",
      requestId: "vp-foreign",
      result: { ok: false },
    });
    expect(recorder.cdp).toHaveLength(0);
    expect(applyViewportSpy).not.toHaveBeenCalled();
  });
});

const CURATED_CDP_COMMANDS_BY_KIND: Record<
  BrowserCdpCommand["kind"],
  BrowserCdpCommand
> = {
  cdpNavigate: { kind: "cdpNavigate", url: "https://example.test/" },
  cdpCaptureScreenshot: {
    kind: "cdpCaptureScreenshot",
    format: "png",
    quality: null,
  },
  cdpGetFrameTree: { kind: "cdpGetFrameTree" },
  cdpCreateIsolatedWorld: {
    kind: "cdpCreateIsolatedWorld",
    frameId: "frame-1",
    worldName: "isolated",
    grantUniversalAccess: false,
  },
  cdpEvaluate: {
    kind: "cdpEvaluate",
    expression: "1 + 1",
    awaitPromise: false,
    returnByValue: true,
    contextId: null,
  },
  cdpCallFunctionOn: {
    kind: "cdpCallFunctionOn",
    target: { kind: "context", executionContextId: 1 },
    functionDeclaration: "() => 1",
    arguments: null,
    returnByValue: true,
  },
  cdpReleaseObject: { kind: "cdpReleaseObject", objectId: "obj-1" },
  cdpDispatchMouseEvent: {
    kind: "cdpDispatchMouseEvent",
    type: "mousePressed",
    x: 10,
    y: 20,
    button: "left",
    clickCount: 1,
    deltaX: null,
    deltaY: null,
  },
  cdpInsertText: { kind: "cdpInsertText", text: "hello" },
  cdpDispatchKeyEvent: {
    kind: "cdpDispatchKeyEvent",
    type: "keyDown",
    key: "a",
    code: "KeyA",
    text: "a",
    modifiers: null,
    unmodifiedText: null,
    windowsVirtualKeyCode: null,
    location: null,
    isKeypad: null,
    autoRepeat: null,
    commands: null,
  },
  cdpSetDeviceMetricsOverride: {
    kind: "cdpSetDeviceMetricsOverride",
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  },
  cdpDescribeNode: {
    kind: "cdpDescribeNode",
    objectId: "obj-1",
    depth: 1,
    pierce: false,
  },
  cdpDispatchPointerEvent: {
    kind: "cdpDispatchPointerEvent",
    type: "mousePressed",
    x: 10,
    y: 20,
    button: "left",
    buttons: 1,
    modifiers: 0,
    clickCount: 1,
    deltaX: null,
    deltaY: null,
    frameDocument: null,
  },
  cdpDispatchNativeKeyEvent: {
    kind: "cdpDispatchNativeKeyEvent",
    type: "keyDown",
    key: "a",
    code: "KeyA",
    text: "a",
    modifiers: null,
    unmodifiedText: null,
    windowsVirtualKeyCode: null,
    location: null,
    isKeypad: null,
    autoRepeat: null,
    commands: null,
    frameDocument: null,
  },
  cdpInsertNativeText: {
    kind: "cdpInsertNativeText",
    text: "hello",
    frameDocument: null,
  },
  cdpGetNavigationHistory: { kind: "cdpGetNavigationHistory" },
  cdpNavigateToHistoryEntry: {
    kind: "cdpNavigateToHistoryEntry",
    entryId: 1,
  },
  cdpReload: { kind: "cdpReload", ignoreCache: false },
};

const ALL_CURATED_CDP_COMMANDS: readonly BrowserCdpCommand[] = Object.values(
  CURATED_CDP_COMMANDS_BY_KIND,
);

describe("createElectronTabs jar-free demand, seed, lifecycle, and command gating", () => {
  beforeEach(() => {
    vi.mocked(log.warn).mockClear();
  });

  it("refuses unrequested createElectronTab, settled demands, and wrong (sessionId, tabId), logging once", async () => {
    const recorder = createTabRecorder();
    const sent: BrowserSessionsClientFrame[] = [];
    const tabs = createElectronTabs({
      hostId: "host-sandbox",
      windowId: "window-1",
      remoteRoute: true,
      requireDemandForCreate: true,
      allowCommands: false,
      ignoreSeed: true,
      canAcceptCreate: () => true,
      tabs: recorder.port,
      connectionId: () => "conn-1",
      sendFrame: (frame) => sent.push(frame),
      onTabBound: () => undefined,
      onTabReleased: () => undefined,
      onDemandChanged: () => undefined,
      nativeCapture: null,
    });
    activeElectronTabs.add(tabs);

    tabs.handleFrame(CREATE);
    tabs.handleFrame({ ...CREATE, requestId: "request-2" });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]).toMatchObject({
      kind: "electronTabCreateFailed",
      requestId: CREATE.requestId,
      code: "native_unavailable",
    });
    expect(sent[1]).toMatchObject({
      kind: "electronTabCreateFailed",
      requestId: "request-2",
      code: "native_unavailable",
    });
    expect(recorder.ensured).toHaveLength(0);
    expect(log.warn).toHaveBeenCalledTimes(1);

    tabs.noteWindowDemand({
      requestId: "demand-settled",
      sessionId: CREATE.sessionId,
      tabId: CREATE.tabId,
    });
    tabs.settleWindowDemand("demand-settled");
    tabs.handleFrame({ ...CREATE, requestId: "request-3" });
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2]).toMatchObject({
      kind: "electronTabCreateFailed",
      requestId: "request-3",
      code: "native_unavailable",
    });

    tabs.noteWindowDemand({
      requestId: "demand-other",
      sessionId: "other-session",
      tabId: "other-tab",
    });
    tabs.handleFrame({ ...CREATE, requestId: "request-4" });
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    expect(sent[3]).toMatchObject({
      kind: "electronTabCreateFailed",
      requestId: "request-4",
      code: "native_unavailable",
    });
    expect(recorder.ensured).toHaveLength(0);

    tabs.noteWindowDemand({
      requestId: "demand-match",
      sessionId: CREATE.sessionId,
      tabId: CREATE.tabId,
    });
    const seed: BrowserStorageState = {
      cookies: [
        {
          name: "sid",
          value: "secret",
          domain: ".example.com",
          path: "/",
          expires: 4102444800,
          httpOnly: true,
          secure: true,
          sameSite: "Lax",
          partitionKey: null,
        },
      ],
      origins: [],
    };
    tabs.handleFrame({
      ...CREATE,
      requestId: "request-5",
      seedStorageState: seed,
    });
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
    expect(recorder.ensured[0]?.input.seedStorageState).toBeNull();

    tabs.handleFrame({
      ...CREATE,
      requestId: "request-6",
      tabId: "tab-extra",
    });
    await vi.waitFor(() =>
      expect(
        sent.some(
          (f) =>
            f.kind === "electronTabCreateFailed" &&
            f.requestId === "request-6",
        ),
      ).toBe(true),
    );
    expect(recorder.ensured).toHaveLength(1);
  });

  it("refuses lifecycle and viewport frames for un-demanded tabs when requireDemandForCreate is true", async () => {
    const recorder = createTabRecorder();
    const applyViewportSpy = vi.fn(recorder.port.applyElectronTabViewport);
    const tabsPort: BrowserSessionsTabPort = {
      ...recorder.port,
      applyElectronTabViewport: applyViewportSpy,
    };
    const sent: BrowserSessionsClientFrame[] = [];
    const tabs = createElectronTabs({
      hostId: "host-team",
      windowId: "window-1",
      remoteRoute: true,
      requireDemandForCreate: true,
      allowCommands: false,
      ignoreSeed: true,
      canAcceptCreate: () => true,
      tabs: tabsPort,
      connectionId: () => "conn-1",
      sendFrame: (frame) => sent.push(frame),
      onTabBound: () => undefined,
      onTabReleased: () => undefined,
      onDemandChanged: () => undefined,
      nativeCapture: null,
    });
    activeElectronTabs.add(tabs);

    tabs.handleFrame(acceptedFrame("reg-unknown"));
    tabs.handleFrame(acceptedFrame("reg-unknown"));
    tabs.handleFrame({
      kind: "releaseElectronTab",
      hasBinaryPayload: false,
      sessionId: CREATE.sessionId,
      tabId: CREATE.tabId,
      registrationId: "reg-unknown",
    });
    tabs.handleFrame({
      kind: "releaseStaleElectronGuest",
      hasBinaryPayload: false,
      sessionId: CREATE.sessionId,
      tabId: CREATE.tabId,
    });
    tabs.handleFrame({
      kind: "electronViewportRequest",
      hasBinaryPayload: false,
      requestId: "vp-unknown",
      sessionId: CREATE.sessionId,
      tabId: CREATE.tabId,
      registrationId: "reg-unknown",
      revision: 1,
      intent: { mode: "fit" },
      geometry: { width: 800, height: 600, dpr: 1 },
    });

    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      kind: "electronViewportResult",
      requestId: "vp-unknown",
      result: { ok: false },
    });
    expect(recorder.accepted).toHaveLength(0);
    expect(recorder.orphanReleases).toHaveLength(0);
    expect(applyViewportSpy).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(4);
  });

  it.each(ALL_CURATED_CDP_COMMANDS)(
    "refuses curated CDP command $kind on an otherwise valid demanded tab when allowCommands is false",
    async (command) => {
      const recorder = createTabRecorder();
      const sent: BrowserSessionsClientFrame[] = [];
      const tabs = createElectronTabs({
        hostId: "host-team",
        windowId: "window-1",
        remoteRoute: true,
        requireDemandForCreate: true,
        allowCommands: false,
        ignoreSeed: true,
        canAcceptCreate: () => true,
        tabs: recorder.port,
        connectionId: () => "conn-1",
        sendFrame: (frame) => sent.push(frame),
        onTabBound: () => undefined,
        onTabReleased: () => undefined,
        onDemandChanged: () => undefined,
        nativeCapture: null,
      });
      activeElectronTabs.add(tabs);

      tabs.noteWindowDemand({
        requestId: "demand-1",
        sessionId: CREATE.sessionId,
        tabId: CREATE.tabId,
      });
      tabs.handleFrame(CREATE);
      await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
      tabs.handleFrame(acceptedFrame("registration-1"));
      await vi.waitFor(() => expect(recorder.accepted).toHaveLength(1));
      sent.length = 0;

      const req: CdpRequestFrame = {
        kind: "cdpRequest",
        hasBinaryPayload: false,
        requestId: `cdp-${command.kind}`,
        tabId: CREATE.tabId,
        registrationId: "registration-1",
        target: { kind: "root" },
        command,
      };
      tabs.handleFrame(req);
      tabs.handleFrame({ ...req, requestId: `cdp-${command.kind}-2` });
      await Promise.resolve();

      expect(recorder.cdp).toHaveLength(0);
      expect(sent.filter((f) => f.kind === "cdpResult")).toHaveLength(0);
      expect(log.warn).toHaveBeenCalledTimes(1);
    },
  );

  it("refuses capture, input reset, and dialog command frames when allowCommands is false", async () => {
    const recorder = createTabRecorder();
    const sent: BrowserSessionsClientFrame[] = [];
    const nativePort: BrowserSessionsNativeCapturePort = {
      openNativeTabCaptureSource: vi.fn(),
      setNativeTabDialogOwner: vi.fn(),
      answerNativeTabDialog: vi.fn(),
      resetNativeTabInput: vi.fn(),
      onNativeTabTakeover: () => () => undefined,
      onNativeTabDialogChange: () => () => undefined,
    };
    const openStream = vi.fn(() => null);
    const tabs = createElectronTabs({
      hostId: "host-sandbox",
      windowId: "window-1",
      remoteRoute: true,
      requireDemandForCreate: true,
      allowCommands: false,
      ignoreSeed: true,
      canAcceptCreate: () => true,
      tabs: recorder.port,
      connectionId: () => "conn-1",
      sendFrame: (frame) => sent.push(frame),
      onTabBound: () => undefined,
      onTabReleased: () => undefined,
      onDemandChanged: () => undefined,
      nativeCapture: {
        port: nativePort,
        available: () => true,
        openStream,
      },
    });
    activeElectronTabs.add(tabs);

    tabs.noteWindowDemand({
      requestId: "demand-1",
      sessionId: CREATE.sessionId,
      tabId: CREATE.tabId,
    });
    tabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(recorder.ensured).toHaveLength(1));
    tabs.handleFrame(acceptedFrame("registration-1"));
    await vi.waitFor(() => expect(recorder.accepted).toHaveLength(1));

    const commandFrames: ReadonlyArray<BrowserSessionsServerFrame> = [
      {
        kind: "startNativeCapture",
        hasBinaryPayload: false,
        sessionId: CREATE.sessionId,
        tabId: CREATE.tabId,
        registrationId: "registration-1",
        captureGeneration: 1,
        captureToken: "tok-0123456789abcdef",
        format: "jpeg",
        fps: 10,
        maxWidth: 1280,
        maxHeight: 720,
        quality: 80,
      },
      {
        kind: "stopNativeCapture",
        hasBinaryPayload: false,
        sessionId: CREATE.sessionId,
        tabId: CREATE.tabId,
        registrationId: "registration-1",
        captureGeneration: 1,
      },
      {
        kind: "resetNativeInput",
        hasBinaryPayload: false,
        sessionId: CREATE.sessionId,
        tabId: CREATE.tabId,
        registrationId: "registration-1",
      },
      {
        kind: "electronDialogOwner",
        hasBinaryPayload: false,
        sessionId: CREATE.sessionId,
        tabId: CREATE.tabId,
        registrationId: "registration-1",
        dialogId: "dlg-1",
        owner: "remote",
      },
      {
        kind: "answerElectronDialog",
        hasBinaryPayload: false,
        sessionId: CREATE.sessionId,
        tabId: CREATE.tabId,
        registrationId: "registration-1",
        dialogId: "dlg-1",
        accept: true,
        promptText: null,
      },
    ];

    for (const frame of commandFrames) {
      tabs.handleFrame(frame);
      tabs.handleFrame(frame);
    }
    await Promise.resolve();

    expect(openStream).not.toHaveBeenCalled();
    expect(nativePort.openNativeTabCaptureSource).not.toHaveBeenCalled();
    expect(nativePort.setNativeTabDialogOwner).not.toHaveBeenCalled();
    expect(nativePort.answerNativeTabDialog).not.toHaveBeenCalled();
    expect(nativePort.resetNativeTabInput).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(commandFrames.length);
  });
});