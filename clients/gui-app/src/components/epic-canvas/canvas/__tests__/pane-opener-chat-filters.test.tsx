/**
 * The pane opener's keyboard, focus and filter contract on the real root,
 * held by this file:
 *
 * - Back: Enter and Escape on the focused Back button return to the root, never
 *   reach the list's selected row, and hand focus to the search input on a fine
 *   pointer.
 * - Clicking a category keeps the search input focused on a fine pointer, so
 *   typing filters at once, and does not focus it on a coarse one.
 * - `aria-activedescendant` names the DOM id of the option that is selected,
 *   on the root, after clearing a search and in ranked results.
 * - A split that mounts late and inactive never takes focus from the pane the
 *   person is typing in.
 * - The first filter on Bots, Threads and Workers (a paste or one typed
 *   letter, including a match that is only archived, and a match count that
 *   stays the same) always selects the first visible enabled match, and
 *   `aria-activedescendant` names that option's DOM id, so Enter opens it.
 * - Legacy combined queries ("agents <name>", "agent <name>") reach the moved
 *   Bots and Threads leaves, and no visible label says "Agents".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { readSyncItems } from "@/lib/commands/__tests__/source-test-utils";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import {
  backButton,
  resetOpenerFixture,
  searchInput,
  selectedName,
  spies,
  stubCoarsePointer,
  pressEnterOn,
  type ChatRowsMode,
  type OpenTileArgs,
} from "./pane-opener-test-fixture";

const rowsMode = vi.hoisted(() => ({ current: "stub" as ChatRowsMode }));

vi.mock("@/lib/commands/actions", async (importOriginal) => {
  const { spies } = await import("./pane-opener-test-fixture");
  return {
    ...(await importOriginal<typeof import("@/lib/commands/actions")>()),
    openTileIntoTargetGroup: (args: OpenTileArgs) =>
      spies.openTileIntoTargetGroup(args),
  };
});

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
      stubOpenerRoot(readSyncItems(openSource.getItems(ctx)), rowsMode.current),
  };
});

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { resetPaneOpenerFocusForTests } from "@/lib/canvas/focus-pane-opener";

afterEach(() => {
  cleanup();
  resetPaneOpenerFocusForTests();
  resetOpenerFixture();
  rowsMode.current = "stub";
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("PaneOpener keyboard and focus repros", () => {
  beforeEach(() => {
    spies.deletedArtifactsAvailable = true;
  });

  function renderRoot(tabId: string, groupId: string) {
    return render(
      <PaneOpener epicId="epic-1" tabId={tabId} groupId={groupId} active />,
    );
  }

  it("Enter on the focused Back button returns to the root without running the selected row, and refocuses the search", async () => {
    renderRoot("tab-back-enter", "group-back-enter");
    fireEvent.click(screen.getByRole("option", { name: "Bots" }));
    await waitFor(() => {
      expect(selectedName()).toBe("New bot");
    });
    backButton().focus();

    pressEnterOn(backButton());

    expect(spies.newBot).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(searchInput().getAttribute("placeholder")).toBe("Open into pane…");
    expect(document.activeElement).toBe(searchInput());
  });

  it("Escape on the focused Back button returns to the root with the search focused, not the body", () => {
    renderRoot("tab-back-esc", "group-back-esc");
    fireEvent.click(screen.getByRole("option", { name: "Bots" }));
    backButton().focus();

    fireEvent.keyDown(backButton(), { key: "Escape" });

    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(searchInput().getAttribute("placeholder")).toBe("Open into pane…");
    expect(document.activeElement).toBe(searchInput());
  });

  it("keeps the search focused after clicking a category on a fine pointer, so typing filters at once", async () => {
    const user = userEvent.setup();
    renderRoot("tab-click-fine", "group-click-fine");

    await user.click(screen.getByRole("option", { name: "Bots" }));

    expect(searchInput().getAttribute("placeholder")).toBe("Bots");
    expect(document.activeElement).toBe(searchInput());
    await user.keyboard("alp");
    expect(screen.queryByRole("option", { name: "New bot" })).toBeNull();
    expect(screen.getByRole("option", { name: "Alpha bot" })).not.toBeNull();
  });

  it("does not focus the search after clicking a category on a coarse pointer", async () => {
    stubCoarsePointer(true);
    const user = userEvent.setup();
    renderRoot("tab-click-coarse", "group-click-coarse");

    await user.click(screen.getByRole("option", { name: "Bots" }));

    expect(searchInput().getAttribute("placeholder")).toBe("Bots");
    expect(document.activeElement).not.toBe(searchInput());
  });

  it("keeps aria-activedescendant on the selected option's DOM id on the root, in ranked results and after clearing", async () => {
    renderRoot("tab-descendant", "group-descendant");

    const expectDescendantMatchesSelection = async () => {
      await waitFor(() => {
        const selected = screen
          .getAllByRole("option")
          .find((option) => option.getAttribute("aria-selected") === "true");
        expect(selected).toBeDefined();
        expect(selected?.id ?? "").not.toBe("");
        expect(searchInput().getAttribute("aria-activedescendant")).toBe(
          selected?.id,
        );
      });
    };

    await expectDescendantMatchesSelection();
    fireEvent.change(searchInput(), { target: { value: "term" } });
    await expectDescendantMatchesSelection();
    fireEvent.change(searchInput(), { target: { value: "" } });
    await expectDescendantMatchesSelection();
  });

  it("never moves focus when a second pane mounts inactive while the first is being typed in", async () => {
    const { rerender } = render(
      <PaneOpener epicId="epic-1" tabId="tab-a" groupId="pane-a" active />,
    );
    const paneA = screen.getByTestId("pane-opener");
    const inputA = within(paneA).getByRole("combobox");
    inputA.focus();
    fireEvent.change(inputA, { target: { value: "fil" } });
    expect(document.activeElement).toBe(inputA);

    rerender(
      <>
        <PaneOpener epicId="epic-1" tabId="tab-a" groupId="pane-a" active />
        <PaneOpener
          epicId="epic-1"
          tabId="tab-b"
          groupId="pane-b"
          active={false}
        />
      </>,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId("pane-opener")).toHaveLength(2);
    });
    expect(document.activeElement).toBe(inputA);
  });

  it('shows "No matches" for an opener sub-page with no hits', () => {
    renderRoot("tab-nomatch", "group-nomatch");
    fireEvent.click(screen.getByRole("option", { name: "Bots" }));

    fireEvent.change(searchInput(), { target: { value: "zzzzqx" } });

    expect(screen.getByText("No matches")).not.toBeNull();
  });
});
describe("PaneOpener first filter on the moved chat pages", () => {
  beforeEach(() => {
    rowsMode.current = "rich";
  });

  function renderOpener(tabId: string) {
    return render(
      <PaneOpener
        epicId="epic-1"
        tabId={tabId}
        groupId={`group-${tabId}`}
        active
      />,
    );
  }

  function options(): ReadonlyArray<HTMLElement> {
    return screen.getAllByRole("option");
  }

  function selectedOptions(): ReadonlyArray<HTMLElement> {
    return options().filter(
      (option) => option.getAttribute("aria-selected") === "true",
    );
  }

  function openPage(page: string): void {
    fireEvent.click(screen.getByRole("option", { name: page }));
    expect(searchInput().getAttribute("placeholder")).toBe(page);
  }

  /** The one option that is selected, with the input's active descendant on its id. */
  function expectSelected(label: string): void {
    const selected = selectedOptions();
    expect(selected).toHaveLength(1);
    expect(selected[0]?.textContent).toContain(label);
    expect(selected[0]?.id ?? "").not.toBe("");
    expect(searchInput().getAttribute("aria-activedescendant")).toBe(
      selected[0]?.id,
    );
  }

  it("selects an archived match after pasting into an empty Bots search, and Enter opens it", () => {
    renderOpener("tab-bots-paste");
    openPage("Bots");

    fireEvent.change(searchInput(), { target: { value: "maple" } });

    expectSelected("Maple");
    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(spies.openedChat).toHaveBeenCalledExactlyOnceWith("Maple");
  });

  it("selects the first visible match after one typed letter on Bots, and Enter opens it", () => {
    renderOpener("tab-bots-letter");
    openPage("Bots");

    fireEvent.change(searchInput(), { target: { value: "m" } });

    const first = options().at(0);
    if (first === undefined) throw new Error("expected a matching option");
    expectSelected(first.textContent);
    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(spies.openedChat).toHaveBeenCalledTimes(1);
    expect(first.textContent).toContain(
      spies.openedChat.mock.calls[0]?.[0] ?? "",
    );
  });

  it("selects the archived match when the filter keeps one active row and one archived row in play", () => {
    rowsMode.current = "sparse";
    renderOpener("tab-bots-sparse");
    openPage("Bots");
    expect(options().map((option) => option.textContent)).toEqual([
      "New bot",
      expect.stringContaining("Maple"),
    ]);

    fireEvent.change(searchInput(), { target: { value: "maple" } });

    expect(options()).toHaveLength(1);
    expectSelected("Maple");
    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(spies.openedChat).toHaveBeenCalledExactlyOnceWith("Maple");
  });

  it.each([
    ["Threads", "birch", "Birch thread"],
    ["Workers", "quill", "Quill worker"],
  ])(
    "selects an archived match after pasting into an empty %s search, and Enter opens it",
    (page, query, label) => {
      renderOpener(`tab-${page}-paste`);
      openPage(page);

      fireEvent.change(searchInput(), { target: { value: query } });

      expectSelected(label);
      fireEvent.keyDown(searchInput(), { key: "Enter" });
      expect(spies.openedChat).toHaveBeenCalledExactlyOnceWith(label);
    },
  );
});

