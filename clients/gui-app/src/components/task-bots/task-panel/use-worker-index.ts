import { useState } from "react";
import type { TaskChatCensus } from "@/lib/bots-in-tasks";
import type { TaskChatRow } from "./task-bots-model";
import { indexWorkers, type WorkerIndex } from "./worker-index";

interface IndexedRows {
  chats: readonly TaskChatRow[];
  census: TaskChatCensus;
  index: WorkerIndex;
}

export function useWorkerIndex(
  chats: readonly TaskChatRow[],
  census: TaskChatCensus,
  enabled: true,
): WorkerIndex;
export function useWorkerIndex(
  chats: readonly TaskChatRow[],
  census: TaskChatCensus,
  enabled: boolean,
): WorkerIndex | null;
export function useWorkerIndex(
  chats: readonly TaskChatRow[],
  census: TaskChatCensus,
  enabled: boolean,
): WorkerIndex | null {
  const [previous, setPrevious] = useState<IndexedRows | null>(null);
  if (!enabled) {
    if (previous) setPrevious(null);
    return null;
  }
  if (previous?.chats === chats && previous.census === census)
    return previous.index;
  const index = indexWorkers(chats, census, previous?.index ?? null);
  setPrevious({ chats, census, index });
  return index;
}
