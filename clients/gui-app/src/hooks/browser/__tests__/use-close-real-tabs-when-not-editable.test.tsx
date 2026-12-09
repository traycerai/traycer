import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { useCloseRealTabsWhenNotEditable } from "@/hooks/browser/use-close-real-tabs-when-not-editable";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { RunnerHostContext } from "@/providers/runner-host-context";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

function makeSnapshotMeta(
  epicId: string,
  permissionRole: PermissionRole | null,
): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight:
      permissionRole === null
        ? null
        : {
            id: epicId,
            title: "Task",
            initialUserPrompt: "",
            ticketCount: 0,
            specCount: 0,
            storyCount: 0,
            reviewCount: 0,
            status: "open",
            createdAt: 0,
            updatedAt: 0,
            createdBy: "u",
            version: "1",
          },
    permissionRole,
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
}

function makeSnapshotBytes(): Uint8Array {
  const donor = new Y.Doc();
  const epic = donor.getMap("epic");
  epic.set("title", "Task");
  epic.set("artifacts", new Y.Map<unknown>());
  epic.set("chats", new Y.Map<unknown>());
  return Y.encodeStateAsUpdate(donor);
}

function openControlledEpicStore(epicId: string): {
  readonly handle: OpenEpicStoreHandle;
  readonly getCallbacks: () => EpicStreamCallbacks;
} {
  let streamCallbacks: EpicStreamCallbacks | null = null;
  const handle = openStoreForTest({
    epicId,
    userId: "user-1",
    factories: {
      streamClientFactory: (_id, callbacks) => {
        streamCallbacks = callbacks;
        return {
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => undefined,
        };
      },
      laneSelection: null,
    },
    writeCommand: () => Promise.resolve({ hostId: "host-1" }),
  });
  return {
    handle,
    getCallbacks: () => {
      if (streamCallbacks === null) {
        throw new Error("stream callbacks were not installed");
      }
      return streamCallbacks;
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
    const { handle, getCallbacks } = openControlledEpicStore("epic-a");
    const callbacks = getCallbacks();
    callbacks.onConnectionStatus("open", null, true, null);
    callbacks.onSnapshot(
      makeSnapshotMeta("epic-a", "editor"),
      makeSnapshotBytes(),
    );

    const { queryClient } = mountHook(
      "epic-a",
      handle,
      makeRunnerHost(browserView),
    );
    expect(closeSpy).not.toHaveBeenCalled();

    act(() => {
      callbacks.onPermissionChanged(null);
    });
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
    expect(closeSpy).toHaveBeenCalledWith("epic-a");

    act(() => {
      callbacks.onPermissionChanged("owner");
    });
    expect(closeSpy).toHaveBeenCalledTimes(1);

    act(() => {
      callbacks.onPermissionChanged(null);
    });
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(2);
    });
    expect(closeSpy).toHaveBeenNthCalledWith(2, "epic-a");

    queryClient.clear();
  });

  it("does not fire when mounted already non-editable or when runnerHost is null", () => {
    const browserView = new FakeBrowserViewBridge({});
    const closeSpy = vi.spyOn(browserView, "closeRealTabsOfTask");
    const viewer = openControlledEpicStore("epic-a");
    viewer.getCallbacks().onConnectionStatus("open", null, true, null);
    viewer
      .getCallbacks()
      .onSnapshot(makeSnapshotMeta("epic-a", "editor"), makeSnapshotBytes());
    viewer.getCallbacks().onPermissionChanged(null);

    const first = mountHook(
      "epic-a",
      viewer.handle,
      makeRunnerHost(browserView),
    );
    expect(closeSpy).not.toHaveBeenCalled();
    first.queryClient.clear();

    const noHost = openControlledEpicStore("epic-b");
    noHost.getCallbacks().onConnectionStatus("open", null, true, null);
    noHost
      .getCallbacks()
      .onSnapshot(makeSnapshotMeta("epic-b", "editor"), makeSnapshotBytes());
    const second = mountHook("epic-b", noHost.handle, null);
    act(() => {
      noHost.getCallbacks().onPermissionChanged(null);
    });
    expect(closeSpy).not.toHaveBeenCalled();
    second.queryClient.clear();
  });
});
