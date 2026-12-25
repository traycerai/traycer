/**
 * The pane opener's categorized root, held by this file (the focus contract on
 * the synthetic root is `pane-opener.test.tsx`; the keyboard and filter repros
 * are `pane-opener-chat-filters.test.tsx`):
 *
 * - Root layout: three headings, every cell in row-major order, and Workspace
 *   ending at Artifacts when recovery is unsupported.
 * - Root arrows: ArrowRight/Left walk reading order and wrap; ArrowUp/Down stay
 *   in the column across headings and wrap, skipping a missing cell.
 * - One column (narrower than 20⅓rem): ArrowUp/Down move linearly.
 * - The selection moves on when its option disappears.
 * - Typing switches to one ranked list that reaches the moved chat pages by
 *   their old name, and clearing restores the grid.
 * - Back and Escape pop one sub-page and clear the query; two panes keep their
 *   own stacks and queries.
 * - Every destination opens into the invoking pane.
 * - A selected cell stays scrolled into view when the layout resizes (the
 *   browser spec holds this: jsdom has no layout).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { readSyncItems } from "@/lib/commands/__tests__/source-test-utils";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  backButton,
  resetOpenerFixture,
  searchInput,
  selectedName,
  spies,
  type OpenTileArgs,
} from "./pane-opener-test-fixture";

vi.mock("@/lib/commands/actions", async (importOriginal) => {
  const { spies } = await import("./pane-opener-test-fixture");
  return {
    ...(await importOriginal<typeof import("@/lib/commands/actions")>()),
    openTileIntoTargetGroup: (args: OpenTileArgs) =>
      spies.openTileIntoTargetGroup(args),
  };
});

const EPIC_ID = "epic-1";
const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC_ID,
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", async () => {
  const { spies } = await import("./pane-opener-test-fixture");
  return {
    useDeletedArtifactsAvailable: () => spies.deletedArtifactsAvailable,
  };
});

vi.mock("@/components/command-palette/command-palette-context", async () => {
  const { stubRouter } = await import("./pane-opener-test-fixture");
  return { useCommandPaletteRouter: () => stubRouter };
});

vi.mock("@/lib/commands/registry", async () => {
  const { openSource } = await vi.importActual<
    typeof import("@/lib/commands/sources/open.source")
  >("@/lib/commands/sources/open.source");
  const { stubOpenerRoot } = await import("./pane-opener-test-fixture");
  return {
    getOpenerItems: (ctx: CommandContext): ReadonlyArray<CommandItem> =>
      stubOpenerRoot(readSyncItems(openSource.getItems(ctx)), "stub"),
  };
});

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { resetPaneOpenerFocusForTests } from "@/lib/canvas/focus-pane-opener";

/** The task whose chats say whether there is a thread to list. */
function InTask(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  return (
    <EpicSessionContext value={handle}>{props.children}</EpicSessionContext>
  );
}

