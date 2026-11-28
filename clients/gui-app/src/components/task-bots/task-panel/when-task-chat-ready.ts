import { toast } from "sonner";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** How long an action waits for its task to open before it is dropped. */
const READY_DEADLINE_MS = 30_000;

/** The wait still pending for each task, by its cancel. */
const pendingByTask = new Map<string, () => void>();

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
 * so it focuses the bot's tab there instead of adding a second one.
 *
 * The wait belongs to the activation that asked for it: the first view tab
 * of the task to become active and the first session the task gets. It is
 * dropped without a word when a later call for the same task replaces it,
 * when that tab closes or stops being the active tab, or when the task's
 * session changes, since the person has moved on. Past the deadline it is
 * dropped and the person is told, with a way to try again.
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
  const stop = (): void => {
    clearTimeout(timer);
    unwatchHandle?.();
    unwatchRegistry?.();
    unwatchCanvas?.();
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
        unwatchHandle = handle.store.subscribe(check);
      }
    } else if (handle !== boundHandle) {
      return false;
    }
    return true;
  };
  const check = (): void => {
    if (!stillBound()) {
      stop();
      return;
    }
    if (boundTabId === null || boundHandle === null) return;
    const chats = boundHandle.store.getState().chats.byId;
    if (!Object.hasOwn(chats, chatId) || !tabLanded(boundTabId)) return;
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
  check();
}

/**
 * Whether a view tab shows a layout: one restored, one a landing seeded, or
 * one the person left. A missing layout, or only the empty opener pane the
 * session put up while the task's records load, has not landed.
 */
function tabLanded(tabId: string): boolean {
  const state = useEpicCanvasStore.getState();
  const canvas = state.canvasByTabId[tabId];
  if (canvas === undefined || canvas.root === null) return false;
  const openerPaneId = state.seededOpenerPaneIdByTabId[tabId];
  return !(
    openerPaneId !== undefined &&
    canvas.root.kind === "pane" &&
    canvas.root.id === openerPaneId &&
    Object.keys(canvas.tilesByInstanceId).length === 0
  );
}
