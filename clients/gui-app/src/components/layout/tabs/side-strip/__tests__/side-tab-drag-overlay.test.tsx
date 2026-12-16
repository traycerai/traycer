import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { HEADER_TAB_DND_TYPE } from "../../header-tab-dnd";
import { SideTabDragOverlay } from "../side-tab-drag-overlay";
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import { TAB_KINDS } from "@/stores/tabs/registry";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";

afterEach(() => cleanup());

const PAIR: HeaderStripItem = {
  kind: "split",
  id: "split:lost-empty",
  focusedSide: "left",
  left: {
    kind: "fillable",
    slot: {
      kind: "unavailable",
      previousRef: { kind: "epic", id: "lost" },
      label: "Lost chat",
    },
  },
  right: { kind: "fillable", slot: { kind: "empty" } },
};

describe("SideTabDragOverlay on a split pair with a half to fill", () => {
  it("draws the Plus only on the half that offers a view, as the strip's row does", () => {
    render(
      <SideTabDragOverlay
        item={PAIR}
        ghost={null}
        size={null}
        source={{
          kind: HEADER_TAB_DND_TYPE,
          stripItemId: PAIR.id,
          tabKind: "epic",
          tabId: "lost",
          index: 0,
        }}
        isActive={false}
      />,
    );

    const overlay = screen.getByTestId(`split-tab-group-overlay-${PAIR.id}`);
    const titleOf = (label: string): HTMLElement => {
      const title = within(overlay)
        .getAllByTestId("side-tab-title")
        .find((candidate) => candidate.textContent === label);
      if (title === undefined) throw new Error(`no title ${label}`);
      return title;
    };
    expect(titleOf("Lost chat").querySelector("svg")).toBeNull();
    expect(titleOf("Choose a view").querySelector("svg")).not.toBeNull();
  });
});

describe("SideTabDragOverlay on a lone row", () => {
  it("draws the colours the ghost captured as the row's bar, in order", () => {
    const tab = TAB_KINDS.history.build({
      id: "history",
      kind: "history",
      name: "History",
      lastPath: null,
    });
    const item: HeaderStripItem = { kind: "tab", id: "history", tab };
    render(
      <SideTabDragOverlay
        item={item}
        ghost={{
          appearance: { colors: ["#12ab34", "#ab3412"] },
          indicatorState: EMPTY_NOTIFICATION_INDICATOR_STATE,
        }}
        size={null}
        source={{
          kind: HEADER_TAB_DND_TYPE,
          stripItemId: item.id,
          tabKind: "history",
          tabId: "history",
          index: 0,
        }}
        isActive={false}
      />,
    );

    const bar = within(
      screen.getByTestId("header-tab-drag-overlay"),
    ).getByTestId("side-tab-accent");
    expect(
      Array.from(
        bar.querySelectorAll<HTMLElement>("[data-accent-piece]"),
        (piece) => piece.style.getPropertyValue("--side-tab-accent"),
      ),
    ).toEqual(["#12ab34", "#ab3412"]);
  });
});
