import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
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
  retireAllRemoteSessions,
} from "../active-remote-sessions";
import type { IRemoteSession } from "../remote-session";
import type { RemoteDialInterest } from "../remote-dial-demand";
import { MESSENGER_DIAL_INTEREST } from "../remote-dial-demand";
import { RemoteSession } from "../remote-session";
import { RemoteStreamClient } from "../remote-stream-client";
import { FakeRelayHost, subscribeOf } from "./fake-relay-host";
import { HostRequestAbortedError } from "../../host-messenger";
import type { OpenViewRequest } from "@traycer/protocol/host/open-view";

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

type AcquiredSession = IRemoteSession<
  HostRpcRegistry,
  HostStreamRpcRegistry
> & {
  readonly isIdentityCurrent: () => boolean;
};

interface GrantHold {
  readonly started: () => void;
  readonly release: Promise<void>;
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
  private readonly created = new Map<string, number>();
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
        this.created.set(hostId, (this.created.get(hostId) ?? 0) + 1);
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

  count(hostId: string): number {
    return this.created.get(hostId) ?? 0;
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
  ): AcquiredSession {
    return acquireWithGrantHold(hostId, interest, relay, epoch, undefined);
  }

  function acquireWithGrantHold(
    hostId: string,
    interest: RemoteDialInterest | undefined,
    relay: Pick<FakeRelayHost, "hostStaticPublicKey" | "factory"> | null,
    epoch: string,
    grantHold: GrantHold | undefined,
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
            if (grantHold !== undefined) {
              grantHold.started();
              await grantHold.release;
            }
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

  function openView(windowId: string, generation: number): OpenViewRequest {
    return {
      epicId: "epic-1",
      environmentId: null,
      hostId: "selected-host",
      home: { kind: "cloud" },
      windowId,
      paneId: "pane-1",
      generation,
      resource: { kind: "task" },
      preview: null,
    };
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

  it("keeps a fleet indicator in the background until an interactive call needs the same queued socket", async () => {
    const feeds = [];
    for (let index = 0; index < 4; index += 1) {
      const host = `indicator-${index}`;
      const view = acquire(host, new FeedInterest(), null, "feed-test");
      const stream = new RemoteStreamClient(view).subscribeAtVersion(
        "host.notifications.feed.subscribe",
        { major: 1, minor: 9 },
        feedParams,
      );
      const dial = await signals.queued(host);
      if (index < 3) await dial.started;
      feeds.push({ view, stream, dial });
    }
    const messenger = acquire(
      "indicator-3",
      MESSENGER_DIAL_INTEREST,
      null,
      "feed-test",
    );
    const refresh = new AbortController();
    const indicator = messenger
      .sendUnary(
        "host.notifications.indicatorState",
        { epicIds: ["epic-1"], chatIds: [] },
        null,
        refresh.signal,
        null,
        undefined,
        false,
        null,
      )
      .catch((error: unknown) => error);
    await step(0);
    expect(hostDialGate.stats()).toMatchObject({
      connectingBackground: 3,
      connecting: 3,
      queued: 1,
    });

    const controller = new AbortController();
    const pending = messenger
      .sendUnary(
        "worktree.getBinding",
        { epicId: "epic-1", ownerId: "chat-1", ownerKind: "chat" },
        null,
        controller.signal,
        null,
        undefined,
        false,
        null,
      )
      .catch((error: unknown) => error);
    await feeds[3].dial.started;
    controller.abort();
    expect(await pending).toBeInstanceOf(HostRequestAbortedError);
    expect(grants.get("indicator-3")).toBe(1);
    expect(hostDialGate.stats()).toMatchObject({
      connectingBackground: 3,
      connectingInteractive: 1,
      queued: 0,
    });
    refresh.abort();
    expect(await indicator).toBeInstanceOf(HostRequestAbortedError);
    messenger.close();
    for (const { view, stream } of feeds) {
      stream.close();
      view.close();
    }
  });

  it("starts the delayed opener with twelve relay retries and status, state and chat handshakes held", async () => {
    const feeds = [];
    for (let index = 0; index < 12; index += 1) {
      const hostId = `retry-${index}`;
      const interest = new FeedInterest();
      const view = acquire(hostId, interest, null, "replay");
      const stream = new RemoteStreamClient(view).subscribeAtVersion(
        "host.notifications.feed.subscribe",
        { major: 1, minor: 9 },
        feedParams,
      );
      await (
        await signals.queued(hostId)
      ).started;
      FakeNativeWebSocket.instances[index].fireClose(
        1006,
        "relay dropped first attach",
      );
      interest.set("waiting");
      feeds.push({ hostId, interest, view, stream });
    }
    // Expire the retry timers, then admit each retry in a known order.
    await step(20_000);
    const retries = [];
    for (const { hostId, interest } of feeds) {
      interest.set("background");
      const retry = await signals.queued(hostId);
      if (retries.length < 3) await retry.started;
      retries.push(retry);
      expect(grants.get(hostId)).toBe(2);
    }
    expect(hostDialGate.stats()).toMatchObject({
      connectingBackground: 3,
      connecting: 3,
      queued: 9,
    });

    const grantReady = Promise.withResolvers<void>();
    const minting = Promise.withResolvers<void>();
    const relay = new FakeRelayHost();
    relay.floorRpcManifest = { "host.status": { major: 1, minor: 12 } };
    relay.streamManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const selected = acquireWithGrantHold(
      "selected-host",
      undefined,
      {
        hostStaticPublicKey: relay.hostStaticPublicKey,
        factory: signals.factory(
          "selected-host",
          createWhatwgStreamWebSocketFactory(),
        ),
      },
      "replay",
      {
        started: minting.resolve,
        release: grantReady.promise,
      },
    );
    const request = openView("window-1", 1);
    const opening = new RemoteStreamClient(selected).subscribeAtVersion(
      "epic.openView",
      { major: 1, minor: 0 },
      request,
    );
    const openingReceived = relay.received.next(subscribeOf(opening));
    await minting.promise;
    const status = acquire("ordinary-status", undefined, null, "replay");
    const state = acquire("ordinary-state", undefined, null, "replay");
    const chat = acquire("ordinary-chat", undefined, null, "replay");
    const statusStream = new RemoteStreamClient(status).subscribe(
      "epic.status.subscribe",
      { epicId: "epic-1" },
    );
    const stateStream = new RemoteStreamClient(state).subscribe(
      "epic.state.subscribe",
      { epicId: "epic-1", resume: null },
    );
    const chatStream = new RemoteStreamClient(chat).subscribe(
      "chat.subscribe",
      { epicId: "epic-1", chatId: "chat-1" },
    );
    const ordinary = await Promise.all(
      ["ordinary-status", "ordinary-state", "ordinary-chat"].map((id) =>
        signals.queued(id),
      ),
    );
    await step(50);
    expect(hostDialGate.stats()).toEqual({
      connectingBackground: 3,
      connectingInteractive: 2,
      connecting: 5,
      queued: 10,
    });
    expect(FakeNativeWebSocket.instances).toHaveLength(17);

    grantReady.resolve();
    await (
      await signals.queued("selected-host")
    ).started;
    expect(hostDialGate.stats()).toEqual({
      connectingBackground: 3,
      connectingInteractive: 3,
      connecting: 6,
      queued: 10,
    });
    expect(FakeNativeWebSocket.instances).toHaveLength(18);
    expect(
      FakeNativeWebSocket.instances
        .slice(12)
        .every((socket) => socket.closed === null),
    ).toBe(true);
    expect(grants.get("selected-host")).toBe(1);
    expect(signals.count("selected-host")).toBe(1);

    // Connect only the opener to a relay peer. Keep the ordinary sockets held
    // while the real control subscription goes through attach and negotiation.
    const openerSocket = FakeNativeWebSocket.instances[17];
    const peer = relay.factory.create(openerSocket.url, "opening");
    openerSocket.onTextSend = (data) => peer.send(data);
    openerSocket.onBinarySend = (data) => peer.send(data);
    peer.onopen = () => openerSocket.fireOpen();
    peer.onmessage = ({ data }) => openerSocket.fireMessage(data);
    await openingReceived;
    expect(relay.subscribeParams).toEqual([request]);
    await Promise.all(ordinary.map(({ started }) => started));
    const heldOrdinary = FakeNativeWebSocket.instances.filter((socket) =>
      new URL(socket.url).searchParams.get("grant")?.startsWith("ordinary-"),
    );
    expect(heldOrdinary).toHaveLength(3);
    for (const socket of heldOrdinary) {
      expect(socket.closed).toBeNull();
      expect(socket.sentBinary).toHaveLength(0);
    }
    expect(hostDialGate.stats()).toMatchObject({
      connecting: 6,
      connectingBackground: 3,
      queued: 9,
    });
    // A background completion must also make progress.
    FakeNativeWebSocket.instances[12].fireOpen();
    await retries[3].started;
    expect(hostDialGate.stats()).toMatchObject({
      connecting: 6,
      connectingBackground: 3,
      queued: 8,
    });
    for (const stream of [opening, statusStream, stateStream, chatStream])
      stream.close();
    for (const owner of [selected, status, state, chat]) owner.close();
    for (const { view, stream } of feeds) {
      stream.close();
      view.close();
    }
    peer.close(1000, "test finished");
  });

  it("keeps the same queued relay promoted when focus passes to a second window", async () => {
    for (let i = 0; i < 6; i++) {
      const ticket = hostDialGate.acquire(
        i < 3 ? "background" : "interactive",
        () => undefined,
      );
      holders.push(ticket);
      await ticket.granted;
    }
    const host = "selected-host";
    const feed = acquire(host, new FeedInterest(), null, "replay");
    const feedStream = new RemoteStreamClient(feed).subscribeAtVersion(
      "host.notifications.feed.subscribe",
      { major: 1, minor: 9 },
      feedParams,
    );
    const queued = await signals.queued(host);
    const windowOne = acquire(host, undefined, null, "replay");
    const opening = new RemoteStreamClient(windowOne).subscribeAtVersion(
      "epic.openView",
      { major: 1, minor: 0 },
      openView("window-1", 1),
    );
    const windowTwo = acquire(host, undefined, null, "replay");
    const sibling = new RemoteStreamClient(windowTwo).subscribeAtVersion(
      "epic.openView",
      { major: 1, minor: 0 },
      openView("window-2", 2),
    );
    opening.close();
    windowOne.close();
    const ordinary = hostDialGate.acquire("interactive", () => undefined);
    holders.push(ordinary);
    holders[3].release();
    await queued.started;
    expect(signals.count(host)).toBe(1);
    expect(grants.get(host)).toBe(1);
    expect(hostDialGate.stats()).toMatchObject({ connecting: 6, queued: 1 });
    sibling.close();
    windowTwo.close();
    feedStream.close();
    feed.close();
    await ordinary.granted;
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
