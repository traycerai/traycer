import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ArtifactSortMenu } from "../epic-sidebar-sort-menu";
import {
  useArtifactTypeFilter,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";

const EPIC_ID = "epic-1";
const OTHER_EPIC_ID = "epic-2";
const TAB_ID = "tab-1";

const DESKTOP_WIDTH = window.innerWidth;
// Narrower than the menu's two-column threshold, so Ordering and Type open as
// a drill-in page of the menu instead of a side submenu.
const DRILL_IN_WIDTH = 400;

beforeEach(() => {
  window.innerWidth = DESKTOP_WIDTH;
});

afterEach(() => {
  cleanup();
  window.innerWidth = DESKTOP_WIDTH;
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  usePanelHeaderMenuStore.setState(
    usePanelHeaderMenuStore.getInitialState(),
    true,
  );
  usePanelHeaderSearchStore.setState(
    usePanelHeaderSearchStore.getInitialState(),
    true,
  );
});

describe("<ArtifactSortMenu />", () => {
  function renderMenu(epicId: string): void {
    render(<ArtifactSortMenu epicId={epicId} tabId={TAB_ID} />);
  }

  function openMenu(name: string | RegExp): void {
    fireEvent.pointerDown(screen.getByRole("button", { name }), { button: 0 });
  }

  /** Opens the menu as the phone-width drill-in one and enters Type. */
  function openTypePage(name: string): void {
    window.innerWidth = DRILL_IN_WIDTH;
    openMenu(name);
    fireEvent.click(screen.getByRole("menuitem", { name: /^Type/ }));
  }

  function typeItem(label: string): HTMLElement {
    return screen.getByRole("menuitemcheckbox", { name: label });
  }

  function storedKinds(epicId: string): readonly string[] {
    const { result } = renderHook(() => useArtifactTypeFilter(epicId));
    return result.current;
  }

  it("offers ordering controls and a Type entry under Filters, with no Status", () => {
    renderMenu(EPIC_ID);
    openMenu("Filter artifacts");

    expect(screen.queryByRole("menuitem", { name: "Status" })).toBeNull();
    expect(screen.getByText("Filters")).toBeDefined();
    expect(screen.getByText("Type")).toBeDefined();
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
    renderMenu(EPIC_ID);

    openMenu("Filter artifacts, ordered by Name descending");
    fireEvent.click(screen.getByText("Reset view"));

    const next = useLeftPanelStore.getState();
    expect(next.artifactSortByEpicId[EPIC_ID]).toBeUndefined();
  });

  describe("Type", () => {
    it("drills in to the kinds and back to the menu", () => {
      renderMenu(EPIC_ID);
      openTypePage("Filter artifacts");

      expect(
        screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent),
      ).toEqual([
        "Spec",
        "Ticket",
        "Story",
        "Review",
        "HTML",
        "Canvas",
        "File",
      ]);
      expect(
        screen
          .getAllByRole("menuitemcheckbox")
          .map((item) => item.getAttribute("aria-checked")),
      ).toEqual(Array.from({ length: 7 }, () => "false"));
      expect(screen.queryByText("Ordering")).toBeNull();

      fireEvent.click(screen.getByRole("menuitem", { name: /^Back\s*Type$/ }));

      expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
      expect(screen.getByText("Ordering")).toBeDefined();
      expect(screen.getByRole("menuitem", { name: /^Type/ })).toBeDefined();
    });

    it("toggles kinds without closing the menu", () => {
      renderMenu(EPIC_ID);
      openTypePage("Filter artifacts");

      fireEvent.click(typeItem("Ticket"));
      fireEvent.click(typeItem("Spec"));

      expect(screen.getByRole("menu")).toBeDefined();
      expect(typeItem("Ticket").getAttribute("aria-checked")).toBe("true");
      expect(typeItem("Spec").getAttribute("aria-checked")).toBe("true");
      expect(typeItem("Story").getAttribute("aria-checked")).toBe("false");

      fireEvent.click(typeItem("Ticket"));

      expect(screen.getByRole("menu")).toBeDefined();
      expect(typeItem("Ticket").getAttribute("aria-checked")).toBe("false");
      expect(storedKinds(EPIC_ID)).toEqual(["spec"]);
    });

    it("keeps the selection sorted ascending and without duplicates", () => {
      const store = useLeftPanelStore.getState();
      store.toggleArtifactKind(EPIC_ID, "ticket");
      store.toggleArtifactKind(EPIC_ID, "canvas");
      store.toggleArtifactKind(EPIC_ID, "spec");
      store.toggleArtifactKind(EPIC_ID, "file");
      store.toggleArtifactKind(EPIC_ID, "file");

      expect(storedKinds(EPIC_ID)).toEqual(["canvas", "spec", "ticket"]);
    });

    it("clears to the empty selection, which means every type", () => {
      const store = useLeftPanelStore.getState();
      store.toggleArtifactKind(EPIC_ID, "spec");
      store.clearArtifactTypeFilter(EPIC_ID);

      expect(storedKinds(EPIC_ID)).toEqual([]);
    });

    it("keeps each epic's selection to itself", () => {
      useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "ticket");
      renderMenu(OTHER_EPIC_ID);

      expect(storedKinds(OTHER_EPIC_ID)).toEqual([]);
      expect(
        screen.getByRole("button", { name: "Filter artifacts" }),
      ).toBeDefined();
      cleanup();

      renderMenu(EPIC_ID);
      expect(
        screen.getByRole("button", {
          name: "Filter artifacts, 1 filter active",
        }),
      ).toBeDefined();
    });
  });

  describe("trigger", () => {
    it("is named for the view menu, with no count and no badge by default", () => {
      renderMenu(EPIC_ID);

      const trigger = screen.getByRole("button", { name: "Filter artifacts" });
      expect(trigger.textContent).toBe("");
    });

    it("announces a custom ordering, with no badge", () => {
      useLeftPanelStore.getState().setArtifactSortField(EPIC_ID, "name");
      renderMenu(EPIC_ID);

      const descending = screen.getByRole("button", {
        name: "Filter artifacts, ordered by Name descending",
      });
      expect(descending.textContent).toBe("");

      act(() => {
        useLeftPanelStore.getState().toggleArtifactSortDirection(EPIC_ID);
      });
      expect(
        screen.getByRole("button", {
          name: "Filter artifacts, ordered by Name ascending",
        }),
      ).toBeDefined();
    });

    it("counts the selected types in its badge and name", () => {
      renderMenu(EPIC_ID);
      expect(
        screen.getByRole("button", { name: "Filter artifacts" }),
      ).toBeDefined();

      act(() => {
        useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "ticket");
      });
      const one = screen.getByRole("button", {
        name: "Filter artifacts, 1 filter active",
      });
      expect(one.textContent).toBe("1");

      act(() => {
        useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "spec");
      });
      const two = screen.getByRole("button", {
        name: "Filter artifacts, 2 filters active",
      });
      expect(two.textContent).toBe("2");
    });
  });

  it("restores the sort and the types together from Reset view", () => {
    const store = useLeftPanelStore.getState();
    store.setArtifactSortField(EPIC_ID, "name");
    store.toggleArtifactKind(EPIC_ID, "ticket");
    renderMenu(EPIC_ID);

    openMenu(/^Filter artifacts/);
    fireEvent.click(screen.getByText("Reset view"));

    const next = useLeftPanelStore.getState();
    expect(next.artifactSortByEpicId[EPIC_ID]).toBeUndefined();
    expect(next.artifactKindsByEpicId[EPIC_ID]).toBeUndefined();
    expect(storedKinds(EPIC_ID)).toEqual([]);
  });

  it("offers Reset view for a type selection alone, and leaves the sort as it was", () => {
    useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "story");
    renderMenu(EPIC_ID);

    openMenu("Filter artifacts, 1 filter active");
    fireEvent.click(screen.getByText("Reset view"));

    expect(storedKinds(EPIC_ID)).toEqual([]);
    expect(
      useLeftPanelStore.getState().artifactSortByEpicId[EPIC_ID],
    ).toBeUndefined();
  });

  describe("Ordering while the results have an order of their own", () => {
    function orderingItem(): HTMLElement {
      return screen.getByRole("menuitem", { name: /^Ordering/ });
    }

    function expectOrderingDisabled(shortcut: string): void {
      const item = orderingItem();
      expect(item.getAttribute("aria-disabled")).toBe("true");
      expect(item.textContent).toContain(shortcut);
      fireEvent.click(item);
      expect(screen.queryAllByRole("menuitemradio")).toEqual([]);
    }

    it("shows Ordering disabled with Results order while types are chosen, and keeps Type usable", () => {
      useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "ticket");
      renderMenu(EPIC_ID);
      openMenu("Filter artifacts, 1 filter active");

      expectOrderingDisabled("Results order");
      expect(screen.getByRole("menuitem", { name: /^Type/ })).toBeDefined();
      expect(
        screen
          .getByRole("menuitem", { name: /^Type/ })
          .getAttribute("aria-disabled"),
      ).not.toBe("true");
    });

    it("shows Ordering disabled with Relevance while text is typed, over Results order", () => {
      useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "ticket");
      usePanelHeaderSearchStore
        .getState()
        .openSearch(TAB_ID, "artifacts", "cart");
      renderMenu(EPIC_ID);
      openMenu("Filter artifacts, 1 filter active");

      expectOrderingDisabled("Relevance");
    });

    it("names the trigger without a custom ordering while an order is fixed, and offers Ordering again afterwards", () => {
      useLeftPanelStore.getState().setArtifactSortField(EPIC_ID, "name");
      usePanelHeaderSearchStore
        .getState()
        .openSearch(TAB_ID, "artifacts", "cart");
      renderMenu(EPIC_ID);

      expect(
        screen.getByRole("button", { name: "Filter artifacts" }),
      ).toBeDefined();
      openMenu("Filter artifacts");
      expectOrderingDisabled("Relevance");

      act(() => {
        usePanelHeaderSearchStore.getState().closeSearch(TAB_ID, "artifacts");
      });
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      expect(
        screen.getByRole("button", {
          name: "Filter artifacts, ordered by Name descending",
        }),
      ).toBeDefined();
    });
  });

  it("keeps a search open, with its query, when a type is chosen", () => {
    usePanelHeaderSearchStore
      .getState()
      .openSearch(TAB_ID, "artifacts", "cart");
    renderMenu(EPIC_ID);
    openTypePage("Filter artifacts");

    fireEvent.click(typeItem("Ticket"));

    const search = usePanelHeaderSearchStore.getState();
    const [open] = Object.values(search.openBySurfaceKey);
    const [query] = Object.values(search.queryBySurfaceKey);
    expect(open).toBe(true);
    expect(query).toBe("cart");
    expect(storedKinds(EPIC_ID)).toEqual(["ticket"]);
  });
});
