import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { TeammateTaskBot } from "./teammate-task-chats";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useAuthStore } from "@/stores/auth/auth-store";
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
import { ChatsAheadScope } from "@/components/epic-canvas/chats-ahead-scope";
import {
  OpenChatRowsContext,
  useChatsDrawnAhead,
} from "@/providers/open-chat-rows-context";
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
import type { TaskBotSummary } from "./task-bots-model";
import {
  BotListStatusContext,
  BotsAheadContext,
  TaskBotsSearchingContext,
  TaskRailBotsContext,
  useOwnBotsAreAll,
  type BotListStatus,
  type TaskBotsSearching,
  type TaskRailBots,
} from "./task-rail-context";
import {
  TaskSearchCloudChatsContext,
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

/** The bots of the task's surfaces, for the desktop column's panels. */
export function TaskRailScope(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly children: ReactNode;
}): ReactNode {
  useApplyPendingPanel(props.epicId, props.tabId);
  return <TaskBotsScope {...props} />;
}

/**
 * What a task's panels read from its bots, given around the column or the
 * drawer once its session is open: the notification indicators of the task's
 * chats, which the bots' states read; the canvas screen the front bot is found
 * on; the bots and teammates' bots the Bots panel lists; and Git Diff's Add
 * folder, which goes to a bot's box. All of it is computed for the task's chats
 * as they are drawn, so it is there before the task's own list is in.
 */
export function TaskBotsScope(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <ChatsAheadScope>
      <DrawnTaskBotsScope {...props} />
    </ChatsAheadScope>
  );
}

function DrawnTaskBotsScope(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, tabId } = props;
  const chats = useOpenTaskChatRows();
  return (
    <TaskChatIndicatorScope epicId={epicId} chats={chats}>
      <TaskAttentionScope epicId={epicId} tabId={tabId}>
        <TaskPanelCanvasScreenProvider>
          <TaskRailBotsScope epicId={epicId} tabId={tabId}>
            {/* Of the panels, only the lists of bots draw what is ahead. */}
            <OpenChatRowsContext value={null}>
              {props.children}
            </OpenChatRowsContext>
          </TaskRailBotsScope>
        </TaskPanelCanvasScreenProvider>
      </TaskAttentionScope>
    </TaskChatIndicatorScope>
  );
}

const NO_BOTS: ReadonlyArray<TaskBotSummary> = [];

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
  const drawn = useOpenTaskBots(epicId);
  const ahead = useChatsDrawnAhead();
  const bots = ahead ? NO_BOTS : drawn;
  const first = drawn.at(0);
  const teammates = useRailTeammates(
    epicId,
    first?.opening ? first.chat : undefined,
  );
  const drafts = useDraftTaskBots(epicId, tabId, drawn);
  const ownCount = drawn.length + drafts.length;
  const rowCount = ownCount + teammates.bots.length;
  const alone = useOwnBotsAreAll();
  const listStatus = useBotListStatus({
    ahead,
    rowCount,
    teammates: teammates.status,
  });
  // The early proof can settle the heading here, but only a separately
  // answered list can supply a count to the next session.
  const status = alone && listStatus === "pending" ? "complete" : listStatus;
  const refreshing = useRefreshingBotCount(
    ahead ? null : listStatus,
    bots,
    teammates.bots,
    ownCount,
  );
  const lastCount = alone ? null : refreshing;
  const frontBotId = useFrontBotChatId(tabId);
  const addFolder = useAddFolderAction({
    epicId,
    sessionHostId,
    bots,
    frontBotId,
  });
  const railBots = useMemo<TaskRailBots>(
    () => ({ bots, frontBotId, sessionHostId, rowCount, lastCount }),
    [bots, frontBotId, sessionHostId, rowCount, lastCount],
  );
  const [botsSearching, setBotsSearching] = useState(false);
  const searching = useMemo<TaskBotsSearching>(
    () => ({ searching: botsSearching, setSearching: setBotsSearching }),
    [botsSearching],
  );

  return (
    <TaskRailBotsContext value={railBots}>
      <BotsAheadContext value={ahead ? drawn : null}>
        <BotListStatusContext value={status}>
          <TaskSearchCloudChatsContext value={teammates.rows}>
            <TeammateTaskBotsContext value={teammates.bots}>
              <TeammateThreadsOfOwnBotsContext value={teammates.threads}>
                <TaskBotsSearchingContext value={searching}>
                  <NoGitWorktreesActionContext value={addFolder}>
                    {props.children}
                  </NoGitWorktreesActionContext>
                </TaskBotsSearchingContext>
              </TeammateThreadsOfOwnBotsContext>
            </TeammateTaskBotsContext>
          </TaskSearchCloudChatsContext>
        </BotListStatusContext>
      </BotsAheadContext>
    </TaskRailBotsContext>
  );
}

