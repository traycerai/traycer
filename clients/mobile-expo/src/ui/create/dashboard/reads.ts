import type {
  FactoryCustomMetricQuery,
  FactoryWorkItemKind,
  FactoryWorkItemState,
  FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { useEffect, useMemo } from "react";
import type { DashboardPeriodRange } from "@/lib/factory-dashboard/dashboard-period";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import type { Remote } from "../creation";
import { HostRead, useHostRead, useHostReads, type Read } from "../read";
import { supports, useScopeRows, useTaskScope } from "./scope";

type Method = keyof HostRpcRegistry & string;
export type Answer<M extends Method> = ResponseOfMethod<HostRpcRegistry, M>;
type Question<M extends Method> = RequestOfMethod<HostRpcRegistry, M> & object;

export const dashboards = new HostRead("host.factory.dashboard.get", undefined);
export const factoryMetrics = new HostRead(
  "host.factory.metrics",
  USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
);
const customMetrics = new HostRead(
  "host.factory.metrics.custom",
  USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
);
const usageSummaries = new HostRead(
  "host.usage.summary",
  USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
);
const agentFigures = new HostRead(
  "host.work.agents",
  USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
);
const workItems = new HostRead("host.work.items.list", undefined);
const workItem = new HostRead("host.work.items.read", undefined);
export const sandboxCharges = new HostRead(
  "host.usage.sandboxSummary",
  undefined,
);
const chatTitles = new HostRead("epic.getChatTitle", undefined);

/** Reads `params` for the calling screen, and again when it is pulled down. */
export function useAnswer<M extends Method>(
  source: HostRead<M>,
  params: Question<M> | null,
): Read<Answer<M>> {
  const { remote, hub } = useTaskScope();
  const answer = useHostRead(source, remote, params);
  const { refresh } = answer;
  const asked = params !== null;
  useEffect(
    () => (asked ? hub.join(refresh) : undefined),
    [asked, hub, refresh],
  );
  return answer;
}

/**
 * The task's usage over the period, or over it and the one before when
 * `withPrior`. Widgets that ask for the same period share one request.
 */
export function useUsage(
  range: DashboardPeriodRange,
  { withPrior, enabled }: { withPrior: boolean; enabled: boolean },
): Read<Answer<"host.usage.summary">> {
  const { remote, task } = useTaskScope();
  const params = {
    timezone: getViewerTimeZone(),
    windowDays: range.windowDays * (withPrior ? 2 : 1),
    epicId: task.id,
    owner: null,
  };
  return useAnswer(
    usageSummaries,
    enabled && supports(remote, "host.usage.summary")
      ? range.wholeTask
        ? { ...params, window: "epic" as const }
        : params
      : null,
  );
}

/** One chat's own usage over its whole life. */
export function useChatUsage(
  chatId: string,
): Read<Answer<"host.usage.summary">> {
  return useAnswer(usageSummaries, {
    timezone: getViewerTimeZone(),
    windowDays: 30,
    epicId: null,
    chatId,
    window: "epic",
    owner: null,
  });
}

export function useAgentFigures(
  range: DashboardPeriodRange,
  enabled: boolean,
): Read<Answer<"host.work.agents">> {
  const { task } = useTaskScope();
  return useAnswer(
    agentFigures,
    enabled
      ? {
          epicId: task.id,
          timezone: getViewerTimeZone(),
          windowDays: range.windowDays,
          window: range.wholeTask ? "epic" : null,
        }
      : null,
  );
}

/** One custom metric over the period, at the version its widget is pinned to. */
export function useCustomMetric(
  range: DashboardPeriodRange,
  query: FactoryCustomMetricQuery,
  enabled: boolean,
): Read<Answer<"host.factory.metrics.custom">> {
  const { task } = useTaskScope();
  return useAnswer(
    customMetrics,
    enabled
      ? {
          epicId: task.id,
          timezone: getViewerTimeZone(),
          windowDays: range.windowDays,
          query: {
            ...query,
            labels: query.labels === null ? null : [...query.labels],
          },
        }
      : null,
  );
}

/**
 * Whether the computer lists by delivery and by state, and counts what it
 * lists. An older one lists by last update alone.
 */
export function countsWork(remote: Remote): boolean {
  const version = remote.unaryVersion("host.work.items.list");
  return version !== null && version.major >= 2;
}

export interface WorkQuestion {
  readonly windowDays: number;
  readonly basis: "delivered" | "updated";
  readonly state: FactoryWorkItemState | null;
  readonly kinds: readonly FactoryWorkItemKind[] | null;
  readonly labels: readonly FactoryWorkLabel[] | null;
  readonly limit: number;
  readonly enabled: boolean;
}

/**
 * The task's work items of the period, newest first. A computer that cannot
 * list by delivery is asked for the items it changed; one that cannot filter
 * by state is not asked, since it would answer every item.
 */
export function useWorkItems(
  question: WorkQuestion,
): Read<Answer<"host.work.items.list">> {
  const { remote, task } = useTaskScope();
  const counted = countsWork(remote);
  const { kinds, labels, state } = question;
  return useAnswer(
    workItems,
    question.enabled &&
      supports(remote, "host.work.items.list") &&
      (counted || state === null)
      ? {
          epicId: task.id,
          timezone: getViewerTimeZone(),
          windowDays: question.windowDays,
          kinds: kinds === null ? null : [...kinds],
          labels: labels === null ? null : [...labels],
          limit: question.limit,
          cursor: null,
          basis: counted ? question.basis : "updated",
          state,
          producerAgentId: null,
          search: null,
        }
      : null,
  );
}

export function useWorkItem(
  itemId: string,
): Read<Answer<"host.work.items.read">> {
  const { task } = useTaskScope();
  return useAnswer(workItem, { epicId: task.id, itemId });
}

/**
 * An agent's name: the task's own row of it, else what the account may read.
 * `null` for one this person may not know.
 */
export function useAgentName(
  epicId: string | null,
  agentId: string | null,
): string | null {
  const { remote, task } = useTaskScope();
  const rows = useScopeRows();
  const here = epicId === task.id;
  const held =
    agentId === null || !here
      ? undefined
      : rows.find((row) => row.id === agentId);
  const own = held?.title.trim() ?? "";
  const { data } = useHostRead(
    chatTitles,
    remote,
    epicId !== null &&
      agentId !== null &&
      own === "" &&
      supports(remote, "epic.getChatTitle")
      ? { taskId: epicId, chatId: agentId }
      : null,
  );
  if (own !== "") return own;
  const title = data?.chat?.title ?? "";
  return title === "" ? null : title;
}

/** The names of several agents of the task, by id, as far as they are known. */
export function useAgentNames(
  agentIds: readonly string[],
): ReadonlyMap<string, string> {
  const { remote, task } = useTaskScope();
  const rows = useScopeRows();
  const own = useMemo(
    () =>
      new Map(
        rows.flatMap((row) => {
          const title = row.title.trim();
          return title === "" ? [] : [[row.id, title] as const];
        }),
      ),
    [rows],
  );
  const unknown = supports(remote, "epic.getChatTitle")
    ? agentIds.filter((id) => !own.has(id))
    : [];
  const answers = useHostReads(
    chatTitles,
    remote,
    unknown.map((chatId) => ({ taskId: task.id, chatId })),
  );
  return new Map([
    ...own,
    ...unknown.flatMap((id, index) => {
      const title = answers.at(index)?.data?.chat?.title ?? "";
      return title === "" ? [] : [[id, title] as const];
    }),
  ]);
}
