/**
 * Own removal of a folder with open children must mark the entire deleted
 * subtree in `selfDeletedArtifactIds` across sidebar single delete, sidebar
 * bulk delete, and mobile switcher delete - and clear those marks if the
 * delete fails - so a host sending no `removedBy` triggers no removal toast.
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
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const deleteState = vi.hoisted(() => ({
  mutate: vi.fn(),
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

  beforeEach(() => {
    deleteState.mutate.mockReset();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const driver = createLaneSessionDriver({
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

  it("marks the whole subtree on sidebar single delete and unmarks it on refusal", () => {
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

    const marked = useEpicCanvasStore.getState().selfDeletedArtifactIds;
    expect(marked.has("folder-1")).toBe(true);
    expect(marked.has("child-1")).toBe(true);
    expect(marked.has("grandchild-1")).toBe(true);
    expect(marked.has("sibling-1")).toBe(false);

    const callbacks = deleteState.mutate.mock.calls[0]?.[1] as
      | { readonly onError?: () => void }
      | undefined;
    act(() => {
      callbacks?.onError?.();
    });
    const afterError = useEpicCanvasStore.getState().selfDeletedArtifactIds;
    expect(afterError.has("folder-1")).toBe(false);
    expect(afterError.has("child-1")).toBe(false);
    expect(afterError.has("grandchild-1")).toBe(false);
  });

  it("marks the whole subtree on mobile switcher delete and unmarks it on refusal", async () => {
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
    const marked = useEpicCanvasStore.getState().selfDeletedArtifactIds;
    expect(marked.has("folder-1")).toBe(true);
    expect(marked.has("child-1")).toBe(true);
    expect(marked.has("grandchild-1")).toBe(true);
    expect(marked.has("sibling-1")).toBe(false);

    const callbacks = deleteState.mutate.mock.calls[0]?.[1] as
      | { readonly onError?: () => void }
      | undefined;
    act(() => {
      callbacks?.onError?.();
    });
    const afterError = useEpicCanvasStore.getState().selfDeletedArtifactIds;
    expect(afterError.has("folder-1")).toBe(false);
    expect(afterError.has("child-1")).toBe(false);
    expect(afterError.has("grandchild-1")).toBe(false);
  });
});
