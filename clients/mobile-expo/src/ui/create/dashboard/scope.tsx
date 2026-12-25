import type {
  FactoryBuiltInTabId,
  FactoryWorkItemKind,
  FactoryWorkItemState,
  FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { DashboardPeriodRange } from "@/lib/factory-dashboard/dashboard-period";
import type { ComputerClient } from "../../../client";
import { whileForeground } from "../../../live/directory/foreground";
import { connectionOf } from "../../../live/sample/host/connection";
import { EmptyState } from "../../parts";
import { useNavigator, useStage, type TaskRef } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { useTaskLive, type TaskLive } from "../../task/live";
import type { Remote } from "../creation";
import type { TabMetrics } from "./metrics";

/** Every read on screen, so pulling down asks each question again. */
export interface ReadHub {
  join(refresh: () => Promise<void>): () => void;
  refresh(): Promise<void>;
}

function createHub(): ReadHub {
  const reads = new Set<() => Promise<void>>();
  return {
    join(refresh) {
      const entry = () => refresh();
      reads.add(entry);
      return () => {
        reads.delete(entry);
      };
    },
    refresh: () =>
      Promise.all([...reads].map((read) => read())).then(() => undefined),
  };
}

/** What every part of a dashboard screen reads, a pushed one included. */
export interface TaskScope {
  readonly computer: ComputerClient;
  readonly remote: Remote;
  readonly task: TaskRef;
  /** The screen is in front and the app is in use. */
  readonly active: boolean;
  readonly hub: ReadHub;
}

const TaskScopeContext = createContext<TaskScope | null>(null);
// Apart from the scope, since they change with everything the task does.
const LiveContext = createContext<TaskLive | null>(null);
const RowsContext = createContext<TaskLive["rows"]>([]);

export function useTaskScope(): TaskScope {
  const scope = use(TaskScopeContext);
  if (scope === null) throw new Error("a dashboard part outside its screen");
  return scope;
}

/** The task as it is now. The caller redraws whenever anything in it changes. */
export function useScopeLive(): TaskLive {
  const live = use(LiveContext);
  if (live === null) throw new Error("a dashboard part outside its screen");
  return live;
}

/** The task's chats alone, for a caller that needs nothing else of it. */
export function useScopeRows(): TaskLive["rows"] {
  return use(RowsContext);
}

/**
 * Around each screen of the dashboard: a pushed one sees no other's. A screen
 * keeps the computer it was opened with, so the connection the app has to that
 * computer now is taken from the stage.
 */
export function TaskScopeProvider({
  computer: opened,
  task,
  children,
}: {
  computer: ComputerClient;
  task: TaskRef;
  children: ReactNode;
}) {
  const { computer: staged } = useStage();
  const computer =
    connectionOf(staged)?.hostId === connectionOf(opened)?.hostId
      ? staged
      : opened;
  const remote = connectionOf(computer);
  if (remote === null || !supports(remote, "host.factory.metrics"))
    return (
      <EmptyState
        symbol="chart.bar"
        title="Dashboard is unavailable on this computer."
      />
    );
  return (
    <Provide computer={computer} remote={remote} task={task}>
      {children}
    </Provide>
  );
}

function Provide({
  computer,
  remote,
  task,
  children,
}: Pick<TaskScope, "computer" | "remote" | "task"> & { children: ReactNode }) {
  const active = useScreenActive();
  const { live } = useTaskLive(computer, task.id);
  const [hub] = useState(createHub);
  const scope = useMemo(
    () => ({ computer, remote, task, active, hub }),
    [computer, remote, task, active, hub],
  );
  return (
    <TaskScopeContext value={scope}>
      <LiveContext value={live}>
        <RowsContext value={live.rows}>{children}</RowsContext>
      </LiveContext>
    </TaskScopeContext>
  );
}

export function supports(
  remote: Remote,
  method: keyof HostRpcRegistry & string,
): boolean {
  return remote.unaryVersion(method) !== null;
}

/** Whether the open task still holds the chat, so there is one to open. */
export function useHoldsChat(chatId: string | null): boolean {
  const rows = useScopeRows();
  return chatId !== null && rows.some((row) => row.id === chatId);
}

export function useOpenChat(): (
  chatId: string,
  jump: ChatTranscriptJumpTarget | null,
) => void {
  const { task } = useTaskScope();
  const navigator = useNavigator();
  return useCallback(
    (chatId, jump) =>
      navigator.openChatId(task, chatId, jump === null ? null : { jump }),
    [navigator, task],
  );
}

/** What a `RefreshControl` needs to ask every question on screen again. */
export function usePullToRefresh(): {
  refreshing: boolean;
  onRefresh: () => void;
} {
  const { hub } = useTaskScope();
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void hub.refresh().finally(() => setRefreshing(false));
  }, [hub]);
  return { refreshing, onRefresh };
}

/** The time, kept to the minute while the screen is in front. */
export function useMinute(): number {
  const { active } = useTaskScope();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    return whileForeground(() => setNow(Date.now()), 60_000);
  }, [active]);
  return now;
}

/** What a list of the task's work is opened on. */
export interface WorkRequest {
  /** The widget's own title, for a computer that cannot show its share. */
  readonly title: string | null;
  readonly state: FactoryWorkItemState | null;
  readonly kinds: readonly FactoryWorkItemKind[] | null;
  readonly labels: readonly FactoryWorkLabel[] | null;
}

/** What every widget of the open tab reads beside its own configuration. */
export interface TabScope {
  readonly tabId: string;
  readonly range: DashboardPeriodRange;
  readonly labelFilter: readonly FactoryWorkLabel[];
  /** The answers for the tab's `work` widgets, asked for together. */
  readonly metrics: TabMetrics;
  /** Opens a built-in tab; `null` while that tab is removed. */
  readonly openerFor: (tabId: FactoryBuiltInTabId) => (() => void) | null;
  /** Opens the task's work; `null` while the Work tab is removed. */
  readonly openWork: ((request: WorkRequest) => void) | null;
  /** Shows the filter from the work list; `null` where the list has no link. */
  readonly onFilterByLabel: (() => void) | null;
  /** Asks an agent for what `note` says; `null` for one who may not. */
  readonly onAskAgent: ((note: string) => void) | null;
}

const TabScopeContext = createContext<TabScope | null>(null);
export const TabScopeProvider = TabScopeContext;

export function useTabScope(): TabScope {
  const scope = use(TabScopeContext);
  if (scope === null) throw new Error("a dashboard widget outside its tab");
  return scope;
}

/**
 * The bar a person has picked, shared by every chart of the tab. Apart from
 * the scope, so a pick redraws charts and nothing else.
 */
interface PickedDay {
  readonly day: string | null;
  readonly onPick: (day: string | null) => void;
}

const PickContext = createContext<PickedDay>({
  day: null,
  onPick: () => undefined,
});

export function usePick(): PickedDay {
  return use(PickContext);
}

export function PickProvider({ children }: { children: ReactNode }) {
  const [day, setDay] = useState<string | null>(null);
  const pick = useMemo(() => ({ day, onPick: setDay }), [day]);
  return <PickContext value={pick}>{children}</PickContext>;
}
