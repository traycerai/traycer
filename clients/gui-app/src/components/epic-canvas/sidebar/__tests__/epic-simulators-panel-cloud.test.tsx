// A task Traycer cloud serves, with no computer: the simulators panel is in
// the rail and lists the task's sessions, read from the pool, and each row's
// Close stays disabled while its computer is offline. The REAL provider,
// availability gate and panel, over a real `HostClient` whose requester names
// the pool.
import "../../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { SimulatorCatalogRecord } from "@traycer/protocol/host/simulator/catalog-contracts";
import type { SimulatorSessionsState } from "@/lib/simulator-view/simulator-sessions-coordinator";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SimulatorCatalogProvider } from "@/components/epic-canvas/renderers/simulator-catalog-provider";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resetClosedSimulatorCatalogSessionsForTests } from "@/hooks/simulator/simulator-catalog-closed-sessions";
import { resetSimulatorSessionsCoordinatorsForTests } from "@/lib/simulator-view/simulator-sessions-coordinator";
import { resetSimulatorPendingOpensForTests } from "@/stores/epics/simulator-pending-opens-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { SimulatorsPanelBody } from "../epic-simulators-panel";
import { useSimulatorPanelAvailability } from "../use-simulator-panel-availability";

const COMPUTER_ID = "host-computer";
const EPIC = "epic-1";

const world = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  userId: "",
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({
    hosts: [
      {
        hostId: "host-computer",
        name: "Studio Mac",
        health: { state: "offline" },
      },
    ],
  }),
}));
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => null,
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => null,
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
  useEpicTileNavigation: () => ({ openTile: () => undefined }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useHostClient: () => world.client,
  useHostDirectory: () => ({ findById: () => null }),
}));
vi.mock("@/lib/host/binding-host-client", () => ({
  resolveNamedHostClient: () => world.client,
}));
vi.mock("@/lib/host/read-negotiated-method-version", () => ({
  readNegotiatedMethodVersion: () => ({ major: 1, minor: 1 }),
}));
vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => undefined,
    isDragging: false,
  }),
}));
vi.mock("@/stores/epics/canvas/store", () => ({
  useIsActiveTile: () => false,
}));
vi.mock("../simulator-create-picker", () => ({
  SimulatorCreatePicker: () => null,
}));
vi.mock("@/lib/simulator-view/use-simulator-sessions", () => {
  const idle: SimulatorSessionsState = {
    hostId: "host-computer",
    lifecycle: "connecting",
    state: null,
    errorMessage: null,
    refresh: () => undefined,
    retry: () => undefined,
  };
  return { useSimulatorSessionsForHost: () => idle };
});

const SESSION: SimulatorCatalogRecord = {
  epicId: EPIC,
  hostId: COMPUTER_ID,
  sessionId: "session-live",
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
};

function InRail(): React.ReactNode {
  const { hasSimulatorRecords } = useSimulatorPanelAvailability();
  return <div data-testid="rail-entry">{String(hasSimulatorRecords)}</div>;
}

let messenger: MockHostMessenger<HostRpcRegistry>;
let queryClient: QueryClient;

beforeEach(() => {
  resetSimulatorPendingOpensForTests();
  resetClosedSimulatorCatalogSessionsForTests();
  resetSimulatorSessionsCoordinatorsForTests();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  // Traycer cloud serves the task; the computer that ran the session is in the
  // fleet but has no session with this app.
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: COMPUTER_ID,
        kind: "remote",
        teamOwned: false,
        route: "relay" as const,
      },
    ],
  });
  recordNegotiatedHostMethods(POOL_HOST_ID, ["simulator.catalog.read"]);
  messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-pool",
    handlers: {
      "simulator.catalog.read": () => ({
        kind: "available",
        snapshot: { version: 1, records: [SESSION] },
      }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === POOL_HOST_ID ? poolEntry : null),
    messenger,
    routing: {
      plan: createHostRpcTierPlan(poolEntry),
      selectedHostId: () => null,
      serving: () => ({
        servingPeer: poolEntry,
        servingPeerMethods: null,
        servingPeerEnvironmentId: null,
      }),
    },
  });
  const context = createRequestContextFixture({ origin: "renderer" });
  spine.setRequestContext(context);
  world.userId = context.identity.userId;
  world.client = spine.createRequesterForHostId(POOL_HOST_ID);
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
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useSelectionAuthorityStore.getState().reset();
  world.client = null;
});

describe("the simulators panel on a task Traycer cloud serves", () => {
  it("is in the rail, lists the pool's sessions, and keeps each Close disabled while its computer is offline", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <SimulatorCatalogProvider epicId={EPIC}>
            <InRail />
            <SimulatorsPanelBody epicId={EPIC} tabId="tab-1" />
          </SimulatorCatalogProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    await screen.findByTestId("epic-simulator-row-udid-1");
    expect(screen.getByTestId("rail-entry").textContent).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "Close iPhone 16 in this task" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      messenger.calls
        .filter((call) => call.method === "simulator.catalog.read")
        .map((call) => call.authority.endpoint.hostId),
    ).toEqual([POOL_HOST_ID]);
  });
});
