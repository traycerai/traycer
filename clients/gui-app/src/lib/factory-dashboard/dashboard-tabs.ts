import {
  DEFAULT_FACTORY_DASHBOARD_TABS,
  type FactoryDashboardPersonEdit,
  type FactoryDashboardTab,
  type FactoryDashboardV2,
  type FactoryWidgetSourceV2,
  type FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard";
import { labelFilterEffect } from "@/lib/factory-dashboard/factory-dashboard-model";

/** One widget of a tab, by where its figures come from. */
export type DashboardWidgetOf<Source extends FactoryWidgetSourceV2> = Extract<
  FactoryWidgetV2,
  { readonly source: Source }
>;

/**
 * What every new task has. A computer without `host.factory.dashboard.get`,
 * and one whose answer cannot be read, draw this.
 */
export function defaultFactoryDashboard(epicId: string): FactoryDashboardV2 {
  return {
    epicId,
    kind: "task",
    layoutVersion: 0,
    tabs: DEFAULT_FACTORY_DASHBOARD_TABS.map((tab) => ({
      tabId: tab.tabId,
      title: tab.title,
      builtIn: true,
      version: 0,
      inherited: [...tab.widgets],
      overrides: { widgets: {} },
      effective: [...tab.widgets],
      overriddenWidgetIds: [],
    })),
    notices: [],
    previews: [],
    previewCalls: null,
    requests: [],
  };
}

/** The tab the view shows: the one asked for, or the first once it is gone. */
export function shownDashboardTab(
  tabs: readonly FactoryDashboardTab[],
  tabId: string | null,
): FactoryDashboardTab {
  return tabs.find((tab) => tab.tabId === tabId) ?? tabs[0];
}

/** The widgets a tab draws, in layout order. */
export function visibleDashboardWidgets(
  tab: FactoryDashboardTab,
): readonly FactoryWidgetV2[] {
  return tab.effective
    .filter((widget) => !widget.layout.hidden)
    .sort((a, b) => a.layout.order - b.layout.order);
}

/** Whether a label narrows anything on the tab. */
export function dashboardTabTakesLabels(tab: FactoryDashboardTab): boolean {
  return visibleDashboardWidgets(tab).some((widget) => {
    if (widget.source === "summary") return widget.query.of === "work";
    if (widget.source === "work")
      return labelFilterEffect(widget.query) === "narrows";
    return widget.source === "items";
  });
}

/**
 * The tab row with the names and places a person just gave it, drawn while
 * the edit is on its way. Every other edit waits for the answer.
 */
export function withDashboardEdits(
  dashboard: FactoryDashboardV2,
  edits: readonly FactoryDashboardPersonEdit[],
): FactoryDashboardV2 {
  return edits.reduce<FactoryDashboardV2>((current, edit) => {
    if (edit.op === "renameTab") {
      return {
        ...current,
        tabs: current.tabs.map((tab) =>
          tab.tabId === edit.tabId ? { ...tab, title: edit.title } : tab,
        ),
      };
    }
    if (edit.op !== "moveTab") return current;
    const moved = current.tabs.filter((tab) => tab.tabId === edit.tabId);
    const rest = current.tabs.filter((tab) => tab.tabId !== edit.tabId);
    return {
      ...current,
      tabs: [...rest.slice(0, edit.index), ...moved, ...rest.slice(edit.index)],
    };
  }, dashboard);
}

export interface DashboardTabFit {
  /** Indexes drawn in the row, in tab order. */
  readonly shown: readonly number[];
  /** Indexes behind the "N more" menu, in tab order. */
  readonly folded: readonly number[];
}

/**
 * Which tabs a row `available` wide has room for. Tabs fold from the end; the
 * open one takes the last place kept rather than fold. `foldWidth` is the
 * room the "N more" menu needs once anything folds.
 */
export function fitDashboardTabs(input: {
  readonly widths: readonly number[];
  readonly gap: number;
  readonly available: number;
  readonly foldWidth: number;
  readonly openIndex: number;
}): DashboardTabFit {
  const { widths, gap, available, foldWidth, openIndex } = input;
  const every = widths.map((_, index) => index);
  const rowWidth = (indexes: readonly number[]): number =>
    indexes.reduce(
      (sum, index, at) => sum + widths[index] + (at === 0 ? 0 : gap),
      0,
    );
  if (rowWidth(every) <= available) return { shown: every, folded: [] };
  const room = available - foldWidth - gap;
  for (let count = widths.length - 1; count > 1; count -= 1) {
    const shown =
      openIndex < count
        ? every.slice(0, count)
        : [...every.slice(0, count - 1), openIndex];
    if (rowWidth(shown) <= room) {
      return { shown, folded: every.filter((index) => !shown.includes(index)) };
    }
  }
  return {
    shown: [openIndex],
    folded: every.filter((index) => index !== openIndex),
  };
}
