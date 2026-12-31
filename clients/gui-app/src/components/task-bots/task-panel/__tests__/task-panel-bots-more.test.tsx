import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import { makeBotsDepthTileRef } from "@/stores/epics/canvas/tile-schema/bots-depth-tile";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import { BotsMore } from "../task-panel-bots-more";

const mocks = vi.hoisted(() => ({
  openTile: vi.fn(),
  closeDrawer: vi.fn(),
  collapseWorkers: vi.fn(),
  openCount: 0,
  phone: false,
  shown: true,
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));
vi.mock("@/components/layout/column-edge-context", () => ({
  useHeaderMenuPlacement: () => ({
    side: "bottom",
    align: "start",
    avoidCollisions: true,
  }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mocks.phone,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useEpicShown: () => mocks.shown,
}));
vi.mock("../task-panel-drawer-context", () => ({
  useTaskPanelDrawerClose: () => (mocks.phone ? mocks.closeDrawer : null),
}));
vi.mock("../worker-pages", () => ({
  collapseWorkers: mocks.collapseWorkers,
  useWorkerPages: () => ({ open: mocks.openCount }),
}));

const EPIC_ID = "bots-more-epic";
const TAB_ID = "bots-more-tab";

function mount(showWorkers: boolean, phone: boolean) {
  mocks.phone = phone;
  render(
    <TooltipProvider>
      <BotsMore
        epicId={EPIC_ID}
        tabId={TAB_ID}
        showWorkers={showWorkers}
        rail={!phone}
      />
    </TooltipProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.openTile.mockReset();
  mocks.closeDrawer.mockReset();
  mocks.collapseWorkers.mockReset();
  mocks.openCount = 0;
  mocks.phone = false;
  mocks.shown = true;
});

describe("BotsMore", () => {
  it.each([
    { label: "Workers in 3D", node: makeBotsDepthTileRef(EPIC_ID) },
    { label: "Office", node: makeCommGraphTileRef(EPIC_ID) },
  ])("opens $label in the tab that owns the press", async ({ label, node }) => {
    mount(false, true);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More for bots" }));
    expect(screen.queryByRole("menuitem", { name: "Collapse all" })).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: label }));

    const call = mocks.openTile.mock.calls[0];
    expect(call[0]).toMatchObject({
      node: {
        id: node.id,
        epicId: EPIC_ID,
        type: node.type,
      },
      target: { tabId: TAB_ID },
      gesture: "explicit",
      source: "direct_ui",
      dedupe: true,
    });
    expect(call[1]).toBe("user");
    expect(mocks.closeDrawer).toHaveBeenCalledOnce();
  });

  it("offers Collapse all only with Show workers and disables it when no row is open", async () => {
    mount(true, true);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More for bots" }));
    expect(screen.getByRole("menuitem", { name: "Collapse all" })).toBeTruthy();
    expect(
      screen
        .getByRole("menuitem", { name: "Collapse all" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(mocks.closeDrawer).not.toHaveBeenCalled();
  });

  it("runs Collapse all only when a stored row is open", async () => {
    mocks.openCount = 1;
    mount(true, false);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More for bots" }));
    await user.click(screen.getByRole("menuitem", { name: "Collapse all" }));

    expect(mocks.collapseWorkers).toHaveBeenCalledWith(TAB_ID);
  });

  it("does not render while the task is not shown", () => {
    mocks.shown = false;
    mount(true, false);

    expect(screen.queryByRole("button", { name: "More for bots" })).toBeNull();
  });
});
