import type { FactoryDashboardConfig } from "@traycer/protocol/host/factory-dashboard/dashboard-config";
import type {
  FactoryDashboardTab,
  FactoryDashboardV2,
} from "@traycer/protocol/host/factory-dashboard/dashboard-tabs";
import { DEFAULT_FACTORY_DASHBOARD_TABS } from "@traycer/protocol/host/factory-dashboard/default-tabs";
import {
  DEFAULT_FACTORY_DASHBOARD_WIDGETS,
  FACTORY_DASHBOARD_WIDGETS_MAX,
  type FactoryWidget,
} from "@traycer/protocol/host/factory-dashboard/widgets";
import {
  factoryWidgetV1FromV2,
  factoryWidgetV2FromV1,
  type FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard/widgets-v2";

/**
 * A `@1` dashboard is the Work tab alone (decision 2 of the plan). Its
 * inherited list stays `DEFAULT_FACTORY_DASHBOARD_WIDGETS` and its overrides
 * are the Work tab's, so a released app reads what it read before tabs.
 */

/**
 * A `@1` widget as a Work tab holds it. Usage widgets are left out: since
 * Usage became its own tab no app has drawn them on Work.
 */
function workWidgetFromV1(widget: FactoryWidget): FactoryWidgetV2 | null {
  return widget.source === "usage" ? null : factoryWidgetV2FromV1(widget);
}

function mapPresent<From, To>(
  values: readonly From[],
  map: (value: From) => To | null,
): To[] {
  const out: To[] = [];
  for (const value of values) {
    const mapped = map(value);
    if (mapped !== null) out.push(mapped);
  }
  return out;
}

function mapRecord<From, To>(
  record: Readonly<Record<string, From>>,
  map: (value: From) => To | null,
): Record<string, To> {
  const out: Record<string, To> = {};
  for (const [key, value] of Object.entries(record)) {
    const mapped = map(value);
    if (mapped !== null) out[key] = mapped;
  }
  return out;
}

function builtInTab(
  tabId: string,
  title: string,
  widgets: readonly FactoryWidgetV2[],
): FactoryDashboardTab {
  return {
    tabId,
    title,
    builtIn: true,
    version: 0,
    inherited: [...widgets],
    overrides: { widgets: {} },
    effective: [...widgets],
    overriddenWidgetIds: [],
  };
}

/**
 * What a host before tabs serves, as `@2` reads it: Overview and Usage as a
 * new task has them, and Work with the task's saved widgets.
 */
export function factoryDashboardV2FromV1(
  config: FactoryDashboardConfig,
): FactoryDashboardV2 {
  const overrides = mapRecord(config.overrides.widgets, workWidgetFromV1);
  const work: FactoryDashboardTab = {
    tabId: "work",
    title: "Work",
    builtIn: true,
    version: config.version,
    inherited: mapPresent(config.inherited, workWidgetFromV1),
    overrides: { widgets: overrides },
    effective: mapPresent(config.effective, workWidgetFromV1),
    overriddenWidgetIds: config.overriddenWidgetIds.filter((widgetId) =>
      Object.hasOwn(overrides, widgetId),
    ),
  };
  return {
    epicId: config.epicId,
    kind: config.kind,
    layoutVersion: 0,
    tabs: DEFAULT_FACTORY_DASHBOARD_TABS.map((tab) =>
      tab.tabId === "work"
        ? work
        : builtInTab(tab.tabId, tab.title, tab.widgets),
    ),
    notices: [],
    previews: [],
    previewCalls: null,
    requests: [],
  };
}

/** Layout order, ties by widget id, as the ledger resolves `@1`. */
function byLayoutOrder(a: FactoryWidget, b: FactoryWidget): number {
  return (
    a.layout.order - b.layout.order || a.widgetId.localeCompare(b.widgetId)
  );
}

/**
 * The overrides `@1` shows: every one of an inherited widget, then added
 * widgets in layout order while `@1`'s limit holds. A Work tab can hold more
 * added charts than `@1` has room for beside its twelve defaults, and an
 * answer over the limit would fail as a whole.
 */
function overridesWithinV1Limit(
  overrides: Readonly<Record<string, FactoryWidget>>,
): Record<string, FactoryWidget> {
  const inheritedIds = new Set(
    DEFAULT_FACTORY_DASHBOARD_WIDGETS.map((widget) => widget.widgetId),
  );
  const room = FACTORY_DASHBOARD_WIDGETS_MAX - inheritedIds.size;
  const added = Object.values(overrides)
    .filter((widget) => !inheritedIds.has(widget.widgetId))
    .sort(byLayoutOrder)
    .slice(0, room);
  const kept = new Set([
    ...inheritedIds,
    ...added.map((widget) => widget.widgetId),
  ]);
  const out: Record<string, FactoryWidget> = {};
  for (const [widgetId, widget] of Object.entries(overrides)) {
    if (kept.has(widgetId)) out[widgetId] = widget;
  }
  return out;
}

/**
 * Each inherited widget replaced by its override, then the overrides of
 * widgets it does not inherit, in layout order.
 */
function resolveEffectiveV1(
  inherited: readonly FactoryWidget[],
  overrides: Readonly<Record<string, FactoryWidget>>,
): FactoryWidget[] {
  const inheritedIds = new Set(inherited.map((widget) => widget.widgetId));
  const resolved = [
    ...inherited.map((widget) =>
      Object.hasOwn(overrides, widget.widgetId)
        ? overrides[widget.widgetId]
        : widget,
    ),
    ...Object.values(overrides).filter(
      (widget) => !inheritedIds.has(widget.widgetId),
    ),
  ];
  return resolved.sort(byLayoutOrder);
}

/**
 * The Work tab as `@1` reads it, without the widgets `@1` cannot draw and
 * nothing from other tabs. Where Work was removed, `@1` still shows it, as
 * a new task has it.
 */
export function factoryDashboardV1FromV2(
  dashboard: FactoryDashboardV2,
): FactoryDashboardConfig {
  const work = dashboard.tabs.find((tab) => tab.tabId === "work");
  const overrides =
    work === undefined
      ? {}
      : overridesWithinV1Limit(
          mapRecord(work.overrides.widgets, factoryWidgetV1FromV2),
        );
  return {
    epicId: dashboard.epicId,
    kind: dashboard.kind,
    version: work?.version ?? 0,
    inherited: [...DEFAULT_FACTORY_DASHBOARD_WIDGETS],
    overrides: { widgets: overrides },
    effective: resolveEffectiveV1(DEFAULT_FACTORY_DASHBOARD_WIDGETS, overrides),
    overriddenWidgetIds: (work?.overriddenWidgetIds ?? []).filter((widgetId) =>
      Object.hasOwn(overrides, widgetId),
    ),
  };
}
