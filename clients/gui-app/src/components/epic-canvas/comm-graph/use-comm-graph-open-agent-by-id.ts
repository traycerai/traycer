import { useCallback } from "react";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";

/** What opens the agent of an id, or `null` for one that has no link. */
export type CommGraphAgentOpener = (agentId: string) => (() => void) | null;

/**
 * The sender-side heading link: resolve an id against the epic's agents and
 * open that tile. No scroll - origin refs are receiver-side, so the sender's
 * transcript carries no captured anchor to scroll to. Only an agent the task
 * holds a record of has one, not one known by its card alone.
 *
 * Lives in its own module rather than beside the panel that uses it: a file
 * that exports both a component and a hook cannot be hot-replaced.
 */
export function useCommGraphOpenAgentById(
  agents: ReadonlyArray<CommGraphAgentNode>,
  onOpenAgent: (agent: CommGraphAgentNode) => void,
): CommGraphAgentOpener {
  return useCallback(
    (agentId: string) => {
      const target = agents.find((candidate) => candidate.id === agentId);
      if (target === undefined || target.card !== undefined) return null;
      return () => onOpenAgent(target);
    },
    [agents, onOpenAgent],
  );
}
