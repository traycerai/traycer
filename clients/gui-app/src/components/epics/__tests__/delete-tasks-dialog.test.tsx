import { useState, type ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { DeleteTasksDialog } from "@/components/epics/delete-tasks-dialog";
import type { DeleteTasksRequest } from "@/components/epics/use-delete-tasks-summary";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TaskDeleteWorktreeCandidate } from "@/hooks/epic/use-task-delete-worktree-candidates-query";
import { historyTask } from "./history-item-fixture";

const environment = vi.hoisted(() => ({
  computers: [] as HostDirectoryEntry[],
  working: new Set<string>(),
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: environment.computers }),
}));

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => "this-mac",
}));

vi.mock("@/stores/use-working-epic-ids", () => ({
  useWorkingEpicIds: () => environment.working,
}));

const STUDIO: HostDirectoryEntry = {
  ...mockRemoteHostEntry,
  hostId: "studio",
  label: "Studio",
};

interface DialogProps {
  readonly tasks: readonly HistoryItem[];
  readonly deletingHostId: string;
  readonly fromSelectAll: boolean;
  readonly candidates: readonly TaskDeleteWorktreeCandidate[];
  readonly isChecking: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}

/** The dialog with a real set of ticked worktrees behind its checkboxes. */
function Harness(props: DialogProps): ReactNode {
  const [checked, setChecked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        props.candidates
          .filter((candidate) => candidate.provenRemovable)
          .map((candidate) => candidate.worktreePath),
      ),
  );
  const [request] = useState<DeleteTasksRequest>(() => ({
    ids: props.tasks.map((task) => task.epicId),
    tasks: props.tasks.map((item) => ({
      item,
      deletingHostId: props.deletingHostId,
    })),
    fromSelectAll: props.fromSelectAll,
    worktreeHostId: "this-mac",
  }));
  return (
    <TooltipProvider>
      <DeleteTasksDialog
        pending={{
          request,
          worktrees: {
            candidates: props.candidates,
            isChecking: props.isChecking,
            isPathChecked: (path) => checked.has(path),
            onCheckPaths: (paths, next) =>
              setChecked((previous) => {
                const updated = new Set(previous);
                for (const path of paths) {
                  if (next) updated.add(path);
                  else updated.delete(path);
                }
                return updated;
              }),
          },
        }}
        onClose={props.onClose}
        onConfirm={props.onConfirm}
      />
    </TooltipProvider>
  );
}

function dialogProps(overrides: Partial<DialogProps>): DialogProps {
  return {
    tasks: [historyTask("a", "Alpha", {})],
    deletingHostId: "this-mac",
    fromSelectAll: false,
    candidates: [],
    isChecking: false,
    onClose: () => undefined,
    onConfirm: () => undefined,
    ...overrides,
  };
}

function open(overrides: Partial<DialogProps>): void {
  render(<Harness {...dialogProps(overrides)} />);
}

/** Each line's words, without the icon beside them. */
function lines(): (string | null | undefined)[] {
  const list = screen.queryByTestId("delete-tasks-lines");
  if (list === null) return [];
  return within(list)
    .getAllByRole("listitem")
    .map((line) => line.lastElementChild?.textContent);
}

function worktree(
  name: string,
  overrides: Partial<TaskDeleteWorktreeCandidate>,
): TaskDeleteWorktreeCandidate {
  return {
    worktreePath: `/worktrees/${name}`,
    repoLabel: "acme/app",
    branch: name,
    uncommittedCount: 0,
    branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: false },
    ownerEpicIds: ["a"],
    provenRemovable: true,
    ...overrides,
  };
}

const NINE_WORKTREES: readonly TaskDeleteWorktreeCandidate[] = [
  ...["clean-1", "clean-2", "clean-3", "clean-4"].map((name) =>
    worktree(name, {}),
  ),
  ...["dirty-1", "dirty-2"].map((name) =>
    worktree(name, { uncommittedCount: 1, provenRemovable: false }),
  ),
  worktree("ahead", {
    branchStatus: { ahead: 2, behind: 0, mergedIntoDefault: false },
    provenRemovable: false,
  }),
  worktree("no-upstream", {
    branchStatus: { ahead: null, behind: null, mergedIntoDefault: false },
    provenRemovable: false,
  }),
  worktree("unread", { branchStatus: null, provenRemovable: false }),
];

