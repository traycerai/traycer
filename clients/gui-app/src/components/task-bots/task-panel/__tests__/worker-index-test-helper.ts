import { censusOf } from "@/lib/bots-in-tasks/classify-task-chat";
import type { TaskChatRow } from "../task-bots-model";
import { indexWorkers, type WorkerIndex } from "../worker-index";

export function workerIndexForTest(
  chats: readonly TaskChatRow[],
  uncheckedChatIds: readonly string[],
  previous: WorkerIndex | null,
): WorkerIndex {
  return indexWorkers(
    chats,
    censusOf({ chatIds: chats.map((chat) => chat.id), uncheckedChatIds }),
    previous,
  );
}
