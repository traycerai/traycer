import {
  factoryChartsLeftOutOfCopy,
  factoryWidgetCopies,
  type FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard";
import { calendarDay } from "@/lib/factory-dashboard/dashboard-period";
import { factoryWidgetTitle } from "@/lib/factory-dashboard/factory-dashboard-model";
import { formatDayLabel } from "@/lib/usage-analytics/format-metric-value";

const LIST = new Intl.ListFormat("en-US", { type: "conjunction" });

/** Which tabs a copy takes. */
export function copiedTabsLine(tabs: readonly FactoryDashboardTab[]): string {
  const titles = LIST.format(tabs.map((tab) => tab.title));
  return `Copies ${titles} as ${tabs.length === 1 ? "it looks" : "they look"} now.`;
}

/** Which charts start empty in the other task; `null` when none does. */
export function emptyChartsLine(
  tabs: readonly FactoryDashboardTab[],
): string | null {
  const titles = tabs
    .flatMap((tab) => tab.effective)
    .filter(
      (widget) =>
        widget.source === "custom" &&
        !widget.layout.hidden &&
        factoryWidgetCopies(widget),
    )
    .map((widget) => factoryWidgetTitle(widget, "all"));
  if (titles.length === 0) return null;
  return titles.length === 1
    ? `${titles[0]} stays empty until an agent there reports it. The empty chart has a button to ask for it.`
    : `${LIST.format(titles)} stay empty until an agent there reports them. Each empty chart has a button to ask for it.`;
}

/** How many charts stay behind; `null` when all are copied. */
export function leftOutChartsLine(
  tabs: readonly FactoryDashboardTab[],
): string | null {
  const count = factoryChartsLeftOutOfCopy(tabs);
  if (count === 0) return null;
  return count === 1
    ? "1 chart is left out: it shows one item of this task, such as a pull request or an issue."
    : `${String(count)} charts are left out: each shows one item of this task, such as a pull request or an issue.`;
}

/** What the person's new tasks start with now. */
export function layoutDefaultLine(
  layoutDefault: {
    readonly savedAt: number;
    readonly tabTitles: readonly string[];
  },
  timeZone: string,
): string {
  const since = formatDayLabel(calendarDay(layoutDefault.savedAt, timeZone));
  return `On since ${since}, with ${LIST.format(layoutDefault.tabTitles)}. Copying again replaces it.`;
}
