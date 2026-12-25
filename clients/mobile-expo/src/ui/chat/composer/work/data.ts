import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { SFSymbol } from "expo-symbols";
import type { CodexGoal } from "@traycer/protocol/host/agent/gui/codex-goal";
import type { BackgroundItem } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatManagedCommand,
  HeldManagedCommandUpdate,
} from "@traycer/protocol/host/managed-command/unary-schemas";
import type { ChatPortForward } from "@traycer/protocol/host/port-forward";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { CODEX_GOAL_STATUS_LABEL } from "@/components/chat/chat-codex-goal";
import {
  buildPinnedTodoRenderState,
  pinnedTodoSnapshotsEqual,
  type PinnedTodoSnapshot,
} from "@/components/chat/chat-pinned-todos";
import {
  courierWorkerLists,
  NO_WORKER_LISTS,
  type CourierWorkerLists,
} from "@/components/courier/courier-worker-lists";
import { chatWorkerRows } from "@/components/task-bots/task-panel/task-bots-model";
import {
  accumulatedChangeRowListsEqual,
  accumulatedDiffTotals,
  accumulatedSummarySetComplete,
  activeTurnChangeRows,
  hostAccumulatedChangeRows,
  mergeAccumulatedChangeRows,
  undeliveredHostChangeCount,
  type AccumulatedChangeRow,
} from "@/lib/chat/accumulated-change-rows";
import {
  backgroundHeaderSummary,
  backgroundSectionCounts,
  buildBackgroundTree,
  buildRememberedBackgroundNodes,
  dedupeByTaskId,
  type BackgroundTreeNode,
  type RememberedBackgroundNode,
} from "@/lib/chat/background-item-tree";
import type { DiffLineCounts } from "@/lib/file-change-diff-hunks";
import { useRegionShown } from "@/lib/layout-overrides";
import {
  chatAgentSandboxCounts,
  chatAgentSandboxes,
  chatAgentSandboxSummary,
} from "@/lib/sandboxes/chat-agent-sandboxes";
import { isWindowedTranscript } from "@/stores/chats/chat-session-store";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { Chat, ChatSession, ComputerClient } from "../../../../client";
import type { Readable } from "../../../../live/directory/plane";
import { openTask, type TaskLive } from "../../../../live/directory/task";
import { useReadable } from "../../../../live/directory/use-readable";
import { useCell } from "../../../settings/machine/cell";
import { fleetOf } from "../../../settings/machine/fleet";
import type { TaskRef } from "../../../shell/navigator";
import { useChatState } from "../../segments/cards/session";
import { useLiveTranscript } from "../../segments/context";
import { usePulls } from "./pulls";

/** The chat whose work is shown. */
export interface WorkPlace {
  readonly computer: ComputerClient;
  readonly hostId: string;
  readonly taskId: string;
  readonly task: TaskRef;
  readonly chat: Chat;
  /** What the chat is called in a sentence. */
  readonly noun: string;
  readonly detailed: boolean;
}

export type SectionKey =
  | "failed"
  | "working"
  | "files"
  | "pulls"
  | "background"
  | "sandboxes"
  | "todo"
  | "goal";

export interface WorkSection {
  readonly key: SectionKey;
  readonly name: string;
  readonly symbol: SFSymbol;
  /** What there is now, in a few words. */
  readonly words: string;
  readonly tone: "text" | "error";
  readonly active: boolean;
  readonly counts: DiffLineCounts | null;
}

const NO_ITEMS: readonly BackgroundItem[] = [];
const NO_COMMANDS: readonly ChatManagedCommand[] = [];
const NO_HELD: readonly HeldManagedCommandUpdate[] = [];
const NO_FORWARDS: readonly ChatPortForward[] = [];
const NO_CHANGES: Parameters<typeof hostAccumulatedChangeRows>[0]["changes"] =
  [];
const NO_SUMMARIES: Parameters<
  typeof hostAccumulatedChangeRows
>[0]["summaries"] = [];
const NO_TASK: Readable<TaskLive | null> = {
  get: () => null,
  subscribe: () => () => undefined,
};

/**
 * Something read from the drawn messages, the same object until it changes, so
 * a streamed word draws nothing again.
 */
function useFromMessages<T>(
  read: (messages: readonly ChatMessage[]) => T,
  same: (left: T, right: T) => boolean,
): T {
  const live = useLiveTranscript();
  const select = useMemo(() => {
    let messages: readonly ChatMessage[] | null = null;
    let held: { readonly value: T } | null = null;
    return () => {
      const next = live.get().messages;
      if (held !== null && next === messages) return held.value;
      messages = next;
      const value = read(next);
      if (held === null || !same(held.value, value)) held = { value };
      return held.value;
    };
  }, [live, read, same]);
  return useSyncExternalStore(live.subscribe, select);
}

const useActiveTurnId = (session: ChatSession | null) =>
  useChatState(session, (state) => state.activeTurn?.turnId ?? null, null);

export interface ChangedFiles {
  readonly rows: readonly AccumulatedChangeRow[];
  /** Every changed file the computer knows of, listed here yet or not. */
  readonly count: number;
  /** False while the list is still arriving. */
  readonly complete: boolean;
  readonly totals: DiffLineCounts;
}

