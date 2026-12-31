import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import { makeBotsDepthTileRef } from "@/stores/epics/canvas/tile-schema/bots-depth-tile";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import { BotsMore } from "../task-panel-bots-more";
import * as epicSelectors from "@/lib/epic-selectors";
import * as mobileViewport from "@/hooks/ui/use-mobile-viewport";

const mocks = vi.hoisted(() => ({
  openTile: vi.fn(),
  closeDrawer: vi.fn(),
  collapseWorkers: vi.fn(),
  openCount: 0,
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
vi.mock("../task-panel-drawer-context", () => ({
  useTaskPanelDrawerClose: () => mocks.closeDrawer,
}));
vi.mock("@/stores/task-bots/worker-pages", () => ({
  collapseWorkers: mocks.collapseWorkers,
  useWorkerPages: () => ({ open: mocks.openCount }),
}));

const EPIC_ID = "bots-more-epic";
const TAB_ID = "bots-more-tab";

function mount(
  showWorkers: boolean,
  size: "icon-sm" | "icon-sm-touch" | "icon-xs",
  shown: boolean,
) {
  return render(
    <TooltipProvider>
      <BotsMore
        epicId={EPIC_ID}
        tabId={TAB_ID}
        showWorkers={showWorkers}
        size={size}
        shown={shown}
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
});

describe("BotsMore", () => {
  it.each([
    { label: "Workers in 3D", node: makeBotsDepthTileRef(EPIC_ID) },
    { label: "Office", node: makeCommGraphTileRef(EPIC_ID) },
  ])("opens $label in the tab that owns the press", async ({ label, node }) => {
    mount(false, "icon-sm-touch", true);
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
      placement: null,
      modifiers: null,
    });
    expect(call[1]).toBe("user");
    expect(mocks.closeDrawer).toHaveBeenCalledOnce();
  });

  it("offers Collapse all only with Show workers and disables it when no row is open", async () => {
    mount(true, "icon-sm-touch", true);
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
    mount(true, "icon-sm", true);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More for bots" }));
    await user.click(screen.getByRole("menuitem", { name: "Collapse all" }));

    expect(mocks.collapseWorkers).toHaveBeenCalledWith(TAB_ID);
  });

  it.each([
    { size: "icon-sm" as const, className: "size-7" },
    { size: "icon-sm-touch" as const, className: "min-h-[44px]" },
    { size: "icon-xs" as const, className: "size-6" },
  ])("uses the requested $size footprint", ({ size, className }) => {
    mount(false, size, true);
    expect(
      screen.getByRole("button", { name: "More for bots" }).className,
    ).toContain(className);
  });

  it("keeps the hidden heading slot at its requested size until the task is shown", () => {
    mount(true, "icon-sm", false);
    const slot = document.querySelector('[data-slot="button"].invisible');
    expect(slot?.className).toContain("size-7");
    expect(screen.queryByRole("button", { name: "More for bots" })).toBeNull();
  });

  it("does not subscribe to task visibility or viewport while workers toggle", async () => {
    const shownSpy = vi.spyOn(epicSelectors, "useEpicShown");
    const viewportSpy = vi.spyOn(mobileViewport, "useIsMobileViewport");
    onTestFinished(() => {
      shownSpy.mockRestore();
      viewportSpy.mockRestore();
    });
    const result = mount(false, "icon-sm", true);
    const renderState = (showWorkers: boolean) => (
      <TooltipProvider>
        <BotsMore
          epicId={EPIC_ID}
          tabId={TAB_ID}
          showWorkers={showWorkers}
          size="icon-sm"
          shown
        />
      </TooltipProvider>
    );
    result.rerender(renderState(true));
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "More for bots" }));
    expect(screen.getByRole("menuitem", { name: "Collapse all" })).toBeTruthy();
    result.rerender(renderState(false));
    expect(shownSpy).not.toHaveBeenCalled();
    expect(viewportSpy).not.toHaveBeenCalled();
  });
});
