import { toast } from "sonner";
import {
  chatLookupVerdict,
  ensureChatsHeld,
  subscribeChatLookupVerdicts,
} from "@/lib/chats/ensure-chats-held";
import {
  classifiableChat,
  unresolvedTaskChatParent,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import {
  lastExplicitNestedFocusIntentSeq,
  lastReturnedToNestedFocusRequestSeq,
  subscribeExplicitNestedFocusIntents,
} from "@/lib/nested-focus-navigation-intent";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { seededOpenerPaneId } from "@/stores/epics/canvas/tile-tree";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** How long an action waits for its task to open before it is dropped. */
const READY_DEADLINE_MS = 30_000;

/** The wait still pending for each task, by its cancel. */
const pendingByTask = new Map<string, () => void>();

/** What the person is told when the task says the chat cannot open. */
const CHAT_UNAVAILABLE = "Couldn't open the chat: it isn't available.";

/** What the person is told when the task did not open in time. */
export interface TaskChatGiveUp {
  readonly message: string;
  /** Repeats the whole click, opening the task again. */
  readonly retry: () => void;
}

/**
 * Runs `act` once `taskId` has a live session, `chatId` is in its store and
 * its view tab has landed, at once when all three already hold. Waiting for
 * the landing keeps an open from beating the bot tabs a first landing seeds,
 * so it focuses the bot's tab there instead of adding a second one. While the
 * task lists only unarchived chats, a chat its answered list does not hold is
 * read by id within the same wait, which ends, and the person is told, once
 * the task says it has no such chat or the read failed, and the action waits
 * as well for a parent the chat's kind rests on, which a child read before
 * its parent has only once the parent lands.
 *
 * The wait belongs to the activation that asked for it: the first view tab
 * of the task to become active and the first session the task gets. It is
 * dropped without a word when a later call for the same task replaces it,
 * when that tab closes or stops being the active tab, or when the task's
 * session changes, since the person has moved on. While the task lists only
 * unarchived chats, a read can hold it well past the landing, so it is also
 * dropped once the person chooses a tile in that tab or returns to an earlier
 * focus request. Past the deadline it is dropped and the person is told, with
 * a way to try again.
 */
export function whenTaskChatReady(
  taskId: string,
  chatId: string,
  act: (handle: OpenEpicStoreHandle, chat: ChatProjection) => void,
  giveUp: TaskChatGiveUp,
): void {
  pendingByTask.get(taskId)?.();
  const registry = getOpenEpicRegistry();
  let boundTabId: string | null = null;
  let boundHandle: OpenEpicStoreHandle | null = null;
  let unwatchHandle: (() => void) | null = null;
  let unwatchRegistry: (() => void) | null = null;
  let unwatchCanvas: (() => void) | null = null;
  let unwatchFocus: (() => void) | null = null;
  let focusBaseline = 0;
  let returnBaseline = 0;
  let readById = false;
  const stop = (): void => {
    clearTimeout(timer);
    unwatchHandle?.();
    unwatchRegistry?.();
    unwatchCanvas?.();
    unwatchFocus?.();
    if (pendingByTask.get(taskId) === stop) pendingByTask.delete(taskId);
  };
  /** False once the activation this wait belongs to is gone. */
  const stillBound = (): boolean => {
    const canvas = useEpicCanvasStore.getState();
    if (boundTabId === null) {
      const activeTabId = canvas.activeTabId;
      if (
        activeTabId !== null &&
        canvas.tabsById[activeTabId]?.epicId === taskId
      ) {
        boundTabId = activeTabId;
        focusBaseline = lastExplicitNestedFocusIntentSeq(taskId, activeTabId);
        returnBaseline = lastReturnedToNestedFocusRequestSeq(
          taskId,
          activeTabId,
        );
      }
    } else if (
      canvas.activeTabId !== boundTabId ||
      canvas.tabsById[boundTabId] === undefined
    ) {
      return false;
    }
    const handle = registry.peek(taskId);
    if (boundHandle === null) {
      if (handle !== null) {
        boundHandle = handle;
        unwatchHandle = subscribeChatLookupVerdicts(handle.store, check);
      }
    } else if (handle !== boundHandle) {
      return false;
    }
    return true;
  };
  /** Whether the person navigated within the bound tab during a partial wait. */
  const focusSuperseded = (tabId: string, state: OpenEpicState): boolean =>
    state.chatListCoverage !== "whole" &&
    (lastExplicitNestedFocusIntentSeq(taskId, tabId) > focusBaseline ||
      lastReturnedToNestedFocusRequestSeq(taskId, tabId) > returnBaseline);
  const check = (): void => {
    if (!stillBound()) {
      stop();
      return;
    }
    if (boundTabId === null || boundHandle === null) return;
    const state = boundHandle.store.getState();
    if (focusSuperseded(boundTabId, state)) {
      stop();
      return;
    }
    const chats = state.chats.byId;
    if (!Object.hasOwn(chats, chatId)) {
      // A list of unarchived chats never brings an archived one: once it has
      // answered without the chat, the chat is read by id, once per wait.
      if (
        state.chatListCoverage === "whole" ||
        !state.chatRecordListAuthoritative
      ) {
        return;
      }
      if (!readById) {
        readById = true;
        ensureChatsHeld(boundHandle.store, [chatId]);
      }
      const verdict = chatLookupVerdict(boundHandle.store, chatId);
      if (verdict === "gone" || verdict === "notChat" || verdict === "failed") {
        stop();
        toast.error(CHAT_UNAVAILABLE, { id: `task-chat-ready:${taskId}` });
      }
      return;
    }
    if (!tabLanded(boundTabId)) return;
    // A chat read by id may wait on its parent for its kind: a task that
    // lists only unarchived chats acts once the reader has brought it.
    if (
      state.chatListCoverage !== "whole" &&
      unresolvedTaskChatParent(
        classifiableChat(chats[chatId]),
        taskChatCensus(state),
      ) !== null
    ) {
      return;
    }
    const handle = boundHandle;
    stop();
    act(handle, chats[chatId]);
  };
  pendingByTask.set(taskId, stop);
  const timer = setTimeout(() => {
    stop();
    toast.error(giveUp.message, {
      id: `task-chat-ready:${taskId}`,
      action: { label: "Try again", onClick: giveUp.retry },
    });
  }, READY_DEADLINE_MS);
  unwatchRegistry = registry.subscribe(check);
  unwatchCanvas = useEpicCanvasStore.subscribe(check);
  unwatchFocus = subscribeExplicitNestedFocusIntents(check);
  check();
}

/**
 * Whether a view tab shows a layout: one restored, one a landing seeded, or
 * one the person left. A missing layout, or only the seeded opener pane put
 * up while the task's records load, has not landed.
 */
function tabLanded(tabId: string): boolean {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined || canvas.root === null) return false;
  return seededOpenerPaneId(canvas.root) === null;
}
