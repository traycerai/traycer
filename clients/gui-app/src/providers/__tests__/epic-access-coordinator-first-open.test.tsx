/**
 * A task refused on its first open here is looked for before anything closes.
 *
 * Real: the coordinator, the search, the session registry and the host client.
 * Faked: the cloud's answer, the router, `sonner`, and the session controller's
 * page state (its own behaviour is covered on a real session in
 * `epic-session-controller.test.tsx`).
 */
import { taskHolderBinding } from "@/providers/__tests__/task-holder-test-binding";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskContextResult } from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import * as holder from "@/lib/epics/search-task-holder";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
  type EpicSessionPresentationState,
  type EpicSessionRefusal,
} from "@/lib/registries/epic-session-registry";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useTabsStore } from "@/stores/tabs/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const COMPUTER_ID = "host-a";

const mocks = vi.hoisted(() => ({
  toastInfo: vi.fn(),
  navigate: vi.fn(() => Promise.resolve()),
  activeEpicId: { current: null as string | null },
  binding: { current: null as object | null },
  presentation: { current: null as object | null },
  listeners: new Set<() => void>(),
  presentRefusal:
    vi.fn<(epicId: string, refusal: EpicSessionRefusal) => void>(),
  openOnHost: vi.fn(),
  listTaskHosts: vi.fn(),
  computers: new Array<HostDirectoryEntry>(),
  directoryRefreshing: false,
  keptOnComputer: new Array<string>(),
}));

vi.mock("sonner", () => ({ toast: { info: mocks.toastInfo } }));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
  useRouterState: () => mocks.activeEpicId.current,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => mocks.binding.current,
}));

vi.mock("@/lib/registries/epic-session-controller", () => ({
  getEpicSessionController: () => ({
    redirectTeamRefusal: () => "unhandled",
    presentRefusal: mocks.presentRefusal,
    openOnHost: mocks.openOnHost,
    readPresentation: () => mocks.presentation.current,
    subscribe: (listener: () => void) => {
      mocks.listeners.add(listener);
      return () => mocks.listeners.delete(listener);
    },
  }),
}));

/** The page's state, as the controller would publish it. */
function publish(presentation: EpicSessionPresentationState | null): void {
  mocks.presentation.current = presentation;
  for (const listener of mocks.listeners) listener();
}

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "Viewer", email: "viewer@example.com" },
      { userId, username: "viewer" },
      [],
    );
}

function installCloud(answer: () => Promise<TaskContextResult>) {
  const { binding, asked } = taskHolderBinding(EPIC_ID, answer, mocks);
  mocks.binding.current = binding;
  return asked;
}

/** The task's session on `hostId`, never loaded, with its tab open. */
function openSession(hostId: string): OpenEpicStoreHandle {
  const handle = openStoreForTestAtHost(
    {
      epicId: EPIC_ID,
      userId: "user-1",
      factories: silentLaneFactories(),
      writeCommand: null,
    },
    hostId,
  );
  handleHostIds.set(handle, hostId);
  act(() => {
    __getOpenEpicRegistryForTests().acquire(EPIC_ID, () => handle);
    useEpicCanvasStore.setState({
      tabsById: {
        [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Synthetic task" },
      },
      canvasByTabId: { [TAB_ID]: createEmptyCanvas() },
      openTabOrder: [TAB_ID],
      activeTabId: TAB_ID,
      mostRecentTabIdByEpicId: { [EPIC_ID]: TAB_ID },
      artifactTreeByEpicId: { [EPIC_ID]: [] },
    });
    const ref = { kind: "epic" as const, id: TAB_ID };
    useTabsStore.setState({
      version: 2,
      items: [{ kind: "tab", id: `tab:epic:${TAB_ID}`, ref }],
      activeItemId: `tab:epic:${TAB_ID}`,
      stripOrder: [ref],
      systemTabs: { history: null, settings: null },
    });
  });
  return handle;
}

function refuse(handle: OpenEpicStoreHandle): void {
  act(() => handle.store.setState({ accessLost: true }));
}

function mount(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicAccessCoordinator />
    </QueryClientProvider>,
  );
}

const lastRefusal = (): EpicSessionRefusal | undefined =>
  mocks.presentRefusal.mock.calls.at(-1)?.[1];

const FOUND: TaskContextResult = { status: "found", task: { epic: null } };
const DENIED: TaskContextResult = { status: "unknown", reason: "denied" };
const UNKNOWN_HERE: TaskContextResult = {
  status: "unknown",
  reason: "not-found-or-not-permitted",
};

