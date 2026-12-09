import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import { openAllOnPool } from "@/lib/registries/test-support/epic-session-wait-rig-more";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { COMPUTER_COPY } from "./epic-shell-cloud-refusal-fixture";
import {
  closeCandidateStatus,
  installShellFakeTimers,
} from "./epic-shell-typing-fixture";
import { renderSessionSurface } from "./epic-shell-typing-render";

const { toastInfo } = vi.hoisted(() => ({ toastInfo: vi.fn() }));
vi.mock("sonner", () => ({ toast: { info: toastInfo } }));

const COMPUTER_ID = "host-a";
const SIGNED_IN_USER = "synthetic-user";

/** Serves `owner` as the directory's owner of the computer, through the controller's own host lookup. */
function installComputerOwnedBy(owner: HostOwnerPrincipal): void {
  const row = { ...remoteEntry(COMPUTER_ID, null), owner };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "own-computer-denial",
      handlers: {},
    }),
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === COMPUTER_ID ? row : null),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "test" }),
  );
  const clients = new Map([
    [COMPUTER_ID, spine.createRequesterForHostId(COMPUTER_ID)],
    [POOL_HOST_ID, spine.createRequesterForHostId(POOL_HOST_ID)],
  ]);
  installTestEpicSessionEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    resolveHostClient: (id) => clients.get(id) ?? null,
  });
}

/** The access coordinator beside the shell, as the app mounts it. */
function mountAccessCoordinator(): void {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <EpicAccessCoordinator />
        <Outlet />
      </>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/**
 * A task served by the computer for this window moves to Traycer cloud when
 * the computer goes away, and the cloud closes the candidate's status lane
 * with the fatal `EPIC_ACCESS_DENIED`.
 */
async function moveToCloudAndGetDenied(owner: HostOwnerPrincipal) {
  installShellFakeTimers();
  const rig = await openAllOnPool("own-computer-denial", 0);
  installComputerOwnedBy(owner);
  const result = renderSessionSurface(rig, []);
  useTabsStore.setState({
    version: 2,
    items: [
      {
        kind: "tab" as const,
        id: `tab:epic:${rig.tabId}`,
        ref: { kind: "epic", id: rig.tabId },
      },
    ],
    activeItemId: `tab:epic:${rig.tabId}`,
    stripOrder: [{ kind: "epic", id: rig.tabId }],
    systemTabs: { history: null, settings: null },
  });
  mountAccessCoordinator();
  const computer = await rig.beginReturn({ sessionIndex: 2, explicit: false });
  rig.computerCloudBack(computer);
  await waitFor(() => expect(rig.servingHostId()).toBe(COMPUTER_ID));
  const served = rig.registry.peek(rig.epicId);
  assertTestFixture(served, "expected the computer's session");
  expect(served.store.getState().permissionRole).toBe("owner");
  act(() => rig.computerGoesAway());
  await waitFor(() => expect(rig.presentation().kind).toBe("establishing"));
  await closeCandidateStatus(rig, 3, "EPIC_ACCESS_DENIED", undefined);
  return { rig, result };
}

describe("the pool's denial of an open tab's task", () => {
  useWaitRigHooks();
  afterEach(() => {
    cleanup();
    toastInfo.mockClear();
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useSelectionAuthorityStore.getState().reset();
    vi.unstubAllGlobals();
  });

  it("waits for the person's own computer, with the tab open and no access toast, then reopens on it", async () => {
    const { rig, result } = await moveToCloudAndGetDenied({
      kind: "user",
      id: SIGNED_IN_USER,
    });

    await waitFor(() => expect(result.getByText(COMPUTER_COPY)).toBeTruthy());
    expect(result.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(toastInfo).not.toHaveBeenCalled();
    expect(useEpicCanvasStore.getState().openTabOrder).toContain(rig.tabId);

    act(() => rig.computerComesBack());
    await waitFor(() => expect(rig.presentation().kind).toBe("ready"));
    expect(rig.servingHostId()).toBe(COMPUTER_ID);
    expect(result.queryByText(COMPUTER_COPY)).toBeNull();
    expect(toastInfo).not.toHaveBeenCalled();
  });

  it("still tells the person they lost access, and closes the tab, when the computer was not their own", async () => {
    const { rig } = await moveToCloudAndGetDenied({
      kind: "user",
      id: "another-user",
    });

    await waitFor(() =>
      expect(toastInfo).toHaveBeenCalledWith(
        expect.stringContaining("no longer have access"),
        expect.anything(),
      ),
    );
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(rig.tabId);
  });
});
