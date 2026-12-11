/**
 * A Phase tab's migration screen on Traycer cloud with no computer serving.
 * The failure comes from the real mutation through the real runtime, whose
 * dispatch refuses a computer-only call `E_COMPUTER_NEEDED`: the screen then
 * offers a computer rather than a red refusal and a re-attempt that cannot work.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { PhaseMigrationControllerHost } from "@/components/epic-tabs/phase-migration-controller-host";
import { phaseMigrationController } from "@/components/epic-tabs/phase-migration-controller";
import { PhaseMigrationSurface } from "@/components/epic-tabs/phase-migration-surface";
import { mountPoolServingRuntimeWorld } from "@/lib/host/test-support/pool-serving-runtime-world";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";

const disposers: Array<() => void> = [];

function MigrationScreen(): ReactNode {
  return (
    <>
      <PhaseMigrationControllerHost />
      <PhaseMigrationSurface tabId="phase-tab" phaseId="phase-1" />
    </>
  );
}

beforeEach(() => {
  phaseMigrationController.resetForTesting();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState({
    version: 2,
    items: [],
    activeItemId: null,
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  useEpicCanvasStore.setState({
    tabsById: {
      "phase-tab": {
        tabId: "phase-tab",
        epicId: "phase-1",
        name: "Legacy Phase",
        surfaceMode: { kind: "phase-migration", phaseId: "phase-1" },
      },
    },
    canvasByTabId: { "phase-tab": createEmptyCanvas() },
    openTabOrder: ["phase-tab"],
    activeTabId: "phase-tab",
    mostRecentTabIdByEpicId: { "phase-1": "phase-tab" },
  });
});

afterEach(() => {
  cleanup();
  for (const dispose of disposers.splice(0)) dispose();
  phaseMigrationController.resetForTesting();
});

describe("Phase migration screen on Traycer cloud with no computer", () => {
  it("shows one Connect a computer, no refusal and no re-attempt, and sends nothing", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    const { messenger, Wrapper, dispose } = await mountPoolServingRuntimeWorld(
      {},
    );
    disposers.push(dispose);
    const rootRoute = createRootRoute();
    const route = createRoute({
      path: "/",
      getParentRoute: () => rootRoute,
      component: MigrationScreen,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([route]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(
      <Wrapper>
        <RouterProvider router={router} />
      </Wrapper>,
    );

    expect(
      await screen.findAllByTestId("phase-to-epic-migration-computer-needed"),
    ).toHaveLength(1);
    expect(screen.getAllByText("Connect a computer")).toHaveLength(1);
    expect(screen.queryByText(/Cannot call host RPC/)).toBeNull();
    expect(screen.queryByText("Re-attempt migration")).toBeNull();
    expect(screen.queryByTestId("phase-to-epic-migration-error")).toBeNull();
    expect(messenger.calls).toEqual([]);
  });
});
