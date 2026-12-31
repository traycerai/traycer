import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
} from "react";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
  type MobileTileSelection,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import {
  sameChatIdentity,
  tileChatIdentity,
  type ChatIdentity,
} from "@/components/task-bots/chat-authority";
import {
  useChatFailures,
  useChatUnreadReplies,
  type ChatFailureEntity,
} from "@/components/notifications/notification-indicator-context";
import { useInstalledAppTileFormWhen } from "@/hooks/ui/use-installed-app-level2-form";
import { useIsMobileViewportWhen } from "@/hooks/ui/use-mobile-viewport";

import { EMPTY_CHAT_RECORD_STARTERS } from "@/stores/epics/open-epic/chat-record-starters";
import {
  useMaybeEpicStore,
  useEpicStore,
  useMaybeEpicStoreWhen,
} from "@/hooks/use-epic-store";
import { useChatsDrawnAhead } from "@/providers/open-chat-rows-context";
import { censusOf, type TaskChatCensus } from "@/lib/bots-in-tasks";
import {
  EMPTY_EPIC_AGENT_ACTIVITY,
  type EpicAgentActivity,
} from "@/lib/agent-activity";
import { isPhoneLayoutOnly } from "@/lib/mobile-app";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  makeSelectPanelFrontTile,
  type PanelTileSource,
} from "@/stores/task-bots/panel-front-tile";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  EMPTY_PROJECTED_SLICES,
  type ChatProjection,
  type ChatsSlice,
} from "@/stores/epics/open-epic/types";
import { changedRows } from "@/stores/epics/open-epic/runtime/changed-rows";
import { keepHeldValues } from "@/stores/epics/open-epic/runtime/keep-held-values";
import { collectPanes, findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import {
  isPublishedChatTileRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
  type MobileSecondaryTile,
} from "@/stores/epics/canvas/types";
import { useNeedsYouPrompts } from "@/stores/task-bots/needs-you-prompts";
import type { NeedsYouPrompt } from "@/stores/task-bots/needs-you-prompts";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  archivedTaskBots,
  botGroup,
  needsYouByChat,
  summarizeTaskBots,
  taskAgentsOutsideBots,
  taskBotAgents,
  summariesWithRow,
  taskChatRowOf,
  type ArchivedTaskBot,
  type BotGroup,
  type TaskAgentRow,
  type TaskBotAgents,
  type TaskBotSummary,
  type TaskChatRow,
  threadsOf,
  writtenThreadsOnly,
} from "./task-bots-model";
import { useFirstTaskBot } from "./use-first-task-bot";
import {
  taskChatCensus,
  uncheckedTaskChatIds,
} from "@/lib/bots-in-tasks/task-chat-census";

const rowsByChats = new WeakMap<
  ChatsSlice,
  {
    readonly starters: Readonly<Record<string, string>>;
    readonly rows: ReadonlyArray<TaskChatRow>;
  }
>();
/** Each chat's row, the same one while the chat and the starters are. */
const rowByChat = new WeakMap<
  ChatProjection,
  {
    readonly starters: Readonly<Record<string, string>>;
    readonly row: TaskChatRow;
  }
>();
/**
 * The last rows read for each list of chat ids, which stays the same list
 * until a chat comes or goes: a change to one chat replaces its row alone.
 */
const lastRowsByIds = new WeakMap<
  readonly string[],
  {
    readonly byId: ChatsSlice["byId"];
    readonly starters: Readonly<Record<string, string>>;
    readonly rows: ReadonlyArray<TaskChatRow>;
  }
>();
const entitiesByRows = new WeakMap<
  ReadonlyArray<TaskChatRow>,
  Map<string, ReadonlyArray<ChatFailureEntity>>
>();
const NO_FAILURE_ENTITIES: ReadonlyArray<ChatFailureEntity> = [];
const NO_NEEDS_YOU: ReadonlyMap<string, NeedsYouReason> = new Map();
const needsYouByPrompts = new WeakMap<
  ReadonlyArray<NeedsYouPrompt>,
  Map<string, ReadonlyMap<string, NeedsYouReason>>
>();
const needsYouByRows = new WeakMap<
  ReadonlyArray<TaskChatRow>,
  Map<string, ReadonlyMap<string, NeedsYouReason>>
>();

