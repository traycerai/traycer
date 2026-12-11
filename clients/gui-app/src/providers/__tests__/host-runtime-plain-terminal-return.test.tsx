import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { act, type ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
  type FakeAuthorityClock,
  type TestAuthority,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/index";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { QosClass } from "@traycer/protocol/host-transport/mux";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useHostPlainTerminalAuthority } from "@/hooks/terminal/use-plain-terminal-authority";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { installAuthValidationFetch } from "../../../__tests__/test-browser-apis";
import {
  configureFakeRelay,
  FAKE_TIMERS,
  installAttachGrantFetch,
  mountRuntimeWindow,
  signedInRunnerHost,
  USER_ID,
} from "./host-runtime-relay-fixture";
import type { IStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-stream-factory";
import { relayFactoryHarness } from "./relay-factory-harness";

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
        const original = actual.createWhatwgStreamWebSocketFactory();
        const factory: IStreamWebSocketFactory = {
          create: (url, priority) => {
            const delegate = harnessModule.relayFactoryHarness.delegate;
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

const X = "computer-2";
const SCOPE = { kind: "epic", epicId: "epic-1" } as const;
const FREEZE_MS = 60_000;

const TERMINAL: PlainTerminalProjection = {
  record: {
    terminalId: "terminal-1",
    hostId: X,
    scope: SCOPE,
    launch: { cwd: "/work", shellCommand: "/bin/zsh", shellArgs: [] },
    manualTitle: "shell",
    revision: 1,
    createdAt: "2026-08-16T10:00:00.000Z",
    updatedAt: "2026-08-16T10:00:00.000Z",
  },
  runtime: { status: "dormant" },
};

const LIST_STATE = {
  coverage: "partial-serving-host",
  scope: SCOPE,
  servingHostId: X,
  terminals: [TERMINAL],
} as const;

let relay: FakeRelayHost;
let authority: TestAuthority;
let clock: FakeAuthorityClock;
let restoreFetch: () => void;
let answeredSubscriptions: number;
let closeNextSubscription: boolean;

function listedX(): RemoteHostDirectoryEntry {
  const base = remoteEntry(X, null);
  return {
    ...base,
    publicKey: btoa(String.fromCharCode(...relay.hostStaticPublicKey)),
    // The fake relay's own K, so the computer is dialed over the hybrid
    // handshake as a keyed one is.
    pqPublicKey: relay.hostPqPublicKeyWire,
    owner: { kind: "user", id: USER_ID },
    transportDialability: "dialable",
    relayFuseGrace: false,
  };
}

/** One consumer of the shared (computer, scope) owner, reporting what it reads. */
function Probe(props: { readonly name: string }) {
  const authorityResult = useHostPlainTerminalAuthority({
    hostId: X,
    scope: SCOPE,
  });
  const { collection, query } = authorityResult;
  const status = collection?.streamStatus ?? "none";
  return (
    <output data-testid={props.name}>
      {JSON.stringify({
        streamStatus: status,
        fresh: collection?.streamSnapshotFresh ?? false,
        rows: authorityResult.terminals.length,
        query: `${query.status}/${query.fetchStatus}`,
        error: query.error?.message ?? null,
      })}
    </output>
  );
}

/** Mounted while X reads reachable and unmounted while it reads unreachable, as the terminal tile is. */
function Tile() {
  const reachability = useHostReachability(X);
  return reachability.status === "unreachable" ? (
    <p data-testid="tile">banner</p>
  ) : (
    <Probe name="tile" />
  );
}

function reading(name: string): string {
  return screen.getByTestId(name).textContent;
}

const HEALTHY = {
  streamStatus: "open",
  fresh: true,
  rows: 1,
  query: "success/idle",
} as const;

function healthy(name: string): boolean {
  const read = JSON.parse(reading(name)) as Record<string, unknown>;
  return Object.entries(HEALTHY).every(([key, value]) => read[key] === value);
}

/** The host answers each new SUBSCRIBE with a snapshot, or closes the first one after its return. */
async function serveSubscriptions(): Promise<void> {
  while (answeredSubscriptions < relay.subscribeStreamIds.length) {
    const streamId = relay.subscribeStreamIds[answeredSubscriptions];
    answeredSubscriptions += 1;
    if (closeNextSubscription) {
      closeNextSubscription = false;
      await relay.sendStreamClose(streamId, "host restarted");
    } else {
      await relay.sendStreamFrame(
        streamId,
        { kind: "state", hasBinaryPayload: false, state: LIST_STATE },
        null,
        QosClass.INTERACTIVE,
      );
    }
  }
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    clock.advance(ms);
    await vi.advanceTimersByTimeAsync(ms);
    await serveSubscriptions();
  });
}

/** Advances the fake clock in steps until the outcome shows; the relay's crypto settles between polls. */
async function until(outcome: () => boolean, stepMs: number): Promise<void> {
  await vi.waitFor(
    async () => {
      await advance(stepMs);
      expect(outcome()).toBe(true);
    },
    { timeout: 2_000 },
  );
}

function xLease() {
  return authority.engine.snapshot().leases.find((lease) => lease.hostId === X);
}

/** Time passes with no callback running; then every pending timer fires in one batch. */
async function freezeFor(ms: number, whileFrozen: () => void): Promise<void> {
  vi.setSystemTime(Date.now() + ms);
  clock.advance(ms);
  whileFrozen();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
    await vi.runOnlyPendingTimersAsync();
  });
}