beforeEach(() => {
  environment.computers = [];
  environment.working = new Set();
});

afterEach(cleanup);

describe("DeleteTasksDialog", () => {
  it("names a single task and lists nothing when nothing applies to it", () => {
    open({});

    expect(
      screen.getByRole("dialog", { name: 'Delete "Alpha"?' }),
    ).toBeTruthy();
    expect(screen.getByText("This can't be undone.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete task" })).toBeTruthy();
    expect(lines()).toEqual([]);
  });

  it("says what each of a few tasks loses, and nothing of one that loses nothing", () => {
    environment.working = new Set(["factory", "working"]);
    open({
      tasks: [
        historyTask("shared", "Shared plan", { ownership: "shared" }),
        historyTask("factory", "Release factory", {
          kind: "factory",
          chatHostIds: ["this-mac"],
        }),
        historyTask("working", "Bug hunt", { chatHostIds: ["this-mac"] }),
        historyTask("quiet", "Notes", {}),
      ],
    });

    expect(screen.getByRole("button", { name: "Delete 4 tasks" })).toBeTruthy();
    expect(lines()).toEqual([
      "Shared plan is shared. It is deleted for everyone.",
      "Release factory is a factory with an agent working. Its bots stop.",
      "Bug hunt has an agent working. It stops.",
    ]);
  });

  it.each([
    {
      name: "every agent is on the computer that deletes",
      deletingHostId: "this-mac",
      overrides: { chatHostIds: ["this-mac"] },
      line: "Bug hunt has an agent working. It stops.",
    },
    {
      name: "an agent is on another computer",
      deletingHostId: "this-mac",
      overrides: { chatHostIds: ["this-mac", "studio"] },
      line: "Bug hunt has an agent working. If it runs on another computer, it may keep going until it finishes.",
    },
    {
      name: "the agents' computers are unknown",
      deletingHostId: "this-mac",
      overrides: { chatHostIds: null },
      line: "Bug hunt has an agent working. If it runs on another computer, it may keep going until it finishes.",
    },
    {
      name: "the row names no computer",
      deletingHostId: "this-mac",
      overrides: { chatHostIds: [] },
      line: "Bug hunt has an agent working. If it runs on another computer, it may keep going until it finishes.",
    },
    {
      name: "a factory's row names no computer",
      deletingHostId: "this-mac",
      overrides: { kind: "factory" as const, chatHostIds: [] },
      line: "Bug hunt is a factory with an agent working. Its bots stop on this computer.",
    },
    {
      name: "Traycer cloud carries out the delete",
      deletingHostId: POOL_HOST_ID,
      overrides: { chatHostIds: ["this-mac"] },
      line: "Bug hunt has an agent working. It may keep going until it finishes.",
    },
    {
      name: "the task is shared, so another member's agent may be elsewhere",
      deletingHostId: "this-mac",
      overrides: {
        chatHostIds: ["this-mac"],
        permissionAccessType: "organization" as const,
      },
      line: "Bug hunt is shared and has an agent working. It is deleted for everyone. If the agent runs on another computer, it may keep going until it finishes.",
    },
  ])(
    "says what becomes of a working agent when $name",
    ({ deletingHostId, overrides, line }) => {
      environment.working = new Set(["working"]);
      open({
        deletingHostId,
        tasks: [historyTask("working", "Bug hunt", overrides)],
      });

      expect(lines()).toEqual([line]);
    },
  );

  it.each([
    { fromSelectAll: true, pinned: ["4 are pinned."] },
    { fromSelectAll: false, pinned: [] },
  ])(
    "totals many tasks, telling the pinned ones only after Select all ($fromSelectAll)",
    ({ fromSelectAll, pinned }) => {
      const tasks = Array.from({ length: 300 }, (_, index) => {
        let overrides: Partial<HistoryItem> = {};
        if (index < 10) overrides = { ownership: "shared" };
        else if (index < 13) {
          overrides = { kind: "factory", chatHostIds: ["this-mac"] };
        } else if (index < 33) overrides = { chatHostIds: ["this-mac"] };
        else if (index < 38) overrides = { chatHostIds: ["studio"] };
        else if (index < 42) overrides = { isPinned: true };
        return historyTask(`t${index}`, `Task ${index}`, overrides);
      });
      environment.working = new Set(
        tasks.slice(13, 38).map((task) => task.epicId),
      );

      open({ tasks, fromSelectAll });

      expect(
        screen.getByRole("dialog", { name: "Delete 300 tasks?" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Delete 300 tasks" }),
      ).toBeTruthy();
      expect(lines()).toEqual([
        "10 are shared with other people. They are deleted for everyone.",
        "3 are factories. Their bots stop.",
        "20 have an agent working. They stop.",
        "5 have an agent working. If they run on another computer, they may keep going until they finish.",
        ...pinned,
      ]);
      expect(screen.queryByText("Task 37")).toBeNull();

      fireEvent.click(
        screen.getByRole("button", { name: /^5 have an agent working/ }),
      );

      expect(
        ["Task 33", "Task 34", "Task 35", "Task 36", "Task 37"].map(
          (title) => screen.getByText(title).textContent,
        ),
      ).toHaveLength(5);
      expect(screen.queryByText("Task 32")).toBeNull();
    },
  );

  it("lists eight worktrees one by one", () => {
    open({ candidates: NINE_WORKTREES.slice(0, 8) });

    expect(
      screen.getAllByTestId("delete-tasks-worktree-checkbox"),
    ).toHaveLength(8);
    expect(
      screen.queryAllByTestId("delete-tasks-worktree-group-checkbox"),
    ).toEqual([]);
  });

  it("groups nine worktrees by what removing them could lose, and ticks a group as one", () => {
    open({ candidates: NINE_WORKTREES });

    expect(
      screen
        .getAllByTestId("delete-tasks-worktree-group-checkbox")
        .map((box) => box.getAttribute("aria-label")),
    ).toEqual([
      "Remove 4 with no uncommitted changes",
      "Remove 2 with uncommitted changes",
      "Remove 1 with commits that exist only here",
      "Remove 2 that couldn't be checked",
    ]);
    expect(screen.queryAllByTestId("delete-tasks-worktree-checkbox")).toEqual(
      [],
    );

    const group = screen.getByRole("checkbox", {
      name: "Remove 2 with uncommitted changes",
    });
    fireEvent.click(
      screen.getByRole("button", { name: "2 with uncommitted changes" }),
    );
    const row = (name: string) =>
      screen.getByRole("checkbox", { name: `Remove worktree ${name}` });
    expect(group.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(row("dirty-1"));
    expect(group.getAttribute("aria-checked")).toBe("mixed");

    fireEvent.click(group);
    expect(group.getAttribute("aria-checked")).toBe("true");
    expect(row("dirty-2").getAttribute("aria-checked")).toBe("true");

    fireEvent.click(group);
    expect(row("dirty-1").getAttribute("aria-checked")).toBe("false");
    expect(row("dirty-2").getAttribute("aria-checked")).toBe("false");
  });

  it.each([
    {
      name: "one computer",
      computers: [STUDIO],
      sentence: "Only worktrees nothing else is using are listed.",
    },
    {
      name: "two computers",
      computers: [
        STUDIO,
        { ...STUDIO, hostId: "this-mac", label: "My laptop" },
      ],
      sentence:
        "Only worktrees on this computer that nothing else is using are listed.",
    },
  ])(
    "says whose worktrees are listed with $name",
    ({ computers, sentence }) => {
      environment.computers = computers;
      open({ candidates: NINE_WORKTREES.slice(0, 1) });

      expect(screen.getByText(sentence)).toBeTruthy();
    },
  );

  it("holds the confirm button while worktrees are being checked, then confirms once", () => {
    const onConfirm = vi.fn<() => void>();
    const view = render(
      <Harness {...dialogProps({ isChecking: true, onConfirm })} />,
    );
    const confirm = screen.getByTestId("delete-tasks-confirm");

    fireEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();

    view.rerender(<Harness {...dialogProps({ onConfirm })} />);
    fireEvent.click(confirm);

    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("opens on Cancel and closes on Escape", async () => {
    const onClose = vi.fn<() => void>();
    open({ onClose });

    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Cancel" }),
      ),
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
