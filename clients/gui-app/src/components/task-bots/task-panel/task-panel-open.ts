import { v4 as uuidv4 } from "uuid";
import { teamSandboxOwnerIdentity } from "@/lib/chats/team-sandbox-owner-identity";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { readNestedFocusNavigation } from "@/lib/nested-focus-navigation-ref";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import { openInSidePane } from "@/lib/bots-in-tasks";
import {
  openInBotsPane,
  taskChatTileRef,
} from "@/lib/bots-in-tasks/open-task-pane";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { displayTitle } from "@/lib/display-title";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  isOpenableEpicNodeKind,
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import {
  useTaskPanelStore,
  type TaskPanelView,
  type TaskThreadFilter,
} from "@/stores/task-bots/task-panel-store";
import { setWorkingAgentsOpen } from "@/stores/task-bots/working-agents-open-store";
import type { TaskChatRow } from "./task-bots-model";

/**
 * Opens a bot's chat as its tab in the task: focused where it already is,
 * live or as its published copy, else added to the task's bots pane (made on
 * the left when the task has none), as the published copy when the bot's
 * computer is known to refuse the task's store. Mints the task's view tab
 * when it has none. The chat marks itself seen once it shows.
 *
 * Opens nothing for a terminal agent the host is still converting into a
 * chat, as the task's chat list leaves its row unopenable.
 */
export function openBotTab(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
): void {
  if (bot.pendingMove) return;
  const node = taskChatTileRef({
    taskId,
    chatId: bot.id,
    name: displayTitle(bot.title, "bot"),
    ownerHostId: bot.hostId,
    ownerUserId: bot.userId,
    sessionHostId,
  });
  openInBotsPane(taskId, node);
}

/** {@link openBotTab}, with the bot's working agents listed above its message box. */
export function openBotAgents(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
): void {
  setWorkingAgentsOpen(bot.id, true);
  openBotTab(taskId, bot, sessionHostId);
}

/**
 * {@link openBotTab}, with `text` added to the end of the bot's message box
 * for the person to finish and send.
 */
export function openBotWithDraft(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
  text: string,
): void {
  const address = { epicId: taskId, chatId: bot.id };
  const current = readComposerDraftSnapshot(address);
  // A null selection puts the caret at the end of the new content.
  useComposerDraftStore
    .getState()
    .replaceDraft(
      address,
      appendBlocks(current.content, [
        { type: "paragraph", content: [{ type: "text", text }] },
      ]),
      null,
    );
  openBotTab(taskId, bot, sessionHostId);
}

/**
 * Shows `view` in the task's panel, opening the panel, with Threads set to
 * `threadFilter` when it is not null.
 */
export function showTaskPanel(
  taskId: string,
  view: TaskPanelView,
  threadFilter: TaskThreadFilter | null,
): void {
  const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(taskId);
  if (tabId === null) {
    useTaskPanelStore.getState().requestView(taskId, { view, threadFilter });
    return;
  }
  if (threadFilter !== null) {
    useTaskPanelStore.getState().setThreadFilter(tabId, threadFilter);
  }
  useTaskPanelStore.getState().showView(tabId, view);
  useLeftPanelStore.getState().setMainCollapsed(tabId, false);
  // A phone draws no column: the panel is a drawer over the task.
  if (isMobileViewport()) {
    useMobileTaskPanelStore.getState().setOpen(tabId, true);
  }
}

/** Opens an artifact beside the chat, in the task's side pane. */
export function openTaskArtifact(
  epicId: string,
  artifact: ArtifactProjection,
  sessionHostId: string,
): void {
  if (!isOpenableEpicNodeKind(artifact.kind)) return;
  openInSidePane(
    epicId,
    makeOpenableNodeRef({
      id: artifact.id,
      instanceId: uuidv4(),
      type: artifact.kind,
      name: displayTitle(artifact.title, artifact.kind),
      hostId: sessionHostId,
    }),
  );
}

/**
 * Opens an agent's chat in the task canvas's active pane, as the command
 * palette's Agents page opens it, focusing a tab already open for it. A
 * canvas with no pane yet places the tile itself. Its tile keeps an agent's
 * chat closed to people.
 */
export function openAgentChat(
  tabId: string,
  sessionHostId: string,
  chat: TaskChatRow,
): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return;
  const firstPaneId =
    canvas.root === null ? null : (collectPanes(canvas.root)[0]?.id ?? null);
  const paneId = canvas.activePaneId ?? firstPaneId;
  const sandboxOwner = teamSandboxOwnerIdentity(chat.hostId, chat.userId);
  const ref: EpicCanvasTileRef = {
    id: chat.id,
    instanceId: uuidv4(),
    type: "chat",
    name: displayTitle(chat.title, "agent"),
    hostId: chat.hostId ?? sessionHostId,
    ...(sandboxOwner === undefined ? {} : { ownerUserId: sandboxOwner }),
  };
  openTileWithNavigation(
    {
      node: ref,
      target: { tabId },
      gesture: "explicit",
      modifiers: null,
      placement: paneId === null ? null : { kind: "tab", paneId, index: null },
      dedupe: true,
      source: "direct_ui",
    },
    readNestedFocusNavigation() ?? commitWithoutNavigation,
    { ...MANUAL_TILE_OPEN, provenance: "user" },
  );
}
