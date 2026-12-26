import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { LiveChatFolder } from "@/stores/chats/last-live-chat";
import { liveChatFolder } from "@/stores/chats/__tests__/live-chat-folder-fixtures";
import { LastKnownWorkspace } from "../last-known-workspace";

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) =>
    hostId === mockLocalHostEntry.hostId
      ? { ...mockLocalHostEntry, label: "Studio Mac" }
      : null,
}));

/** A folder the chat runs in a worktree of, on the worktree's own branch. */
function worktreeFolder(): LiveChatFolder {
  const folder = liveChatFolder("/repo/app");
  return {
    ...folder,
    entry: {
      ...folder.entry,
      mode: "worktree",
      worktreePath: "/worktrees/app-fix",
      branch: "fix/login",
    },
    summary: {
      ...folder.summary,
      worktrees: [
        ...folder.summary.worktrees,
        {
          worktreePath: "/worktrees/app-fix",
          branch: "fix/login",
          head: null,
          isMain: false,
          isLocked: false,
        },
      ],
    },
  };
}

function secondFolder(): LiveChatFolder {
  const folder = liveChatFolder("/repo/docs");
  return {
    ...folder,
    entry: { ...folder.entry, isPrimary: false },
    missing: true,
  };
}

function renderRow(folders: ReadonlyArray<LiveChatFolder>): HTMLElement {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <LastKnownWorkspace
          hostId={mockLocalHostEntry.hostId}
          folders={folders}
          hostPicker={null}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return screen.getByTestId("last-known-workspace");
}

afterEach(cleanup);

describe("LastKnownWorkspace", () => {
  it("shows the computer, the first folder on its worktree's branch, the second as a count, a missing folder's mark and Last known", () => {
    const row = renderRow([worktreeFolder(), secondFolder()]);

    expect(within(row).getByText("Studio Mac")).toBeTruthy();
    const summary = within(row).getByTestId("workspace-summary-trigger");
    expect(summary.textContent).toContain("app");
    expect(summary.textContent).toContain("fix/login");
    expect(summary.textContent).toContain("+1");
    expect(within(row).getByTestId("workspace-summary-missing")).toBeTruthy();
    expect(within(row).getByText("Last known")).toBeTruthy();
  });

  it("shows a local folder on the branch its checkout is on", () => {
    const folder = liveChatFolder("/repo/app");
    const row = renderRow([
      {
        ...folder,
        summary: {
          ...folder.summary,
          worktrees: folder.summary.worktrees.map((worktree) => ({
            ...worktree,
            branch: "release/2",
          })),
        },
      },
    ]);

    expect(
      within(row).getByTestId("workspace-summary-trigger").textContent,
    ).toContain("release/2");
  });

  it("opens to the folders to read only, with nothing that changes them", async () => {
    renderRow([worktreeFolder(), secondFolder()]);

    fireEvent.click(screen.getByTestId("workspace-summary-trigger"));

    const opened = await screen.findByTestId(
      "workspace-readonly-folders-popover",
    );
    expect(
      within(opened).getByTestId("workspace-readonly-note").textContent,
    ).toBe("Last known");
    expect(within(opened).getAllByTestId("folder-row")).toHaveLength(2);
    expect(within(opened).queryByTestId("folder-add")).toBeNull();
    expect(within(opened).queryByTestId("folder-remove")).toBeNull();

    for (const trigger of within(opened).getAllByTestId(
      "folder-location-trigger",
    )) {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.click(trigger);
    }
    for (const trigger of within(opened).queryAllByTestId(
      "folder-branch-import-trigger",
    )) {
      fireEvent.click(trigger);
    }

    expect(screen.queryByTestId("folder-location-menu")).toBeNull();
    expect(screen.queryByTestId("folder-branch-popover")).toBeNull();
  });
});
