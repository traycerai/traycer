import type { WorkerSkillChange } from "@/lib/skill-store/skill-store-answers";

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
