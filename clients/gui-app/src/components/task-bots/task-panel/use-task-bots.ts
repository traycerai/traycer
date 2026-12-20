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
import { threadWritten } from "@/components/task-bots/chat-rows";
import {
  sameChatIdentity,
  tileChatIdentity,
  type ChatIdentity,
} from "@/components/task-bots/chat-authority";
import {
  useChatFailures,
  type ChatFailureEntity,
} from "@/components/notifications/notification-indicator-context";
import { useInstalledAppTileFormWhen } from "@/hooks/ui/use-installed-app-level2-form";
import { useIsMobileViewportWhen } from "@/hooks/ui/use-mobile-viewport";

import { EMPTY_CHAT_RECORD_STARTERS } from "@/stores/epics/open-epic/chat-record-starters";
import { useMaybeEpicStore, useEpicStore } from "@/hooks/use-epic-store";
import { taskArtifactIds } from "@/lib/bots-in-tasks";
import { isPhoneLayoutOnly } from "@/lib/mobile-app";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  EMPTY_PROJECTED_SLICES,
  type ChatsSlice,
} from "@/stores/epics/open-epic/types";
import { collectPanes, findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import {
  isPublishedChatTileRef,
  type EpicCanvasState,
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
import { uncheckedTaskChatIds } from "@/lib/bots-in-tasks/task-chat-census";

const rowsByChats = new WeakMap<
  ChatsSlice,
  {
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
function useTaskNeedsYou(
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

const summariesByRows = new WeakMap<
  ReadonlyArray<TaskChatRow>,
  {
    readonly inputs: readonly unknown[];
    readonly result: ReadonlyArray<TaskBotSummary>;
  }
>();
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
  const chats = useMaybeEpicStore(
    (state) => state.chats,
    EMPTY_PROJECTED_SLICES.chats,
  );
  const starters = useMaybeEpicStore(
    (state) => state.chatRecordStarters,
    EMPTY_CHAT_RECORD_STARTERS,
  );
  return useMemo(() => {
    const cached = rowsByChats.get(chats);
    if (cached !== undefined && cached.starters === starters) {
      return cached.rows;
    }
    const rows: TaskChatRow[] = [];
    for (const id of chats.allIds) {
      if (!Object.hasOwn(chats.byId, id)) continue;
      rows.push(taskChatRowOf(chats.byId[id], starters));
    }
    rowsByChats.set(chats, { starters, rows });
    return rows;
  }, [chats, starters]);
}

/** Starts each thread among `bots` this device has not met yet as read. */
export function useMeetThreads(bots: ReadonlyArray<TaskBotSummary>): void {
  const meetThreads = useThreadReadStore((state) => state.meetThreads);
  useEffect(() => {
    meetThreads(threadsOf(bots).map((thread) => thread.chat));
  }, [bots, meetThreads]);
}

/**
 * The classic per-chat failure of each of a task's chats that is not
 * archived, each read under its own host; a chat with no host is not read.
 * Keyed by `chatFailureKey`. Every reader of a task's bots reads the failure
 * of a chat that is not archived alone: a bot, a thread and a worker each
 * leave an archived chat out with what is under it.
 */
export function useTaskChatFailures(
  taskId: string,
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyMap<string, boolean> {
  const entities = useMemo(() => {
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
  return heldFailures(entities, useChatFailures(entities));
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
  return useWrittenTaskBots(epicId, useOpenTaskBotSummaries(epicId));
}

/**
 * {@link useOpenTaskBots} from the summaries a reader already holds
 * ({@link useOpenTaskBotSummaries}), so one that reads both reads the task's
 * activity, prompts and failures once.
 */
export function useWrittenTaskBots(
  epicId: string,
  summaries: ReadonlyArray<TaskBotSummary>,
): ReadonlyArray<TaskBotSummary> {
  const chats = useMaybeEpicStore(
    (state) => state.chats,
    EMPTY_PROJECTED_SLICES.chats,
  );
  const bots = useMemo(
    () => sharedWrittenThreads(summaries, chats),
    [summaries, chats],
  );
  useMeetThreads(bots);
  const first = useFirstTaskBot(epicId);
  return useMemo(
    () => (first === null ? bots : [first, ...bots]),
    [first, bots],
  );
}

const writtenBySummaries = new WeakMap<
  ReadonlyArray<TaskBotSummary>,
  {
    readonly chats: ChatsSlice;
    readonly result: ReadonlyArray<TaskBotSummary>;
  }
>();

/**
 * `summaries` with each bot's threads cut to those someone has written in,
 * the same list for every reader of the same summaries and chats.
 */
function sharedWrittenThreads(
  summaries: ReadonlyArray<TaskBotSummary>,
  chats: ChatsSlice,
): ReadonlyArray<TaskBotSummary> {
  const cached = writtenBySummaries.get(summaries);
  if (cached !== undefined && cached.chats === chats) return cached.result;
  const writtenIds = new Set(
    chats.allIds.filter(
      (id) => Object.hasOwn(chats.byId, id) && threadWritten(chats.byId[id]),
    ),
  );
  const result = writtenThreadsOnly(summaries, writtenIds);
  writtenBySummaries.set(summaries, { chats, result });
  return result;
}

/**
 * Whether anything in the open task shows an unread failure: a bot, a thread
 * of it or a worker under them, every thread counted, written in or not
 * (`TaskBotSummary.groupFailed`). Reads without meeting the task's threads,
 * so a row that only shows the task leaves its threads unread.
 */
export function useOpenTaskFailed(epicId: string): boolean {
  return useOpenTaskBotSummaries(epicId).some((bot) => bot.groupFailed);
}

/**
 * The open task's bots with every thread they have, written in or not, and
 * without meeting them: for a reader that marks chats without listing them
 * (a bot's or a thread's tab, the task's Failed).
 */
export function useOpenTaskBotSummaries(
  epicId: string,
): ReadonlyArray<TaskBotSummary> {
  const rows = useOpenTaskChatRows();
  const artifacts = useMaybeEpicStore(
    (state) => state.artifacts,
    EMPTY_PROJECTED_SLICES.artifacts,
  );
  const deletedArtifacts = useMaybeEpicStore(
    (state) => state.deletedArtifacts,
    EMPTY_PROJECTED_SLICES.deletedArtifacts,
  );
  const uncheckedChatIds = useMaybeEpicStore(uncheckedTaskChatIds, NO_CHAT_IDS);
  const activity = useEpicAgentActivity(epicId);
  const needsYou = useTaskNeedsYou(epicId, rows);
  const failures = useTaskChatFailures(epicId, rows);
  return useMemo(
    () =>
      sharedTaskDerivation(
        summariesByRows,
        rows,
        [
          activity,
          artifacts,
          deletedArtifacts,
          uncheckedChatIds,
          epicId,
          failures,
          needsYou,
        ],
        () =>
          summarizeTaskBots({
            chats: rows,
            artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
            uncheckedChatIds,
            activity,
            needsYou,
            failures,
          }),
      ),
    [
      activity,
      artifacts,
      deletedArtifacts,
      uncheckedChatIds,
      epicId,
      failures,
      needsYou,
      rows,
    ],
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
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  const uncheckedChatIds = useEpicStore(uncheckedTaskChatIds);
  const activity = useEpicAgentActivity(epicId);
  const needsYou = useTaskNeedsYou(epicId, rows);
  const failures = useTaskChatFailures(epicId, rows);
  return useMemo(
    () =>
      sharedTaskDerivation(
        agentsByRows,
        rows,
        [
          activity,
          artifacts,
          bots,
          deletedArtifacts,
          uncheckedChatIds,
          epicId,
          failures,
          needsYou,
        ],
        () =>
          taskBotAgents({
            bots,
            chats: rows,
            artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
            uncheckedChatIds,
            activity,
            needsYou,
            failures,
          }),
      ),
    [
      activity,
      artifacts,
      bots,
      deletedArtifacts,
      uncheckedChatIds,
      epicId,
      failures,
      needsYou,
      rows,
    ],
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
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  const uncheckedChatIds = useEpicStore(uncheckedTaskChatIds);
  const activity = useEpicAgentActivity(epicId);
  const needsYou = useTaskNeedsYou(epicId, rows);
  const failures = useTaskChatFailures(epicId, rows);
  return useMemo(
    () =>
      sharedTaskDerivation(
        outsideByRows,
        rows,
        [
          activity,
          artifacts,
          deletedArtifacts,
          uncheckedChatIds,
          epicId,
          failures,
          needsYou,
          placed,
        ],
        () =>
          taskAgentsOutsideBots({
            placed,
            chats: rows,
            artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
            uncheckedChatIds,
            activity,
            needsYou,
            failures,
          }),
      ),
    [
      activity,
      artifacts,
      deletedArtifacts,
      uncheckedChatIds,
      epicId,
      failures,
      needsYou,
      placed,
      rows,
    ],
  );
}

/** The open task's archived bots, each with its archived threads and agents. */
export function useArchivedTaskBots(
  enabled: boolean,
): ReadonlyArray<ArchivedTaskBot> {
  const rows = useOpenTaskChatRows();
  const partial = useMaybeEpicStore(
    (state) => state.chatListCoverage === "unarchived",
    false,
  );
  const artifacts = useMaybeEpicStore(
    (state) => state.artifacts,
    EMPTY_PROJECTED_SLICES.artifacts,
  );
  const deletedArtifacts = useMaybeEpicStore(
    (state) => state.deletedArtifacts,
    EMPTY_PROJECTED_SLICES.deletedArtifacts,
  );
  const uncheckedChatIds = useMaybeEpicStore(uncheckedTaskChatIds, NO_CHAT_IDS);
  return useMemo(
    () =>
      enabled
        ? sharedTaskDerivation(
            archivedByRows,
            rows,
            [artifacts, deletedArtifacts, uncheckedChatIds, partial],
            () => {
              const artifactIds = taskArtifactIds({
                artifacts,
                deletedArtifacts,
              });
              const archived = archivedTaskBots({
                chats: rows,
                artifactIds,
                uncheckedChatIds,
              });
              if (!partial) return archived;
              // A parent absent from this prefix can still arrive in a later page.
              const knownParents = new Set(artifactIds);
              for (const row of rows) knownParents.add(row.id);
              return archived.filter(
                ({ chat }) =>
                  chat.parentId === null || knownParents.has(chat.parentId),
              );
            },
          )
        : NO_ARCHIVED_BOTS,
    [artifacts, deletedArtifacts, enabled, partial, rows, uncheckedChatIds],
  );
}

/** The threads and agents of one of the open task's bots that are not archived. */
export function useActiveBotGroup(botId: string): BotGroup {
  const rows = useOpenTaskChatRows();
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  const uncheckedChatIds = useEpicStore(uncheckedTaskChatIds);
  return useMemo(
    () =>
      botGroup({
        botId,
        chats: rows,
        artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
        uncheckedChatIds,
        archived: false,
      }),
    [artifacts, botId, deletedArtifacts, rows, uncheckedChatIds],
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

/** The chat whose tab from the task's bots pane is on screen, if any. */
export function useFrontBotChatId(tabId: string): string | null {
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
    return front?.ref.type === "chat" ? front.ref.id : null;
  });
}
