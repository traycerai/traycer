import { createContext } from "react";
import type { WorkerIndex } from "./worker-index";
import type { WorkerProjection } from "./worker-outline";

export interface PanelWorkers {
  readonly index: WorkerIndex;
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
