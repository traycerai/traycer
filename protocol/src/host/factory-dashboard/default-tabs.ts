import {
  DEFAULT_FACTORY_DASHBOARD_WIDGETS,
  type FactoryWidget,
} from "@traycer/protocol/host/factory-dashboard/widgets";
import type { FactoryWidgetV2 } from "@traycer/protocol/host/factory-dashboard/widgets-v2";

/**
 * The three tabs every task starts with, `d-overview`, `d-work` and
 * `d-usage`. They are data like any other tab: a person or an agent can
 * rename, move, change or remove them. Their ids are reserved, so a tab
 * an agent adds is never mistaken for one of them, and "Reset this tab to
 * default" exists only for them.
 */

export const FACTORY_BUILT_IN_TAB_IDS = ["overview", "work", "usage"] as const;
export type FactoryBuiltInTabId = (typeof FACTORY_BUILT_IN_TAB_IDS)[number];

export function isFactoryBuiltInTabId(
  tabId: string,
): tabId is FactoryBuiltInTabId {
  return FACTORY_BUILT_IN_TAB_IDS.some((builtIn) => builtIn === tabId);
}

function v1Widget(widgetId: string): FactoryWidget {
  const widget = DEFAULT_FACTORY_DASHBOARD_WIDGETS.find(
    (candidate) => candidate.widgetId === widgetId,
  );
  if (widget === undefined) throw new Error(`no @1 default ${widgetId}`);
  return widget;
}

/**
 * Work's charts that are the same as `@1`'s keep `@1`'s widget ids and
 * queries, so an override saved before tabs still replaces the right chart.
 */
function sameAsV1(
  widgetId: string,
  changes: Pick<FactoryWidgetV2, "title" | "layout">,
): FactoryWidgetV2 {
  const widget = v1Widget(widgetId);
  if (widget.source !== "work") {
    throw new Error(`@1 default ${widgetId} is not a work widget`);
  }
  return { ...widget, ...changes };
}

const OVERVIEW_WIDGETS: readonly FactoryWidgetV2[] = [
  {
    widgetId: "workSummary",
    title: null,
    source: "summary",
    query: { of: "work" },
    visualization: "stat",
    layout: { order: 0, span: 2, hidden: false },
  },
  {
    widgetId: "usageSummary",
    title: null,
    source: "summary",
    query: { of: "usage" },
    visualization: "stat",
    layout: { order: 1, span: 2, hidden: false },
  },
  {
    widgetId: "byAgent",
    title: "By agent",
    source: "agents",
    query: {
      columns: [
        "delivered",
        "revised",
        "openDefects",
        "cost",
        "costPerDelivery",
      ],
      sortBy: "attention",
      limit: 10,
    },
    visualization: "table",
    layout: { order: 2, span: 4, hidden: false },
  },
  {
    widgetId: "recentWork",
    title: null,
    source: "items",
    query: {
      kinds: null,
      labels: null,
      limit: 5,
      columns: ["agent", "revisions", "openDefects", "delivered"],
      sortBy: "delivered",
      state: null,
    },
    visualization: "table",
    layout: { order: 3, span: 4, hidden: false },
  },
];

const WORK_WIDGETS: readonly FactoryWidgetV2[] = [
  sameAsV1("headlineDeliveries", {
    title: "Delivered",
    layout: { order: 0, span: 1, hidden: false },
  }),
  {
    widgetId: "openDefects",
    title: "Open defects",
    source: "items",
    query: {
      kinds: null,
      labels: null,
      limit: 10,
      columns: ["agent", "revisions", "openDefects", "delivered"],
      sortBy: "delivered",
      state: "open_defect",
    },
    visualization: "stat",
    layout: { order: 1, span: 1, hidden: false },
  },
  {
    widgetId: "revised",
    title: "Revised",
    source: "items",
    query: {
      kinds: null,
      labels: null,
      limit: 10,
      columns: ["agent", "revisions", "openDefects", "delivered"],
      sortBy: "delivered",
      state: "revised",
    },
    visualization: "stat",
    layout: { order: 2, span: 1, hidden: false },
  },
  sameAsV1("costPerDelivery", {
    title: "Cost per delivery",
    layout: { order: 3, span: 1, hidden: false },
  }),
  sameAsV1("firstDeliveries", {
    title: "Deliveries per day by kind",
    layout: { order: 4, span: 4, hidden: false },
  }),
  {
    widgetId: "recentWork",
    title: null,
    source: "items",
    query: {
      kinds: null,
      labels: null,
      limit: 10,
      columns: ["agent", "revisions", "openDefects", "delivered"],
      sortBy: "delivered",
      state: null,
    },
    visualization: "table",
    layout: { order: 5, span: 4, hidden: false },
  },
];

function usageStat(
  widgetId: string,
  title: string,
  metric: "usage.cost" | "usage.tokens" | "usage.output" | "usage.cacheSavings",
  order: number,
): FactoryWidgetV2 {
  return {
    widgetId,
    title,
    source: "usage",
    query: { metric, bucket: "total", groupBy: null },
    visualization: "stat",
    layout: { order, span: 1, hidden: false },
  };
}

const USAGE_WIDGETS: readonly FactoryWidgetV2[] = [
  usageStat("modelCost", "Est. model cost", "usage.cost", 0),
  usageStat("tokens", "Tokens", "usage.tokens", 1),
  usageStat("output", "Output", "usage.output", 2),
  usageStat("cacheSavings", "Cache savings", "usage.cacheSavings", 3),
  {
    widgetId: "costPerDay",
    title: null,
    source: "usage",
    query: { metric: "usage.cost", bucket: "day", groupBy: "harness" },
    visualization: "timeseries",
    layout: { order: 4, span: 4, hidden: false },
  },
  {
    widgetId: "usageByAgent",
    title: "By agent",
    source: "agents",
    query: {
      columns: ["turns", "tokens", "costByDay", "cost"],
      sortBy: "cost",
      limit: 10,
    },
    visualization: "table",
    layout: { order: 5, span: 4, hidden: false },
  },
  {
    widgetId: "sandboxes",
    title: "Sandboxes",
    source: "sandboxes",
    query: { sortBy: "charge", limit: 10 },
    visualization: "stat",
    layout: { order: 6, span: 4, hidden: false },
  },
];

export interface FactoryBuiltInTabDefault {
  readonly tabId: FactoryBuiltInTabId;
  readonly title: string;
  readonly widgets: readonly FactoryWidgetV2[];
}

/** What a new task's dashboard holds, in tab order. */
export const DEFAULT_FACTORY_DASHBOARD_TABS: readonly FactoryBuiltInTabDefault[] =
  [
    { tabId: "overview", title: "Overview", widgets: OVERVIEW_WIDGETS },
    { tabId: "work", title: "Work", widgets: WORK_WIDGETS },
    { tabId: "usage", title: "Usage", widgets: USAGE_WIDGETS },
  ];

export function defaultFactoryDashboardTab(
  tabId: FactoryBuiltInTabId,
): FactoryBuiltInTabDefault {
  const tab = DEFAULT_FACTORY_DASHBOARD_TABS.find(
    (candidate) => candidate.tabId === tabId,
  );
  if (tab === undefined) throw new Error(`no default tab ${tabId}`);
  return tab;
}
