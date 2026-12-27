/**
 * WHAT A ROOM SAYS ABOUT WHO IS IN IT.
 *
 * Which teams there are and who is in them are facts of the play position
 * (`office-population.ts`), the same however the position was reached. Where
 * people SIT is not: they keep their desks while the picture moves on around
 * them. So what a room says is worked out from the facts each time, for the
 * desks as they are, and never remembered from the plan that laid them out.
 *
 * It says nothing about an agent who is not shown yet, whose desk reads as an
 * empty one until then.
 */
import type { OfficePopulation } from "@/lib/comm-graph/office/office-population";
import type {
  OfficeLayout,
  OfficeRoom,
  OfficeSign,
  OfficeSignKind,
  OfficeTilePos,
} from "@/lib/comm-graph/office/office-types";

/** A team or the HQ by the agent it is named after, and `null` for the solos. */
export type OfficeGroupId = string | null;

/**
 * The group an agent has its desk with, or `undefined` for one who has no place
 * here.
 */
export function officeGroupOf(
  partition: OfficePopulation,
  agentId: string,
): OfficeGroupId | undefined {
  const member = partition.members.get(agentId);
  if (member === undefined) return undefined;
  if (member.agentClass === "hq") return member.agentId;
  return member.agentClass === "team" ? member.teamId : null;
}

/** Whether somebody is there now, and does not only have a desk to come to. */
export function officeAgentIsShown(
  partition: OfficePopulation,
  agentId: string,
): boolean {
  return partition.members.get(agentId)?.shown === true;
}

/** The group a room can name an agent in: the same, for one who is shown. */
export function officeShownGroupOf(
  partition: OfficePopulation,
  agentId: string,
): OfficeGroupId | undefined {
  return officeAgentIsShown(partition, agentId)
    ? officeGroupOf(partition, agentId)
    : undefined;
}

export interface OfficeRoomSeating {
  readonly roomId: string;
  /** The group it was laid out for. */
  readonly plannedFor: OfficeGroupId;
  /** Whoever has a desk in it, in desk order. Some may not be here now. */
  readonly agentIds: ReadonlyArray<string>;
}

/** One group, as a room names it. */
export interface OfficePlate {
  readonly group: OfficeGroupId;
  /** The whole team, and of the solos the ones in this room. */
  readonly agentIds: ReadonlyArray<string>;
  /** Whoever of the group sits in this room. */
  readonly seatedAgentIds: ReadonlyArray<string>;
}

/**
 * The plates of every room that somebody here has a desk in.
 *
 * The first is the room's title: the group it was laid out for while any of it
 * is there, and whoever sits there first otherwise. The solos always get a
 * plate, and so does a team that no room is titled after.
 */
export function officeRoomPlates(
  rooms: ReadonlyArray<OfficeRoomSeating>,
  partition: OfficePopulation,
): ReadonlyMap<string, ReadonlyArray<OfficePlate>> {
  const seated = rooms.flatMap((room) => {
    const groups = new Set<OfficeGroupId>();
    for (const agentId of room.agentIds) {
      const group = officeShownGroupOf(partition, agentId);
      if (group !== undefined) groups.add(group);
    }
    if (groups.size === 0) return [];
    const [first] = groups;
    const title = groups.has(room.plannedFor) ? room.plannedFor : first;
    return [{ room, groups, title }];
  });
  const named = new Set(seated.map(({ title }) => title));
  const plates = new Map<string, ReadonlyArray<OfficePlate>>();
  for (const { room, groups, title } of seated) {
    const others = [...groups].filter(
      (group) => group !== title && (group === null || !named.has(group)),
    );
    for (const group of others) named.add(group);
    plates.set(
      room.roomId,
      [title, ...others].map((group) => {
        const seatedAgentIds = room.agentIds.filter(
          (agentId) => officeShownGroupOf(partition, agentId) === group,
        );
        return {
          group,
          agentIds:
            group === null ? seatedAgentIds : teamShown(partition, group),
          seatedAgentIds,
        };
      }),
    );
  }
  return plates;
}

