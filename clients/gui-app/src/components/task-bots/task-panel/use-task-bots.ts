import { useEffect, useMemo } from "react";
import { useEpicStore } from "@/hooks/use-epic-store";
import { taskArtifactIds } from "@/lib/bots-in-tasks";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { useNeedsYouItems } from "@/stores/notifications/needs-you-items";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  archivedTaskBots,
  needsYouByChat,
  summarizeTaskBots,
  taskChatRowOf,
  type ArchivedTaskBot,
  type TaskAgentLink,
  type TaskBotSummary,
  type TaskChatRow,
  threadsOf,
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

/** The open task's bots, with their states and threads. */
export function useOpenTaskBots(epicId: string): ReadonlyArray<TaskBotSummary> {
  const rows = useOpenTaskChatRows();
  const terminalAgents = useEpicStore((state) => state.tuiAgents);
  const artifacts = useEpicStore((state) => state.artifacts);
  const deletedArtifacts = useEpicStore((state) => state.deletedArtifacts);
  const activity = useEpicAgentActivity(epicId);
  const needsYouItems = useNeedsYouItems();
  const bots = useMemo(() => {
    const links: TaskAgentLink[] = [];
    for (const id of terminalAgents.allIds) {
      if (!Object.hasOwn(terminalAgents.byId, id)) continue;
      const agent = terminalAgents.byId[id];
      links.push({ id: agent.id, parentId: agent.parentId });
    }
    return summarizeTaskBots({
      chats: rows,
      terminalAgents: links,
      artifactIds: taskArtifactIds({ artifacts, deletedArtifacts }),
      activity,
      needsYou: needsYouByChat(needsYouItems, epicId),
    });
  }, [
    activity,
    artifacts,
    deletedArtifacts,
    epicId,
    needsYouItems,
    rows,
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