function sameNeedsYou(
  left: ReadonlyMap<string, NeedsYouReason>,
  right: ReadonlyMap<string, NeedsYouReason>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [id, reason] of left) {
    if (right.get(id) !== reason) return false;
  }
  return true;
}

/**
 * Consumers of the same rows need the same map for sharedTaskDerivation.
 * Keeping an equal map per consumer would carry separate empty maps into
 * the first render with chats.
 */
export function useTaskNeedsYou(
  taskId: string,
  rows: ReadonlyArray<TaskChatRow>,
): ReadonlyMap<string, NeedsYouReason> {
  const prompts = useNeedsYouPrompts(taskId);
  return useMemo(() => {
    // Empty prompts are shared for the lifetime of the window. Never
    // accumulate task ids under that permanent key.
    if (rows.length === 0 || prompts.length === 0) return NO_NEEDS_YOU;
    let byTask = needsYouByPrompts.get(prompts);
    if (byTask === undefined) {
      byTask = new Map();
      needsYouByPrompts.set(prompts, byTask);
    }
    let next = byTask.get(taskId);
    if (next === undefined) {
      next = needsYouByChat(prompts, taskId);
      byTask.set(taskId, next);
    }
    let shared = needsYouByRows.get(rows);
    if (shared === undefined) {
      shared = new Map();
      needsYouByRows.set(rows, shared);
    }
    const previous = shared.get(taskId);
    if (previous !== undefined && sameNeedsYou(previous, next)) return previous;
    shared.set(taskId, next);
    return next;
  }, [prompts, rows, taskId]);
}

interface SummaryCaches {
  readonly byRows: WeakMap<
    ReadonlyArray<TaskChatRow>,
    {
      readonly inputs: readonly unknown[];
      readonly result: ReadonlyArray<TaskBotSummary>;
    }
  >;
  /** The last bots derived for each census, which a changed chat leaves as it is. */
  readonly lastByCensus: WeakMap<
    TaskChatCensus,
    {
      readonly rows: ReadonlyArray<TaskChatRow>;
      readonly inputs: readonly unknown[];
      readonly bots: ReadonlyArray<TaskBotSummary>;
    }
  >;
}
const summaryCaches: SummaryCaches = {
  byRows: new WeakMap(),
  lastByCensus: new WeakMap(),
};
/** Apart from `summaryCaches`: one task can have readers of both at once. */
const failedCountCaches: SummaryCaches = {
  byRows: new WeakMap(),
  lastByCensus: new WeakMap(),
};
const NO_ROWS: ReadonlyArray<TaskChatRow> = [];
const agentsByRows = new WeakMap<
  ReadonlyArray<TaskChatRow>,
  {
    readonly inputs: readonly unknown[];
    readonly result: ReadonlyArray<TaskBotAgents>;
  }
>();
const outsideByRows = new WeakMap<
  ReadonlyArray<TaskChatRow>,
  {
    readonly inputs: readonly unknown[];
    readonly result: ReadonlyArray<TaskAgentRow>;
  }
>();
const archivedByRows = new WeakMap<
  ReadonlyArray<TaskChatRow>,
  {
    readonly inputs: readonly unknown[];
    readonly result: ReadonlyArray<ArchivedTaskBot>;
  }
>();
const NO_CHAT_IDS: readonly string[] = [];
const EMPTY_TASK_CENSUS = censusOf({
  chatIds: NO_CHAT_IDS,
  uncheckedChatIds: NO_CHAT_IDS,
});
const NO_ARCHIVED_BOTS: ReadonlyArray<ArchivedTaskBot> = [];

function sharedTaskDerivation<T>(
  cache: WeakMap<
    ReadonlyArray<TaskChatRow>,
    { readonly inputs: readonly unknown[]; readonly result: T }
  >,
  rows: ReadonlyArray<TaskChatRow>,
  inputs: readonly unknown[],
  derive: () => T,
): T {
  if (rows.length === 0) return derive();
  const cached = cache.get(rows);
  if (
    cached !== undefined &&
    inputs.every((input, index) => Object.is(input, cached.inputs[index]))
  ) {
    return cached.result;
  }
  const result = derive();
  cache.set(rows, { inputs, result });
  return result;
}

/** The open task's chats, as rows. */
export function useOpenTaskChatRows(): ReadonlyArray<TaskChatRow> {
  return useTaskChatRowsWhen(true);
}

