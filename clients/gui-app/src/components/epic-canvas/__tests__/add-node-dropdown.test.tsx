import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AddNodeDropdown } from "@/components/epic-canvas/add-node-dropdown";
import { ARTIFACT_PANEL_EXCLUDED_TYPES } from "@/components/epic-canvas/add-node-options";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";

function renderHeaderMenu(edge: "left" | "right" | null): void {
  const menu = (
    <AddNodeDropdown
      open
      onOpenChange={() => undefined}
      menuPlacement="header"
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
  );
  render(
    edge === null ? (
      menu
    ) : (
      <ColumnEdgeContext.Provider value={edge}>
        {menu}
      </ColumnEdgeContext.Provider>
    ),
  );
}

describe("<AddNodeDropdown /> header placement", () => {
  afterEach(() => {
    cleanup();
  });

  it("opens a header add menu under its button, end-aligned, outside a column", async () => {
    renderHeaderMenu(null);

    const menu = await screen.findByRole("menu");
    expect(menu.getAttribute("data-side")).toBe("bottom");
    expect(menu.getAttribute("data-align")).toBe("end");
    expect(screen.getByTestId("header-add-chat")).toBeTruthy();
  });

  it("opens a header add menu beside a left sidebar column", async () => {
    renderHeaderMenu("left");

    const menu = await screen.findByRole("menu");
    expect(menu.getAttribute("data-side")).toBe("right");
    expect(menu.getAttribute("data-align")).toBe("start");
  });

  it("mirrors the header add menu's side off a right sidebar column", async () => {
    renderHeaderMenu("right");

    const menu = await screen.findByRole("menu");
    expect(menu.getAttribute("data-side")).toBe("left");
    expect(menu.getAttribute("data-align")).toBe("start");
    expect(screen.getByTestId("header-add-chat")).toBeTruthy();
  });

  it("lists artifact options with New spec first", async () => {
    render(
      <AddNodeDropdown
        open
        onOpenChange={() => undefined}
        menuPlacement="header"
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

    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "New spec",
      "New ticket",
      "New story",
      "New review",
      "New canvas",
    ]);
  });
});
