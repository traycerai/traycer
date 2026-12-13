import { botIdsAmong } from "@/lib/task-bots/bot-delete-guard";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  beginBotLeaving,
  endBotLeaving,
  endBotLeavingWhenShown,
} from "@/stores/task-bots/bot-leaving-store";

/** The task's store, as a delete reads and watches it. */
interface TaskStore {
  readonly getState: () => OpenEpicState;
  readonly subscribe: (listener: (state: OpenEpicState) => void) => () => void;
}

/**
 * Records every bot among `ids` as leaving by delete, before the delete is
 * checked and sent, so no other bot's archive or delete counts on one of
 * them. `null`, recording nothing, when one of them is already leaving.
 */
export function beginBotsDelete(
  taskId: string,
  state: OpenEpicState,
  ids: readonly string[],
): readonly string[] | null {
  const begun: string[] = [];
  for (const botId of botIdsAmong(state, ids)) {
    if (!beginBotLeaving(taskId, botId, "delete")) {
      for (const id of begun) endBotLeaving(taskId, id);
      return null;
    }
    begun.push(botId);
  }
  return begun;
}

/**
 * Ends a bot's delete record: at once when it was not deleted, else once the
 * task no longer lists it, so it is never counted as a bot the task keeps
 * in between.
 */
export function settleBotDelete(
  taskId: string,
  botId: string,
  store: TaskStore,
  deleted: boolean,
): void {
  if (!deleted) {
    endBotLeaving(taskId, botId);
    return;
  }
  endBotLeavingWhenShown(
    taskId,
    botId,
    store,
    (state) => !Object.hasOwn(state.chats.byId, botId),
  );
}