export function useTaskChatRowsWhen(
  enabled: boolean,
): ReadonlyArray<TaskChatRow> {
  const chats = useMaybeEpicStoreWhen(
    (state) => state.chats,
    EMPTY_PROJECTED_SLICES.chats,
    enabled,
  );
  const starters = useMaybeEpicStoreWhen(
    (state) => state.chatRecordStarters,
    EMPTY_CHAT_RECORD_STARTERS,
    enabled,
  );
  return useMemo(() => taskChatRows(chats, starters), [chats, starters]);
}

/**
 * A task's `chats` as rows, its starters read from `starters`: the same rows
 * for the same slices, whoever reads them.
 */
export function taskChatRows(
  chats: ChatsSlice,
  starters: Readonly<Record<string, string>>,
): ReadonlyArray<TaskChatRow> {
  const cached = rowsByChats.get(chats);
  if (cached !== undefined && cached.starters === starters) {
    return cached.rows;
  }
  const { allIds, byId } = chats;
  const last = lastRowsByIds.get(allIds);
  const changed =
    last !== undefined && last.starters === starters
      ? changedRows(last.byId, byId)
      : null;
  const rows =
    last === undefined || changed === null
      ? allIds.flatMap((id) =>
          Object.hasOwn(byId, id) ? [heldChatRow(byId[id], starters)] : [],
        )
      : rowsWithChanges(last.rows, changed, (id) =>
          heldChatRow(byId[id], starters),
        );
  lastRowsByIds.set(allIds, { byId, starters, rows });
  rowsByChats.set(chats, { starters, rows });
  return rows;
}

function heldChatRow(
  chat: ChatProjection,
  starters: Readonly<Record<string, string>>,
): TaskChatRow {
  const held = rowByChat.get(chat);
  if (held !== undefined && held.starters === starters) return held.row;
  const row = taskChatRowOf(chat, starters);
  rowByChat.set(chat, { starters, row });
  return row;
}

/** `held` with the rows of `changed` read again; `held` itself if all read the same. */
function rowsWithChanges(
  held: ReadonlyArray<TaskChatRow>,
  changed: ReadonlyArray<string>,
  read: (id: string) => TaskChatRow,
): ReadonlyArray<TaskChatRow> {
  const ids = new Set(changed);
  const rows = held.map((row) =>
    ids.has(row.id) ? keepHeldValues(row, read(row.id)) : row,
  );
  if (rows.every((row, index) => row === held[index])) return held;
  const sameEntities = rows.every((row, index) =>
    sameFailureEntity(held[index], row),
  );
  const entities = entitiesByRows.get(held);
  if (sameEntities && entities !== undefined)
    entitiesByRows.set(rows, entities);
  return rows;
}

/** Whether two rows of a chat are read for a failure alike, or both not at all. */
function sameFailureEntity(left: TaskChatRow, right: TaskChatRow): boolean {
  return (
    left.hostId === right.hostId &&
    (left.archivedAt === null) === (right.archivedAt === null)
  );
}

/** How many changed chats are worth carrying over one by one. */
const FEW_CHANGED_ROWS = 16;

/**
 * The task's bots, derived again only when a change can move more than a
 * chat's own line: a new title replaces that chat's row in the last answer. A
 * bot that reads as it did before stays the same object either way.
 */
function heldSummaries(
  held: {
    readonly lastByCensus: SummaryCaches["lastByCensus"];
    readonly census: TaskChatCensus;
  },
  rows: ReadonlyArray<TaskChatRow>,
  inputs: readonly unknown[],
  derive: () => ReadonlyArray<TaskBotSummary>,
): ReadonlyArray<TaskBotSummary> {
  const { lastByCensus, census } = held;
  const last = lastByCensus.get(census);
  const sameInputs =
    last !== undefined &&
    inputs.every((input, index) => Object.is(input, last.inputs[index]));
  const bots =
    (sameInputs ? carriedSummaries(last.bots, last.rows, rows) : null) ??
    keepHeldValues(last?.bots, derive());
  lastByCensus.set(census, { rows, inputs, bots });
  return bots;
}

