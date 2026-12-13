import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";

const tileNavigationMocks = vi.hoisted(() => ({
  openTile: vi.fn(),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigationMocks,
}));

import { CommGraphOpenMenuItem } from "@/components/epic-canvas/comm-graph/comm-graph-open-button";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

const EPIC_ID = "epic-open-button";

afterEach(() => {
  cleanup();
  tileNavigationMocks.openTile.mockClear();
});

describe("CommGraphOpenMenuItem", () => {
  it("opens the epic's graph tile from the compact overflow menu", () => {
    render(
      <DropdownMenu open>
        <DropdownMenuContent>
          <CommGraphOpenMenuItem epicId={EPIC_ID} disabled={false} />
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    fireEvent.click(screen.getByRole("menuitem", { name: "Worker office" }));

    expect(tileNavigationMocks.openTile).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { epicId: EPIC_ID },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        dedupe: true,
        node: expect.objectContaining({
          id: makeCommGraphTileRef(EPIC_ID).id,
          type: "comm-graph",
          epicId: EPIC_ID,
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
  });
});
