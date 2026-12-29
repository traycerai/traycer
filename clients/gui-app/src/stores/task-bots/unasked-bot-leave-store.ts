import { create } from "zustand";
import type { BotLeaveWindow } from "@/stores/task-bots/bot-rules-list-store";

/**
 * One press on a bot's Archive or Delete by a person who skips that window.
 * It has nothing on the screen, so it stands beside the open bot window and
 * other presses, and none of them ends it.
 */
export interface UnaskedBotLeave {
  readonly id: number;
  readonly taskId: string;
  readonly botChatId: string;
  readonly view: BotLeaveWindow;
  readonly pressedAt: number;
}

interface UnaskedBotLeaveState {
  readonly leaves: readonly UnaskedBotLeave[];
}

export const useUnaskedBotLeaveStore = create<UnaskedBotLeaveState>()(() => ({
  leaves: [],
}));

let nextId = 0;
/** Those carried out already: a surface drawn anew doesn't do it again. */
const started = new Set<number>();

/** Hands the press to the task's surface. A second one adds nothing. */
export function leaveBotUnasked(
  press: Pick<UnaskedBotLeave, "taskId" | "botChatId" | "view">,
): void {
  const { taskId, botChatId, view } = press;
  useUnaskedBotLeaveStore.setState(({ leaves }) => {
    const waiting = leaves.some(
      (leave) =>
        leave.taskId === taskId &&
        leave.botChatId === botChatId &&
        leave.view === view,
    );
    if (waiting) return {};
    nextId += 1;
    const pressed = {
      id: nextId,
      taskId,
      botChatId,
      view,
      pressedAt: Date.now(),
    };
    return { leaves: [...leaves, pressed] };
  });
}

/** True only for the first to carry it out. */
export function startUnaskedLeave(id: number): boolean {
  if (started.has(id)) return false;
  started.add(id);
  return true;
}

export function endUnaskedLeave(id: number): void {
  started.delete(id);
  useUnaskedBotLeaveStore.setState(({ leaves }) => ({
    leaves: leaves.filter((leave) => leave.id !== id),
  }));
}
