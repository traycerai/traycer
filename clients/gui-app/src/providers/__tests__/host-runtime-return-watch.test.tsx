import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { act, type ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { SELECTION_AUTHORITY_CONTRACT_VERSION } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
  type FakeAuthorityClock,
  type TestAuthority,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
  FAILOVER_CANDIDATE_STABILITY_MS,
  RETURN_TO_TARGET_STABILITY_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/index";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { REMOTE_SESSION_LINGER_MS } from "@traycer/protocol/host-transport/remote/config";
import {
  configureFakeRelay,
  FAKE_TIMERS,
  installAttachGrantFetch,
  mountRuntimeWindow,
  signedInRunnerHost,
  USER_ID,
  type WatchRunnerHost,
} from "./host-runtime-relay-fixture";
import type { IStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-stream-factory";
import { relayFactoryHarness } from "./relay-factory-harness";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { installAuthValidationFetch } from "../../../__tests__/test-browser-apis";

vi.mock(
  "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory",
  async (load) => {
    const actual =
      await load<
        typeof import("@traycer-clients/shared/host-transport/whatwg-stream-ws-factory")
      >();
    const harnessModule = await import("./relay-factory-harness");
    return {
      ...actual,
      createWhatwgStreamWebSocketFactory: () => {
        const { relayFactoryHarness } = harnessModule;
        const original = actual.createWhatwgStreamWebSocketFactory();
        const factory: IStreamWebSocketFactory = {
          create: (url, priority) => {
            const delegate = relayFactoryHarness.delegate;
            return delegate === null
              ? original.create(url, priority)
              : delegate.create(url, priority);
          },
        };
        return factory;
      },
    };
  },
);

vi.mock("@/lib/host/client-identity", async (load) => {
  const actual = await load<typeof import("@/lib/host/client-identity")>();
  return {
    ...actual,
    getGuiClientIdentity: () => ({
      kind: "desktop" as const,
      compatibilityEpoch: 3,
      appVersion: "1.5.0",
    }),
  };
});

vi.mock("@/lib/app-version", () => ({
  getClientAppVersion: () => "1.5.0",
  getClientAppVersionLabel: () => "1.5.0",
}));

const REMOTE_ID = "remote-r";
const SERVING_ID = "remote-serving";

let relay: FakeRelayHost;
let authority: TestAuthority;
let clock: FakeAuthorityClock;
let listed: "connectable" | "offline";
let grantFetches: () => number;
let binding: HostRuntimeBinding<HostRpcRegistry> | null;
let restoreFetch: (() => void) | null;
let poolSessionSeq: number;
let listedRows: RemoteHostDirectoryEntry[];

function rowFor(): RemoteHostDirectoryEntry {
  const base = remoteEntry(REMOTE_ID, null);
  const connectable = listed === "connectable";
  return {
    ...base,
    publicKey: btoa(String.fromCharCode(...relay.hostStaticPublicKey)),
    // The fake relay's own K, so the watch dials over the hybrid handshake as
    // a keyed computer does.
    pqPublicKey: relay.hostPqPublicKeyWire,
    owner: { kind: "user", id: USER_ID },
    transportDialability: connectable ? "dialable" : "not-dialable",
    relayFuseGrace: false,
    remoteStatus: {
      ...base.remoteStatus,
      connectivity: listed,
    },
  };
}

/** Mounts the real provider for this window and waits until it has attached to the authority. */
function mountWindow(runnerHost: WatchRunnerHost, children: ReactNode) {
  return mountRuntimeWindow({
    runnerHost,
    authority,
    rows: () => [...listedRows, rowFor()],
    awaitedHostId: REMOTE_ID,
    children,
    onBinding: (current) => {
      binding = current;
    },
  });
}

/** The pool serves this window. */
function poolServes(): string {
  poolSessionSeq += 1;
  const id = `pool-session-${poolSessionSeq}`;
  act(() => {
    poolSessionPresence.sessionEstablished(POOL_HOST_ID, id);
  });
  return id;
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    clock.advance(ms);
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function remoteLease() {
  return authority.engine
    .snapshot()
    .leases.find((lease) => lease.hostId === REMOTE_ID);
}

/** The remote is away: the relay holds no leg, so every dial is parked as host-absent. */
async function untilRemoteDead(): Promise<void> {
  for (let i = 0; i < 40 && remoteLease()?.status !== "dead"; i += 1) {
    await advance(5_000);
  }
  expect(remoteLease()).toMatchObject({ status: "dead" });
}

/** The remote comes back: the relay attaches its leg and the watch's session reaches it. */
async function attachRemote(): Promise<void> {
  relay.hostAvailable = true;
  await vi.waitFor(() => {
    relay.sendHostAttachment("host_attached");
  });
  await vi.waitFor(() => {
    expect(remoteLease()).toMatchObject({ status: "ready" });
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: [...FAKE_TIMERS] });
  relay = new FakeRelayHost();
  configureFakeRelay(relay);
  relayFactoryHarness.delegate = relay.factory;
  clock = createFakeAuthorityClock(Date.now());
  listed = "connectable";
  binding = null;
  poolSessionSeq = 0;
  listedRows = [];
  const restoreValidation = installAuthValidationFetch();
  const validationFetch = globalThis.fetch;
  grantFetches = installAttachGrantFetch(
    REMOTE_ID,
    validationFetch,
  ).grantFetches;
  restoreFetch = restoreValidation;
  authority = createTestAuthority({
    initialFleet: {
      identityGeneration: 0,
      localHostId: null,
      hosts: [fleetHost(REMOTE_ID, "remote")],
    },
    initialIdentityKey: USER_ID,
    clock,
    poolConfigured: true,
  });
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  cleanup();
  retireAllRemoteSessions();
  relayFactoryHarness.delegate = null;
  restoreFetch?.();
  authority.dispose();
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
});

describe("return watch through the host runtime provider", () => {
  it("returns to a computer that was away for longer than a session lingers", async () => {
    relay.hostAvailable = false;
    const window = await mountWindow(await signedInRunnerHost(), null);
    poolServes();
    // Fake time cannot finish the dial, whose Noise setup awaits real
    // WebCrypto. Once the dial reaches the relay it parks, and fake time
    // repeats its refusals until the lease is dead.
    await vi.waitFor(() => expect(relay.attachGrants).toHaveLength(1));
    await untilRemoteDead();
    await advance(REMOTE_SESSION_LINGER_MS + 1_000);
    expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    await attachRemote();
    await advance(25_000);
    await vi.waitFor(() => {
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: REMOTE_ID,
      });
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "computer",
        hostId: REMOTE_ID,
      });
    });
    window.unmount();
  });

  it("returns after the window is reloaded while the computer is away", async () => {
    const first = await mountWindow(await signedInRunnerHost(), null);
    poolServes();
    await vi.waitFor(() => expect(relay.attachGrants).toHaveLength(1));
    await advance(FAILOVER_CANDIDATE_STABILITY_MS);
    await vi.waitFor(() => {
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: REMOTE_ID,
      });
    });

    relay.hostAvailable = false;
    act(() => {
      relay.sendHostAttachment("host_detached");
    });
    await untilRemoteDead();
    await advance(RETURN_TO_TARGET_STABILITY_MS);
    expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(authority.engine.snapshot().departedHostIds).toEqual([REMOTE_ID]);

    // Nothing holds the computer's session once the old window is gone and its linger ends.
    first.unmount();
    await advance(REMOTE_SESSION_LINGER_MS + 1_000);
    const dialsBeforeReload = relay.attachGrants.length;
    const reloaded = await mountWindow(await signedInRunnerHost(), null);
    await vi.waitFor(() =>
      expect(relay.attachGrants.length).toBeGreaterThan(dialsBeforeReload),
    );

    await attachRemote();
    await advance(RETURN_TO_TARGET_STABILITY_MS);
    await vi.waitFor(() => {
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: REMOTE_ID,
      });
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "computer",
        hostId: REMOTE_ID,
      });
    });
    reloaded.unmount();
  });

  it("makes no dial to a computer listed offline until a listing shows it reachable", async () => {
    listed = "offline";
    relay.hostAvailable = false;
    const window = await mountWindow(await signedInRunnerHost(), null);
    poolServes();
    await advance(REMOTE_SESSION_LINGER_MS + 1_000);
    expect(relay.attachGrants).toHaveLength(0);
    expect(grantFetches()).toBe(0);

    listed = "connectable";
    await act(async () => {
      await binding?.directory.refresh();
    });
    await vi.waitFor(() => expect(relay.attachGrants).toHaveLength(1));
    await advance(REMOTE_SESSION_LINGER_MS + 1_000);
    expect(relay.attachGrants).toHaveLength(1);
    expect(authority.engine.snapshot().servingPeer).toEqual({ kind: "pool" });

    await attachRemote();
    await advance(FAILOVER_CANDIDATE_STABILITY_MS);
    await vi.waitFor(() => {
      expect(authority.engine.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: REMOTE_ID,
      });
    });
    window.unmount();
  });
});

