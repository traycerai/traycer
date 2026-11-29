import { v4 as uuidv4 } from "uuid";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import { openInSidePane } from "@/lib/bots-in-tasks";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import {
  openTileWithNavigation,
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { displayTitle } from "@/lib/display-title";
import { readNestedFocusNavigation } from "@/lib/nested-focus-navigation-ref";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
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
 * live or as its published copy, else added to the task's bots pane, as the
 * published copy when the bot's computer is known to refuse the task's
 * store. Mints the task's view tab when it has none. The chat marks itself
 * seen once it shows.
 */
export function openBotTab(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
): void {
  const node = taskChatTileRef({
    taskId,
    chatId: bot.id,
    name: displayTitle(bot.title, "bot"),
    ownerHostId: bot.hostId,
    ownerUserId: bot.userId,
    sessionHostId,
  });
  openInTask(taskId, node, botsPaneId(taskId));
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
  const current = readComposerDraftSnapshot(bot.id);
  // A null selection puts the caret at the end of the new content.
  useComposerDraftStore
    .getState()
    .replaceDraft(
      bot.id,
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

function openInTask(
  taskId: string,
  node: EpicCanvasTileRef,
  paneId: string | null,
): void {
  openTileWithNavigation(
    {
      node,
      target: { epicId: taskId },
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

function botsPaneId(taskId: string): string | null {
  const store = useEpicCanvasStore.getState();
  const tabId = store.resolveTabIdForEpic(taskId);
  if (tabId === null) return null;
  const canvas = store.canvasByTabId[tabId];
  if (canvas === undefined) return null;
  return findPaneByRole(canvas.root, "bots")?.id ?? null;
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
