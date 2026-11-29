import { useEffect, useMemo } from "react";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useEpicStore } from "@/hooks/use-epic-store";
import { taskArtifactIds } from "@/lib/bots-in-tasks";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes, findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { isPublishedChatTileRef } from "@/stores/epics/canvas/types";
import { useMergedNotificationRows } from "@/stores/notifications/merged-notifications";
import { useNeedsYouItems } from "@/stores/notifications/needs-you-items";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  archivedTaskBots,
  needsYouByChat,
  stoppedAtByChat,
  summarizeTaskBots,
  taskChatRowOf,
  type ArchivedTaskBot,
  type TaskAgentLink,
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

/** {@link stoppedAtByChat} of a task, from the notifications this window holds. */
export function useTaskStoppedAt(taskId: string): ReadonlyMap<string, number> {
  const rows = useMergedNotificationRows();
  return useMemo(() => stoppedAtByChat(rows, taskId), [rows, taskId]);
}

/** The open task's bots, with their states and the threads written in. */
export function useOpenTaskBots(epicId: string): ReadonlyArray<TaskBotSummary> {
  const rows = useOpenTaskChatRows();
  const chats = useEpicStore((state) => state.chats);
  const terminalAgents = useEpicStore((state) => state.tuiAgents);
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  const activity = useEpicAgentActivity(epicId);
  const needsYouItems = useNeedsYouItems();
  const stoppedAt = useTaskStoppedAt(epicId);
  const bots = useMemo(() => {
    const links: TaskAgentLink[] = [];
    for (const id of terminalAgents.allIds) {
      if (!Object.hasOwn(terminalAgents.byId, id)) continue;
      const agent = terminalAgents.byId[id];
      links.push({ id: agent.id, parentId: agent.parentId });
    }
    const anchoredIds = new Set(
      chats.allIds.filter(
        (id) =>
          Object.hasOwn(chats.byId, id) &&
          (chats.byId[id].anchorMessageId ?? "").length > 0,
      ),
    );
    const summaries = summarizeTaskBots({
      chats: rows,
      terminalAgents: links,
      artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
      activity,
      needsYou: needsYouByChat(needsYouItems, epicId),
      stoppedAt,
    });
    return writtenThreadsOnly(summaries, anchoredIds);
  }, [
    activity,
    artifacts,
    chats,
    deletedArtifacts,
    epicId,
    needsYouItems,
    rows,
    stoppedAt,
    terminalAgents,
  ]);
  useMeetThreads(bots);
  return bots;
}

/** The open task's archived bots, each with its archived threads. */
export function useArchivedTaskBots(): ReadonlyArray<ArchivedTaskBot> {
  const rows = useOpenTaskChatRows();
  const terminalAgentIds = useEpicStore((state) => state.tuiAgents.allIds);
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  return useMemo(
    () =>
      archivedTaskBots({
        chats: rows,
        terminalAgentIds,
        artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
      }),
    [artifacts, deletedArtifacts, rows, terminalAgentIds],
  );
}

/**
 * Whether any of `nodeIds` is the tab in front of one of the task canvas's
 * panes, as the bots pane's front tab is for its bot. A chat shown as its
 * published copy counts as that chat.
 */
export function useInFrontOnCanvas(nodeIds: ReadonlyArray<string>): boolean {
  const tabId = useEpicViewTabId();
  return useEpicCanvasStore((state) => {
    if (tabId === null || nodeIds.length === 0) return false;
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) return false;
    return collectPanes(canvas.root).some((pane) => {
      if (pane.activeTabId === null) return false;
      const tile = canvas.tilesByInstanceId[pane.activeTabId];
      if (tile === undefined) return false;
      return nodeIds.includes(
        isPublishedChatTileRef(tile) ? tile.chatId : tile.id,
      );
    });
  });
}

/** The chat whose tab is showing in the task's bots pane, if any. */
export function useFrontBotChatId(tabId: string): string | null {
  return useEpicCanvasStore((state) => {
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) return null;
    const pane = findPaneByRole(canvas.root, "bots");
    if (pane === null || pane.activeTabId === null) return null;
    const tile = canvas.tilesByInstanceId[pane.activeTabId];
    return tile?.type === "chat" ? tile.id : null;
  });
}
