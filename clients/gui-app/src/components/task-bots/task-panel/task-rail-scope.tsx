import { useEffect, useMemo, useState, type ReactNode } from "react";
import { NoGitWorktreesActionContext } from "@/components/epic-canvas/git-diff/empty-states/no-git-worktrees-action";
import { useNewTaskHandoff } from "@/stores/epics/use-new-task-handoff";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  isLeftPanelSwitchedOff,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  railPanelForTaskPanelView,
  useTaskPanelStore,
} from "@/stores/task-bots/task-panel-store";
import { TaskAttentionScope } from "./task-attention-scope";
import { TaskChatIndicatorScope } from "./task-chat-indicator-scope";
import { useAddFolderAction } from "./use-add-folder-action";
import {
  TaskBotsSearchingContext,
  TaskRailBotsContext,
  type TaskBotsSearching,
  type TaskRailBots,
} from "./task-rail-context";
import {
  TeammateTaskBotsContext,
  TeammateThreadsOfOwnBotsContext,
  useTeammateTaskBots,
  useTeammateThreadsOfOwnBots,
} from "./use-teammate-task-bots";
import {
  TaskPanelCanvasScreenProvider,
  useFrontBotChatId,
  useOpenTaskBots,
  useOpenTaskChatRows,
} from "./use-task-bots";

/**
 * What the desktop column's panels read from the task's bots, given around
 * the column once its session is open: the notification indicators of the
 * task's chats, which the bots' states read; the canvas screen the front bot
 * is found on; the bots and teammates' bots the Bots panel lists; and Git Diff's Add folder, which goes to a bot's box.
 */
export function TaskRailScope(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly children: ReactNode;
}): ReactNode {
  const chats = useOpenTaskChatRows();
  return (
    <TaskChatIndicatorScope epicId={props.epicId} chats={chats}>
      <TaskAttentionScope epicId={props.epicId} tabId={props.tabId}>
        <TaskPanelCanvasScreenProvider>
          <TaskRailBotsScope epicId={props.epicId} tabId={props.tabId}>
            {props.children}
          </TaskRailBotsScope>
        </TaskPanelCanvasScreenProvider>
      </TaskAttentionScope>
    </TaskChatIndicatorScope>
  );
}

function TaskRailBotsScope(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, tabId } = props;
  const handle = useMaybeOpenEpicHandle();
  const handoff = useNewTaskHandoff(epicId);
  const sessionHostId =
    handle?.hostId ?? handoff?.hostId ?? UNKNOWN_HOST_PLACEHOLDER;
  const bots = useOpenTaskBots(epicId);
  const teammateBots = useTeammateTaskBots(epicId);
  const threadsOfOwnBots = useTeammateThreadsOfOwnBots(epicId);
  const frontBotId = useFrontBotChatId(tabId);
  const addFolder = useAddFolderAction({
    epicId,
    sessionHostId,
    bots,
    frontBotId,
  });
  const railBots = useMemo<TaskRailBots>(
    () => ({ bots, frontBotId, sessionHostId }),
    [bots, frontBotId, sessionHostId],
  );
  const [botsSearching, setBotsSearching] = useState(false);
  const searching = useMemo<TaskBotsSearching>(
    () => ({ searching: botsSearching, setSearching: setBotsSearching }),
    [botsSearching],
  );
  useApplyPendingPanel(epicId, tabId);
  return (
    <TaskRailBotsContext value={railBots}>
      <TeammateTaskBotsContext value={teammateBots}>
        <TeammateThreadsOfOwnBotsContext value={threadsOfOwnBots}>
          <TaskBotsSearchingContext value={searching}>
            <NoGitWorktreesActionContext value={addFolder}>
              {props.children}
            </NoGitWorktreesActionContext>
          </TaskBotsSearchingContext>
        </TeammateThreadsOfOwnBotsContext>
      </TeammateTaskBotsContext>
    </TaskRailBotsContext>
  );
}

/**
 * Opens the column on the panel a hover card asked for before this task's tab
 * existed (the first of its view's panels the person has not switched off),
 * with the threads filter it needs.
 */
function useApplyPendingPanel(epicId: string, tabId: string): void {
  const pending = useTaskPanelStore((state) =>
    Object.hasOwn(state.pendingViewByEpicId, epicId)
      ? state.pendingViewByEpicId[epicId]
      : null,
  );
  useEffect(() => {
    if (pending === null) return;
    const request = useTaskPanelStore.getState().takePendingView(epicId);
    if (request === null) return;
    if (request.threadFilter !== null) {
      useTaskPanelStore.getState().setThreadFilter(tabId, request.threadFilter);
    }
    const panelId = railPanelForTaskPanelView(
      request.view,
      isLeftPanelSwitchedOff,
    );
    if (panelId === null) {
      useLeftPanelStore.getState().setMainCollapsed(tabId, false);
      return;
    }
    useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, panelId);
  }, [epicId, pending, tabId]);
}
