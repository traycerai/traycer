import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  IDS,
  recordSnapshot,
  snapshotEnvelope,
  stubClientAtVersion,
} from "@traycer-clients/shared/host-transport/__tests__/chat-stream-client-test-support";
import { createStreamProxyHost } from "@traycer-clients/shared/replica-runtime/worker/stream-proxy-host";
import { createRecordingStreamClient } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import { RemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import { RemoteStreamClient } from "@traycer-clients/shared/host-transport/remote/remote-stream-client";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import {
  FakeNativeWebSocket,
  holdEveryGateSlot,
} from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { createWhatwgStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { openChatSubscribeWindowedServerFrameSchemaV183 } from "@traycer/protocol/host/agent/gui/subscribe";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { MuxFrameType, QosClass } from "@traycer/protocol/host-transport/mux";
import { appLogger, type AppLogFields } from "@/lib/logger";
import {
  openLaneRig,
  EDITOR_OF_LIVE_TASK,
} from "@/stores/epics/open-epic/test-support/lane-arm-rig";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { StreamDialCapture } from "@traycer-clients/shared/host-transport/i-stream-session";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import {
  CHAT_A,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { installOpenSelection } from "../open-selection";
import {
  selectOpen,
  displayTaskStore,
  bindTaskStreams,
  displayChatStore,
  emptyPaneKey,
  watchEmptyCanvas,
} from "../open-timing";

const target = {
  ...IDS,
  instanceId: "tile",
  tabId: "tab",
  kind: "chat",
} as const;

function subscribeChat(
  wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry>,
  hostId: string,
  chatId: string,
) {
  const handle = createChatSessionStore({
    epicId: IDS.epicId,
    chatId,
    hostId,
    userId: null,
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (epicId, id, callbacks) =>
      new ChatStreamClient({ wsStreamClient, epicId, chatId: id, callbacks }),
  });
  onTestFinished(() => handle.dispose());
  return handle;
}

function consumeChat(
  wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry>,
) {
  const handle = subscribeChat(wsStreamClient, "host-1", IDS.chatId);
  onTestFinished(displayChatStore(target.instanceId, handle.store.getState));
  return handle;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  setDesktopWindowOnScreen(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("logs the first task and chat frames once and ignores a superseded subscription", () => {
  const log = vi.spyOn(appLogger, "info");
  const recording = createRecordingStreamClient();
  const proxy = createStreamProxyHost(recording.client, vi.fn(), vi.fn());
  const stale = stubClientAtVersion({ major: 1, minor: 44 });
  const current = stubClientAtVersion({ major: 1, minor: 44 });
  selectOpen(target, performance.now(), null);
  consumeChat(stale.wsStreamClient);
  const taskStore = {};
  bindTaskStreams(taskStore, recording.client);
  onTestFinished(displayTaskStore(target.tabId, taskStore));
  selectOpen(target, performance.now(), null);
  stale.session.deliver(snapshotEnvelope([], []));
  vi.advanceTimersByTime(8);
  proxy.handle({
    kind: "stream/open",
    open: {
      method: "epic.state.subscribe",
      params: {
        state1: { epicId: IDS.epicId, resume: null },
        state2: { epicId: IDS.epicId, resume: null },
      },
      streamId: 1,
      withParamsProvider: true,
    },
  });
  const state = recording.opened()[0];
  vi.advanceTimersByTime(102);
  state.emitFrame({ kind: "snapshot", hasBinaryPayload: false }, null);
  vi.advanceTimersByTime(10);
  state.emitFrame({ kind: "resumed", hasBinaryPayload: false }, null);
  consumeChat(current.wsStreamClient);
  vi.advanceTimersByTime(300);
  current.session.deliver(snapshotEnvelope([], []));
  vi.advanceTimersByTime(35);
  current.session.deliver(snapshotEnvelope([], []));
  window.dispatchEvent(new Event("pagehide"));

  proxy.dispose();
  vi.advanceTimersByTime(120_000);
  expect(log.mock.calls.filter(([name]) => name === "[open-timing]")).toEqual([
    ["[open-timing]", expect.objectContaining({ outcome: "superseded" })],
    [
      "[open-timing]",
      expect.objectContaining({
        ...IDS,
        kind: "chat",
        outcome: "pagehide",
        selectedMs: 0,
        lastInputAgeMs: null,
        issueMs: 8,
        taskStateMs: 110,
        chatSnapshotMs: 420,
        rowsPaintedMs: null,
        enqueueMs: null,
        grantMs: null,
        connectionReused: null,
        legUnknown: true,
      }),
    ],
  ]);
  const opens = log.mock.calls.filter(([name]) => name === "[open-timing]");
  expect(opens[0][1].openId).not.toEqual(opens[1][1].openId);
});

it("does nothing on an idle subscription and closes an unanswered selection at its deadline", () => {
  const log = vi.spyOn(appLogger, "info");
  const { session, wsStreamClient } = stubClientAtVersion({
    major: 1,
    minor: 44,
  });
  consumeChat(wsStreamClient);
  session.deliver(snapshotEnvelope([], []));
  expect(log).not.toHaveBeenCalledWith("[open-timing]", expect.anything());
  selectOpen(target, performance.now(), null);
  vi.advanceTimersByTime(90_000);
  expect(
    log.mock.calls
      .filter(([name]) => name === "[open-timing]")
      .map(([, fields]) => fields.outcome),
  ).toEqual(["timeout"]);
});

it.each(["eager", "lazy", "replay"])(
  "reports the first SUBSCRIBE socket through the real gate and excludes it on reuse (%s)",
  async (mode) => {
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    const log = vi.spyOn(appLogger, "info");
    const holders = await holdEveryGateSlot();
    const host = new FakeRelayHost();
    host.floorRpcManifest = { "host.status": { major: 1, minor: 12 } };
    host.streamManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    // The native socket exists only after the real gate grants the dial.
    vi.stubGlobal(
      "WebSocket",
      class extends FakeNativeWebSocket {
        constructor(url: string) {
          super(url);
          const peer = host.factory.create(url, "interactive");
          this.onTextSend = (data) => peer.send(data);
          this.onBinarySend = (data) => peer.send(data);
          peer.onopen = () => this.fireOpen();
          peer.onmessage = (event) => this.fireMessage(event.data);
          peer.onclose = (event) => this.fireClose(event.code, event.reason);
        }
      },
    );
    const nextSubscribe = () =>
      host.received.next((m) => m.type === MuxFrameType.SUBSCRIBE);
    const queued = Promise.withResolvers<{ started: Promise<void> }>();
    const factory = createWhatwgStreamWebSocketFactory();
    const relay = new RemoteSession({
      hostId: "test-host",
      showsNobodySignedIn: false,
      attachBaseUrl: "wss://relay.test/attach",
      hostStaticPublicKey: host.hostStaticPublicKey,
      hostStaticPqPublicKey: null,
      grantProvider: () =>
        Promise.resolve({
          kind: "ok" as const,
          grant: { grant: "test", expiresInSeconds: 300 },
        }),
      identityAdmitted: () => true,
      releasedSignOn: null,
      hostToken: () => "token",
      auth: null,
      door: null,
      clock: null,
      rpcRegistry: hostRpcRegistry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: {
        create(url, priority) {
          const socket = factory.create(url, priority);
          if (!socket.dialStarted) throw new Error("expected gated dial");
          queued.resolve({ started: socket.dialStarted });
          return socket;
        },
      },
      requestId: () => crypto.randomUUID(),
      evidence: NO_TRANSPORT_EVIDENCE,
      clientIdentity: TEST_CLIENT_IDENTITY,
      livenessProbe: null,
    });
    const wsStreamClient = new RemoteStreamClient<
      typeof hostRpcRegistry,
      typeof hostStreamRpcRegistry
    >(relay);
    try {
      selectOpen(target, performance.now(), null);
      vi.advanceTimersByTime(11);
      if (mode === "eager") {
        relay.start();
        await queued.promise;
      }
      const sent = nextSubscribe();
      const handle = consumeChat(wsStreamClient);
      const { started } = await queued.promise;
      vi.advanceTimersByTime(65);
      holders[0].fireOpen();
      await started;
      await sent;
      if (mode === "replay") {
        expect(handle.store.getState().snapshotLoaded).toBe(false);
        const replayed = nextSubscribe();
        vi.advanceTimersByTime(1500);
        host.dropCurrentConnection();
        relay.forceReconnect("test");
        vi.advanceTimersByTime(0);
        await replayed;
        expect(host.attachGrants).toHaveLength(2);
        const loaded = Promise.withResolvers<void>();
        const stop = handle.store.subscribe((state) => {
          if (state.snapshotLoaded) loaded.resolve();
        });
        await host.sendStreamFrame(
          host.subscribeStreamIds[1],
          openChatSubscribeWindowedServerFrameSchemaV183.parse(
            recordSnapshot([]),
          ),
          null,
          QosClass.INTERACTIVE,
        );
        await loaded.promise;
        stop();
      }
      window.dispatchEvent(new Event("pagehide"));
      vi.advanceTimersByTime(10);
      selectOpen(target, performance.now(), null);
      const reused = nextSubscribe();
      consumeChat(wsStreamClient);
      await reused;
      window.dispatchEvent(new Event("pagehide"));
      expect(
        log.mock.calls.filter(([name]) => name === "[open-timing]"),
      ).toEqual([
        [
          "[open-timing]",
          expect.objectContaining({
            chatSnapshotMs: mode === "replay" ? 1576 : null,
            legUnknown: false,
            enqueueMs: 11,
            grantMs: 76,
            connectionReused: false,
          }),
        ],
        [
          "[open-timing]",
          expect.objectContaining({
            enqueueMs: null,
            grantMs: null,
            connectionReused: true,
          }),
        ],
      ]);
    } finally {
      relay.close();
      for (const socket of FakeNativeWebSocket.instances)
        socket.fireClose(1006, "cleanup");
      FakeNativeWebSocket.instances.length = 0;
    }
  },
);

it("reports the worker and store snapshot boundary without publishing timing into the store", async () => {
  const log = vi.spyOn(appLogger, "info");
  const rig = openLaneRig({ unaries: absentLaneUnaries() });
  const { epicId, store } = rig.handle;
  const candidate = openLaneRig({ unaries: absentLaneUnaries() });
  const loaded = Promise.withResolvers<void>();
  const stop = store.subscribe((state) => {
    if (state.snapshotLoaded) loaded.resolve();
  });
  try {
    selectOpen({ ...target, epicId }, performance.now(), null);
    candidate.openLaneSockets();
    candidate.deliverStatusSnapshot("candidate", EDITOR_OF_LIVE_TASK);
    candidate.deliverStateSnapshot("candidate", "cold", 1);
    expect(candidate.handle.store.getState().snapshotLoaded).toBe(true);
    rig.openLaneSockets();
    rig.deliverStatusSnapshot("epoch", EDITOR_OF_LIVE_TASK);
    vi.advanceTimersByTime(37);
    rig.deliverStateSnapshot("epoch", "cold", 1);
    await loaded.promise;
    onTestFinished(displayTaskStore(target.tabId, store));
    window.dispatchEvent(new Event("pagehide"));
    expect(store.getState()).not.toHaveProperty("snapshotAppliedAt");
    expect(log).toHaveBeenCalledWith(
      "[open-timing]",
      expect.objectContaining({
        epicId,
        workerAppliedMs: 37,
        projectionReceivedMs: 37,
        snapshotLoadedMs: 37,
      }),
    );
  } finally {
    stop();
    candidate.handle.dispose();
    rig.handle.dispose();
  }
});

it.each(["snapshot", "fatal"])(
  "ignores a peer %s for the same task and chat and accepts only the consumed store",
  (answer) => {
    const log = vi.spyOn(appLogger, "info");
    const peer = createRecordingStreamClient();
    const chosen = stubClientAtVersion({ major: 1, minor: 44 });
    selectOpen(target, performance.now(), null);
    subscribeChat(peer.client, "peer-host", IDS.chatId);
    const sibling = peer.opened()[0];
    sibling.setNegotiatedVersion({ major: 1, minor: 44 });
    vi.advanceTimersByTime(12);
    const consumed = consumeChat(chosen.wsStreamClient);
    if (answer === "snapshot")
      sibling.emitFrame(snapshotEnvelope([], []), null);
    else
      sibling.emitStatus("closed", {
        kind: "fatalError",
        details: {
          code: "FORBIDDEN",
          reason: "denied",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
        signInVerdict: null,
      });
    chosen.session.deliver({
      ...snapshotEnvelope([], []),
      chatId: "other-chat",
    });
    expect(consumed.store.getState().snapshotLoaded).toBe(false);
    vi.advanceTimersByTime(40);
    chosen.session.deliver(snapshotEnvelope([], []));
    expect(consumed.store.getState().snapshotLoaded).toBe(true);
    setDesktopWindowOnScreen(false);
    expect(log.mock.calls.filter(([name]) => name === "[open-timing]")).toEqual(
      [
        [
          "[open-timing]",
          expect.objectContaining({
            outcome: "hidden",
            issueMs: 12,
            chatSnapshotMs: 52,
            streamAmbiguous: false,
          }),
        ],
      ],
    );
  },
);

it("drops an uninstalled worker's frame and fatal close before its successor is displayed", () => {
  const log = vi.spyOn(appLogger, "info");
  const candidate = createRecordingStreamClient();
  const proxy = createStreamProxyHost(candidate.client, vi.fn(), vi.fn());
  selectOpen(target, performance.now(), null);
  for (const streamId of [1, 2]) {
    proxy.handle({
      kind: "stream/open",
      open: {
        streamId,
        method: "epic.state.subscribe",
        params: {
          state1: { epicId: IDS.epicId, resume: null },
          state2: { epicId: IDS.epicId, resume: null },
        },
        withParamsProvider: true,
      },
    });
  }
  candidate
    .opened()[0]
    .emitFrame({ kind: "snapshot", hasBinaryPayload: false }, null);
  candidate.opened()[1].emitStatus("closed", {
    kind: "fatalError",
    details: {
      code: "FORBIDDEN",
      reason: "denied",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
    signInVerdict: null,
  });
  onTestFinished(displayTaskStore(target.tabId, {}));
  setDesktopWindowOnScreen(false);
  expect(log.mock.calls).toEqual([
    [
      "[open-timing]",
      expect.objectContaining({
        outcome: "hidden",
        issueMs: null,
        taskStateMs: null,
        streamAmbiguous: true,
      }),
    ],
  ]);
  proxy.dispose();
});

it("cancels the pending opener frame on browser visibility loss and never counts hidden time", () => {
  vi.useRealTimers();
  vi.useFakeTimers({
    toFake: [
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "setTimeout",
      "clearTimeout",
      "performance",
    ],
  });
  const log = vi.spyOn(appLogger, "info");
  const visibility = vi.spyOn(document, "visibilityState", "get");
  const stop = watchEmptyCanvas(target.tabId, target.epicId, "empty");
  try {
    selectOpen(
      {
        ...target,
        chatId: null,
        kind: "empty-pane",
        instanceId: emptyPaneKey(target.tabId, "empty"),
      },
      performance.now(),
      null,
    );
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(120_000);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(log.mock.calls).toEqual([
      [
        "[open-timing]",
        expect.objectContaining({
          outcome: "hidden",
          tileShownMs: null,
          rowsPaintedMs: null,
        }),
      ],
    ]);
  } finally {
    stop();
  }
});

it("ignores a stale transcript epoch and timestamps the accepted snapshot", () => {
  const log = vi.spyOn(appLogger, "info");
  const { session, wsStreamClient } = stubClientAtVersion({
    major: 1,
    minor: 44,
  });
  selectOpen(target, performance.now(), null);
  const handle = consumeChat(wsStreamClient);
  handle.store.setState((state) => ({
    transcriptWindow: { ...state.transcriptWindow, epoch: 5 },
  }));
  const envelope = snapshotEnvelope([], []);
  const snapshot = envelope.snapshot;
  if (!snapshot || typeof snapshot !== "object")
    throw new Error("missing test snapshot");
  session.deliver({
    ...envelope,
    snapshot: { ...snapshot, transcriptEpoch: 4, indexRevision: 1 },
  });
  expect(handle.store.getState().snapshotLoaded).toBe(false);
  vi.advanceTimersByTime(71);
  session.deliver({
    ...envelope,
    snapshot: { ...snapshot, transcriptEpoch: 5, indexRevision: 1 },
  });
  expect(handle.store.getState().snapshotLoaded).toBe(true);
  window.dispatchEvent(new Event("pagehide"));
  expect(log).toHaveBeenCalledWith(
    "[open-timing]",
    expect.objectContaining({ chatSnapshotMs: 71 }),
  );
});

it("accepts a fatal close only after the failing store is actually displayed", () => {
  const log = vi.spyOn(appLogger, "info");
  const recording = createRecordingStreamClient();
  selectOpen(target, performance.now(), null);
  const handle = subscribeChat(recording.client, "host-1", IDS.chatId);
  recording.opened()[0].emitStatus("closed", {
    kind: "fatalError",
    details: {
      code: "FORBIDDEN",
      reason: "denied",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
    signInVerdict: null,
  });
  expect(log).not.toHaveBeenCalledWith("[open-timing]", expect.anything());
  onTestFinished(displayChatStore(target.instanceId, handle.store.getState));
  expect(log).toHaveBeenCalledWith(
    "[open-timing]",
    expect.objectContaining({ outcome: "failed" }),
  );
});

describe("streams issued before the selection microtask", () => {
  const SCHEMA_1_44: SchemaVersion = { major: 1, minor: 44 };
  const tile = (name: string): EpicCanvasTileRef => ({
    ...CHAT_A,
    id: `chat-${name}`,
    instanceId: `inst-chat-${name}`,
    name,
  });
  const CHAT_B = tile("b");
  const CHAT_C = tile("c");
  const CHAT_D = tile("d");
  const CHATS = [CHAT_A, CHAT_B, CHAT_C, CHAT_D];

  function dialClientAt(grantDelayMs: number) {
    const client = stubClientAtVersion(SCHEMA_1_44);
    const capture = vi.fn((value: StreamDialCapture) => {
      const now = performance.now();
      value.dial = {
        enqueuedAt: now,
        grantedAt: now + grantDelayMs,
        openedAt: now + grantDelayMs,
      };
    });
    Object.assign(client.session, { captureFirstSubscribeDial: capture });
    return { ...client, capture };
  }

  const snapshotFor = (chatId: string) => ({
    ...snapshotEnvelope([], []),
    chatId,
  });

  function consume(
    chat: EpicCanvasTileRef,
    wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry>,
  ) {
    const handle = subscribeChat(wsStreamClient, "host-1", chat.id);
    onTestFinished(displayChatStore(chat.instanceId, handle.store.getState));
    return handle;
  }

  const activate = (chat: EpicCanvasTileRef) =>
    useEpicCanvasStore
      .getState()
      .setActiveTileTab(target.tabId, "p1", chat.instanceId);

  const queuedTick = (): Promise<void> =>
    new Promise((resolve) => queueMicrotask(resolve));

  const entriesOf = (
    calls: ReadonlyArray<readonly [string, AppLogFields]>,
  ): ReadonlyArray<AppLogFields> =>
    calls
      .filter(([name]) => name === "[open-timing]")
      .map(([, fields]) => fields);

  function seedTab(
    chats: ReadonlyArray<EpicCanvasTileRef>,
    tabId: string,
  ): void {
    const originalTabs = useTabsStore.getState();
    const originalCanvas = useEpicCanvasStore.getState();
    const ref = { kind: "epic", id: tabId } as const;
    const itemId = tabItemId(ref);
    const tilesByInstanceId: Record<string, EpicCanvasTileRef> = {};
    for (const chat of chats) tilesByInstanceId[chat.instanceId] = chat;

    useEpicCanvasStore
      .getState()
      .seedEpic(IDS.epicId, { tabId, name: "Timing Epic" }, []);
    useEpicCanvasStore.setState({
      canvasByTabId: {
        [tabId]: {
          root:
            chats.length === 0
              ? null
              : pane(
                  "p1",
                  chats.map((c) => c.instanceId),
                ),
          tilesByInstanceId,
          activePaneId: chats.length === 0 ? null : "p1",
          sizesByGroupId: {},
        },
      },
    });
    useTabsStore.setState({
      items: [{ kind: "tab", id: itemId, ref }],
      activeItemId: itemId,
      stripOrder: [ref],
    });
    onTestFinished(() => {
      useTabsStore.setState(originalTabs, true);
      useEpicCanvasStore.setState(originalCanvas, true);
    });
  }

  it("times the displayed chat when an earlier subscriber queues its mount first", async () => {
    const log = vi.spyOn(appLogger, "info");
    seedTab(CHATS, target.tabId);

    const peer = createRecordingStreamClient();
    const chosen = dialClientAt(4);
    let snapshotLoaded = false;

    let scheduleGap = false;
    const stopEarlySubscriber = useEpicCanvasStore.subscribe(() => {
      if (!scheduleGap) return;
      scheduleGap = false;
      queueMicrotask(() => {
        subscribeChat(peer.client, "peer-host", CHAT_B.id);
        const sibling = peer.opened()[0];
        sibling.setNegotiatedVersion(SCHEMA_1_44);
        vi.advanceTimersByTime(2);
        sibling.emitFrame(snapshotFor(CHAT_B.id), null);

        vi.advanceTimersByTime(3);
        const handle = consume(CHAT_B, chosen.wsStreamClient);
        vi.advanceTimersByTime(6);
        chosen.session.deliver(snapshotFor(CHAT_B.id));
        snapshotLoaded = handle.store.getState().snapshotLoaded;
      });
    });
    onTestFinished(stopEarlySubscriber);
    onTestFinished(installOpenSelection());

    scheduleGap = true;
    activate(CHAT_B);
    await queuedTick();

    expect(snapshotLoaded).toBe(true);
    expect(entriesOf(log.mock.calls)).toEqual([]);

    setDesktopWindowOnScreen(false);
    expect(chosen.capture).toHaveBeenCalledTimes(1);
    expect(entriesOf(log.mock.calls)).toEqual([
      expect.objectContaining({
        chatId: CHAT_B.id,
        outcome: "hidden",
        issueMs: 5,
        chatIssueMs: 5,
        chatSnapshotMs: 11,
        chatReaderCommittedMs: 5,
        enqueueMs: 5,
        grantMs: 9,
        connectionReused: false,
        legUnknown: false,
        streamAmbiguous: false,
      }),
    ]);
  });

  it("ignores a round trip and keeps only the final chat on two quick switches", async () => {
    const log = vi.spyOn(appLogger, "info");
    seedTab(CHATS, target.tabId);
    onTestFinished(installOpenSelection());

    const bouncedB = dialClientAt(3);
    activate(CHAT_B);
    vi.advanceTimersByTime(3);
    consume(CHAT_B, bouncedB.wsStreamClient);
    bouncedB.session.deliver(snapshotFor(CHAT_B.id));
    activate(CHAT_A);
    await queuedTick();
    expect(entriesOf(log.mock.calls)).toEqual([]);

    const intermediateB = dialClientAt(2);
    const chosenC = dialClientAt(3);
    activate(CHAT_B);
    vi.advanceTimersByTime(2);
    consume(CHAT_B, intermediateB.wsStreamClient);
    intermediateB.session.deliver(snapshotFor(CHAT_B.id));
    vi.advanceTimersByTime(2);
    activate(CHAT_C);
    vi.advanceTimersByTime(5);
    consume(CHAT_C, chosenC.wsStreamClient);
    await queuedTick();

    vi.advanceTimersByTime(8);
    chosenC.session.deliver(snapshotFor(CHAT_C.id));
    setDesktopWindowOnScreen(false);

    expect(entriesOf(log.mock.calls)).toEqual([
      expect.objectContaining({
        chatId: CHAT_C.id,
        outcome: "hidden",
        issueMs: 9,
        chatIssueMs: 9,
        chatSnapshotMs: 17,
        chatReaderCommittedMs: 9,
        enqueueMs: 9,
        grantMs: 12,
        connectionReused: false,
        legUnknown: false,
        streamAmbiguous: false,
      }),
    ]);
  });

  it("keeps the original task clock when the chat tile becomes available", async () => {
    const log = vi.spyOn(appLogger, "info");
    const taskTabId = target.tabId;
    const taskItemId = tabItemId({ kind: "epic", id: taskTabId });
    seedTab([], taskTabId);
    useTabsStore.setState({ activeItemId: null });
    onTestFinished(installOpenSelection());

    const taskStreams = createRecordingStreamClient();
    const taskProxy = createStreamProxyHost(
      taskStreams.client,
      vi.fn(),
      vi.fn(),
    );
    onTestFinished(() => taskProxy.dispose());
    const taskStore = {};
    bindTaskStreams(taskStore, taskStreams.client);
    onTestFinished(displayTaskStore(taskTabId, taskStore));

    useTabsStore.setState({ activeItemId: taskItemId });
    vi.advanceTimersByTime(5);
    taskProxy.handle({
      kind: "stream/open",
      open: {
        streamId: 1,
        method: "epic.state.subscribe",
        params: {
          state1: { epicId: IDS.epicId, resume: null },
          state2: { epicId: IDS.epicId, resume: null },
        },
        withParamsProvider: true,
      },
    });
    await queuedTick();

    vi.advanceTimersByTime(5);
    const chosenB = dialClientAt(2);
    useEpicCanvasStore.setState((state) => ({
      canvasByTabId: {
        ...state.canvasByTabId,
        [taskTabId]: {
          root: pane("p1", [CHAT_B.instanceId]),
          tilesByInstanceId: { [CHAT_B.instanceId]: CHAT_B },
          activePaneId: "p1",
          sizesByGroupId: {},
        },
      },
    }));
    vi.advanceTimersByTime(3);
    consume(CHAT_B, chosenB.wsStreamClient);
    vi.advanceTimersByTime(7);
    chosenB.session.deliver(snapshotFor(CHAT_B.id));
    await queuedTick();
    setDesktopWindowOnScreen(false);

    expect(entriesOf(log.mock.calls)).toEqual([
      expect.objectContaining({
        chatId: CHAT_B.id,
        outcome: "hidden",
        issueMs: 5,
        chatIssueMs: 13,
        chatSnapshotMs: 20,
        chatReaderCommittedMs: 13,
        // The task stream had no dial measurement. Its chat cannot supply it.
        enqueueMs: null,
        grantMs: null,
        connectionReused: null,
        legUnknown: true,
        streamAmbiguous: false,
      }),
    ]);
  });

  it("keeps new streams separate on supersession and catches a synchronous failure", async () => {
    const log = vi.spyOn(appLogger, "info");
    seedTab(CHATS, target.tabId);
    onTestFinished(installOpenSelection());

    const activeB = dialClientAt(2);
    activate(CHAT_B);
    await queuedTick();
    consume(CHAT_B, activeB.wsStreamClient);

    vi.advanceTimersByTime(10);
    const replacementC = dialClientAt(2);
    activate(CHAT_C);
    vi.advanceTimersByTime(4);
    consume(CHAT_C, replacementC.wsStreamClient);
    vi.advanceTimersByTime(8);
    replacementC.session.deliver(snapshotFor(CHAT_C.id));
    await queuedTick();
    setDesktopWindowOnScreen(false);

    setDesktopWindowOnScreen(true);
    const recording = createRecordingStreamClient();
    activate(CHAT_B);
    vi.advanceTimersByTime(3);
    consume(CHAT_B, recording.client);
    recording.opened()[0].emitStatus("closed", {
      kind: "fatalError",
      details: {
        code: "FORBIDDEN",
        reason: "denied",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
      signInVerdict: null,
    });
    await queuedTick();

    const entries = entriesOf(log.mock.calls);
    expect(entries).toEqual([
      expect.objectContaining({
        chatId: CHAT_B.id,
        outcome: "superseded",
        issueMs: 0,
        chatIssueMs: 0,
        chatSnapshotMs: null,
        streamAmbiguous: false,
      }),
      expect.objectContaining({
        chatId: CHAT_C.id,
        outcome: "hidden",
        issueMs: 4,
        chatIssueMs: 4,
        chatSnapshotMs: 12,
        chatReaderCommittedMs: 4,
        enqueueMs: 4,
        grantMs: 6,
        connectionReused: false,
        legUnknown: false,
        streamAmbiguous: false,
      }),
      expect.objectContaining({
        chatId: CHAT_B.id,
        outcome: "failed",
        issueMs: 3,
        chatIssueMs: 3,
        chatSnapshotMs: null,
        chatReaderCommittedMs: 3,
        streamAmbiguous: false,
      }),
    ]);
    expect(entries[0].openId).not.toBe(entries[1].openId);
  });

  it("attributes a retry on the same reader to the replacement stream", async () => {
    const log = vi.spyOn(appLogger, "info");
    seedTab(CHATS, target.tabId);
    onTestFinished(installOpenSelection());
    const recording = createRecordingStreamClient();
    activate(CHAT_B);
    const handle = consume(CHAT_B, recording.client);
    recording.opened()[0].emitStatus("closed", {
      kind: "fatalError",
      details: {
        code: "FORBIDDEN",
        reason: "denied",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
      signInVerdict: null,
    });
    vi.advanceTimersByTime(2);
    handle.store.getState().retryKeepingTranscript();
    const replacement = recording.opened()[1];
    replacement.setNegotiatedVersion(SCHEMA_1_44);
    vi.advanceTimersByTime(4);
    replacement.emitFrame(snapshotFor(CHAT_B.id), null);
    expect(handle.store.getState().snapshotLoaded).toBe(true);
    await queuedTick();
    setDesktopWindowOnScreen(false);
    expect(entriesOf(log.mock.calls)).toEqual([
      expect.objectContaining({
        outcome: "hidden",
        chatIssueMs: 2,
        chatSnapshotMs: 6,
      }),
    ]);
  });

  it.each(["ready", "opening"])(
    "excludes a pre-existing %s chat from the new selection",
    async (state) => {
      const log = vi.spyOn(appLogger, "info");
      seedTab(CHATS, target.tabId);
      onTestFinished(installOpenSelection());
      const prior = dialClientAt(4);
      consume(CHAT_D, prior.wsStreamClient);
      if (state === "ready") prior.session.deliver(snapshotFor(CHAT_D.id));
      vi.advanceTimersByTime(1);
      activate(CHAT_D);
      await queuedTick();
      if (state === "opening") prior.session.deliver(snapshotFor(CHAT_D.id));
      setDesktopWindowOnScreen(false);
      expect(entriesOf(log.mock.calls)).toEqual([
        expect.objectContaining({
          chatId: CHAT_D.id,
          outcome: "hidden",
          chatIssueMs: null,
          chatSnapshotMs: null,
          chatReaderCommittedMs: null,
        }),
      ]);
    },
  );

  it.each(["before", "after"])(
    "keeps a displayed retry on a round trip when hidden %s selection settles",
    async (when) => {
      const log = vi.spyOn(appLogger, "info");
      seedTab(CHATS, target.tabId);
      onTestFinished(installOpenSelection());
      activate(CHAT_B);
      await queuedTick();
      consume(CHAT_B, dialClientAt(1).wsStreamClient);
      vi.advanceTimersByTime(5);
      activate(CHAT_C);
      subscribeChat(dialClientAt(1).wsStreamClient, "host-1", CHAT_C.id);
      activate(CHAT_B);
      vi.advanceTimersByTime(2);
      const retry = dialClientAt(2);
      consume(CHAT_B, retry.wsStreamClient);
      vi.advanceTimersByTime(3);
      retry.session.deliver(snapshotFor(CHAT_B.id));
      if (when === "after") await queuedTick();
      setDesktopWindowOnScreen(false);
      if (when === "before") await queuedTick();
      expect(entriesOf(log.mock.calls)).toEqual([
        expect.objectContaining({
          chatId: CHAT_B.id,
          outcome: "hidden",
          issueMs: 7,
          chatIssueMs: 7,
          chatSnapshotMs: 10,
          chatReaderCommittedMs: 7,
          streamAmbiguous: false,
        }),
      ]);
      const idle = dialClientAt(1);
      subscribeChat(idle.wsStreamClient, "host-1", CHAT_D.id);
      expect(idle.capture).not.toHaveBeenCalled();
    },
  );
});
