import { v4 as uuidv4 } from "uuid";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  appendMentionToDraftContent,
  draftEndSelection,
} from "@/components/task-bots/message-bot-about-chat";
import {
  botTakesMessageNow,
  botTileRef,
  currentOwnBot,
} from "@/components/task-bots/message-bot-reach";
import { requestChatComposerFocus } from "@/lib/composer/chat-composer-focus-request";
import {
  classifiableChat,
  openInSidePane,
  settledTaskChatRole,
} from "@/lib/bots-in-tasks";
import {
  openInBotsPane,
  taskChatTileRef,
} from "@/lib/bots-in-tasks/open-task-pane";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import type { MobileTileOpenTarget } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { readNestedFocusNavigation } from "@/lib/nested-focus-navigation-ref";
import { readMobileTwoTilesFit } from "@/hooks/ui/use-mobile-layout-form";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  isMobileViewport,
  useIsMobileViewport,
} from "@/hooks/ui/use-mobile-viewport";
import { usePanelVisibilityOverrides } from "@/lib/layout/rail-view";
import { displayTitle } from "@/lib/display-title";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isOpenableEpicNodeKind,
  makeOpenableNodeRef,
} from "@/stores/epics/canvas/types";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import {
  isLeftPanelSwitchedOff,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import {
  railPanelForTaskPanelView,
  useTaskPanelStore,
  type TaskPanelView,
  type TaskThreadFilter,
} from "@/stores/task-bots/task-panel-store";
import { setWorkingAgentsOpen } from "@/stores/task-bots/working-agents-open-store";
import { taskChatRowOf, type TaskChatRow } from "./task-bots-model";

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
  openInBotsPane(taskId, botTileRef(taskId, bot, sessionHostId));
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
 * {@link openBotTab}, with `mention` added to the end of the message box of
 * the task's bot `botId`, the caret after it and the box focused once it
 * shows: what was typed there stays, and a draft that already ends with the
 * same chip is left as it is. Nothing is sent. The bot is read as it is now,
 * so one archived, moved or no longer the person's since it was offered is
 * not written to. Writes and opens nothing, and answers `false`, for a bot
 * whose message box would not take it ({@link botTakesMessageNow}), such as
 * one that would open as its read-only published copy.
 */
export function openBotWithMention(
  taskId: string,
  botId: string,
  sessionHostId: string,
  mention: JsonContent,
): boolean {
  const bot = currentOwnBot(taskId, botId);
  if (bot === null || !botTakesMessageNow(taskId, botId, sessionHostId)) {
    return false;
  }
  const address = { epicId: taskId, chatId: bot.id };
  const next = appendMentionToDraftContent(
    readComposerDraftSnapshot(address).content,
    mention,
  );
  if (next !== null) {
    // The caret is stored at the end, so an editor that mounts with this
    // draft starts after the chip even where nothing focuses it.
    useComposerDraftStore
      .getState()
      .replaceDraft(address, next, draftEndSelection(next));
  }
  openInBotsPane(taskId, botTileRef(taskId, bot, sessionHostId));
  requestChatComposerFocus(address);
  return true;
}

/**
 * Shows `view` in the task's panel, opening the panel, with Threads set to
 * `threadFilter` when it is not null. The desktop column opens the rail panel
 * that shows it (`railPanelForTaskPanelView`), or only opens when the person
 * switched every such panel off, which hides the controls that call this
 * (`useTaskPanelViewReachable`); the phone's drawer shows the view.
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
  // A phone draws no column: the panel is a drawer over the task.
  if (isMobileViewport()) {
    useTaskPanelStore.getState().showView(tabId, view);
    useLeftPanelStore.getState().setMainCollapsed(tabId, false);
    useMobileTaskPanelStore.getState().setOpen(tabId, true);
    return;
  }
  const panelId = railPanelForTaskPanelView(view, isLeftPanelSwitchedOff);
  if (panelId === null) {
    useLeftPanelStore.getState().setMainCollapsed(tabId, false);
    return;
  }
  useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, panelId);
}

/**
 * Whether a control that opens `view` has somewhere to land: always in the
 * phone's drawer, which offers every view, and on desktop while one of the
 * rail panels that show it is not switched off.
 */
export function useTaskPanelViewReachable(view: TaskPanelView): boolean {
  const phone = useIsMobileViewport();
  const overrides = usePanelVisibilityOverrides();
  return (
    phone ||
    railPanelForTaskPanelView(
      view,
      (panelId) => overrides[panelId] === false,
    ) !== null
  );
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
 * Opens an agent's chat beside its bot, in the task's side pane, as a
 * thread's or an artifact's row opens: a tab already open for it is focused,
 * and a task with no side pane gets one. Its tile keeps an agent's chat
 * closed to people.
 */
export function openAgentChat(
  taskId: string,
  sessionHostId: string,
  chat: TaskChatRow,
): void {
  openInSidePane(
    taskId,
    taskChatTileRef({
      taskId,
      chatId: chat.id,
      name: displayTitle(chat.title, "agent"),
      ownerHostId: chat.hostId,
      ownerUserId: chat.userId,
      sessionHostId,
    }),
  );
}

/**
 * Opens a chat of the open task by what it is: a bot as its tab
 * ({@link openBotTab}); a thread, an agent or an artifact's chat as its own tab
 * beside its bot, in the task's side pane. On a phone where two tiles fit,
 * a press inside a tile of this task, on screen (`mobileTarget`, the other
 * tile), opens it in that other tile, so the tile pressed in keeps its place.
 * It never changes how another chat is shown. Opens nothing while the task is
 * not open, for a chat it does not hold, or for one whose kind is not settled
 * yet.
 */
export function openTaskChat(
  taskId: string,
  chatId: string,
  mobileTarget: MobileTileOpenTarget | null,
): void {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return;
  const state = handle.store.getState();
  const chat = chatRow(state.chats.byId, chatId);
  if (chat === null) return;
  const role = settledTaskChatRole(
    classifiableChat(chat),
    taskChatCensus(state),
  );
  if (role === null) return;
  if (role === "bot") {
    openBotTab(taskId, taskChatRowOf(chat), handle.hostId);
    return;
  }
  const node = taskChatTileRef({
    taskId,
    chatId,
    // An artifact's chat has no bot, so it keeps the general "Untitled agent".
    name: displayTitle(chat.title, role === "artifact-chat" ? "chat" : role),
    ownerHostId: chat.hostId,
    ownerUserId: chat.userId,
    sessionHostId: handle.hostId,
  });
  const tabs = useEpicCanvasStore.getState();
  if (
    mobileTarget === null ||
    tabs.activeTabId !== mobileTarget.tabId ||
    tabs.tabsById[mobileTarget.tabId]?.epicId !== taskId ||
    !readMobileTwoTilesFit()
  ) {
    openInSidePane(taskId, node);
    return;
  }
  openTileWithNavigation(
    {
      node,
      target: { tabId: mobileTarget.tabId },
      gesture: "explicit",
      modifiers: null,
      placement: null,
      dedupe: true,
      source: "direct_ui",
    },
    readNestedFocusNavigation() ?? commitWithoutNavigation,
    { ...MANUAL_TILE_OPEN, provenance: "user", mobileTarget },
  );
}
