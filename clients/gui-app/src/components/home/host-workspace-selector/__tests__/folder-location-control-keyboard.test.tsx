import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorktreeWorkspaceSummary } from "@traycer/protocol/host/worktree-schemas";
import { FolderLocationControl } from "@/components/home/host-workspace-selector/folder-location-control";
import type { WorkspaceRunItem } from "@/components/home/host-workspace-selector/workspace-run-item";

const SUMMARY: WorktreeWorkspaceSummary = {
  workspacePath: "/repo",
  isGitRepo: true,
  repoIdentifier: { owner: "acme", repo: "app" },
  mainBranch: "development",
  worktrees: [
    {
      worktreePath: "/repo",
      branch: "development",
      head: null,
      isMain: true,
      isLocked: false,
    },
    ...Array.from({ length: 6 }, (_unused, index) => ({
      worktreePath: `/wt/feature-${index}`,
      branch: index === 4 ? "feature/target" : `feature/${index}`,
      head: null,
      isMain: false,
      isLocked: false,
    })),
  ],
  scripts: null,
};

function workspaceRunItem(
  onEmit: WorkspaceRunItem["onEmit"],
): WorkspaceRunItem {
  return {
    key: "/repo",
    displayName: "repo",
    displayPath: "/repo",
    unresolved: false,
    metadataPending: false,
    missing: false,
    isGitRepo: true,
    mode: "worktree",
    branchLabel: "feature/new",
    summary: SUMMARY,
    currentIntent: null,
    defaultNewBranchName: "traycer/swift-otter",
    branchPrefixWarning: null,
    repoIdentifier: { owner: "acme", repo: "app" },
    isPrimary: true,
    canChangePrimary: true,
    makePrimaryDisabled: false,
    makePrimaryDisabledReason: null,
    hostClient: null,
    modeDisabled: false,
    modeDisabledReason: null,
    removeDisabled: false,
    removeDisabledReason: null,
    removePending: false,
    onSelectMode: () => undefined,
    onEmit,
    onLocate: null,
    onMakePrimary: () => undefined,
    onRemove: null,
  };
}

describe("FolderLocationControl keyboard navigation", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each(["fine", "coarse"])(
    "opens with the search untouched on a %s pointer, and typing starts it",
    async (pointer) => {
      const matchMedia = window.matchMedia;
      vi.stubGlobal("matchMedia", (query: string) => ({
        ...matchMedia(query),
        matches: query === `(pointer: ${pointer})`,
      }));
      const user = userEvent.setup();
      render(
        <FolderLocationControl
          item={workspaceRunItem(() => undefined)}
          uncommittedByPath={new Map()}
          boundaryEl={null}
          readOnly={false}
        />,
      );
      const trigger = screen.getByLabelText("Choose run location");
      await user.click(trigger);
      const menu = await screen.findByRole("menu");
      const search = screen.getByRole("textbox", { name: "Search worktrees" });
      expect(document.activeElement).toBe(menu);

      await user.keyboard("{ArrowDown}{Tab}");
      expect(document.activeElement).toBe(
        screen.getByTestId("folder-location-local"),
      );
      await user.keyboard("target");
      expect(document.activeElement).toBe(search);
      expect(search).toHaveProperty("value", "target");
      expect(
        screen.getByTestId("folder-location-import-/wt/feature-4"),
      ).toBeTruthy();
      expect(
        screen.queryByTestId("folder-location-import-/wt/feature-0"),
      ).toBeNull();

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("menu")).toBeNull();
      expect(document.activeElement).toBe(trigger);
    },
  );

  it("moves between the search and the items around it", async () => {
    const onEmit = vi.fn();
    render(
      <FolderLocationControl
        item={workspaceRunItem(onEmit)}
        uncommittedByPath={new Map()}
        boundaryEl={null}
        readOnly={false}
      />,
    );

    fireEvent.pointerDown(screen.getByLabelText("Choose run location"), {
      button: 0,
      ctrlKey: false,
    });
    const search = await screen.findByRole("textbox", {
      name: "Search worktrees",
    });
    // Letters typed on an item are the start of a search.
    const newWorktree = screen.getByTestId("folder-location-worktree");
    newWorktree.focus();
    fireEvent.keyDown(newWorktree, { key: "f" });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "no matching worktree" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(document.activeElement).toBe(search);

    fireEvent.change(search, { target: { value: "feature" } });
    const first = screen.getByTestId("folder-location-import-/wt/feature-0");
    const second = screen.getByTestId("folder-location-import-/wt/feature-1");

    search.focus();
    fireEvent.keyDown(search, { key: "ArrowUp" });
    await waitFor(() => expect(document.activeElement).toBe(newWorktree));

    search.focus();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(first));

    fireEvent.keyDown(first, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(second));

    fireEvent.keyDown(second, { key: "Enter" });
    expect(onEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "import",
        worktreePath: "/wt/feature-1",
      }),
    );
  });
});
