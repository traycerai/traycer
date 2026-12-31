/** A sent answer in a tile asks the tile's computer for its tasks' titles. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  lookupAnswer,
  USER_ID,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { AnswerContent } from "@/components/chat/segments/answer-content";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { HostRpcRegistry } from "@/lib/host";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createTwoPeerHostClient } from "@/lib/host/test-support/two-peer-host-client";
import { useAuthStore } from "@/stores/auth/auth-store";

const COMPUTER = remoteEntry("host-computer", null);

const mocks = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ hostId: null, hostClient: mocks.client }),
  useOptionalHostClient: () => mocks.client,
  useHostClient: () => mocks.client,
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

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  mocks.client = null;
});

it("names a task only the tile's computer holds, while the cloud serves the app", async () => {
  mountTestSelectionAuthority({ hosts: [], readyComputers: [], pool: "ready" });
  recordNegotiatedHostMethods(COMPUTER.hostId, ["epic.getTaskContexts"]);
  recordNegotiatedHostMethods(POOL_HOST_ID, [
    "epic.getTaskContexts",
    "epic.listTasks",
  ]);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "U", email: "u@example.invalid" },
      { userId: USER_ID, username: "U" },
      [],
    );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const listTasks = () => ({ tasks: [], hasMore: false });
  const peers = createTwoPeerHostClient({
    queryClient,
    computer: COMPUTER,
    computerHandlers: {
      "epic.getTaskContexts": (params) =>
        lookupAnswer({ "task-1": "Billing cleanup" }, params),
      "epic.listTasks": listTasks,
    },
    poolHandlers: {
      "epic.getTaskContexts": (params) => lookupAnswer({}, params),
      "epic.listTasks": listTasks,
    },
  });
  mocks.client = peers.spine;

  render(
    <QueryClientProvider client={queryClient}>
      <TabHostContext.Provider value={COMPUTER.hostId}>
        <AnswerContent
          text="tell @epic:task-1"
          variant="minimap"
          className={undefined}
          plain="plain"
        />
      </TabHostContext.Provider>
    </QueryClientProvider>,
  );

  await waitFor(() =>
    expect(
      document.querySelector('[data-composer-chip="mention"]')?.textContent,
    ).toContain("Billing cleanup"),
  );
});
