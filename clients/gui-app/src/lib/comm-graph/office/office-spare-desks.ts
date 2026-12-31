/**
 * WHICH DESKS STAND EMPTY, for the views whose plan leaves some free.
 *
 * As many as an office opened now would have to spare, for whoever is here and
 * the window as it is. So the number says something about this position, and
 * nothing about the ones the office was looked at from before or about anybody
 * who is still to come. An office that has grown for more people keeps its size
 * and its places, and its other free desks are not drawn. One that is too small
 * for the number owes a plan, which adds desks and moves nobody.
 */
import {
  officeHostsNow,
  type OfficeHostPopulation,
  type OfficePopulation,
} from "@/lib/comm-graph/office/office-population";
import type { OfficePlate } from "@/lib/comm-graph/office/office-room-plates";
import type {
  OfficeLayout,
  OfficeSeat,
} from "@/lib/comm-graph/office/office-types";

export interface OfficeSpareDesks {
  readonly seatIds: ReadonlySet<string>;
  /** The ones of them that say so in words. */
  readonly letteredSeatIds: ReadonlySet<string>;
  /** Whether the office has fewer than it should. */
  readonly isShort: boolean;
  /** What each room says, where a desk can be in the room of a team. */
  readonly plates: ReadonlyMap<string, ReadonlyArray<OfficePlate>>;
}

/** For a view that says nothing about them, or a layout it did not plan. */
export const NO_SPARE_DESKS: OfficeSpareDesks = {
  seatIds: new Set(),
  letteredSeatIds: new Set(),
  isShort: false,
  plates: new Map(),
};

/** What one building of an office opened now has. */
export interface OfficeDeskNeed {
  /** Its desks, with somebody at them or not. */
  readonly desks: number;
  /** Its rows with a desk to spare, each of which says so in words once. */
  readonly spareRows: number;
}

/** By the computer the building is for. */
export type OfficeDeskNeeds = ReadonlyMap<string | null, OfficeDeskNeed>;

/**
 * How many desks each building has to have: for whoever is here now, and for
 * everybody a plan gives a place, so that nobody's coming asks for another.
 */
export function desksToHave(
  partition: OfficePopulation,
  needsOf: (hosts: ReadonlyArray<OfficeHostPopulation>) => OfficeDeskNeeds,
): ReadonlyMap<string | null, number> {
  const desks = new Map<string | null, number>();
  for (const hosts of new Set([partition.hosts, officeHostsNow(partition)])) {
    for (const [building, need] of needsOf(hosts)) {
      desks.set(building, Math.max(desks.get(building) ?? 0, need.desks));
    }
  }
  return desks;
}

/**
 * The desks that somebody who woke has borrowed. One that is `releasing` has
 * nobody at it already, though it is not anybody else's until they are home.
 */
export type OfficeLentDesks = ReadonlyMap<string, "held" | "releasing">;

export interface OfficeDeskLoans {
  readonly lent: OfficeLentDesks;
  /**
   * How many of each computer's people have work and no desk to do it at yet:
   * one is still being left, or they are on their way from a bed.
   */
  readonly owed: ReadonlyMap<string | null, number>;
}

interface SpareDeskRule {
  /** Every desk that can stand empty, in the order they were built. */
  readonly desks: ReadonlyArray<OfficeSeat>;
  readonly loans: OfficeDeskLoans;
  readonly needs: OfficeDeskNeeds;
  readonly buildingOf: (desk: OfficeSeat) => string | null;
  /** Whether a free desk is one that somebody who is here has beside them. */
  readonly isBeside: (
    desk: OfficeSeat,
    peopledRoomIds: ReadonlySet<string | null>,
  ) => boolean;
  /** The column in the middle of a desk's row. */
  readonly middleOf: (desk: OfficeSeat) => number;
}

/**
 * The free desks to draw: the ones just left, the ones beside somebody who is
 * here, and then any other, in the order they were built. One that is still lent
 * is drawn with its borrower, and counts as theirs.
 *
 * The desk of somebody still to come is as free as any. It is where they will
 * sit down, and to pass it over would tell of them before they are there. One
 * that is owed to somebody who is here is as good as lent: it is drawn even where
 * there are enough without it, and does not say that it is free.
 */
