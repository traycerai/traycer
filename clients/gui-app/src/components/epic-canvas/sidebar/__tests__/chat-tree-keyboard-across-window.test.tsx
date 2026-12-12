import {
  MIDDLE_OFFSET_PX,
  ROOT_COUNT,
  cleanUpChatTreeWindow,
  focus,
  mountTree,
  must,
  resetChatTreeWindow,
  rowButton,
  tileNavigation,
} from "./chat-tree-window-test-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { RefObject } from "react";
import {
  panelHeaderSearchSurfaceKey,
  usePanelHeaderSearchStore,
} from "@/stores/epics/panel-header-search-store";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import {
  TAB_ID,
  mountedChatIds,
  mountedItems,
  rootChats,
} from "./chat-tree-test-support";

/**
 * Moving through the virtualised chat tree by keyboard. Only a window of the
 * rows is in the DOM: Tab, Shift+Tab, focus, rename, menus and selection all
 * have to work for the rows outside it as they did when every row was drawn.
 */

beforeEach(resetChatTreeWindow);
afterEach(cleanUpChatTreeWindow);

function itemByKey(rowKey: string): HTMLElement | null {
  return mountedItems().find((item) => item.dataset.rowKey === rowKey) ?? null;
}

function rowKeyOf(element: Element | null): string | null {
  return (
    element?.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey ?? null
  );
}

/** What Tab stops at inside a row, in DOM order. */
function tabStops(item: HTMLElement): HTMLElement[] {
  return Array.from(
    item.querySelectorAll<HTMLElement>("button, input, a[href], [tabindex]"),
  ).filter(
    (element) =>
      !element.hasAttribute("disabled") &&
      element.getAttribute("tabindex") !== "-1",
  );
}

function focusedElement(): HTMLElement {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement)) throw new Error("nothing is focused");
  return element;
}

function moreButton(chatId: string): HTMLElement {
  return screen.getByTestId(`epic-sidebar-more-${chatId}`);
}

function press(button: RefObject<HTMLButtonElement | null>): void {
  act(() => {
    must(button.current).click();
  });
}

describe("Tab and Shift+Tab across the window", () => {
  it("lands on the first row from above the tree, past the filter row, while the list is scrolled to the middle", async () => {
    const { beforeTree } = mountTree(rootChats(ROOT_COUNT));
    chatTreeLayout.scrollTo(MIDDLE_OFFSET_PX);
    expect(screen.queryByTestId("epic-sidebar-item-c1")).toBeNull();
    const user = userEvent.setup();
    focus(must(beforeTree.current));

    // The filter row sits above the tree: the bot picker, then the switch.
    await user.tab();
    expect(focusedElement()).toBe(screen.getByTestId("chat-tree-bot-picker"));
    await user.tab();
    expect(focusedElement()).toBe(screen.getByTestId("chat-tree-working"));
    await user.tab();

    expect(focusedElement()).toBe(rowButton("c0"));
  });

  it("lands on the last row's last control from below the tree while the list is scrolled to the middle", async () => {
    const { afterTree } = mountTree(rootChats(ROOT_COUNT));
    chatTreeLayout.scrollTo(MIDDLE_OFFSET_PX);
    expect(screen.queryByTestId("epic-sidebar-item-c58")).toBeNull();
    const user = userEvent.setup();
    focus(must(afterTree.current));

    await user.tab({ shift: true });

    const last = itemByKey(`local:c${ROOT_COUNT - 1}`);
    expect(focusedElement()).toBe(tabStops(must(last)).at(-1));
  });
});

