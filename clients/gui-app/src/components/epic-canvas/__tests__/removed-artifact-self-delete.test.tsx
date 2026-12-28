import {
  forgetNotifiedRemovedArtifacts,
  resetNotifiedRemovedArtifactsForTests,
  sweepRemovedCanvasTabs,
  takeRestoredOwnDeletions,
} from "@/components/epic-canvas/hooks/removed-artifact-tab-notice";
/**
 * An acknowledgement marks the deleted subtree for the local removal notice
 * when the host's marker omits attribution. Pending and refused deletes leave
 * the notice state empty.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useArtifactRenameDelete } from "@/components/epic-canvas/sidebar/use-artifact-rename-delete";
import { twoTabArtifactTiles } from "@/components/epic-canvas/sidebar/test-support/open-artifact-tiles-in-two-tabs";
import { SwitcherRowActions } from "@/components/epic-canvas/mobile/switcher-row-actions";
import { artifactSubtreeIds } from "@/stores/epics/open-epic/artifact-record";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
  NO_LANE_STATE_CHANGES,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

interface DeleteCallbacks {
  onSuccess(): void;
  onError?(error: Error): void;
}

const deleteState = vi.hoisted(() => ({
  mutate: vi.fn<(request: object, callbacks: DeleteCallbacks) => void>(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
  }),
}));

vi.mock("@/hooks/epic/use-epic-node-mutations", () => ({
  useEpicDeleteArtifact: () => ({
    mutate: deleteState.mutate,
    isPending: false,
  }),
  useEpicRenameArtifact: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicDeleteChat: () => ({ mutate: vi.fn(), isPending: false }),
  useEpicRenameChat: () => ({
    mutateAsync: vi.fn(() => new Promise(() => undefined)),
    isPending: false,
  }),
}));

vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/terminal/use-terminal-kill-for-mutation", () => ({
  useTerminalKillFor: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));

const EPIC_ID = "epic-self-delete";
const TAB_ID = "tab-self-delete";

function artifact(
  id: string,
  parentId: string | null,
  title: string,
): ArtifactProjection {
  return {
    id,
    kind: "spec",
    title,
    folderName: id,
    parentId,
    artifactRoomId: null,
    createdAt: 10,
    updatedAt: 10,
    status: null,
    createdManually: true,
  };
}

function buildFolderArtifacts(): ArtifactsSlice {
  const folder = artifact("folder-1", null, "Folder");
  const child = artifact("child-1", "folder-1", "Child");
  const grandchild = artifact("grandchild-1", "child-1", "Grandchild");
  const sibling = artifact("sibling-1", null, "Sibling");
  return {
    allIds: [folder.id, child.id, grandchild.id, sibling.id],
    byId: {
      [folder.id]: folder,
      [child.id]: child,
      [grandchild.id]: grandchild,
      [sibling.id]: sibling,
    },
  };
}

describe("self-delete subtree marking", () => {
  let opened: OpenedStoreForTest | null = null;
  let queryClient: QueryClient;
  let driver: LaneSessionDriver;

  beforeEach(() => {
    deleteState.mutate.mockReset();
    resetNotifiedRemovedArtifactsForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    driver = createLaneSessionDriver({
      onLanesOpened: null,
      unaries: answeringWorkspaceContext(
        emptyWorkspaceContext({
          epicId: EPIC_ID,
          title: "Self delete",
          permissionRole: "editor",
        }),
      ),
    });
    opened = openStoreForTest({
      epicId: EPIC_ID,
      userId: "user-viewer",
      factories: driver.factories,
      writeCommand: null,
    });
    driver.serve(
      laneTask({
        title: "Self delete",
        permissionRole: "editor",
        artifactRecords: [
          laneArtifactRecord({
            id: "folder-1",
            kind: "spec",
            title: "Folder",
            parentId: null,
            revision: 1,
          }),
          laneArtifactRecord({
            id: "child-1",
            kind: "spec",
            title: "Child",
            parentId: "folder-1",
            revision: 1,
          }),
          laneArtifactRecord({
            id: "grandchild-1",
            kind: "spec",
            title: "Grandchild",
            parentId: "child-1",
            revision: 1,
          }),
          laneArtifactRecord({
            id: "sibling-1",
            kind: "spec",
            title: "Sibling",
            parentId: null,
            revision: 1,
          }),
        ],
      }),
    );
    const artifacts = buildFolderArtifacts();
    const chats = { allIds: [] as string[], byId: {} };
    opened.store.setState({
      artifacts,
      tree: projectTreeSlice(artifacts, chats),
    });
  });

  afterEach(() => {
    cleanup();
    opened?.dispose();
    opened = null;
    queryClient.clear();
  });

  function Wrapper(props: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={opened}>
          {props.children}
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    );
  }

  it("collects root and all nested descendants without unrelated siblings", () => {
    const ids = artifactSubtreeIds(buildFolderArtifacts(), "folder-1");
    expect([...ids].sort()).toEqual(["child-1", "folder-1", "grandchild-1"]);
  });

  function expectAcknowledgement(outcome: "acknowledged" | "refused") {
    expect(deleteState.mutate).toHaveBeenCalledOnce();
    expect([...useEpicCanvasStore.getState().selfDeletedArtifactIds]).toEqual(
      [],
    );
    const [, callbacks] = deleteState.mutate.mock.calls[0];
    act(() => {
      if (outcome === "acknowledged") callbacks.onSuccess();
      else callbacks.onError?.(new Error("Delete refused"));
    });
    expect(
      [...useEpicCanvasStore.getState().selfDeletedArtifactIds].sort(),
    ).toEqual(
      outcome === "acknowledged" ? ["child-1", "folder-1", "grandchild-1"] : [],
    );
  }

  it.each(["acknowledged", "refused"] as const)(
    "attributes a sidebar subtree delete only when it is %s",
    (outcome) => {
      const { result } = renderHook(
        () =>
          useArtifactRenameDelete({
            epicId: EPIC_ID,
            tabId: TAB_ID,
            nodeId: "folder-1",
            nodeName: "Folder",
            canMutate: true,
          }),
        { wrapper: Wrapper },
      );

      act(() => {
        result.current.confirmDelete();
      });

      expectAcknowledgement(outcome);
    },
  );

  it.each(["folder-1", "child-1"] as const)(
    "silences the %s tab notice if the list shows our Delete before the reply",
    async (artifactId) => {
      const task = opened;
      if (task === null) throw new Error("expected an open task");
      await task.flush();
      const tiles = twoTabArtifactTiles(EPIC_ID, TAB_ID, "other-tab");
      tiles.open([artifactId]);
      expect(tiles.stateOf(artifactId).openInActingTab).toBe(true);
      const { result } = renderHook(
        () =>
          useArtifactRenameDelete({
            epicId: EPIC_ID,
            tabId: TAB_ID,
            nodeId: "folder-1",
            nodeName: "Folder",
            canMutate: true,
          }),
        { wrapper: Wrapper },
      );
      act(() => result.current.confirmDelete());
      expect(deleteState.mutate).toHaveBeenCalledOnce();

      const artifacts = buildFolderArtifacts();
      await act(async () => {
        driver.deliverStateDelta({
          ...NO_LANE_STATE_CHANGES,
          artifactTombstones: artifactSubtreeIds(artifacts, "folder-1").map(
            (id) => ({
              id,
              kind: "spec",
              title: artifacts.byId[id].title,
              deletedAt: "2026-12-27T15:00:00.000Z",
              revision: 2,
            }),
          ),
        });
        await task.flush();
      });

      const { artifacts: live, deletedArtifacts } = task.store.getState();
      expect(deletedArtifacts.allIds).toContain(artifactId);
      const state = useEpicCanvasStore.getState();
      expect(state.selfDeletedArtifactIds.has(artifactId)).toBe(false);
      const canvas = state.canvasByTabId[TAB_ID];
      if (!canvas) throw new Error("expected an open canvas");
      const notify = vi.fn();
      act(() =>
        sweepRemovedCanvasTabs({
          epicId: EPIC_ID,
          tabId: TAB_ID,
          canvas,
          indexSessionActive: false,
          keepsTile: (tile) => Object.hasOwn(live.byId, tile.id),
          hasLiveRecord: (id) => Object.hasOwn(live.byId, id),
          liveArtifactsById: live.byId,
          deletedById: deletedArtifacts.byId,
          selfDeletedIds: state.selfDeletedArtifactIds,
          ownArtifactDeletionTabs: state.ownArtifactDeletionTabs,
          removalNoticesSupported: true,
          viewerUserId: "user-viewer",
          resolvePerson: () => null,
          closeCanvasTab: state.closeCanvasTab,
          replaceArtifactTileInTab: state.replaceArtifactTileInTab,
          createInstanceId: () => "replacement",
          notify,
        }),
      );
      expect(notify).not.toHaveBeenCalled();
      expect(tiles.stateOf(artifactId).openInActingTab).toBe(false);
      expectAcknowledgement("acknowledged");
    },
  );

  it.each(["restore", "eviction"] as const)(
    "retires the deletion card mark on %s while the child remains open in the background",
    (ending) => {
      const task = opened;
      if (task === null) throw new Error("expected an open task");
      const childId = "child-1";
      const tiles = twoTabArtifactTiles(EPIC_ID, TAB_ID, "other-tab");
      tiles.open([childId]);
      const canvas = useEpicCanvasStore.getState();
      const child = Object.values(
        canvas.canvasByTabId[TAB_ID]?.tilesByInstanceId ?? {},
      ).find((tile) => tile?.id === childId);
      if (!child) throw new Error("expected an open child tab");

      const { result, unmount } = renderHook(
        () =>
          useArtifactRenameDelete({
            epicId: EPIC_ID,
            tabId: TAB_ID,
            nodeId: "folder-1",
            nodeName: "Folder",
            canMutate: true,
          }),
        { wrapper: Wrapper },
      );
      act(() => result.current.confirmDelete());
      // A draft takes the task off screen before the acknowledgement.
      unmount();
      expectAcknowledgement("acknowledged");
      expect(
        useEpicCanvasStore
          .getState()
          .ownArtifactDeletionTabs.has(child.instanceId),
      ).toBe(true);
      act(() => {
        task.store.setState({
          artifacts: { allIds: [], byId: {} },
          artifactMembershipNeedsSnapshot: true,
        });
      });
      expect(
        useEpicCanvasStore
          .getState()
          .ownArtifactDeletionTabs.has(child.instanceId),
      ).toBe(true);

      act(() => {
        if (ending === "restore")
          task.store.setState({ artifacts: buildFolderArtifacts() });
        else task.dispose();
      });
      expect(tiles.stateOf(childId).openInActingTab).toBe(true);
      expect(
        useEpicCanvasStore
          .getState()
          .ownArtifactDeletionTabs.has(child.instanceId),
      ).toBe(false);
    },
  );

  function showDeleted(task: OpenedStoreForTest, ids: readonly string[]): void {
    const all = buildFolderArtifacts();
    const live = all.allIds.filter((id) => !ids.includes(id));
    const byId = Object.fromEntries(
      live.map((id) => {
        const row = all.byId[id];
        return [
          id,
          {
            ...row,
            parentId:
              row.parentId !== null && ids.includes(row.parentId)
                ? null
                : row.parentId,
          },
        ];
      }),
    );
    const artifacts = { allIds: live, byId };
    task.store.setState({
      artifacts,
      tree: projectTreeSlice(artifacts, { allIds: [], byId: {} }),
      deletedArtifacts: {
        allIds: ids,
        byId: Object.fromEntries(
          ids.map((id) => [
            id,
            {
              id,
              kind: all.byId[id].kind,
              title: all.byId[id].title,
              status: null,
              deletedAt: "2026-12-27T15:00:00.000Z",
            },
          ]),
        ),
      },
    });
  }

  function sweep(task: OpenedStoreForTest): readonly string[] {
    const { artifacts, deletedArtifacts } = task.store.getState();
    const liveIds = new Set(artifacts.allIds);
    const state = useEpicCanvasStore.getState();
    forgetNotifiedRemovedArtifacts(EPIC_ID, liveIds);
    takeRestoredOwnDeletions(
      EPIC_ID,
      state.selfDeletedArtifactIds,
      liveIds,
      deletedArtifacts.byId,
    ).forEach(state.unmarkArtifactSelfDeleted);
    const canvas = state.canvasByTabId[TAB_ID];
    if (!canvas) throw new Error("expected a canvas");
    const notices: string[] = [];
    sweepRemovedCanvasTabs({
      epicId: EPIC_ID,
      tabId: TAB_ID,
      canvas,
      indexSessionActive: false,
      keepsTile: ({ id }) => liveIds.has(id),
      hasLiveRecord: (id) => liveIds.has(id),
      liveArtifactsById: artifacts.byId,
      deletedById: deletedArtifacts.byId,
      selfDeletedIds: useEpicCanvasStore.getState().selfDeletedArtifactIds,
      ownArtifactDeletionTabs: state.ownArtifactDeletionTabs,
      removalNoticesSupported: true,
      viewerUserId: "user-viewer",
      resolvePerson: () => null,
      closeCanvasTab: state.closeCanvasTab,
      replaceArtifactTileInTab: state.replaceArtifactTileInTab,
      createInstanceId: () => "replacement",
      notify: (notice) => notices.push(notice),
    });
    return notices;
  }

  async function pressFolderDelete(
    surface: "desktop" | "phone",
  ): Promise<void> {
    if (surface === "desktop") {
      const { result } = renderHook(
        () =>
          useArtifactRenameDelete({
            epicId: EPIC_ID,
            tabId: TAB_ID,
            nodeId: "folder-1",
            nodeName: "Folder",
            canMutate: true,
          }),
        { wrapper: Wrapper },
      );
      act(() => result.current.confirmDelete());
    } else {
      render(
        <SwitcherRowActions
          epicId={EPIC_ID}
          tabId={TAB_ID}
          kind="artifact"
          nodeId="folder-1"
          name="Folder"
          artifactType="spec"
          pressHandle={null}
        />,
        { wrapper: Wrapper },
      );
      fireEvent.pointerDown(screen.getByTestId("switcher-more-folder-1"), {
        button: 0,
      });
      fireEvent.click(screen.getByTestId("switcher-delete-folder-1"));
      fireEvent.click(screen.getByTestId("confirm-action"));
    }
    await waitFor(() => expect(deleteState.mutate).toHaveBeenCalledOnce());
  }

  it.each([
    { surface: "desktop", order: "restore first" },
    { surface: "phone", order: "restore first" },
    { surface: "desktop", order: "reply first" },
  ] as const)(
    "classifies later removals after $order on the $surface row",
    async ({ surface, order }) => {
      const task = opened;
      if (task === null) throw new Error("expected an open task");
      await task.flush();
      const tiles = twoTabArtifactTiles(EPIC_ID, TAB_ID, "other-tab");
      const subtree = ["folder-1", "child-1", "grandchild-1"];
      tiles.open(subtree);
      await pressFolderDelete(surface);
      const [, callbacks] = deleteState.mutate.mock.calls[0];
      if (order === "reply first") {
        act(() => callbacks.onSuccess());
        expect(useEpicCanvasStore.getState().selfDeletedArtifactIds).toEqual(
          new Set(subtree),
        );
        act(() => {
          showDeleted(task, subtree);
          expect(sweep(task)).toEqual([]);
        });
        return;
      }

      act(() => {
        showDeleted(task, subtree);
        expect(sweep(task)).toEqual([]);
        showDeleted(task, ["folder-1", "grandchild-1"]);
        expect(sweep(task)).toEqual([]);
        callbacks.onSuccess();
      });
      act(() => {
        tiles.open(["child-1"]);
        showDeleted(task, subtree);
        expect(sweep(task)).toEqual(["Child was removed"]);
      });
      expect(useEpicCanvasStore.getState().selfDeletedArtifactIds).toEqual(
        new Set(["folder-1", "grandchild-1"]),
      );
    },
  );

  it.each(["acknowledged", "refused"] as const)(
    "attributes a mobile switcher subtree delete only when it is %s",
    async (outcome) => {
      render(
        <SwitcherRowActions
          epicId={EPIC_ID}
          tabId={TAB_ID}
          kind="artifact"
          nodeId="folder-1"
          name="Folder"
          artifactType="spec"
          pressHandle={null}
        />,
        { wrapper: Wrapper },
      );

      fireEvent.pointerDown(screen.getByTestId("switcher-more-folder-1"), {
        button: 0,
      });
      fireEvent.click(screen.getByTestId("switcher-delete-folder-1"));
      fireEvent.click(screen.getByTestId("confirm-action"));

      await waitFor(() => {
        expect(deleteState.mutate).toHaveBeenCalledTimes(1);
      });
      expectAcknowledgement(outcome);
    },
  );
});
