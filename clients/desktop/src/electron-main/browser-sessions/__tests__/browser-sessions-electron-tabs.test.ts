import { afterEach, describe, expect, it, vi } from "vitest";
import {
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
  /** `replaced`: an accepted guest is on a jar saving no longer names, and closes. */
  readonly answerAcceptsWith: (outcome: "activated" | "replaced") => void;
} {
  interface Guest {
    readonly registrationId: string;
    closing: Promise<void> | null;
  }
  const recorder = createTabRecorder();
  const guests = new Map<string, Guest>();
  const accepted: BrowserViewNativeTabCapability[] = [];
  let acceptOutcome: "activated" | "replaced" = "activated";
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
    answerAcceptsWith: (outcome) => {
      acceptOutcome = outcome;
    },
    liveRegistrations: () =>
      [...guests.values()]
        .filter((guest) => guest.closing === null)
        .map((guest) => guest.registrationId),
    port: {
      ...recorder.port,
      ensureTab: (_windowId, input) => ensure(input),
      acceptTab: async (input) => {
        accepted.push(input);
        const key = keyOf(input);
        const guest = guests.get(key);
        if (acceptOutcome === "replaced" && guest !== undefined) {
          await startClose(key, guest);
        }
        return acceptOutcome;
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
  /**
   * What the capture source answers for its navigation generation, settled and
   * the document's alike, as with no navigation under way.
   */
  readonly setSettled: (generation: number | null) => void;
  /** A navigation starts: the old document is still the one in use. */
  readonly startNavigation: () => void;
  /** It commits: the document on screen is no longer the one in use. */
  readonly commitNavigation: () => void;
  /** What the capture source answers for its newest frame's view. */
  readonly setNewestView: (generation: number | null) => void;
}

function setupWithFingerPairs(
  tabs: BrowserSessionsTabPort,
  connectionId: () => string | null,
  sendsFingerPairs: () => boolean,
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
    sendsFingerPairs,
    answersTypedAddresses: () => false,
    forgetLedgerAcked: () => 0,
    primaryJarGate: () => ({
      userId: null,
      unansweredRemovalSites: null,
      unsentRemovalSites: [],
      removalGeneration: 0,
    }),
    homePartitionGate: () => null,
    sendFrame: (frame) => sent.push(frame),
    onTabBound: (capability) => bound.push(capability),
    onTabReleased: (capability) => released.push(capability),
    flushPrimaryRelease: async () => undefined,
    onReleaseSettled: () => undefined,
    onDemandChanged: () => undefined,
    nativeCapture: null,
  });
  activeElectronTabs.add(electronTabs);
  return { sent, bound, released, electronTabs };
}

