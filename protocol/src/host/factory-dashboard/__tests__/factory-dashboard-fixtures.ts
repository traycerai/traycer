import type {
  FactoryDashboardTab,
  FactoryDashboardV2,
} from "@traycer/protocol/host/factory-dashboard/dashboard-tabs";
import {
  defaultFactoryDashboardTab,
  type FactoryBuiltInTabId,
} from "@traycer/protocol/host/factory-dashboard/default-tabs";
import {
  DEFAULT_FACTORY_DASHBOARD_WIDGETS,
  type FactoryWidget,
} from "@traycer/protocol/host/factory-dashboard/widgets";
import type {
  FactoryWidgetSourceV2,
  FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard/widgets-v2";
import type {
  WorkItemHistoryEntry,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard/work-items";

function hasSource<Source extends FactoryWidgetSourceV2>(
  widget: FactoryWidgetV2,
  source: Source,
): widget is Extract<FactoryWidgetV2, { source: Source }> {
  return widget.source === source;
}

export function defaultWidget<Source extends FactoryWidgetSourceV2>(
  tabId: FactoryBuiltInTabId,
  widgetId: string,
  source: Source,
): Extract<FactoryWidgetV2, { source: Source }> {
  const widget = defaultFactoryDashboardTab(tabId).widgets.find(
    (candidate) => candidate.widgetId === widgetId,
  );
  if (widget === undefined || !hasSource(widget, source)) {
    throw new Error(`no ${source} widget ${widgetId} on ${tabId}`);
  }
  return widget;
}

export function defaultWidgetV1(widgetId: string): FactoryWidget {
  const widget = DEFAULT_FACTORY_DASHBOARD_WIDGETS.find(
    (candidate) => candidate.widgetId === widgetId,
  );
  if (widget === undefined) throw new Error(`no @1 widget ${widgetId}`);
  return widget;
}

/** A built-in tab as a new task has it. */
export function defaultTab(tabId: FactoryBuiltInTabId): FactoryDashboardTab {
  const { title, widgets } = defaultFactoryDashboardTab(tabId);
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

export function customTab(
  tabId: string,
  widgets: readonly FactoryWidgetV2[],
): FactoryDashboardTab {
  return {
    tabId,
    title: "Release",
    builtIn: false,
    version: 9,
    inherited: [],
    overrides: {
      widgets: Object.fromEntries(
        widgets.map((widget) => [widget.widgetId, widget]),
      ),
    },
    effective: [...widgets],
    overriddenWidgetIds: widgets.map((widget) => widget.widgetId),
  };
}

export function dashboardWith(
  tabs: readonly FactoryDashboardTab[],
): FactoryDashboardV2 {
  return {
    epicId: "epic-1",
    kind: "task",
    layoutVersion: 0,
    tabs: [...tabs],
    notices: [],
    previews: [],
    previewCalls: null,
    requests: [],
  };
}

export const WORK_ITEM: WorkItemSummary = {
  itemId: "item-0",
  version: 1,
  kind: "answer",
  title: "Answer",
  purpose: null,
  producer: {
    epicId: "epic-1",
    botId: null,
    agentId: "agent-1",
    agentKind: "bot",
  },
  status: "delivered",
  labels: [],
  result: null,
  createdAt: 1,
  updatedAt: 2,
  firstDeliveredAt: 2,
  iterationCount: 0,
  reports: { pending: 1, confirmedOpen: 0, resolved: 0, dismissed: 0 },
  quality: "reported",
};

export function workItemHistoryEntry(version: number): WorkItemHistoryEntry {
  return {
    version,
    transition: "iterate",
    actorKind: "bot",
    actorEpicId: "epic-1",
    statusAfter: "delivered",
    occurredAt: version,
    iterationCounted: true,
    ref: null,
  };
}
