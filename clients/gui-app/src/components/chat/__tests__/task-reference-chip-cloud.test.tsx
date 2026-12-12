// A task chip on Traycer cloud with no computer: the window's client names no
// host, and the cloud holds the task's title itself. The REAL chip in a
// transcript asks the pool through the real `HostClient` dispatch, over a
// recording transport per peer.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import {
  lookupAnswer,
  USER_ID,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { TextSegment } from "@/components/chat/segments/text-segment";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";

const TASK_ID = "6f1c2a9e-4b7d-4e21-9c3a-1d2e3f4a5b6c";

const mocks = vi.hoisted(() => ({
  windowClient: null as HostClient<HostRpcRegistry> | null,
}));

// The app's client, which names no host while Traycer cloud serves.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => mocks.windowClient,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ state: { location: { pathname: "/epics" } } }),
}));

let queryClient: QueryClient;
let messenger: MockHostMessenger<HostRpcRegistry>;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  mountTestSelectionAuthority({ hosts: [], readyComputers: [], pool: "ready" });
  recordNegotiatedHostMethods(POOL_HOST_ID, ["epic.getTaskContexts"]);
  messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-pool",
    handlers: {
      "epic.getTaskContexts": (params) =>
        lookupAnswer({ [TASK_ID]: "Ship the release" }, params),
    },
  });
  const findHostById = (hostId: string): HostDirectoryEntry | null =>
    hostId === poolEntry.hostId ? poolEntry : null;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById,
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
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  mocks.windowClient = spine.createRequesterForHostId(null);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "U", email: "u@example.com" },
      { userId: USER_ID, username: "U" },
      [],
    );
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  mocks.windowClient = null;
});

function Providers(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
}

describe("a task chip on Traycer cloud with no computer", () => {
  it("shows the task's title for a task the window does not hold, asked of the pool", async () => {
    render(
      <TextSegment
        findUnitId={null}
        markdown={`In flight: ${TASK_ID} today.`}
        isStreaming={false}
        nextStepActions={null}
      />,
      { wrapper: Providers },
    );

    const chip = await screen.findByRole("button", {
      name: "Ship the release",
    });

    expect(chip.getAttribute("data-task-reference")).toBe(TASK_ID);
    expect(
      messenger.calls
        .filter((call) => call.method === "epic.getTaskContexts")
        .map((call) => call.authority.endpoint.hostId),
    ).toEqual([POOL_HOST_ID]);
  });
});
