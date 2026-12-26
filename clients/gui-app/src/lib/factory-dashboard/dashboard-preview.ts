import type { DashboardPreviewCall } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import type {
  FactoryDashboardEdit,
  FactoryDashboardPreview,
  FactoryDashboardTab,
  FactoryDashboardV2,
  FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard";
import {
  capitalized,
  clauses,
  counted,
  listed,
  quoted,
} from "@/lib/factory-dashboard/dashboard-words";
import { widgetChangePhrases } from "@/lib/factory-dashboard/dashboard-widget-change";
import { factoryWidgetTitle } from "@/lib/factory-dashboard/factory-dashboard-model";

/** What a waiting preview does to one chart. */
export type PreviewMark = "new" | "changed" | "narrower" | "hidden";

type PreviewEdit = FactoryDashboardEdit;

/** One chart a preview touches, as it is and as it would be. */
interface PreviewedChart {
  readonly tabId: string;
  readonly before: FactoryWidgetV2 | null;
  readonly after: FactoryWidgetV2;
  readonly mark: PreviewMark;
}

/** A tab of the row with what a waiting preview does to it. */
export interface DashboardRowTab {
  readonly tab: FactoryDashboardTab;
  /** The preview that touches it; `null` for a tab as it is. */
  readonly preview: FactoryDashboardPreview | null;
  /** The preview takes this tab away, so its charts are drawn as they are. */
  readonly removed: boolean;
  /** `false` for a tab that is there only once its preview is kept. */
  readonly saved: boolean;
}

/**
 * The tab row as people see it while previews wait: each touched tab as it
 * would look, a tab a preview adds at the end, and one it takes away still in
 * its place.
 */
export function dashboardRowTabs(
  dashboard: Pick<FactoryDashboardV2, "tabs" | "previews">,
): readonly DashboardRowTab[] {
  const { previews, tabs } = dashboard;
  const row = tabs.map((tab): DashboardRowTab => {
    for (const preview of previews) {
      if (preview.removedTabIds.includes(tab.tabId))
        return { tab, preview, removed: true, saved: true };
      const after = preview.tabs.find((entry) => entry.tabId === tab.tabId);
      if (after !== undefined)
        return {
          tab: withHiddenShown(tab, after),
          preview,
          removed: false,
          saved: true,
        };
    }
    return { tab, preview: null, removed: false, saved: true };
  });
  const known = new Set(tabs.map((tab) => tab.tabId));
  const added = previews.flatMap((preview) =>
    preview.tabs
      .filter((tab) => !known.has(tab.tabId))
      .map((tab): DashboardRowTab => ({
        tab,
        preview,
        removed: false,
        saved: false,
      })),
  );
  return [...row, ...added];
}

/** Whether the tab is one the preview makes, and not one it brings back. */
export function addsTab(
  preview: FactoryDashboardPreview,
  tabId: string,
): boolean {
  return preview.edits.some(
    (edit) => edit.op === "addTab" && edit.tabId === tabId,
  );
}

/** A chart the preview hides stays in the picture, for its mark. */
function withHiddenShown(
  before: FactoryDashboardTab,
  after: FactoryDashboardTab,
): FactoryDashboardTab {
  const shown = new Set(
    before.effective
      .filter((widget) => !widget.layout.hidden)
      .map((widget) => widget.widgetId),
  );
  return {
    ...after,
    effective: after.effective.map((widget) =>
      widget.layout.hidden && shown.has(widget.widgetId)
        ? { ...widget, layout: { ...widget.layout, hidden: false } }
        : widget,
    ),
  };
}

/** The mark of each chart a preview touches on one tab, by widget id. */
export function previewMarks(
  preview: FactoryDashboardPreview,
  tabs: readonly FactoryDashboardTab[],
  tabId: string,
): ReadonlyMap<string, PreviewMark> {
  return new Map(
    previewedCharts(preview, tabs)
      .filter((chart) => chart.tabId === tabId)
      .map((chart) => [chart.after.widgetId, chart.mark]),
  );
}

/**
 * The charts a preview changes to the eye. One that only makes room for
 * another keeps its look, and so is not among them.
 */
function previewedCharts(
  preview: FactoryDashboardPreview,
  tabs: readonly FactoryDashboardTab[],
): readonly PreviewedChart[] {
  const last = new Map<string, Extract<PreviewEdit, { op: "putWidget" }>>();
  for (const edit of preview.edits) {
    if (edit.op === "putWidget")
      last.set(JSON.stringify([edit.tabId, edit.widget.widgetId]), edit);
  }
  return [...last.values()].flatMap(({ tabId, widget: after }) => {
    const before =
      tabs
        .find((tab) => tab.tabId === tabId)
        ?.effective.find((widget) => widget.widgetId === after.widgetId) ??
      null;
    const mark = chartMark(before, after);
    return mark === null ? [] : [{ tabId, before, after, mark }];
  });
}

function chartMark(
  before: FactoryWidgetV2 | null,
  after: FactoryWidgetV2,
): PreviewMark | null {
  const wasShown = before !== null && !before.layout.hidden;
  if (after.layout.hidden) return wasShown ? "hidden" : null;
  if (!wasShown) return "new";
  const phrases = widgetChangePhrases(before, after);
  if (phrases.length === 0) return null;
  return phrases.every((phrase) => phrase.kind === "narrower")
    ? "narrower"
    : "changed";
}

/**
 * What a preview adds and takes away, worked out from its edits: "Adds “A”,
 * and makes “B” narrower." A chart on another tab than the open one names its
 * tab. `null` when it holds nothing this app can name.
 */
export function previewSentence(input: {
  readonly preview: FactoryDashboardPreview;
  readonly tabs: readonly FactoryDashboardTab[];
  readonly openTabId: string;
}): string | null {
  const { openTabId, preview, tabs } = input;
  const nameOf = tabNames(preview, tabs);
  const added = new Set(
    preview.edits.flatMap((edit) => (edit.op === "addTab" ? [edit.tabId] : [])),
  );
  const parts = [
    ...preview.edits.flatMap((edit) =>
      tabPhrase(edit, preview, tabs, openTabId),
    ),
    ...chartPhrases({
      charts: previewedCharts(preview, tabs).filter(
        (chart) => !added.has(chart.tabId),
      ),
      openTabId,
      nameOf,
    }),
    ...(reordersCharts(preview, tabs, added) ? ["reorders the charts"] : []),
  ];
  return parts.length === 0 ? null : `${capitalized(clauses(parts))}.`;
}

function tabNames(
  preview: FactoryDashboardPreview,
  tabs: readonly FactoryDashboardTab[],
): (tabId: string) => string {
  const names = new Map(
    [...preview.tabs, ...tabs].map((tab) => [tab.tabId, tab.title]),
  );
  return (tabId) => names.get(tabId) ?? tabId;
}

function tabPhrase(
  edit: PreviewEdit,
  preview: FactoryDashboardPreview,
  tabs: readonly FactoryDashboardTab[],
  openTabId: string,
): readonly string[] {
  switch (edit.op) {
    case "putWidget":
      return [];
    case "addTab": {
      // The bar of the new tab itself is titled with it.
      if (edit.tabId === openTabId) return [];
      const charts = preview.tabs.find((tab) => tab.tabId === edit.tabId);
      const count =
        charts?.effective.filter((widget) => !widget.layout.hidden).length ?? 0;
      return [
        count === 0
          ? `adds the empty tab ${quoted(edit.title)}`
          : `adds the tab ${quoted(edit.title)} with ${counted(count, "chart")}`,
      ];
    }
    case "renameTab": {
      const before = renamedFrom(edit, preview, tabs);
      return before === null
        ? []
        : [`renames the tab ${quoted(before)} to ${quoted(edit.title)}`];
    }
    case "moveTab":
      return [
        `moves the tab ${quoted(tabNames(preview, tabs)(edit.tabId))} to place ${String(edit.index + 1)}`,
      ];
    case "removeTab":
      return [`removes the tab ${quoted(tabNames(preview, tabs)(edit.tabId))}`];
    case "bringBackTab":
      return [
        `brings back the tab ${quoted(tabNames(preview, tabs)(edit.tabId))}`,
      ];
  }
}

/** The saved name an edit replaces; `null` when a later one names the tab. */
function renamedFrom(
  edit: PreviewEdit,
  preview: FactoryDashboardPreview,
  tabs: readonly FactoryDashboardTab[],
): string | null {
  if (edit.op !== "renameTab") return null;
  const last = preview.edits.findLast(
    (other) => other.op === "renameTab" && other.tabId === edit.tabId,
  );
  const before = tabs.find((tab) => tab.tabId === edit.tabId);
  return last !== edit || before === undefined || before.title === edit.title
    ? null
    : before.title;
}

function chartPhrases(input: {
  readonly charts: readonly PreviewedChart[];
  readonly openTabId: string;
  readonly nameOf: (tabId: string) => string;
}): readonly string[] {
  const { charts, nameOf, openTabId } = input;
  const tabIds = [...new Set(charts.map((chart) => chart.tabId))].sort(
    (a, b) => Number(b === openTabId) - Number(a === openTabId),
  );
  return tabIds.flatMap((tabId) => {
    const on = tabId === openTabId ? "" : ` on ${nameOf(tabId)}`;
    const here = charts.filter((chart) => chart.tabId === tabId);
    const names = (mark: PreviewMark): string =>
      listed(
        here
          .filter((chart) => chart.mark === mark)
          .map((chart) => quoted(chartName(chart))),
      );
    const added = names("new");
    const narrower = names("narrower");
    const hidden = names("hidden");
    return [
      ...(added === ""
        ? []
        : [
            `adds ${added}${tabId === openTabId ? "" : ` to ${nameOf(tabId)}`}`,
          ]),
      ...(narrower === "" ? [] : [`makes ${narrower} narrower${on}`]),
      ...here.flatMap((chart) =>
        chart.mark === "changed" && chart.before !== null
          ? widgetChangePhrases(chart.before, chart.after).map(
              (phrase) => `${phrase.text}${on}`,
            )
          : [],
      ),
      ...(hidden === "" ? [] : [`hides ${hidden}${on}`]),
    ];
  });
}

/** A chart by the name the person knows it by: the one it has now. */
function chartName(chart: PreviewedChart): string {
  return factoryWidgetTitle(chart.before ?? chart.after, "all");
}

/** Charts there before and after stand in another order than they did. */
function reordersCharts(
  preview: FactoryDashboardPreview,
  tabs: readonly FactoryDashboardTab[],
  added: ReadonlySet<string>,
): boolean {
  return preview.tabs.some((after) => {
    const before = tabs.find((tab) => tab.tabId === after.tabId);
    if (before === undefined || added.has(after.tabId)) return false;
    const now = shownIds(before);
    const next = shownIds(after);
    const kept = now.filter((id) => next.includes(id));
    const places = next.filter((id) => now.includes(id));
    return kept.some((id, at) => id !== places[at]);
  });
}

function shownIds(tab: FactoryDashboardTab): readonly string[] {
  return tab.effective
    .filter((widget) => !widget.layout.hidden)
    .sort((a, b) => a.layout.order - b.layout.order)
    .map((widget) => widget.widgetId);
}

/** The same changes counted, for a card: "1 chart added, 1 made narrower". */
export function previewCounts(
  preview: FactoryDashboardPreview,
  tabs: readonly FactoryDashboardTab[],
): string | null {
  const ops = (op: PreviewEdit["op"]): number =>
    preview.edits.filter((edit) => edit.op === op).length;
  const added = new Set(
    preview.edits.flatMap((edit) => (edit.op === "addTab" ? [edit.tabId] : [])),
  );
  const charts = previewedCharts(preview, tabs).filter(
    (chart) => !added.has(chart.tabId),
  );
  const renamed = preview.edits.filter(
    (edit) => renamedFrom(edit, preview, tabs) !== null,
  );
  const marked = (mark: PreviewMark): number =>
    charts.filter((chart) => chart.mark === mark).length;
  return joinCounts([
    { count: ops("addTab"), noun: "tab", did: "added" },
    { count: ops("bringBackTab"), noun: "tab", did: "brought back" },
    { count: renamed.length, noun: "tab", did: "renamed" },
    { count: ops("moveTab"), noun: "tab", did: "moved" },
    { count: ops("removeTab"), noun: "tab", did: "removed" },
    { count: marked("new"), noun: "chart", did: "added" },
    { count: marked("narrower"), noun: "chart", did: "made narrower" },
    { count: marked("changed"), noun: "chart", did: "changed" },
    { count: marked("hidden"), noun: "chart", did: "hidden" },
  ]);
}

interface ChangeCount {
  readonly count: number;
  readonly noun: "tab" | "chart";
  readonly did: string;
}

/** Each noun is written once, with its first count. */
function joinCounts(counts: readonly ChangeCount[]): string | null {
  const made = counts.filter((entry) => entry.count > 0);
  if (made.length === 0) return null;
  return made
    .map(({ count, did, noun }, at) =>
      at > 0 && made[at - 1].noun === noun
        ? `${String(count)} ${did}`
        : `${counted(count, noun)} ${did}`,
    )
    .join(", ");
}

/** "Preview of Work is ready", by the tabs a preview touches. */
export function previewTabTitles(
  preview: FactoryDashboardPreview,
  tabs: readonly FactoryDashboardTab[],
): string {
  const removed = tabs.filter((tab) =>
    preview.removedTabIds.includes(tab.tabId),
  );
  return listed([...preview.tabs, ...removed].map((tab) => tab.title));
}

/**
 * The waiting preview a chat's call made: `null` once it no longer waits,
 * `undefined` when this dashboard cannot tell. Agents choose their operation
 * ids, so two of them can use the same one.
 */
export function previewOfCall(
  dashboard: Pick<FactoryDashboardV2, "previews" | "previewCalls">,
  call: DashboardPreviewCall,
  agentId: string | null,
): FactoryDashboardPreview | null | undefined {
  const { previewCalls, previews } = dashboard;
  const withId = (requestId: string) =>
    previews.find((preview) => preview.requestId === requestId);
  if (call.by === "request") return withId(call.requestId) ?? null;
  if (previewCalls === null || agentId === null) return undefined;
  const made = previewCalls
    .filter((entry) => entry.operationId === call.operationId)
    .map((entry) => withId(entry.requestId));
  if (made.includes(undefined)) return undefined;
  const own = made.filter((preview) => preview?.agentId === agentId);
  return own.length > 1 ? undefined : (own.at(0) ?? null);
}
