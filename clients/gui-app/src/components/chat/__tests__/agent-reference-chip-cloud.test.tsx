// An agent chip on a task Traycer cloud serves: with no computer the window's
// client names no host, and the cloud resolves the reference itself. The REAL
// chip in a transcript, in an open task, asks through the real `HostClient`
// dispatch over a recording transport, for a reference in a code span and for
// a complete id in text that is no task.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import {
  AGENT_ID,
  USER_ID,
  disposeOpenEpicListings,
  lookupAnswer,
  openEpicListing,
  referencedAgent,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { TextSegment } from "@/components/chat/segments/text-segment";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";

const COMPUTER = remoteEntry("host-computer", null);
const TITLE = "Fix the build";

const mocks = vi.hoisted(() => ({
  windowClient: null as HostClient<HostRpcRegistry> | null,
}));

// The app's client: it names no host while Traycer cloud serves, and the
// computer's own requester while a computer does.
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
let spine: HostClient<HostRpcRegistry>;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req",
    handlers: {
      "epic.getTaskContexts": (params) => lookupAnswer({}, params),
      "agent.resolveReference": () => ({
        result: {
          match: "agent",
          agent: referencedAgent({ title: TITLE }),
        },
      }),
    },
  });
  const directory = new Map<string, HostDirectoryEntry>(
    [COMPUTER, poolEntry].map((entry) => [entry.hostId, entry]),
  );
  spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => directory.get(hostId) ?? null,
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
  disposeOpenEpicListings();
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

function renderInOpenTask(markdown: string): HTMLElement {
  const handle = openEpicListing({ chats: [] });
  return render(
    <EpicSessionContext value={handle}>
      <TextSegment
        findUnitId={null}
        markdown={markdown}
        isStreaming={false}
        nextStepActions={null}
      />
    </EpicSessionContext>,
    { wrapper: Providers },
  ).container;
}

function hostsAsked(method: string): string[] {
  return messenger.calls
    .filter((call) => call.method === method)
    .map((call) => call.authority.endpoint.hostId);
}

describe("an agent chip on a task Traycer cloud serves, with no computer", () => {
  beforeEach(() => {
    mountTestSelectionAuthority({
      hosts: [],
      readyComputers: [],
      pool: "ready",
    });
    mocks.windowClient = spine.createRequesterForHostId(null);
  });

  it("shows the agent's title for a reference in a code span, asked of the pool", async () => {
    recordNegotiatedHostMethods(POOL_HOST_ID, ["agent.resolveReference"]);
    renderInOpenTask(`Handed to \`${AGENT_ID}\` today.`);

    await screen.findByRole("button", { name: TITLE });

    expect(hostsAsked("agent.resolveReference")).toEqual([POOL_HOST_ID]);
  });

  it("shows the agent's title for a complete id in text that is no task, asked of the pool", async () => {
    recordNegotiatedHostMethods(POOL_HOST_ID, [
      "agent.resolveReference",
      "epic.getTaskContexts",
    ]);
    renderInOpenTask(`Handed to ${AGENT_ID} today.`);

    await screen.findByRole("button", { name: TITLE });

    expect(hostsAsked("agent.resolveReference")).toEqual([POOL_HOST_ID]);
  });

  it("shows the id as written, and asks nothing, when the pool lacks the method", async () => {
    recordNegotiatedHostMethods(POOL_HOST_ID, ["host.status"]);
    const container = renderInOpenTask(`Handed to \`${AGENT_ID}\` today.`);

    await waitFor(() => {
      expect(container.textContent).toContain(AGENT_ID);
    });
    expect(screen.queryByRole("button", { name: TITLE })).toBeNull();
    expect(messenger.calls).toEqual([]);
  });
});

describe("an agent chip on a task a computer serves", () => {
  it("asks that computer", async () => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: COMPUTER.hostId,
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: [COMPUTER.hostId],
    });
    recordNegotiatedHostMethods(COMPUTER.hostId, ["agent.resolveReference"]);
    mocks.windowClient = spine.createRequesterForHostId(COMPUTER.hostId);
    renderInOpenTask(`Handed to \`${AGENT_ID}\` today.`);

    await screen.findByRole("button", { name: TITLE });

    expect(hostsAsked("agent.resolveReference")).toEqual([COMPUTER.hostId]);
  });
});
