/**
 * The pane opener's keyboard and focus contract, held by this file:
 *
 * - Initial focus: an active pane focuses its search input on a fine pointer
 *   and leaves focus alone on a coarse one (no software keyboard).
 * - Back: Enter and Escape on the focused Back button return to the root, never
 *   reach the list's selected row, and hand focus to the search input on a fine
 *   pointer.
 * - Clicking a category keeps the search input focused on a fine pointer, so
 *   typing filters at once, and does not focus it on a coarse one.
 * - Root arrows: ArrowRight/Left walk reading order and wrap; ArrowUp/Down stay
 *   in the column across headings and wrap, skipping a missing cell.
 * - One column (narrower than 20⅓rem): ArrowUp/Down move linearly.
 * - `aria-activedescendant` names the DOM id of the option that is selected,
 *   on the root, after clearing a search and in ranked results.
 * - A split that mounts late and inactive never takes focus from the pane the
 *   person is typing in.
 * - A selected cell stays scrolled into view when the layout resizes (the
 *   browser spec holds this: jsdom has no layout).
 * - The global palette is untouched: its search placeholder and its sub-page
 *   views carry none of the opener's styling or "No matches" notice.
 */
import { StrictMode } from "react";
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
import { Command, CommandInput, CommandList } from "@/components/ui/command";
import { SubpageView } from "@/components/command-palette/palette-cmdk";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { readSyncItems } from "@/lib/commands/__tests__/source-test-utils";
import type {
  CommandContext,
  CommandItem,
  CommandSubpage,
} from "@/lib/commands/types";

const spies = vi.hoisted(() => ({
  deletedArtifactsAvailable: false,
  // Off: the opener's root is the small fixture below. On: the real root
  // groups and ids, with each category's page standing in for its host hooks.
  realRoot: false,
  newAgent: vi.fn<() => void>(),
  openTileIntoTargetGroup:
    vi.fn<
      (args: {
        readonly tabId: string | null;
        readonly groupId: string | null;
        readonly dedupe?: boolean;
        readonly ref?: { readonly name: string; readonly epicId?: string };
      }) => void
    >(),
}));

vi.mock("@/lib/commands/actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/commands/actions")>()),
  openTileIntoTargetGroup: (
    args: Parameters<typeof spies.openTileIntoTargetGroup>[0],
  ) => spies.openTileIntoTargetGroup(args),
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => spies.deletedArtifactsAvailable,
}));

const DEEPEST_SUBPAGE: CommandSubpage = {
  id: "open:cat:nested",
  title: "Nested",
  useItems: (ctx: CommandContext): ReadonlyArray<CommandItem> => [
    {
      id: "open:cat:nested:create",
      label: "Deep Create Leaf",
      description: null,
      keywords: ["create"],
      group: "open",
      scope: "actions",
      shortcut: null,
      actionId: null,
      subpage: null,
      run: () =>
        spies.openTileIntoTargetGroup({
          tabId: ctx.activeTabId,
          groupId: ctx.targetGroupId,
        }),
    },
  ],
};

const INNER_SUBPAGE: CommandSubpage = {
  id: "open:cat",
  title: "Category",
  useItems: (): ReadonlyArray<CommandItem> => [
    {
      id: "open:cat:inner",
      label: "Inner Leaf",
      description: null,
      keywords: ["inner"],
      group: "open",
      scope: "actions",
      shortcut: null,
      actionId: null,
      subpage: null,
      run: () => undefined,
    },
    {
      id: "open:cat:badged",
      label: "Badged Leaf",
      description: null,
      keywords: ["badged"],
      group: "open",
      scope: "actions",
      shortcut: null,
      actionId: null,
      subpage: null,
      run: () => undefined,
      hostBadge: "Remote Box",
    },
    {
      id: "open:cat:status",
      label: "Unavailable Leaf",
      description: null,
      keywords: ["unavailable"],
      group: "open",
      scope: "actions",
      shortcut: null,
      actionId: null,
      subpage: null,
      run: () => undefined,
      statusBadge: "Unavailable: Remote Box",
    },
    {
      id: "open:cat:nested",
      label: "Nested",
      description: null,
      keywords: ["nested"],
      group: "open",
      scope: "actions",
      shortcut: null,
      actionId: null,
      subpage: DEEPEST_SUBPAGE,
      run: () => undefined,
    },
  ],
};

