/** What the default tabs show, read by the tests of more than one of them. */
import { screen, within } from "@testing-library/react";
import { BUILT_IN_TABS } from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  DASHBOARD_DEFAULTS,
  renderTaskDashboard,
  type RenderedTaskDashboard,
  type RenderTaskDashboardInput,
} from "@/components/factory-dashboard/__tests__/render-task-dashboard";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";

export function openDashboard(
  changes: Partial<RenderTaskDashboardInput>,
): Promise<RenderedTaskDashboard> {
  return renderTaskDashboard({
    ...DASHBOARD_DEFAULTS,
    tabs: BUILT_IN_TABS,
    ...changes,
  });
}

export const card = (id: "workSummary" | "usageSummary") =>
  screen.getByTestId(`factory-widget-${id}`);
export const figure = (widgetId: string) =>
  within(screen.getByTestId(`factory-widget-${widgetId}`)).getByTestId(
    "factory-stat-value",
  ).textContent;
export const agentRow = (agentId: string) =>
  screen.getByTestId(`dashboard-agent-row-${agentId}`);

/** Both summaries have their figures. */
export async function summaries(): Promise<void> {
  await within(card("workSummary")).findByText("14 delivered");
  await within(card("usageSummary")).findByText("$328.76*");
}

/** What is open in the task's tab, and what each pane shows. */
export function canvasTiles(viewTabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
  if (canvas === undefined || canvas.root === null)
    throw new Error("nothing is open in the task's tab");
  return {
    tiles: Object.values(canvas.tilesByInstanceId).flatMap((tile) =>
      tile === undefined ? [] : [tile],
    ),
    active: collectPanes(canvas.root).map((pane) =>
      pane.activeTabId === null
        ? undefined
        : canvas.tilesByInstanceId[pane.activeTabId],
    ),
  };
}
