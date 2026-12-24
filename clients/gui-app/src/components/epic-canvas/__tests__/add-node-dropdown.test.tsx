import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AddNodeDropdown } from "@/components/epic-canvas/add-node-dropdown";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { ARTIFACT_PANEL_EXCLUDED_TYPES } from "@/components/epic-canvas/add-node-options";

describe("<AddNodeDropdown /> placement", () => {
  afterEach(() => {
    cleanup();
  });

  it.each(["left", "right"] as const)(
    "opens under its button, end-aligned, in a %s column",
    async (edge) => {
      render(
        <ColumnEdgeContext.Provider value={edge}>
          <AddNodeDropdown
            panelHeader={false}
            open
            onOpenChange={() => undefined}
            menuTestId="header-add-node-menu"
            itemTestId={(type) => `header-add-${type}`}
            onAdd={() => undefined}
            disabled={false}
            disabledTooltip={null}
            disabledTypes={undefined}
            excludeTypes={undefined}
            onCloseAutoFocus={undefined}
          >
            <button type="button">Add artifact</button>
          </AddNodeDropdown>
        </ColumnEdgeContext.Provider>,
      );

      const menu = await screen.findByRole("menu");
      expect(menu.getAttribute("data-side")).toBe("bottom");
      expect(menu.getAttribute("data-align")).toBe("end");
      expect(screen.getByTestId("header-add-chat")).toBeTruthy();
    },
  );

  it("lists creatable artifacts in the same order as the type filter", async () => {
    render(
      <AddNodeDropdown
        panelHeader={false}
        open
        onOpenChange={() => undefined}
        menuTestId="header-add-node-menu"
        itemTestId={(type) => `header-add-${type}`}
        onAdd={() => undefined}
        disabled={false}
        disabledTooltip={null}
        disabledTypes={undefined}
        excludeTypes={ARTIFACT_PANEL_EXCLUDED_TYPES}
        onCloseAutoFocus={undefined}
      >
        <button type="button">Add artifact</button>
      </AddNodeDropdown>,
    );
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "New spec",
      "New ticket",
      "New story",
      "New review",
      "New canvas",
    ]);
  });
});
