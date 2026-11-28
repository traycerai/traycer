import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** How long an action waits for its task to open before it is dropped. */
const READY_DEADLINE_MS = 30_000;

/** The wait still pending for each task, by its cancel. */
const pendingByTask = new Map<string, () => void>();

interface ReadyChat {
  readonly handle: OpenEpicStoreHandle;
  readonly chat: ChatProjection;
}

/**
 * Runs `act` once `taskId` has a live session, `chatId` is in its store and
 * its view tab has landed, at once when all three already hold. Waiting for
 * the landing keeps an open from beating the bot tabs a first landing seeds,
 * so it focuses the bot's tab there instead of adding a second one.
 *
 * A later call for the same task replaces a wait still pending, and a wait
 * past the deadline is dropped.
 */
export function whenTaskChatReady(
  taskId: string,
  chatId: string,
  act: (handle: OpenEpicStoreHandle, chat: ChatProjection) => void,
): void {
  pendingByTask.get(taskId)?.();
  const now = readyChat(taskId, chatId);
  if (now !== null) {
    act(now.handle, now.chat);
    return;
  }
  const registry = getOpenEpicRegistry();
  let watchedHandle: OpenEpicStoreHandle | null = null;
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
  const check = (): void => {
    const handle = registry.peek(taskId);
    if (handle !== watchedHandle) {
      unwatchHandle?.();
      watchedHandle = handle;
      unwatchHandle = handle === null ? null : handle.store.subscribe(check);
    }
    const ready = readyChat(taskId, chatId);
    if (ready === null) return;
    stop();
    act(ready.handle, ready.chat);
  };
  const timer = setTimeout(stop, READY_DEADLINE_MS);
  pendingByTask.set(taskId, stop);
  unwatchRegistry = registry.subscribe(check);
  unwatchCanvas = useEpicCanvasStore.subscribe(check);
  check();
}

function readyChat(taskId: string, chatId: string): ReadyChat | null {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return null;
  const chats = handle.store.getState().chats.byId;
  if (!Object.hasOwn(chats, chatId)) return null;
  if (!taskTabLanded(taskId)) return null;
  return { handle, chat: chats[chatId] };
}

/**
 * Whether the task's view tab shows a layout: one restored, one a landing
 * seeded, or one the person left. A missing layout, or only the empty opener
 * pane the session put up while the task's records load, has not landed.
 */
function taskTabLanded(taskId: string): boolean {
  const state = useEpicCanvasStore.getState();
  const tabId = state.resolveTabIdForEpic(taskId);
  if (tabId === null) return false;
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
