import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type {
  SimulatorCatalogReadResponse,
  SimulatorCatalogRecord,
} from "@traycer/protocol/host/simulator/catalog-contracts";
import type {
  SimulatorOpenResponse,
  SimulatorSession,
  SimulatorState,
} from "@traycer/protocol/host/simulator/schemas";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TaskPanelDrawerContext } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { SimulatorSessionsState } from "@/lib/simulator-view/simulator-sessions-coordinator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { isSimulatorCatalogQueryKey } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resetClosedSimulatorCatalogSessionsForTests } from "@/hooks/simulator/simulator-catalog-closed-sessions";
import { resetSimulatorSessionsCoordinatorsForTests } from "@/lib/simulator-view/simulator-sessions-coordinator";
import {
  resetSimulatorPendingOpensForTests,
  useSimulatorPendingOpensStore,
} from "@/stores/epics/simulator-pending-opens-store";
import type { SimulatorTileRef } from "@/stores/epics/canvas/types";

import {
  SIMULATOR_TILE_DND_TYPE,
  readEpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";

const HOST = mockLocalHostEntry.hostId;
const EPIC = "epic-1";

const dndState = vi.hoisted(() => ({
  draggables: [] as Array<{ readonly data: unknown }>,
}));

/** The sessions stream and the signed-in viewer: the boundaries mocked below. */
const world = vi.hoisted(() => ({
  hosts: [] as Array<{
    hostId: string;
    name: string;
    health: { state: string };
  }>,
  userId: "",
  client: null as HostClient<HostRpcRegistry> | null,
  streamByHost: new Map<string, unknown>(),
  streamListeners: new Set<() => void>(),
  openTile: vi.fn(),
  toastError: vi.fn(),
  hostErrorToast: vi.fn(),
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({ hosts: world.hosts }),
}));
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => null,
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => "mock-local",
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
  useHostMethodSupport: () => true,
}));
vi.mock("@/hooks/host/use-request-context-user-id", () => ({
  useRequestContextUserId: () => world.userId,
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => world.client,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: world.openTile }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useHostClient: () => world.client,
  useHostDirectory: () => ({
    findById: (hostId: string) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  }),
}));
vi.mock("@/lib/host/binding-host-client", () => ({
  resolveNamedHostClient: () => world.client,
}));
vi.mock("@/lib/host/read-negotiated-method-version", () => ({
  readNegotiatedMethodVersion: () => ({ major: 1, minor: 1 }),
}));
vi.mock("@traycer-clients/shared/host-transport/remote/index", () => ({
  hasReadyRemoteSession: () => false,
}));
vi.mock("@/lib/host-error-toast", () => ({
  toastFromHostError: world.hostErrorToast,
}));
vi.mock("@dnd-kit/core", () => ({
  useDraggable: (input: { readonly data: unknown }) => {
    dndState.draggables.push(input);
    return {
      attributes: {},
      listeners: {},
      setNodeRef: () => undefined,
      isDragging: false,
    };
  },
}));
vi.mock("sonner", () => ({ toast: { error: world.toastError } }));
vi.mock("@/stores/epics/canvas/store", () => ({
  useIsActiveTile: () => false,
}));
vi.mock("../simulator-create-picker", () => ({
  SimulatorCreatePicker: () => null,
}));
vi.mock("@/lib/simulator-view/use-simulator-sessions", async () => {
  const { useSyncExternalStore: subscribeTo } = await import("react");
  return {
    useSimulatorSessionsForHost: (args: { readonly hostId: string | null }) =>
      subscribeTo(
        (listener) => {
          world.streamListeners.add(listener);
          return () => world.streamListeners.delete(listener);
        },
        () => world.streamByHost.get(args.hostId ?? ""),
      ),
  };
});

import { SimulatorCatalogProvider } from "@/components/epic-canvas/renderers/simulator-catalog-provider";
import { useSimulatorInstanceOpen } from "@/hooks/simulator/use-simulator-instance-open";
import { SimulatorsPanelBody } from "../epic-simulators-panel";
import {
  buildSimulatorListGroups,
  type SimulatorEndedRow,
  type SimulatorLiveRow,
} from "../use-simulator-list-model";

const IPHONE = {
  simulatorId: "udid-1",
  platform: "ios",
  name: "iPhone 16",
  version: "18.0",
} as const;

