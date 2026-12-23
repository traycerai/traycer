import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
  const tab = useEpicCanvasStore((state) => state.tabsById["phase-tab"]);
  return (
    <>
      <PhaseMigrationControllerHost />
      {tab?.surfaceMode?.kind === "phase-migration" ? (
        <PhaseMigrationSurface
          tabId="phase-tab"
          phaseId={tab.surfaceMode.phaseId}
        />
      ) : null}
    </>
  );
}

beforeEach(() => {
  phaseMigrationController.resetForTesting();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState({
    version: 2,
    items: [
      {
        kind: "tab",
        id: "tab:epic:phase-tab",
        ref: { kind: "epic", id: "phase-tab" },
      },
    ],
    activeItemId: "tab:epic:phase-tab",
    stripOrder: [{ kind: "epic", id: "phase-tab" }],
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
  it("hands the original ID to the task tab without a computer or migration RPC", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    const { messenger, Wrapper, dispose } = await mountPoolServingRuntimeWorld(
      {},
    );
    disposers.push(dispose);
    const rootRoute = createRootRoute();
    const route = createRoute({
      path: "/epics/$epicId/$tabId",
      getParentRoute: () => rootRoute,
      component: MigrationScreen,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([route]),
      history: createMemoryHistory({
        initialEntries: ["/epics/phase-1/phase-tab?migrationSource=phase"],
      }),
    });
    render(
      <Wrapper>
        <RouterProvider router={router} />
      </Wrapper>,
    );

    await waitFor(() => {
      expect(useEpicCanvasStore.getState().tabsById["phase-tab"]).toMatchObject(
        {
          epicId: "phase-1",
          surfaceMode: { kind: "epic" },
        },
      );
    });
    expect(screen.queryByTestId("phase-to-epic-migration-screen")).toBeNull();
    expect(messenger.calls).toEqual([]);
  });
});
