import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  IDS,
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
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { MuxFrameType, QosClass } from "@traycer/protocol/host-transport/mux";
import { appLogger } from "@/lib/logger";
import {
  openLaneRig,
  EDITOR_OF_LIVE_TASK,
} from "@/stores/epics/open-epic/test-support/lane-arm-rig";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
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
) {
  const handle = createChatSessionStore({
    ...IDS,
    hostId,
    userId: null,
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (epicId, chatId, callbacks) =>
      new ChatStreamClient({ wsStreamClient, epicId, chatId, callbacks }),
  });
  onTestFinished(() => handle.dispose());
  return handle;
}

function consumeChat(
  wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry>,
) {
  const handle = subscribeChat(wsStreamClient, "host-1");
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
      params: { epicId: IDS.epicId, resume: null },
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
          snapshotEnvelope([], []),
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
    subscribeChat(peer.client, "peer-host");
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
        params: { epicId: IDS.epicId, resume: null },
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
  const handle = subscribeChat(recording.client, "host-1");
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
