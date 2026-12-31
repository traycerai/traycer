import { waitingSends } from "@/lib/host/send-interest";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostListItem } from "@traycer/protocol/host/host-status";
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
import { hasOpenRemoteSession } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  hasReadyRemoteSession,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/index";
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
import { relayFactoryHarness } from "./relay-factory-harness";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { PoolSessionMount } from "@/providers/pool-session-mount";
import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import { rememberHosts } from "@/lib/host/remembered-hosts";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import { rememberedHostsKey } from "@/lib/persist";
import { isMobileApp, setMobileApp } from "@/lib/mobile-app";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  disposeAllChatSessions,
  useChatSessionHandleForContainer,
} from "@/lib/registries/chat-session-registry";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { installAuthValidationFetch } from "../../../__tests__/test-browser-apis";

vi.unmock("@/lib/host/use-durable-stream-transport");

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
      createWhatwgStreamWebSocketFactory: () =>
        harnessModule.createRelayHarnessSocketFactory(
          actual.createWhatwgStreamWebSocketFactory(),
        ),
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
let listed: "connectable" | "offline" | "unknown";
let grantFetches: () => number;
let binding: HostRuntimeBinding<HostRpcRegistry> | null;
let restoreFetch: (() => void) | null;
let poolSessionSeq: number;
let listedRows: RemoteHostDirectoryEntry[];
let sandbox: RemoteHostDirectoryEntry["sandbox"];