describe("a focused row that scrolls out", () => {
  it("stays mounted and focused after the window moves far away", async () => {
    mountTree(rootChats(ROOT_COUNT));
    chatTreeLayout.scrollTo(MIDDLE_OFFSET_PX);
    const button = rowButton("c30");
    focus(button);
    // Focus also opens the row's hover card, whose hold would keep the row
    // without the focus pin. Escape closes it and leaves focus on the row.
    const card = (): Element | null =>
      document.querySelector('[data-slot="hover-card-content"]');
    expect(card(), "the focus opened the row's card").not.toBeNull();
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => {
      expect(card()).toBeNull();
    });

    chatTreeLayout.scrollTo(0);

    expect(mountedChatIds()).toContain("c30");
    expect(document.contains(button)).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it("is followed by Tab through its own controls and then to the next row", async () => {
    mountTree(rootChats(ROOT_COUNT));
    chatTreeLayout.scrollTo(MIDDLE_OFFSET_PX);
    const user = userEvent.setup();
    focus(rowButton("c30"));
    chatTreeLayout.scrollTo(0);
    const ownStops = tabStops(must(itemByKey("local:c30")));
    expect(ownStops.length).toBeGreaterThan(1);

    const visited: HTMLElement[] = [];
    for (let step = 1; step < ownStops.length; step += 1) {
      await user.tab();
      visited.push(focusedElement());
    }
    expect(visited).toEqual(ownStops.slice(1));

    await user.tab();

    expect(focusedElement()).toBe(rowButton("c31"));
  });

  it("is followed by Shift+Tab to the previous row's last control", async () => {
    mountTree(rootChats(ROOT_COUNT));
    chatTreeLayout.scrollTo(MIDDLE_OFFSET_PX);
    const user = userEvent.setup();
    focus(rowButton("c30"));
    chatTreeLayout.scrollTo(0);

    await user.tab({ shift: true });

    expect(focusedElement()).toBe(
      tabStops(must(itemByKey("local:c29"))).at(-1),
    );
  });
});

describe("selection mode across the window", () => {
  it("moves Tab from a focused checkbox to the next row's checkbox across the window edge", async () => {
    const { enterSelectionMode } = mountTree(rootChats(ROOT_COUNT));
    press(enterSelectionMode);
    const edge = mountedChatIds()
      .filter((id) => id !== "c59")
      .at(-1);
    expect(edge).toBe("c19");
    const user = userEvent.setup();
    focus(screen.getByTestId("epic-sidebar-select-c19"));

    await user.tab();

    expect(document.activeElement).toBe(
      screen.getByTestId("epic-sidebar-select-c20"),
    );
  });

  it("selects every selectable row, the unrendered ones included", () => {
    const { enterSelectionMode, selectEveryRow } = mountTree(
      rootChats(ROOT_COUNT),
    );
    press(enterSelectionMode);
    expect(mountedChatIds().length).toBeLessThan(ROOT_COUNT);

    press(selectEveryRow);

    expect(screen.getByTestId("selected-count").textContent).toBe(
      String(ROOT_COUNT),
    );
  });
});

describe("keyboard actions on rows reached across the window", () => {
  // No dnd sensors: dnd-kit's keyboard sensor takes Enter on a draggable row for
  // a drag, which is not what this checks.
  it("opens its tile when a row button reached by Tab across the window edge is activated", async () => {
    mountTree(rootChats(ROOT_COUNT));
    const user = userEvent.setup();
    focus(rowButton("c19"));
    for (
      let step = 0;
      step < 8 && rowKeyOf(document.activeElement) !== "local:c20";
      step += 1
    ) {
      await user.tab();
    }
    expect(focusedElement()).toBe(rowButton("c20"));

    await user.keyboard("{Enter}");

    expect(tileNavigation.openTile).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(tileNavigation.openTile.mock.calls[0])).toContain(
      "c20",
    );
  });

  it("opens the panel search seeded with a printable key typed on a row button", async () => {
    mountTree(rootChats(ROOT_COUNT));
    const user = userEvent.setup();
    focus(rowButton("c3"));

    await user.keyboard("x");

    const key = panelHeaderSearchSurfaceKey(TAB_ID, "chats");
    const search = usePanelHeaderSearchStore.getState();
    expect(search.openBySurfaceKey[key]).toBe(true);
    expect(search.queryBySurfaceKey[key]).toBe("x");
  });
});

describe("a row's own state survives the window moving", () => {
  it("returns focus to the row's more button on Escape after the window moved away", async () => {
    mountTree(rootChats(ROOT_COUNT));
    const user = userEvent.setup();
    focus(moreButton("c5"));
    await user.keyboard("{Enter}");
    await screen.findByTestId("epic-sidebar-rename-c5");

    chatTreeLayout.scrollTo(MIDDLE_OFFSET_PX + 400);
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByTestId("epic-sidebar-rename-c5")).toBeNull();
    });
    expect(mountedChatIds()).toContain("c5");
    expect(document.activeElement).toBe(moreButton("c5"));
  });
});