function record(
  sessionId: string,
  overrides: Partial<SimulatorCatalogRecord>,
): SimulatorCatalogRecord {
  return {
    epicId: EPIC,
    hostId: HOST,
    sessionId,
    inventoryRevision: 1,
    lastActivityAt: 100,
    instanceKey: "udid-1",
    simulatorId: "udid-1",
    name: "iPhone 16",
    platform: "ios",
    version: "18.0",
    cloneOf: null,
    drivenByAgent: false,
    idleUntil: null,
    endedReason: null,
    ...overrides,
  };
}

describe("buildSimulatorListGroups", () => {
  const hosts = new Map<string, HostScopeOption>();

  it("gives one live row and one closed row for a live and an ended record on one instance", () => {
    const live = record("session-live", { lastActivityAt: 200 });
    const ended = record("session-ended", { endedReason: "archived" });

    const groups = buildSimulatorListGroups({
      records: [ended, live],
      pending: [],
      hosts,
      localHostId: null,
    });

    expect(groups).toHaveLength(1);
    const rows = groups[0].rows;
    expect(rows.map((row) => row.kind).sort()).toEqual(["ended", "live"]);
    const liveRow = rows.find(
      (row): row is SimulatorLiveRow => row.kind === "live",
    );
    const endedRow = rows.find(
      (row): row is SimulatorEndedRow => row.kind === "ended",
    );
    expect(liveRow?.records.map((item) => item.sessionId)).toEqual([
      "session-live",
    ]);
    expect(endedRow?.record.sessionId).toBe("session-ended");
    expect(endedRow?.reason).toBe("archived");
    expect(endedRow?.key).not.toBe(liveRow?.key);
  });

  it("folds the person's and the agent's sessions on one instance into one live row", () => {
    const person = record("session-person", {
      lastActivityAt: 300,
      drivenByAgent: false,
      idleUntil: null,
    });
    const agent = record("session-agent", {
      lastActivityAt: 100,
      drivenByAgent: true,
      idleUntil: 9_000,
    });

    const [group] = buildSimulatorListGroups({
      records: [agent, person],
      pending: [],
      hosts,
      localHostId: null,
    });

    expect(group.rows).toHaveLength(1);
    const [row] = group.rows;
    if (row.kind !== "live") throw new Error("expected the live row");
    expect(row.records.map((item) => item.sessionId)).toEqual([
      "session-person",
      "session-agent",
    ]);
    expect(row.drivenByAgent).toBe(true);
    expect(row.idleUntil).toBe(9_000);
  });

  it("groups the same instance key on two machines apart, local machine first", () => {
    const groups = buildSimulatorListGroups({
      records: [
        record("a", { hostId: "host-a" }),
        record("b", { hostId: "host-b" }),
      ],
      pending: [],
      hosts,
      localHostId: "host-b",
    });

    expect(groups.map((group) => group.hostId)).toEqual(["host-b", "host-a"]);
    expect(groups.map((group) => group.isLocal)).toEqual([true, false]);
    expect(groups.map((group) => group.rows.length)).toEqual([1, 1]);
  });
});

const STREAM_BASE: SimulatorState = {
  revision: 1,
  hostId: HOST,
  platforms: [{ platform: "ios", available: true, reason: null }],
  packState: { kind: "ready", reason: null, progress: null },
  hubState: { kind: "running", lastError: null },
  simulators: [],
  sessions: [],
  booting: [],
  opening: [],
};

function publishStream(patch: Partial<SimulatorState>): void {
  const previous = world.streamByHost.get(HOST);
  const revision =
    previous !== undefined && isStream(previous)
      ? (previous.state?.revision ?? 0) + 1
      : 1;
  const next: SimulatorSessionsState = {
    hostId: HOST,
    lifecycle: "live",
    state: { ...STREAM_BASE, ...patch, revision },
    errorMessage: null,
    refresh: () => undefined,
    retry: () => undefined,
  };
  world.streamByHost.set(HOST, next);
  act(() => {
    for (const listener of world.streamListeners) listener();
  });
}

function isStream(value: unknown): value is SimulatorSessionsState {
  return typeof value === "object" && value !== null && "lifecycle" in value;
}

/**
 * Every open the GUI still has pending, as a host that is still running them
 * answers `simulator.list`: the default, so a read taken while an answer is
 * in flight never reads as a failure.
 */
function openingEveryPendingOpen(): SimulatorState {
  return {
    ...STREAM_BASE,
    opening: Object.keys(
      useSimulatorPendingOpensStore.getState().byRequestId,
    ).map((requestId) => ({ requestId })),
  };
}

