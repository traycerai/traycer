import { useEffect, useMemo } from "react";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
  type MobileTileSelection,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import {
  useChatFailures,
  type ChatFailureEntity,
} from "@/components/notifications/notification-indicator-context";
import { useInstalledAppTileForm } from "@/hooks/ui/use-installed-app-level2-form";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useEpicStore } from "@/hooks/use-epic-store";
import { taskArtifactIds } from "@/lib/bots-in-tasks";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes, findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import {
  isPublishedChatTileRef,
  type EpicCanvasState,
  type MobileSecondaryTile,
} from "@/stores/epics/canvas/types";
import { useNeedsYouPrompts } from "@/stores/task-bots/needs-you-prompts";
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

/** The open task's chats, as rows. */
export function useOpenTaskChatRows(): ReadonlyArray<TaskChatRow> {
  const chats = useEpicStore((state) => state.chats);
  return useMemo(() => {
    const rows: TaskChatRow[] = [];
    for (const id of chats.allIds) {
      if (!Object.hasOwn(chats.byId, id)) continue;
      rows.push(taskChatRowOf(chats.byId[id]));
    }
    return rows;
  }, [chats]);
}

/** Starts each thread among `bots` this device has not met yet as read. */
export function useMeetThreads(bots: ReadonlyArray<TaskBotSummary>): void {
  const meetThreads = useThreadReadStore((state) => state.meetThreads);
  useEffect(() => {
    meetThreads(threadsOf(bots).map((thread) => thread.chat));
  }, [bots, meetThreads]);
}

/**
 * The classic per-chat failure of each of a task's chats, each read under its
 * own host; a chat with no host is not read. Keyed by `chatFailureKey`.
 */
export function useTaskChatFailures(
  taskId: string,
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyMap<string, boolean> {
  const entities = useMemo(
    () =>
      chats.flatMap((chat): ChatFailureEntity[] =>
        chat.hostId === null
          ? []
          : [{ epicId: taskId, chatId: chat.id, originHostId: chat.hostId }],
      ),
    [chats, taskId],
  );
  return useChatFailures(entities);
}

/** The open task's bots, with their states and the threads written in. */
export function useOpenTaskBots(epicId: string): ReadonlyArray<TaskBotSummary> {
  const rows = useOpenTaskChatRows();
  const chats = useEpicStore((state) => state.chats);
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  const activity = useEpicAgentActivity(epicId);
  const needsYouPrompts = useNeedsYouPrompts();
  const failures = useTaskChatFailures(epicId, rows);
  const bots = useMemo(() => {
    const anchoredIds = new Set(
      chats.allIds.filter(
        (id) =>
          Object.hasOwn(chats.byId, id) &&
          (chats.byId[id].anchorMessageId ?? "").length > 0,
      ),
    );
    const summaries = summarizeTaskBots({
      chats: rows,
      artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
      activity,
      needsYou: needsYouByChat(needsYouPrompts, epicId),
      failures,
    });
    return writtenThreadsOnly(summaries, anchoredIds);
  }, [
    activity,
    artifacts,
    chats,
    deletedArtifacts,
    epicId,
    failures,
    needsYouPrompts,
    rows,
  ]);
  useMeetThreads(bots);
  return bots;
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
  const activity = useEpicAgentActivity(epicId);
  const needsYouPrompts = useNeedsYouPrompts();
  const failures = useTaskChatFailures(epicId, rows);
  return useMemo(
    () =>
      taskBotAgents({
        bots,
        chats: rows,
        artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
        activity,
        needsYou: needsYouByChat(needsYouPrompts, epicId),
        failures,
      }),
    [
      activity,
      artifacts,
      bots,
      deletedArtifacts,
      epicId,
      failures,
      needsYouPrompts,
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
  const activity = useEpicAgentActivity(epicId);
  const needsYouPrompts = useNeedsYouPrompts();
  const failures = useTaskChatFailures(epicId, rows);
  return useMemo(
    () =>
      taskAgentsOutsideBots({
        placed,
        chats: rows,
        artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
        activity,
        needsYou: needsYouByChat(needsYouPrompts, epicId),
        failures,
      }),
    [
      activity,
      artifacts,
      deletedArtifacts,
      epicId,
      failures,
      needsYouPrompts,
      placed,
      rows,
    ],
  );
}

/** The open task's archived bots, each with its archived threads and agents. */
export function useArchivedTaskBots(): ReadonlyArray<ArchivedTaskBot> {
  const rows = useOpenTaskChatRows();
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  return useMemo(
    () =>
      archivedTaskBots({
        chats: rows,
        artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
      }),
    [artifacts, deletedArtifacts, rows],
  );
}

/** The threads and agents of one of the open task's bots that are not archived. */
export function useActiveBotGroup(botId: string): BotGroup {
  const rows = useOpenTaskChatRows();
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  return useMemo(
    () =>
      botGroup({
        botId,
        chats: rows,
        artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
        archived: false,
      }),
    [artifacts, botId, deletedArtifacts, rows],
  );
}

/**
 * How the task canvas is drawn: every pane with its front tab, or the phone
 * layout's one tile, with a second beside it when two fit.
 */
type CanvasScreen = "panes" | "one-tile" | "two-tiles";

function useCanvasScreen(): CanvasScreen {
  const phone = useIsMobileViewport();
  const twoTilesFit = useInstalledAppTileForm(2)?.tiles === 2;
  if (!phone) return "panes";
  return twoTilesFit ? "two-tiles" : "one-tile";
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
export function useInFrontOnCanvas(nodeIds: ReadonlyArray<string>): boolean {
  const tabId = useEpicViewTabId();
  const screen = useCanvasScreen();
  return useEpicCanvasStore((state) => {
    if (tabId === null || nodeIds.length === 0) return false;
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) return false;
    return tilesInFront(
      canvas,
      state.mobileSecondaryTileByTabId[tabId],
      screen,
    ).some(({ ref }) =>
      nodeIds.includes(isPublishedChatTileRef(ref) ? ref.chatId : ref.id),
    );
  });
}

/** The chat whose tab from the task's bots pane is on screen, if any. */
export function useFrontBotChatId(tabId: string): string | null {
  const screen = useCanvasScreen();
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