function rowFor(): RemoteHostDirectoryEntry {
  const base = remoteEntry(REMOTE_ID, sandbox);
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
  sandbox = null;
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
  for (let i = 1; i <= poolSessionSeq; i += 1) {
    poolSessionPresence.sessionLost(POOL_HOST_ID, `pool-session-${i}`);
  }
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

describe("the active task on a phone", () => {
  const wasMobile = isMobileApp();

  beforeEach(() => {
    setMobileApp(true);
  });

  afterEach(() => {
    disposeAllChatSessions();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    setMobileApp(wasMobile);
  });

  it("dials only the online computer from a remembered fleet while the registry is pending", async () => {
    const hosts = Array.from({ length: 97 }, (_, index): HostListItem => {
      const row =
        index === 0 ? rowFor() : remoteEntry(`retired-${index}`, null);
      return {
        hostId: row.hostId,
        displayName: row.label,
        kind: "personal",
        platform: "Linux",
        createdAt: "2026-08-01T00:00:00.000Z",
        updatePolicy: "manual",
        publicKey: row.publicKey,
        pqPublicKey: row.pqPublicKey,
        owner: { kind: "user", id: USER_ID },
        status: {
          ...row.remoteStatus,
          connectivity: index === 0 ? "connectable" : "offline",
        },
      };
    });
    rememberHosts(USER_ID, hosts);
    openChatTab();
    authority.fleet.publish(
      authority.identity.current().generation,
      null,
      hosts.map(({ hostId }) => fleetHost(hostId, "remote")),
    );
    const registry = Promise.withResolvers<Response>();
    const originalFetch = globalThis.fetch;
    const grants: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
        );
        if (url.pathname === "/api/v3/hosts") return registry.promise;
        const grant = /^\/api\/v3\/hosts\/([^/]+)\/attach-grant$/.exec(
          url.pathname,
        );
        if (grant) grants.push(grant[1]);
        return originalFetch(input, init);
      });
    try {
      const view = await mountRuntimeWindow({
        runnerHost: await signedInRunnerHost(),
        authority,
        rows: null,
        awaitedHostId: REMOTE_ID,
        children: <EpicSessionControllerBridge />,
        onBinding: (current) => {
          binding = current;
        },
      });
      poolServes();
      await vi.waitFor(() =>
        expect(hasReadyRemoteSession(REMOTE_ID)).toBe(true),
      );
      expect(binding?.directory.awaitsFirstListing()).toBe(true);
      expect(grants).toEqual([REMOTE_ID]);
      expect(
        binding?.directory
          .snapshot()
          .filter((row) => dialableHostEndpoint(row) !== null)
          .map((row) => row.hostId),
      ).toEqual([REMOTE_ID]);
      view.unmount();
    } finally {
      registry.resolve(Response.json({ hosts: [] }));
      fetchSpy.mockRestore();
      window.localStorage.removeItem(rememberedHostsKey(USER_ID));
    }
  });

  function openChatTab() {
    // The directory has its row before the authority picks a serving peer
    // or starts a return watch of its own.
    authority.fleet.publish(authority.identity.current().generation, null, []);
    const canvas = useEpicCanvasStore.getState();
    const tab = canvas.openEpicTab("task", "Task");
    canvas.openTileInTab(tab, {
      id: "chat",
      instanceId: "chat-tile",
      type: "chat",
      name: "Chat",
      hostId: REMOTE_ID,
    });
    return tab;
  }

  it("attaches only on activation, before the task opens, and the chat adopts that connection", async () => {
    const tab = openChatTab();
    useEpicCanvasStore.getState().openEpicTab("other", "Other");
    function Task() {
      const [loaded, setLoaded] = useState(false);
      useChatSessionHandleForContainer("task", "chat", REMOTE_ID, loaded);
      return (
        <button type="button" onClick={() => setLoaded(true)}>
          Show chat
        </button>
      );
    }
    const window = await mountWindow(
      await signedInRunnerHost(),
      <>
        <EpicSessionControllerBridge />
        <Task />
      </>,
    );
    expect(hasOpenRemoteSession(POOL_HOST_ID, USER_ID)).toBe(true);
    expect(useSelectionAuthorityStore.getState().servingPeer).toBeNull();
    expect(grantFetches()).toBe(0);
    act(() => useEpicCanvasStore.getState().setActiveTab(tab));
    await vi.waitFor(() => expect(hasReadyRemoteSession(REMOTE_ID)).toBe(true));
    expect(relay.subscribeParams).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Show chat" }));
    await vi.waitFor(() =>
      expect(relay.subscribeParams).toContainEqual(
        expect.objectContaining({ chatId: "chat" }),
      ),
    );
    expect(relay.attachGrants).toHaveLength(1);
    window.unmount();
  });

  it("lets an active chat acquire the destination after a terminal grant refusal", async () => {
    const tab = openChatTab();
    useEpicCanvasStore.getState().openEpicTab("other", "Other");
    const view = await mountWindow(
      await signedInRunnerHost(),
      <EpicSessionControllerBridge />,
    );
    if (!binding) throw new Error("missing runtime");
    const { directory } = binding;
    const hold = waitingSends(directory).hold(directory, {
      userId: USER_ID,
      hostId: REMOTE_ID,
      current: () => true,
    });
    const fetch = globalThis.fetch;
    const refused = Promise.withResolvers<void>();
    let first = true;
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (first && url.endsWith(`/hosts/${REMOTE_ID}/attach-grant`)) {
          first = false;
          refused.resolve();
          return Promise.resolve(new Response("refused", { status: 404 }));
        }
        return fetch(input, init);
      });
    try {
      hold.observe("eligible");
      await refused.promise;
      await vi.waitFor(() =>
        expect(hasOpenRemoteSession(REMOTE_ID, USER_ID)).toBe(false),
      );
      hold.observe("unknown");
      hold.observe("eligible");
      expect(hasOpenRemoteSession(REMOTE_ID, USER_ID)).toBe(false);
      expect(grantFetches()).toBe(0);
      act(() => useEpicCanvasStore.getState().setActiveTab(tab));
      await vi.waitFor(() =>
        expect(hasReadyRemoteSession(REMOTE_ID)).toBe(true),
      );
      expect(grantFetches()).toBe(1);
    } finally {
      spy.mockRestore();
      hold.release();
      view.unmount();
    }
  });

  it("leaves a suspended sandbox alone even when its last listing said connectable", async () => {
    sandbox = { ...sandboxFacts(null), state: "suspended" };
    openChatTab();
    const window = await mountWindow(
      await signedInRunnerHost(),
      <EpicSessionControllerBridge />,
    );
    await advance(ESTABLISHING_DEADLINE_MS);
    expect(grantFetches()).toBe(0);
    window.unmount();
  });

  it("lets the warm session expire when no tile adopts it", async () => {
    openChatTab();
    const window = await mountWindow(
      await signedInRunnerHost(),
      <EpicSessionControllerBridge />,
    );
    await vi.waitFor(() => expect(hasReadyRemoteSession(REMOTE_ID)).toBe(true));
    await advance(REMOTE_SESSION_LINGER_MS + 1);
    expect(hasOpenRemoteSession(REMOTE_ID, USER_ID)).toBe(false);
    window.unmount();
  });

  it.each(["never served", "served briefly"])(
    "paces closed pool sessions while a task waits for a peer (%s)",
    async (history) => {
      listed = "offline";
      useEpicCanvasStore.getState().openEpicTab("task", "Task");
      const window = await mountWindow(
        await signedInRunnerHost(),
        <PoolSessionMount />,
      );
      expect(hasOpenRemoteSession(POOL_HOST_ID, USER_ID)).toBe(true);
      for (const delay of [0, 1_000, 2_000, 4_000, 8_000]) {
        if (history === "served briefly") {
          const id = poolServes();
          await advance(0);
          expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
            kind: "pool",
          });
          act(() => poolSessionPresence.sessionLost(POOL_HOST_ID, id));
        }
        act(() => retireAllRemoteSessions());
        expect(useSelectionAuthorityStore.getState().servingPeer).toBeNull();
        if (delay > 0) await advance(delay - 1);
        expect(hasOpenRemoteSession(POOL_HOST_ID, USER_ID)).toBe(false);
        await advance(delay === 0 ? 0 : 1);
        expect(hasOpenRemoteSession(POOL_HOST_ID, USER_ID)).toBe(true);
      }
      window.unmount();
    },
  );

  it.each(["fresh row", "network return"])(
    "retries a failed grant immediately on %s",
    async (signal) => {
      listed = "unknown";
      openChatTab();
      const runner = await signedInRunnerHost();
      const originalFetch = globalThis.fetch;
      let failed = false;
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation((input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          if (!failed && url.endsWith(`/hosts/${REMOTE_ID}/attach-grant`)) {
            failed = true;
            return Promise.resolve(
              new Response("unavailable", { status: 503 }),
            );
          }
          return originalFetch(input, init);
        });
      try {
        const window = await mountWindow(
          runner,
          <EpicSessionControllerBridge />,
        );
        await vi.waitFor(() => expect(failed).toBe(true));
        await advance(0);
        expect(grantFetches()).toBe(0);
        if (signal === "fresh row") {
          listed = "connectable";
          await act(async () => {
            await binding?.directory.refresh();
          });
        } else {
          act(() => runner.emitNetworkPathChanged());
        }
        await advance(0);
        expect(grantFetches()).toBe(1);
        await vi.waitFor(() =>
          expect(hasReadyRemoteSession(REMOTE_ID)).toBe(true),
        );
        window.unmount();
      } finally {
        fetchSpy.mockRestore();
      }
    },
  );
});

it("holds a single parked dial for two pending sends and replaces it once on attachment", async () => {
  authority.fleet.publish(authority.identity.current().generation, null, []);
  sandbox = { ...sandboxFacts(null), state: "creating" };
  relay.hostAvailable = false;
  const view = await mountWindow(await signedInRunnerHost(), null);
  if (!binding) throw new Error("missing runtime");
  const { directory } = binding;
  const group = waitingSends(directory);
  const interest = { userId: USER_ID, hostId: REMOTE_ID, current: () => true };
  expect(grantFetches()).toBe(0);
  const first = group.hold(directory, interest);
  const second = group.hold(directory, { ...interest });
  first.observe("arriving");
  second.observe("arriving");
  try {
    await vi.waitFor(() => expect(relay.attachGrants).toHaveLength(1));
    first.release();
    second.observe("unknown");
    second.observe("arriving");
    await advance(31_000);
    expect(grantFetches()).toBe(1);
    relay.hostAvailable = true;
    relay.sendHostAttachment("host_attached");
    await vi.waitFor(() => expect(hasReadyRemoteSession(REMOTE_ID)).toBe(true));
    expect(grantFetches()).toBe(2);
  } finally {
    first.release();
    second.release();
    view.unmount();
  }
});