function teamShown(
  partition: OfficePopulation,
  group: string,
): ReadonlyArray<string> {
  const team = partition.teamOf(group);
  if (team === null) return [group];
  return team.memberAgentIds.filter((agentId) =>
    officeAgentIsShown(partition, agentId),
  );
}

/**
 * Whether somebody of this group may take a desk in this room. The room of a team
 * that is there is for its own people, and every other desk is for anybody.
 */
export function officeRoomAdmits(
  plates: ReadonlyMap<string, ReadonlyArray<OfficePlate>>,
  roomId: string | null,
  group: OfficeGroupId | undefined,
): boolean {
  const title = roomId === null ? undefined : plates.get(roomId)?.at(0);
  const team = title?.group ?? null;
  return team === null || team === group;
}

/** One plate and the desks it hangs over, from `from` up to `until`. */
export interface OfficePlateSpan {
  readonly plate: OfficePlate;
  readonly from: number;
  readonly until: number;
}

/**
 * Shares a room's desks out between its plates, so that no two hang over the
 * same one: each gets the longest run of desks that its own people sit at. A
 * desk nobody sits at goes with the one before it.
 */
export function officePlateSpans(
  plates: ReadonlyArray<OfficePlate>,
  desks: ReadonlyArray<string | null>,
  partition: OfficePopulation,
): ReadonlyArray<OfficePlateSpan> {
  const byGroup = new Map<OfficeGroupId | undefined, OfficePlate>(
    plates.map((plate) => [plate.group, plate]),
  );
  let [current] = plates;
  let from = 0;
  const longest = new Map<OfficePlate, OfficePlateSpan>();
  for (const [index, agentId] of desks.entries()) {
    const group =
      agentId === null ? undefined : officeShownGroupOf(partition, agentId);
    const plate = byGroup.get(group) ?? current;
    if (plate !== current) from = index;
    current = plate;
    const held = longest.get(plate);
    const until = index + 1;
    if (held !== undefined && held.until - held.from >= until - from) continue;
    longest.set(plate, { plate, from, until });
  }
  return [...longest.values()];
}

/** The lettering that says who is where, as against what a place is called. */
const FACT_SIGN_KINDS: ReadonlySet<OfficeSignKind> = new Set([
  "hq-board",
  "plate",
  "board",
  "room",
  "pod",
]);

/** What a plan says about who is where. */
export interface OfficeLettering {
  readonly rooms: ReadonlyArray<OfficeRoom>;
  /** Of the kinds that say so; the others stay as the plan put them. */
  readonly signs: ReadonlyArray<OfficeSign>;
}

/** The same layout saying this, or the very layout when it already does. */
export function withOfficeLettering(
  layout: OfficeLayout,
  lettering: OfficeLettering,
): OfficeLayout {
  const signs = [
    ...layout.signs.filter((sign) => !FACT_SIGN_KINDS.has(sign.kind)),
    ...lettering.signs,
  ];
  // A room is named by its signs, and its pods follow from who they name.
  return sameList(layout.signs, signs, sameSign)
    ? layout
    : { ...layout, rooms: lettering.rooms, signs };
}

function sameList<Item>(
  held: ReadonlyArray<Item>,
  next: ReadonlyArray<Item>,
  same: (left: Item, right: Item) => boolean,
): boolean {
  return (
    held === next ||
    (held.length === next.length &&
      held.every(
        (item, index) => item === next[index] || same(item, next[index]),
      ))
  );
}

function sameTile(left: OfficeTilePos, right: OfficeTilePos): boolean {
  return left.col === right.col && left.row === right.row;
}

function sameIds(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): boolean {
  return sameList(left, right, (a, b) => a === b);
}

function sameSign(left: OfficeSign, right: OfficeSign): boolean {
  return (
    left.kind === right.kind &&
    left.text === right.text &&
    left.ownerAgentId === right.ownerAgentId &&
    left.widthTiles === right.widthTiles &&
    left.boardTiles === right.boardTiles &&
    sameTile(left.tile, right.tile) &&
    sameIds(left.agentIds, right.agentIds) &&
    sameIds(left.seatedAgentIds ?? [], right.seatedAgentIds ?? [])
  );
}