function setup(
  tabs: BrowserSessionsTabPort,
  connectionId: () => string | null,
): Harness {
  return setupWithFingerPairs(tabs, connectionId, () => false);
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
  let documentNumber: number | null = 0;
  let newestView: number | null = 0;
  const source: NativeCaptureSource = {
    start: (_params, sink) => {
      sinks.push(sink);
    },
    configure: () => undefined,
    stop: () => undefined,
    settledNavigationGeneration: () => settled,
    documentGeneration: () => documentNumber,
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
    sendsFingerPairs: () => false,
    answersTypedAddresses: () => false,
    forgetLedgerAcked: () => 0,
    primaryJarGate: () => ({
      userId: null,
      unansweredRemovalSites: null,
      unsentRemovalSites: [],
      removalGeneration: 0,
    }),
    homePartitionGate: () => null,
    sendFrame: (frame) => sent.push(frame),
    onTabBound: (capability) => bound.push(capability),
    onTabReleased: (capability) => released.push(capability),
    flushPrimaryRelease: async () => undefined,
    onReleaseSettled: () => undefined,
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
      documentNumber = generation;
    },
    startNavigation: () => {
      settled = null;
    },
    commitNavigation: () => {
      documentNumber = null;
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

  it("reads sendsFingerPairs for each CDP command as it arrives", async () => {
    const recorder = createTabRecorder();
    let sendsFingerPairs = false;
    const { sent, electronTabs } = setupWithFingerPairs(
      recorder.port,
      () => "connection-1",
      () => sendsFingerPairs,
    );
    electronTabs.handleFrame(CREATE);
    await vi.waitFor(() => expect(sent).toHaveLength(1));

    const request = (requestId: string): CdpRequestFrame => ({
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId,
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: { kind: "cdpGetFrameTree" },
    });
    electronTabs.handleFrame(request("cdp-1"));
    sendsFingerPairs = true;
    electronTabs.handleFrame(request("cdp-2"));

    await vi.waitFor(() => expect(recorder.cdp).toHaveLength(2));
    expect(recorder.cdp).toEqual([
      { tabId: "tab-1", sendsFingerPairs: false },
      { tabId: "tab-1", sendsFingerPairs: true },
    ]);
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

  it("forwards a non-null seed to ensureTab with the ack its connection had made", async () => {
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

    expect(recorder.ensured[0]?.input.seedStorageState).toEqual({
      ...seed,
      forgetLedgerAcked: 0,
      primaryJar: {
        userId: null,
        unansweredRemovalSites: null,
        unsentRemovalSites: [],
        removalGeneration: 0,
      },
      homePartition: null,
    });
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
      acceptTab: () => Promise.resolve("activated"),
      releaseTab: () => Promise.resolve(true),
      releaseOrphanTab: () => Promise.resolve(null),
      dispatchElectronTabCdp: () => Promise.reject(new Error("not used")),
      applyElectronTabViewport: () =>
        Promise.resolve({ width: 1, height: 1, dpr: 1 }),
      onNativeTabStatusChange: () => () => undefined,
      onNativeTabTransferred: () => () => undefined,
      onTypedAddress: () => () => undefined,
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
      acceptTab: () => Promise.resolve("activated"),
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
      onTypedAddress: () => () => undefined,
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
      acceptTab: () => Promise.resolve("activated"),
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
      onTypedAddress: () => () => undefined,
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
      acceptTab: () => Promise.resolve("activated"),
      releaseTab: () => Promise.resolve(true),
      releaseOrphanTab: () => Promise.resolve(null),
      dispatchElectronTabCdp: () => Promise.reject(new Error("not used")),
      applyElectronTabViewport: () =>
        Promise.resolve({ width: 1, height: 1, dpr: 1 }),
      onNativeTabStatusChange: () => () => undefined,
      onNativeTabTransferred: () => () => undefined,
      onTypedAddress: () => () => undefined,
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
      acceptTab: () => Promise.resolve("activated"),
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
      onTypedAddress: () => () => undefined,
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

  it("preflights native pictures against the live capture and one stamped input", async () => {
    const recorder = createTabRecorder();
    const dispatched: BrowserViewElectronTabCdpDispatch[] = [];
    const preflights: Array<[string, string]> = [];
    let touchMatches = true;
    let typingFieldMatches = true;
    const h = setupWithNativeCapture(
      {
        ...recorder.port,
        checkNativePicture: async (capability, proof) => {
          preflights.push([capability.registrationId, proof.kind]);
          return () =>
            proof.kind === "touch" ? touchMatches : typingFieldMatches;
        },
        dispatchElectronTabCdp: (input) => {
          dispatched.push(input);
          return input.command.kind === "cdpDispatchNativeKeyEvent"
            ? Promise.resolve({ kind: "cdpDispatchNativeKeyEvent", ok: true })
            : Promise.resolve({ kind: "cdpDispatchTouchEvent", ok: true });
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
    h.setSettled(7);
    h.setNewestView(2);
    const frameDocument = {
      captureGeneration: 4,
      navigationGeneration: 7,
      viewGeneration: 2,
    };
    const checkPicture = (
      requestId: string,
      proof: Extract<
        BrowserSessionsServerFrame,
        { kind: "checkNativePicture" }
      >["proof"],
    ): void => {
      h.electronTabs.handleFrame({
        kind: "checkNativePicture",
        hasBinaryPayload: false,
        requestId,
        registrationId: "registration-1",
        tabId: "tab-1",
        frameDocument,
        remainingMs: 300,
        proof,
      });
    };
    const send = (
      requestId: string,
      pictureStamp: string,
      command: CdpRequestFrame["command"],
    ): void => {
      h.electronTabs.handleFrame({
        kind: "cdpRequest",
        hasBinaryPayload: false,
        requestId,
        tabId: "tab-1",
        registrationId: "registration-1",
        target: { kind: "root" },
        command,
        pictureStamp,
      });
    };

    checkPicture("picture-touch", {
      kind: "touch",
      bytes: "AQID",
      stripBytes: 1,
      x: 0.5,
      y: 0.5,
      displayHeight: 400,
      seq: 1,
    });
    await vi.waitFor(() =>
      expect(h.sent).toContainEqual({
        kind: "nativePictureResult",
        hasBinaryPayload: false,
        requestId: "picture-touch",
        matched: true,
      }),
    );
    expect(preflights).toEqual([["registration-1", "touch"]]);

    const touchStart: CdpRequestFrame["command"] = {
      kind: "cdpDispatchTouchEvent",
      type: "touchStart",
      touchPoints: [{ x: 12, y: 24, id: 1 }],
      modifiers: null,
      timestamp: null,
      frameDocument,
    };
    send("touch-first", "picture-touch", touchStart);
    await vi.waitFor(() => expect(dispatched).toHaveLength(1));
    expect(dispatched[0]?.refusal()).toBeNull();
    send("touch-second", "picture-touch", touchStart);
    await vi.waitFor(() => expect(dispatched).toHaveLength(2));
    expect(dispatched[1]?.refusal()).toBe(
      NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
    );
    touchMatches = false;
    expect(dispatched[0]?.refusal()).toBe(
      NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
    );

    checkPicture("picture-typing", {
      kind: "typing",
      miniature: "AQID",
      documentToken: "document-1",
      targetToken: "target-1",
    });
    await vi.waitFor(() =>
      expect(h.sent).toContainEqual({
        kind: "nativePictureResult",
        hasBinaryPayload: false,
        requestId: "picture-typing",
        matched: true,
      }),
    );
    const nativeKey: CdpRequestFrame["command"] = {
      kind: "cdpDispatchNativeKeyEvent",
      type: "keyDown",
      key: "a",
      code: "KeyA",
      text: "a",
      modifiers: 0,
      unmodifiedText: "a",
      windowsVirtualKeyCode: 65,
      location: 0,
      isKeypad: false,
      autoRepeat: false,
      commands: null,
      frameDocument,
    };
    send("typing", "picture-typing", nativeKey);
    await vi.waitFor(() => expect(dispatched).toHaveLength(3));
    expect(dispatched[2]?.refusal()).toBeNull();
    typingFieldMatches = false;
    expect(dispatched[2]?.refusal()).toBe(
      NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
    );
  });

  it("keeps both fingers through a view change and refuses a changed document", async () => {
    const recorder = createTabRecorder();
    const inputs: BrowserViewElectronTabCdpDispatch[] = [];
    const h = setupWithNativeCapture(
      {
        ...recorder.port,
        dispatchElectronTabCdp: (input) => {
          inputs.push(input);
          return Promise.resolve({ kind: "cdpDispatchTouchEvent", ok: true });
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
    h.setSettled(7);
    h.setNewestView(2);
    const bothFingers = [
      { x: 12, y: 24, id: 1 },
      { x: 300, y: 40, id: 2 },
    ];
    for (const type of ["touchStart", "touchMove"] as const) {
      h.electronTabs.handleFrame({
        kind: "cdpRequest",
        hasBinaryPayload: false,
        requestId: `two-finger-${type}`,
        tabId: "tab-1",
        registrationId: "registration-1",
        target: { kind: "root" },
        command: {
          kind: "cdpDispatchTouchEvent",
          type,
          touchPoints: bothFingers,
          modifiers: null,
          timestamp: null,
          frameDocument: {
            captureGeneration: 4,
            navigationGeneration: 7,
            viewGeneration: 2,
          },
        },
      });
    }
    await vi.waitFor(() => expect(inputs).toHaveLength(2));

    expect(
      inputs.map((input) =>
        input.command.kind === "cdpDispatchTouchEvent"
          ? [input.command.type, input.command.touchPoints]
          : null,
      ),
    ).toEqual([
      ["touchStart", bothFingers],
      ["touchMove", bothFingers],
    ]);
    h.setNewestView(3);
    expect(inputs.map((input) => input.refusal())).toEqual([null, null]);
    h.setSettled(8);
    expect(inputs.map((input) => input.refusal())).toEqual([
      NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
      NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
    ]);
  });

  it("sends a touch and a key while the next page loads but refuses a mouse press, and every one of them from the commit", async () => {
    const recorder = createTabRecorder();
    const inputs: BrowserViewElectronTabCdpDispatch[] = [];
    const h = setupWithNativeCapture(
      {
        ...recorder.port,
        dispatchElectronTabCdp: (input) => {
          inputs.push(input);
          return Promise.resolve({ kind: "cdpDispatchTouchEvent", ok: true });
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
    h.setSettled(7);
    const frameDocument = {
      captureGeneration: 4,
      navigationGeneration: 7,
      viewGeneration: null,
    };
    const request = (
      requestId: string,
      command: CdpRequestFrame["command"],
    ): CdpRequestFrame => ({
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId,
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command,
    });
    h.electronTabs.handleFrame(
      request("touch", {
        kind: "cdpDispatchTouchEvent",
        type: "touchStart",
        touchPoints: [{ x: 12, y: 24, id: 1 }],
        modifiers: null,
        timestamp: null,
        frameDocument,
      }),
    );
    h.electronTabs.handleFrame(
      request("press", {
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
      }),
    );
    h.electronTabs.handleFrame(
      request("key", {
        kind: "cdpDispatchNativeKeyEvent",
        type: "keyDown",
        key: "a",
        code: "KeyA",
        text: "a",
        modifiers: 0,
        unmodifiedText: "a",
        windowsVirtualKeyCode: 65,
        location: 0,
        isKeypad: false,
        autoRepeat: false,
        commands: null,
        frameDocument,
      }),
    );
    await vi.waitFor(() => expect(inputs).toHaveLength(3));
    const refusals = (): Array<[string, string | null]> =>
      inputs.map((input) => [input.command.kind, input.refusal()]);
    expect(refusals()).toEqual([
      ["cdpDispatchTouchEvent", null],
      ["cdpDispatchPointerEvent", null],
      ["cdpDispatchNativeKeyEvent", null],
    ]);

    h.startNavigation();
    expect(refusals()).toEqual([
      ["cdpDispatchTouchEvent", null],
      ["cdpDispatchPointerEvent", NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE],
      ["cdpDispatchNativeKeyEvent", null],
    ]);

    h.commitNavigation();
    expect(refusals()).toEqual([
      ["cdpDispatchTouchEvent", NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE],
      ["cdpDispatchPointerEvent", NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE],
      ["cdpDispatchNativeKeyEvent", NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE],
    ]);
  });

  describe("a viewer's mouse on a tab whose next page is loading", () => {
    /** A tab under capture, its requests held as the inputs for its page. */
    async function capturingTab() {
      const recorder = createTabRecorder();
      const inputs: BrowserViewElectronTabCdpDispatch[] = [];
      const h = setupWithNativeCapture(
        {
          ...recorder.port,
          dispatchElectronTabCdp: (input) => {
            inputs.push(input);
            return Promise.resolve({
              kind: "cdpDispatchPointerEvent",
              ok: true,
            });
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
      h.setSettled(7);
      const send = async (
        commands: ReadonlyArray<CdpRequestFrame["command"]>,
      ): Promise<void> => {
        commands.forEach((command, index) => {
          h.electronTabs.handleFrame({
            kind: "cdpRequest",
            hasBinaryPayload: false,
            requestId: `input-${String(index)}`,
            tabId: "tab-1",
            registrationId: "registration-1",
            target: { kind: "root" },
            command,
          });
        });
        await vi.waitFor(() => expect(inputs).toHaveLength(commands.length));
      };
      const refusals = () => inputs.map((input) => input.refusal());
      return { h, send, refusals };
    }

    /** Aimed at the picture the tab showed before the load. */
    function aimed(
      type: "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel",
      modifiers: number,
    ): CdpRequestFrame["command"] {
      return {
        kind: "cdpDispatchPointerEvent",
        type,
        x: 1,
        y: 2,
        button: "left",
        buttons: 1,
        modifiers,
        clickCount: 1,
        deltaX: 0,
        deltaY: 40,
        frameDocument: {
          captureGeneration: 4,
          navigationGeneration: 7,
          viewGeneration: null,
        },
      };
    }

    it("sends a wheel turn, a trackpad pinch too, until the commit and refuses it from then", async () => {
      const tab = await capturingTab();
      const control = 2;
      await tab.send([aimed("mouseWheel", 0), aimed("mouseWheel", control)]);

      tab.h.startNavigation();
      expect(tab.refusals()).toEqual([null, null]);

      tab.h.commitNavigation();
      expect(tab.refusals()).toEqual([
        NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
        NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
      ]);
    });

    it("sends a key and text until the commit and refuses them from then", async () => {
      const tab = await capturingTab();
      const frameDocument = {
        captureGeneration: 4,
        navigationGeneration: 7,
        viewGeneration: null,
      };
      await tab.send([
        {
          kind: "cdpDispatchNativeKeyEvent",
          type: "keyDown",
          key: "a",
          code: "KeyA",
          text: "a",
          modifiers: 0,
          unmodifiedText: "a",
          windowsVirtualKeyCode: 65,
          location: 0,
          isKeypad: false,
          autoRepeat: false,
          commands: null,
          frameDocument,
        },
        { kind: "cdpInsertNativeText", text: "a", frameDocument },
      ]);

      tab.h.startNavigation();
      expect(tab.refusals()).toEqual([null, null]);

      tab.h.commitNavigation();
      expect(tab.refusals()).toEqual([
        NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
        NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
      ]);
    });

    it("refuses a press, a release and a move from the start of the load", async () => {
      const tab = await capturingTab();
      await tab.send([
        aimed("mousePressed", 0),
        aimed("mouseReleased", 0),
        aimed("mouseMoved", 0),
      ]);
      expect(tab.refusals()).toEqual([null, null, null]);

      tab.h.startNavigation();

      expect(tab.refusals()).toEqual([
        NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
        NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
        NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
      ]);
    });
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
      acceptTab: () => Promise.resolve("activated"),
      releaseTab: () => Promise.resolve(true),
      releaseOrphanTab: () => Promise.resolve(null),
      dispatchElectronTabCdp: () => dispatch.promise,
      applyElectronTabViewport: () =>
        Promise.resolve({ width: 1, height: 1, dpr: 1 }),
      onNativeTabStatusChange: () => () => undefined,
      onNativeTabTransferred: () => () => undefined,
      onTypedAddress: () => () => undefined,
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
        inUse: false,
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

const capabilityOf = (
  registrationId: string,
): BrowserViewNativeTabCapability => ({
  hostId: "host-1",
  sessionId: CREATE.sessionId,
  tabId: CREATE.tabId,
  registrationId,
});

const provisionedRegistration = async (
  sent: readonly BrowserSessionsClientFrame[],
  index: number,
): Promise<string> => {
  await vi.waitFor(() =>
    expect(provisionedFrames(sent).length).toBeGreaterThan(index),
  );
  const frame = provisionedFrames(sent).at(index);
  if (frame?.kind !== "electronTabProvisioned") {
    throw new Error("no provisioned frame");
  }
  return frame.registrationId;
};

describe("a guest this desktop closed for a jar it switched or wiped", () => {
  afterEach(() => {
    for (const tabs of activeElectronTabs) tabs.dispose();
    activeElectronTabs.clear();
  });

  const guestClosedFrames = (sent: readonly BrowserSessionsClientFrame[]) =>
    sent.filter((frame) => frame.kind === "electronTabGuestClosed");

  it("tells the home once, retires the birth, and births the home's next create fresh", async () => {
    const guests = createGuestStatePort();
    const { sent, released, electronTabs } = setup(
      guests.port,
      () => "connection-1",
    );
    electronTabs.handleFrame(CREATE);
    const first = await provisionedRegistration(sent, 0);
    electronTabs.handleFrame(acceptedFrame(first));
    await vi.waitFor(() => expect(guests.accepted).toHaveLength(1));

    // The jar reset destroys the guest; its stream is told once that jar is
    // in place, and a repeat is not this stream's to report again.
    await guests.port.releaseTab(capabilityOf(first));
    electronTabs.reportGuestClosed(capabilityOf(first), "replaced");
    electronTabs.reportGuestClosed(capabilityOf(first), "replaced");

    expect(guestClosedFrames(sent)).toEqual([
      {
        kind: "electronTabGuestClosed",
        hasBinaryPayload: false,
        sessionId: CREATE.sessionId,
        tabId: CREATE.tabId,
        registrationId: first,
        reason: "replaced",
      },
    ]);
    expect(released).toEqual([capabilityOf(first)]);

    // The home places the tab again: born fresh, not refused as a second
    // birth on a key this window still holds.
    electronTabs.handleFrame({
      ...CREATE,
      requestId: "request-2",
      reason: "restore",
    });
    const second = await provisionedRegistration(sent, 1);
    expect(second).not.toBe(first);
    expect(guests.liveRegistrations()).toEqual([second]);
    expect(
      sent.filter((frame) => frame.kind === "electronTabCreateFailed"),
    ).toEqual([]);
  });

  it("answers the accept of a guest a jar reset destroyed before it landed, instead of binding it", async () => {
    const guests = createGuestStatePort();
    const { sent, bound, electronTabs } = setup(
      guests.port,
      () => "connection-1",
    );
    electronTabs.handleFrame(CREATE);
    const first = await provisionedRegistration(sent, 0);

    await guests.port.releaseTab(capabilityOf(first));
    electronTabs.reportGuestClosed(capabilityOf(first), "replaced");
    // The host has not bound it yet, so there is nothing to tell it.
    expect(guestClosedFrames(sent)).toEqual([]);

    // The host committed the binding before its accept: the accept is
    // answered, and the dead guest is never bound to a tile.
    electronTabs.handleFrame(acceptedFrame(first));
    expect(guestClosedFrames(sent)).toEqual([
      {
        kind: "electronTabGuestClosed",
        hasBinaryPayload: false,
        sessionId: CREATE.sessionId,
        tabId: CREATE.tabId,
        registrationId: first,
        reason: "replaced",
      },
    ]);
    expect(bound).toEqual([]);
    expect(guests.accepted).toEqual([]);
  });

  it("tells the home of a guest closed at its accept for a jar saving no longer names, and births its next create fresh", async () => {
    const guests = createGuestStatePort();
    guests.answerAcceptsWith("replaced");
    const { sent, released, electronTabs } = setup(
      guests.port,
      () => "connection-1",
    );
    electronTabs.handleFrame(CREATE);
    const first = await provisionedRegistration(sent, 0);

    electronTabs.handleFrame(acceptedFrame(first));
    await vi.waitFor(() => expect(guestClosedFrames(sent)).toHaveLength(1));
    expect(guestClosedFrames(sent)).toEqual([
      {
        kind: "electronTabGuestClosed",
        hasBinaryPayload: false,
        sessionId: CREATE.sessionId,
        tabId: CREATE.tabId,
        registrationId: first,
        reason: "replaced",
      },
    ]);
    expect(released).toEqual([capabilityOf(first)]);

    // The home places the tab again, on the current jar.
    guests.answerAcceptsWith("activated");
    electronTabs.handleFrame({
      ...CREATE,
      requestId: "request-2",
      reason: "restore",
    });
    const second = await provisionedRegistration(sent, 1);
    expect(second).not.toBe(first);
    expect(guests.liveRegistrations()).toEqual([second]);
    expect(
      sent.filter((frame) => frame.kind === "electronTabCreateFailed"),
    ).toEqual([]);
  });

  it("tells the home a guest was closed here, for good, accepted or not yet", async () => {
    const guests = createGuestStatePort();
    const { sent, bound, electronTabs } = setup(
      guests.port,
      () => "connection-1",
    );
    electronTabs.handleFrame(CREATE);
    const first = await provisionedRegistration(sent, 0);
    electronTabs.handleFrame(acceptedFrame(first));
    await vi.waitFor(() => expect(guests.accepted).toHaveLength(1));

    await guests.port.releaseTab(capabilityOf(first));
    electronTabs.reportGuestClosed(capabilityOf(first), "closedHere");

    // A second birth on the same key, closed here before its accept: the
    // accept is answered with the reason it was closed for.
    electronTabs.handleFrame({
      ...CREATE,
      requestId: "request-2",
      reason: "restore",
    });
    const second = await provisionedRegistration(sent, 1);
    await guests.port.releaseTab(capabilityOf(second));
    electronTabs.reportGuestClosed(capabilityOf(second), "closedHere");
    electronTabs.handleFrame({
      ...acceptedFrame(second),
      requestId: "request-2",
    });

    expect(
      guestClosedFrames(sent).map((frame) =>
        frame.kind === "electronTabGuestClosed"
          ? [frame.registrationId, frame.reason]
          : null,
      ),
    ).toEqual([
      [first, "closedHere"],
      [second, "closedHere"],
    ]);
    expect(bound).toEqual([capabilityOf(first)]);
  });

  it("reports nothing for a registration it does not hold, another computer's guest, or once disconnected", async () => {
    const guests = createGuestStatePort();
    const { sent, released, electronTabs } = setup(
      guests.port,
      () => "connection-1",
    );
    electronTabs.handleFrame(CREATE);
    const first = await provisionedRegistration(sent, 0);
    electronTabs.handleFrame(acceptedFrame(first));
    await vi.waitFor(() => expect(guests.accepted).toHaveLength(1));

    electronTabs.reportGuestClosed(
      capabilityOf("registration-stale"),
      "replaced",
    );
    electronTabs.reportGuestClosed(
      { ...capabilityOf(first), hostId: "host-2" },
      "closedHere",
    );
    electronTabs.disconnect();
    electronTabs.reportGuestClosed(capabilityOf(first), "replaced");

    expect(guestClosedFrames(sent)).toEqual([]);
    expect(released).toEqual([]);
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
      sendsFingerPairs: () => false,
      answersTypedAddresses: () => false,
      forgetLedgerAcked: () => 0,
      primaryJarGate: () => ({
        userId: null,
        unansweredRemovalSites: null,
        unsentRemovalSites: [],
        removalGeneration: 0,
      }),
      homePartitionGate: () => null,
      sendFrame: (frame) => sent.push(frame),
      onTabBound: () => undefined,
      onTabReleased: () => undefined,
      flushPrimaryRelease: async () => undefined,
      onReleaseSettled: () => undefined,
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

  describe("an address typed in a remote home's tab", () => {
    const TYPED = "https://typed.example/inbox";
    const SID = {
      name: "sid",
      value: "secret",
      domain: "typed.example",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax" as const,
      partitionKey: null,
    };
    const HOME_PARTITION = {
      userId: "user-1",
      forgetUnanswered: false,
      forgetEpoch: 3,
      unansweredRemovalSites: [],
      unsentRemovalSites: [],
      removalGeneration: 7,
    };

    async function acceptedTab(route: {
      readonly remoteRoute: boolean;
      readonly answersTypedAddresses: boolean;
      readonly profile: "primary" | "isolated";
    }) {
      const recorder = createTabRecorder();
      const sent: BrowserSessionsClientFrame[] = [];
      const gates = { acked: 4 };
      const electronTabs = createElectronTabs({
        hostId: "host-1",
        windowId: "window-1",
        remoteRoute: route.remoteRoute,
        canAcceptCreate: () => true,
        tabs: recorder.port,
        connectionId: () => "connection-1",
        sendsFingerPairs: () => false,
        answersTypedAddresses: () => route.answersTypedAddresses,
        forgetLedgerAcked: () => gates.acked,
        primaryJarGate: () => ({
          userId: "user-1",
          unansweredRemovalSites: null,
          unsentRemovalSites: [],
          removalGeneration: 0,
        }),
        homePartitionGate: () => HOME_PARTITION,
        sendFrame: (frame) => sent.push(frame),
        onTabBound: () => undefined,
        onTabReleased: () => undefined,
        flushPrimaryRelease: async () => undefined,
        onReleaseSettled: () => undefined,
        onDemandChanged: () => undefined,
        nativeCapture: null,
      });
      activeElectronTabs.add(electronTabs);
      electronTabs.handleFrame({ ...CREATE, profile: route.profile });
      const registrationId = await provisionedRegistration(sent, 0);
      electronTabs.handleFrame(acceptedFrame(registrationId));
      const tab = capabilityOf(registrationId);
      const requests = () =>
        sent.filter((frame) => frame.kind === "electronTabSeedRequest");
      return { recorder, electronTabs, tab, requests, gates };
    }

    const REMOTE = {
      remoteRoute: true,
      answersTypedAddresses: true,
      profile: "primary",
    } as const;

    it("asks its home, and hands the cookies on for that address behind the gates of the answer", async () => {
      const { recorder, electronTabs, tab, requests, gates } =
        await acceptedTab(REMOTE);
      const logins = recorder.typeAddress(tab, TYPED);
      gates.acked = 5;
      const [request] = requests();
      expect(request).toMatchObject({
        sessionId: tab.sessionId,
        tabId: tab.tabId,
        registrationId: tab.registrationId,
        url: TYPED,
      });

      electronTabs.handleFrame({
        kind: "electronTabSeedResult",
        hasBinaryPayload: false,
        requestId: request?.requestId ?? "",
        seedStorageState: { cookies: [SID], origins: [] },
      });

      await expect(logins).resolves.toEqual({
        hostId: tab.hostId,
        sessionId: tab.sessionId,
        tabId: tab.tabId,
        requestedUrl: TYPED,
        profile: "primary",
        remoteRoute: true,
        seedStorageState: {
          cookies: [SID],
          origins: [],
          forgetLedgerAcked: 5,
          primaryJar: {
            userId: "user-1",
            unansweredRemovalSites: null,
            unsentRemovalSites: [],
            removalGeneration: 0,
          },
          homePartition: HOME_PARTITION,
        },
        connectionId: "connection-1",
      });
    });

    it("lets the page load without logins once the connection is gone", async () => {
      const { recorder, electronTabs, tab } = await acceptedTab(REMOTE);
      const logins = recorder.typeAddress(tab, TYPED);
      electronTabs.disconnect();
      await expect(logins).resolves.toBeNull();
      expect(recorder.typeAddress(tab, TYPED)).toBeNull();
    });

    it("lets the page load without logins when its home stays silent", async () => {
      const { recorder, tab } = await acceptedTab(REMOTE);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const logins = recorder.typeAddress(tab, TYPED);
        await vi.advanceTimersByTimeAsync(5_000);
        await expect(logins).resolves.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      ["this machine's own host", { ...REMOTE, remoteRoute: false }],
      ["a home below 2.15", { ...REMOTE, answersTypedAddresses: false }],
      ["an isolated tab", { ...REMOTE, profile: "isolated" }],
    ] as const)("does not ask %s", async (_label, route) => {
      const { recorder, tab, requests } = await acceptedTab(route);
      expect(recorder.typeAddress(tab, TYPED)).toBeNull();
      expect(requests()).toEqual([]);
    });

    it("does not ask for a guest it no longer holds", async () => {
      const { recorder, tab, requests } = await acceptedTab(REMOTE);
      expect(
        recorder.typeAddress(
          { ...tab, registrationId: "registration-old" },
          TYPED,
        ),
      ).toBeNull();
      expect(requests()).toEqual([]);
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
      sendsFingerPairs: () => false,
      answersTypedAddresses: () => false,
      forgetLedgerAcked: () => 0,
      primaryJarGate: () => ({
        userId: null,
        unansweredRemovalSites: null,
        unsentRemovalSites: [],
        removalGeneration: 0,
      }),
      homePartitionGate: () => null,
      sendFrame: (frame) => sent.push(frame),
      onTabBound: () => undefined,
      onTabReleased: () => undefined,
      flushPrimaryRelease: async () => undefined,
      onReleaseSettled: () => undefined,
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
      sendsFingerPairs: () => false,
      answersTypedAddresses: () => false,
      forgetLedgerAcked: () => 0,
      primaryJarGate: () => ({
        userId: null,
        unansweredRemovalSites: null,
        unsentRemovalSites: [],
        removalGeneration: 0,
      }),
      homePartitionGate: () => null,
      sendFrame: (frame) => homeSent.push(frame),
      onTabBound: () => undefined,
      onTabReleased: () => undefined,
      flushPrimaryRelease: async () => undefined,
      onReleaseSettled: () => undefined,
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
      sendsFingerPairs: () => false,
      answersTypedAddresses: () => false,
      forgetLedgerAcked: () => 0,
      primaryJarGate: () => ({
        userId: null,
        unansweredRemovalSites: null,
        unsentRemovalSites: [],
        removalGeneration: 0,
      }),
      homePartitionGate: () => null,
      sendFrame: (frame) => otherSent.push(frame),
      onTabBound: () => undefined,
      onTabReleased: () => undefined,
      flushPrimaryRelease: async () => undefined,
      onReleaseSettled: () => undefined,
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
      touch: false,
      remoteHolder: false,
      phoneDensity: false,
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
