import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";

import { ArtifactFilterMenu } from "../epic-sidebar-filter-menu";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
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
});

describe("<ArtifactFilterMenu />", () => {
  function renderMenu(): void {
    render(
      <ArtifactFilterMenu
        epicId={EPIC_ID}
        tabId={TAB_ID}
        onMarkAllRead={null}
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
    expect(screen.queryByText("Mark all as read")).toBeNull();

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
      expect.arrayContaining(["Todo", "In progress", "Done"]),
    );
  });

  it("keeps Mark all as read on a phone, off while nothing is unread", () => {
    setPhoneLayoutOnly(true);
    onTestFinished(() => setPhoneLayoutOnly(false));
    renderMenu();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Filter artifacts" }),
      { button: 0 },
    );

    expect(
      screen.getByRole("menuitem", {
        name: "Mark all as read",
        description: "Nothing unread",
      }),
    ).toBeTruthy();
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
      "All",
      "Spec",
      "Ticket",
      "Story",
      "Review",
      "HTML",
      "Canvas",
      "File",
    ]);
    expect(
      typeItems.slice(1).every((item) => item.querySelector("svg") !== null),
    ).toBe(true);
  });

  it("clears only the chosen facet when All is selected", () => {
    const store = useLeftPanelStore.getState();
    store.toggleArtifactStatus(EPIC_ID, 0);
    store.toggleArtifactStatus(EPIC_ID, 2);
    store.toggleArtifactKind(EPIC_ID, "spec");
    store.setArtifactRead(EPIC_ID, "unread");
    renderMenu();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: /Filter artifacts/ }),
      { button: 0 },
    );
    fireEvent.click(screen.getByText("Status"));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "All" }));
    const filter = useLeftPanelStore.getState().artifactFilterByEpicId[EPIC_ID];
    expect(filter.statuses).toEqual([]);
    expect(filter.kinds).toEqual(["spec"]);
    expect(filter.read).toBe("unread");
  });

  it("clears all selected types without changing the status facet", () => {
    const store = useLeftPanelStore.getState();
    store.toggleArtifactStatus(EPIC_ID, 0);
    store.toggleArtifactKind(EPIC_ID, "spec");
    store.toggleArtifactKind(EPIC_ID, "ticket");
    renderMenu();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: /Filter artifacts/ }),
      { button: 0 },
    );
    fireEvent.click(screen.getByText("Type"));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "All" }));
    const filter = useLeftPanelStore.getState().artifactFilterByEpicId[EPIC_ID];
    expect(filter.kinds).toEqual([]);
    expect(filter.statuses).toEqual([0]);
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
