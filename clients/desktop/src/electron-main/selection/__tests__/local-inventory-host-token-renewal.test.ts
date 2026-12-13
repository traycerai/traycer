import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostInventoryStreamClient } from "@traycer-clients/shared/host-transport/host-inventory-stream-client";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { startHostTokenRenewals } from "@traycer-clients/shared/auth/host-token-renewals";
import {
  FakeNativeWebSocket,
  liveBearer,
  newProvider,
  openAckFrame,
  sentFramesOfKind,
  settle,
  signIn,
  USER_A,
} from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import { createLocalHostInventoryStreamClient } from "../local-host-inventory-subscription";

const NOW = 10_000_000;
const LEAD_MS = 10 * 60_000;
const HELD_TOKEN = "main-host-token";
const SIGN_IN_TOKEN = "main-sign-in-token";
const HOST = { ...mockLocalHostEntry, version: "9.9.9" };

let closers: Array<() => void> = [];

/**
 * Main's own composition, no window: a real token source whose held token
 * ends `endsInMs` from now, main's inventory stream to this computer's host
 * over it, and main's renewals for that host. Each mint answers a new bearer
 * ending at `mintedEnd(heldEndsAt)`.
 */
async function mainWithOpenInventory(
  endsInMs: number,
  mintedEnd: (heldEndsAt: number) => number,
): Promise<{
  readonly heldEndsAt: number;
  readonly tokens: HostTokenSource;
  readonly socket: FakeNativeWebSocket;
  readonly mintedFor: readonly string[];
  readonly wake: () => void;
}> {
  const provider = newProvider();
  signIn(provider, USER_A, SIGN_IN_TOKEN);
  const mintedFor: string[] = [];
  const heldEndsAt = Date.now() + endsInMs;
  const tokens = createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: (hostId) => {
      mintedFor.push(hostId);
      return Promise.resolve({
        kind: "ok",
        token: {
          token: `renewed-host-token-${mintedFor.length}`,
          expiresAtMs: mintedEnd(heldEndsAt),
        },
      });
    },
    signIn: (userId) => (userId === USER_A ? SIGN_IN_TOKEN : null),
    now: () => Date.now(),
  });
  await tokens.whenLoaded();
  await tokens.adopt(
    USER_A,
    HOST.hostId,
    { token: HELD_TOKEN, expiresAtMs: heldEndsAt },
    tokens.era(USER_A),
    () => true,
  );
  const websocketUrl = HOST.websocketUrl;
  if (websocketUrl === null) throw new Error("the mock host has no URL");
  const endpoint = { hostId: HOST.hostId, websocketUrl, version: HOST.version };
  const stream = createLocalHostInventoryStreamClient({
    hostTokens: tokens,
    localHost: () => endpoint,
    bearer: liveBearer(provider),
    appVersion: "1.0.0-test",
  })(endpoint, USER_A);
  if (stream === null) throw new Error("inventory stream did not build");
  const statuses: string[] = [];
  const inventory = new HostInventoryStreamClient({
    wsStreamClient: stream,
    callbacks: {
      onSnapshot: () => undefined,
      onConnectionStatus: (status) => {
        statuses.push(status);
      },
    },
  });
  let resumed: () => void = () => undefined;
  const stopRenewals = startHostTokenRenewals({
    tokens,
    userId: () => USER_A,
    localHostId: () => HOST.hostId,
    onAuthChanged: () => () => undefined,
    onLocalHostChanged: () => () => undefined,
    onSystemResumed: (listener) => {
      resumed = listener;
      return () => undefined;
    },
  });
  closers.push(() => {
    stopRenewals();
    inventory.close();
    stream.close("test complete");
  });

  await vi.waitFor(() => expect(FakeNativeWebSocket.instances).toHaveLength(1));
  const socket = FakeNativeWebSocket.instances[0];
  if (socket === undefined) throw new Error("inventory socket missing");
  // A live host answers every heartbeat, so the stream stays open for as
  // long as the test runs the clock.
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    send(data);
    if (typeof data !== "string") return;
    if (sentFrameKind(data) === "ping")
      queueMicrotask(() => {
        socket.fireMessage(
          JSON.stringify({ kind: "pong", hasBinaryPayload: false }),
        );
      });
  };
  socket.fireOpen();
  await vi.waitFor(() =>
    expect(sentFramesOfKind(socket, "open")).toHaveLength(1),
  );
  expect(sentFramesOfKind(socket, "open")[0]?.token).toBe(HELD_TOKEN);
  socket.fireMessage(openAckFrame(["credentialUpdate"], null));
  await vi.waitFor(() => expect(statuses).toContain("open"));
  return {
    heldEndsAt,
    tokens,
    socket,
    mintedFor,
    wake: () => {
      resumed();
    },
  };
}

