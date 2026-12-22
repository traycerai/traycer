import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { act } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  findLease,
  fleetHost,
  type FakeAuthorityClock,
  type TestAuthority,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import {
  EFFECTIVE_HOST_POST_SESSION_CEILING_MS,
  LOCAL_ENSURE_RETRY_COOLDOWN_MS,
  RETURN_TO_TARGET_STABILITY_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";
import { forgetLocalDiscovery } from "@traycer-clients/shared/host-transport/remote/local-fallback-stream-client";
import { FakeNativeWebSocket } from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import {
  FAKE_TIMERS,
  mountRuntimeWindow,
  USER_ID,
} from "./host-runtime-relay-fixture";
import { WATCH_POOL_BASE_URL } from "./relay-factory-harness";
import { HostStreamProvider } from "@/lib/host";
import { NotificationsSessionProvider } from "@/providers/notifications-session-provider";
import { resetHostStreamClientCacheForTest } from "@/lib/host/host-stream-client-cache";
import { retireAllRemoteSessionsAndDiscovery } from "@/lib/host/session-retirement";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { installAuthValidationFetch } from "../../../__tests__/test-browser-apis";

const LOCAL_ID = "local-l";
const POOL_SESSION_ID = "pool-1";
const LOCAL_HOST_TOKEN = "local-host-token-1";

function localSnapshot(pid: number, port: number): LocalHostSnapshot {
  return {
    hostId: LOCAL_ID,
    pid,
    websocketUrl: `ws://127.0.0.1:${port}`,
    version: "2.0.0",
    systemHostName: "my-mac",
    displayName: "My Mac",
    availability: "available",
  };
}

class LocalDesktopRunnerHost extends MockRunnerHost {
  override readonly poolBaseUrl = WATCH_POOL_BASE_URL;

  constructor(initialLocalHost: LocalHostSnapshot) {
    super({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "https://authn.traycer.invalid",
      localHost: initialLocalHost,
      lastKnownLocalHostId: LOCAL_ID,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: true,
      traycerCli: undefined,
    });
  }
}

/** This computer's host as its stream socket shows it: it admits a dial while up and refuses one while down. */
class FakeLocalHostSocket extends FakeNativeWebSocket {
  static localAvailable = true;
  static currentHostInstanceId = "local-instance-1";
  static readonly activeLocalSockets = new Set<FakeLocalHostSocket>();

  constructor(url: string) {
    super(url);
    if (!url.startsWith("ws://127.0.0.1:")) return;
    if (!FakeLocalHostSocket.localAvailable) {
      queueMicrotask(() => {
        this.fireClose(1006, "ECONNREFUSED");
      });
      return;
    }
    FakeLocalHostSocket.activeLocalSockets.add(this);
    this.onTextSend = (raw) => {
      const frame = JSON.parse(raw) as { readonly kind: string };
      if (frame.kind === "open") {
        this.answer({
          kind: "openAck",
          manifest: buildStreamManifest(
            hostStreamRpcRegistry,
            SERVES_EVERY_INSTALLED_MAJOR,
          ),
          capabilities: [],
          hostCredentialState: "active",
          hostInstanceId: FakeLocalHostSocket.currentHostInstanceId,
        });
      } else if (frame.kind === "ping") {
        this.answer({ kind: "pong", hasBinaryPayload: false });
      }
    };
    queueMicrotask(() => {
      if (this.isConnected()) this.fireOpen();
    });
  }

  private isConnected(): boolean {
    return (
      this.closed === null && FakeLocalHostSocket.activeLocalSockets.has(this)
    );
  }

  private answer(frame: object): void {
    queueMicrotask(() => {
      if (this.isConnected()) this.fireMessage(JSON.stringify(frame));
    });
  }

  static killActiveSockets(sendFinalStop: boolean): void {
    FakeLocalHostSocket.localAvailable = false;
    for (const socket of [...FakeLocalHostSocket.activeLocalSockets]) {
      FakeLocalHostSocket.activeLocalSockets.delete(socket);
      if (sendFinalStop) {
        socket.fireMessage(
          JSON.stringify({
            kind: "fatalError",
            details: {
              code: "HOST_STOPPING",
              reason: "Host stopping",
              incompatibleMethods: null,
              upgradeGuidance: null,
              retryable: true,
              finalStop: {
                hostInstanceId: FakeLocalHostSocket.currentHostInstanceId,
              },
            },
          }),
        );
      }
      socket.fireClose(1006, "host-stopped");
    }
  }
}

let clock: FakeAuthorityClock;
let authority: TestAuthority;
let closeWindow: (() => void) | null;
let restoreFetch: () => void;
let ensureCalls: number;

function registryTwinRow(): RemoteHostDirectoryEntry {
  const base = remoteEntry(LOCAL_ID, null);
  return {
    ...base,
    owner: { kind: "user", id: USER_ID },
    transportDialability: "not-dialable",
    relayFuseGrace: false,
    remoteStatus: {
      ...base.remoteStatus,
      connectivity: "offline",
    },
  };
}

const STEP_MS = 1_000;

/** Moves the engine's clock and the app's timers together, never more than one step apart. */
async function advance(ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += STEP_MS) {
    await act(async () => {
      clock.advance(STEP_MS);
      await vi.advanceTimersByTimeAsync(STEP_MS);
    });
  }
}

function servingPeer() {
  return authority.engine.snapshot().servingPeer;
}

