/**
 * RULE 3, AS SOMEBODY WHO WATCHES THE OFFICE WOULD HOLD IT: whoever comes to a
 * desk comes to the one they were last seen at, unless somebody else has been
 * seen at it since, and nobody comes to a desk that somebody else has. The desk of
 * a computer's head goes with being the head. It goes by what the painter is told
 * at each look, and knows nothing of how a desk is given.
 */
import type { DrawnOffice } from "@/lib/comm-graph/office/__tests__/office-drawn";
import { seatsEverybodyAnew } from "@/lib/comm-graph/office/__tests__/office-drawn-kinds";
import { roomsHere } from "@/lib/comm-graph/office/__tests__/office-drawn-signs";
import { compareByCreation } from "@/lib/comm-graph/office/office-layout";
import { officeShownGroupOf } from "@/lib/comm-graph/office/office-room-plates";
import type { OfficeSeat } from "@/lib/comm-graph/office/office-types";

/** The desks somebody is at, and who. */
function peopleAtDesks({
  layout,
  seated,
}: DrawnOffice): ReadonlyArray<readonly [string, OfficeSeat]> {
  return [...seated].flatMap(([seatId, agentId]) => {
    const seat = layout.seats.get(seatId);
    const isDesk = seat?.kind === "desk" || seat?.kind === "console";
    return isDesk && agentId !== null ? [[agentId, seat] as const] : [];
  });
}

/** Whether the room of a desk is that of another team that is there. */
function isAnotherTeams(
  office: DrawnOffice,
  seat: OfficeSeat,
  agentId: string,
): boolean {
  const room = roomsHere(office).find((one) => one.roomId === seat.roomId);
  const team = room?.title ?? null;
  return (
    team !== null &&
    team !== officeShownGroupOf(office.input.partition, agentId)
  );
}

/** What a look finds of the people who have come to a desk since the last one. */
export interface DeskMoves {
  /** To a desk that is not theirs. */
  readonly strayed: ReadonlyArray<string>;
  /**
   * To the desk of the head of a computer, by whoever has just become the head,
   * or away from it, by whoever has just stopped being the head.
   */
  readonly byRole: ReadonlyArray<string>;
}

/**
 * Who has a head's desk to go to: the head of every computer, and in Mission
 * control, one hall for all of them, only the one of these who was made first.
 */
function headsOf({ input, viewId }: DrawnOffice): ReadonlySet<string> {
  const heads = input.partition.hosts.flatMap(({ hqAgentId }) =>
    input.agents.filter(({ id }) => id === hqAgentId),
  );
  const withADesk =
    viewId === "mission-control"
      ? heads.toSorted(compareByCreation).slice(0, 1)
      : heads;
  return new Set(withADesk.map(({ id }) => id));
}

/** The desks that are somebody's who is shown, and whose. */
function ownersOf({ input, layout }: DrawnOffice): ReadonlyMap<string, string> {
  return new Map(
    [...layout.desks.values()]
      .filter(({ agentId }) => input.visibleAgentIds.has(agentId))
      .map(({ agentId, seatId }) => [seatId, agentId]),
  );
}

export class DesksKept {
  /** The desk each was last seen at, as it was then: with the computer they were on. */
  private readonly lastSeatOf = new Map<string, OfficeSeat>();
  private readonly lastAt = new Map<string, string>();
  private heads: ReadonlySet<string> = new Set();

  /** The office is laid out anew, and seats everybody as if just opened. */
  forget(): void {
    this.lastSeatOf.clear();
    this.lastAt.clear();
  }

  look(office: DrawnOffice): DeskMoves {
    const strayed: string[] = [];
    const byRole: string[] = [];
    if (seatsEverybodyAnew(office.viewId)) return { strayed, byRole };
    const heads = headsOf(office);
    const ownerOf = ownersOf(office);
    const there = peopleAtDesks(office);
    for (const [agentId, seat] of there) {
      const had = this.lastSeatOf.get(agentId);
      if (had === undefined || had.seatId === seat.seatId) continue;
      const move = `${agentId} is at ${seat.seatId}`;
      const owner = ownerOf.get(seat.seatId) ?? agentId;
      const isHead = heads.has(agentId);
      if (owner !== agentId) strayed.push(`${move}, the desk of ${owner}`);
      else if (had.hostId !== seat.hostId) continue;
      else if (
        isHead !== this.heads.has(agentId) &&
        (isHead ? seat : had).manager
      )
        byRole.push(`${agentId} ${isHead ? "is" : "is no longer"} the head`);
      else if (this.isKeptFor(office, had, agentId, ownerOf))
        strayed.push(`${move}, and had ${had.seatId}`);
    }
    for (const [agentId, seat] of there) {
      this.lastSeatOf.set(agentId, seat);
      this.lastAt.set(seat.seatId, agentId);
    }
    this.heads = heads;
    return { strayed, byRole };
  }

  /** Whether nobody has been at the desk since, and nobody and no team there has it. */
  private isKeptFor(
    office: DrawnOffice,
    { seatId }: OfficeSeat,
    agentId: string,
    ownerOf: ReadonlyMap<string, string>,
  ): boolean {
    const seat = office.layout.seats.get(seatId);
    const holder = office.seated.get(seatId) ?? ownerOf.get(seatId) ?? null;
    return (
      this.lastAt.get(seatId) === agentId &&
      holder === null &&
      (seat === undefined || !isAnotherTeams(office, seat, agentId))
    );
  }
}