export function chooseSpareDesks(
  layout: OfficeLayout,
  partition: OfficePopulation,
  rule: SpareDeskRule,
): OfficeSpareDesks {
  const { buildingOf, desks, isBeside, loans, middleOf, needs } = rule;
  const { lent, owed } = loans;
  const holders = [...layout.desks.values()].filter(
    (desk) => partition.members.get(desk.agentId)?.shown === true,
  );
  const held = new Set(holders.map((desk) => desk.seatId));
  const peopledRoomIds = new Set(holders.map((desk) => desk.roomId));
  const left = new Map(
    Array.from(needs, ([building, need]) => [building, need.desks]),
  );
  const waiting = new Map(owed);
  const takeOne = (
    from: Map<string | null, number>,
    desk: OfficeSeat,
  ): boolean => {
    const building = buildingOf(desk);
    const more = from.get(building) ?? 0;
    from.set(building, more - 1);
    return more > 0;
  };
  const justLeft: OfficeSeat[] = [];
  const beside: OfficeSeat[] = [];
  const others: OfficeSeat[] = [];
  for (const desk of desks) {
    const loan = lent.get(desk.seatId);
    if (held.has(desk.seatId) || loan === "held") takeOne(left, desk);
    else if (loan === "releasing") justLeft.push(desk);
    else if (isBeside(desk, peopledRoomIds)) beside.push(desk);
    else others.push(desk);
  }
  const chosen: OfficeSeat[] = [];
  const free: OfficeSeat[] = [];
  for (const desk of [...justLeft, ...beside, ...others]) {
    const isNeeded = takeOne(left, desk);
    const isOwed = takeOne(waiting, desk);
    if (isNeeded || isOwed) chosen.push(desk);
    if (isNeeded && !isOwed) free.push(desk);
  }
  const lettered = Array.from(needs, ([building, { spareRows }]) =>
    spreadOverRows(
      free.filter((desk) => buildingOf(desk) === building),
      spareRows,
      middleOf,
    ),
  );
  return {
    seatIds: new Set(chosen.map((desk) => desk.seatId)),
    letteredSeatIds: new Set(lettered.flat()),
    isShort: [...left.values()].some((more) => more > 0),
    plates: NO_SPARE_DESKS.plates,
  };
}

/** One row's free desks, and the ones of them that say so in words. */
interface SpareRow {
  readonly free: ReadonlyArray<OfficeSeat>;
  readonly lettered: OfficeSeat[];
}

/**
 * `count` of the desks, one in each row, from the row with the most of them on.
 * Where there are fewer rows than that, the rows get one more each in turn.
 */
function spreadOverRows(
  desks: ReadonlyArray<OfficeSeat>,
  count: number,
  middleOf: (desk: OfficeSeat) => number,
): ReadonlyArray<string> {
  const byRow = new Map<string, OfficeSeat[]>();
  for (const desk of desks) {
    const row = `${desk.floorIndex}/${desk.deskTile.row}`;
    const known = byRow.get(row);
    if (known === undefined) byRow.set(row, [desk]);
    else known.push(desk);
  }
  const rows = Array.from(byRow.values(), (free): SpareRow => ({
    free: free.sort((one, other) => one.deskTile.col - other.deskTile.col),
    lettered: [],
  })).sort((one, other) => other.free.length - one.free.length);
  let more = Math.min(count, desks.length);
  while (more > 0) {
    const open = rows.filter((row) => row.lettered.length < row.free.length);
    for (const row of open.slice(0, more)) {
      row.lettered.push(nextLettered(row, middleOf));
      more -= 1;
    }
  }
  return rows.flatMap((row) => row.lettered.map((desk) => desk.seatId));
}

/**
 * The free desk nearest the row's middle, the first of two, and after that the
 * one farthest from those that have the words.
 */
function nextLettered(
  { free, lettered }: SpareRow,
  middleOf: (desk: OfficeSeat) => number,
): OfficeSeat {
  const room = (desk: OfficeSeat): number =>
    lettered.length === 0
      ? -Math.abs(desk.deskTile.col - middleOf(desk))
      : Math.min(
          ...lettered.map((other) =>
            Math.abs(desk.deskTile.col - other.deskTile.col),
          ),
        );
  return free.reduce((best, desk) => (room(desk) > room(best) ? desk : best));
}
