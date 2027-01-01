// Repack by host and parentId. Keep existing storeys even when empty,
// retaining grid width, storey heights and peak resident counts.
// Every agent gets a desk, so packing needs neither occupancy nor reserves.
// Use partition visibility for door lettering after layoutOffice packs.
import {
  layoutOffice,
  letterOfficeFloor,
} from "@/lib/comm-graph/office/office-layout";
import type {
  OfficePlanFn,
  OfficeView,
} from "@/lib/comm-graph/office/views/office-view";

export const redressFloor: OfficeView["redress"] = (layout, facts) =>
  letterOfficeFloor(
    layout,
    facts.agents.filter(
      (agent) => facts.partition.members.get(agent.id)?.shown === true,
    ),
  );

export const planFloor: OfficePlanFn = (input) =>
  redressFloor(
    layoutOffice(input.agents, input.previous ?? input.draft),
    input,
  );
