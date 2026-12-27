/**
 * The Floor's plan: today's `layoutOffice`, behind the contract's signature.
 *
 * It is deliberately the thinnest wrapper in the set. `layoutOffice` already
 * returns a whole `OfficeLayout` - it is decorated in place with seat ids,
 * anchors, corridors, signs and the stability flags - so there is nothing left
 * to add here but the names, and adding anything else would be a second packer's
 * worth of Floor behaviour living outside the packer.
 *
 * Three inputs are IGNORED by the packing, each for its own reason:
 *
 * - `occupancy` and `needsCapacity`, because the Floor has no reserve seats:
 *   every agent gets a desk, so there is never a claimed seat to route around
 *   and never a shortfall to make room for.
 * - `partition`, because the Floor's rooms are the lineage's own cabins and
 *   pods, which `layoutOffice` reads off `parentId` directly. The partition is
 *   what the views that BUILD from teams need. The names on the doors read who
 *   is shown from it.
 * - `viewport`, because the packing goes by the agent set. Of the floor before
 *   it, it keeps only the size: the Floor seats everybody anew every time,
 *   which is exactly what `stable: false` says about it.
 */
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
