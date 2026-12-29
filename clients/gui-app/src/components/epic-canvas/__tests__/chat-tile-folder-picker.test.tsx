import "./chat-tile-queue-edit-stubs";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The shared tile harness normally captures this surface. These cases exercise
// the real footer control with the props produced by ChatTile.
vi.doUnmock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
);

vi.mock("@/hooks/host/use-host-client-for", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for")
  >()),
  useHostClientFor: () => null,
}));

const fixture = vi.hoisted(() => ({
  assistant: false,
  otherFolder: false,
  add: vi.fn(() => Promise.resolve()),
}));
vi.mock(
  "@/hooks/workspace/use-workspace-folder-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/workspace/use-workspace-folder-actions")
    >()),
    useWorkspaceFolderActionsForClient: () => ({
      pickAndPrepareFolders: () =>
        Promise.resolve({ folders: [{ workspacePath: "/work/picked" }] }),
      isPreparing: false,
    }),
  }),
);
vi.mock("@/hooks/workspace/use-workspace-binding-add-folder-mutation", () => ({
  useWorkspaceBindingAddFolderForClient: () => ({
    mutateAsync: fixture.add,
    isPending: false,
  }),
}));
vi.mock(
  "@/hooks/worktree/use-worktree-list-bindings-for-epic-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/worktree/use-worktree-list-bindings-for-epic-query")
    >()),
    useChatSendGateWorkspaceBindingsForClient: () => ({
      data: {
        rows: fixture.otherFolder ? [{ workspacePath: "/work/sibling" }] : [],
      },
      isError: false,
    }),
  }),
);
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: () => fixture.assistant,
}));

const {
  CHAT_ARTIFACT,
  EPIC_ID,
  cleanUpQueueEditTileTest,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} = await import("./chat-tile-queue-edit-harness");

beforeEach(() => {
  fixture.add.mockClear();
  fixture.assistant = false;
  fixture.otherFolder = false;
  resetQueueEditTileTest();
});

afterEach(cleanUpQueueEditTileTest);

describe("the live chat footer folder picker", () => {
  it("binds the first folder to the chat during a turn", async () => {
    hostState.folderless = true;
    renderChatTile();

    await screen.findByRole("button", { name: "Stop" });
    fireEvent.click(await screen.findByRole("button", { name: "Add folder" }));

    await waitFor(() =>
      expect(fixture.add).toHaveBeenCalledWith({
        epicId: EPIC_ID,
        ownerId: CHAT_ARTIFACT.id,
        ownerKind: "chat",
        workspacePath: "/work/picked",
      }),
    );
  });

  it("offers Add folder when an idle chat explicitly opts out of the task folders", async () => {
    hostState.folderless = true;
    hostState.turnRunning = false;
    fixture.otherFolder = true;
    renderChatTile();

    await screen.findByTestId("host-workspace-selector-host-slot");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Add folder" })
        .disabled,
    ).toBe(false);
  });

  it("offers Add folder in the attached folder’s picker during a turn", async () => {
    renderChatTile();

    await screen.findByTestId("host-workspace-selector-host-slot");

    const summary = screen.getByTestId("workspace-summary-trigger");
    expect(summary.textContent).toContain("project");
    fireEvent.click(summary);
    expect(
      (
        await screen.findByRole<HTMLButtonElement>("button", {
          name: "Add folder",
        })
      ).disabled,
    ).toBe(false);
  });

  it("keeps the assistant task folderless", async () => {
    fixture.assistant = true;
    hostState.turnRunning = false;
    renderChatTile();

    await screen.findByTestId("host-workspace-selector-host-slot");

    expect(screen.queryByRole("button", { name: "Add folder" })).toBeNull();
    expect(screen.queryByTestId("workspace-summary-trigger")).toBeNull();
  });
});
