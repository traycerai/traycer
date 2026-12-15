import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { QosClass } from "@traycer/protocol/host-transport/mux";
import { RECONNECT_INITIAL_BACKOFF_MS } from "@traycer/protocol/host-transport/remote/config";
import { HostRequestAbortedError } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  countWebCrypto,
  settleNoise,
} from "@traycer/protocol/host-transport/remote/__tests__/web-crypto-completion-fixture";
import { NO_TRANSPORT_EVIDENCE } from "../../../host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "../../../test-fixtures/client-identity";
import { FakeNativeWebSocket } from "../../../test-fixtures/dial-gate-harness";
import { createWhatwgStreamWebSocketFactory } from "../../whatwg-stream-ws-factory";
import { hostDialGate, type DialTicket } from "../../ws-dial-gate";
import type { IStreamWebSocketFactory } from "../../ws-stream-factory";
import {
  acquireRemoteSession,
  holdSelectedRemoteDial,
  retireAllRemoteSessions,
} from "../active-remote-sessions";
import type { RemoteDialInterest } from "../remote-dial-demand";
import { RemoteSession } from "../remote-session";
import { RemoteStreamClient } from "../remote-stream-client";
import { FakeRelayHost, subscribeOf } from "./fake-relay-host";

class FeedInterest implements RemoteDialInterest {
  private state: "background" | "waiting" = "background";
  private readonly listeners = new Set<() => void>();
  readonly read = (): "background" | "waiting" => this.state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  set(state: "background" | "waiting"): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

async function step(ms: number): Promise<void> {
  await settleNoise();
  await vi.advanceTimersByTimeAsync(ms);
  await settleNoise();
}

const feedParams = {
  initialAttentionLimit: 50,
  initialRecentLimit: 50,
  cloudLanePresence: null,
};

// Resolves on the transport's dialStarted promise, not on a timer or a mock
// of the gate. The native constructor has run when that promise settles.
class DialSignals {
  private readonly pending = new Map<string, Array<Promise<void>>>();
  private readonly waiters = new Map<
    string,
    Array<(dial: { started: Promise<void> }) => void>
  >();

  factory(
    hostId: string,
    inner: IStreamWebSocketFactory,
  ): IStreamWebSocketFactory {
    return {
      create: (url, priority) => {
        const socket = inner.create(url, priority);
        const dial = socket.dialStarted;
        if (dial === undefined)
          throw new Error("expected gate completion signal");
        const waiter = this.waiters.get(hostId)?.shift();
        if (waiter !== undefined) waiter({ started: dial });
        else {
          const pending = this.pending.get(hostId) ?? [];
          pending.push(dial);
          this.pending.set(hostId, pending);
        }
        return socket;
      },
    };
  }

