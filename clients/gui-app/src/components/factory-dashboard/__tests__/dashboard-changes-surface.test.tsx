import { useState, type ReactNode } from "react";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { createDashboardChangesHost } from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";
import {
  DASHBOARD_EPIC_ID,
  DASHBOARD_NOW,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  BUILT_IN_TABS,
  DASHBOARD_HOST_ID,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { openDashboard } from "@/components/factory-dashboard/__tests__/dashboard-page";
import {
  resetWork,
  sentRequest,
} from "@/components/factory-dashboard/__tests__/dashboard-work-page";
import { TaskDashboardTile } from "@/components/factory-dashboard/task-dashboard-dialog";
import { makeDashboardTileRef } from "@/stores/epics/canvas/tile-schema/dashboard-tile";

afterEach(resetWork);

const WORK_TILE = makeDashboardTileRef({
  epicId: DASHBOARD_EPIC_ID,
  hostId: DASHBOARD_HOST_ID,
  dashboardTabId: "work",
});

/** The dashboard's tile in a pane, which the button puts behind another one. */
function PaneWithTile(): ReactNode {
  const [front, setFront] = useState<boolean | null>(null);
  return (
    <>
      <button onClick={() => setFront((was) => was !== true)}>Switch</button>
      {front === null ? null : (
        <TabBodySelectedContext value={front}>
          <TaskDashboardTile
            node={WORK_TILE}
            epicId={DASHBOARD_EPIC_ID}
            viewTabId="view-tab"
          />
        </TabBodySelectedContext>
      )}
    </>
  );
}

it("a sent request is not read again behind another tile, and once when its tile is back", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: DASHBOARD_NOW });
  const task = createDashboardChangesHost({
    tabs: BUILT_IN_TABS,
    overrides: {},
  });
  await sentRequest(task, { kind: "tab", tabId: "work" });
  const read = vi.fn(() => task.dashboard());
  const { user } = await openDashboard({
    surface: { kind: "elements", elements: <PaneWithTile /> },
    overrides: { ...task.handlers, "host.factory.dashboard.get": read },
  });
  const button = await screen.findByRole("button", { name: "Switch" });
  const switchTile = () => user.click(button);
  // The bar's interval has to begin on the clock this test moves.
  vi.useFakeTimers({
    toFake: ["Date", "setInterval", "clearInterval"],
    now: DASHBOARD_NOW,
  });
  await switchTile();
  await screen.findByTestId("dashboard-request-bar-working");
  await pass(5_000);
  const shown = read.mock.calls.length;
  await pass(5_000);
  expect(read.mock.calls.length).toBe(shown + 1);

  await switchTile();
  await pass(60_000);
  expect(read.mock.calls.length).toBe(shown + 1);

  await switchTile();
  await waitFor(() => expect(read.mock.calls.length).toBe(shown + 2));
});

/** The clock moves on, and what it set off is answered. */
async function pass(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("Escape in a field beside the open form", () => {
  const surfaces = [
    { kind: "dialog", initialTabId: "work" },
    { kind: "tile", dashboardTabId: "work" },
  ] as const;
  const fields = [
    { entry: "Rename tab", name: "Tab name" },
    { entry: "Filter by label", name: "Filter work by label" },
  ];

  it.each(
    surfaces.flatMap((surface) =>
      fields.map((field) => ({ ...field, surface, where: surface.kind })),
    ),
  )("closes “$name” alone in the $where", async ({ entry, name, surface }) => {
    const { onOpenChange, user } = await openDashboard({ surface });
    await user.click(screen.getByRole("button", { name: "Change dashboard" }));
    await user.click(screen.getByTestId("dashboard-menu"));
    await user.click(screen.getByRole("menuitem", { name: entry }));
    await user.click(await screen.findByRole("textbox", { name }));

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("textbox", { name })).toBeNull();
    expect(screen.queryByTestId("dashboard-change-form")).not.toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
