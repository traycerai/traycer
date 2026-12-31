import { create } from "zustand";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";
import type {
  FiledNeedsYouReason,
  NeedsYouReason,
} from "@/stores/notifications/needs-you-items";

/** A bot that a chat service keeps out until a person does something there. */
export interface BotServiceNeed {
  readonly epicId: string;
  readonly chatId: string;
  /** The service, by its id in the catalogue. */
  readonly provider: string;
  readonly reason: Exclude<NeedsYouReason, FiledNeedsYouReason>;
}

/**
 * The bots each task's chat services keep out, by task id; a task with none is
 * absent. An open task reads them from the server (`BotServiceNeeds`), and one
 * put in the background keeps what it read last.
 */
export const useBotServiceNeedsStore = create<{
  readonly byTask: ReadonlyMap<string, ReadonlyArray<BotServiceNeed>>;
}>(() => ({ byTask: new Map() }));

clearOnAccountChange(() =>
  useBotServiceNeedsStore.setState({ byTask: new Map() }),
);

export function setBotServiceNeeds(
  taskId: string,
  needs: ReadonlyArray<BotServiceNeed>,
): void {
  useBotServiceNeedsStore.setState((state) => {
    if (needs.length === 0 && !state.byTask.has(taskId)) return state;
    const byTask = new Map(state.byTask);
    if (needs.length === 0) byTask.delete(taskId);
    else byTask.set(taskId, needs);
    return { byTask };
  });
}
