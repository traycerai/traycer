// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { ProxyConfig } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTunnelSessionPort } from "../../browser-view/remote-network/__tests__/tunnel-test-helpers";

interface FakeSession {
  readonly partition: string;
  readonly proxyConfigs: ProxyConfig[];
  setProxy(config: ProxyConfig): Promise<void>;
  clearStorageData(...args: readonly unknown[]): Promise<void>;
  clearCache(): Promise<void>;
  closeAllConnections(): Promise<void>;
  webRequest: { onHeadersReceived(listener: unknown): void };
}

const state = vi.hoisted(() => ({
  userDataDir: "",
  sessions: new Map<string, FakeSession>(),
  clearHook: null as ((partition: string) => Promise<void>) | null,
}));

function getOrCreateSession(partition: string): FakeSession {
  const existing = state.sessions.get(partition);
  if (existing !== undefined) return existing;
  const created: FakeSession = {
    partition,
    proxyConfigs: [],
    setProxy: async (config) => {
      created.proxyConfigs.push(config);
    },
    clearStorageData: async () => {
      if (state.clearHook !== null) await state.clearHook(partition);
    },
    clearCache: async () => undefined,
    closeAllConnections: async () => undefined,
    webRequest: { onHeadersReceived: () => undefined },
  };
  state.sessions.set(partition, created);
  return created;
}

vi.mock("electron", () => ({
  app: {
    getPath: (): string => state.userDataDir,
  },
  session: {
    fromPartition: (partition: string) => getOrCreateSession(partition),
  },
  safeStorage: {
    encryptString: (text: string) => Buffer.from(text, "utf8"),
    decryptString: (buf: Buffer) => buf.toString("utf8"),
  },
}));

vi.mock("../../app/logger", () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  describeLogError: (error: unknown) => String(error),
}));

vi.mock("../../browser-view/browser-session", () => ({
  ensureBrowserViewSessionForPartition: (partition: string) =>
    getOrCreateSession(partition),
}));

import { initBrowserSavedLogins } from "../../browser-view/storage/browser-saved-logins";
import {
  browserRemotePartitionsFilePath,
  initRemotePartitionStore,
  removeRemotePartitions,
} from "../../browser-view/remote-network/remote-partition-store";
import { RemoteNetworks } from "../../browser-view/remote-network/remote-networks";
import { BrowserSessionsRegistry } from "../browser-sessions-owner";
import type { BrowserSessionsServerFrame } from "@traycer/protocol/host/browser/contracts";
import {
  createRegistryHarness,
  LOCAL_HOST_ENTRY,
} from "./browser-sessions-stream-fixture";

const OPEN_REQUEST = {
  scope: { kind: "epic", epicId: "epic-1" } as const,
  hostId: "host-1",
  identityKey: "identity-1",
};

function snapshotFrame(): BrowserSessionsServerFrame {
  return { kind: "snapshot", hasBinaryPayload: false, sessions: [] };
}

function makePersonalRemoteEntry(hostId: string) {
  const item: HostListItem = {
    hostId,
    displayName: `Remote ${hostId}`,
    platform: "linux",
    kind: "personal",
    publicKey: "a2V5",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatePolicy: "auto",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
    owner: { kind: "user", id: "user-1" },
  };
  return hostListItemToDirectoryEntry(item, "wss://relay.test/remote");
}

