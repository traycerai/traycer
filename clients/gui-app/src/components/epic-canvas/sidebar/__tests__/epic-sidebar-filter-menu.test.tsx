import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  ArtifactFilterMenu,
  ChatFilterMenu,
} from "../epic-sidebar-filter-menu";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";

afterEach(() => {
  cleanup();
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  usePanelHeaderMenuStore.setState(
    usePanelHeaderMenuStore.getInitialState(),
    true,
  );
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 1024,
  });
});

/**
 * Direct coverage of the REAL Agents filter menu.
 *
 * The sidebar integration test mocks this component out with a stub, so every
 * string the rename introduced here - the trigger name, the interface axis
 * options, the group label - was unasserted. A regression in exactly those
 * strings would have gone undetected.
 */
describe("<ChatFilterMenu />", () => {
  function open(canArchive: boolean): void {
    render(
      <ChatFilterMenu
        epicId={EPIC_ID}
        tabId={TAB_ID}
        canArchive={canArchive}
      />,
    );
    // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Filter workers" }),
      { button: 0 },
    );
  }

  it("names the trigger for Agents, not chats", () => {
    render(
      <ChatFilterMenu epicId={EPIC_ID} tabId={TAB_ID} canArchive={false} />,
    );
    expect(screen.getByRole("button", { name: "Filter workers" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Filter chats" })).toBeNull();
  });

  it("offers the ownership axis: All / Mine / Others", () => {
    open(false);
    fireEvent.click(screen.getByText("Ownership"));

    expect(
      screen.getAllByRole("menuitemradio").map((item) => item.textContent),
    ).toEqual(expect.arrayContaining(["All", "Mine", "Others"]));

    const others = screen
      .getAllByRole("menuitemradio")
      .find((item) => item.textContent === "Others");
    if (others === undefined) throw new Error("no Others ownership option");
    fireEvent.click(others);

    expect(
      useLeftPanelStore.getState().chatFilterByEpicId[EPIC_ID].ownership,
    ).toBe("others");
  });

  // The view menu no longer expands a collapsed section before opening
  // (deleted with L-157). The per-member collapse that returned for stacked
  // panels (L-166) keeps a collapsed member's header, menu included, so the
  // menu opens without expanding it.
  it("keeps the view menu open across a remount of its header", () => {
    const { rerender } = render(
      <ChatFilterMenu
        key="first"
        epicId={EPIC_ID}
        tabId={TAB_ID}
        canArchive={false}
      />,
    );

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Filter workers" }),
      { button: 0 },
    );
    rerender(
      <ChatFilterMenu
        key="second"
        epicId={EPIC_ID}
        tabId={TAB_ID}
        canArchive={false}
      />,
    );

    expect(screen.getByTestId("epic-sidebar-agent-view-menu")).toBeTruthy();
  });

  it("drills into details with Back when two menu columns do not fit", () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 400,
    });
    open(false);

    const ownershipRow = screen
      .getByText("Ownership")
      .closest('[role="menuitem"]');
    expect(ownershipRow?.className).toContain(
      "grid-cols-[minmax(0,1fr)_auto_1rem]",
    );
    expect(
      ownershipRow?.querySelector("span:nth-child(2)")?.className,
    ).toContain("text-right");

    fireEvent.click(screen.getByText("Ownership"));

    expect(screen.getByText("Back")).toBeTruthy();
    expect(screen.getByText("Ownership")).toBeTruthy();
    expect(
      screen.getAllByRole("menuitemradio").map((item) => item.textContent),
    ).toEqual(expect.arrayContaining(["All", "Mine", "Others"]));
  });

  it("labels the group as the ownership axis", () => {
    open(false);
    expect(screen.getByText("Ownership")).toBeTruthy();
    expect(screen.queryByText("Show")).toBeNull();
  });

  it("counts an ownership filter", () => {
    const store = useLeftPanelStore.getState();
    store.setChatOwnership(EPIC_ID, "mine");

    render(
      <ChatFilterMenu epicId={EPIC_ID} tabId={TAB_ID} canArchive={false} />,
    );

    expect(
      screen.getByRole("button", {
        name: "Filter workers, 1 filter active",
      }).textContent,
    ).toBe("1");
  });

  it("omits archive visibility when the host lacks archive support (B4)", () => {
    open(false);
    expect(screen.queryByTestId("epic-sidebar-archive-visibility")).toBeNull();
    expect(screen.queryByText("Show")).toBeNull();
  });

  it("offers every archive visibility and persists the per-epic selection", () => {
    open(true);
    fireEvent.click(screen.getByText("Show"));

    expect(
      screen.getAllByRole("menuitemradio").map((item) => item.textContent),
    ).toEqual(
      expect.arrayContaining([
        "Unarchived only",
        "Archived only",
        "All workers",
      ]),
    );
    expect(
      screen
        .getByTestId("epic-sidebar-archive-visibility-unarchived")
        .getAttribute("data-state"),
    ).toBe("checked");

    fireEvent.click(
      screen.getByTestId("epic-sidebar-archive-visibility-archived"),
    );
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBe("archived");

    fireEvent.click(screen.getByTestId("epic-sidebar-archive-visibility-all"));
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBe("all");

    fireEvent.click(
      screen.getByTestId("epic-sidebar-archive-visibility-unarchived"),
    );
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBeUndefined();
  });
});