/** Another computer, not X, serves this window; X is listed and not the selection's target. */
function otherComputerServes(): {
  readonly refuseX: () => void;
} {
  authority.dispose();
  authority = createTestAuthority({
    initialFleet: {
      identityGeneration: 0,
      localHostId: null,
      hosts: [fleetHost(SERVING_ID, "remote"), fleetHost(REMOTE_ID, "remote")],
    },
    initialIdentityKey: USER_ID,
    clock,
    poolConfigured: true,
  });
  listedRows = [
    {
      ...remoteEntry(SERVING_ID, null),
      transportDialability: "not-dialable",
      owner: { kind: "user", id: USER_ID },
    },
  ];
  const reporter = "other-window";
  const attached = authority.engine.attach(reporter, {
    attachSeq: authority.engine.allocateAttachSeq(reporter),
    callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    liveSessions: [
      {
        hostId: SERVING_ID,
        sessionId: "serving-session",
        transportKind: "remote-relay",
      },
    ],
  });
  if (!attached.ok) throw new Error("expected the second window to attach");
  return {
    refuseX: () => {
      for (let i = 0; i < CONFIRMED_DEATH_REFUSAL_STREAK; i += 1) {
        authority.engine.ingestEvidence(reporter, attached.incarnationId, {
          kind: "dial",
          hostId: REMOTE_ID,
          attemptId: `refusal-${i}`,
          outcome: "confirmed-refusal",
          absentParkId: null,
          transportKind: "remote-relay",
          at: clock.now(),
        });
      }
    },
  };
}