// Real category pages read live host data; the grid under test is the root, so
// each page keeps its real id and title and lists leaves that open into the
// invoking pane.
const stubRowsBySubpage = new Map<string, ReadonlyArray<CommandItem>>();

function stubLeaf(ctx: CommandContext, id: string, label: string): CommandItem {
  return {
    id,
    label,
    description: null,
    keywords: [label],
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () =>
      spies.openTileIntoTargetGroup({
        tabId: ctx.activeTabId,
        groupId: ctx.targetGroupId,
      }),
  };
}

function stubSubpage(subpage: CommandSubpage): CommandSubpage {
  return {
    ...subpage,
    useItems: (ctx: CommandContext): ReadonlyArray<CommandItem> => {
      const key = `${subpage.id}|${ctx.activeTabId}|${ctx.targetGroupId}`;
      const known = stubRowsBySubpage.get(key);
      if (known !== undefined) return known;
      const rows =
        subpage.id === "open:agents"
          ? [
              {
                ...stubLeaf(ctx, "open:chats:new", "New agent (messages)"),
                run: () => spies.newAgent(),
              },
              stubLeaf(ctx, "open:chats:delta", "Delta worker"),
            ]
          : [stubLeaf(ctx, `${subpage.id}:leaf`, `${subpage.title} leaf`)];
      stubRowsBySubpage.set(key, rows);
      return rows;
    },
  };
}

vi.mock("@/lib/commands/registry", async () => {
  const { openSource } = await vi.importActual<
    typeof import("@/lib/commands/sources/open.source")
  >("@/lib/commands/sources/open.source");
  return {
    getOpenerItems: (ctx: CommandContext): ReadonlyArray<CommandItem> => {
      if (!spies.realRoot) return fixtureOpenerItems(ctx);
      return readSyncItems(openSource.getItems(ctx)).map((item) =>
        item.subpage === null
          ? item
          : { ...item, subpage: stubSubpage(item.subpage) },
      );
    },
  };
});

function fixtureOpenerItems(ctx: CommandContext): ReadonlyArray<CommandItem> {
  return [
    {
      id: "open:leaf",
      label: "Open Leaf",
      description: null,
      keywords: ["leaf"],
      group: "open",
      scope: "actions",
      shortcut: null,
      actionId: null,
      subpage: null,
      run: () =>
        spies.openTileIntoTargetGroup({
          tabId: ctx.activeTabId,
          groupId: ctx.targetGroupId,
        }),
    },
    {
      id: "open:category:cat",
      label: "Category",
      description: null,
      keywords: ["category"],
      group: "open",
      scope: "actions",
      shortcut: null,
      actionId: null,
      subpage: INNER_SUBPAGE,
      run: () => undefined,
    },
  ];
}

vi.mock("@/components/command-palette/command-palette-context", () => ({
  useCommandPaletteRouter: () => ({
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  }),
}));

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import {
  requestPaneOpenerFocus,
  resetPaneOpenerFocusForTests,
} from "@/lib/canvas/focus-pane-opener";

afterEach(() => {
  cleanup();
  resetPaneOpenerFocusForTests();
  stubCoarsePointer(false);
  vi.useRealTimers();
  vi.clearAllMocks();
  spies.deletedArtifactsAvailable = false;
  spies.realRoot = false;
  stubRowsBySubpage.clear();
});

/**
 * The opener's search box. cmdk renders its input as a combobox (same accessor
 * shape the modal palette's tests use), named by the `aria-label` the opener
 * sets.
 */
function searchInput(): HTMLElement {
  return screen.getByRole("combobox", { name: "Open into pane" });
}