describe("<ArtifactFilterMenu />", () => {
  function renderMenu(): void {
    render(
      <ArtifactFilterMenu
        epicId={EPIC_ID}
        tabId={TAB_ID}
        onMarkAllRead={() => undefined}
        markAllReadDisabled={false}
      />,
    );
  }

  it("summarizes active clauses on its persistent trigger", () => {
    const store = useLeftPanelStore.getState();
    store.toggleArtifactStatus(EPIC_ID, 0);
    store.toggleArtifactKind(EPIC_ID, "spec");
    store.setArtifactRead(EPIC_ID, "unread");

    renderMenu();

    const trigger = screen.getByRole("button", {
      name: "Filter artifacts, 3 filters active",
    });
    expect(trigger.className).not.toContain("bg-accent/70");
    expect(trigger.textContent).toBe("3");
  });

  it("keeps the filter axes in the root and opens each detail to the right", () => {
    renderMenu();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Filter artifacts" }),
      { button: 0 },
    );

    expect(screen.getByText("Ordering")).toBeTruthy();
    expect(screen.getByText("Status")).toBeTruthy();
    expect(screen.getByText("Type")).toBeTruthy();
    expect(screen.getByText("Read state")).toBeTruthy();
    expect(screen.queryByText("Collapse all")).toBeNull();

    const orderingRow = screen
      .getByText("Ordering")
      .closest('[role="menuitem"]');
    expect(orderingRow?.className).toContain(
      "grid-cols-[minmax(0,1fr)_auto_1rem]",
    );
    expect(screen.getByText("Last updated ↓").className).toContain(
      "text-right",
    );
    expect(orderingRow?.className).toContain(
      "[&>svg:last-child]:justify-self-end",
    );

    fireEvent.click(screen.getByText("Status"));
    const statusItems = screen
      .getAllByRole("menuitemcheckbox")
      .map((item) => item.textContent);
    expect(statusItems).toEqual(
      expect.arrayContaining(["Todo", "In Progress", "Done"]),
    );
  });

  // HTML, Canvas and File are not in the create menu (they need a source file),
  // but they share the same per-kind icons the artifact rows draw.
  it("uses the artifact icon language in the Type filter detail", () => {
    renderMenu();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Filter artifacts" }),
      { button: 0 },
    );
    fireEvent.click(screen.getByText("Type"));

    const typeItems = screen.getAllByRole("menuitemcheckbox");
    expect(typeItems.map((item) => item.textContent)).toEqual([
      "Spec",
      "Ticket",
      "Story",
      "Review",
      "HTML",
      "Canvas",
      "File",
    ]);
    expect(typeItems.every((item) => item.querySelector("svg") !== null)).toBe(
      true,
    );
  });

  it("resets filters, ordering, and visibility state from one action", () => {
    const store = useLeftPanelStore.getState();
    store.toggleArtifactStatus(EPIC_ID, 2);
    store.setArtifactSortField(EPIC_ID, "name");
    renderMenu();

    fireEvent.pointerDown(
      screen.getByRole("button", {
        name: "Filter artifacts, 1 filter active, ordered by Name descending",
      }),
      { button: 0 },
    );
    fireEvent.click(screen.getByText("Reset view"));

    const next = useLeftPanelStore.getState();
    expect(next.artifactFilterByEpicId[EPIC_ID]).toBeUndefined();
    expect(next.artifactSortByEpicId[EPIC_ID]).toBeUndefined();
  });
});
