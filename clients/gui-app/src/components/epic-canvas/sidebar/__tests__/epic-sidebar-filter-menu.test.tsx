import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  ArtifactFilterMenu,
  ChatFilterMenu,
  type ViewMenuTriggerLook,
} from "../epic-sidebar-filter-menu";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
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

const LOOK: ViewMenuTriggerLook = {
  variant: "muted",
  size: "icon-sm",
  testId: "filter-trigger",
};

/** The Bots panel's filter, as its panel mounts it, with a stand-in for its workers items. */
function BotsFilter(props: {
  readonly canArchive: boolean;
  readonly workersCount: number;
}) {
  return (
    <ChatFilterMenu
      epicId={EPIC_ID}
      tabId={TAB_ID}
      canArchive={props.canArchive}
      panelId="bots"
      workersCount={props.workersCount}
      trigger={LOOK}
      side="bottom"
      align="end"
      avoidCollisions
      workersItems={
        <DropdownMenuCheckboxItem checked={false}>
          Show workers
        </DropdownMenuCheckboxItem>
      }
    />
  );
}

function openMenu(name: string): void {
  // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
  fireEvent.pointerDown(screen.getByRole("button", { name }), { button: 0 });
}

function radioLabels(): (string | null)[] {
  return screen.getAllByRole("menuitemradio").map((item) => item.textContent);
}

describe("<ChatFilterMenu /> in the Bots panel", () => {
  it("lists the workers items first, then Ordering, Show, Ownership", () => {
    render(<BotsFilter canArchive workersCount={0} />);
    openMenu("Filter bots");

    const entries = Array.from(
      screen
        .getByTestId("epic-sidebar-agent-view-menu")
        .querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]'),
      (item) => item.textContent,
    );
    expect(entries).toEqual([
      "Show workers",
      expect.stringMatching(/^Ordering/u),
      expect.stringMatching(/^Show/u),
      expect.stringMatching(/^Ownership/u),
    ]);
    expect(screen.getByTestId("epic-sidebar-agent-view-menu")).toBeTruthy();
  });

  it("counts the workers options and an ownership filter in the trigger's badge", () => {
    useLeftPanelStore.getState().setChatOwnership(EPIC_ID, "mine");
    render(<BotsFilter canArchive={false} workersCount={2} />);

    const trigger = screen.getByRole("button", {
      name: "Filter bots, 3 filters active",
    });
    expect(trigger.textContent).toBe("3");
    expect(trigger.getAttribute("data-testid")).toBe("filter-trigger");
  });

  it("offers the ownership axis: All / Mine / Others, and saves the choice", () => {
    render(<BotsFilter canArchive={false} workersCount={0} />);
    openMenu("Filter bots");
    fireEvent.click(screen.getByText("Ownership"));

    expect(radioLabels()).toEqual(["All", "Mine", "Others"]);

    const others = screen
      .getAllByRole("menuitemradio")
      .find((item) => item.textContent === "Others");
    if (others === undefined) throw new Error("no Others ownership option");
    fireEvent.click(others);

    expect(
      useLeftPanelStore.getState().chatFilterByEpicId[EPIC_ID].ownership,
    ).toBe("others");
  });

  it("offers the three archive options and saves the per-task choice", () => {
    render(<BotsFilter canArchive workersCount={0} />);
    openMenu("Filter bots");
    fireEvent.click(screen.getByText("Show", { selector: "span" }));

    expect(radioLabels()).toEqual([
      "Unarchived only",
      "Archived only",
      "All workers",
    ]);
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

  it("omits the archive options when the host lacks archive support", () => {
    render(<BotsFilter canArchive={false} workersCount={0} />);
    openMenu("Filter bots");

    expect(screen.queryByTestId("epic-sidebar-archive-visibility")).toBeNull();
    expect(screen.queryByText("Show", { selector: "span" })).toBeNull();
  });

  it("orders the workers by a field and a direction, saved per task", () => {
    render(<BotsFilter canArchive workersCount={0} />);
    openMenu("Filter bots");
    fireEvent.click(screen.getByText("Ordering"));

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));
    expect(useLeftPanelStore.getState().chatSortByEpicId[EPIC_ID]).toEqual({
      field: "name",
      direction: "desc",
    });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Ascending" }));
    expect(
      useLeftPanelStore.getState().chatSortByEpicId[EPIC_ID].direction,
    ).toBe("asc");
  });

  it("offers Reset view only once an option is set", () => {
    render(<BotsFilter canArchive workersCount={0} />);
    openMenu("Filter bots");

    expect(screen.queryByText("Reset view")).toBeNull();
  });

  it("resets the ordering, the archive options and the ownership from one action", () => {
    const store = useLeftPanelStore.getState();
    store.setChatOwnership(EPIC_ID, "mine");
    store.setChatArchiveVisibility(EPIC_ID, "all");
    store.setChatSortField(EPIC_ID, "name");
    render(<BotsFilter canArchive workersCount={0} />);

    fireEvent.pointerDown(screen.getByTestId("filter-trigger"), { button: 0 });
    fireEvent.click(screen.getByText("Reset view"));

    const next = useLeftPanelStore.getState();
    expect(next.chatFilterByEpicId[EPIC_ID]).toBeUndefined();
    expect(next.chatArchiveVisibilityByEpicId[EPIC_ID]).toBeUndefined();
    expect(next.chatSortByEpicId[EPIC_ID]).toBeUndefined();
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
    openMenu("Filter artifacts");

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
    openMenu("Filter artifacts");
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

    openMenu("Filter artifacts, 1 filter active, ordered by Name descending");
    fireEvent.click(screen.getByText("Reset view"));

    const next = useLeftPanelStore.getState();
    expect(next.artifactFilterByEpicId[EPIC_ID]).toBeUndefined();
    expect(next.artifactSortByEpicId[EPIC_ID]).toBeUndefined();
  });
});
