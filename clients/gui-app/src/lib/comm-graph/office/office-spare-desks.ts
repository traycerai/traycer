/**
 * WHICH DESKS STAND EMPTY, for the views whose plan leaves some free.
 *
 * As many as a plan made for whoever is here now would have to spare, so the
 * number says something about this position and nothing about the ones the
 * office was looked at from before. An office that has grown for people who are
 * not here keeps its size and its places, and its other free desks are not
 * drawn.
 */
import type { OfficePopulation } from "@/lib/comm-graph/office/office-population";
import type {
  OfficeLayout,
  OfficeSeat,
} from "@/lib/comm-graph/office/office-types";

export interface OfficeSpareDesks {
  readonly seatIds: ReadonlySet<string>;
  /** The ones of them that say so in words: one in each row. */
  readonly letteredSeatIds: ReadonlySet<string>;
}

/** For a view that says nothing about them, or a layout it did not plan. */
export const NO_SPARE_DESKS: OfficeSpareDesks = {
  seatIds: new Set(),
  letteredSeatIds: new Set(),
};

interface SpareDeskRule {
  /** Every desk that can stand empty, in the order they were built. */
  readonly desks: ReadonlyArray<OfficeSeat>;
  /** How many of them a plan for whoever is here now would build. */
  readonly plannedByBuilding: ReadonlyMap<string | null, number>;
  readonly buildingOf: (desk: OfficeSeat) => string | null;
  /** Whether a free desk is one that somebody who is here has beside them. */
  readonly isBeside: (
    desk: OfficeSeat,
    peopledRoomIds: ReadonlySet<string | null>,
  ) => boolean;
}

/**
 * The free desks to draw: the ones beside somebody who is here before any
 * other, and those in the order they were built.
 */
export function chooseSpareDesks(
  layout: OfficeLayout,
  partition: OfficePopulation,
  rule: SpareDeskRule,
): ReadonlyArray<OfficeSeat> {
  const { buildingOf, desks, isBeside, plannedByBuilding } = rule;
  const holders = [...layout.desks.values()].filter((desk) =>
    partition.members.has(desk.agentId),
  );
  const held = new Set(holders.map((desk) => desk.seatId));
  const peopledRoomIds = new Set(holders.map((desk) => desk.roomId));
  const left = new Map(plannedByBuilding);
  const takeOne = (desk: OfficeSeat): boolean => {
    const building = buildingOf(desk);
    const more = left.get(building) ?? 0;
    left.set(building, more - 1);
    return more > 0;
  };
  const beside: OfficeSeat[] = [];
  const others: OfficeSeat[] = [];
  for (const desk of desks) {
    if (held.has(desk.seatId)) takeOne(desk);
    else if (isBeside(desk, peopledRoomIds)) beside.push(desk);
    else others.push(desk);
  }
  return [...beside, ...others].filter(takeOne);
}

/** The desk of each row that is nearest the row's middle, the first of two. */
export function nearestTheMiddle(
  desks: ReadonlyArray<OfficeSeat>,
  middleOf: (desk: OfficeSeat) => number,
): ReadonlySet<string> {
  const nearest = new Map<string, OfficeSeat>();
  const offset = (desk: OfficeSeat): number =>
    Math.abs(desk.deskTile.col - middleOf(desk));
  const leftToRight = [...desks].sort(
    (one, other) => one.deskTile.col - other.deskTile.col,
  );
  for (const desk of leftToRight) {
    const row = `${desk.floorIndex}/${desk.deskTile.row}`;
    const chosen = nearest.get(row);
    if (chosen === undefined || offset(desk) < offset(chosen)) {
      nearest.set(row, desk);
    }
  }
  return new Set(Array.from(nearest.values(), (desk) => desk.seatId));
}