function carriedSummaries(
  bots: ReadonlyArray<TaskBotSummary>,
  held: ReadonlyArray<TaskChatRow>,
  rows: ReadonlyArray<TaskChatRow>,
): ReadonlyArray<TaskBotSummary> | null {
  if (held.length !== rows.length) return null;
  const moved = rows.flatMap((row, index) =>
    row === held[index] ? [] : [index],
  );
  if (moved.length > FEW_CHANGED_ROWS) return null;
  let carried: ReadonlyArray<TaskBotSummary> | null = bots;
  for (const index of moved) {
    if (carried === null) return null;
    carried = summariesWithRow(carried, held[index], rows[index]);
  }
  return carried;
}

/**
 * What a reading of the open task's chats needs beside their rows: the chats
 * not checked yet. None before the task's session opens.
 */
export function useOpenTaskHoldings(): {
  readonly uncheckedChatIds: ReadonlyArray<string>;
} {
  const uncheckedChatIds = useMaybeEpicStore(uncheckedTaskChatIds, NO_CHAT_IDS);
  return { uncheckedChatIds };
}

/**
 * Starts each thread among `bots` this device has not met yet as read, once
 * the task's own list is in.
 */
export function useMeetThreads(bots: ReadonlyArray<TaskBotSummary>): void {
  const meetThreads = useThreadReadStore((state) => state.meetThreads);
  const ahead = useChatsDrawnAhead();
  useEffect(() => {
    if (!ahead) meetThreads(threadsOf(bots).map((thread) => thread.chat));
  }, [ahead, bots, meetThreads]);
}

/**
 * The classic per-chat failure of each of a task's chats that is not
 * archived, each read under its own host; a chat with no host is not read.
 * Keyed by `chatFailureKey`. Only the chat's own archive state excludes
 * it here. A worker's failure can keep its archived starter visible.
 */
