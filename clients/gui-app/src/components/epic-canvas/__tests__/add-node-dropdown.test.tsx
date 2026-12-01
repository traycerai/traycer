import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AddNodeDropdown } from "@/components/epic-canvas/add-node-dropdown";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";

function renderHeaderMenu(edge: "right" | null): void {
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

  it("opens a header add menu on the configured right side", async () => {
    renderHeaderMenu(null);

    const menu = await screen.findByRole("menu");
    expect(menu.getAttribute("data-side")).toBe("right");
    expect(screen.getByTestId("header-add-chat")).toBeTruthy();
  });

  it("mirrors the header add menu's side off a right sidebar column", async () => {
    renderHeaderMenu("right");

    const menu = await screen.findByRole("menu");
    expect(menu.getAttribute("data-side")).toBe("left");
    expect(menu.getAttribute("data-align")).toBe("start");
    expect(screen.getByTestId("header-add-chat")).toBeTruthy();
  });
});