describe("PaneOpener legacy combined queries", () => {
  beforeEach(() => {
    rowsMode.current = "rich";
  });

  function renderOpener(tabId: string) {
    return render(
      <PaneOpener
        epicId="epic-1"
        tabId={tabId}
        groupId={`group-${tabId}`}
        active
      />,
    );
  }

  it.each([
    ["agents maple", /^Bots → Maple/, "Maple"],
    ["agent apricot", /^Threads → Apricot/, "Apricot"],
    ["bots maple", /^Bots → Maple/, "Maple"],
    ["threads apricot", /^Threads → Apricot/, "Apricot"],
  ])(
    "reaches the moved row for %s and opens it with Enter",
    async (query, name, label) => {
      renderOpener(`tab-legacy-${query.replace(" ", "-")}`);

      fireEvent.change(searchInput(), { target: { value: query } });

      const row = await screen.findByRole("option", { name });
      expect(screen.queryByText("No matches")).toBeNull();
      expect(screen.queryByText("Agents", { exact: true })).toBeNull();
      await waitFor(() => {
        expect(
          screen
            .getAllByRole("option")
            .filter(
              (option) => option.getAttribute("aria-selected") === "true",
            ),
        ).toEqual([row]);
      });
      fireEvent.keyDown(searchInput(), { key: "Enter" });
      expect(spies.openedChat).toHaveBeenCalledExactlyOnceWith(label);
    },
  );

  it("opens the moved row by click for an old combined query", () => {
    renderOpener("tab-legacy-click");

    fireEvent.change(searchInput(), { target: { value: "agents maple" } });
    fireEvent.click(screen.getByRole("option", { name: /^Bots → Maple/ }));

    expect(spies.openedChat).toHaveBeenCalledExactlyOnceWith("Maple");
  });
});