afterEach(() => {
  assistant.task = false;
  cleanup();
  coolAllEpics();
  resetPaneOpenerFocusForTests();
  resetOpenerFixture();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("PaneOpener categorized root", () => {
  beforeEach(() => {
    spies.deletedArtifactsAvailable = true;
  });

  const ROOT_ORDER = [
    "Bots",
    "Threads",
    "Workers",
    "Worker office",
    "Files",
    "Diff",
    "Artifacts",
    "Deleted artifacts",
    "Terminals",
    "Browser",
    "Text search",
    "Mobile simulators",
  ];

  function renderRoot(tabId: string, groupId: string) {
    return render(
      <PaneOpener epicId={EPIC_ID} tabId={tabId} groupId={groupId} active />,
      { wrapper: InTask },
    );
  }

  function optionNames(): ReadonlyArray<string> {
    return screen.getAllByRole("option").map((option) => option.textContent);
  }

  function layoutOf(container: HTMLElement): string | null {
    return (
      container
        .querySelector("[data-pane-opener-list]")
        ?.getAttribute("data-opener-layout") ?? null
    );
  }

  /** Real layout is Chromium's; jsdom reports the column's width on request. */
  function setColumnWidth(container: HTMLElement, width: number): void {
    const column = container.querySelector("[data-pane-opener-column]");
    if (column === null) throw new Error("no opener column");
    Object.defineProperty(column, "clientWidth", {
      configurable: true,
      value: width,
    });
  }

  async function press(key: string, expected: string): Promise<void> {
    fireEvent.keyDown(searchInput(), { key });
    await waitFor(() => {
      expect(selectedName()).toBe(expected);
    });
  }

  it("lays the root out under three headings with every cell in row-major order", () => {
    const { container } = renderRoot("tab-grid", "group-grid");

    expect(
      Array.from(container.querySelectorAll('[cmdk-group-heading=""]')).map(
        (heading) => heading.textContent,
      ),
    ).toEqual(["Conversations", "Workspace", "Tools"]);
    expect(optionNames()).toEqual(ROOT_ORDER);
    expect(layoutOf(container)).toBe("grid");
    expect(screen.queryByText("Agents")).toBeNull();
    expect(screen.queryByText("Agent office")).toBeNull();
  });

  it.each([
    {
      task: "an ordinary task",
      assistantTask: false,
      threads: 0,
      kindStated: true,
    },
    {
      task: "the assistant task",
      assistantTask: true,
      threads: 0,
      kindStated: true,
    },
    {
      task: "the assistant task",
      assistantTask: true,
      threads: 1,
      kindStated: true,
    },
    {
      task: "the assistant task",
      assistantTask: true,
      threads: 1,
      kindStated: false,
    },
  ])(
    "lists Threads where the task lists threads: $task with $threads, kind stated: $kindStated",
    ({ assistantTask, threads, kindStated }) => {
      assistant.task = assistantTask;
      warmEpic(
        EPIC_ID,
        threads === 0
          ? []
          : [
              chatProjection(
                "thread-1",
                kindStated ? { chatKind: "thread" } : { threadOf: "bot-1" },
              ),
            ],
      );

      renderRoot("tab-threads", "group-threads");

      expect(optionNames()).toEqual(
        ROOT_ORDER.filter(
          (name) => name !== "Threads" || !assistantTask || threads > 0,
        ),
      );
    },
  );

  it("ends Workspace at Artifacts, with nothing relocated, when recovery is unsupported", () => {
    spies.deletedArtifactsAvailable = false;
    const { container } = renderRoot("tab-norecovery", "group-norecovery");

    expect(optionNames()).toEqual(
      ROOT_ORDER.filter((name) => name !== "Deleted artifacts"),
    );
    const workspace = container.querySelectorAll(
      '[data-opener-grid-group="true"]',
    )[1];
    expect(
      Array.from(workspace.querySelectorAll('[role="option"]')).map(
        (option) => option.textContent,
      ),
    ).toEqual(["Files", "Diff", "Artifacts"]);
  });

  it("selects Bots first; Enter opens it and selects New bot; the next row opens into the pane without creating", async () => {
    renderRoot("tab-bots", "group-bots");
    await waitFor(() => {
      expect(selectedName()).toBe("Bots");
    });

    fireEvent.keyDown(searchInput(), { key: "Enter" });

    await waitFor(() => {
      expect(backButton()).not.toBeNull();
    });
    expect(searchInput().getAttribute("placeholder")).toBe("Bots");
    await waitFor(() => {
      expect(selectedName()).toBe("New bot");
    });
    await press("ArrowDown", "Alpha bot");

    fireEvent.keyDown(searchInput(), { key: "Enter" });

    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledWith({
      tabId: "tab-bots",
      groupId: "group-bots",
    });
    expect(spies.newBot).not.toHaveBeenCalled();
  });

  it("moves across and down the two columns, wrapping, in real two-column layout", async () => {
    const { container } = renderRoot("tab-arrows", "group-arrows");
    setColumnWidth(container, 900);
    await waitFor(() => {
      expect(selectedName()).toBe("Bots");
    });

    await press("ArrowRight", "Threads");
    await press("ArrowDown", "Worker office");
    await press("ArrowDown", "Diff");
    await press("ArrowDown", "Deleted artifacts");
    await press("ArrowLeft", "Artifacts");
    await press("ArrowUp", "Files");
    await press("ArrowUp", "Workers");
    await press("ArrowUp", "Bots");
    // Up from the first row of a column wraps to the last row of that column.
    await press("ArrowUp", "Text search");
    await press("ArrowDown", "Bots");
    // Left and right walk table order and wrap between the two ends.
    await press("ArrowLeft", "Mobile simulators");
    await press("ArrowRight", "Bots");
  });

  it("skips the missing recovery cell when moving down the right column", async () => {
    spies.deletedArtifactsAvailable = false;
    const { container } = renderRoot("tab-gap", "group-gap");
    setColumnWidth(container, 900);
    await waitFor(() => {
      expect(selectedName()).toBe("Bots");
    });

    await press("ArrowRight", "Threads");
    await press("ArrowDown", "Worker office");
    await press("ArrowDown", "Diff");
    await press("ArrowDown", "Browser");
    await press("ArrowDown", "Mobile simulators");
    await press("ArrowDown", "Threads");
  });

  it("moves one cell at a time in table order when the column is too narrow for two", async () => {
    const { container } = renderRoot("tab-narrow", "group-narrow");
    setColumnWidth(container, 280);
    await waitFor(() => {
      expect(selectedName()).toBe("Bots");
    });

    await press("ArrowDown", "Threads");
    await press("ArrowDown", "Workers");
    await press("ArrowUp", "Threads");
    await press("ArrowUp", "Bots");
    await press("ArrowUp", "Mobile simulators");
  });

  it("advances to the next surviving option when the selected one disappears", async () => {
    const { container, rerender } = renderRoot("tab-gone", "group-gone");
    setColumnWidth(container, 900);
    await waitFor(() => {
      expect(selectedName()).toBe("Bots");
    });
    await press("ArrowRight", "Threads");
    await press("ArrowDown", "Worker office");
    await press("ArrowDown", "Diff");
    await press("ArrowDown", "Deleted artifacts");

    spies.deletedArtifactsAvailable = false;
    rerender(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-gone"
        groupId="group-gone"
        active
      />,
    );

    await waitFor(() => {
      expect(selectedName()).toBe("Terminals");
    });
    expect(optionNames()).not.toContain("Deleted artifacts");
  });

  it("switches to one ranked list while typing, reaches moved chat pages by their old name, and restores the grid", async () => {
    const { container } = renderRoot("tab-search", "group-search");

    fireEvent.change(searchInput(), { target: { value: "agents" } });

    expect(layoutOf(container)).toBe("list");
    expect(
      screen.getByRole("option", { name: "Bots → Alpha bot" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("option", { name: "Threads → Gamma thread" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("option", { name: "Workers → Delta worker" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("option", { name: "Files → Files leaf" }),
    ).toBeNull();

    fireEvent.change(searchInput(), { target: { value: "" } });

    expect(layoutOf(container)).toBe("grid");
    expect(optionNames()).toEqual(ROOT_ORDER);
    await waitFor(() => {
      expect(selectedName()).toBe("Bots");
    });
  });

  it("shows No matches when nothing fits, and Enter then opens nothing", () => {
    const { container } = renderRoot("tab-empty", "group-empty");

    fireEvent.change(searchInput(), { target: { value: "zzzzqx" } });
    fireEvent.keyDown(searchInput(), { key: "Enter" });

    expect(screen.getByText("No matches")).not.toBeNull();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(layoutOf(container)).toBe("list");
    expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("pops one sub-page and clears the query on Back and on Escape, even while filtering", async () => {
    const { container } = renderRoot("tab-pop", "group-pop");
    fireEvent.click(screen.getByRole("option", { name: "Bots" }));
    fireEvent.change(searchInput(), { target: { value: "alp" } });
    expect(screen.getByRole("option", { name: "Alpha bot" })).not.toBeNull();

    fireEvent.click(backButton());

    await waitFor(() => {
      expect(layoutOf(container)).toBe("grid");
      expect(selectedName()).toBe("Bots");
    });
    expect((searchInput() as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: "Threads" }));
    fireEvent.change(searchInput(), { target: { value: "gam" } });
    fireEvent.keyDown(searchInput(), { key: "Escape" });

    await waitFor(() => {
      expect(layoutOf(container)).toBe("grid");
      expect(selectedName()).toBe("Bots");
    });
    expect((searchInput() as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("does nothing on Escape at the root, searching or not", () => {
    const { container } = renderRoot("tab-esc", "group-esc");

    fireEvent.keyDown(searchInput(), { key: "Escape" });
    expect(layoutOf(container)).toBe("grid");

    fireEvent.change(searchInput(), { target: { value: "bots" } });
    fireEvent.keyDown(searchInput(), { key: "Escape" });

    expect((searchInput() as HTMLInputElement).value).toBe("bots");
    expect(layoutOf(container)).toBe("list");
  });

  it("keeps two simultaneous panes' stacks and queries independent", () => {
    render(
      <>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-x"
          groupId="group-x"
          active={false}
        />
        <PaneOpener
          epicId="epic-1"
          tabId="tab-y"
          groupId="group-y"
          active={false}
        />
      </>,
    );
    const [paneX, paneY] = screen.getAllByTestId("pane-opener");

    fireEvent.click(within(paneX).getByRole("option", { name: "Bots" }));
    fireEvent.change(within(paneY).getByRole("combobox"), {
      target: { value: "diff" },
    });

    expect(within(paneX).getByRole("button", { name: "Back" })).not.toBeNull();
    expect(
      within(paneX).getByRole("option", { name: "Alpha bot" }),
    ).not.toBeNull();
    expect(within(paneX).getByRole<HTMLInputElement>("combobox").value).toBe(
      "",
    );
    expect(within(paneY).queryByRole("button", { name: "Back" })).toBeNull();
    expect(within(paneY).getByRole<HTMLInputElement>("combobox").value).toBe(
      "diff",
    );
  });
});
