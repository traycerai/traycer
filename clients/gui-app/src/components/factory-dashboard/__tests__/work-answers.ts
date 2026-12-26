/**
 * What the Work tests need beside `dashboard-figures-fixture` and
 * `dashboard-host-fixture`: a list over items of a case's own, and the agents
 * of another task.
 */
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  HostWorkItemsListRequestV20,
  HostWorkItemsListResponseV20,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import {
  DASHBOARD_AGENTS,
  DASHBOARD_EPIC_ID,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import { workItemFixture } from "@/lib/factory-dashboard/__tests__/factory-work-fixtures";
import type { HostRpcRegistry } from "@/lib/host";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** An item of the task, first delivered `daysAgo` days ago. */
export function deliveredItem(
  title: string,
  daysAgo: number,
  overrides: Partial<WorkItemSummary>,
): WorkItemSummary {
  const at = Date.now() - daysAgo * DAY_MS;
  return workItemFixture({
    itemId: title,
    title,
    producer: {
      epicId: DASHBOARD_EPIC_ID,
      botId: null,
      agentId: "agent-boot",
      agentKind: "thread",
    },
    createdAt: at,
    updatedAt: at,
    firstDeliveredAt: at,
    ...overrides,
  });
}

/**
 * `host.work.items.list@2` over `items`, for the state, the period and the
 * pages: open defects whatever their date, everything else of the period.
 */
export function listOver(
  items: readonly WorkItemSummary[],
  request: HostWorkItemsListRequestV20,
): HostWorkItemsListResponseV20 {
  const from = Date.now() - request.windowDays * DAY_MS;
  const inPeriod = items.filter((item) => (item.firstDeliveredAt ?? 0) >= from);
  const revised = inPeriod.filter((item) => item.iterationCount > 0);
  const open = items.filter((item) => item.reports.confirmedOpen > 0);
  const fixed = inPeriod.filter(
    (item) => item.reports.resolved > 0 && item.reports.confirmedOpen === 0,
  );
  const listed = {
    all: inPeriod,
    revised,
    open_defect: open,
    fixed_defect: fixed,
  }[request.state ?? "all"];
  const start = request.cursor === null ? 0 : Number(request.cursor);
  const end = start + request.limit;
  return {
    items: listed.slice(start, end),
    nextCursor: end < listed.length ? String(end) : null,
    counts: {
      all: inPeriod.length,
      revised: revised.length,
      openDefects: open.length,
      fixedDefects: fixed.length,
    },
  };
}

export const OTHER_TASK_ID = "epic-other";
/** The one agent of the other task whose title the viewer may read. */
export const READABLE_ELSEWHERE = {
  agentId: "agent-elsewhere",
  title: "Release train",
};

/** An agent there whose title is still on its way. */
export const UNANSWERED_ELSEWHERE = "agent-unanswered";

/** Titles by the task asked about; `onAsk` hears which task that was. */
export function titlesByTask(
  onAsk: (taskId: string) => void,
): MockHandlerMap<HostRpcRegistry> {
  return {
    "epic.getChatTitle": ({ taskId, chatId }) => {
      onAsk(taskId);
      if (chatId === UNANSWERED_ELSEWHERE) return new Promise(() => undefined);
      const agents =
        taskId === DASHBOARD_EPIC_ID ? DASHBOARD_AGENTS : [READABLE_ELSEWHERE];
      const agent = agents.find((entry) => entry.agentId === chatId);
      return { chat: agent === undefined ? null : { title: agent.title } };
    },
  };
}