export function useTaskChatFailures(
  taskId: string,
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyMap<string, boolean> {
  const entities = useTaskChatEntities(taskId, chats);
  return heldFailures(entities, useChatFailures(entities));
}

/**
 * Whether a bot sent the person a message they have not read in each of a
 * task's chats that is not archived, read as {@link useTaskChatFailures} reads
 * failures. Keyed by `chatFailureKey`.
 */
export function useTaskChatUnreadReplies(
  taskId: string,
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyMap<string, boolean> {
  return useChatUnreadReplies(useTaskChatEntities(taskId, chats));
}

function useTaskChatEntities(
  taskId: string,
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyArray<ChatFailureEntity> {
  return useMemo(() => {
    if (chats.length === 0) return NO_FAILURE_ENTITIES;
    let byTask = entitiesByRows.get(chats);
    if (byTask === undefined) {
      byTask = new Map();
      entitiesByRows.set(chats, byTask);
    }
    const cached = byTask.get(taskId);
    if (cached !== undefined) return cached;
    const result = chats.flatMap((chat): ChatFailureEntity[] =>
      chat.hostId === null || chat.archivedAt !== null
        ? []
        : [{ epicId: taskId, chatId: chat.id, originHostId: chat.hostId }],
    );
    byTask.set(taskId, result);
    return result;
  }, [chats, taskId]);
}

/**
 * The last failures read for each entity list. A surface mounted again reads
 * them under indicators of its own, so an answer equal to the last is the
 * last, and every derivation keyed on it is shared rather than redone.
 */
const failuresByEntities = new WeakMap<
  ReadonlyArray<ChatFailureEntity>,
  ReadonlyMap<string, boolean>
>();

function heldFailures(
  entities: ReadonlyArray<ChatFailureEntity>,
  failures: ReadonlyMap<string, boolean>,
): ReadonlyMap<string, boolean> {
  if (entities.length === 0) return failures;
  const held = failuresByEntities.get(entities);
  if (held !== undefined && sameFailures(held, failures)) return held;
  failuresByEntities.set(entities, failures);
  return failures;
}

function sameFailures(
  left: ReadonlyMap<string, boolean>,
  right: ReadonlyMap<string, boolean>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [key, failed] of left) {
    if (right.get(key) !== failed) return false;
  }
  return true;
}

/** The open task's bots, with their states and the threads written in. */
export function useOpenTaskBots(epicId: string): ReadonlyArray<TaskBotSummary> {
  const bots = useOpenTaskBotSummaries(epicId);
  useMeetThreads(bots);
  const first = useFirstTaskBot(epicId);
  return useMemo(
    () => (first === null ? bots : [first, ...bots]),
    [first, bots],
  );
}

/**
 * How many of the open task's conversations (bots and their threads) show an
 * unread failure, as their rows read it: a bot whose own chat or direct worker
 * failed (`TaskBotState.failed`), plus each thread whose own chat or worker
 * failed (`TaskThreadSummary.failed`). Reads without meeting the task's
 * threads, so a row that only shows the task leaves its threads unread. A
 * failure does not depend on what runs or waits, so neither is read here: an
 * agent starting or stopping counts nothing again. A bot or thread in `drawn`
 * is left out: a row of its own shows its failure.
 */
export function useOpenTaskFailedCount(
  epicId: string,
  drawn: ReadonlySet<string>,
): number {
  const rows = useOpenTaskChatRows();
  const failures = useTaskChatFailures(epicId, rows);
  const anyFailed = [...failures.values()].includes(true);
  const bots = useBotSummariesFrom(failedCountCaches, epicId, {
    activity: EMPTY_EPIC_AGENT_ACTIVITY,
    rows: anyFailed ? rows : NO_ROWS,
    failures,
    needsYou: NO_NEEDS_YOU,
  });
  let count = 0;
  for (const bot of bots) {
    if (bot.state.failed && !drawn.has(bot.chat.id)) count += 1;
    for (const thread of bot.threads) {
      if (thread.failed && !drawn.has(thread.chat.id)) count += 1;
    }
  }
  return count;
}

/**
 * {@link useOpenTaskBots} without meeting the threads it reads, for a reader
 * that shows the bots' states without listing their threads (a bot's tab).
 */
export function useOpenTaskBotSummaries(
  epicId: string,
): ReadonlyArray<TaskBotSummary> {
  const rows = useOpenTaskChatRows();
  const activity = useEpicAgentActivity(epicId);
  const failures = useTaskChatFailures(epicId, rows);
  const needsYou = useTaskNeedsYou(epicId, rows);
  return useBotSummariesFrom(summaryCaches, epicId, {
    activity,
    rows,
    failures,
    needsYou,
  });
}

export function useOpenTaskCensus() {
  return useTaskCensusWhen(true);
}

export function useTaskCensusWhen(enabled: boolean) {
  return useMaybeEpicStoreWhen(taskChatCensus, EMPTY_TASK_CENSUS, enabled);
}

function useBotSummariesFrom(
  caches: SummaryCaches,
  epicId: string,
  input: {
    readonly activity: EpicAgentActivity;
    readonly rows: ReadonlyArray<TaskChatRow>;
    readonly failures: ReadonlyMap<string, boolean>;
    readonly needsYou: ReadonlyMap<string, NeedsYouReason>;
  },
): ReadonlyArray<TaskBotSummary> {
  const { activity, failures, rows, needsYou } = input;
  const census = useOpenTaskCensus();
  return useMemo(
    () =>
      sharedTaskDerivation(
        caches.byRows,
        rows,
        [activity, census, epicId, failures, needsYou],
        () =>
          heldSummaries(
            { lastByCensus: caches.lastByCensus, census },
            rows,
            [activity, epicId, failures, needsYou],
            () =>
              writtenThreadsOnly(
                summarizeTaskBots({
                  chats: rows,
                  census,
                  activity,
                  needsYou,
                  failures,
                }),
              ),
          ),
      ),
    [activity, caches, census, epicId, failures, needsYou, rows],
  );
}

/**
 * The agents of each of the open task's `bots`, running or finished, with
 * their states, read as the bots' own states read them. Under the task's
 * notification indicators, which its failures read.
 */
export function useOpenTaskBotAgents(
  epicId: string,
  bots: ReadonlyArray<TaskBotSummary>,
): ReadonlyArray<TaskBotAgents> {
  const rows = useOpenTaskChatRows();
  const uncheckedChatIds = useEpicStore(uncheckedTaskChatIds);
  const activity = useEpicAgentActivity(epicId);
  const needsYou = useTaskNeedsYou(epicId, rows);
  const failures = useTaskChatFailures(epicId, rows);
  return useMemo(
    () =>
      sharedTaskDerivation(
        agentsByRows,
        rows,
        [activity, bots, uncheckedChatIds, epicId, failures, needsYou],
        () =>
          taskBotAgents({
            bots,
            chats: rows,
            uncheckedChatIds,
            activity,
            needsYou,
            failures,
          }),
      ),
    [activity, bots, uncheckedChatIds, epicId, failures, needsYou, rows],
  );
}

/**
 * The open task's agents that are not archived and that no group of `placed`
 * lists, with their states.
 */
export function useOpenTaskAgentsOutsideBots(
  epicId: string,
  placed: ReadonlyArray<TaskBotAgents>,
): ReadonlyArray<TaskAgentRow> {
  const rows = useOpenTaskChatRows();
  const uncheckedChatIds = useEpicStore(uncheckedTaskChatIds);
  const activity = useEpicAgentActivity(epicId);
  const needsYou = useTaskNeedsYou(epicId, rows);
  const failures = useTaskChatFailures(epicId, rows);
  return useMemo(
    () =>
      sharedTaskDerivation(
        outsideByRows,
        rows,
        [activity, uncheckedChatIds, epicId, failures, needsYou, placed],
        () =>
          taskAgentsOutsideBots({
            placed,
            chats: rows,
            uncheckedChatIds,
            activity,
            needsYou,
            failures,
          }),
      ),
    [activity, uncheckedChatIds, epicId, failures, needsYou, placed, rows],
  );
}

/** The open task's archived bots, each with its archived threads. */
export function useArchivedTaskBots(
  enabled: boolean,
): ReadonlyArray<ArchivedTaskBot> {
  const rows = useTaskChatRowsWhen(enabled);
  const uncheckedChatIds = useMaybeEpicStoreWhen(
    uncheckedTaskChatIds,
    NO_CHAT_IDS,
    enabled,
  );
  return useMemo(
    () =>
      enabled
        ? sharedTaskDerivation(archivedByRows, rows, [uncheckedChatIds], () =>
            archivedTaskBots({
              chats: rows,
              uncheckedChatIds,
            }),
          )
        : NO_ARCHIVED_BOTS,
    [enabled, rows, uncheckedChatIds],
  );
}

/** The threads and agents of one of the open task's bots that are not archived. */
export function useActiveBotGroup(botId: string): BotGroup {
  const rows = useOpenTaskChatRows();
  const uncheckedChatIds = useEpicStore(uncheckedTaskChatIds);
  return useMemo(
    () =>
      botGroup({
        botId,
        chats: rows,
        uncheckedChatIds,
      }),
    [botId, rows, uncheckedChatIds],
  );
}

/**
 * How the task canvas is drawn: every pane with its front tab, or the phone
 * layout's one tile, with a second beside it when two fit.
 */
type CanvasScreen = "panes" | "one-tile" | "two-tiles";

function useCanvasScreen(enabled: boolean): CanvasScreen {
  const phone = useIsMobileViewportWhen(enabled);
  const twoTilesFit = useInstalledAppTileFormWhen(2, enabled)?.tiles === 2;
  if (!phone) return "panes";
  return twoTilesFit ? "two-tiles" : "one-tile";
}

const CanvasScreenContext = createContext<CanvasScreen | null>(null);

export function TaskPanelCanvasScreenProvider(props: {
  readonly children: ReactNode;
}): ReactNode {
  const screen = useCanvasScreen(true);
  return createElement(CanvasScreenContext, { value: screen }, props.children);
}

function usePanelCanvasScreen(): CanvasScreen {
  const inherited = useContext(CanvasScreenContext);
  const useLiveScreen = inherited === null || isPhoneLayoutOnly();
  const fallback = useCanvasScreen(useLiveScreen);
  return useLiveScreen ? fallback : inherited;
}

/** The tiles on screen when `screen` draws `canvas`, each with its pane. */
function tilesInFront(
  canvas: EpicCanvasState,
  secondarySlot: MobileSecondaryTile | undefined,
  screen: CanvasScreen,
): ReadonlyArray<MobileTileSelection> {
  if (screen === "panes") {
    return collectPanes(canvas.root).flatMap((pane) => {
      const ref =
        pane.activeTabId === null
          ? undefined
          : canvas.tilesByInstanceId[pane.activeTabId];
      return ref === undefined ? [] : [{ paneId: pane.id, ref }];
    });
  }
  const primary = selectMobileTile(canvas);
  const secondary =
    screen === "two-tiles"
      ? selectMobileSecondaryTile(canvas, secondarySlot, primary)
      : null;
  return [primary, secondary].flatMap((tile) => (tile === null ? [] : [tile]));
}

/**
 * Whether any of `nodeIds` is a tile on screen in the task canvas: the tab in
 * front of one of its panes, or on the phone layout a tile the phone shows. A
 * chat shown as its published copy counts as that chat.
 */
export function useInFrontOnCanvas(
  nodeIds: ReadonlyArray<string> | ReadonlySet<string>,
): boolean {
  const tabId = useEpicViewTabId();
  const screen = usePanelCanvasScreen();
  return useEpicCanvasStore((state) => {
    if (
      tabId === null ||
      ("size" in nodeIds ? nodeIds.size : nodeIds.length) === 0
    )
      return false;
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) return false;
    return tilesInFront(
      canvas,
      state.mobileSecondaryTileByTabId[tabId],
      screen,
    ).some(({ ref }) => {
      const id = isPublishedChatTileRef(ref) ? ref.chatId : ref.id;
      return "has" in nodeIds ? nodeIds.has(id) : nodeIds.includes(id);
    });
  });
}

/**
 * Whether a tile on screen in the task canvas shows any of `chats`, as
 * {@link useInFrontOnCanvas} reads it, but told apart by host and owner too:
 * a teammate's chat that shares one's id does not light its row.
 */
export function useChatInFrontOnCanvas(
  chats: ReadonlyArray<ChatIdentity>,
): boolean {
  const tabId = useEpicViewTabId();
  const screen = usePanelCanvasScreen();
  return useEpicCanvasStore((state) => {
    if (tabId === null || chats.length === 0) return false;
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) return false;
    return tilesInFront(
      canvas,
      state.mobileSecondaryTileByTabId[tabId],
      screen,
    ).some(({ ref }) => {
      const shown = tileChatIdentity(ref);
      return (
        shown !== null && chats.some((chat) => sameChatIdentity(shown, chat))
      );
    });
  });
}

