import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { epicStatusSubscribeServerFrameSchemaV13 } from "@traycer/protocol/host/epic/status-subscribe";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { useCloseRealTabsWhenNotEditable } from "@/hooks/browser/use-close-real-tabs-when-not-editable";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { RunnerHostContext } from "@/providers/runner-host-context";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneStateSnapshot,
  laneTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

interface ControlledEpicStore {
  readonly handle: OpenedStoreForTest;
  /** The host serves the task to an editor. */
  readonly serveToEditor: () => void;
  /**
   * The status lane states a new role at a new security epoch, as the host
   * does on a grant change. A granted role shows only once the records
   * stream the client reopens has delivered fresh records, so the host
   * answers it: open, then the records snapshot.
   */
  readonly changePermission: (role: PermissionRole | null) => void;
}

function openControlledEpicStore(epicId: string): ControlledEpicStore {
  const lanes: LaneSessionDriver = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId,
        title: "Task",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId,
    userId: "user-1",
    factories: lanes.factories,
    writeCommand: () => Promise.resolve({ hostId: "host-1" }),
  });
  let securityEpoch = 1;
  return {
    handle,
    serveToEditor: () => {
      lanes.serve(laneTask({ title: "Task", permissionRole: "editor" }));
    },
    changePermission: (role) => {
      securityEpoch += 1;
      const frame = epicStatusSubscribeServerFrameSchemaV13.parse({
        kind: "permissionChanged",
        hasBinaryPayload: false,
        authorityEpoch: "epoch-1",
        securityEpoch,
        permissionRole: role,
      });
      if (frame.kind !== "permissionChanged") {
        throw new Error(`expected a permission change, got ${frame.kind}`);
      }
      const previousRecords = lanes.stateCallbacks();
      lanes.statusCallbacks().onTransition(frame, true);
      if (role === null) return;
      const records = lanes.stateCallbacks();
      expect(records, "the regrant must reopen the records lane").not.toBe(
        previousRecords,
      );
      records.onConnectionStatus("open", null, null, null);
      records.onSnapshot(
        laneStateSnapshot({
          authorityEpoch: "epoch-1",
          basis: "cold",
          position: 0,
          title: "Task",
          artifactRecords: [],
          deletedArtifacts: [],
          commentThreads: [],
        }),
      );
    },
  };
}

function makeRunnerHost(browserView: FakeBrowserViewBridge): IRunnerHost {
  return createFakeRunnerHost({ browserView });
}

describe("useCloseRealTabsWhenNotEditable", () => {
  const storesToDispose: OpenEpicStoreHandle[] = [];

  afterEach(() => {
    cleanup();
    for (const store of storesToDispose.splice(0)) store.dispose();
    vi.clearAllMocks();
  });

  function mountHook(
    epicId: string,
    handle: OpenEpicStoreHandle,
    runnerHost: IRunnerHost | null,
  ): { readonly queryClient: QueryClient } {
    storesToDispose.push(handle);
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    function wrapper(props: { readonly children: ReactNode }): ReactNode {
      return (
        <QueryClientProvider client={queryClient}>
          <RunnerHostContext value={runnerHost}>
            <EpicSessionContext.Provider value={handle}>
              {props.children}
            </EpicSessionContext.Provider>
          </RunnerHostContext>
        </QueryClientProvider>
      );
    }
    renderHook(() => useCloseRealTabsWhenNotEditable(epicId), { wrapper });
    return { queryClient };
  }

  it("closes only that task's real tabs on the edge when permissionRole stops being editable, and re-arms if editable returns", async () => {
    const browserView = new FakeBrowserViewBridge({});
    const closeSpy = vi.spyOn(browserView, "closeRealTabsOfTask");
    const store = openControlledEpicStore("epic-a");
    store.serveToEditor();
    await store.handle.flush();

    const { queryClient } = mountHook(
      "epic-a",
      store.handle,
      makeRunnerHost(browserView),
    );
    expect(closeSpy).not.toHaveBeenCalled();

    act(() => {
      store.changePermission(null);
    });
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
    expect(closeSpy).toHaveBeenCalledWith("epic-a");

    act(() => {
      store.changePermission("owner");
    });
    // The premise of the re-arm: the task really is editable again.
    await waitFor(() => {
      expect(store.handle.store.getState().permissionRole).toBe("owner");
    });
    expect(closeSpy).toHaveBeenCalledTimes(1);

    act(() => {
      store.changePermission(null);
    });
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(2);
    });
    expect(closeSpy).toHaveBeenNthCalledWith(2, "epic-a");

    queryClient.clear();
  });

  it("does not fire when mounted already non-editable or when runnerHost is null", async () => {
    const browserView = new FakeBrowserViewBridge({});
    const closeSpy = vi.spyOn(browserView, "closeRealTabsOfTask");
    const viewer = openControlledEpicStore("epic-a");
    viewer.serveToEditor();
    viewer.changePermission(null);
    await viewer.handle.flush();

    const first = mountHook(
      "epic-a",
      viewer.handle,
      makeRunnerHost(browserView),
    );
    expect(closeSpy).not.toHaveBeenCalled();
    first.queryClient.clear();

    const noHost = openControlledEpicStore("epic-b");
    noHost.serveToEditor();
    await noHost.handle.flush();
    const second = mountHook("epic-b", noHost.handle, null);
    act(() => {
      noHost.changePermission(null);
    });
    expect(closeSpy).not.toHaveBeenCalled();
    second.queryClient.clear();
  });
});
