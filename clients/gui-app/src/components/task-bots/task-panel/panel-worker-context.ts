import type { TaskChatCensus } from "@/lib/bots-in-tasks";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import type { ChatMigrationSlice } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type {
  TaskSearchCloudChatsContext,
  TeammateTaskBotsContext,
  TeammateThreadsOfOwnBotsContext,
} from "./use-teammate-task-bots";
import type { ContextType } from "react";
import type { AttentionContext } from "./task-attention";
import type {
  ArchivedTaskBot,
  TaskBotSummary,
  TaskChatRow,
} from "./task-bots-model";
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
  readonly origin: HTMLButtonElement;
  readonly keys: readonly string[];
  readonly focus: boolean;
  readonly arrow: string | null;
}
export const PanelScrollContext = createContext<(request: PanelScroll) => void>(
  () => undefined,
);

export const ShowWorkersContext = createContext(false);

// Consumers of the inventory need no update when only worker counts change.
export interface WorkerInventory {
  readonly bots: readonly TaskBotSummary[];
  readonly removed: readonly ArchivedTaskBot[];
  readonly records: ChatsSlice["byId"];
  readonly migration: ChatMigrationSlice["result"];
  readonly teammates: ContextType<typeof TeammateTaskBotsContext>;
  readonly threads: ContextType<typeof TeammateThreadsOfOwnBotsContext>;
  readonly cloud: ContextType<typeof TaskSearchCloudChatsContext>;
  readonly attention: ContextType<typeof AttentionContext>;
}
export const WorkerInventoryContext = createContext<
  "off" | "pending" | WorkerInventory
>("off");

export const PanelMigrationContext = createContext<
  WorkerInventory["migration"] | undefined
>(undefined);
export interface WorkerStatus {
  readonly scope: string;
  readonly isCurrent: () => boolean;
  readonly inventory: WorkerInventory;
  readonly chats: readonly TaskChatRow[];
  readonly census: TaskChatCensus;
  readonly needs: ReadonlyMap<string, NeedsYouReason>;
  readonly activity: EpicAgentActivity;
  readonly failures: ReadonlyMap<string, boolean>;
  readonly order: WorkerOrder;
}
export const KeptBotsContext = createContext<WorkerOrder["keptBots"] | null>(
  null,
);
export const WorkerStatusContext = createContext<WorkerStatus | null>(null);
