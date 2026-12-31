import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { HistoryButton } from "@/components/layout/header/history-button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { openHeldHistoryTab } from "@/stores/tabs/__tests__/system-tab-test-support";
import { useTabsStore } from "@/stores/tabs/store";

async function renderHistoryButton(initialPath: "/epics" | `/epics/${string}`) {
  const rootRoute = createRootRoute({
    component: () => (
      <TooltipProvider>
        <HistoryButton />
        <Outlet />
      </TooltipProvider>
    ),
  });
  const epicsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    component: () => <div data-testid="epics-list" />,
  });
  const epicDetailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId",
    component: () => <div data-testid="epic-detail" />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([epicsRoute, epicDetailRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });

  // Loaded first, so the button is there when the render returns: nothing to
  // poll for.
  await router.load();
  render(<RouterProvider router={router} />);
  return screen.getByTestId("history-button");
}

describe("<HistoryButton />", () => {
  afterEach(() => {
    cleanup();
    useTabsStore.getState().closeSystemTab("history");
  });

  it("shows as active on the /epics history route", async () => {
    const button = await renderHistoryButton("/epics");

    // The active state is the `muted` variant's own `aria-expanded` styling,
    // so the attribute is what carries it - the class is present either way.
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });

  it("does not show as active on an epic detail route", async () => {
    const button = await renderHistoryButton("/epics/epic-1");

    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it.each([
    ["/epics", "true"],
    ["/epics/epic-1", "false"],
  ] as const)(
    "uses pressed state for a held History tab at %s",
    async (path, pressed) => {
      openHeldHistoryTab();
      const button = await renderHistoryButton(path);

      expect(button.hasAttribute("aria-haspopup")).toBe(false);
      expect(button.hasAttribute("aria-expanded")).toBe(false);
      expect(button.getAttribute("aria-pressed")).toBe(pressed);
    },
  );

  it("shows the current History shortcut in its tooltip", async () => {
    const button = await renderHistoryButton("/epics");

    fireEvent.focus(button);

    expect((await screen.findByRole("tooltip")).textContent).toBe(
      `History (${formatChordForDisplay("mod+y")})`,
    );
  });
});