function xDeparts(): void {
  relay.hostAvailable = false;
  relay.sendHostAttachment("host_detached");
}

async function untilXDead(): Promise<void> {
  await until(() => xLease()?.status === "dead", 5_000);
  expect(xLease()).toMatchObject({
    status: "dead",
    dead: { reason: "offline" },
  });
}

/** The first list read after the return is cut off by the session dropping before its response. */
async function dropFirstListReadAfterReturn(): Promise<void> {
  const readsBefore = listReads();
  relay.silentMethods.add("terminal.plain.list");
  relay.hostAvailable = true;
  await act(async () => {
    relay.sendHostAttachment("host_attached");
    await vi.advanceTimersByTimeAsync(0);
  });
  await until(() => listReads() > readsBefore, 1_000);
  relay.silentMethods.delete("terminal.plain.list");
  relay.dropCurrentConnection();
  await until(() => healthy("strip") && healthy("tile"), 1_000).catch(
    () => undefined,
  );
}

function listReads(): number {
  return relay.unaryRequests.filter(
    (request) => request.method === "terminal.plain.list",
  ).length;
}

async function xReturns(): Promise<void> {
  relay.hostAvailable = true;
  await act(async () => {
    relay.sendHostAttachment("host_attached");
    await vi.advanceTimersByTimeAsync(0);
  });
  await until(() => healthy("strip") && healthy("tile"), 1_000).catch(
    () => undefined,
  );
}

function poolServes(): void {
  act(() => {
    poolSessionPresence.sessionEstablished(POOL_HOST_ID, "pool-session-1");
  });
}

async function mountStripAndTile(children: ReactNode, awaitHealthy: boolean) {
  const window = await mountRuntimeWindow({
    runnerHost: await signedInRunnerHost(),
    authority,
    rows: () => [listedX()],
    awaitedHostId: X,
    children,
    onBinding: () => undefined,
  });
  poolServes();
  if (awaitHealthy) {
    await until(() => healthy("strip") && healthy("tile"), 1_000);
  }
  return window;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: [...FAKE_TIMERS] });
  relay = new FakeRelayHost();
  configureFakeRelay(relay);
  relay.unaryResponseFor = ({ method }) => ({
    result: method === "terminal.plain.list" ? LIST_STATE : relay.unaryResult,
    error: null,
  });
  relayFactoryHarness.delegate = relay.factory;
  clock = createFakeAuthorityClock(Date.now());
  answeredSubscriptions = 0;
  closeNextSubscription = false;
  const restoreValidation = installAuthValidationFetch();
  installAttachGrantFetch(X, globalThis.fetch);
  restoreFetch = restoreValidation;
  authority = createTestAuthority({
    initialFleet: {
      identityGeneration: 0,
      localHostId: null,
      hosts: [fleetHost(X, "remote")],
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
  restoreFetch();
  authority.dispose();
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
});

describe("the shared plain-terminal list after a computer returns", () => {
  it("recovers by itself when the first list read after the return is cut off by a dropped session", async () => {
    relay.hostAvailable = false;
    const window = await mountStripAndTile(
      <>
        <Probe name="strip" />
        <Tile />
      </>,
      false,
    );
    await freezeFor(FREEZE_MS, () => undefined);
    await untilXDead();
    expect(reading("tile")).toBe("banner");

    await dropFirstListReadAfterReturn();

    expect(JSON.parse(reading("strip"))).toMatchObject(HEALTHY);
    expect(JSON.parse(reading("tile"))).toMatchObject(HEALTHY);
    window.unmount();
  });

  it.each([
    { shape: "awake", restarted: false },
    { shape: "awake", restarted: true },
    { shape: "frozen", restarted: false },
    { shape: "frozen", restarted: true },
  ] as const)(
    "reads open and fresh in the strip and the tile: $shape window, restarted host $restarted",
    async ({ shape, restarted }) => {
      const window = await mountStripAndTile(
        <>
          <Probe name="strip" />
          <Tile />
        </>,
        true,
      );
      expect(healthy("strip")).toBe(true);
      expect(healthy("tile")).toBe(true);

      if (shape === "frozen") await freezeFor(FREEZE_MS, xDeparts);
      else xDeparts();
      await untilXDead();
      expect(reading("tile")).toBe("banner");

      closeNextSubscription = restarted;
      await xReturns();

      expect(JSON.parse(reading("strip"))).toMatchObject(HEALTHY);
      expect(JSON.parse(reading("tile"))).toMatchObject(HEALTHY);
      window.unmount();
    },
  );
});
