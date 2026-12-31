import { useMemo } from "react";
import type {
  ChartChanges,
  ChartMenuActions,
} from "@/components/factory-dashboard/changes/chart-changes-context";
import type { ChangeSurface } from "@/components/factory-dashboard/changes/use-change-surface";
import {
  blankForm,
  pickedChart,
} from "@/components/factory-dashboard/dashboard-selection";
import {
  hasPinnedChart,
  hideChartEdit,
  moveChartEdit,
  pinChartEdit,
  resizeChartEdit,
  type ChartEdit,
} from "@/lib/factory-dashboard/dashboard-chart-edits";
import {
  isCopiedLayout,
  lastChangeOfChart,
} from "@/lib/factory-dashboard/dashboard-notice";
import {
  previewMarks,
  type PreviewMark,
} from "@/lib/factory-dashboard/dashboard-preview";
import { factoryWidgetTitle } from "@/lib/factory-dashboard/factory-dashboard-model";

const NO_MARKS: ReadonlyMap<string, PreviewMark> = new Map();

/** What the charts of the open tab offer, and what is marked on them. */
export function useChartChanges(surface: ChangeSurface): ChartChanges {
  const { dashboard, open, selection } = surface;
  const { preview, tab } = open;
  const { tabs } = dashboard;
  const { form } = selection;
  const marks = useMemo(
    () =>
      preview === null ? NO_MARKS : previewMarks(preview, tabs, tab.tabId),
    [preview, tab.tabId, tabs],
  );
  // While a preview waits the tab is as it would look, and asks as a whole.
  const picks =
    form !== null &&
    form.about.kind !== "newTab" &&
    surface.asksBy !== null &&
    preview === null;
  return {
    marks,
    formField: selection.field,
    picking: picks
      ? {
          widgetId: pickedChart(form.about, tab.tabId)?.widgetId ?? null,
          onPick: (widgetId, title) => {
            if (surface.writes.holder === "create") return;
            selection.change({
              about: { kind: "widget", tabId: tab.tabId, widgetId, title },
            });
          },
        }
      : null,
    actionsFor: (widgetId) => chartActions(surface, widgetId),
  };
}

function chartActions(
  surface: ChangeSurface,
  widgetId: string,
): ChartMenuActions | null {
  const { asksBy, canEdit, dashboard, open, selection, writes } = surface;
  const { preview, tab } = open;
  const widget = tab.effective.find((entry) => entry.widgetId === widgetId);
  if (widget === undefined) return null;
  const last = lastChangeOfChart(dashboard.notices, tab.tabId, widgetId);
  const save = (change: ChartEdit | null): (() => void) | null =>
    change === null ? null : () => void writes.editCharts(change);
  const edits = canEdit && preview === null;
  return {
    widget,
    saving: writes.holder !== null,
    onChange:
      asksBy !== null && preview === null
        ? () =>
            selection.begin(
              blankForm({
                kind: "widget",
                tabId: tab.tabId,
                widgetId,
                title: factoryWidgetTitle(widget, "all"),
              }),
            )
        : null,
    onPin: edits ? pinAction(surface, widgetId) : null,
    onHide: edits ? save(hideChartEdit(tab, widget)) : null,
    onMoveEarlier: edits ? save(moveChartEdit(tab, widgetId, -1)) : null,
    onMoveLater: edits ? save(moveChartEdit(tab, widgetId, 1)) : null,
    onResize: edits
      ? (span) => void writes.editCharts(resizeChartEdit(tab, widget, span))
      : null,
    lastChange:
      last === null
        ? null
        : {
            did: last.did,
            copied: isCopiedLayout(last.notice),
            agentId: last.notice.actor.agentId,
            at: last.notice.at,
          },
  };
}

/** `null` on Overview itself, without one, and while a preview waits on it. */
function pinAction(
  surface: ChangeSurface,
  widgetId: string,
): ChartMenuActions["onPin"] {
  const { dashboard, open, writes } = surface;
  const overview = dashboard.tabs.find((tab) => tab.tabId === "overview");
  const widget = open.tab.effective.find(
    (entry) => entry.widgetId === widgetId,
  );
  if (
    overview === undefined ||
    widget === undefined ||
    open.tab.tabId === overview.tabId ||
    dashboard.previews.some(
      (preview) =>
        preview.removedTabIds.includes(overview.tabId) ||
        preview.tabs.some((tab) => tab.tabId === overview.tabId),
    )
  )
    return null;
  return {
    pinned: hasPinnedChart(overview, widget),
    pin: () => void writes.editCharts(pinChartEdit(overview, widget)),
  };
}
