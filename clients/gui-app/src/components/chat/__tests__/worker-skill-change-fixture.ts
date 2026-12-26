import {
  withWorkerSkillChanges,
  workerSkillChangesByTurn,
} from "@/components/chat/worker-skill-changes";
import type { WorkerSkillChange } from "@/lib/skill-store/skill-store-answers";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";

export const WORKER_NAME = "Reword steps";

/** An update of the skill `skillId` by a worker of the bot's, made at `at`. */
export function workerChange(skillId: string, at: number): WorkerSkillChange {
  return {
    at,
    change: {
      operation: "update",
      environmentId: "env-a",
      skillId,
      version: `${skillId}-${String(at)}`,
      name: skillId,
      waiting: false,
    },
    settles: false,
    worker: { chatId: "chat-worker", name: WORKER_NAME, deleted: false },
  };
}

/** `rows` with `changes` laid into them, as the chat tile does it. */
export function laidInto(
  rows: readonly ChatMessage[],
  changes: readonly WorkerSkillChange[],
  window: TranscriptWindow | null,
): readonly ChatMessage[] {
  const focused = window !== null && window.focused !== null;
  return withWorkerSkillChanges(
    rows,
    workerSkillChangesByTurn(changes, rows, window, focused),
    window,
    focused,
  );
}
