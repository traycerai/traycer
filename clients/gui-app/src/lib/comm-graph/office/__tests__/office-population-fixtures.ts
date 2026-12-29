import {
  partitionOfficePopulation,
  type OfficePopulation,
} from "@/lib/comm-graph/office/office-population";
import type { OfficeAgentInput } from "@/lib/comm-graph/office/office-types";

/** The population of an office in which everybody given is there. */
export function shownOfficePopulation(input: {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  readonly namedAgentIds: ReadonlySet<string>;
}): OfficePopulation {
  const { agents, namedAgentIds } = input;
  return partitionOfficePopulation({
    agents,
    shownAgentIds: new Set(agents.map((agent) => agent.id)),
    namedAgentIds,
    aheadAgentIds: namedAgentIds,
  });
}
