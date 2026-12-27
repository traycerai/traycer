import { officeAgentIsShown } from "@/lib/comm-graph/office/office-room-plates";
import type { OfficePlanInput } from "@/lib/comm-graph/office/views/office-view";

/** A seat and the agent it is to go to. */
export type OfficeSeatClaim = readonly [seatId: string, agentId: string];

/**
 * Who is to have which seat again, the best claim first, for a plan that gives
 * each seat and each agent to the first claim there is on it: whoever had the
 * place and then whoever was given it, and in both those who are there first.
 */
export function officeSeatClaims({
  occupancy,
  partition,
  placesHad,
}: OfficePlanInput): ReadonlyArray<OfficeSeatClaim> {
  const claims = [
    ...Array.from(placesHad).flatMap(([seatId, agentIds]) =>
      agentIds.map((agentId): OfficeSeatClaim => [seatId, agentId]),
    ),
    ...occupancy,
  ];
  const isThere = ([, agentId]: OfficeSeatClaim): boolean =>
    officeAgentIsShown(partition, agentId);
  return [
    ...claims.filter(isThere),
    ...claims.filter((claim) => !isThere(claim)),
  ];
}
