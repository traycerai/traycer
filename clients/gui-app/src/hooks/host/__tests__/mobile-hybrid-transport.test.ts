import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import type { BearerSourceProvider } from "@traycer-clients/shared/auth/bearer-source";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { buildHostStreamClient } from "@/hooks/host/use-host-stream-client-for";

type SocketEventListener = EventListenerOrEventListenerObject;

let onSocketCreated: ((socket: PhoneWebSocket) => void) | null = null;
let onBinarySent: ((frame: Uint8Array) => void) | null = null;

class PhoneWebSocket {
  binaryType = "blob";
  readyState = 0;
  private readonly listeners = new Map<string, SocketEventListener[]>();

  constructor(readonly url: string) {
    onSocketCreated?.(this);
  }

  addEventListener(type: string, listener: SocketEventListener): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  send(data: string | ArrayBuffer | ArrayBufferView | Blob): void {
    if (typeof data === "string") return;
    if (data instanceof Uint8Array) {
      onBinarySent?.(data);
      return;
    }
    if (data instanceof ArrayBuffer) {
      onBinarySent?.(new Uint8Array(data));
      return;
    }
    throw new Error("unexpected binary websocket payload type");
  }

  close(_code: number, _reason: string): void {
    this.readyState = 3;
    this.dispatch("close", new CloseEvent("close", { code: 1000 }));
  }

  open(): void {
    this.readyState = 1;
    this.dispatch("open", new Event("open"));
  }

  receive(data: string): void {
    this.dispatch("message", new MessageEvent("message", { data }));
  }

  private dispatch(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === "function") listener(event);
      else listener.handleEvent(event);
    }
  }
}

function directoryRow(pqPublicKey: string | null) {
  const host: HostListItem = {
    hostId: `phone-${pqPublicKey === null ? "keyless" : "keyed"}`,
    displayName: "Phone target",
    platform: "iOS",
    kind: "personal",
    publicKey: staticKeyHex("phone-shared-transport"),
    pqPublicKey,
    createdAt: "2026-12-11T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
  };
  return hostListItemToDirectoryEntry(host, "wss://relay.test/attach");
}

async function firstPhoneHandshakeMessageSize(
  pqPublicKey: string | null,
): Promise<number> {
  let resolveSocket = (_socket: PhoneWebSocket): void => undefined;
  const socketCreated = new Promise<PhoneWebSocket>((resolve) => {
    resolveSocket = resolve;
  });
  let resolveFirstBinary = (_frame: Uint8Array): void => undefined;
  const firstBinarySent = new Promise<Uint8Array>((resolve) => {
    resolveFirstBinary = resolve;
  });
  onSocketCreated = resolveSocket;
  onBinarySent = resolveFirstBinary;

  vi.stubGlobal("WebSocket", PhoneWebSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            grant: "relay-grant",
            role: "client",
            expires_in: 300,
            session_grant: "host-token",
            session_grant_expires_in: 3_600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    ),
  );
  vi.useFakeTimers();

  const bearer: BearerSourceProvider = () => ({
    getBearerToken: () => "phone-user-token",
    identity: { userId: "phone-user" },
  });
  const tokens = createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: () => Promise.resolve({ kind: "no-sign-in" }),
    signIn: null,
    now: () => Date.now(),
  });
  const target = directoryRow(pqPublicKey);
  const client = buildHostStreamClient({
    target,
    endpoint: () => ({
      hostId: target.hostId,
      websocketUrl: target.websocketUrl,
    }),
    bearer,
    cloudAuthorized: () => true,
    authnBaseUrl: "https://authn.test",
    auth: null,
    hostTokens: tokens,
    userId: "phone-user",
    proactiveWakeEligible: false,
    autoStart: true,
    watchHostTokens: false,
  });
  if (client === null) throw new Error("phone transport was refused");

  const socket = await socketCreated;
  socket.open();
  socket.receive(
    JSON.stringify({
      type: "attach_ack",
      role: "client",
      sid: 1,
      resumeKey: null,
    }),
  );
  const firstBinary = await firstBinarySent;
  client.close("phone-hybrid-test");
  retireAllRemoteSessions();
  onSocketCreated = null;
  onBinarySent = null;
  return firstBinary.byteLength;
}

afterEach(() => {
  onSocketCreated = null;
  onBinarySent = null;
  retireAllRemoteSessions();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the phone's shared remote stream transport", () => {
  it("uses X-Wing for a directory row with K", async () => {
    expect(await firstPhoneHandshakeMessageSize(pqKeyWire("phone-xwing"))).toBe(
      2384,
    );
  });

  it("uses Noise-NK for a keyless 2.0.0 row", async () => {
    expect(await firstPhoneHandshakeMessageSize(null)).toBe(48);
  });
});