export function useChangedFiles(session: ChatSession | null): ChangedFiles {
  const windowed = useChatState(session, isWindowedTranscript, true);
  const changes = useChatState(
    session,
    (state) => state.accumulatedFileChanges,
    NO_CHANGES,
  );
  const summaries = useChatState(
    session,
    (state) => state.accumulatedFileChangeSummaries,
    NO_SUMMARIES,
  );
  const hostChangeCount = useChatState(
    session,
    (state) => state.accumulatedFileChangeCount,
    0,
  );
  const generationSeated = useChatState(
    session,
    (state) => state.accumulatedSummaryGenerationSeated,
    false,
  );
  const assemblyStarted = useChatState(
    session,
    (state) => state.accumulatedSummaryAssemblyStarted,
    false,
  );
  const turnId = useActiveTurnId(session);
  const writing = useFromMessages(
    useCallback((messages) => activeTurnChangeRows(messages, turnId), [turnId]),
    accumulatedChangeRowListsEqual,
  );
  // Apart from the running turn's own edits, which change many times a minute.
  const held = useMemo(
    () => hostAccumulatedChangeRows({ windowed, changes, summaries }),
    [windowed, changes, summaries],
  );
  const deliveredSummaryCount = summaries.length;
  return useMemo(() => {
    const rows = mergeAccumulatedChangeRows(held, writing);
    return {
      rows,
      count:
        rows.length +
        undeliveredHostChangeCount({
          windowed,
          hostChangeCount,
          deliveredSummaryCount,
        }),
      complete: accumulatedSummarySetComplete({
        windowed,
        hostChangeCount,
        deliveredSummaryCount,
        generationSeated,
        assemblyStarted,
      }),
      totals: accumulatedDiffTotals(rows),
    };
  }, [
    windowed,
    held,
    deliveredSummaryCount,
    hostChangeCount,
    generationSeated,
    assemblyStarted,
    writing,
  ]);
}

export function useTodo(
  session: ChatSession | null,
): PinnedTodoSnapshot | null {
  const derived = useChatState(
    session,
    (state) => state.transcriptDerived,
    null,
  );
  const activeTurnId = useActiveTurnId(session);
  return useFromMessages(
    useCallback(
      (messages) => {
        if (derived === null)
          return buildPinnedTodoRenderState(messages, { kind: "derive" }).todo;
        // The computer answers for the turns that ended.
        const running = messages.filter(
          (message) =>
            message.runState !== null ||
            (activeTurnId !== null &&
              assistantRowTurnKey(message.id) === activeTurnId),
        );
        return buildPinnedTodoRenderState(running, {
          kind: "host",
          todo: derived.pinnedTodo,
          taskItems: derived.pinnedTaskTodoItems,
          activeTurnId,
        }).todo;
      },
      [derived, activeTurnId],
    ),
    pinnedTodoSnapshotsEqual,
  );
}

export interface Background {
  readonly items: readonly BackgroundItem[];
  readonly tree: readonly BackgroundTreeNode[];
  /** Shells that run, start or stop now. */
  readonly commands: readonly ChatManagedCommand[];
  readonly held: readonly HeldManagedCommandUpdate[];
  readonly forwards: readonly ChatPortForward[];
  readonly total: number;
  readonly working: boolean;
  readonly summary: string;
}

export function useBackground(session: ChatSession | null): Background {
  const listed = useChatState(
    session,
    (state) => state.backgroundItems ?? NO_ITEMS,
    NO_ITEMS,
  );
  const known = useChatState(
    session,
    (state) => state.managedCommands,
    NO_COMMANDS,
  );
  const held = useChatState(session, (state) => state.heldUpdates, NO_HELD);
  const forwards = useChatState(
    session,
    (state) => state.portForwards,
    NO_FORWARDS,
  );
  const items = useMemo(() => dedupeByTaskId(listed), [listed]);
  // A row stays under the parent it started from after that parent ends.
  const [memory, setMemory] = useState<{
    readonly items: readonly BackgroundItem[] | null;
    readonly nodes: ReadonlyMap<string, RememberedBackgroundNode>;
  }>({ items: null, nodes: new Map() });
  let { nodes } = memory;
  if (memory.items !== items) {
    nodes = buildRememberedBackgroundNodes(items, nodes);
    setMemory({ items, nodes });
  }
  return useMemo(() => {
    const tree = buildBackgroundTree(items, nodes);
    const commands = known.filter(
      (command) =>
        command.status.state === "running" ||
        command.starting === true ||
        command.stopPending === true ||
        command.statusUnknown === true,
    );
    const counts = backgroundSectionCounts({
      tree,
      runningManagedCommandIds: commands.map(({ id }) => id),
      heldManagedCommandIds: held.map(({ commandId }) => commandId),
      portForwardCount: forwards.length,
    });
    return {
      items,
      tree,
      commands,
      held,
      forwards,
      total: counts.total,
      working: counts.working,
      summary: backgroundHeaderSummary(counts),
    };
  }, [items, nodes, known, held, forwards]);
}

