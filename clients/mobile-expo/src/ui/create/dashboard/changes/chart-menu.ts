import type { FactoryDashboardTab } from "@traycer/protocol/host/factory-dashboard";
import { useMemo } from "react";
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
  type ChartSpan,
} from "@/lib/factory-dashboard/dashboard-chart-edits";
import {
  isCopiedLayout,
  lastChangeOfChart,
} from "@/lib/factory-dashboard/dashboard-notice";
import {
  previewMarks,
  type PreviewMark,
} from "@/lib/factory-dashboard/dashboard-preview";
import { changeDay } from "@/lib/factory-dashboard/dashboard-words";
import { factoryWidgetTitle } from "@/lib/factory-dashboard/factory-dashboard-model";
import type { MenuItem } from "../../../parts";
import type { ChartEditing, ChartItems } from "../Card";
import { useAgentNames } from "../reads";
import type { ChangeSurface } from "./surface";
import { CREATE_KEY } from "./writes";

const NO_MARKS: ReadonlyMap<string, PreviewMark> = new Map();
const NOTHING: ChartItems = { lead: [], tail: [] };
const SPANS: readonly { readonly span: ChartSpan; readonly title: string }[] = [
  { span: 1, title: "Quarter width" },
  { span: 2, title: "Half width" },
  { span: 4, title: "Full width" },
];

/** What the charts of the open tab offer, and what is marked on them. */
export function useChartEditing(surface: ChangeSurface): ChartEditing {
  const { dashboard, open, form, asksBy, writes } = surface;
  const { preview, tab } = open;
  const { tabs, notices } = dashboard;
  const marks = useMemo(
    () =>
      preview === null ? NO_MARKS : previewMarks(preview, tabs, tab.tabId),
    [preview, tab.tabId, tabs],
  );
  const changers = [
    ...new Set(
      notices.flatMap(({ actor }) =>
        actor.agentId === null ? [] : [actor.agentId],
      ),
    ),
  ];
  const names = useAgentNames(changers);
  const about = form.start?.about ?? null;
  return {
    marks,
    // While a preview waits the tab is as it would look, and asks as a whole.
    picking:
      about === null ||
      about.kind === "newTab" ||
      asksBy === null ||
      preview !== null
        ? null
        : {
            widgetId: pickedChart(about, tab.tabId)?.widgetId ?? null,
            onPick: (widgetId, title) => {
              if (writes.holder === CREATE_KEY) return;
              form.change({
                about: { kind: "widget", tabId: tab.tabId, widgetId, title },
              });
            },
          },
    itemsFor: (widgetId) => itemsFor(surface, widgetId, names),
  };
}

function itemsFor(
  surface: ChangeSurface,
  widgetId: string,
  names: ReadonlyMap<string, string>,
): ChartItems {
  const { asksBy, canEdit, form, open, writes } = surface;
  const { preview, tab } = open;
  const widget = tab.effective.find((entry) => entry.widgetId === widgetId);
  if (widget === undefined) return NOTHING;
  const save = (change: ChartEdit) => () => void writes.editCharts(change);
  const ask: readonly MenuItem[] =
    asksBy === null || preview !== null
      ? []
      : [
          {
            title: "Change this chart",
            symbol: "wand.and.stars",
            onPress: () =>
              form.begin(
                blankForm({
                  kind: "widget",
                  tabId: tab.tabId,
                  widgetId,
                  title: factoryWidgetTitle(widget, "all"),
                }),
              ),
          },
        ];
  const last = lastChange(surface, widgetId, names);
  if (!canEdit || preview !== null) return { lead: ask, tail: last };
  const overview = pinnedOn(surface);
  const pinned = overview !== null && hasPinnedChart(overview, widget);
  return {
    lead: [
      ...ask,
      ...(overview === null
        ? []
        : [
            {
              title: pinned ? "Pinned to Overview" : "Pin to Overview",
              symbol: pinned ? ("pin.fill" as const) : ("pin" as const),
              disabled: pinned,
              onPress: () =>
                void writes.editCharts(pinChartEdit(overview, widget)),
            },
          ]),
      // The second level is the confirmation: nothing here brings it back.
      {
        title: "Hide",
        symbol: "eye.slash",
        children: [
          {
            title: "Hide this chart",
            symbol: "eye.slash",
            destructive: true,
            onPress: save(hideChartEdit(tab, widget)),
          },
        ],
      },
    ],
    tail: [
      {
        title: "Move or resize",
        symbol: "arrow.up.left.and.arrow.down.right",
        children: [
          moveItem("Move earlier", moveChartEdit(tab, widgetId, -1), save),
          moveItem("Move later", moveChartEdit(tab, widgetId, 1), save),
          {
            title: "",
            inline: true,
            children: SPANS.map(({ span, title }) => ({
              title,
              selected: widget.layout.span === span,
              onPress: () => {
                if (widget.layout.span !== span)
                  void writes.editCharts(resizeChartEdit(tab, widget, span));
              },
            })),
          },
        ],
      },
      ...last,
    ],
  };
}

function moveItem(
  title: string,
  change: ChartEdit | null,
  save: (change: ChartEdit) => () => void,
): MenuItem {
  return change === null
    ? { title, disabled: true }
    : { title, onPress: save(change) };
}

/** "Added by Release notes, Dec 21", as a line that does nothing. */
function lastChange(
  { dashboard, open }: ChangeSurface,
  widgetId: string,
  names: ReadonlyMap<string, string>,
): readonly MenuItem[] {
  const last = lastChangeOfChart(dashboard.notices, open.tab.tabId, widgetId);
  if (last === null) return [];
  const { actor, at } = last.notice;
  const by = isCopiedLayout(last.notice)
    ? "with a copied layout"
    : `by ${(actor.agentId === null ? undefined : names.get(actor.agentId)) ?? "an agent"}`;
  return [
    {
      title: "",
      inline: true,
      children: [
        { title: `${last.did} ${by}, ${changeDay(at)}`, disabled: true },
      ],
    },
  ];
}

/** `null` on Overview itself, without one, and while a preview waits on it. */
function pinnedOn({
  dashboard,
  open,
}: ChangeSurface): FactoryDashboardTab | null {
  const overview = dashboard.tabs.find((tab) => tab.tabId === "overview");
  if (overview === undefined || open.tab.tabId === overview.tabId) return null;
  const waits = dashboard.previews.some(
    (preview) =>
      preview.removedTabIds.includes(overview.tabId) ||
      preview.tabs.some((tab) => tab.tabId === overview.tabId),
  );
  return waits ? null : overview;
}
