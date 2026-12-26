import { useDraftTaskBots } from "./use-draft-task-bots";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import {
  useEpicChatRecordListAuthoritative,
  useEpicChatRecordListFailed,
  useEpicShown,
  useEpicSnapshotFetchError,
} from "@/lib/epic-selectors";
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
  type BotListStatus,
  BotListStatusContext,
  TaskBotsSearchingContext,
  TaskRailBotsContext,
  type TaskBotsSearching,
  type TaskRailBots,
} from "./task-rail-context";
import {
  TeammateTaskBotsContext,
  TeammateThreadsOfOwnBotsContext,
  useRailTeammates,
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
  useApplyPendingPanel(props.epicId, props.tabId);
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

function useBotListStatus(
  hostId: string | null,
  team: BotListStatus,
): BotListStatus {
  const answered = useEpicChatRecordListAuthoritative();
  const failed = useEpicChatRecordListFailed();
  const shown = useEpicShown();
  const snapshotError = useEpicSnapshotFetchError();
  const legacy = useHostMethodSupport(hostId, "epic.listChatRecords") === false;
  // Only the snapshot answers for a legacy host. A failed refresh
  // does not invalidate a snapshot the task has already shown.
  if (
    team === "failed" ||
    (!shown && snapshotError !== null) ||
    (failed && !legacy)
  )
    return "failed";
  if (!shown || (!answered && !legacy)) return "pending";
  return team;
}

export function TaskRailBotsScope(props: {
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
  const first = bots.at(0);
  const teammates = useRailTeammates(
    epicId,
    first?.opening ? first.chat : undefined,
  );
  const status = useBotListStatus(handle?.hostId ?? null, teammates.status);
  const drafts = useDraftTaskBots(epicId, tabId, bots);
  const rowCount = bots.length + teammates.bots.length + drafts.length;
  const frontBotId = useFrontBotChatId(tabId);
  const addFolder = useAddFolderAction({
    epicId,
    sessionHostId,
    bots,
    frontBotId,
  });
  const railBots = useMemo<TaskRailBots>(
    () => ({ bots, frontBotId, sessionHostId, rowCount }),
    [bots, frontBotId, sessionHostId, rowCount],
  );
  const [botsSearching, setBotsSearching] = useState(false);
  const searching = useMemo<TaskBotsSearching>(
    () => ({ searching: botsSearching, setSearching: setBotsSearching }),
    [botsSearching],
  );

  return (
    <TaskRailBotsContext value={railBots}>
      <BotListStatusContext value={status}>
        <TeammateTaskBotsContext value={teammates.bots}>
          <TeammateThreadsOfOwnBotsContext value={teammates.threads}>
            <TaskBotsSearchingContext value={searching}>
              <NoGitWorktreesActionContext value={addFolder}>
                {props.children}
              </NoGitWorktreesActionContext>
            </TaskBotsSearchingContext>
          </TeammateThreadsOfOwnBotsContext>
        </TeammateTaskBotsContext>
      </BotListStatusContext>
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
