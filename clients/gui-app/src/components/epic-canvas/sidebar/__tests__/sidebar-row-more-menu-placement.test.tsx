/**
 * A desktop row's more menu opens toward the content; touch stays in the
 * drawer. The trigger mounts its Radix root lazily on
 * first use (`use-sidebar-row-dropdown-mount.ts`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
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
  edge: "left" | "right",
  drawn: { readonly className: string; readonly size: "icon-xs" } | null,
): void {
  render(
    <ColumnEdgeContext.Provider value={edge}>
      <div data-epic-sidebar-panel data-testid="panel">
        <SidebarRowMoreMenu
          nodeId={ROW_ID}
          label="Row actions"
          drawn={drawn}
          entries={entries()}
        />
      </div>
    </ColumnEdgeContext.Provider>,
  );
  vi.spyOn(
    screen.getByTestId("panel"),
    "getBoundingClientRect",
  ).mockReturnValue(
    DOMRect.fromRect({ x: 300, y: 0, width: 280, height: 600 }),
  );
}

function openMoreMenu(pointerType: "mouse" | "touch"): void {
  fireEvent.pointerDown(screen.getByTestId(`epic-sidebar-more-${ROW_ID}`), {
    button: 0,
    pointerType,
    isPrimary: true,
  });
}

describe("<SidebarRowMoreMenu /> placement", () => {
  afterEach(() => {
    cleanup();
  });

  for (const placement of [
    {
      name: "in a right sidebar",
      edge: "right" as const,
    },
    {
      name: "in a left sidebar",
      edge: "left" as const,
    },
  ]) {
    it(`opens a drawn trigger ${placement.name}`, () => {
      renderMoreMenu(placement.edge, { className: "", size: "icon-xs" });
      const trigger = screen.getByTestId(`epic-sidebar-more-${ROW_ID}`);
      expect(trigger.querySelector("svg")).not.toBeNull();
      expect(trigger.hasAttribute("data-row-press-trigger")).toBe(false);

      openMoreMenu("mouse");

      const menu = screen.getByRole("menu");
      expect(menu.getAttribute("data-side")).toBe(
        placement.edge === "left" ? "right" : "left",
      );
      expect(menu.getAttribute("data-align")).toBe("start");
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
      expect(menu.getAttribute("data-side")).toBe("bottom");
      expect(menu.getAttribute("data-align")).toBe("end");
    });
  }
});
