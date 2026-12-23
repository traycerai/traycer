/**
 * SidebarRowMoreMenu's column-edge placement, against REAL Radix.
 *
 * The more menu now reads `useColumnOverlayPlacement("row")` so a row's
 * dropdown opens toward the canvas content rather than off the visible edge
 * when the sidebar sits on the right. This is the same wiring the sidebar's
 * header popovers use, applied to the row-level more menu, whose trigger
 * mounts its Radix root lazily on first use
 * (`use-sidebar-row-dropdown-mount.ts`).
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { SidebarRowMoreMenu } from "@/components/epic-canvas/sidebar/sidebar-row-more-menu";
import type { SidebarRowMenuEntry } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";

const ROW_ID = "row-a";

function entries(): ReadonlyArray<SidebarRowMenuEntry> {
  return [
    {
      kind: "item",
      id: "rename",
      label: "Rename",
      icon: null,
      disabled: false,
      disabledTooltip: null,
      variant: "default",
      testIds: { dropdown: "item-rename", context: "ctx-rename" },
      onSelect: () => undefined,
    },
  ];
}

function renderMoreMenu(
  edge: "left" | "right" | null,
  drawn: { readonly className: string; readonly size: "icon-xs" } | null,
): void {
  const trigger = (
    <SidebarRowMoreMenu
      nodeId={ROW_ID}
      label="Row actions"
      drawn={drawn}
      entries={entries()}
    />
  );
  render(
    edge === null ? (
      trigger
    ) : (
      <ColumnEdgeContext.Provider value={edge}>
        {trigger}
      </ColumnEdgeContext.Provider>
    ),
  );
}

function openMoreMenu(pointerType: "mouse" | "touch"): void {
  fireEvent.pointerDown(screen.getByTestId(`epic-sidebar-more-${ROW_ID}`), {
    button: 0,
    pointerType,
    isPrimary: true,
  });
}

describe("<SidebarRowMoreMenu /> placement (D7)", () => {
  afterEach(() => {
    cleanup();
  });

  for (const placement of [
    {
      name: "under a right sidebar",
      edge: "right" as const,
      side: "left",
      align: "start",
    },
    {
      name: "outside a column",
      edge: null,
      side: "bottom",
      align: "end",
    },
  ]) {
    it(`opens a drawn trigger ${placement.name}`, () => {
      renderMoreMenu(placement.edge, { className: "", size: "icon-xs" });
      const trigger = screen.getByTestId(`epic-sidebar-more-${ROW_ID}`);
      expect(trigger.querySelector("svg")).not.toBeNull();
      expect(trigger.hasAttribute("data-row-press-trigger")).toBe(false);

      openMoreMenu("mouse");

      const menu = screen.getByRole("menu");
      expect(menu.getAttribute("data-side")).toBe(placement.side);
      expect(menu.getAttribute("data-align")).toBe(placement.align);
    });

    it(`opens an undrawn trigger ${placement.name} on touch`, () => {
      renderMoreMenu(placement.edge, null);
      const trigger = screen.getByTestId(`epic-sidebar-more-${ROW_ID}`);
      expect(trigger.querySelector("svg")).toBeNull();
      expect(trigger.getAttribute("aria-label")).toBe("Row actions");
      expect(trigger.getAttribute("data-row-press-trigger")).toBe("ring");

      openMoreMenu("touch");

      expect(
        screen
          .getByTestId(`epic-sidebar-more-${ROW_ID}`)
          .getAttribute("data-row-press-trigger"),
      ).toBe("no-ring");
      const menu = screen.getByRole("menu");
      expect(menu.getAttribute("data-side")).toBe(placement.side);
      expect(menu.getAttribute("data-align")).toBe(placement.align);
    });
  }
});