  async queued(hostId: string): Promise<{ started: Promise<void> }> {
    const existing = this.pending.get(hostId)?.shift();
    if (existing !== undefined) return { started: existing };
    return new Promise((resolve) => {
      const waiters = this.waiters.get(hostId) ?? [];
      waiters.push(resolve);
      this.waiters.set(hostId, waiters);
    });
  }
}

describe("feed demand on shared remote sessions", () => {
  const grants = new Map<string, number>();
  const holders: DialTicket[] = [];
  let signals: DialSignals;
  const publicKey = new FakeRelayHost().hostStaticPublicKey;
  const keyHex = Buffer.from(publicKey).toString("hex");

  function acquire(
    hostId: string,
    interest: RemoteDialInterest | undefined,
    relay: FakeRelayHost | null,
    epoch: string,
  ) {
    const hostKey = relay?.hostStaticPublicKey ?? publicKey;
    const hostKeyHex =
      relay === null ? keyHex : Buffer.from(hostKey).toString("hex");
    return acquireRemoteSession<HostRpcRegistry, HostStreamRpcRegistry>(
      {
        hostId,
        userId: "feed-test",
        hostPublicKey: hostKeyHex,
        hostPqPublicKey: null,
        relayAttachUrl: "wss://relay.test/attach",
        authRecovery: "revalidate",
        authEpoch: epoch,
        openAuth: "session-grant-or-sign-in",
        localGeneration: "",
      },
      interest === undefined
        ? { proactiveWakeEligible: true }
        : { proactiveWakeEligible: true, dialDemand: interest },
      (hasObserver, identityCurrent, dialDemand) =>
        new RemoteSession({
          hostId,
          showsNobodySignedIn: false,
          attachBaseUrl: "wss://relay.test/attach",
          hostStaticPublicKey: hostKey,
          hostStaticPqPublicKey: null,
          grantProvider: async () => {
            grants.set(hostId, (grants.get(hostId) ?? 0) + 1);
            return {
              kind: "ok",
              grant: { grant: hostId, expiresInSeconds: 300 },
            };
          },
          releasedSignOn: null,
          hostToken: () => "token",
          auth: null,
          door: null,
          clock: null,
          rpcRegistry: hostRpcRegistry,
          streamRegistry: hostStreamRpcRegistry,
          webSocketFactory:
            relay?.factory ??
            signals.factory(hostId, createWhatwgStreamWebSocketFactory()),
          hasObserver,
          identityAdmitted: identityCurrent,
          dialDemand,
          requestId: () => crypto.randomUUID(),
          evidence: NO_TRANSPORT_EVIDENCE,
          clientIdentity: TEST_CLIENT_IDENTITY,
          livenessProbe: null,
        }),
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    countWebCrypto();
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    FakeNativeWebSocket.instances.length = 0;
    grants.clear();
    signals = new DialSignals();
  });

  afterEach(async () => {
    retireAllRemoteSessions();
    for (const holder of holders.splice(0)) holder.release();
    for (const socket of FakeNativeWebSocket.instances)
      socket.fireClose(1006, "cleanup");
    await step(0);
    expect(hostDialGate.stats()).toMatchObject({ connecting: 0, queued: 0 });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function fillBackgroundSlots(): Promise<void> {
    for (let i = 0; i < 3; i++)
      holders.push(hostDialGate.acquire("background", () => undefined));
    await Promise.all(holders.map((holder) => holder.granted));
  }

  it("yields a queued first dial when the last observer leaves it lingering", async () => {
    await fillBackgroundSlots();
    const foreground = Array.from({ length: 3 }, () =>
      hostDialGate.acquire("interactive", () => undefined),
    );
    holders.push(...foreground);
    await Promise.all(foreground.map((holder) => holder.granted));
    const view = acquire("lingering", undefined, null, "a");
    const stream = view.subscribe("chat.subscribe", {
      epicId: "task",
      chatId: "chat",
    });
    const dial = await signals.queued("lingering");
    // A view can be released before its stream cleanup. A foreground
    // ticket would take this next release synchronously.
    view.close();
    foreground[0].release();
    expect(hostDialGate.stats().queued).toBe(1);
    holders[0].release();
    await dial.started;
    expect(hostDialGate.stats().connectingBackground).toBe(3);
    stream.close();
  });

  it("promotes a retained chat's queued retry only while selected, without a new subscription", async () => {
    await fillBackgroundSlots();
    const view = acquire("retained", undefined, null, "a");
    const stream = view.subscribe("chat.subscribe", {
      epicId: "task",
      chatId: "chat",
    });
    await (
      await signals.queued("retained")
    ).started;
    const first = FakeNativeWebSocket.instances[0];
    if (!first) throw new Error("missing initial chat dial");
    first.fireClose(1006, "network");
    await vi.advanceTimersByTimeAsync(RECONNECT_INITIAL_BACKOFF_MS);
    const retry = await signals.queued("retained");
    expect(hostDialGate.stats().queued).toBe(1);
    expect(
      holdSelectedRemoteDial("retained", "another-viewer"),
    ).toBeUndefined();

    const release = holdSelectedRemoteDial("retained", "feed-test");
    await retry.started;
    expect(hostDialGate.stats().connectingInteractive).toBe(1);
    expect(grants.get("retained")).toBe(2);
    release?.();
    const second = FakeNativeWebSocket.instances[1];
    if (!second) throw new Error("missing promoted retry");
    second.fireClose(1006, "network");
    await vi.advanceTimersByTimeAsync(2 * RECONNECT_INITIAL_BACKOFF_MS);
    const hidden = await signals.queued("retained");
    expect(hostDialGate.stats().queued).toBe(1);
    holders[0]?.release();
    await hidden.started;
    expect(hostDialGate.stats().connectingBackground).toBe(3);
    stream.close();
    view.close();
  });

  it("restores an unselected chat and delivers frames on its background leg", async () => {
    const relay = new FakeRelayHost();
    relay.floorRpcManifest = { "host.status": { major: 1, minor: 12 } };
    relay.streamManifest = { "chat.subscribe": { major: 1, minor: 8 } };
    const dials = vi.spyOn(relay.factory, "create");
    const view = acquire("restore", undefined, relay, "a");
    const stream = view.subscribe("chat.subscribe", {
      epicId: "task",
      chatId: "chat",
    });
    await relay.received.next(subscribeOf(stream));
    const restored = relay.received.next(subscribeOf(stream));
    relay.dropCurrentConnection();
    await vi.advanceTimersByTimeAsync(0);
    await restored;
    expect(dials.mock.calls.map(([, priority]) => priority)).toEqual([
      "interactive",
      "background",
    ]);
    const id = relay.subscribeStreamIds.at(-1);
    if (id === undefined) throw new Error("missing restored subscription");
    const delivered = Promise.withResolvers<string>();
    stream.onServerFrame((frame) => delivered.resolve(frame.kind));
    await relay.sendStreamFrame(
      id,
      { kind: "pong", hasBinaryPayload: false },
      null,
      QosClass.INTERACTIVE,
    );
    expect(await delivered.promise).toBe("pong");
    stream.close();
    view.close();
  });

  it("withdraws an aborted interactive unary's promotion of an ordinary prefetch", async () => {
    await fillBackgroundSlots();
    const view = acquire("prefetch", undefined, null, "a");
    const stream = view.subscribe(
      "host.notifications.feed.subscribe",
      feedParams,
    );
    const dial = await signals.queued("prefetch");
    const read = (controller: AbortController) =>
      view.sendUnary(
        "epic.getWorkspaceContext",
        { epicId: "task" },
        null,
        controller.signal,
        null,
        undefined,
        false,
        null,
      );
    const cancelled = new AbortController();
    const abandoned = read(cancelled);
    cancelled.abort();
    await expect(abandoned).rejects.toBeInstanceOf(HostRequestAbortedError);
    expect(hostDialGate.stats().queued).toBe(1);
    const selected = new AbortController();
    const pending = read(selected);
    await dial.started;
    expect(hostDialGate.stats().connectingInteractive).toBe(1);
    selected.abort();
    await expect(pending).rejects.toBeInstanceOf(HostRequestAbortedError);
    stream.close();
    view.close();
  });

  it("stops retrying while admission is withdrawn and after the last feed releases", async () => {
    const interest = new FeedInterest();
    const feed = acquire("retry-host", interest, null, "feed-test");
    const stream = new RemoteStreamClient(feed).subscribeAtVersion(
      "host.notifications.feed.subscribe",
      { major: 1, minor: 9 },
      feedParams,
    );
    await (
      await signals.queued("retry-host")
    ).started;
    const first = FakeNativeWebSocket.instances[0];
    if (first === undefined) throw new Error("missing first socket");
    first.fireClose(1006, "network");
    interest.set("waiting");
    await step(20_000);
    expect(grants.get("retry-host")).toBe(1);
    expect(FakeNativeWebSocket.instances).toHaveLength(1);

    interest.set("background");
    await (
      await signals.queued("retry-host")
    ).started;
    expect(grants.get("retry-host")).toBe(2);
    stream.close();
    feed.close();
    const second = FakeNativeWebSocket.instances[1];
    if (second === undefined) throw new Error("missing readmitted socket");
    second.fireClose(1006, "network");
    await step(61_000);
    expect(grants.get("retry-host")).toBe(2);
    expect(FakeNativeWebSocket.instances).toHaveLength(2);
  });

  it.each(["feed", "chat"])(
    "counts host absence only while the %s owns its leg",
    async (owner) => {
      const absence = vi.spyOn(NO_TRANSPORT_EVIDENCE, "reportDialHostAbsent");
      const ended = vi.spyOn(NO_TRANSPORT_EVIDENCE, "reportHostAbsenceEnded");
      const interest = new FeedInterest();
      const feed = acquire("absent", interest, null, "fixture");
      const chat =
        owner === "chat" ? acquire("absent", undefined, null, "fixture") : null;
      const stream = new RemoteStreamClient(feed).subscribeAtVersion(
        "host.notifications.feed.subscribe",
        { major: 1, minor: 9 },
        feedParams,
      );
      await (
        await signals.queued("absent")
      ).started;
      const socket = FakeNativeWebSocket.instances[0];
      if (socket === undefined) throw new Error("missing admitted socket");
      socket.fireOpen();
      socket.fireMessage(
        JSON.stringify({ type: "attach_ack", role: "client", sid: 1 }),
      );
      socket.fireMessage(JSON.stringify({ type: "host_detached" }));
      await step(31_000);
      expect(grants.get("absent")).toBe(1);
      if (chat === null) {
        expect(absence).toHaveBeenCalledTimes(1);
        expect(ended).toHaveBeenCalledTimes(1);
        expect(socket.closed).not.toBeNull();
        interest.set("waiting");
        feed.wake("foreground", null);
        await step(0);
        expect(grants.get("absent")).toBe(1);
        interest.set("background");
        await (
          await signals.queued("absent")
        ).started;
        expect(grants.get("absent")).toBe(2);
      } else {
        expect(absence).toHaveBeenCalledTimes(3);
        expect(ended).not.toHaveBeenCalled();
        expect(socket.closed).toBeNull();
        chat.close();
        expect(ended).toHaveBeenCalledTimes(1);
        await step(31_000);
        expect(grants.get("absent")).toBe(1);
        expect(absence).toHaveBeenCalledTimes(3);
      }
      stream.close();
      feed.close();
    },
  );

  it("promotes the same queued feed dial when chat joins and preserves it after feed release", async () => {
    const feeds = Array.from({ length: 3 }, (_, index) => {
      const interest = new FeedInterest();
      const view = acquire(`host-${index}`, interest, null, "feed-test");
      const stream = new RemoteStreamClient(view).subscribeAtVersion(
        "host.notifications.feed.subscribe",
        { major: 1, minor: 9 },
        feedParams,
      );
      return { view, stream };
    });
    await Promise.all(
      [0, 1, 2].map(
        async (index) => (await signals.queued(`host-${index}`)).started,
      ),
    );
    const fourth = acquire("host-3", new FeedInterest(), null, "feed-test");
    feeds.push({
      view: fourth,
      stream: new RemoteStreamClient(fourth).subscribeAtVersion(
        "host.notifications.feed.subscribe",
        { major: 1, minor: 9 },
        feedParams,
      ),
    });
    const queued = await signals.queued("host-3");
    expect(hostDialGate.stats()).toMatchObject({
      connectingBackground: 3,
      queued: 1,
    });
    expect(FakeNativeWebSocket.instances).toHaveLength(3);
    const chat = acquire("host-3", undefined, null, "feed-test");
    const chatStream = new RemoteStreamClient(chat).subscribe(
      "chat.subscribe",
      { epicId: "epic-1", chatId: "chat-1" },
    );
    await queued.started;
    expect(hostDialGate.stats()).toMatchObject({
      connectingBackground: 3,
      connectingInteractive: 1,
      queued: 0,
    });
    expect(grants.get("host-3")).toBe(1);
    const chatSocket = FakeNativeWebSocket.instances[3];
    if (chatSocket === undefined) throw new Error("missing promoted socket");
    const feed = feeds[3];
    if (feed === undefined) throw new Error("missing feed");
    feed.stream.close();
    feed.view.close();
    await step(0);
    expect(chatSocket.closed).toBeNull();
    expect(FakeNativeWebSocket.instances).toHaveLength(4);
    chatStream.close();
    chat.close();
    for (const other of feeds.slice(0, 3)) {
      other.stream.close();
      other.view.close();
    }
  });

  it.each(["opening", "sent"])(
    "keeps an ordinary unary alive while %s across host selection and feed cleanup",
    async (stage) => {
      const relay = new FakeRelayHost();
      relay.stallOpens = stage === "opening";
      const received = Promise.withResolvers<void>();
      relay.unaryResponseDelayMs = 50;
      relay.unaryResponseFor = () => {
        received.resolve();
        return {
          result: { binding: null, missingWorktreePaths: [] },
          error: null,
        };
      };
      relay.floorRpcManifest = { "host.status": { major: 1, minor: 12 } };
      relay.optionalRpcManifest = {
        "worktree.getBinding": { major: 1, minor: 0 },
      };
      const feed = acquire("unary-host", new FeedInterest(), relay, "a");
      const feedStream = new RemoteStreamClient(feed).subscribeAtVersion(
        "host.notifications.feed.subscribe",
        { major: 1, minor: 9 },
        feedParams,
      );
      const ordinary = acquire("unary-host", undefined, relay, "a");
      let settled = false;
      const pending = ordinary
        .sendUnary(
          "worktree.getBinding",
          { epicId: "epic-1", ownerId: "chat-1", ownerKind: "chat" },
          null,
          null,
          null,
          undefined,
          false,
          null,
        )
        .then(
          (value) => {
            settled = true;
            return { value };
          },
          (error: unknown) => {
            settled = true;
            return { error };
          },
        );
      await relay.waitForOpenCount(1);
      if (stage === "sent") await received.promise;
      // A different selection releases the first view without revoking
      // its identity. An auth epoch change must still retire obsolete work.
      const successor = acquire("other-host", undefined, null, "a");
      ordinary.close();
      feedStream.close();
      feed.close();
      await step(0);
      expect(settled).toBe(false);
      if (stage === "opening") await relay.releaseStalledOpens();
      await received.promise;
      await step(50);
      expect(await pending).toEqual({
        value: { binding: null, missingWorktreePaths: [] },
      });
      expect(relay.unaryRequests).toHaveLength(1);
      successor.close();
    },
  );

  it("demotes a queued feed after chat leaves before any slot is free", async () => {
    const feeds = Array.from({ length: 3 }, (_, index) => {
      const view = acquire(
        `demote-${index}`,
        new FeedInterest(),
        null,
        "feed-test",
      );
      const stream = new RemoteStreamClient(view).subscribeAtVersion(
        "host.notifications.feed.subscribe",
        { major: 1, minor: 9 },
        feedParams,
      );
      return { view, stream };
    });
    await Promise.all(
      [0, 1, 2].map(
        async (index) => (await signals.queued(`demote-${index}`)).started,
      ),
    );
    holders.push(
      ...Array.from({ length: 3 }, () =>
        hostDialGate.acquire("interactive", () => undefined),
      ),
    );
    await Promise.all(holders.map((holder) => holder.granted));

    const feed = acquire("demote-3", new FeedInterest(), null, "feed-test");
    const feedStream = new RemoteStreamClient(feed).subscribeAtVersion(
      "host.notifications.feed.subscribe",
      { major: 1, minor: 9 },
      feedParams,
    );
    const queued = await signals.queued("demote-3");
    expect(hostDialGate.stats()).toMatchObject({
      connectingBackground: 3,
      connectingInteractive: 3,
      queued: 1,
    });
    const chat = acquire("demote-3", undefined, null, "feed-test");
    const chatStream = new RemoteStreamClient(chat).subscribe(
      "chat.subscribe",
      { epicId: "epic-1", chatId: "chat-1" },
    );
    chatStream.close();
    chat.close();
    holders[0]?.release();
    await step(0);
    expect(hostDialGate.stats()).toMatchObject({
      connectingBackground: 3,
      connectingInteractive: 2,
      queued: 1,
    });
    expect(FakeNativeWebSocket.instances).toHaveLength(3);

    const first = FakeNativeWebSocket.instances[0];
    if (first === undefined) throw new Error("missing background socket");
    first.fireOpen();
    await queued.started;
    expect(FakeNativeWebSocket.instances).toHaveLength(4);
    expect(grants.get("demote-3")).toBe(1);
    feedStream.close();
    feed.close();
    for (const other of feeds) {
      other.stream.close();
      other.view.close();
    }
    for (const holder of holders) holder.release();
  });
});
