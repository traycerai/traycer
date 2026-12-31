/**
 * RULE 3, AS SOMEBODY WHO WATCHES THE OFFICE WOULD HOLD IT: nobody is given a desk
 * that somebody else has or a team that is there, and whoever comes to a desk
 * comes to the one they were last seen at, unless somebody else has been seen at
 * it since. The desk of a computer's head goes with being the head: that is a
 * reason to leave a desk or to come to that one, and none to come to any other. It
 * goes by what the painter is told at each look, and knows nothing of how a desk is
 * given.
 */
import { z } from "zod";
import type { DrawnOffice } from "@/lib/comm-graph/office/__tests__/office-drawn";
import { seatsEverybodyAnew } from "@/lib/comm-graph/office/__tests__/office-drawn-kinds";
import {
  laidOutFor,
  roomsHere,
} from "@/lib/comm-graph/office/__tests__/office-drawn-signs";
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

const HALL_RECORD = z.object({
  teamReserveSeatIds: z.array(
    z.object({ seatId: z.string(), teamId: z.string() }),
  ),
});

/**
 * The desks that are a team's while it is there, and whose: every one of its room,
 * in City every one of its block, and in Mission control the one it keeps free for
 * its next member.
 */
function teamByDesk(office: DrawnOffice): ReadonlyMap<string, string> {
  const { layout, viewId } = office;
  const { partition } = office.input;
  // Not while its lead is the head of the computer, and leads no team of it.
  const isHere = (group: string): boolean =>
    partition.teamOf(group)?.teamId === group;
  switch (viewId) {
    case "mission-control": {
      const kept = HALL_RECORD.parse(layout.frozen).teamReserveSeatIds.filter(
        ({ teamId }) => isHere(teamId),
      );
      // Of two teams that had the same one it is the first one's.
      return new Map(
        kept.toReversed().map(({ seatId, teamId }) => [seatId, teamId]),
      );
    }
    case "city": {
      const purposes = laidOutFor(office);
      return new Map(
        [...layout.seats.values()].flatMap(({ hostId, roomId, seatId }) => {
          const group = purposes.get(roomId ?? "") ?? null;
          const isHeld =
            group !== null &&
            isHere(group) &&
            partition.members.get(group)?.hostId === hostId;
          return isHeld ? [[seatId, group] as const] : [];
        }),
      );
    }
    default:
      return new Map(
        roomsHere(office).flatMap(({ desks, title }) =>
          title === null
            ? []
            : desks.map(({ seat }) => [seat.seatId, title] as const),
        ),
      );
  }
}

/** What a look finds of the people who have come to a desk since the last one. */
export interface DeskMoves {
  /** To a desk that is not theirs. */
  readonly strayed: ReadonlyArray<string>;
  /**
   * To the desk of the head of a computer, by whoever has become the head since the
   * last look, or since they left, or away from it, by whoever is the head no more.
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

/** Whose the desks of one look are. */
interface DeskRights {
  readonly shown: ReadonlySet<string>;
  readonly heads: ReadonlySet<string>;
  readonly ownerOf: ReadonlyMap<string, string>;
  readonly teamOf: ReadonlyMap<string, string>;
}

const NOBODYS: DeskRights = {
  shown: new Set(),
  heads: new Set(),
  ownerOf: new Map(),
  teamOf: new Map(),
};

export class DesksKept {
  /** The desk each was last seen at, as it was then: with the computer they were on. */
  private readonly lastSeatOf = new Map<string, OfficeSeat>();
  private readonly lastAt = new Map<string, string>();
  private before = NOBODYS;

  /** The office is laid out anew, and seats everybody as if just opened. */
  forget(): void {
    this.lastSeatOf.clear();
    this.lastAt.clear();
    this.before = NOBODYS;
  }

  look(office: DrawnOffice): DeskMoves {
    const strayed: string[] = [];
    const byRole: string[] = [];
    if (seatsEverybodyAnew(office.viewId)) return { strayed, byRole };
    const now: DeskRights = {
      shown: office.input.visibleAgentIds,
      heads: headsOf(office),
      ownerOf: ownersOf(office),
      teamOf: teamByDesk(office),
    };
    // Whoever is on another computer has no desk here, also before they are shown.
    for (const { hostId, id } of office.input.agents) {
      if (this.lastSeatOf.get(id)?.hostId !== hostId) {
        this.lastSeatOf.delete(id);
      }
    }
    const there = peopleAtDesks(office);
    for (const [agentId, seat] of there) {
      const had = this.lastSeatOf.get(agentId);
      if (had?.seatId === seat.seatId) continue;
      const move = `${agentId} is at ${seat.seatId}`;
      const holder = this.holderOf(office, now, seat, agentId);
      if (holder !== null) strayed.push(`${move}, ${holder}`);
      else if (had === undefined) continue;
      else if (this.isForTheRole(now, agentId, had, seat)) {
        const isHead = now.heads.has(agentId);
        byRole.push(`${agentId} ${isHead ? "is" : "is no longer"} the head`);
      } else if (this.isKeptFor(office, now, had, agentId)) {
        strayed.push(`${move}, and had ${had.seatId}`);
      }
    }
    for (const [agentId, seat] of there) {
      this.lastSeatOf.set(agentId, seat);
      this.lastAt.set(seat.seatId, agentId);
    }
    this.before = now;
    return { strayed, byRole };
  }

  /** Whoever else has the desk somebody has come to, in words, or `null`. */
  private holderOf(
    { input: { partition } }: DrawnOffice,
    now: DeskRights,
    { seatId }: OfficeSeat,
    agentId: string,
  ): string | null {
    const owner = now.ownerOf.get(seatId) ?? agentId;
    if (owner !== agentId) return `the desk of ${owner}`;
    // Whoever has it already stays, also when the team comes back to its room.
    if (this.before.ownerOf.get(seatId) === agentId) return null;
    const team = now.teamOf.get(seatId);
    return team === undefined || team === officeShownGroupOf(partition, agentId)
      ? null
      : `a desk of the team of ${team}`;
  }

  /**
   * Whether somebody comes to the head's desk, or leaves it, for the role. It is on
   * the look that the role changes at, or for somebody who was away then on the one
   * they are back at.
   */
  private isForTheRole(
    now: DeskRights,
    agentId: string,
    had: OfficeSeat,
    seat: OfficeSeat,
  ): boolean {
    const isHead = now.heads.has(agentId);
    const wasHead = this.before.shown.has(agentId)
      ? this.before.heads.has(agentId)
      : had.manager;
    return isHead !== wasHead && (isHead ? seat : had).manager;
  }

  /** Whether nobody has been at the desk since, and nobody and no team there has it. */
  private isKeptFor(
    { input: { partition }, seated }: DrawnOffice,
    { ownerOf, teamOf }: DeskRights,
    { seatId }: OfficeSeat,
    agentId: string,
  ): boolean {
    const holder = seated.get(seatId) ?? ownerOf.get(seatId) ?? null;
    const own = officeShownGroupOf(partition, agentId);
    return (
      this.lastAt.get(seatId) === agentId &&
      holder === null &&
      (teamOf.get(seatId) ?? own) === own
    );
  }
}