function usePanelTileSource(tabId: string): PanelTileSource {
  const screen = usePanelCanvasScreen();
  const target = useContext(MobileTileOpenTargetContext);
  if (screen === "panes") return "panes";
  return screen === "two-tiles" && target?.tabId === tabId
    ? target.slot
    : "primary";
}

/**
 * The id of the one of `chats` shown by the tab in front of the canvas's active
 * pane, as {@link useChatInFrontOnCanvas} tells chats apart, or `null` when
 * that tab shows none of them.
 */
export function useChatInActivePane(
  chats: ReadonlyArray<ChatIdentity>,
): string | null {
  const tabId = useEpicViewTabId();
  const screen = usePanelCanvasScreen();
  return useEpicCanvasStore((state) => {
    if (tabId === null || chats.length === 0) return null;
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined || canvas.activePaneId === null) return null;
    const active = tilesInFront(
      canvas,
      state.mobileSecondaryTileByTabId[tabId],
      screen,
    ).find(({ paneId }) => paneId === canvas.activePaneId);
    if (active === undefined) return null;
    const shown = tileChatIdentity(active.ref);
    if (shown === null) return null;
    return chats.find((chat) => sameChatIdentity(shown, chat))?.id ?? null;
  });
}

export function useActivePanelTile(tabId: string) {
  const source = usePanelTileSource(tabId);
  const select = useMemo(
    () => makeSelectPanelFrontTile(tabId, source),
    [tabId, source],
  );
  const active = useEpicCanvasStore(select);
  return { active, source };
}

/** The chat whose tab from the task's bots pane is on screen, if any. */
export function useFrontBotChatId(tabId: string): string | null {
  const front = useFrontBotTile(tabId);
  return front?.type === "chat" ? front.id : null;
}

export function useFrontBotTile(tabId: string): EpicCanvasTileRef | null {
  const screen = usePanelCanvasScreen();
  return useEpicCanvasStore((state) => {
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) return null;
    const pane = findPaneByRole(canvas.root, "bots");
    if (pane === null) return null;
    const front = tilesInFront(
      canvas,
      state.mobileSecondaryTileByTabId[tabId],
      screen,
    ).find((tile) => tile.paneId === pane.id);
    return front?.ref ?? null;
  });
}