function ReachabilityProbe() {
  return (
    <span data-testid="x-status">{useHostReachability(REMOTE_ID).status}</span>
  );
}

describe("return watch of a computer whose lease died offline while its row reads online", () => {
  it("dials that computer with no surface bound to it, while another computer serves", async () => {
    relay.hostAvailable = false;
    const { refuseX } = otherComputerServes();
    const window = await mountWindow(await signedInRunnerHost(), null);
    expect(relay.attachGrants).toHaveLength(0);

    act(() => {
      refuseX();
    });

    expect(remoteLease()).toMatchObject({
      status: "dead",
      dead: { reason: "offline" },
    });
    await vi.waitFor(() => expect(relay.attachGrants).toHaveLength(1));
    window.unmount();
  });

  it("makes no dial to that computer while its row reads offline, and brings it back once the row reads online", async () => {
    listed = "offline";
    relay.hostAvailable = false;
    const { refuseX } = otherComputerServes();
    const window = await mountWindow(await signedInRunnerHost(), null);

    act(() => {
      refuseX();
    });
    await advance(REMOTE_SESSION_LINGER_MS + 1_000);

    expect(remoteLease()).toMatchObject({ status: "dead" });
    expect(relay.attachGrants).toHaveLength(0);
    expect(grantFetches()).toBe(0);

    listed = "connectable";
    await act(async () => {
      await binding?.directory.refresh();
    });
    await vi.waitFor(() => expect(relay.attachGrants).toHaveLength(1));
    await attachRemote();
    window.unmount();
  });

  it("makes no watch dial to a computer whose lease is not dead", async () => {
    relay.hostAvailable = false;
    otherComputerServes();
    const window = await mountWindow(await signedInRunnerHost(), null);
    await advance(REMOTE_SESSION_LINGER_MS + 1_000);

    expect(remoteLease()?.status).not.toBe("dead");
    expect(relay.attachGrants).toHaveLength(0);
    window.unmount();
  });

  it("brings a surface bound to it back to reachable by itself when the computer returns", async () => {
    relay.hostAvailable = false;
    const { refuseX } = otherComputerServes();
    const window = await mountWindow(
      await signedInRunnerHost(),
      <ReachabilityProbe />,
    );
    expect(screen.getByTestId("x-status").textContent).toBe("reachable");

    act(() => {
      refuseX();
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId("x-status").textContent).toBe("unreachable");
    });
    await advance(REMOTE_SESSION_LINGER_MS + 1_000);
    expect(screen.getByTestId("x-status").textContent).toBe("unreachable");

    await attachRemote();
    await advance(REMOTE_SESSION_LINGER_MS + 1_000);

    expect(screen.getByTestId("x-status").textContent).toBe("reachable");
    window.unmount();
  });
});
