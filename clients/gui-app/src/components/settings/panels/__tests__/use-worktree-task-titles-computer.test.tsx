// Settings ▸ Worktrees asks the computer it is showing for its owners' task
// titles, even while Traycer cloud serves the app: a computer's local-homed
// tasks get their titles from it. The REAL hook over a real `HostClient` that
// names the computer, with a recording transport per peer.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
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
import type { WorktreeHostEntryV14 } from "@traycer/protocol/host/index";
import {
  lookupAnswer,
  USER_ID,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { useWorktreeTaskTitles } from "@/components/settings/panels/use-worktree-task-titles";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";

const COMPUTER = remoteEntry("host-computer", null);

const mocks = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => mocks.client,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => mocks.client,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: "host-computer",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
    requestContextUserId: "user-test",
  }),
}));
const EPIC_ID = "epic-local-homed";

function worktreeOwnedBy(epicId: string): WorktreeHostEntryV14 {
  return {
    worktreePath: "/wt/a",
    branch: "feat",
    repoLabel: "acme/app",
    repoIdentifier: { owner: "acme", repo: "app" },
    inUse: false,
    uncommittedCount: 0,
    gitRemovable: true,
    scripts: null,
    owners: [{ epicId, ownerKind: "chat", ownerId: "chat-1", updatedAt: 1 }],
    lastActivityAt: null,
    branchStatus: null,
    createdAt: null,
    prState: null,
    prNumber: null,
    prUrl: null,
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: false,
    resolvedAt: null,
  };
}

let queryClient: QueryClient;
let messenger: MockHostMessenger<HostRpcRegistry>;
let computerClient: HostClient<HostRpcRegistry>;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // Traycer cloud serves the app, and the Worktrees page shows a computer.
  mountTestSelectionAuthority({ hosts: [], readyComputers: [], pool: "ready" });
  recordNegotiatedHostMethods(COMPUTER.hostId, [
    "epic.getTaskContexts",
    "epic.listTasks",
  ]);
  recordNegotiatedHostMethods(POOL_HOST_ID, ["epic.getTaskContexts"]);
  messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req",
    handlers: {
      "epic.getTaskContexts": (params) => lookupAnswer({}, params),
      "epic.listTasks": () => ({ tasks: [], hasMore: false }),
    },
  });
  const directory = new Map<string, HostDirectoryEntry>(
    [COMPUTER, poolEntry].map((entry) => [entry.hostId, entry]),
  );
  const spine = new HostClient<HostRpcRegistry>({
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
  computerClient = spine.createRequesterForHostId(COMPUTER.hostId);
  mocks.client = computerClient;
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "U", email: "u@example.com" },
      { userId: USER_ID, username: "U" },
      [],
    );
});

afterEach(() => {
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    props.children,
  );
}

describe("Settings ▸ Worktrees' task titles", () => {
  it("are asked of the computer the page names, not of Traycer cloud that serves the app", async () => {
    renderHook(
      () =>
        useWorktreeTaskTitles(computerClient, [worktreeOwnedBy(EPIC_ID)], true),
      { wrapper },
    );

    await waitFor(() => {
      expect(
        messenger.calls.filter(
          (call) => call.method === "epic.getTaskContexts",
        ),
      ).not.toHaveLength(0);
    });
    expect(
      new Set(
        messenger.calls
          .filter((call) => call.method === "epic.getTaskContexts")
          .map((call) => call.authority.endpoint.hostId),
      ),
    ).toEqual(new Set([COMPUTER.hostId]));
  });
});
