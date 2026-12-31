import { useState } from "react";
import type { TaskChatCensus } from "@/lib/bots-in-tasks";
import type { TaskChatRow } from "./task-bots-model";
import type { WorkerStatus } from "./panel-worker-context";
import {
  indexWorkers,
  orderWorkers,
  type WorkerOrder,
  type WorkerIndex,
} from "./worker-index";

interface IndexedRows {
  chats: readonly TaskChatRow[];
  census: TaskChatCensus;
  index: WorkerIndex;
}

export function useWorkerIndex(
  chats: readonly TaskChatRow[],
  census: TaskChatCensus,
): WorkerIndex {
  const [previous, setPrevious] = useState<IndexedRows | null>(null);
  if (previous?.chats === chats && previous.census === census)
    return previous.index;
  const index = indexWorkers(chats, census, previous?.index ?? null);
  setPrevious({ chats, census, index });
  return index;
}

type OrderInput = Pick<WorkerStatus, "failures" | "needs" | "activity"> & {
  readonly index: WorkerIndex;
};

export function useWorkerOrder(input: OrderInput): WorkerOrder {
  const [last, setLast] = useState<{
    input: OrderInput;
    order: WorkerOrder;
  } | null>(null);
  const before = last?.input;
  if (
    last &&
    before?.index === input.index &&
    before.failures === input.failures &&
    before.needs === input.needs &&
    before.activity === input.activity
  )
    return last.order;
  const order = orderWorkers(input.index, input, last?.order ?? null);
  setLast({ input, order });
  return order;
}
