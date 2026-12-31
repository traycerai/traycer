import type { TaskChatCensus } from "@/lib/bots-in-tasks";
import type { TaskChatRow } from "./task-bots-model";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import type { EpicAgentActivity } from "@/lib/agent-activity";
import { createContext } from "react";
import type { WorkerIndex, WorkerOrder } from "./worker-index";
import type { WorkerProjection } from "./worker-outline";

export interface PanelWorkers {
  readonly index: WorkerIndex;
  readonly order: WorkerOrder;
  readonly blocks: ReadonlyMap<string, WorkerBlock>;
  readonly ready: boolean;
}
export const PanelWorkersContext = createContext<PanelWorkers | null>(null);

export interface WorkerBlock extends WorkerProjection {
  /** Stable across changes to other bots, without retaining an obsolete task-wide index. */
  readonly key: object;
}

export interface PanelScroll {
  readonly keys: readonly string[];
  readonly focus: boolean;
  readonly arrow: string | null;
}
export const PanelScrollContext = createContext<(request: PanelScroll) => void>(
  () => undefined,
);

export interface WorkerStatus {
  readonly chats: readonly TaskChatRow[];
  readonly census: TaskChatCensus;
  readonly needs: ReadonlyMap<string, NeedsYouReason>;
  readonly activity: EpicAgentActivity;
  readonly failures: ReadonlyMap<string, boolean>;
  readonly order: WorkerOrder;
}
export const KeptRootsContext = createContext<WorkerOrder["keptRoots"] | null>(
  null,
);
export const WorkerStatusContext = createContext<WorkerStatus | null>(null);
