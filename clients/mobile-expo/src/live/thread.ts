import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  effectiveChatRole,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { Thread } from "../client";
import { createActions } from "./actions";
import { appPresence } from "./presence";
import { createRecords } from "./records";
import { chatTitleKindForTask } from "./reference/chat-title-kinds";
import { createRowReader } from "./rows";
import { leaseChat, type ChatLine } from "./sessions";

/** Whether a typed message joins the running turn instead of queueing. */
function steersByDefault(handle: ChatSessionStoreHandle): boolean {
  const state = handle.store.getState();
  const role = effectiveChatRole(state).kind;
  const kind =
    role === "bot" || role === "thread" || role === "agent"
      ? role
      : (state.personWrite?.chatKind ??
        chatTitleKindForTask(handle.epicId, handle.chatId));
  return kind === "bot" || kind === "thread";
}

/** A chat open on one screen. Its session outlives it, warm, for a while. */
export function openThread(
  line: ChatLine,
  epicId: string,
  chatId: string,
  onClose: () => void,
): Thread {
  const lease = leaseChat(line, epicId, chatId);
  const { handle } = lease;
  const { store } = handle;
  const surface = globalThis.crypto.randomUUID();
  const steers = () => steersByDefault(handle);
  const rows = createRowReader(handle, line);
  const actions = createActions(handle, steers);
  const records = createRecords(handle, steers, rows.earlier);

  let shown = true;
  const showPresence = () => {
    const present = appPresence.get() && shown;
    handle.setSurfaceVisibility(surface, present);
    handle.setSurfaceAttending(surface, present);
  };
  showPresence();
  const stopPresence = appPresence.subscribe(showPresence);

  let closed = false;
  const stopStore = store.subscribe(seedSettings);
  seedSettings(store.getState());

  const thread: Thread = {
    session: handle,
    records,
    loadThrough: (id) => rows.loadThrough(id),
    locate: (target) => rows.locate(target),
    settled: (id) => actions.settled(id),
    submit: (message) => actions.submit(message),
    sendContent: (content) => actions.send(content),
    async send(text) {
      const refusal = await actions.send(textContent(text));
      if (refusal !== null) throw new Error(refusal.reason);
    },
    loadEarlier: () => void rows.loadEarlier(),
    setShown(next) {
      if (closed || next === shown) return;
      shown = next;
      showPresence();
    },
    // The stream catches up by itself, so this only shortens a wait.
    refresh: () => store.getState().wake(),
    close() {
      if (closed) return;
      closed = true;
      stopStore();
      stopPresence();
      rows.close();
      handle.setSurfaceAttending(surface, false);
      // A session nobody reports on counts as visible. This one is not, so a
      // kept chat that is still streaming updates slowly.
      handle.setSurfaceVisibility("closed", false);
      handle.clearSurfaceVisibility(surface);
      lease.release();
      onClose();
    },
  };
  return thread;
}

/** A chat starts from its own saved settings until the person picks others. */
function seedSettings(state: ChatSessionState): void {
  const saved = state.chat?.settings ?? null;
  if (
    state.snapshotLoaded &&
    state.currentComposerSettings === null &&
    saved !== null &&
    saved.model !== ""
  )
    state.setCurrentComposerSettings(saved);
}

function textContent(text: string): JsonContent {
  return {
    type: "doc",
    content: text.split(/\r?\n/).map((line) => ({
      type: "paragraph",
      content: line ? [{ type: "text", text: line }] : [],
    })),
  };
}