export function useWorkers(
  { computer, taskId, chat }: WorkPlace,
  wanted: boolean,
): CourierWorkerLists {
  const task = useReadable<TaskLive | null>(
    wanted && computer.remote !== null ? openTask(computer, taskId) : NO_TASK,
  );
  const rows = task?.rows;
  const unchecked = task?.uncheckedChatIds;
  const workers = useMemo(
    () =>
      rows === undefined || unchecked === undefined
        ? null
        : chatWorkerRows({
            chatId: chat.id,
            chats: rows,
            uncheckedChatIds: unchecked,
          }),
    [chat.id, rows, unchecked],
  );
  const activity = task?.activity;
  const failures = task?.failures;
  return useMemo(
    () =>
      workers === null || activity === undefined || failures === undefined
        ? NO_WORKER_LISTS
        : courierWorkerLists(
            { chats: workers, harnessIds: new Map() },
            activity,
            failures,
          ),
    [workers, activity, failures],
  );
}

export function useSandboxes(
  { computer, taskId, chat }: WorkPlace,
  wanted: boolean,
): readonly SandboxSummary[] {
  const { data } = useCell(wanted ? fleetOf(computer).sandboxes : null);
  return useMemo(
    () =>
      chatAgentSandboxes(
        data === null ? null : { sandboxes: data },
        taskId,
        chat.id,
      ),
    [data, taskId, chat.id],
  );
}

export function useGoal(session: ChatSession | null): CodexGoal | null {
  return useChatState(
    session,
    (state) => (state.snapshotLoaded ? state.codexGoal : null),
    null,
  );
}

const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

/** What the chat has at work or left to look at, the most urgent first. */
export function useWork(
  place: WorkPlace,
  session: ChatSession | null,
): readonly WorkSection[] {
  const loaded = useChatState(session, (state) => state.snapshotLoaded, false);
  const showsWorkers = useRegionShown("runningAgents") && place.detailed;
  const showsFiles = useRegionShown("changedFiles");
  const showsBackground = useRegionShown("background");
  const showsSandboxes = useRegionShown("sandboxes");
  const showsTodo = useRegionShown("todo");
  const showsGoal = useRegionShown("goal");
  const { working, failed } = useWorkers(place, showsWorkers);
  const files = useChangedFiles(session);
  const pulls = usePulls(place, true);
  const background = useBackground(session);
  const sandboxes = useSandboxes(place, showsSandboxes);
  const todo = useTodo(session);
  const goal = useGoal(session);
  return useMemo(() => {
    const quiet = { tone: "text", active: false, counts: null } as const;
    const sections: WorkSection[] = [];
    if (failed.length > 0)
      sections.push({
        ...quiet,
        key: "failed",
        name: "Failed workers",
        symbol: "exclamationmark.triangle.fill",
        words: `${failed.length} failed`,
        tone: "error",
      });
    if (working.length > 0)
      sections.push({
        ...quiet,
        key: "working",
        name: "Workers",
        symbol: "person.2",
        words: `${working.length} working`,
        active: true,
      });
    if (loaded && showsFiles && files.count > 0)
      sections.push({
        ...quiet,
        key: "files",
        name: "Files changed",
        symbol: "plus.forwardslash.minus",
        words: `${plural(files.count, "file")} changed`,
        counts: files.totals,
      });
    if (pulls.length > 0) {
      const failing = pulls.some(
        ({ checksRollup }) => (checksRollup?.failure ?? 0) > 0,
      );
      sections.push({
        ...quiet,
        key: "pulls",
        name: "Pull requests",
        symbol: "arrow.triangle.pull",
        words: `${plural(pulls.length, "pull request")}${failing ? ", checks failing" : ""}`,
        tone: failing ? "error" : "text",
      });
    }
    if (loaded && showsBackground && background.total > 0)
      sections.push({
        ...quiet,
        key: "background",
        name: "Background",
        symbol: "clock.arrow.circlepath",
        words: background.summary,
        active: background.working,
      });
    if (sandboxes.length > 0) {
      const counts = chatAgentSandboxCounts(sandboxes);
      sections.push({
        ...quiet,
        key: "sandboxes",
        name: "Sandboxes",
        symbol: "shippingbox",
        words: chatAgentSandboxSummary(counts),
        active: counts.moving > 0,
      });
    }
    if (loaded && showsTodo && todo !== null) {
      const done = todo.items.filter(
        ({ status }) => status === "completed",
      ).length;
      sections.push({
        ...quiet,
        key: "todo",
        name: "Todo",
        symbol: "checklist",
        words: `${done} of ${todo.items.length} done`,
      });
    }
    if (showsGoal && goal !== null)
      sections.push({
        ...quiet,
        key: "goal",
        name: "Goal",
        symbol: "target",
        words: `Goal ${CODEX_GOAL_STATUS_LABEL[goal.status].toLowerCase()}`,
        active: goal.status === "active",
      });
    return sections;
  }, [
    loaded,
    showsFiles,
    showsBackground,
    showsTodo,
    showsGoal,
    working.length,
    failed.length,
    files,
    pulls,
    background,
    sandboxes,
    todo,
    goal,
  ]);
}