/** Keep the global media-query shim deterministic across focus tests. */
function stubCoarsePointer(coarse: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: coarse && query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

describe("PaneOpener", () => {
  it("renders the opener categories inline in the pane", () => {
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-1"
        groupId="group-1"
        active={false}
      />,
    );
    expect(screen.getByTestId("pane-opener")).not.toBeNull();
    expect(screen.getByText("Open Leaf")).not.toBeNull();
    expect(screen.getByText("Category")).not.toBeNull();
  });

  it("fuzzy-finds deleted artifacts when recovery is available", () => {
    spies.deletedArtifactsAvailable = true;
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-deleted"
        groupId="group-deleted"
        active={false}
      />,
    );

    fireEvent.change(searchInput(), { target: { value: "restore" } });

    expect(
      screen.getByRole("option", { name: "Deleted artifacts" }),
    ).not.toBeNull();
    expect(screen.queryByRole("option", { name: "Open Leaf" })).toBeNull();
  });

  it("hides deleted artifacts when the epic host lacks recovery RPCs", () => {
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-no-deleted"
        groupId="group-no-deleted"
        active={false}
      />,
    );

    fireEvent.change(searchInput(), { target: { value: "restore" } });

    expect(
      screen.queryByRole("option", { name: "Deleted artifacts" }),
    ).toBeNull();
  });

  it("focuses the search input when the pane is the active group", () => {
    const { container } = render(
      <PaneOpener epicId="epic-1" tabId="tab-f" groupId="group-f" active />,
    );
    const input = container.querySelector('input[data-slot="command-input"]');
    expect(document.activeElement).toBe(input);
  });

  // Opening an empty pane on a touch device is a tap on a layout, not a
  // request to type: focusing the opener's search would raise a software
  // keyboard over the very list of things to open. The INPUT decides, not the
  // width - a desktop window snapped narrow still types with hardware.
  it("leaves the search alone on a coarse pointer", () => {
    stubCoarsePointer(true);
    render(
      <PaneOpener epicId="epic-1" tabId="tab-c" groupId="group-c" active />,
    );
    stubCoarsePointer(false);

    expect(document.activeElement).not.toBe(searchInput());
    // The opener is inline chrome, not a Radix layer, so nothing was going to
    // be focused on its behalf and focus is left exactly where it was.
    expect(document.activeElement).toBe(document.body);
  });

  it("explicitly refocuses an already-mounted active picker, including on coarse pointers", () => {
    stubCoarsePointer(true);
    render(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-mounted"
          groupId="pane-mounted"
          active
        />
      </>,
    );
    const anchor = screen.getByTestId("focus-anchor");
    anchor.focus();

    requestPaneOpenerFocus("tab-mounted", "pane-mounted");

    expect(document.activeElement).toBe(searchInput());
  });

  it("keeps a request pending until an active picker mounts later", async () => {
    stubCoarsePointer(true);
    const rendered = render(
      <button type="button" data-testid="focus-anchor">
        Focus anchor
      </button>,
    );
    const anchor = screen.getByTestId("focus-anchor");
    anchor.focus();
    vi.useFakeTimers();
    requestPaneOpenerFocus("tab-delayed", "pane-delayed");

    // Mount after the old ten-frame retry window would have expired.
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();
    rendered.rerender(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-delayed"
          groupId="pane-delayed"
          active
        />
      </>,
    );

    expect(document.activeElement).toBe(searchInput());
  });

  it("does not consume a request for the same pane id in another task", () => {
    stubCoarsePointer(true);
    const rendered = render(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-a"
          groupId="shared-pane"
          active={false}
        />
        <PaneOpener
          epicId="epic-2"
          tabId="tab-b"
          groupId="shared-pane"
          active={false}
        />
      </>,
    );
    const anchor = screen.getByTestId("focus-anchor");
    anchor.focus();
    requestPaneOpenerFocus("tab-a", "shared-pane");

    rendered.rerender(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-a"
          groupId="shared-pane"
          active={false}
        />
        <PaneOpener
          epicId="epic-2"
          tabId="tab-b"
          groupId="shared-pane"
          active
        />
      </>,
    );

    // A mounted picker with the same pane id in another task must not consume
    // the request. It also must not run normal autofocus while the request is
    // still targeted at tab-a.
    expect(document.activeElement).toBe(anchor);

    rendered.rerender(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-a"
          groupId="shared-pane"
          active
        />
        <PaneOpener
          epicId="epic-2"
          tabId="tab-b"
          groupId="shared-pane"
          active={false}
        />
      </>,
    );

    const panes = screen.getAllByTestId("pane-opener");
    expect(within(panes[0]).getByRole("combobox")).toBe(document.activeElement);
    expect(within(panes[1]).getByRole("combobox")).not.toBe(
      document.activeElement,
    );
  });

  it.each([
    ["pointerdown", (element: HTMLElement) => fireEvent.pointerDown(element)],
    [
      "keydown",
      (element: HTMLElement) =>
        fireEvent.keyDown(element, { key: "ArrowRight" }),
    ],
    ["focusin", (element: HTMLElement) => fireEvent.focusIn(element)],
    [
      "window blur",
      (_element: HTMLElement) => window.dispatchEvent(new Event("blur")),
    ],
  ] as const)(
    "cancels a pending request on %s before mount",
    (_name, cancel) => {
      stubCoarsePointer(false);
      const rendered = render(
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>,
      );
      const anchor = screen.getByTestId("focus-anchor");
      anchor.focus();
      requestPaneOpenerFocus("tab-cancel", "pane-cancel");
      cancel(anchor);

      rendered.rerender(
        <>
          <button type="button" data-testid="focus-anchor">
            Focus anchor
          </button>
          <PaneOpener
            epicId="epic-1"
            tabId="tab-cancel"
            groupId="pane-cancel"
            active
          />
        </>,
      );

      expect(document.activeElement).toBe(screen.getByTestId("focus-anchor"));
    },
  );

  it("lets the newer request supersede an older request", () => {
    stubCoarsePointer(true);
    const rendered = render(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-old"
          groupId="pane-old"
          active={false}
        />
        <PaneOpener
          epicId="epic-1"
          tabId="tab-new"
          groupId="pane-new"
          active={false}
        />
      </>,
    );
    const anchor = screen.getByTestId("focus-anchor");
    anchor.focus();
    requestPaneOpenerFocus("tab-old", "pane-old");
    requestPaneOpenerFocus("tab-new", "pane-new");

    rendered.rerender(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener epicId="epic-1" tabId="tab-old" groupId="pane-old" active />
        <PaneOpener
          epicId="epic-1"
          tabId="tab-new"
          groupId="pane-new"
          active={false}
        />
      </>,
    );
    expect(document.activeElement).toBe(anchor);

    rendered.rerender(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-old"
          groupId="pane-old"
          active={false}
        />
        <PaneOpener epicId="epic-1" tabId="tab-new" groupId="pane-new" active />
      </>,
    );
    expect(document.activeElement).toBe(
      within(screen.getAllByTestId("pane-opener")[1]).getByRole("combobox"),
    );
  });

  it("does not steal focus when a canceled mount replays under StrictMode", () => {
    stubCoarsePointer(false);
    const rendered = render(
      <button type="button" data-testid="focus-anchor">
        Focus anchor
      </button>,
    );
    const anchor = screen.getByTestId("focus-anchor");
    anchor.focus();
    requestPaneOpenerFocus("tab-strict", "pane-strict");
    fireEvent.pointerDown(anchor);

    rendered.rerender(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <StrictMode>
          <PaneOpener
            epicId="epic-1"
            tabId="tab-strict"
            groupId="pane-strict"
            active
          />
        </StrictMode>
      </>,
    );

    expect(document.activeElement).toBe(screen.getByTestId("focus-anchor"));
  });

  it("waits to focus an inactive picker until it becomes active", () => {
    stubCoarsePointer(true);
    const rendered = render(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-inactive"
          groupId="pane-inactive"
          active={false}
        />
      </>,
    );
    const anchor = screen.getByTestId("focus-anchor");
    anchor.focus();
    requestPaneOpenerFocus("tab-inactive", "pane-inactive");

    expect(document.activeElement).toBe(anchor);

    rendered.rerender(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-inactive"
          groupId="pane-inactive"
          active
        />
      </>,
    );

    expect(document.activeElement).toBe(searchInput());
  });

  it("suppresses normal autofocus when an inactive request is canceled", () => {
    stubCoarsePointer(false);
    const rendered = render(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-inactive-canceled"
          groupId="pane-inactive-canceled"
          active={false}
        />
      </>,
    );
    const anchor = screen.getByTestId("focus-anchor");
    anchor.focus();
    requestPaneOpenerFocus("tab-inactive-canceled", "pane-inactive-canceled");
    fireEvent.focusIn(anchor);

    rendered.rerender(
      <>
        <button type="button" data-testid="focus-anchor">
          Focus anchor
        </button>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-inactive-canceled"
          groupId="pane-inactive-canceled"
          active
        />
      </>,
    );

    expect(document.activeElement).toBe(screen.getByTestId("focus-anchor"));
  });

  it("does not steal focus when the pane is not the active group", () => {
    const { container } = render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-n"
        groupId="group-n"
        active={false}
      />,
    );
    const input = container.querySelector('input[data-slot="command-input"]');
    expect(document.activeElement).not.toBe(input);
  });

  it("wraps arrow-key selection around both ends of the root list", async () => {
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-loop"
        groupId="group-loop"
        active
      />,
    );
    const rows = screen.getAllByRole("option");
    const first = rows[0];
    const last = rows[rows.length - 1];

    await waitFor(() => {
      expect(first.getAttribute("data-selected")).toBe("true");
    });

    fireEvent.keyDown(searchInput(), { key: "ArrowUp" });
    await waitFor(() => {
      expect(last.getAttribute("data-selected")).toBe("true");
    });

    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    await waitFor(() => {
      expect(first.getAttribute("data-selected")).toBe("true");
    });
  });

  it("selecting a leaf opens into THIS pane's group", () => {
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-9"
        groupId="group-9"
        active={false}
      />,
    );
    fireEvent.click(screen.getByText("Open Leaf"));
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledWith({
      tabId: "tab-9",
      groupId: "group-9",
    });
  });

  it("back button returns from a sub-page to the opener root", () => {
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-back"
        groupId="group-back"
        active={false}
      />,
    );

    // No back affordance at the root.
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

    // Drill into the category sub-page.
    fireEvent.click(screen.getByText("Category"));
    expect(screen.getByText("Inner Leaf")).not.toBeNull();

    // Back button is now visible; clicking it returns to the root list.
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByText("Inner Leaf")).toBeNull();
    expect(screen.getByText("Open Leaf")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("root query surfaces leaves n levels deep with their full path", () => {
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-deep"
        groupId="group-deep"
        active={false}
      />,
    );
    // Deep rows are absent while the query is empty.
    expect(
      screen.queryByRole("option", { name: /Deep Create Leaf/ }),
    ).toBeNull();

    fireEvent.change(searchInput(), { target: { value: "create" } });

    // The level-3 leaf matches from the root; its accessible name carries the
    // full path, so the hierarchy is what the user actually reads.
    expect(
      screen.getByRole("option", {
        name: "Category → Nested → Deep Create Leaf",
      }),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("option", { name: /Deep Create Leaf/ }));
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledWith({
      tabId: "tab-deep",
      groupId: "group-deep",
    });
  });

  it("includes a deep row's status badge in its accessible name", () => {
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-status"
        groupId="group-status"
        active={false}
      />,
    );

    fireEvent.change(searchInput(), { target: { value: "unavailable" } });

    expect(
      screen.getByRole("option", {
        name: "Category → Unavailable Leaf → Unavailable: Remote Box",
      }),
    ).not.toBeNull();
  });

  it("selecting a deep row that bears a sub-page drills into it", () => {
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-drill"
        groupId="group-drill"
        active={false}
      />,
    );
    fireEvent.change(searchInput(), { target: { value: "nested" } });

    fireEvent.click(screen.getByRole("option", { name: "Category → Nested" }));

    // Now inside the "Nested" sub-page: its leaf shows, Back is available.
    expect(
      screen.getByRole("option", { name: "Deep Create Leaf" }),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Back" })).not.toBeNull();
  });

  it("two empty panes keep independent sub-page state", () => {
    render(
      <>
        <PaneOpener
          epicId="epic-1"
          tabId="tab-a"
          groupId="group-a"
          active={false}
        />
        <PaneOpener
          epicId="epic-1"
          tabId="tab-b"
          groupId="group-b"
          active={false}
        />
      </>,
    );
    const panes = screen.getAllByTestId("pane-opener");
    const paneA = panes[0];
    const paneB = panes[1];

    // Drill into the category in pane A only.
    fireEvent.click(within(paneA).getByText("Category"));

    // Pane A shows the sub-page; pane B is untouched at its root.
    expect(within(paneA).getByText("Inner Leaf")).not.toBeNull();
    expect(within(paneB).queryByText("Inner Leaf")).toBeNull();
    expect(within(paneB).getByText("Category")).not.toBeNull();
  });

  it("renders a host badge only on a sub-page row that carries one", () => {
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-badge"
        groupId="group-badge"
        active={false}
      />,
    );
    fireEvent.click(screen.getByText("Category"));

    expect(screen.getByText("Badged Leaf")).not.toBeNull();
    expect(screen.getByText("Remote Box")).not.toBeNull();
    // The unbadged row's own container carries no badge text.
    const innerLeafRow = screen
      .getByText("Inner Leaf")
      .closest('[data-slot="command-item"]');
    expect(innerLeafRow?.textContent).not.toContain("Remote Box");
  });
});