/** The host's side: the catalog it lists and how each open answers. */
const host_ = {
  catalog: { kind: "available", snapshot: { version: 1, records: [] } } as
    | SimulatorCatalogReadResponse
    | { kind: "not-ready" },
  catalogReads: 0,
  listReads: 0,
  openAnswer: (): Promise<SimulatorOpenResponse> => new Promise(() => {}),
  listAnswer: openingEveryPendingOpen,
  closes: [] as unknown[],
  /** Sessions whose close the host refuses. */
  closeFails: new Set<string>(),
  opens: [] as unknown[],
};

function setCatalog(records: readonly SimulatorCatalogRecord[]): void {
  host_.catalog = {
    kind: "available",
    snapshot: { version: 1, records: [...records] },
  };
}

function openResponse(sessionId: string): SimulatorOpenResponse {
  const session: SimulatorSession = {
    epicId: EPIC,
    ownerUserId: world.userId,
    hostId: HOST,
    simulatorId: "udid-1",
    platform: "ios",
    openedAt: "2026-10-29T00:00:00.000Z",
    sessionId,
    instanceKey: "udid-1",
    agentId: null,
  };
  return {
    session,
    simulator: { ...IPHONE, booted: true, physical: false },
  };
}

let queryClient: QueryClient;

function OpenControls(props: {
  readonly place: (ref: SimulatorTileRef) => void;
}) {
  const { open } = useSimulatorInstanceOpen(EPIC);
  return (
    <>
      <button
        type="button"
        onClick={() =>
          open({
            hostId: HOST,
            target: IPHONE,
            instance: "auto",
            place: props.place,
          })
        }
      >
        Boot
      </button>
      <button
        type="button"
        onClick={() =>
          open({
            hostId: HOST,
            target: IPHONE,
            instance: "udid-1",
            place: props.place,
          })
        }
      >
        Watch
      </button>
    </>
  );
}

function renderPanel(place: (ref: SimulatorTileRef) => void) {
  const wrap = (children: ReactNode) => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <SimulatorCatalogProvider epicId={EPIC}>
          {children}
        </SimulatorCatalogProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
  return render(
    wrap(
      <>
        <OpenControls place={place} />
        <SimulatorsPanelBody epicId={EPIC} tabId="tab-1" />
      </>,
    ),
  );
}

/** Makes the next catalog read happen now, as the 30 s poll or a head wake would. */
async function refreshCatalog(): Promise<void> {
  await act(async () => {
    await queryClient.invalidateQueries({
      predicate: (query) =>
        isSimulatorCatalogQueryKey(query.queryKey, world.userId, EPIC),
    });
  });
}

function rowFor(instanceKey: string): HTMLElement {
  return screen.getByTestId(`epic-simulator-row-${instanceKey}`);
}