function reset(): void {
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useAuthStore.getState().setSignedOut();
  mocks.binding.current = null;
  mocks.presentation.current = null;
  mocks.activeEpicId.current = EPIC_ID;
  mocks.listeners.clear();
  mocks.listTaskHosts.mockClear();
  mocks.computers.length = 0;
  mocks.directoryRefreshing = false;
  mocks.keptOnComputer.length = 0;
  mocks.toastInfo.mockClear();
  mocks.navigate.mockClear();
  mocks.openOnHost.mockReset();
  mocks.presentRefusal.mockReset();
  mocks.presentRefusal.mockImplementation(
    (_epicId: string, refusal: EpicSessionRefusal) => {
      publish({
        kind: "failed",
        targetHostId: null,
        originalHostId: null,
        unserved: refusal.unserved,
      });
    },
  );
  mocks.openOnHost.mockImplementation(() => {
    publish({ kind: "establishing", targetHostId: null, originalHostId: null });
  });
}

describe("a task refused on its first open", () => {
  beforeEach(() => {
    reset();
    signIn("user-1");
  });
  afterEach(() => {
    cleanup();
    reset();
  });

  it("asks before closing, then opens it where it is", async () => {
    const asked = installCloud(() => Promise.resolve(FOUND));
    mount();
    refuse(openSession(COMPUTER_ID));

    await waitFor(() =>
      expect(mocks.openOnHost).toHaveBeenCalledExactlyOnceWith(
        EPIC_ID,
        POOL_HOST_ID,
      ),
    );
    expect(mocks.presentRefusal.mock.calls[0]).toEqual([
      EPIC_ID,
      { unserved: "looking", computers: [] },
    ]);
    expect(asked).toHaveBeenCalledOnce();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([TAB_ID]);
    expect(mocks.toastInfo).not.toHaveBeenCalled();
  });

  it("opens it on a computer of the person's that has it", async () => {
    // The cloud is asked first and does not know it; the computer keeps it.
    let answers = 0;
    installCloud(() =>
      Promise.resolve((answers += 1) === 1 ? UNKNOWN_HERE : FOUND),
    );
    mocks.computers.push(remoteEntry("host-b", null));
    mocks.keptOnComputer.push(EPIC_ID);
    mount();
    refuse(openSession(COMPUTER_ID));

    await waitFor(() =>
      expect(mocks.openOnHost).toHaveBeenCalledExactlyOnceWith(
        EPIC_ID,
        "host-b",
      ),
    );
  });

  it("looks again when the task's last tab was closed and is reopened", async () => {
    installCloud(() => Promise.resolve(FOUND));
    mocks.computers.push(remoteEntry("host-b", null));
    mocks.keptOnComputer.push(EPIC_ID);
    mount();
    refuse(openSession(COMPUTER_ID));
    await waitFor(() => expect(mocks.openOnHost).toHaveBeenCalledOnce());
    act(() => __getOpenEpicRegistryForTests().disposeAll());
    const loaded = openSession("host-b");
    act(() => loaded.store.setState({ snapshotLoaded: true }));

    act(() => {
      useEpicCanvasStore.getState().openEpicTab("epic-2", "Another task");
      useEpicCanvasStore.getState().closeTab(TAB_ID);
      __getOpenEpicRegistryForTests().disposeAll();
      publish(null);
    });
    refuse(openSession(COMPUTER_ID));

    await waitFor(() => expect(mocks.openOnHost).toHaveBeenCalledTimes(2));
    expect(mocks.openOnHost).toHaveBeenLastCalledWith(EPIC_ID, "host-b");
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([TAB_ID]);
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("closes a loaded task that is refused after its session was replaced", async () => {
    const asked = installCloud(() => Promise.resolve(FOUND));
    mount();
    const loaded = openSession(COMPUTER_ID);
    act(() => loaded.store.setState({ snapshotLoaded: true }));
    act(() => __getOpenEpicRegistryForTests().disposeAll());

    refuse(openSession(COMPUTER_ID));

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(asked).not.toHaveBeenCalled();
  });

  it("asks who holds a task the cloud leaves to its computer", async () => {
    installCloud(() => Promise.resolve(DENIED));
    mount();

    act(() =>
      publish({
        kind: "failed",
        targetHostId: null,
        originalHostId: null,
        unserved: "computer",
      }),
    );

    await waitFor(() =>
      expect(mocks.listTaskHosts).toHaveBeenCalledExactlyOnceWith({
        taskId: EPIC_ID,
      }),
    );
    await waitFor(() => expect(lastRefusal()?.unserved).toBe("computer"));
  });

  it.each([
    ["an explicit denial closes the task", DENIED, true],
    ["absence alone leaves the task page in place", UNKNOWN_HERE, false],
  ] as const)(
    "after a missing snapshot, %s",
    async (_label, answer, closes) => {
      installCloud(() => Promise.resolve(answer));
      mount();
      const handle = openSession(COMPUTER_ID);
      act(() =>
        handle.store.setState({
          snapshotFetchError: {
            code: "NOT_FOUND",
            message: "room is unavailable",
            upgradeGuidance: null,
          },
        }),
      );
      if (closes) {
        await waitFor(() =>
          expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
        );
      } else {
        await waitFor(() => expect(lastRefusal()?.unserved).toBe("no-access"));
        expect(useEpicCanvasStore.getState().openTabOrder).toEqual([TAB_ID]);
      }
    },
  );

  it("closes on denial once no computer of the person has the task", async () => {
    installCloud(() => Promise.resolve(DENIED));
    mount();
    refuse(openSession(COMPUTER_ID));

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(mocks.navigate).toHaveBeenCalledOnce();
  });

  it.each([
    ["nothing changed", () => undefined, "closed"],
    [
      "a computer came online",
      () => void mocks.computers.push(remoteEntry("host-b", null)),
      "not-found",
    ],
    [
      "the list is being read again",
      () => {
        mocks.directoryRefreshing = true;
      },
      "not-found",
    ],
  ])(
    "takes everyone's no as an answer only for the computers it asked: %s",
    async (_case, meanwhile, unserved) => {
      const answer = Promise.withResolvers<TaskContextResult>();
      const asked = installCloud(() => answer.promise);
      mount();
      refuse(openSession(COMPUTER_ID));
      await waitFor(() => expect(asked).toHaveBeenCalledOnce());

      meanwhile();
      answer.resolve(UNKNOWN_HERE);

      await waitFor(() => {
        if (unserved === "closed")
          expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
        else expect(lastRefusal()?.unserved).toBe(unserved);
      });
    },
  );

  it("does not open again on a server that said yes and then refused", async () => {
    installCloud(() => Promise.resolve(FOUND));
    mount();
    refuse(openSession(COMPUTER_ID));
    await waitFor(() => expect(mocks.openOnHost).toHaveBeenCalledOnce());

    act(() => __getOpenEpicRegistryForTests().disposeAll());
    refuse(openSession(POOL_HOST_ID));

    await waitFor(() => expect(lastRefusal()?.unserved).toBe("not-found"));
    expect(mocks.openOnHost).toHaveBeenCalledOnce();
  });

  it("cancels the lookup as soon as the task loads", async ({
    onTestFinished,
  }) => {
    const searches = vi.spyOn(holder, "searchTaskHolder");
    onTestFinished(() => {
      searches.mockRestore();
    });
    const answer = Promise.withResolvers<TaskContextResult>();
    const asked = installCloud(() => answer.promise);
    mount();
    const handle = openSession(COMPUTER_ID);
    refuse(handle);
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    const [, signal] = searches.mock.calls[0];

    act(() => handle.store.setState({ snapshotLoaded: true }));
    expect(signal.aborted).toBe(true);
    answer.resolve(FOUND);
  });

  it("cancels a pending lookup before a second refusal takes its place", async ({
    onTestFinished,
  }) => {
    const searches = vi.spyOn(holder, "searchTaskHolder");
    onTestFinished(() => {
      searches.mockRestore();
    });
    const first = Promise.withResolvers<TaskContextResult>();
    const asked = installCloud(() => first.promise);
    mount();
    refuse(openSession(COMPUTER_ID));
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    const [, initial] = searches.mock.calls[0];

    act(() => __getOpenEpicRegistryForTests().disposeAll());
    refuse(openSession("host-b"));
    await waitFor(() => expect(searches).toHaveBeenCalledTimes(2));
    expect(initial.aborted).toBe(true);
    expect(searches.mock.calls[1][0].refusedHostIds).toEqual(
      new Set([COMPUTER_ID, "host-b"]),
    );
    first.resolve(FOUND);
    await waitFor(() =>
      expect(mocks.openOnHost).toHaveBeenCalledExactlyOnceWith(
        EPIC_ID,
        POOL_HOST_ID,
      ),
    );
  });

  it("asks again after a Retry", async () => {
    const asked = installCloud(() => Promise.resolve(UNKNOWN_HERE));
    mocks.directoryRefreshing = true;
    mount();
    const handle = openSession(COMPUTER_ID);
    refuse(handle);
    await waitFor(() => expect(lastRefusal()?.unserved).toBe("not-found"));

    act(() =>
      publish({
        kind: "establishing",
        targetHostId: null,
        originalHostId: null,
      }),
    );
    act(() => __getOpenEpicRegistryForTests().disposeAll());
    refuse(openSession(COMPUTER_ID));

    await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
  });

  it("does nothing with an answer that arrives for the last account", async () => {
    const answer = Promise.withResolvers<TaskContextResult>();
    const asked = installCloud(() => answer.promise);
    mount();
    refuse(openSession(COMPUTER_ID));
    await waitFor(() => expect(asked).toHaveBeenCalled());

    act(() => signIn("user-2"));
    await act(async () => {
      answer.resolve(FOUND);
      await answer.promise;
    });

    expect(mocks.openOnHost).not.toHaveBeenCalled();
    expect(mocks.presentRefusal).toHaveBeenCalledOnce();
  });

  it("closes a background task as before, asking nobody", async () => {
    const asked = installCloud(() => Promise.resolve(FOUND));
    mocks.activeEpicId.current = null;
    mount();
    refuse(openSession(COMPUTER_ID));

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(asked).not.toHaveBeenCalled();
  });
});