describe("PaneOpener categorized root", () => {
  beforeEach(() => {
    spies.realRoot = true;
    spies.deletedArtifactsAvailable = true;
  });

  const ROOT_ORDER = [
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
      <PaneOpener epicId="epic-1" tabId={tabId} groupId={groupId} active />,
    );
  }

  function optionNames(): ReadonlyArray<string> {
    return screen
      .getAllByRole("option")
      .map((option) => option.textContent ?? "");
  }

  function selectedName(): string {
    const selected = screen
      .getAllByRole("option")
      .find((option) => option.getAttribute("data-selected") === "true");
    return selected?.textContent ?? "";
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

  /** A key on a focused button, as a browser delivers it: Enter clicks unless prevented. */
  function pressEnterOn(button: HTMLElement): void {
    const proceeds = fireEvent.keyDown(button, { key: "Enter" });
    if (proceeds) fireEvent.click(button);
  }

  function backButton(): HTMLElement {
    return screen.getByRole("button", { name: "Back" });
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

  it("selects Workers first; Enter opens it and selects its first row; the next row opens into the pane", async () => {
    renderRoot("tab-workers", "group-workers");
    await waitFor(() => {
      expect(selectedName()).toBe("Workers");
    });

    fireEvent.keyDown(searchInput(), { key: "Enter" });

    await waitFor(() => {
      expect(backButton()).not.toBeNull();
    });
    expect(searchInput().getAttribute("placeholder")).toBe("Workers");
    await waitFor(() => {
      expect(selectedName()).toBe("New agent (messages)");
    });
    await press("ArrowDown", "Delta worker");

    fireEvent.keyDown(searchInput(), { key: "Enter" });

    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledWith({
      tabId: "tab-workers",
      groupId: "group-workers",
    });
    expect(spies.newAgent).not.toHaveBeenCalled();
  });

  it("moves across and down the two columns, wrapping, in real two-column layout", async () => {
    const { container } = renderRoot("tab-arrows", "group-arrows");
    setColumnWidth(container, 900);
    await waitFor(() => {
      expect(selectedName()).toBe("Workers");
    });

    await press("ArrowRight", "Worker office");
    await press("ArrowDown", "Diff");
    await press("ArrowDown", "Deleted artifacts");
    await press("ArrowLeft", "Artifacts");
    await press("ArrowUp", "Files");
    await press("ArrowUp", "Workers");
    // Up from the first row of a column wraps to the last row of that column.
    await press("ArrowUp", "Text search");
    await press("ArrowDown", "Workers");
    // Left and right walk table order and wrap between the two ends.
    await press("ArrowLeft", "Mobile simulators");
    await press("ArrowRight", "Workers");
  });

  it("skips the missing recovery cell when moving down the right column", async () => {
    spies.deletedArtifactsAvailable = false;
    const { container } = renderRoot("tab-gap", "group-gap");
    setColumnWidth(container, 900);
    await waitFor(() => {
      expect(selectedName()).toBe("Workers");
    });

    await press("ArrowRight", "Worker office");
    await press("ArrowDown", "Diff");
    await press("ArrowDown", "Browser");
    await press("ArrowDown", "Mobile simulators");
    await press("ArrowDown", "Worker office");
  });

  it("moves one cell at a time in table order when the column is too narrow for two", async () => {
    const { container } = renderRoot("tab-narrow", "group-narrow");
    setColumnWidth(container, 280);
    await waitFor(() => {
      expect(selectedName()).toBe("Workers");
    });

    await press("ArrowDown", "Worker office");
    await press("ArrowDown", "Files");
    await press("ArrowUp", "Worker office");
    await press("ArrowUp", "Workers");
    await press("ArrowUp", "Mobile simulators");
  });

  it("advances to the next surviving option when the selected one disappears", async () => {
    const { container, rerender } = renderRoot("tab-gone", "group-gone");
    setColumnWidth(container, 900);
    await waitFor(() => {
      expect(selectedName()).toBe("Workers");
    });
    await press("ArrowRight", "Worker office");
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

  it("switches to one ranked list while typing, reaches deep rows, and restores the grid", async () => {
    const { container } = renderRoot("tab-search", "group-search");

    fireEvent.change(searchInput(), { target: { value: "workers" } });

    expect(layoutOf(container)).toBe("list");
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
      expect(selectedName()).toBe("Workers");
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
    fireEvent.click(screen.getByRole("option", { name: "Workers" }));
    fireEvent.change(searchInput(), { target: { value: "del" } });
    expect(screen.getByRole("option", { name: "Delta worker" })).not.toBeNull();

    fireEvent.click(backButton());

    await waitFor(() => {
      expect(layoutOf(container)).toBe("grid");
      expect(selectedName()).toBe("Workers");
    });
    expect((searchInput() as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: "Files" }));
    fireEvent.change(searchInput(), { target: { value: "fil" } });
    fireEvent.keyDown(searchInput(), { key: "Escape" });

    await waitFor(() => {
      expect(layoutOf(container)).toBe("grid");
      expect(selectedName()).toBe("Workers");
    });
    expect((searchInput() as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("does nothing on Escape at the root, searching or not", () => {
    const { container } = renderRoot("tab-esc", "group-esc");

    fireEvent.keyDown(searchInput(), { key: "Escape" });
    expect(layoutOf(container)).toBe("grid");

    fireEvent.change(searchInput(), { target: { value: "work" } });
    fireEvent.keyDown(searchInput(), { key: "Escape" });

    expect((searchInput() as HTMLInputElement).value).toBe("work");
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

    fireEvent.click(within(paneX).getByRole("option", { name: "Workers" }));
    fireEvent.change(within(paneY).getByRole("combobox"), {
      target: { value: "diff" },
    });

    expect(within(paneX).getByRole("button", { name: "Back" })).not.toBeNull();
    expect(
      within(paneX).getByRole("option", { name: "Delta worker" }),
    ).not.toBeNull();
    expect(
      (within(paneX).getByRole("combobox") as HTMLInputElement).value,
    ).toBe("");
    expect(within(paneY).queryByRole("button", { name: "Back" })).toBeNull();
    expect(
      (within(paneY).getByRole("combobox") as HTMLInputElement).value,
    ).toBe("diff");
  });

  describe("reachability", () => {
    it.each([
      ["Workers", "Delta worker"],
      ["Files", "Files leaf"],
      ["Diff", "Diff leaf"],
      ["Artifacts", "Artifacts leaf"],
      ["Terminals", "Terminals leaf"],
      ["Browser", "Browser leaf"],
      ["Text search", "Text search leaf"],
      ["Mobile simulators", "Mobile simulators leaf"],
    ])(
      "%s drills into its page and opens into the invoking pane",
      (title, leaf) => {
        renderRoot("tab-reach", "group-reach");

        fireEvent.click(screen.getByRole("option", { name: title }));

        expect(searchInput().getAttribute("placeholder")).toBe(title);
        expect(backButton()).not.toBeNull();
        fireEvent.click(screen.getByRole("option", { name: leaf }));
        expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
        expect(spies.openTileIntoTargetGroup).toHaveBeenCalledWith({
          tabId: "tab-reach",
          groupId: "group-reach",
        });
      },
    );

    it("Worker office opens the singleton office tile into the invoking pane", () => {
      renderRoot("tab-office", "group-office");

      fireEvent.click(screen.getByRole("option", { name: "Worker office" }));

      expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledWith(
        expect.objectContaining({
          tabId: "tab-office",
          groupId: "group-office",
          dedupe: true,
          ref: expect.objectContaining({
            name: "Worker office",
            epicId: "epic-1",
          }),
        }),
      );
    });

    it("Deleted artifacts opens the recovery tile on the task's host into the invoking pane", () => {
      renderRoot("tab-trash", "group-trash");

      fireEvent.click(
        screen.getByRole("option", { name: "Deleted artifacts" }),
      );

      expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledWith(
        expect.objectContaining({
          tabId: "tab-trash",
          groupId: "group-trash",
          dedupe: true,
          ref: expect.objectContaining({
            name: "Deleted artifacts",
            epicId: "epic-1",
          }),
        }),
      );
    });
  });

  describe("keyboard and focus repros", () => {
    it("Enter on the focused Back button returns to the root without running the selected row, and refocuses the search", async () => {
      renderRoot("tab-back-enter", "group-back-enter");
      fireEvent.click(screen.getByRole("option", { name: "Workers" }));
      await waitFor(() => {
        expect(selectedName()).toBe("New agent (messages)");
      });
      backButton().focus();

      pressEnterOn(backButton());

      expect(spies.newAgent).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
      expect(searchInput().getAttribute("placeholder")).toBe("Open into pane…");
      expect(document.activeElement).toBe(searchInput());
    });

    it("Escape on the focused Back button returns to the root with the search focused, not the body", () => {
      renderRoot("tab-back-esc", "group-back-esc");
      fireEvent.click(screen.getByRole("option", { name: "Workers" }));
      backButton().focus();

      fireEvent.keyDown(backButton(), { key: "Escape" });

      expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
      expect(searchInput().getAttribute("placeholder")).toBe("Open into pane…");
      expect(document.activeElement).toBe(searchInput());
    });

    it("keeps the search focused after clicking a category on a fine pointer, so typing filters at once", async () => {
      const user = userEvent.setup();
      renderRoot("tab-click-fine", "group-click-fine");

      await user.click(screen.getByRole("option", { name: "Workers" }));

      expect(searchInput().getAttribute("placeholder")).toBe("Workers");
      expect(document.activeElement).toBe(searchInput());
      await user.keyboard("del");
      expect(
        screen.queryByRole("option", { name: "New agent (messages)" }),
      ).toBeNull();
      expect(
        screen.getByRole("option", { name: "Delta worker" }),
      ).not.toBeNull();
    });

    it("does not focus the search after clicking a category on a coarse pointer", async () => {
      stubCoarsePointer(true);
      const user = userEvent.setup();
      renderRoot("tab-click-coarse", "group-click-coarse");

      await user.click(screen.getByRole("option", { name: "Workers" }));

      expect(searchInput().getAttribute("placeholder")).toBe("Workers");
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
      fireEvent.click(screen.getByRole("option", { name: "Workers" }));

      fireEvent.change(searchInput(), { target: { value: "zzzzqx" } });

      expect(screen.getByText("No matches")).not.toBeNull();
    });
  });
});

describe("the global palette stays unchanged", () => {
  const router: KeybindingRouter = {
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  };

  it("gives the standalone search input no unconditional placeholder color", () => {
    const { container } = render(
      <Command>
        <CommandInput placeholder="Search" />
      </Command>,
    );

    const input = container.querySelector('[data-slot="command-input"]');
    expect(input).not.toBeNull();
    expect((input?.getAttribute("class") ?? "").split(/\s+/)).not.toContain(
      "placeholder:text-muted-foreground",
    );
    expect((input?.getAttribute("class") ?? "").split(/\s+/)).toContain(
      "group-data-[variant=opener]/command:placeholder:text-muted-foreground",
    );
  });

  it("shows no No matches notice for a standalone sub-page whose search has no hits", () => {
    const subpage: CommandSubpage = {
      id: "global:theme",
      title: "Change theme",
      useItems: (): ReadonlyArray<CommandItem> => [
        {
          id: "global:theme:a",
          label: "Alpha theme",
          description: null,
          keywords: [],
          group: "open",
          scope: "actions",
          shortcut: null,
          actionId: null,
          subpage: null,
          run: () => undefined,
        },
      ],
    };
    render(
      <Command>
        <CommandInput
          value="zzzzqx"
          onValueChange={() => undefined}
          aria-label="Search commands"
        />
        <CommandList>
          <SubpageView
            subpage={subpage}
            ctx={{
              pathname: "/",
              router,
              activeTabId: "tab-1",
              activeEpicId: null,
              focusedComposerKind: null,
              targetGroupId: null,
            }}
            onSelect={() => undefined}
          />
        </CommandList>
      </Command>,
    );

    expect(screen.queryByText("No matches")).toBeNull();
  });
});