function localLease() {
  return findLease(authority.engine.snapshot().leases, LOCAL_ID);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: [...FAKE_TIMERS] });
  vi.stubGlobal("WebSocket", FakeLocalHostSocket);
  FakeNativeWebSocket.instances.length = 0;
  FakeLocalHostSocket.localAvailable = true;
  FakeLocalHostSocket.currentHostInstanceId = "local-instance-1";
  FakeLocalHostSocket.activeLocalSockets.clear();
  clock = createFakeAuthorityClock(Date.now());
  closeWindow = null;
  ensureCalls = 0;
  restoreFetch = installAuthValidationFetch();
  authority = createTestAuthority({
    initialFleet: {
      identityGeneration: 0,
      localHostId: LOCAL_ID,
      hosts: [fleetHost(LOCAL_ID, "local")],
    },
    initialIdentityKey: USER_ID,
    clock,
    poolConfigured: true,
    localHostEnsure: {
      ensureReady: () => {
        ensureCalls += 1;
        return Promise.resolve(
          FakeLocalHostSocket.localAvailable
            ? { ok: true }
            : { ok: false, reason: "host is down", deferred: false },
        );
      },
    },
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: {
      userId: USER_ID,
      username: "test-user",
    },
  });
});

afterEach(() => {
  closeWindow?.();
  cleanup();
  poolSessionPresence.sessionLost(POOL_HOST_ID, POOL_SESSION_ID);
  retireAllRemoteSessionsAndDiscovery();
  forgetLocalDiscovery();
  resetHostStreamClientCacheForTest();
  restoreFetch();
  authority.dispose();
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A window with only the app-wide notifications feed mounted, served by this computer. */
async function openWindowServedByThisComputer(): Promise<LocalDesktopRunnerHost> {
  const runner = new LocalDesktopRunnerHost(localSnapshot(1001, 45100));
  await runner.tokenStore.signIn(
    { token: "user-token", refreshToken: "user-token-refresh" },
    { id: USER_ID, email: "test@example.com", name: "Test User" },
  );
  await runner.hostTokens.adopt(
    USER_ID,
    LOCAL_ID,
    { token: LOCAL_HOST_TOKEN, expiresAtMs: Date.now() + 3_600_000 },
    runner.hostTokens.era(USER_ID),
    () => true,
  );
  const mounted = await mountRuntimeWindow({
    runnerHost: runner,
    authority,
    rows: () => [registryTwinRow()],
    awaitedHostId: LOCAL_ID,
    children: (
      <HostStreamProvider>
        <NotificationsSessionProvider navigate={() => Promise.resolve()}>
          {null}
        </NotificationsSessionProvider>
      </HostStreamProvider>
    ),
    onBinding: () => undefined,
  });
  closeWindow = mounted.unmount;
  act(() => {
    poolSessionPresence.sessionEstablished(POOL_HOST_ID, POOL_SESSION_ID);
  });
  await advance(STEP_MS);
  expect(servingPeer()).toEqual({ kind: "computer", hostId: LOCAL_ID });
  return runner;
}

function takeLocalHostDown(
  runner: LocalDesktopRunnerHost,
  sendFinalStop: boolean,
): void {
  act(() => {
    FakeLocalHostSocket.killActiveSockets(sendFinalStop);
    runner.setLocalHost(null);
  });
}

function bringLocalHostBack(runner: LocalDesktopRunnerHost): void {
  FakeLocalHostSocket.currentHostInstanceId = "local-instance-2";
  FakeLocalHostSocket.localAvailable = true;
  act(() => {
    runner.setLocalHost(localSnapshot(2002, 45101));
  });
}

function expectServedByPoolWithLocalOffline(): void {
  expect(servingPeer()).toEqual({ kind: "pool" });
  expect(localLease()).toEqual({
    hostId: LOCAL_ID,
    status: "dead",
    dead: { reason: "offline" },
  });
}

/** The feed's session opens within the first step, and the return window runs from there. */
async function expectReturnAfterStabilityWindow(): Promise<void> {
  await advance(STEP_MS);
  expect(localLease()?.status).toBe("ready");
  await advance(RETURN_TO_TARGET_STABILITY_MS - STEP_MS);
  expect(servingPeer()).toEqual({ kind: "pool" });
  await advance(STEP_MS);
  expect(servingPeer()).toEqual({ kind: "computer", hostId: LOCAL_ID });
}

describe("the window's return to this computer with no chat or terminal open", () => {
  it("returns from the pool once this computer has been back for the stability window after a crash", async () => {
    const runner = await openWindowServedByThisComputer();

    takeLocalHostDown(runner, false);
    await advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS + 60_000);
    expectServedByPoolWithLocalOffline();

    bringLocalHostBack(runner);
    await expectReturnAfterStabilityWindow();
  });

  it("returns after a clean stop and asks for no further ensure once this computer is back", async () => {
    const runner = await openWindowServedByThisComputer();
    const callsBeforeStop = ensureCalls;

    takeLocalHostDown(runner, true);
    await advance(2 * LOCAL_ENSURE_RETRY_COOLDOWN_MS + 5_000);
    expectServedByPoolWithLocalOffline();
    // One ensure at the stop, then one as each of the two cooldowns ends.
    expect(ensureCalls - callsBeforeStop).toBe(3);

    bringLocalHostBack(runner);
    const callsAtReturn = ensureCalls;
    await expectReturnAfterStabilityWindow();
    // No cooldown holds an ensure back over this span, so only the live session does.
    await advance(2 * LOCAL_ENSURE_RETRY_COOLDOWN_MS);
    expect(ensureCalls).toBe(callsAtReturn);
    expect(servingPeer()).toEqual({ kind: "computer", hostId: LOCAL_ID });
  });
});