describe("Mobile simulators panel", () => {
  beforeEach(() => {
    resetSimulatorPendingOpensForTests();
    resetClosedSimulatorCatalogSessionsForTests();
    resetSimulatorSessionsCoordinatorsForTests();
    world.hosts = [
      { hostId: HOST, name: "Studio Mac", health: { state: "online" } },
    ];
    world.streamByHost.clear();
    // Until a case publishes state the stream is still connecting.
    const connecting: SimulatorSessionsState = {
      hostId: HOST,
      lifecycle: "connecting",
      state: null,
      errorMessage: null,
      refresh: () => undefined,
      retry: () => undefined,
    };
    world.streamByHost.set(HOST, connecting);
    world.openTile.mockReset();
    world.toastError.mockReset();
    world.hostErrorToast.mockReset();
    host_.catalogReads = 0;
    host_.listReads = 0;
    host_.closes = [];
    host_.closeFails = new Set();
    host_.opens = [];
    host_.openAnswer = () => new Promise(() => {});
    host_.listAnswer = openingEveryPendingOpen;
    setCatalog([]);
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "request",
      handlers: {
        "simulator.catalog.read": () => {
          host_.catalogReads += 1;
          return host_.catalog;
        },
        "simulator.list": () => {
          host_.listReads += 1;
          return host_.listAnswer();
        },
        "simulator.open": (params) => {
          host_.opens.push(params);
          return host_.openAnswer();
        },
        "simulator.close": (params) => {
          host_.closes.push(params);
          if (
            params.sessionId !== undefined &&
            host_.closeFails.has(params.sessionId)
          )
            throw new Error("This simulator would not close.");
          return { closed: 1 };
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      schedulingPolicy: hostRpcSchedulingPolicy,
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    const context = createRequestContextFixture({ origin: "renderer" });
    spine.setRequestContext(context);
    world.userId = context.identity.userId;
    world.client = spine.createRequester(mockLocalHostEntry);
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: world.userId,
        userName: world.userId,
        email: "u@example.com",
      },
      contextMetadata: { userId: world.userId, username: world.userId },
    });
  });
  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useSelectionAuthorityStore.getState().reset();
  });

  it("shows the live row with the Agent badge and the idle countdown, and a closed row beside it", async () => {
    setCatalog([
      record("session-live", {
        drivenByAgent: true,
        idleUntil: Date.now() + 6 * 60_000 + 30_000,
      }),
      record("session-ended", { endedReason: "archived" }),
    ]);
    renderPanel(vi.fn());

    const row = await screen.findByTestId("epic-simulator-row-udid-1");
    expect(within(row).getByText("Agent")).toBeTruthy();
    expect(
      screen.getByTestId("epic-simulator-row-countdown-udid-1").textContent,
    ).toBe("Idle · powers off in 7 min");
    expect(
      screen.getByTestId("epic-simulator-ended-row-session-ended").textContent,
    ).toContain("Ended when its agent was archived");
  });

  it("labels a pooled catalog row with its computer, not the serving pool", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: HOST,
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
    });
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    setCatalog([record("session-live", { hostId: HOST })]);

    renderPanel(vi.fn());

    const group = await screen.findByTestId(`simulator-device-group-${HOST}`);
    expect(group.getAttribute("aria-label")).toBe("Simulators on Studio Mac");
    expect(
      within(group).getByText("Studio Mac").classList.contains("truncate"),
    ).toBe(true);
    expect(
      screen
        .getByTestId("epic-simulators-panel-list")
        .querySelectorAll(":scope > [data-testid^='simulator-device-group-']"),
    ).toHaveLength(1);
    expect(
      screen.queryByTestId(`simulator-device-group-${POOL_HOST_ID}`),
    ).toBeNull();
  });

  it("registers a live row as a simulator tile drag source", async () => {
    setCatalog([record("session-live", {})]);
    dndState.draggables = [];
    renderPanel(vi.fn());
    await screen.findByTestId("epic-simulator-row-udid-1");

    const sources = dndState.draggables
      .map((entry) => readEpicCanvasDragSourceData(entry.data))
      .filter((source) => source?.kind === SIMULATOR_TILE_DND_TYPE);
    expect(sources.at(-1)).toMatchObject({
      kind: SIMULATOR_TILE_DND_TYPE,
      epicId: EPIC,
      viewTabId: "tab-1",
      tile: {
        type: "simulator",
        hostId: HOST,
        simulatorId: "udid-1",
        platform: "ios",
        name: "iPhone 16",
        instanceKey: "udid-1",
      },
    });
  });

  it("says opened simulators don't show in the list when the catalog is not ready", async () => {
    host_.catalog = { kind: "not-ready" };
    renderPanel(vi.fn());

    expect(
      (await screen.findByTestId("simulator-list-not-ready")).textContent,
    ).toBe("Simulators you open don't show in this list yet.");
    expect(screen.queryByTestId("simulator-list-empty-state")).toBeNull();
  });

  it("dismisses a closed row with a close for that one record, and a stale read that still lists it shows no row", async () => {
    setCatalog([
      record("session-live", {}),
      record("session-ended", { endedReason: "idle" }),
    ]);
    renderPanel(vi.fn());
    const dismiss = await screen.findByTestId(
      "epic-simulator-row-dismiss-session-ended",
    );
    expect(
      screen.getByTestId("epic-simulator-ended-row-session-ended").textContent,
    ).toContain("Powered off after being idle");

    fireEvent.click(dismiss);

    await waitFor(() => {
      expect(host_.closes).toEqual([
        {
          epicId: EPIC,
          simulatorId: "udid-1",
          shutdown: false,
          sessionId: "session-ended",
        },
      ]);
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("epic-simulator-ended-row-session-ended"),
      ).toBeNull();
    });
    // The host still lists the record (its tombstone has not landed): a fresh
    // read must not bring the row back, and the live row is untouched.
    const readsBefore = host_.catalogReads;
    await refreshCatalog();
    await waitFor(() => {
      expect(host_.catalogReads).toBeGreaterThan(readsBefore);
    });
    expect(
      screen.queryByTestId("epic-simulator-ended-row-session-ended"),
    ).toBeNull();
    expect(rowFor("udid-1")).toBeTruthy();
  });

  it("closes every session in a row, one close per session", async () => {
    setCatalog([
      record("session-person", { lastActivityAt: 300 }),
      record("session-agent", { lastActivityAt: 100, drivenByAgent: true }),
    ]);
    renderPanel(vi.fn());

    fireEvent.click(
      await screen.findByTestId("epic-simulator-row-close-udid-1"),
    );

    await waitFor(() => {
      expect(host_.closes).toHaveLength(2);
    });
    expect(
      host_.closes.map((params) =>
        typeof params === "object" && params !== null && "sessionId" in params
          ? params.sessionId
          : null,
      ),
    ).toEqual(["session-person", "session-agent"]);
    await waitFor(() => {
      expect(screen.queryByTestId("epic-simulator-row-udid-1")).toBeNull();
    });
  });

  it.each([
    {
      action: "Close",
      sessionId: "session-live",
      row: () => record("session-live", {}),
      testId: "epic-simulator-row-close-udid-1",
    },
    {
      action: "Dismiss",
      sessionId: "session-ended",
      row: () => record("session-ended", { endedReason: "archived" }),
      testId: "epic-simulator-row-dismiss-session-ended",
    },
  ] as const)(
    "keeps desktop simulator $action inert on a cold pool and enables it for its ready owner",
    async (scenario) => {
      setCatalog([scenario.row()]);
      const authority = mountTestSelectionAuthority({
        hosts: [
          {
            hostId: HOST,
            kind: "remote",
            teamOwned: false,
            route: "relay" as const,
          },
        ],
      });
      renderPanel(vi.fn());

      const action = await screen.findByTestId(scenario.testId);
      expect(action.hasAttribute("disabled")).toBe(true);
      fireEvent.click(action);
      fireEvent.keyDown(action, { key: "Enter", code: "Enter" });
      expect(host_.closes).toHaveLength(0);

      act(() => {
        authority.connectComputer(HOST);
        authority.finishReturnDamping();
      });
      expect(action.hasAttribute("disabled")).toBe(false);
      fireEvent.click(action);
      await waitFor(() => expect(host_.closes).toHaveLength(1));
      expect(host_.closes[0]).toMatchObject({
        epicId: EPIC,
        sessionId: scenario.sessionId,
      });
    },
  );

  it("keeps a session whose close the host confirmed hidden when another in the row fails, and re-sends only the failed one", async () => {
    setCatalog([
      record("session-person", { lastActivityAt: 300 }),
      record("session-agent", { lastActivityAt: 100, drivenByAgent: true }),
    ]);
    host_.closeFails = new Set(["session-agent"]);
    renderPanel(vi.fn());

    fireEvent.click(
      await screen.findByTestId("epic-simulator-row-close-udid-1"),
    );

    await waitFor(() => {
      expect(world.hostErrorToast).toHaveBeenCalledTimes(1);
    });
    expect(host_.closes).toHaveLength(2);
    // The row stays: the agent's session is still live. The person's session
    // closed, so a second Close must not send its already-answered close.
    host_.closes = [];
    fireEvent.click(
      await screen.findByTestId("epic-simulator-row-close-udid-1"),
    );
    await waitFor(() => {
      expect(host_.closes).toHaveLength(1);
    });
    expect(host_.closes[0]).toMatchObject({ sessionId: "session-agent" });
  });

  describe("the person's own open", () => {
    it("shows a pending row at once, gives it the answer's sessionId, places the tile, and keeps the row until the catalog lists that session", async () => {
      const place = vi.fn();
      let answer: (response: SimulatorOpenResponse) => void = () => undefined;
      host_.openAnswer = () =>
        new Promise((resolve) => {
          answer = resolve;
        });
      renderPanel(place);

      fireEvent.click(screen.getByRole("button", { name: "Boot" }));

      const pending = await screen.findByText("Booting");
      expect(pending).toBeTruthy();
      await waitFor(() => {
        expect(host_.opens).toHaveLength(1);
      });
      const [sent] = host_.opens;
      expect(sent).toMatchObject({
        epicId: EPIC,
        simulatorId: "udid-1",
        platform: "ios",
        boot: true,
        instance: "auto",
      });
      const requestId = Object.keys(
        useSimulatorPendingOpensStore.getState().byRequestId,
      )[0];
      expect(sent).toMatchObject({ requestId });
      expect(place).not.toHaveBeenCalled();

      act(() => {
        answer(openResponse("session-new"));
      });
      await waitFor(() => {
        expect(place).toHaveBeenCalledTimes(1);
      });
      expect(place.mock.calls[0][0]).toMatchObject({
        type: "simulator",
        hostId: HOST,
        simulatorId: "udid-1",
      });
      expect(
        useSimulatorPendingOpensStore.getState().byRequestId[requestId]
          ?.sessionId,
      ).toBe("session-new");
      // The catalog has not heard of the session yet: the pending row stays.
      expect(screen.getByText("Booting")).toBeTruthy();

      setCatalog([record("session-new", {})]);
      await refreshCatalog();

      await waitFor(() => {
        expect(screen.queryByText("Booting")).toBeNull();
      });
      expect(rowFor("udid-1")).toBeTruthy();
      expect(useSimulatorPendingOpensStore.getState().byRequestId).toEqual({});
    });

    it("shows one Booting row when Boot is clicked twice before the first answers", async () => {
      // The default answer never arrives: the host is still booting, which
      // is the window the person clicks again in.
      renderPanel(vi.fn());

      fireEvent.click(screen.getByRole("button", { name: "Boot" }));
      expect(await screen.findByText("Booting")).toBeTruthy();
      await waitFor(() => {
        expect(host_.opens).toHaveLength(1);
      });

      fireEvent.click(screen.getByRole("button", { name: "Boot" }));

      await waitFor(() => {
        expect(host_.opens).toHaveLength(2);
      });
      // Two opens, each still answered in its own right - and ONE
      // placeholder for the one device they both name. The session the host
      // makes carries one of the two requestIds, so a row keyed by the other
      // had nothing left to retire it and sat beside the live row.
      expect(
        Object.keys(useSimulatorPendingOpensStore.getState().byRequestId),
      ).toHaveLength(2);
      expect(screen.getAllByText("Booting")).toHaveLength(1);
    });

    it("takes the sessionId from the stream when the answer times out, places the tile and shows no failure", async () => {
      const place = vi.fn();
      host_.openAnswer = () =>
        Promise.reject(
          new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "The host did not answer in time.",
            requestId: "request",
            method: "simulator.open",
            fatalDetails: null,
          }),
        );
      publishStream({});
      renderPanel(place);

      fireEvent.click(screen.getByRole("button", { name: "Boot" }));

      const requestId = await waitFor(() => {
        const [id] = Object.keys(
          useSimulatorPendingOpensStore.getState().byRequestId,
        );
        expect(id).toBeDefined();
        expect(
          useSimulatorPendingOpensStore.getState().byRequestId[id]?.answerLost,
        ).toBe(true);
        return id;
      });
      expect(place).not.toHaveBeenCalled();

      publishStream({
        sessions: [
          {
            ...openResponse("session-late").session,
            requestId,
          },
        ],
      });

      await waitFor(() => {
        expect(place).toHaveBeenCalledTimes(1);
      });
      expect(
        useSimulatorPendingOpensStore.getState().byRequestId[requestId]
          ?.sessionId,
      ).toBe("session-late");
      expect(world.toastError).not.toHaveBeenCalled();
      // Still pending: the catalog snapshot does not hold the session yet.
      expect(screen.getByText("Booting")).toBeTruthy();

      setCatalog([record("session-late", {})]);
      await refreshCatalog();
      await waitFor(() => {
        expect(screen.queryByText("Booting")).toBeNull();
      });
      expect(rowFor("udid-1")).toBeTruthy();
    });

    it("ends the row, with a failure, when the answer is lost and the host stops running the open with no session to show", async () => {
      const place = vi.fn();
      host_.openAnswer = () =>
        Promise.reject(
          new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "The host did not answer in time.",
            requestId: "request",
            method: "simulator.open",
            fatalDetails: null,
          }),
        );
      publishStream({});
      renderPanel(place);

      fireEvent.click(screen.getByRole("button", { name: "Boot" }));
      const requestId = await waitFor(() => {
        const [id] = Object.keys(
          useSimulatorPendingOpensStore.getState().byRequestId,
        );
        expect(id).toBeDefined();
        return id;
      });

      publishStream({ opening: [{ requestId }] });
      await waitFor(() => {
        expect(
          useSimulatorPendingOpensStore.getState().byRequestId[requestId]
            ?.seenOpening,
        ).toBe(true);
      });
      expect(screen.getByText("Booting")).toBeTruthy();

      publishStream({ opening: [] });

      await waitFor(() => {
        expect(screen.queryByText("Booting")).toBeNull();
      });
      expect(useSimulatorPendingOpensStore.getState().byRequestId).toEqual({});
      expect(world.toastError).toHaveBeenCalledWith("Couldn't open iPhone 16.");
      expect(place).not.toHaveBeenCalled();
    });

    it("says Opening for a watch of a running instance and Booting for a cold device", async () => {
      renderPanel(vi.fn());

      fireEvent.click(screen.getByRole("button", { name: "Watch" }));

      // Nothing boots: the instance is already running and the open only adds
      // the person's session to it.
      expect(await screen.findByText("Opening")).toBeTruthy();
      expect(screen.queryByText("Booting")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Boot" }));

      expect(await screen.findByText("Booting")).toBeTruthy();
    });

    it("watches the row's instance from the panel: an open naming it, and the tile placed on its answer", async () => {
      // The person's own session ended elsewhere; only the agent's holds the
      // instance, so the row has to ask for a session of its own rather than
      // focus a tile that would attach to nothing.
      setCatalog([record("session-agent", { drivenByAgent: true })]);
      let answer: (response: SimulatorOpenResponse) => void = () => undefined;
      host_.openAnswer = () =>
        new Promise((resolve) => {
          answer = resolve;
        });
      renderPanel(vi.fn());

      fireEvent.click(await screen.findByTestId("epic-simulator-row-udid-1"));

      await waitFor(() => {
        expect(host_.opens).toHaveLength(1);
      });
      expect(host_.opens[0]).toMatchObject({
        epicId: EPIC,
        simulatorId: "udid-1",
        platform: "ios",
        boot: true,
        instance: "udid-1",
      });
      expect(world.openTile).not.toHaveBeenCalled();

      act(() => {
        answer(openResponse("session-mine"));
      });

      await waitFor(() => {
        expect(world.openTile).toHaveBeenCalledTimes(1);
      });
      expect(world.openTile.mock.calls[0][0]).toMatchObject({
        node: { type: "simulator", hostId: HOST, simulatorId: "udid-1" },
        gesture: "explicit",
      });
    });

    it("drops the row at once when a Watch's answer names a session the catalog already holds", async () => {
      const place = vi.fn();
      setCatalog([record("session-held", {})]);
      host_.openAnswer = () => Promise.resolve(openResponse("session-held"));
      renderPanel(place);
      await screen.findByTestId("epic-simulator-row-udid-1");

      fireEvent.click(screen.getByRole("button", { name: "Watch" }));

      await waitFor(() => {
        expect(place).toHaveBeenCalledTimes(1);
      });
      expect(host_.opens[0]).toMatchObject({ instance: "udid-1" });
      await waitFor(() => {
        expect(useSimulatorPendingOpensStore.getState().byRequestId).toEqual(
          {},
        );
      });
      expect(screen.queryByText("Booting")).toBeNull();
      expect(screen.getAllByTestId("epic-simulator-row-udid-1")).toHaveLength(
        1,
      );
    });

    it("ends the row on the answer's session where the catalog lists no sessions at all", async () => {
      // A machine with no cloud catalog behind it: the row's successor never
      // arrives, so waiting for the snapshot to hold the session is waiting
      // for something that cannot come.
      host_.catalog = { kind: "local-only" };
      const place = vi.fn();
      host_.openAnswer = () => Promise.resolve(openResponse("session-new"));
      renderPanel(place);

      fireEvent.click(screen.getByRole("button", { name: "Boot" }));

      await waitFor(() => {
        expect(place).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(useSimulatorPendingOpensStore.getState().byRequestId).toEqual(
          {},
        );
      });
      expect(screen.queryByText("Booting")).toBeNull();
      expect(world.toastError).not.toHaveBeenCalled();
    });

    it("ends the row, with a failure, when the answer is lost and a fresh read shows the host never heard of the open", async () => {
      const place = vi.fn();
      host_.openAnswer = () =>
        Promise.reject(
          new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "The host did not answer in time.",
            requestId: "request",
            method: "simulator.open",
            fatalDetails: null,
          }),
        );
      // Neither an open in flight nor a session carrying it, and nothing on
      // this host will change again: the published state alone never moves.
      host_.listAnswer = () => STREAM_BASE;
      publishStream({});
      renderPanel(place);

      fireEvent.click(screen.getByRole("button", { name: "Boot" }));

      await waitFor(() => {
        expect(world.toastError).toHaveBeenCalledWith(
          "Couldn't open iPhone 16.",
        );
      });
      expect(useSimulatorPendingOpensStore.getState().byRequestId).toEqual({});
      expect(screen.queryByText("Booting")).toBeNull();
      expect(place).not.toHaveBeenCalled();
    });

    it("ends the row, with a failure, when the answer is lost while the stream is down and the host runs the open no longer", async () => {
      const place = vi.fn();
      host_.openAnswer = () =>
        Promise.reject(
          new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "The host did not answer in time.",
            requestId: "request",
            method: "simulator.open",
            fatalDetails: null,
          }),
        );
      // The first read catches the host still running the open; by the time
      // the stream is back and the host is asked again, it runs it no longer.
      host_.listAnswer = () =>
        host_.listReads === 1 ? openingEveryPendingOpen() : STREAM_BASE;
      renderPanel(place);

      fireEvent.click(screen.getByRole("button", { name: "Boot" }));

      // The stream is still connecting, so this read is the only word on the
      // open - and `opening` is not a failure, so the row waits.
      await waitFor(() => {
        expect(host_.listReads).toBe(1);
      });
      expect(screen.getByText("Booting")).toBeTruthy();

      // Back on a snapshot that holds neither the open nor a session for it.
      // The stream never saw this open run, so it cannot judge that absence.
      publishStream({});

      await waitFor(() => {
        expect(screen.queryByText("Booting")).toBeNull();
      });
      expect(useSimulatorPendingOpensStore.getState().byRequestId).toEqual({});
      expect(world.toastError).toHaveBeenCalledWith("Couldn't open iPhone 16.");
      expect(place).not.toHaveBeenCalled();
    });

    it("takes a second Watch's session for the first open, whose requestId the host moved off it", async () => {
      const place = vi.fn();
      host_.openAnswer = () =>
        Promise.reject(
          new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "The host did not answer in time.",
            requestId: "request",
            method: "simulator.open",
            fatalDetails: null,
          }),
        );
      publishStream({});
      renderPanel(place);

      fireEvent.click(screen.getByRole("button", { name: "Watch" }));
      const first = await waitFor(() => {
        const [id] = Object.keys(
          useSimulatorPendingOpensStore.getState().byRequestId,
        );
        expect(id).toBeDefined();
        return id;
      });
      publishStream({ opening: [{ requestId: first }] });
      await waitFor(() => {
        expect(
          useSimulatorPendingOpensStore.getState().byRequestId[first]
            ?.seenOpening,
        ).toBe(true);
      });

      // The second Watch of the instance is answered with the SAME live
      // session, and the host stamps it with that open's requestId - so the
      // first open's id is now on nothing the host publishes.
      host_.openAnswer = () => Promise.resolve(openResponse("session-held"));
      fireEvent.click(screen.getByRole("button", { name: "Watch" }));
      const second = await waitFor(() => {
        const id = Object.keys(
          useSimulatorPendingOpensStore.getState().byRequestId,
        ).find((item) => item !== first);
        expect(id).toBeDefined();
        return id;
      });
      publishStream({
        opening: [],
        sessions: [
          { ...openResponse("session-held").session, requestId: second },
        ],
      });

      await waitFor(() => {
        expect(
          useSimulatorPendingOpensStore.getState().byRequestId[first]
            ?.sessionId,
        ).toBe("session-held");
      });
      expect(world.toastError).not.toHaveBeenCalled();
    });
  });

  it("closes the drawer only after a watched simulator is placed", async () => {
    setCatalog([record("session-agent", { drivenByAgent: true })]);
    let answer: (response: SimulatorOpenResponse) => void = () => undefined;
    host_.openAnswer = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const closeDrawer = vi.fn();
    render(
      <TaskPanelDrawerContext value={closeDrawer}>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <SimulatorCatalogProvider epicId={EPIC}>
              <SimulatorsPanelBody epicId={EPIC} tabId="tab-1" />
            </SimulatorCatalogProvider>
          </TooltipProvider>
        </QueryClientProvider>
      </TaskPanelDrawerContext>,
    );

    fireEvent.click(await screen.findByTestId("epic-simulator-row-udid-1"));
    await waitFor(() => expect(host_.opens).toHaveLength(1));
    expect(closeDrawer).not.toHaveBeenCalled();
    act(() => answer(openResponse("session-mine")));
    await waitFor(() => expect(world.openTile).toHaveBeenCalledTimes(1));
    expect(closeDrawer).toHaveBeenCalledTimes(1);

    closeDrawer.mockClear();
    world.openTile.mockClear();
    host_.openAnswer = () =>
      Promise.reject(new Error("simulator open refused"));
    fireEvent.click(screen.getByTestId("epic-simulator-row-udid-1"));
    await waitFor(() => expect(world.hostErrorToast).toHaveBeenCalledTimes(1));
    expect(host_.opens).toHaveLength(2);
    expect(closeDrawer).not.toHaveBeenCalled();
    expect(world.openTile).not.toHaveBeenCalled();
  });
});
