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
import {
  assertPoolTaskLanes,
  assertTestFixture,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  useWaitRigHooks,
  type WaitRig,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import { openAllOnPool } from "@/lib/registries/test-support/epic-session-wait-rig-more";
import { isEpicParked } from "@/lib/epics/epic-parking";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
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

/** The task served by the computer, a row of the owner's, with the window showing it. */
async function openOnComputerOwnedBy(owner: HostOwnerPrincipal) {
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
  return { rig, result, computer };
}

/** The computer goes away and the move to Traycer cloud begins. */
async function computerGoesAway(rig: WaitRig): Promise<void> {
  act(() => rig.computerGoesAway());
  await waitFor(() => expect(rig.presentation().kind).toBe("establishing"));
}

/**
 * A task served by the computer for this window moves to Traycer cloud when
 * the computer goes away, and the cloud closes the candidate's status lane
 * with the fatal `EPIC_ACCESS_DENIED`.
 */
async function moveToCloudAndGetDenied(owner: HostOwnerPrincipal) {
  const opened = await openOnComputerOwnedBy(owner);
  const served = opened.rig.registry.peek(opened.rig.epicId);
  assertTestFixture(served, "expected the computer's session");
  expect(served.store.getState().permissionRole).toBe("owner");
  await computerGoesAway(opened.rig);
  await closeCandidateStatus(opened.rig, 3, "EPIC_ACCESS_DENIED", undefined);
  return opened;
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

  it("keeps waiting for the computer when the held task is parked and rebuilt while the cloud still denies it", async () => {
    const { rig, result } = await moveToCloudAndGetDenied({
      kind: "user",
      id: SIGNED_IN_USER,
    });
    await waitFor(() => expect(result.getByText(COMPUTER_COPY)).toBeTruthy());

    setEpicSurfaceVisibility(rig.epicId, rig.tabId, false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
    });
    expect(isEpicParked(rig.epicId)).toBe(true);
    setEpicSurfaceVisibility(rig.epicId, rig.tabId, true);
    expect(isEpicParked(rig.epicId)).toBe(false);
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(5));
    await closeCandidateStatus(rig, 4, "EPIC_ACCESS_DENIED", undefined);

    await waitFor(() => expect(result.getByText(COMPUTER_COPY)).toBeTruthy());
    expect(result.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(toastInfo).not.toHaveBeenCalled();
    expect(useEpicCanvasStore.getState().openTabOrder).toContain(rig.tabId);
  });

  it("closes the tab when a returned computer no longer serves the person as owner and a later outage meets the denial", async () => {
    const { rig, computer } = await moveToCloudAndGetDenied({
      kind: "user",
      id: SIGNED_IN_USER,
    });
    act(() => rig.computerComesBack());
    await waitFor(() => expect(rig.presentation().kind).toBe("ready"));
    const { session } = computer;
    assertPoolTaskLanes(session, "expected the computer's lanes");
    const editor = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "permissionChanged",
      hasBinaryPayload: false,
      authorityEpoch: computer.epoch,
      securityEpoch: 2,
      permissionRole: "editor",
    });
    if (editor.kind !== "permissionChanged")
      throw new Error("expected a permission change");
    act(() => session.status.onTransition(editor, true));
    await waitFor(() =>
      expect(
        rig.registry.peek(rig.epicId)?.store.getState().permissionRole,
      ).toBe("editor"),
    );

    setEpicSurfaceVisibility(rig.epicId, rig.tabId, false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
    });
    expect(isEpicParked(rig.epicId)).toBe(true);
    act(() => rig.computerGoesAway());
    const before = rig.spy.sessions.length;
    setEpicSurfaceVisibility(rig.epicId, rig.tabId, true);
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(before + 1));
    await closeCandidateStatus(rig, before, "EPIC_ACCESS_DENIED", undefined);

    await waitFor(() =>
      expect(toastInfo).toHaveBeenCalledWith(
        expect.stringContaining("no longer have access"),
        expect.anything(),
      ),
    );
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(rig.tabId);
  });

  it("closes the tab with the deletion notice, not the computer card, when the cloud proves the task deleted", async () => {
    const { rig, result } = await openOnComputerOwnedBy({
      kind: "user",
      id: SIGNED_IN_USER,
    });
    await computerGoesAway(rig);
    const candidate = rig.candidateAt(3);
    const { session } = candidate;
    assertPoolTaskLanes(session, "expected the candidate's lanes");
    const deleted = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: candidate.epoch,
      securityEpoch: 2,
      permissionRole: null,
      cloudSyncStatus: "connected",
      dirty: null,
      migration: null,
      deletion: {
        state: "deleted",
        attribution: {
          deletedByDisplayName: null,
          deletedByTraycerUserId: null,
        },
      },
      durability: "cloud",
    });
    if (deleted.kind !== "snapshot") throw new Error("expected a snapshot");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(deleted, true);
    });
    await closeCandidateStatus(rig, 3, "EPIC_ACCESS_DENIED", undefined);

    await waitFor(() =>
      expect(toastInfo).toHaveBeenCalledWith(
        expect.stringContaining("was deleted"),
        expect.anything(),
      ),
    );
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(rig.tabId);
    expect(result.queryByText(COMPUTER_COPY)).toBeNull();
  });

  it("still tells the person they lost access when they were not the owner on their own computer", async () => {
    const { rig, computer } = await openOnComputerOwnedBy({
      kind: "user",
      id: SIGNED_IN_USER,
    });
    const { session } = computer;
    assertPoolTaskLanes(session, "expected the computer's lanes");
    const editor = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "permissionChanged",
      hasBinaryPayload: false,
      authorityEpoch: computer.epoch,
      securityEpoch: 2,
      permissionRole: "editor",
    });
    if (editor.kind !== "permissionChanged")
      throw new Error("expected a permission change");
    act(() => session.status.onTransition(editor, true));
    await waitFor(() =>
      expect(
        rig.registry.peek(rig.epicId)?.store.getState().permissionRole,
      ).toBe("editor"),
    );
    await computerGoesAway(rig);
    await closeCandidateStatus(rig, 3, "EPIC_ACCESS_DENIED", undefined);

    await waitFor(() =>
      expect(toastInfo).toHaveBeenCalledWith(
        expect.stringContaining("no longer have access"),
        expect.anything(),
      ),
    );
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(rig.tabId);
  });
});
