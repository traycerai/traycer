import type {
  FactoryDashboardRequest,
  FactoryDashboardTab,
  FactoryDashboardV2,
  FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import { useCallback, useEffect, useMemo } from "react";
import { defaultFactoryDashboard } from "@/lib/factory-dashboard/dashboard-tabs";
import {
  EMPTIED_DRAFT_SETTLE_MS,
  type DraftedRequest,
} from "@/lib/factory-dashboard/drafted-requests";
import { whileForeground } from "../../../live/directory/foreground";
import type { Remote } from "../creation";
import { useDraftedRequests } from "./changes/drafts";
import { dashboards, useAnswer } from "./reads";
import { supports, useScopeLive, useTaskScope } from "./scope";

/** An agent can change the dashboard, and nothing announces it. */
const REREAD_MS = 60_000;
/** While an agent has a request, its answer is awaited. */
const REREAD_WAITING_MS = 5_000;

export interface TaskDashboard {
  /** `null` until the first answer. */
  readonly dashboard: FactoryDashboardV2 | null;
  /** The tabs its computer says the task has; `null` while it has not said. */
  readonly savedTabIds: readonly string[] | null;
  /** The person may change the tabs, and this computer can save it. */
  readonly canEdit: boolean;
  /** The person may put a built-in tab back to its default. */
  readonly canReset: (tab: FactoryDashboardTab) => boolean;
  readonly refresh: () => Promise<void>;
}

/**
 * The task's dashboard with what this computer can answer. One that saves no
 * dashboard, and an answer that cannot be read, draw the tabs every new task
 * has.
 */
export function useTaskDashboard(): TaskDashboard {
  const { remote, task, active } = useTaskScope();
  const live = useScopeLive();
  const version = remote.unaryVersion("host.factory.dashboard.get");
  const read = useAnswer(
    dashboards,
    version === null ? null : { epicId: task.id },
  );
  const saved = read.data;
  const { refresh } = read;
  const drafted = useDraftedRequests(task.id);
  const waiting = saved?.requests.some((request) => awaited(request, drafted));
  useEffect(() => {
    if (!active || version === null) return;
    return whileForeground(
      () => void refresh(),
      waiting ? REREAD_WAITING_MS : REREAD_MS,
    );
  }, [active, refresh, version, waiting]);
  const unreadable =
    version === null || (saved === null && read.error !== null);
  const keepsTabs = version !== null && version.major >= 2;
  const dashboard = useMemo(() => {
    const shown = unreadable ? defaultFactoryDashboard(task.id) : saved;
    return shown === null ? null : answerable(shown, remote);
  }, [remote, saved, task.id, unreadable]);
  const savedTabIds = useMemo(
    () =>
      keepsTabs && saved !== null ? saved.tabs.map((tab) => tab.tabId) : null,
    [keepsTabs, saved],
  );
  const editor = grantedRole(live.role) !== null;
  const canEdit =
    editor &&
    !unreadable &&
    keepsTabs &&
    supports(remote, "host.factory.dashboard.edit");
  const canResetWork =
    editor &&
    saved !== null &&
    supports(remote, "host.factory.dashboard.reset");
  const canReset = useCallback(
    (tab: FactoryDashboardTab) =>
      tab.builtIn &&
      (canEdit || (canResetWork && tab.overriddenWidgetIds.length > 0)),
    [canEdit, canResetWork],
  );
  return { dashboard, savedTabIds, canEdit, canReset, refresh };
}

/**
 * Its agent has the request, or may have it: one that has just left its draft
 * was sent, though the last read does not say so.
 */
function awaited(
  request: FactoryDashboardRequest,
  drafted: ReadonlyMap<string, DraftedRequest>,
): boolean {
  if (request.state === "sent") return true;
  return (
    request.state === "draft" &&
    !drafted.has(request.requestId) &&
    Date.now() - request.updatedAt < EMPTIED_DRAFT_SETTLE_MS
  );
}

/** The dashboard without the charts no answer can come for. */
function answerable(
  dashboard: FactoryDashboardV2,
  remote: Remote,
): FactoryDashboardV2 {
  const canAnswer = (widget: FactoryWidgetV2) => answers(remote, widget);
  const tabs = dashboard.tabs.flatMap((tab) => {
    const effective = tab.effective.filter(canAnswer);
    if (effective.length === tab.effective.length) return [tab];
    return effective.length === 0 ? [] : [{ ...tab, effective }];
  });
  return {
    ...dashboard,
    tabs: tabs.length === 0 ? dashboard.tabs : tabs,
    previews: dashboard.previews.map((preview) => ({
      ...preview,
      tabs: preview.tabs.map((tab) => ({
        ...tab,
        effective: tab.effective.filter(canAnswer),
      })),
    })),
  };
}

function answers(remote: Remote, widget: FactoryWidgetV2): boolean {
  switch (widget.source) {
    case "work":
      return true;
    case "items":
      return supports(remote, "host.work.items.list");
    case "custom":
      return supports(remote, "host.factory.metrics.custom");
    case "usage":
      return supports(remote, "host.usage.summary");
    case "sandboxes":
      return supports(remote, "host.usage.sandboxSummary");
    case "agents":
      // Without the figures of each agent, usage still has tokens and cost.
      return (
        supports(remote, "host.work.agents") ||
        supports(remote, "host.usage.summary")
      );
    case "summary":
      return (
        widget.query.of !== "usage" || supports(remote, "host.usage.summary")
      );
  }
}