describe("BrowserSessionsStream egressContained derivation from RemoteNetworks", () => {
  const activeNetworks: RemoteNetworks[] = [];
  const activeRegistries: BrowserSessionsRegistry[] = [];

  beforeEach(async () => {
    state.userDataDir = await mkdtemp(join(tmpdir(), "egress-contain-"));
    state.sessions.clear();
    state.clearHook = null;
    await initBrowserSavedLogins(join(state.userDataDir, "logins.json"));
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
  });

  afterEach(async () => {
    state.clearHook = null;
    for (const reg of activeRegistries.splice(0)) reg.dispose();
    for (const net of activeNetworks.splice(0)) net.dispose();
    await removeRemotePartitions(() => true);
    await rm(state.userDataDir, { recursive: true, force: true });
  });

  it("derives egressContained strictly from RemoteNetworks + 2.5 support, holds false while upgrading, ignores transient disconnects, and re-announces false on Mode B -> Mode A fallback", async () => {
    const remoteHostId = "remote-host-contain";
    const remoteEntry = makePersonalRemoteEntry(remoteHostId);
    const tunnelSession = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );

    const harness = createRegistryHarness();
    harness.localHostId = "host-1";
    harness.publishDirectoryEntry(remoteHostId, remoteEntry);
    harness.resolveHost = async (hostId) =>
      hostId === remoteHostId ? remoteEntry : LOCAL_HOST_ENTRY;

    const remoteNetworks = new RemoteNetworks({
      userId: () => harness.userId,
      directory: {
        resolve: harness.resolveHost,
        peek: (hostId) =>
          hostId === remoteHostId ? remoteEntry : LOCAL_HOST_ENTRY,
      },
      openSession: () => tunnelSession,
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(remoteNetworks);

    const registry = new BrowserSessionsRegistry({
      ...harness.deps,
      isRemoteDesktopEgressContained: (input) =>
        remoteNetworks.isHostEgressContained(input),
      subscribeRemoteDesktopEgressContainmentChange: (listener) =>
        remoteNetworks.subscribeContainmentChange(listener),
    });
    activeRegistries.push(registry);

    // Ensure Mode A partition first.
    const ensured = await remoteNetworks.ensure(remoteHostId);
    if (ensured.kind !== "ready") throw new Error("expected ready");
    expect(ensured.mode).toBe("direct");

    // Open a 2.5 browser.sessions stream while host does not offer egressTunnel.open.
    const nextClient = harness.nextClient();
    registry.open("window-1", { ...OPEN_REQUEST, hostId: remoteHostId });
    const client = await nextClient;
    const stream = client.sessions[0];
    if (stream === undefined) throw new Error("expected stream session");
    stream.negotiatedSchemaVersion = { major: 2, minor: 5 };
    stream.emitStatus("open");
    stream.emit(snapshotFrame(), null);

    await vi.waitFor(() =>
      expect(stream.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        1,
      ),
    );
    expect(stream.framesOfKind("remoteDesktopLifecycleReady")[0]).toMatchObject(
      {
        kind: "remoteDesktopLifecycleReady",
        desktopWindowId: "window-1",
        egressContained: false,
      },
    );

    // Even if stream advertises egressTunnel.open support, while RemoteNetworks is upgrading (clear pending),
    // egressContained stays false until Mode A -> Mode B upgrade finishes.
    const clearEntered = Promise.withResolvers<void>();
    const clearGate = Promise.withResolvers<void>();
    state.clearHook = async () => {
      clearEntered.resolve();
      await clearGate.promise;
    };

    client.setMethodSupport("supported");
    await new Promise((resolve) => setImmediate(resolve));
    expect(stream.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(1);

    tunnelSession.setReady(true, "supported", "supported");
    await clearEntered.promise;
    await new Promise((resolve) => setImmediate(resolve));
    expect(stream.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(1);

    state.clearHook = null;
    clearGate.resolve();

    await vi.waitFor(() =>
      expect(stream.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        2,
      ),
    );
    expect(stream.framesOfKind("remoteDesktopLifecycleReady")[1]).toMatchObject(
      {
        kind: "remoteDesktopLifecycleReady",
        desktopWindowId: "window-1",
        egressContained: true,
      },
    );

    // Transient disconnect (held -> continued open) must NEVER toggle egressContained.
    stream.emitContinuityStatus("reconnecting", "held");
    stream.emitContinuityStatus("open", "continued");
    await new Promise((resolve) => setImmediate(resolve));
    expect(stream.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(2);

    // Mode B -> Mode A fallback in RemoteNetworks clears containment and re-announces egressContained: false.
    tunnelSession.setReady(true, "supported", "unsupported");
    await vi.waitFor(() =>
      expect(stream.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        3,
      ),
    );
    expect(stream.framesOfKind("remoteDesktopLifecycleReady")[2]).toMatchObject(
      {
        kind: "remoteDesktopLifecycleReady",
        desktopWindowId: "window-1",
        egressContained: false,
      },
    );

    // Re-upgrading back to Mode B re-announces egressContained: true.
    tunnelSession.setReady(true, "supported", "supported");
    await vi.waitFor(() =>
      expect(stream.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        4,
      ),
    );
    expect(stream.framesOfKind("remoteDesktopLifecycleReady")[3]).toMatchObject(
      {
        kind: "remoteDesktopLifecycleReady",
        desktopWindowId: "window-1",
        egressContained: true,
      },
    );

    // Host dropping egressTunnel.open support on the stream also re-announces egressContained: false.
    client.setMethodSupport("unsupported");
    await vi.waitFor(() =>
      expect(stream.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        5,
      ),
    );
    expect(stream.framesOfKind("remoteDesktopLifecycleReady")[4]).toMatchObject(
      {
        kind: "remoteDesktopLifecycleReady",
        desktopWindowId: "window-1",
        egressContained: false,
      },
    );

    // A 2.4 stream never declares egressContained: true even when Mode B is active.
    client.setMethodSupport("supported");
    const nextClient24 = harness.nextClient();
    registry.open("window-2", { ...OPEN_REQUEST, hostId: remoteHostId });
    const client24 = await nextClient24;
    client24.setMethodSupport("supported");
    const stream24 = client24.sessions[0];
    if (stream24 === undefined) throw new Error("expected 2.4 stream");
    stream24.negotiatedSchemaVersion = { major: 2, minor: 4 };
    stream24.emitStatus("open");
    stream24.emit(snapshotFrame(), null);
    await vi.waitFor(() =>
      expect(stream24.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        1,
      ),
    );
    const frame24 = stream24.framesOfKind("remoteDesktopLifecycleReady")[0];
    expect(frame24).toMatchObject({
      kind: "remoteDesktopLifecycleReady",
      desktopWindowId: "window-2",
    });
    expect("egressContained" in (frame24 ?? {})).toBe(false);

    // Local stream never emits remoteDesktopLifecycleReady.
    const nextLocal = harness.nextClient();
    registry.open("window-local", { ...OPEN_REQUEST, hostId: "host-1" });
    const clientLocal = await nextLocal;
    clientLocal.setMethodSupport("supported");
    const streamLocal = clientLocal.sessions[0];
    if (streamLocal === undefined) throw new Error("expected local stream");
    streamLocal.negotiatedSchemaVersion = { major: 2, minor: 5 };
    streamLocal.emitStatus("open");
    streamLocal.emit(snapshotFrame(), null);
    await vi.waitFor(() =>
      expect(
        streamLocal.framesOfKind("electronTabLifecycleReady"),
      ).toHaveLength(1),
    );
    expect(
      streamLocal.framesOfKind("remoteDesktopLifecycleReady"),
    ).toHaveLength(0);
  });
});