function sentFrameKind(data: string): unknown {
  const frame: unknown = JSON.parse(data);
  return typeof frame === "object" && frame !== null
    ? Reflect.get(frame, "kind")
    : undefined;
}

function credentialUpdates(socket: FakeNativeWebSocket): readonly unknown[] {
  return sentFramesOfKind(socket, "credentialUpdate").map(
    (frame) => frame.token,
  );
}

describe("main's host-token renewal ahead of exp", () => {
  beforeEach(() => {
    closers = [];
    vi.useFakeTimers({ now: NOW });
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    FakeNativeWebSocket.instances.length = 0;
  });

  afterEach(async () => {
    for (const close of closers) close();
    processReleasedHosts.forgetAll();
    for (const socket of FakeNativeWebSocket.instances)
      socket.fireClose(1006, "test teardown");
    await settle();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("puts a renewed token on main's open stream in place before the held one ends, and again on wake", async () => {
    const main = await mainWithOpenInventory(
      LEAD_MS + 10 * 60_000,
      () => Date.now() + 60 * 60_000,
    );
    // A computer main holds no connection to: its token is bought when it
    // is next opened, however close its end.
    await main.tokens.adopt(
      USER_A,
      "unopened-computer",
      { token: "unopened-token", expiresAtMs: Date.now() + 60_000 },
      main.tokens.era(USER_A),
      () => true,
    );

    // The initial stream setup has finished; the deadline check below must
    // observe only time explicitly advanced by this test.
    await vi.advanceTimersByTimeAsync(
      main.heldEndsAt - LEAD_MS - Date.now() - 1,
    );
    expect(main.mintedFor).toEqual([]);
    expect(credentialUpdates(main.socket)).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(credentialUpdates(main.socket)).toEqual(["renewed-host-token-1"]);
    expect(main.mintedFor).toEqual([HOST.hostId]);
    expect(main.socket.closed).toBeNull();
    expect(FakeNativeWebSocket.instances).toHaveLength(1);

    // A sleep: wall time moves into the renewed token's lead window while
    // the timer does not, and the wake re-evaluates at once. (The stream's
    // own wake handling may redial after a sleep this long; that is not what
    // this asserts.)
    vi.setSystemTime(Date.now() + 60 * 60_000 - LEAD_MS + 1);
    main.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(credentialUpdates(main.socket)).toEqual([
      "renewed-host-token-1",
      "renewed-host-token-2",
    ]);

    expect(main.mintedFor).toEqual([HOST.hostId, HOST.hostId]);
  });

  it("renews a token authn cannot extend once per cooldown, and puts each mint on the stream once", async () => {
    // Capped by the sign-in's end: every mint is a new bearer with the
    // held token's own end, still inside the lead.
    const main = await mainWithOpenInventory(
      LEAD_MS + 10 * 60_000,
      (heldEndsAt) => heldEndsAt,
    );

    await vi.advanceTimersByTimeAsync(main.heldEndsAt - LEAD_MS - Date.now());
    expect(main.mintedFor).toEqual([HOST.hostId]);
    expect(credentialUpdates(main.socket)).toEqual(["renewed-host-token-1"]);

    await vi.advanceTimersByTimeAsync(59_999);
    expect(main.mintedFor).toEqual([HOST.hostId]);
    expect(credentialUpdates(main.socket)).toEqual(["renewed-host-token-1"]);

    // The cooldown ends at 60 s; the renewal it frees runs on the next tick.
    await vi.advanceTimersByTimeAsync(2);
    expect(main.mintedFor).toEqual([HOST.hostId, HOST.hostId]);
    expect(credentialUpdates(main.socket)).toEqual([
      "renewed-host-token-1",
      "renewed-host-token-2",
    ]);
  });
});
