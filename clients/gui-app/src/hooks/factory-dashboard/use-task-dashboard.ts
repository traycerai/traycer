import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  DEFAULT_FACTORY_DASHBOARD_TABS,
  type FactoryBuiltInTabId,
  type FactoryDashboardTab,
  type FactoryDashboardV2,
  type FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard";
import { useFactoryDashboardQuery } from "@/hooks/factory-dashboard/use-factory-dashboard-query";
import {
  useHostMethodSchemaVersion,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";
import { useUsageSummarySupported } from "@/hooks/usage-analytics/use-usage-summary-support";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { defaultFactoryDashboard } from "@/lib/factory-dashboard/dashboard-tabs";
import type { HostRpcRegistry } from "@/lib/host";

export interface TaskDashboard {
  /** `null` until the first answer. */
  readonly dashboard: FactoryDashboardV2 | null;
  /** The tabs its computer says the task has; `null` while it has not said. */
  readonly savedTabIds: readonly string[] | null;
  /** The person may change the tabs, and this computer can save it. */
  readonly canEdit: boolean;
  /**
   * The person may put a built-in tab back to its default. A computer from
   * before tabs can still do that for Work, once its charts were changed.
   */
  readonly canReset: (tab: FactoryDashboardTab) => boolean;
}

/**
 * The task's dashboard with what this computer can answer. One without tabs
 * of its own draws Overview, Work and Usage, Work with the task's saved
 * charts; one that saves no dashboard, and an answer that cannot be read,
 * draw the three as every new task has them.
 */
export function useTaskDashboard(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string;
  readonly epicId: string;
  readonly enabled: boolean;
}): TaskDashboard {
  const { epicId, hostId } = input;
  const version = useHostMethodSchemaVersion(
    hostId,
    "host.factory.dashboard.get",
  );
  const edits = useHostSupportsMethod(hostId, "host.factory.dashboard.edit");
  const resets = useHostSupportsMethod(hostId, "host.factory.dashboard.reset");
  const editor = isEditableRole(useEpicPermissionRole());
  const canAnswer = useAnswerableWidget(hostId);
  const query = useFactoryDashboardQuery({
    client: input.client,
    epicId,
    enabled: input.enabled && version !== null,
  });
  const saved = query.data ?? null;
  const unreadable = version === null || (saved === null && query.isError);
  const keepsTabs = version !== null && version.major >= 2;
  const dashboard = useMemo(() => {
    const read = unreadable ? defaultFactoryDashboard(epicId) : saved;
    if (read === null) return null;
    const tabs = read.tabs.flatMap((tab) => answerableTab(tab, canAnswer));
    const previews = read.previews.map((preview) => ({
      ...preview,
      tabs: preview.tabs.map((tab) => ({
        ...tab,
        effective: tab.effective.filter(canAnswer),
      })),
    }));
    return { ...read, tabs: tabs.length === 0 ? read.tabs : tabs, previews };
  }, [canAnswer, epicId, saved, unreadable]);
  const savedTabIds = useMemo(
    () =>
      keepsTabs && saved !== null ? saved.tabs.map((tab) => tab.tabId) : null,
    [keepsTabs, saved],
  );
  const canEdit = editor && edits && !unreadable && keepsTabs;
  const canResetWork = editor && resets && saved !== null;
  return {
    dashboard,
    savedTabIds,
    canEdit,
    canReset: (tab) =>
      tab.builtIn &&
      (canEdit || (canResetWork && tab.overriddenWidgetIds.length > 0)),
  };
}

/** Which widgets a computer has a method to answer, and so may be drawn. */
function useAnswerableWidget(
  hostId: string,
): (widget: FactoryWidgetV2) => boolean {
  const usage = useUsageSummarySupported(hostId);
  const items = useHostSupportsMethod(hostId, "host.work.items.list");
  const custom = useHostSupportsMethod(hostId, "host.factory.metrics.custom");
  const sandboxes = useHostSupportsMethod(hostId, "host.usage.sandboxSummary");
  const agents = useHostSupportsMethod(hostId, "host.work.agents");
  return useMemo(
    () => (widget) => {
      switch (widget.source) {
        case "work":
          return true;
        case "items":
          return items;
        case "custom":
          return custom;
        case "usage":
          return usage;
        case "sandboxes":
          return sandboxes;
        case "agents":
          // Without the per-agent figures, usage still has tokens and cost.
          return agents || usage;
        case "summary":
          return widget.query.of === "usage" ? usage : true;
      }
    },
    [agents, custom, items, sandboxes, usage],
  );
}

/** The tab without the charts no answer can come for, or no tab at all. */
function answerableTab(
  tab: FactoryDashboardTab,
  canAnswer: (widget: FactoryWidgetV2) => boolean,
): readonly FactoryDashboardTab[] {
  const effective = tab.effective.filter(canAnswer);
  if (effective.length === tab.effective.length) return [tab];
  return effective.length === 0 ? [] : [{ ...tab, effective }];
}

/**
 * Whether the task still has a built-in tab, for the ways in to it. True
 * until the dashboard is read, so an entry leaves once and never blinks in.
 */
export function useHasDashboardTab(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly epicId: string;
  readonly tabId: FactoryBuiltInTabId;
}): boolean {
  const version = useHostMethodSchemaVersion(
    input.hostId,
    "host.factory.dashboard.get",
  );
  const query = useFactoryDashboardQuery({
    client: input.client,
    epicId: input.epicId,
    enabled: version !== null,
  });
  const tabs = query.data?.tabs ?? DEFAULT_FACTORY_DASHBOARD_TABS;
  return tabs.some((tab) => tab.tabId === input.tabId);
}
