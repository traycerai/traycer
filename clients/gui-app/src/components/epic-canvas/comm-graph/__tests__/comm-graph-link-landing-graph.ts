import { create } from "zustand";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";

export const SENDER_ID = "agent-sender";
export const CHAT_ID = "chat-1";

/** What the graph holds, and which of its two panels is open. */
export const useGraph = create<{
  readonly agents: ReadonlyArray<CommGraphAgentNode>;
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly panel: "agent" | "pair";
}>(() => ({ agents: [], events: [], panel: "agent" }));