/** Whether the rows a task's lists draw are all its bots. */
function useBotListStatus(input: {
  readonly ahead: boolean;
  readonly rowCount: number;
  readonly teammates: BotListStatus;
}): BotListStatus {
  const { ahead, rowCount, teammates } = input;
  const handle = useMaybeOpenEpicHandle();
  const answered = useEpicChatRecordListAuthoritative();
  const failed = useEpicChatRecordListFailed();
  const shown = useEpicShown();
  const snapshotError = useEpicSnapshotFetchError();
  const legacy =
    useHostMethodSupport(handle?.hostId ?? null, "epic.listChatRecords") ===
    false;
  // The computer sends chats ahead of the list only where nobody else has a
  // part in the task. That there are none is for the list itself to say.
  if (ahead && rowCount > 0) return "complete";
  // Only the snapshot answers for a legacy host. A failed refresh
  // does not invalidate a snapshot the task has already shown.
  if (
    teammates === "failed" ||
    (!shown && snapshotError !== null) ||
    (failed && !legacy)
  )
    return "failed";
  // Drawn ahead, the task's list looks answered here.
  if (ahead) return "pending";
  if (!shown || (!answered && !legacy)) return "pending";
  return teammates;
}

function sameBotKeys(
  previous: ReadonlySet<string>,
  current: ReadonlySet<string>,
): boolean {
  if (previous === current) return true;
  if (previous.size !== current.size) return false;
  for (const key of current) if (!previous.has(key)) return false;
  return true;
}

interface CountedBots {
  readonly handle: OpenEpicStoreHandle;
  readonly viewer: string;
  readonly teamCount: number;
  readonly keys: ReadonlySet<string>;
  readonly carried: boolean;
}

/**
 * Within a session own bots and drafts are live, even during team discovery.
 * On a host restart the registry carries the rows into a replacement session.
 * There the old answer can count only the same list, never a partial copy.
 * An early answer belongs to its own proof and cannot be carried.
 */
function keepBotListAnswer(
  last: CountedBots | null,
  current: CountedBots,
  complete: boolean,
): CountedBots | null {
  if (
    !last ||
    last.viewer !== current.viewer ||
    last.handle.epicId !== current.handle.epicId ||
    last.handle.userId !== current.handle.userId
  )
    return complete ? current : null;
  const sameSession = last.handle === current.handle && !last.carried;
  if (!complete && sameSession) return last;
  const sameRows =
    last.teamCount === current.teamCount &&
    sameBotKeys(last.keys, current.keys);
  if (complete) return sameSession && sameRows ? last : current;
  if (!sameRows || current.keys.size === 0) return null;
  return last.handle === current.handle ? last : { ...current, carried: true };
}

function useRefreshingBotCount(
  status: BotListStatus | null,
  bots: readonly TaskBotSummary[],
  team: readonly TeammateTaskBot[],
  ownCount: number,
): TaskRailBots["lastCount"] {
  const handle = useMaybeOpenEpicHandle();
  const viewer = useAuthStore((state) => state.contextMetadata?.userId);
  const lost = useMaybeEpicStore(
    (state) => state.accessLost || state.epicDeleted !== null,
    true,
  );
  const keys = useMemo(() => {
    const rows = new Set<string>();
    for (const { chat } of bots) {
      rows.add(chatRecordKey(chat.userId ?? "", chat.hostId ?? "", chat.id));
    }
    for (const bot of team) rows.add(bot.key);
    return rows;
  }, [bots, team]);
  const [last, setLast] = useState<CountedBots | null>(null);
  const complete = status === "complete";
  const answer =
    handle &&
    viewer &&
    !lost &&
    (complete || status === "pending") &&
    keys.size === bots.length + team.length
      ? keepBotListAnswer(
          last,
          { handle, viewer, keys, teamCount: team.length, carried: false },
          complete,
        )
      : null;
  if (answer !== last) setLast(answer);
  if (!answer || complete) return null;
  if (answer.carried) return "carried";
  return ownCount + Math.max(answer.teamCount, team.length);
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
