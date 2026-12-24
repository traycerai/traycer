import "../../../../../../__tests__/test-browser-apis";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenEpicInNewWindowDialog } from "@/components/layout/dialogs/desktop/open-epic-in-new-window-dialog";
import { formatAbsoluteDateTime } from "@/lib/relative-time";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const list = vi.hoisted(() => ({
  isPlaceholderData: false,
  refetch: vi.fn(),
  fetchNextPage: vi.fn(),
  extra: new Array<{
    pinned: boolean;
    epic: {
      repos: { repoIdentifier: { repo: string } | null }[];
      workspaces: { workspacePath: string }[];
      light: {
        id: string;
        title: string;
        initialUserPrompt: string;
        updatedAt: number;
      };
    };
  }>(),
}));

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => {
  const tasks = [
    {
      pinned: false,
      epic: {
        repos: [],
        workspaces: [],
        light: {
          id: "e-a",
          title: "Alpha",
          initialUserPrompt: "",
          updatedAt: 1,
        },
      },
    },
  ];
  return {
    useCloudEpicTasksQuery: () => ({
      hostId: "host-1",
      tasks: [...tasks, ...list.extra],
      query: {
        data: { pages: [] },
        isLoading: false,
        isFetching: false,
        isError: false,
        isPlaceholderData: list.isPlaceholderData,
        refetch: list.refetch,
      },
      fetchNextPage: list.fetchNextPage,
      hasNextPage: true,
      isFetchingNextPage: false,
      initialLegRefused: false,
    }),
  };
});

const requestOpenInNewWindow = vi.fn();
const close = vi.fn();

function renderDialog(): void {
  render(
    <OpenEpicInNewWindowDialog
      open
      onOpenChange={() => undefined}
      close={close}
      flow={{
        isAvailable: true,
        pendingMove: null,
        requestOpenInNewWindow,
        waitForSync: () => undefined,
        cancelMove: () => undefined,
        discardAndMove: () => undefined,
      }}
    />,
  );
}

async function tabTo(user: UserEvent, target: HTMLElement): Promise<void> {
  for (let presses = 0; presses < 6; presses += 1) {
    if (document.activeElement === target) return;
    await user.tab();
  }
  expect(document.activeElement).toBe(target);
}

beforeEach(() => {
  list.isPlaceholderData = false;
  list.extra = [];
  list.refetch.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("<OpenEpicInNewWindowDialog /> keyboard", () => {
  it.each([
    ["Refresh tasks", list.refetch],
    ["Show more", list.fetchNextPage],
  ])("leaves Enter on %s to that button", async (name, job) => {
    const user = userEvent.setup();
    renderDialog();

    await tabTo(user, screen.getByRole("button", { name }));
    await user.keyboard("{Enter}");

    expect(job).toHaveBeenCalledTimes(1);
    expect(requestOpenInNewWindow).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("opens nothing until the typed text has been answered", async () => {
    const user = userEvent.setup();
    renderDialog();
    const search = screen.getByRole("combobox", { name: "Search tasks" });

    await user.type(search, "al{Enter}");
    expect(requestOpenInNewWindow).not.toHaveBeenCalled();

    // Once the debounce has run the same key picks the row.
    await screen.findByRole("option", { name: /Alpha/ });
    await user.keyboard("{Enter}");
    expect(requestOpenInNewWindow).toHaveBeenCalledTimes(1);
  });

  it("lists pinned tasks first, then the newest", () => {
    const task = (title: string, updatedAt: number, pinned: boolean) => ({
      pinned,
      epic: {
        repos: [],
        workspaces: [],
        light: { id: title, title, initialUserPrompt: "", updatedAt },
      },
    });
    list.extra = [task("Newest", 3, false), task("Pinned", 0, true)];
    renderDialog();

    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      expect.stringContaining("Pinned"),
      expect.stringContaining("Newest"),
      expect.stringContaining("Alpha"),
    ]);
  });

  it("names a task's repositories, else its folders, and says which is open in this window", () => {
    const task = (
      title: string,
      repos: { repoIdentifier: { repo: string } | null }[],
    ) => ({
      pinned: false,
      epic: {
        repos,
        workspaces: [{ workspacePath: "/home/me/scratch" }],
        light: { id: title, title, initialUserPrompt: "", updatedAt: 2 },
      },
    });
    list.extra = [
      task("Repo task", [{ repoIdentifier: { repo: "web" } }]),
      task("Folder task", []),
    ];
    useEpicCanvasStore.getState().openEpicTab("Folder task", "Folder task");
    renderDialog();

    const repo = screen.getByRole("option", { name: /Repo task/ });
    expect(repo.textContent).toContain("web");
    expect(repo.textContent).not.toContain("scratch");
    expect(within(repo).queryByText("Open in a tab ·")).toBeNull();
    const folder = screen.getByRole("option", { name: /Folder task/ });
    expect(within(folder).getByText("scratch")).toBeTruthy();
    expect(within(folder).getByText("Open in a tab ·")).toBeTruthy();
  });

  it("adds the exact time to rows that share a title and a place", () => {
    const twin = (id: string, updatedAt: number) => ({
      pinned: false,
      epic: {
        repos: [{ repoIdentifier: { repo: "web" } }],
        workspaces: [],
        light: { id, title: "Twin", initialUserPrompt: "", updatedAt },
      },
    });
    list.extra = [twin("t1", 60_000), twin("t2", 120_000)];
    renderDialog();

    const twins = screen.getAllByRole("option", { name: /Twin/ });
    expect(twins[0]?.textContent).toContain(
      `web · ${formatAbsoluteDateTime(120_000)}`,
    );
    expect(twins[1]?.textContent).toContain(
      `web · ${formatAbsoluteDateTime(60_000)}`,
    );
    expect(
      screen.getByRole("option", { name: /Alpha/ }).textContent,
    ).not.toContain(formatAbsoluteDateTime(1));
  });

  it("offers no row while the last search's rows stand in", async () => {
    list.isPlaceholderData = true;
    const user = userEvent.setup();
    renderDialog();

    await user.type(
      screen.getByRole("combobox", { name: "Search tasks" }),
      "{Enter}",
    );

    expect(screen.queryByRole("option")).toBeNull();
    expect(requestOpenInNewWindow).not.toHaveBeenCalled();
  });
});
