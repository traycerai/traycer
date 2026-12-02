/**
 * The app's local door on the computer's own row asks a held computer for the
 * previous-account card with the recovery probe and then the person's sign-in,
 * and never spends a host-token mint on it; a row whose URL is not the computer's
 * own published one gets the ordinary host-token path.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import {
  buildRuntimeHostMessenger,
  type RuntimeHostMessengerBinding,
} from "../host-messenger";

const localEntry: HostDirectoryEntry = {
  hostId: "local-host",
  label: "This machine",
  kind: "local",
  websocketUrl: "ws://127.0.0.1:9/rpc",
  version: "1.0.0",
  transportDialability: "dialable",
};

const bearer = {
  getBearerToken: () => "sign-in-made-up",
  identity: { userId: "user-1" },
};

interface EventLike {
  readonly type?: string;
  readonly data?: string;
  readonly code?: number;
  readonly reason?: string;
  readonly wasClean?: boolean;
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  private static instanceWaiters: Array<(socket: FakeWebSocket) => void> = [];

  private readonly listeners = new Map<
    string,
    Set<(event: EventLike) => void>
  >();
  private readonly sendWaiters: Array<
    (frame: Record<string, unknown>) => void
  > = [];

  static nextInstance(): Promise<FakeWebSocket> {
    return new Promise((resolve) => {
      FakeWebSocket.instanceWaiters.push(resolve);
    });
  }

  static reset(): void {
    FakeWebSocket.instances = [];
    FakeWebSocket.instanceWaiters = [];
  }

  constructor(_url: string) {
    FakeWebSocket.instances.push(this);
    FakeWebSocket.instanceWaiters.shift()?.(this);
  }

  addEventListener(type: string, handler: (event: EventLike) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(handler);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, handler: (event: EventLike) => void): void {
    this.listeners.get(type)?.delete(handler);
  }

  send(data: string): void {
    const parsed: unknown = JSON.parse(data);
    const frame: Record<string, unknown> =
      typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? Object.fromEntries(Object.entries(parsed))
        : {};
    for (const resolve of this.sendWaiters.splice(0)) resolve(frame);
  }

  nextSend(): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      this.sendWaiters.push(resolve);
    });
  }

  close(code: number, reason: string): void {
    this.emit("close", { code, reason, wasClean: true });
  }

  emit(type: string, event: EventLike): void {
    for (const handler of this.listeners.get(type) ?? []) handler(event);
  }
}

async function openFrame(
  socket: FakeWebSocket,
): Promise<Record<string, unknown>> {
  const sent = socket.nextSend();
  socket.emit("open", { type: "open" });
  return sent;
}

function mintCounter() {
  const counts = { mints: 0 };
  const hostTokens = createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: () => {
      counts.mints += 1;
      return Promise.resolve({ kind: "unavailable", detail: "authn offline" });
    },
    signIn: () => bearer.getBearerToken(),
    now: () => Date.now(),
  });
  return { counts, hostTokens };
}

function messengerFor(row: HostDirectoryEntry) {
  const { counts, hostTokens } = mintCounter();
  const binding = buildRuntimeHostMessenger<typeof hostRpcRegistry>({
    confirmRowBeforeSignIn: () => Promise.resolve(true),
    registry: hostRpcRegistry,
    resolveTarget: (hostId) => (hostId === row.hostId ? row : null),
    auth: null,
    authnBaseUrl: "https://authn.invalid",
    hostTokens,
    requestId: () => "req-card",
    onRemoteAvailabilityRecovered: () => undefined,
    onRemoteSessionTerminal: () => undefined,
  });
  return { counts, binding };
}

function readCard(
  binding: RuntimeHostMessengerBinding<typeof hostRpcRegistry>,
  websocketUrl: string,
) {
  return binding.messenger.request(
    "host.previousAccount.read",
    {},
    {
      replayMustBeKeyed: false,
      requiredHostMethodVersion: null,
      idempotencyKey: null,
      authority: {
        endpoint: { hostId: localEntry.hostId, websocketUrl },
        bearer,
        abortSignal: new AbortController().signal,
      },
    },
  );
}

const OWNER_SIGN_IN_OFFER = JSON.stringify({
  kind: "fatalError",
  details: {
    code: "UNAUTHORIZED",
    reason:
      "No host-only token was presented: this door takes the owner's sign-in",
    incompatibleMethods: null,
    upgradeGuidance: null,
    retryable: false,
    doorReason: "owner_sign_in",
  },
});

describe("the app's local door and the previous-account card", () => {
  afterEach(() => {
    FakeWebSocket.reset();
    vi.unstubAllGlobals();
  });

  it("probes without the sign-in, sends it once the host offers it, and mints no host token", async () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const { counts, binding } = messengerFor(localEntry);
    const first = FakeWebSocket.nextInstance();
    const pending = readCard(binding, "ws://127.0.0.1:9/rpc");
    pending.catch(() => undefined);

    const firstSocket = await first;
    const probe = await openFrame(firstSocket);
    const second = FakeWebSocket.nextInstance();
    firstSocket.emit("message", { data: OWNER_SIGN_IN_OFFER });
    const signedIn = await openFrame(await second);

    expect(probe.token).toBe(NO_HOST_TOKEN_PROBE);
    expect(signedIn.token).toBe("sign-in-made-up");
    expect(counts.mints).toBe(0);
  });

  it("takes the ordinary host-token path when the URL is not the row's own", async () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const { counts, binding } = messengerFor(localEntry);
    const first = FakeWebSocket.nextInstance();
    const pending = readCard(binding, "ws://127.0.0.1:10/rpc");
    pending.catch(() => undefined);

    const firstSocket = await first;
    await openFrame(firstSocket);
    firstSocket.emit("message", { data: OWNER_SIGN_IN_OFFER });
    await pending.then(
      () => undefined,
      () => undefined,
    );

    expect(counts.mints).toBeGreaterThan(0);
  });
});
