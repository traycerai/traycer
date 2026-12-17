import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ArtifactSortMenu } from "../epic-sidebar-sort-menu";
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

describe("<ArtifactSortMenu />", () => {
  function renderMenu(): void {
    render(<ArtifactSortMenu epicId={EPIC_ID} tabId={TAB_ID} />);
  }

  it("offers ordering controls without Status or Type facets", () => {
    renderMenu();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort artifacts" }),
      { button: 0 },
    );

    expect(screen.queryByRole("menuitem", { name: "Status" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Type" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Reset view" })).toBeNull();

    fireEvent.click(screen.getByText("Ordering"));
    expect(
      screen.getAllByRole("menuitemradio").map((item) => item.textContent),
    ).toEqual([
      "Last updated",
      "Date created",
      "Name",
      "Descending",
      "Ascending",
    ]);
  });

  it("restores the default sort from Reset view", () => {
    const store = useLeftPanelStore.getState();
    store.setArtifactSortField(EPIC_ID, "name");
    renderMenu();

    fireEvent.pointerDown(
      screen.getByRole("button", {
        name: "Sort artifacts, ordered by Name descending",
      }),
      { button: 0 },
    );
    fireEvent.click(screen.getByText("Reset view"));

    const next = useLeftPanelStore.getState();
    expect(next.artifactSortByEpicId[EPIC_ID]).toBeUndefined();
  });
});
