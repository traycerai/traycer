import { sweepRemovedCanvasTabs } from "@/components/epic-canvas/hooks/removed-artifact-tab-notice";
/** The delete mark belongs to the affected open tab and its press. */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useArtifactRenameDelete } from "@/components/epic-canvas/sidebar/use-artifact-rename-delete";
import { twoTabArtifactTiles } from "@/components/epic-canvas/sidebar/test-support/open-artifact-tiles-in-two-tabs";
import { SwitcherRowActions } from "@/components/epic-canvas/mobile/switcher-row-actions";
import { artifactSubtreeIds } from "@/stores/epics/open-epic/artifact-record";
import { findOpenArtifactInTab } from "@/stores/epics/canvas/canvas-selectors";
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
  let initialDeleteView: string;

  beforeEach(async () => {
    deleteState.mutate.mockReset();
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
    await opened.flush();
    const view = opened.store.getState().artifactDeleteView;
    if (view === null) throw new Error("expected a whole-list view");
    initialDeleteView = view.id;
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

  function openChildTab() {
    const tiles = twoTabArtifactTiles(EPIC_ID, TAB_ID, "other-tab");
    tiles.open(["child-1"]);
    const child = Object.values(
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId ??
        {},
    ).find((tile) => tile?.id === "child-1");
    if (!child) throw new Error("expected an open child tab");
    return { tiles, child };
  }

  function settleDelete(outcome: "acknowledged" | "refused") {
    expect(deleteState.mutate).toHaveBeenCalledExactlyOnceWith(
      {
        epicId: EPIC_ID,
        artifactId: "folder-1",
        artifactDeleteView: initialDeleteView,
      },
      expect.any(Object),
    );
    const [, callbacks] = deleteState.mutate.mock.calls[0];
    act(() => {
      if (outcome === "acknowledged") callbacks.onSuccess();
      else callbacks.onError?.(new Error("Delete refused"));
    });
  }

  it.each(["acknowledged", "refused"] as const)(
    "settles the open child's card when sidebar Delete is %s",
    (outcome) => {
      const { child } = openChildTab();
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
        result.current.performDelete();
        result.current.performDelete();
      });

      expect(
        useEpicCanvasStore
          .getState()
          .ownArtifactDeletionTabs.has(child.instanceId),
      ).toBe(true);
      settleDelete(outcome);
      expect(
        useEpicCanvasStore
          .getState()
          .ownArtifactDeletionTabs.has(child.instanceId),
      ).toBe(outcome === "acknowledged");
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
      act(() => result.current.performDelete());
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
      settleDelete("acknowledged");
    },
  );

  it.each(["restore", "eviction"] as const)(
    "retires the deletion card mark on %s while the child remains open in the background",
    (ending) => {
      const task = opened;
      if (task === null) throw new Error("expected an open task");
      const childId = "child-1";
      const { tiles, child } = openChildTab();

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
      act(() => result.current.performDelete());
      // A draft takes the task off screen before the acknowledgement.
      unmount();
      settleDelete("acknowledged");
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

  describe.each(["sidebar", "mobile"] as const)(
    "%s Delete success",
    (surface) => {
      it.each([
        { arrival: "same tile", name: "closes the tile open at the press" },
        {
          arrival: "fresh tile",
          name: "leaves a newly opened restored tile open",
        },
        {
          arrival: "reopened preview",
          name: "leaves a restored preview reopened by Back open",
        },
      ] as const)("$name", async ({ arrival }) => {
        const task = opened;
        if (task === null) throw new Error("expected an open task");
        await task.flush();
        const artifactId = "folder-1";
        const tiles = twoTabArtifactTiles(EPIC_ID, TAB_ID, "other-tab");
        tiles.open([artifactId]);
        const first = findOpenArtifactInTab(TAB_ID, artifactId);
        if (first === null) throw new Error("expected an open artifact");
        const readCanvas = useEpicCanvasStore.getState;
        const tile =
          readCanvas().canvasByTabId[TAB_ID]?.tilesByInstanceId[
            first.instanceId
          ];
        if (tile === undefined)
          throw new Error("expected the tile at the press");

        if (surface === "sidebar") {
          const { result } = renderHook(
            () =>
              useArtifactRenameDelete({
                epicId: EPIC_ID,
                tabId: TAB_ID,
                nodeId: artifactId,
                nodeName: "Folder",
                canMutate: true,
              }),
            { wrapper: Wrapper },
          );
          act(() => result.current.performDelete());
        } else {
          render(
            <SwitcherRowActions
              epicId={EPIC_ID}
              tabId={TAB_ID}
              kind="artifact"
              nodeId={artifactId}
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
        }
        expect(deleteState.mutate).toHaveBeenCalledOnce();

        if (arrival === "same tile") {
          settleDelete("acknowledged");
          expect(findOpenArtifactInTab(TAB_ID, artifactId)).toBeNull();
        } else {
          await act(async () => {
            driver.deliverStateDelta({
              ...NO_LANE_STATE_CHANGES,
              artifactTombstones: [
                {
                  id: artifactId,
                  kind: "spec",
                  title: "Folder",
                  deletedAt: "2026-12-27T15:00:00.000Z",
                  revision: 2,
                },
              ],
            });
            await task.flush();
          });
          expect(
            task.store.getState().artifacts.byId[artifactId],
          ).toBeUndefined();
          act(() =>
            readCanvas().closeCanvasTab(TAB_ID, first.paneId, first.instanceId),
          );
          expect(findOpenArtifactInTab(TAB_ID, artifactId)).toBeNull();
          await act(async () => {
            driver.serve(
              laneTask({
                authorityEpoch: "restored-epoch",
                title: "Self delete",
                artifactRecords: [
                  laneArtifactRecord({
                    id: artifactId,
                    kind: "spec",
                    title: "Restored folder",
                    parentId: null,
                    revision: 3,
                  }),
                ],
              }),
            );
            await task.flush();
          });
          const reopenedId =
            arrival === "fresh tile" ? "reopened-folder" : first.instanceId;
          act(() => {
            if (arrival === "fresh tile") {
              readCanvas().openTileInTab(TAB_ID, {
                ...tile,
                instanceId: reopenedId,
              });
            } else {
              readCanvas().restoreClosedTilePreview(TAB_ID, first.paneId, tile);
            }
          });
          expect(findOpenArtifactInTab(TAB_ID, artifactId)?.instanceId).toBe(
            reopenedId,
          );
          settleDelete("acknowledged");
          expect(task.store.getState().artifacts.byId[artifactId]?.title).toBe(
            "Restored folder",
          );
          expect(findOpenArtifactInTab(TAB_ID, artifactId)?.instanceId).toBe(
            reopenedId,
          );
        }
        expect(tiles.stateOf(artifactId).openInOtherTab).toBe(true);
      });
    },
  );

  it.each(["acknowledged", "refused"] as const)(
    "settles the open child's card when mobile Delete is %s",
    (outcome) => {
      const { child } = openChildTab();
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
      expect(screen.queryByRole("dialog")).toBeNull();

      expect(
        useEpicCanvasStore
          .getState()
          .ownArtifactDeletionTabs.has(child.instanceId),
      ).toBe(true);
      settleDelete(outcome);
      expect(
        useEpicCanvasStore
          .getState()
          .ownArtifactDeletionTabs.has(child.instanceId),
      ).toBe(outcome === "acknowledged");
    },
  );
});
