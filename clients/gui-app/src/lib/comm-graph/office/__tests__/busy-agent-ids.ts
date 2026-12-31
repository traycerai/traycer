import { isOfficeHotStatus } from "@/lib/comm-graph/office/office-status";
import type { OfficeAgentStatus } from "@/lib/comm-graph/office/office-types";

/**
 * The agents the picture's messages name, in an epic whose busy agents are the
 * ones that talk.
 */
export function busyAgentIds(
  statusById: ReadonlyMap<string, OfficeAgentStatus>,
): ReadonlySet<string> {
  return new Set(
    Array.from(statusById)
      .filter(([, status]) => isOfficeHotStatus(status))
      .map(([agentId]) => agentId),
  );
}
