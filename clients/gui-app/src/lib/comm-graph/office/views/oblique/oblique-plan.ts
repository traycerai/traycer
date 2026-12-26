/** Shared tile arithmetic for the two append-stable oblique offices. */
import {
  officeHostsNow,
  type OfficeHostPopulation,
  type OfficePopulation,
} from "@/lib/comm-graph/office/office-population";
import {
  ARCHIVE_SIGN_WIDTH_TILES,
  civicCapacityFor,
} from "@/lib/comm-graph/office/office-layout";
import { officeSpriteSize } from "@/lib/comm-graph/office/office-pixel-art";
import {
  officeAgentIsShown,
  officeGroupOf,
  officePlateSpans,
  officeRoomPlates,
  withOfficeLettering,
  type OfficeGroupId,
  type OfficeLettering,
  type OfficePlate,
  type OfficePlateSpan,
  type OfficeRoomSeating,
} from "@/lib/comm-graph/office/office-room-plates";
import {
  chooseSpareDesks,
  desksToHave,
  NO_SPARE_DESKS,
  type OfficeDeskNeed,
  type OfficeDeskNeeds,
  type OfficeSpareDesks,
} from "@/lib/comm-graph/office/office-spare-desks";
import { OFFICE_TILE } from "@/lib/comm-graph/office/office-types";
import type {
  OfficeAgentInput,
  OfficeCivicKind,
  OfficeCivicRoom,
  OfficeDesk,
  OfficeErrandKind,
  OfficeErrandSpot,
  OfficeFacing,
  OfficeFloor,
  OfficeLayout,
  OfficeProp,
  OfficeRoad,
  OfficeRoom,
  OfficeSeat,
  OfficeSign,
  OfficeSize,
  OfficeSpriteName,
  OfficeTilePos,
  OfficeTileRect,
} from "@/lib/comm-graph/office/office-types";
import type { OfficeFacts, OfficePlanInput, OfficeView } from "../office-view";
import { OBLIQUE_FIXTURES, OBLIQUE_PAINTER } from "./oblique-painter";

type ObliqueMode = "towers" | "building";
type StoreyKind = "hq" | "live" | "quiet" | "plaza";
interface Room {
  readonly id: string;
  /** Whom it is for. */
  readonly group: OfficeGroupId;
}
/** A room to lay out, with the people it opens with. */
interface RoomRun extends Room {
  readonly agents: ReadonlyArray<string>;
  readonly capacity: number;
}
interface Slot {
  readonly id: string;
  readonly col: number;
  readonly room: string | null;
  readonly manager: boolean;
}
interface Storey {
  readonly id: number;
  readonly building: number;
  readonly wing: number;
  readonly kind: StoreyKind;
  row: number;
  readonly slots: Slot[];
  readonly rooms: Room[];
}
interface Building {
  readonly hostId: string | null;
  readonly col: number;
  readonly wings: number;
  readonly width: number;
  plazaRow: number;
  quietRows: number;
  /** The most people there have been in it, whom its ward has beds for. */
  residents: number;
}
interface IndexedObliqueProp {
  readonly prop: OfficeProp;
  readonly order: number;
}
/** No previous layout is retained: a fresh, private recipe is copied each run. */
class ObliquePacking {
  readonly mode: ObliqueMode;
  readonly propsByTile: Map<string, IndexedObliqueProp[]>;
  propMargin: OfficeSize;
  readonly buildings: Building[];
  readonly storeys: Storey[];
  readonly assignment: Map<string, string>;
  readonly cubby: Map<string, boolean>;
  shift: number;
  constructor(mode: ObliqueMode) {
    this.mode = mode;
    this.propsByTile = new Map();
    this.propMargin = { width: 0, height: 0 };
    this.buildings = [];
    this.storeys = [];
    this.assignment = new Map();
    this.cubby = new Map();
    this.shift = 0;
  }
}

function indexProps(
  packing: ObliquePacking,
  props: ReadonlyArray<OfficeProp>,
): void {
  let width = 0;
  let height = 0;
  for (const [order, prop] of props.entries()) {
    const key = `${prop.tile.col}/${prop.tile.row}`;
    const indexed = { prop, order };
    const bucket = packing.propsByTile.get(key);
    if (bucket === undefined) packing.propsByTile.set(key, [indexed]);
    else bucket.push(indexed);
    const size = officeSpriteSize(prop.sprite);
    width = Math.max(width, size.width);
    height = Math.max(height, size.height);
  }
  packing.propMargin = {
    width: Math.ceil(width / OFFICE_TILE),
    height: Math.ceil(height / OFFICE_TILE),
  };
}
/** Read only the requested area, including sprites anchored before its edge. */
export function obliquePropsIn(
  layout: OfficeLayout,
  tiles: OfficeTileRect,
): ReadonlyArray<OfficeProp> {
  const packing = layout.frozen;
  if (
    !(packing instanceof ObliquePacking) ||
    tiles.cols <= 0 ||
    tiles.rows <= 0
  )
    return [];
  const found: IndexedObliqueProp[] = [];
  for (
    let row = Math.max(
      0,
      Math.floor(tiles.row) - packing.propMargin.height + 1,
    );
    row < Math.ceil(tiles.row + tiles.rows);
    row += 1
  ) {
    for (
      let col = Math.max(
        0,
        Math.floor(tiles.col) - packing.propMargin.width + 1,
      );
      col < Math.ceil(tiles.col + tiles.cols);
      col += 1
    ) {
      found.push(...(packing.propsByTile.get(`${col}/${row}`) ?? []));
    }
  }
  return found
    .filter(({ prop }) => {
      const size = officeSpriteSize(prop.sprite);
      return (
        prop.tile.col < tiles.col + tiles.cols &&
        prop.tile.col + size.width / OFFICE_TILE > tiles.col &&
        prop.tile.row < tiles.row + tiles.rows &&
        prop.tile.row + size.height / OFFICE_TILE > tiles.row
      );
    })
    .sort((left, right) => left.order - right.order)
    .map((item) => item.prop);
}
/** Desks on a storey of rooms, whether or not the rooms use them all. */
const STOREY_DESKS = 9;
function wingStep(mode: ObliqueMode): number {
  return mode === "towers" ? 26 : 23;
}
function buildingWidth(mode: ObliqueMode, wings: number): number {
  return mode === "towers" ? 26 * wings : 23 * wings + 3;
}
function wingCol(
  packing: ObliquePacking,
  building: Building,
  wing: number,
): number {
  return building.col + 3 + wing * wingStep(packing.mode);
}
/** How many of a team share one room. */
function roomSize(mode: ObliqueMode): number {
  return mode === "building" ? 8 : 9;
}
/** Desks a team's room keeps free for the next member. */
function roomReserve(mode: ObliqueMode): number {
  return mode === "building" ? 1 : 0;
}
function chunks(ids: ReadonlyArray<string>, size: number): string[][] {
  const result: string[][] = [];
  for (let i = 0; i < ids.length; i += size)
    result.push(ids.slice(i, i + size));
  return result;
}
function initialRooms(
  host: OfficeHostPopulation,
  mode: ObliqueMode,
): RoomRun[] {
  const rooms: RoomRun[] = [];
  for (const team of host.teams) {
    if (mode === "building" && !team.live) continue;
    for (const [i, ids] of chunks(
      team.memberAgentIds,
      roomSize(mode),
    ).entries()) {
      rooms.push({
        id: `${team.teamId}/room/${i}`,
        group: team.teamId,
        agents: ids,
        capacity: ids.length + roomReserve(mode),
      });
    }
  }
  const solos = host.solos.filter(
    (member) => mode === "towers" || member.named,
  );
  for (const [i, ids] of chunks(
    solos.map((member) => member.agentId),
    9,
  ).entries()) {
    rooms.push({
      id: `${hostKey(host.hostId)}/bullpen/${i}`,
      group: null,
      agents: ids,
      capacity: ids.length,
    });
  }
  return rooms;
}
function packRooms(rooms: ReadonlyArray<RoomRun>): RoomRun[][] {
  const bins: RoomRun[][] = [];
  for (const room of rooms) {
    // Three internal dividers leave the last tile for the coffee corner.
    const available = bins.find(
      (bin) =>
        bin.length < 4 &&
        bin.reduce((sum, item) => sum + item.capacity, 0) + room.capacity <=
          STOREY_DESKS,
    );
    if (available === undefined) bins.push([room]);
    else available.push(room);
  }
  return bins;
}
function hostKey(hostId: string | null): string {
  return hostId === null
    ? "unattributed"
    : `host:${encodeURIComponent(hostId)}`;
}
/** Who belongs in the quiet stack: teams and solos that no message names. */
function quietIds(host: OfficeHostPopulation, mode: ObliqueMode): string[] {
  if (mode === "towers") return [];
  return [
    ...host.teams
      .filter((team) => !team.live)
      .flatMap((team) => team.memberAgentIds),
    ...host.solos
      .filter((member) => !member.named)
      .map((member) => member.agentId),
  ];
}
interface WingSizing {
  readonly bins: number;
  readonly quiet: number;
  readonly viewport: OfficeSize;
  readonly maxWings: number;
}
function chooseWings(mode: ObliqueMode, sizing: WingSizing): number {
  const { bins, quiet, viewport, maxWings } = sizing;
  let best = 1;
  let bestFit = 0;
  for (let wings = 1; wings <= maxWings; wings += 1) {
    const rows =
      12 +
      4 * (Math.ceil(bins / wings) + 1) +
      2 * Math.ceil(quiet / (22 * wings));
    const fit = Math.min(
      viewport.width / buildingWidth(mode, wings),
      viewport.height / rows,
    );
    if (fit > bestFit) {
      best = wings;
      bestFit = fit;
    }
  }
  return best;
}
/** What a new building for a host holds, and how wide it is. */
interface BuildingSize {
  readonly bins: ReadonlyArray<ReadonlyArray<RoomRun>>;
  readonly quiet: ReadonlyArray<string>;
  readonly wings: number;
}
/** `previousWings`: of the building before it, which none is wider than. */
function sizeBuilding(
  mode: ObliqueMode,
  host: OfficeHostPopulation,
  viewport: OfficeSize,
  previousWings: number | null,
): BuildingSize {
  const bins = packRooms(initialRooms(host, mode));
  const quiet = quietIds(host, mode);
  const maxWings =
    mode === "towers" ? Math.max(1, Math.ceil(Math.sqrt(bins.length + 1))) : 4;
  const wings = chooseWings(mode, {
    bins: bins.length,
    quiet: quiet.length,
    viewport,
    maxWings:
      previousWings === null ? maxWings : Math.min(maxWings, previousWings),
  });
  return { bins, quiet, wings };
}
/** Levels of rooms: what they need, and one more for whoever comes. */
function levelsFor({ bins, wings }: BuildingSize): number {
  return Math.ceil(bins.length / wings) + 1;
}
/**
 * The desks of those levels: a storey for each run of rooms and the empty one on
 * top in every wing, under the corner storeys.
 */
function desksIn({ bins, wings }: BuildingSize): number {
  return STOREY_DESKS * (2 * wings + bins.length);
}
/** Whom to build for: an office with nobody in it is one building. */
function hostsToBuildFor(
  partition: OfficePopulation,
): ReadonlyArray<OfficeHostPopulation> {
  return partition.hosts.length > 0
    ? partition.hosts
    : [{ hostId: null, hqAgentId: null, teams: [], solos: [] }];
}
interface StoreyPlacement {
  readonly wing: number;
  readonly row: number;
  readonly kind: StoreyKind;
  readonly rooms: ReadonlyArray<RoomRun>;
}
function addStorey(
  packing: ObliquePacking,
  buildingIndex: number,
  placement: StoreyPlacement,
): Storey {
  const { wing, row, kind, rooms } = placement;
  const building = packing.buildings[buildingIndex];
  const storey: Storey = {
    id: packing.storeys.length,
    building: buildingIndex,
    wing,
    row,
    kind,
    slots: [],
    rooms: rooms.map(({ group, id }) => ({ group, id })),
  };
  packing.storeys.push(storey);
  if (kind === "plaza" || kind === "quiet") return storey;
  let slotIndex = 0;
  let col = wingCol(packing, building, wing);
  for (const room of rooms) {
    for (let i = 0; i < room.capacity; i += 1) {
      const id = `${hostKey(building.hostId)}/${storey.id}/seat/${slotIndex}`;
      storey.slots.push({
        id,
        col,
        room: room.id,
        manager: kind === "hq" && i === 0,
      });
      const agentId = room.agents.at(i);
      if (agentId !== undefined) packing.assignment.set(agentId, id);
      slotIndex += 1;
      col += 2;
    }
    col += 1;
  }
  // Unused seats keep their original coordinates when later assigned.
  if (rooms.length > 0) col -= 1;
  while (slotIndex < STOREY_DESKS) {
    const id = `${hostKey(building.hostId)}/${storey.id}/seat/${slotIndex}`;
    storey.slots.push({ id, col, room: null, manager: false });
    col += 2;
    slotIndex += 1;
  }
  return storey;
}
/** Seats a quiet agent in a cubby somebody left, or in the stack's next one. */
function addQuietAgent(
  packing: ObliquePacking,
  buildingIndex: number,
  agentId: string,
  freeCubbies: Set<string>,
): void {
  const freed = freeCubbies.values().next();
  if (freed.done !== true) {
    freeCubbies.delete(freed.value);
    packing.assignment.set(agentId, freed.value);
    return;
  }
  const building = packing.buildings[buildingIndex];
  const capacity = 22 * building.wings;
  let storey = packing.storeys
    .filter((item) => item.building === buildingIndex && item.kind === "quiet")
    .at(-1);
  if (storey === undefined || storey.slots.length >= capacity) {
    storey = addStorey(packing, buildingIndex, {
      wing: 0,
      row: building.plazaRow + 5 + building.quietRows * 2,
      kind: "quiet",
      rooms: [],
    });
    building.quietRows += 1;
  }
  const index = storey.slots.length;
  const wing = Math.floor(index / 22);
  const col = wingCol(packing, building, wing) + (index % 22);
  const id = `${hostKey(building.hostId)}/${storey.id}/cubby/${index}`;
  storey.slots.push({ id, col, room: null, manager: false });
  packing.assignment.set(agentId, id);
}
function addBuilding(
  packing: ObliquePacking,
  host: OfficeHostPopulation,
  input: OfficePlanInput,
): void {
  const previousBuilding = packing.buildings.at(-1);
  const size = sizeBuilding(
    packing.mode,
    host,
    input.viewport,
    previousBuilding?.wings ?? null,
  );
  const { bins, quiet, wings } = size;
  const levels = levelsFor(size);
  const topOffset =
    (packing.storeys.find((storey) => storey.kind === "hq")?.row ?? 2) - 2;
  const building: Building = {
    hostId: host.hostId,
    col:
      previousBuilding === undefined
        ? 0
        : previousBuilding.col + previousBuilding.width + 4,
    wings,
    width: buildingWidth(packing.mode, wings),
    plazaRow: topOffset + 6 + 4 * levels,
    quietRows: 0,
    residents: 0,
  };
  const buildingIndex = packing.buildings.length;
  packing.buildings.push(building);
  // Canonical plaza spots precede aliases in the scene's tile-deduplicated index.
  addStorey(packing, buildingIndex, {
    wing: 0,
    row: building.plazaRow,
    kind: "plaza",
    rooms: [],
  });
  fillInitialStoreys(packing, buildingIndex, { host, bins, levels, topOffset });
  for (const id of quiet) addQuietAgent(packing, buildingIndex, id, new Set());
  const quietSet = new Set(quiet);
  for (const member of input.partition.members.values()) {
    if (member.hostId !== host.hostId) continue;
    packing.cubby.set(member.agentId, quietSet.has(member.agentId));
  }
}
interface InitialStoreys {
  readonly host: OfficeHostPopulation;
  readonly bins: ReadonlyArray<ReadonlyArray<RoomRun>>;
  readonly levels: number;
  readonly topOffset: number;
}
function fillInitialStoreys(
  packing: ObliquePacking,
  buildingIndex: number,
  initial: InitialStoreys,
): void {
  const { host, bins, levels, topOffset } = initial;
  const wings = packing.buildings[buildingIndex].wings;
  // The corner office is there before anybody is the HQ, for whoever will be.
  const corner: RoomRun = {
    id: `${hostKey(host.hostId)}/hq`,
    group: host.hqAgentId,
    agents: host.hqAgentId === null ? [] : [host.hqAgentId],
    capacity: 1,
  };
  for (let wing = 0; wing < wings; wing += 1) {
    addStorey(packing, buildingIndex, {
      wing: wing,
      row: topOffset + 2,
      kind: "hq",
      rooms: wing === 0 ? [corner] : [],
    });
  }
  for (let level = 0; level < levels; level += 1) {
    for (let wing = 0; wing < wings; wing += 1) {
      const bin = bins.at(level * wings + wing);
      if (bin !== undefined || level === levels - 1) {
        addStorey(packing, buildingIndex, {
          wing: wing,
          row: topOffset + 6 + level * 4,
          kind: "live",
          rooms: bin ?? [],
        });
      }
    }
  }
}
function copyPacking(previous: ObliquePacking): ObliquePacking {
  const next = new ObliquePacking(previous.mode);
  next.buildings.push(
    ...previous.buildings.map((building) => ({ ...building })),
  );
  next.storeys.push(
    ...previous.storeys.map((storey) => ({
      ...storey,
      slots: [...storey.slots],
      rooms: [...storey.rooms],
    })),
  );
  for (const [id, seat] of previous.assignment) next.assignment.set(id, seat);
  for (const [id, cubby] of previous.cubby) next.cubby.set(id, cubby);
  return next;
}
function growLive(packing: ObliquePacking): void {
  for (const storey of packing.storeys) storey.row += 4;
  for (const building of packing.buildings) building.plazaRow += 4;
  for (const [index, building] of packing.buildings.entries()) {
    for (let wing = 0; wing < building.wings; wing += 1) {
      addStorey(packing, index, {
        wing: wing,
        row: 2,
        kind: "live",
        rooms: [],
      });
    }
  }
  packing.shift += 4;
}
interface ArrivalSeat {
  readonly storey: Storey;
  readonly slotIndex: number;
  readonly slot: Slot;
  taken: boolean;
}

/** A room opened for people who are back, and the last desk of theirs in it. */
interface OpenedRoom {
  readonly room: Room;
  last: ArrivalSeat;
}

/** Whether `next` is the desk after `seat` on one storey. */
function isNextTo(seat: ArrivalSeat, next: ArrivalSeat): boolean {
  return seat.storey === next.storey && seat.slotIndex + 1 === next.slotIndex;
}

/** Whether a desk is free and in no room. */
function isPlainSeat(seat: ArrivalSeat): boolean {
  return !seat.taken && seat.storey.slots[seat.slotIndex].room === null;
}

/** Queues retain packing order; removing a seat from another queue is lazy. */
class ArrivalSeatQueue {
  private readonly seats: ArrivalSeat[] = [];
  private cursor = 0;

  add(seat: ArrivalSeat): void {
    this.seats.push(seat);
  }

  take(): ArrivalSeat | undefined {
    while (this.cursor < this.seats.length) {
      const seat = this.seats[this.cursor];
      this.cursor += 1;
      if (!seat.taken) return seat;
    }
    return undefined;
  }
}

/** What the people a plan has to seat find when they come. */
interface Growth {
  readonly input: OfficePlanInput;
  /** The seats that are still spoken for. */
  readonly occupancy: ReadonlyMap<string, string>;
  /** The desk or cubby that each of the people who are back has again. */
  readonly placeOf: ReadonlyMap<string, string>;
}

/** Transient batch indexes: nothing here is retained in the frozen recipe. */
class ArrivalSeats {
  private readonly packing: ObliquePacking;
  private readonly occupancy: ReadonlyMap<string, string>;
  private readonly placeOf: ReadonlyMap<string, string>;
  private readonly buildingIndex: number;
  private readonly partition: OfficePopulation;
  private readonly assigned: Set<string>;
  private readonly groupByRoom = new Map<string, OfficeGroupId>();
  private readonly byGroup = new Map<OfficeGroupId, ArrivalSeatQueue>();
  private readonly plain = new ArrivalSeatQueue();
  private readonly bySlotId = new Map<string, ArrivalSeat>();
  private nextStorey = 0;
  private freeCount = 0;

  constructor(packing: ObliquePacking, growth: Growth, buildingIndex: number) {
    this.packing = packing;
    this.occupancy = growth.occupancy;
    this.placeOf = growth.placeOf;
    this.partition = growth.input.partition;
    this.buildingIndex = buildingIndex;
    this.assigned = new Set(packing.assignment.values());
    for (const storey of packing.storeys) {
      for (const room of storey.rooms)
        this.groupByRoom.set(room.id, room.group);
    }
    this.indexNewStoreys();
  }

  get availableCount(): number {
    return this.freeCount;
  }

  grow(): void {
    growLive(this.packing);
    this.indexNewStoreys();
  }

  /**
   * Gives those of each group who have a desk to come back to that desk again,
   * and then one free desk beside them to the teams that have a room again.
   * Answers who is left standing, group by group.
   */
  seatBack(
    groups: ReadonlyArray<ReadonlyArray<string>>,
  ): ReadonlyArray<ReadonlyArray<string>> {
    const opened: OpenedRoom[] = [];
    const standing = groups.map((group) => this.seatGroupBack(group, opened));
    if (roomReserve(this.packing.mode) === 0) return standing;
    for (const { room, last } of opened) {
      const next = last.storey.slots.at(last.slotIndex + 1);
      const seat = next === undefined ? undefined : this.bySlotId.get(next.id);
      if (room.group === null || seat === undefined || !isPlainSeat(seat)) {
        continue;
      }
      this.setAside(room, seat);
    }
    return standing;
  }

  /** Those of the group who sat side by side get one room, noted in `opened`. */
  private seatGroupBack(
    agentIds: ReadonlyArray<string>,
    opened: OpenedRoom[],
  ): ReadonlyArray<string> {
    let beside: OpenedRoom | null = null;
    return agentIds.filter((agentId) => {
      const place = this.placeOf.get(agentId);
      const seat = place === undefined ? undefined : this.bySlotId.get(place);
      if (seat === undefined) return true;
      this.sit(agentId, seat);
      if (seat.slot.room !== null) return false;
      if (beside !== null && isNextTo(beside.last, seat)) {
        this.putIn(beside.room, seat);
        beside.last = seat;
        return false;
      }
      const room = this.addRoom(seat, agentId);
      this.putIn(room, seat);
      beside = { room, last: seat };
      opened.push(beside);
      return false;
    });
  }

  /**
   * Seats members of one team that arrive together: in the desks their team's
   * rooms have free, then in a room of their own, then at any desk that is in no
   * room.
   */
  assignTeam(agentIds: ReadonlyArray<string>): void {
    const standing = agentIds.filter((agentId) => {
      const seat = this.takeAmongOwn(agentId);
      if (seat !== undefined) this.sit(agentId, seat);
      return seat === undefined;
    });
    const size = roomSize(this.packing.mode);
    for (const group of chunks(standing, size)) {
      if (group.length > 1 && this.openRoom(group)) continue;
      for (const agentId of group) this.assign(agentId);
    }
  }

  /** A desk that another team's room keeps free is that team's: growth is not. */
  private assign(agentId: string): void {
    let seat = this.takeAmongOwn(agentId) ?? this.plain.take();
    if (seat === undefined) {
      this.grow();
      seat = this.plain.take();
    }
    if (seat === undefined) return;
    this.sit(agentId, seat);
    if (seat.slot.room !== null) return;
    // This new room contains only the seat just taken, so no free queue gains it.
    this.putIn(this.addRoom(seat, agentId), seat);
  }

  /** The next free desk in a room of the agent's own group. */
  private takeAmongOwn(agentId: string): ArrivalSeat | undefined {
    const group = officeGroupOf(this.partition, agentId);
    return group === undefined ? undefined : this.byGroup.get(group)?.take();
  }

  /** A room from this desk on, for the group that `agentId` is in. */
  private addRoom(first: ArrivalSeat, agentId: string): Room {
    const room: Room = {
      id: `${first.slot.id}/arrival`,
      group: officeGroupOf(this.partition, agentId) ?? null,
    };
    first.storey.rooms.push(room);
    this.groupByRoom.set(room.id, room.group);
    return room;
  }

  private sit(agentId: string, seat: ArrivalSeat): void {
    this.take(seat);
    this.assigned.add(seat.slot.id);
    this.packing.assignment.set(agentId, seat.slot.id);
  }

  private take(seat: ArrivalSeat): void {
    seat.taken = true;
    this.freeCount -= 1;
  }

  private putIn(room: Room, seat: ArrivalSeat): void {
    seat.storey.slots[seat.slotIndex] = { ...seat.slot, room: room.id };
  }

  /** Keeps a free desk for the next of a room, and no longer for anybody. */
  private setAside(room: Room, seat: ArrivalSeat): void {
    this.putIn(room, seat);
    this.take(seat);
    const slot = seat.storey.slots[seat.slotIndex];
    this.indexSlot(seat.storey, seat.slotIndex, slot);
  }

  /** One room for the whole group, where a storey has that many desks in a row. */
  private openRoom(agentIds: ReadonlyArray<string>): boolean {
    const run = this.freeRun(agentIds.length + roomReserve(this.packing.mode));
    if (run === null) return false;
    const room = this.addRoom(run[0], agentIds[0]);
    for (const [index, seat] of run.entries()) {
      const agentId = agentIds.at(index);
      if (agentId === undefined) {
        this.setAside(room, seat);
        continue;
      }
      this.sit(agentId, seat);
      this.putIn(room, seat);
    }
    return true;
  }

  /** Free desks side by side on one storey that belong to no room. */
  private freeRun(length: number): ReadonlyArray<ArrivalSeat> | null {
    for (const storey of this.packing.storeys) {
      let run: ArrivalSeat[] = [];
      for (const slot of storey.slots) {
        const seat = this.bySlotId.get(slot.id);
        run = seat !== undefined && isPlainSeat(seat) ? [...run, seat] : [];
        if (run.length === length) return run;
      }
    }
    return null;
  }

  private indexNewStoreys(): void {
    while (this.nextStorey < this.packing.storeys.length) {
      const storey = this.packing.storeys[this.nextStorey];
      this.nextStorey += 1;
      if (
        storey.building !== this.buildingIndex ||
        (storey.kind !== "live" && storey.kind !== "hq")
      )
        continue;
      for (const [slotIndex, slot] of storey.slots.entries()) {
        this.indexSlot(storey, slotIndex, slot);
      }
    }
  }

  private indexSlot(storey: Storey, slotIndex: number, slot: Slot): void {
    // The corner office is the HQ's, never an arrival's.
    if (slot.manager) return;
    if (this.assigned.has(slot.id) || this.occupancy.has(slot.id)) return;
    const seat: ArrivalSeat = { storey, slotIndex, slot, taken: false };
    this.bySlotId.set(slot.id, seat);
    this.freeCount += 1;
    if (slot.room === null) {
      this.plain.add(seat);
      return;
    }
    const group = this.groupByRoom.get(slot.room);
    if (group === undefined) return;
    let queue = this.byGroup.get(group);
    if (queue === undefined) {
      queue = new ArrivalSeatQueue();
      this.byGroup.set(group, queue);
    }
    queue.add(seat);
  }
}

/** Each building's corner office by its seat, with whoever is to sit in it. */
function cornerSeats(
  packing: ObliquePacking,
  partition: OfficePopulation,
): ReadonlyMap<string, string | null> {
  const hqOf = new Map(
    partition.hosts.map((host) => [host.hostId, host.hqAgentId]),
  );
  const corners = new Map<string, string | null>();
  for (const storey of packing.storeys) {
    const corner = storey.slots.find((slot) => slot.manager);
    if (corner === undefined) continue;
    const { hostId } = packing.buildings[storey.building];
    corners.set(corner.id, hqOf.get(hostId) ?? null);
  }
  return corners;
}
/** Whether a building's HQ is not in its corner office. */
function hqStandsElsewhere(
  packing: ObliquePacking,
  partition: OfficePopulation,
): boolean {
  return [...cornerSeats(packing, partition)].some(
    ([seatId, hqAgentId]) =>
      hqAgentId !== null && packing.assignment.get(hqAgentId) !== seatId,
  );
}
/**
 * Gives up the seats of everybody who left, who now belongs on the other side
 * of the quiet stack, or who has gained or lost the corner office. Everybody
 * else keeps theirs.
 *
 * Answers the seats that are still spoken for.
 */
function releaseSeats(
  packing: ObliquePacking,
  input: OfficePlanInput,
  quiet: ReadonlySet<string>,
): Map<string, string> {
  const { members } = input.partition;
  const corners = cornerSeats(packing, input.partition);
  const hqIds = new Set(corners.values());
  const spokenFor = new Map(input.occupancy);
  const keeps = (agentId: string, seatId: string): boolean => {
    if (!members.has(agentId)) return false;
    if (packing.cubby.get(agentId) !== quiet.has(agentId)) return false;
    if ((spokenFor.get(seatId) ?? agentId) !== agentId) return false;
    const hqAgentId = corners.get(seatId);
    return hqAgentId === undefined
      ? !hqIds.has(agentId)
      : hqAgentId === agentId;
  };
  for (const [agentId, seatId] of packing.assignment) {
    if (!keeps(agentId, seatId)) giveUp(packing, spokenFor, agentId);
  }
  return spokenFor;
}
/** Leaves an agent standing. */
function giveUp(
  packing: ObliquePacking,
  spokenFor: Map<string, string>,
  agentId: string,
): void {
  const seatId = packing.assignment.get(agentId);
  if (seatId === undefined) return;
  packing.assignment.delete(agentId);
  packing.cubby.delete(agentId);
  if (spokenFor.get(seatId) === agentId) spokenFor.delete(seatId);
}
/** What the people who had a desk or a cubby are to have again. */
interface PlacesBack {
  /** The seat to live at, by the agent. */
  readonly placeOf: ReadonlyMap<string, string>;
  /** Who of the quiet stack is to wake at a desk, by its seat. */
  readonly wakerAt: ReadonlyMap<string, string>;
}
/**
 * The ones who have been at the seat they have. A room is nobody's yet who was
 * only given a desk in it to come to.
 */
function holdersSeen(
  holders: ReadonlyMap<string, string>,
  placesHad: OfficePlanInput["placesHad"],
): ReadonlyMap<string, string> {
  return new Map(
    [...holders].filter(([seatId, agentId]) =>
      placesHad.get(seatId)?.includes(agentId),
    ),
  );
}
/**
 * Each place goes back to the first who has a use for it. One in the room of
 * another team stays that team's while somebody of it who has been there does not
 * go back elsewhere.
 */
function placesAgain(
  packing: ObliquePacking,
  { atWork, partition, placesHad }: OfficePlanInput,
  quiet: ReadonlySet<string>,
): PlacesBack {
  const placeOf = new Map<string, string>();
  const wakerAt = new Map<string, string>();
  const holders = new Map(holdersOf(packing));
  const given = new Set<string>();
  const giveBack = (agentId: string, seatId: string): void => {
    const now = packing.assignment.get(agentId);
    if (now !== undefined && holders.get(now) === agentId) holders.delete(now);
    holders.set(seatId, agentId);
    placeOf.set(agentId, seatId);
  };
  const isThere = (agentId: string | undefined): boolean =>
    agentId !== undefined && officeAgentIsShown(partition, agentId);
  let before: number;
  do {
    before = given.size;
    const plates = roomPlates(
      packing,
      partition,
      holdersSeen(holders, placesHad),
    );
    const hasUseFor = (slot: Slot, isDesk: boolean, id: string): boolean => {
      const agentClass = partition.classOf(id);
      if (agentClass === null || agentClass === "hq") return false;
      if (isDesk ? quiet.has(id) && !atWork.has(id) : !quiet.has(id)) {
        return false;
      }
      const title = slot.room === null ? [] : (plates.get(slot.room) ?? []);
      const team = title.at(0)?.group ?? null;
      return team === null || team === officeGroupOf(partition, id);
    };
    for (const { kind, slots } of packing.storeys) {
      const isDesk = kind !== "quiet";
      for (const slot of slots.filter(({ id }) => !given.has(id))) {
        const agentId = placesHad
          .get(slot.id)
          ?.find((had) => hasUseFor(slot, isDesk, had));
        const holder = holders.get(slot.id);
        if (agentId === undefined || holder === agentId) continue;
        // Whoever is not there yields to somebody who is, and stays at it.
        if (isThere(holder) && !isThere(agentId)) continue;
        given.add(slot.id);
        if (isDesk && quiet.has(agentId)) {
          wakerAt.set(slot.id, agentId);
        } else {
          giveBack(agentId, slot.id);
        }
      }
    }
  } while (given.size > before);
  return { placeOf, wakerAt };
}
/** Clears those places of whoever was only given them to come to. */
function clearPlaces(
  packing: ObliquePacking,
  partition: OfficePopulation,
  spokenFor: Map<string, string>,
  { placeOf, wakerAt }: PlacesBack,
): void {
  const holders = holdersOf(packing);
  const clear = (seatId: string): void => {
    const holder = holders.get(seatId);
    if (holder !== undefined) giveUp(packing, spokenFor, holder);
  };
  for (const [agentId, seatId] of placeOf) {
    giveUp(packing, spokenFor, agentId);
    clear(seatId);
    // The desk that somebody woke at and still has is theirs to stay at.
    if (spokenFor.get(seatId) === agentId) spokenFor.delete(seatId);
  }
  for (const [seatId, agentId] of wakerAt) {
    clear(seatId);
    if (!spokenFor.has(seatId)) spokenFor.set(seatId, agentId);
  }
  settleRooms(packing, partition);
}
/** Who has each desk of the plan, by its seat. */
function holdersOf(packing: ObliquePacking): ReadonlyMap<string, string> {
  return new Map(
    Array.from(packing.assignment, ([agentId, seatId]) => [seatId, agentId]),
  );
}
/** What every room says about who is in it. */
function roomPlates(
  packing: ObliquePacking,
  partition: OfficePopulation,
  holders: ReadonlyMap<string, string>,
): ReadonlyMap<string, ReadonlyArray<OfficePlate>> {
  const seatings = packing.storeys.flatMap((storey) => {
    const agentIdsByRoom = new Map<string | null, string[]>(
      storey.rooms.map((room) => [room.id, []]),
    );
    for (const slot of storey.slots) {
      const holder = holders.get(slot.id);
      if (holder !== undefined) agentIdsByRoom.get(slot.room)?.push(holder);
    }
    return storey.rooms.map((room): OfficeRoomSeating => ({
      roomId: room.id,
      plannedFor: room.group,
      agentIds: agentIdsByRoom.get(room.id) ?? [],
    }));
  });
  return officeRoomPlates(seatings, partition);
}
/**
 * Gives every room to whoever it is titled after, and gives up the empty ones.
 * One that only somebody still to come has a desk in stays theirs.
 */
function settleRooms(
  packing: ObliquePacking,
  partition: OfficePopulation,
): void {
  const holders = holdersOf(packing);
  const plates = roomPlates(packing, partition, holders);
  for (const storey of packing.storeys) {
    const held = new Set(
      storey.slots.flatMap((slot) =>
        slot.manager || holders.has(slot.id) ? [slot.room] : [],
      ),
    );
    const rooms = storey.rooms.flatMap((room) => {
      const title = plates.get(room.id)?.at(0);
      if (title !== undefined) return [{ ...room, group: title.group }];
      return held.has(room.id) ? [room] : [];
    });
    storey.rooms.splice(0, storey.rooms.length, ...rooms);
    const kept = new Set<string | null>(rooms.map((room) => room.id));
    for (const [index, slot] of storey.slots.entries()) {
      if (kept.has(slot.room)) continue;
      storey.slots[index] = { ...slot, room: null };
    }
  }
}
function growPacking(packing: ObliquePacking, input: OfficePlanInput): void {
  const { partition } = input;
  const quiet = new Set(
    partition.hosts.flatMap((host) => quietIds(host, packing.mode)),
  );
  const occupancy = releaseSeats(packing, input, quiet);
  const back = placesAgain(packing, input, quiet);
  clearPlaces(packing, partition, occupancy, back);
  const { placeOf } = back;
  const buildingIndexByHost = new Map(
    packing.buildings.map((building, index) => [building.hostId, index]),
  );
  for (const host of input.partition.hosts) {
    const index = buildingIndexByHost.get(host.hostId);
    if (index === undefined) {
      const addedIndex = packing.buildings.length;
      addBuilding(packing, host, input);
      buildingIndexByHost.set(host.hostId, addedIndex);
      continue;
    }
    growHost(packing, { input, occupancy, placeOf }, index, host);
  }
  settleRooms(packing, input.partition);
}
/** What each building of an office opened now for these people has. */
function deskNeeds(
  mode: ObliqueMode,
  hosts: ReadonlyArray<OfficeHostPopulation>,
  viewport: OfficeSize,
): OfficeDeskNeeds {
  const needs = new Map<string | null, OfficeDeskNeed>();
  let previousWings: number | null = null;
  for (const host of hosts) {
    const size = sizeBuilding(mode, host, viewport, previousWings);
    const { bins, wings } = size;
    // Only the storey of a run of rooms can be full.
    const partlyFree = bins.filter(
      (rooms) =>
        rooms.reduce((sum, room) => sum + room.agents.length, 0) < STOREY_DESKS,
    );
    needs.set(host.hostId, {
      desks: desksIn(size),
      spareRows: 2 * wings + partlyFree.length,
    });
    previousWings = wings;
  }
  return needs;
}
/** Adds levels until no building has fewer desks than one opened now. */
function growToSize(
  packing: ObliquePacking,
  { partition, viewport }: OfficeFacts,
): void {
  const toHave = desksToHave(partition, (hosts) =>
    deskNeeds(packing.mode, hosts, viewport),
  );
  const isShort = (building: Building, index: number): boolean => {
    const storeys = packing.storeys.filter(
      ({ building: of, kind }) =>
        of === index && (kind === "live" || kind === "hq"),
    );
    const desks = STOREY_DESKS * storeys.length;
    return desks < (toHave.get(building.hostId) ?? 0);
  };
  while (packing.buildings.some(isShort)) growLive(packing);
}
/** Notes how many people each building has had at once. */
function countResidents(
  packing: ObliquePacking,
  partition: OfficePopulation,
): void {
  const members = [...partition.members.values()];
  for (const building of packing.buildings) {
    building.residents = Math.max(
      building.residents,
      members.filter(({ hostId }) => hostId === building.hostId).length,
    );
  }
}
function growHost(
  packing: ObliquePacking,
  growth: Growth,
  index: number,
  host: OfficeHostPopulation,
): void {
  const { input, occupancy, placeOf } = growth;
  const { hqAgentId } = host;
  for (const [seatId, owner] of cornerSeats(packing, input.partition)) {
    if (hqAgentId === null || owner !== hqAgentId) continue;
    packing.assignment.set(hqAgentId, seatId);
    packing.cubby.set(hqAgentId, false);
  }
  const quiet = new Set(quietIds(host, packing.mode));
  const taken = new Set(packing.assignment.values());
  const freeCubbies = new Set(
    packing.storeys.flatMap((storey) =>
      storey.building === index && storey.kind === "quiet"
        ? storey.slots
            .map((slot) => slot.id)
            .filter((id) => !taken.has(id) && !occupancy.has(id))
        : [],
    ),
  );
  const isStanding = (id: string): boolean => !packing.assignment.has(id);
  // Whoever has a place to go back to takes it before anybody new.
  const newInStack = [...quiet].filter(isStanding).filter((agentId) => {
    packing.cubby.set(agentId, true);
    const place = placeOf.get(agentId);
    if (place === undefined || !freeCubbies.delete(place)) return true;
    packing.assignment.set(agentId, place);
    return false;
  });
  for (const agentId of newInStack) {
    addQuietAgent(packing, index, agentId, freeCubbies);
  }
  const arrivals = new ArrivalSeats(packing, growth, index);
  const teams = host.teams.map((team) => team.memberAgentIds);
  const solos = host.solos.map((member) => member.agentId);
  const standing = [solos, ...teams].map((group) => group.filter(isStanding));
  for (const agentId of standing.flat()) packing.cubby.set(agentId, false);
  const [standingSolos, ...standingTeams] = arrivals.seatBack(standing);
  for (const team of standingTeams) arrivals.assignTeam(team);
  for (const agentId of standingSolos) arrivals.assignTeam([agentId]);
  const shortage = input.needsCapacity.filter(
    (id) => input.partition.members.get(id)?.hostId === host.hostId,
  ).length;
  while (arrivals.availableCount < shortage) arrivals.grow();
}
function recipe(input: OfficePlanInput, mode: ObliqueMode): ObliquePacking {
  const previous = input.previous?.frozen;
  const isLater = previous instanceof ObliquePacking && previous.mode === mode;
  const packing = isLater ? copyPacking(previous) : new ObliquePacking(mode);
  if (isLater) {
    growPacking(packing, input);
    growToSize(packing, input);
  } else {
    for (const host of hostsToBuildFor(input.partition)) {
      addBuilding(packing, host, input);
    }
  }
  countResidents(packing, input.partition);
  return packing;
}
function dimensions(packing: ObliquePacking): OfficeSize {
  return {
    width: Math.max(
      1,
      ...packing.buildings.map((building) => building.col + building.width),
    ),
    height: Math.max(
      1,
      ...packing.buildings.map(
        (building) => building.plazaRow + 6 + building.quietRows * 2,
      ),
    ),
  };
}

interface Geometry {
  readonly floors: OfficeFloor[];
  readonly seats: Map<string, OfficeSeat>;
  readonly desks: Map<string, OfficeDesk>;
  readonly signs: OfficeSign[];
  readonly props: OfficeProp[];
  readonly walkable: boolean[][];
}
function prop(
  geometry: Geometry,
  name: OfficeSpriteName,
  col: number,
  row: number,
): void {
  geometry.props.push({ sprite: { name }, tile: { col, row } });
}
function walk(geometry: Geometry, col: number, row: number): void {
  geometry.walkable[row][col] = true;
}
/**
 * Lettering that names a host, an area, a room plate or a board - everything
 * this view writes except a civic plate, which `civicSign` writes instead
 * because it is the one kind that carries a room id.
 */
type ObliqueSign = Omit<OfficeSign, "civicRoomId">;

function sign(signs: OfficeSign[], value: ObliqueSign): void {
  signs.push({ ...value, civicRoomId: null });
}
/**
 * A civic plate names its ROOM rather than an agent, so it is always drawn, and
 * it carries the room's id so that a counter can be read off the room under the
 * cursor instead of being baked into the text at plan time.
 *
 * Each of the three rooms hangs its plate at its own top-left corner and takes
 * its own width, which is what keeps the four off each other on the one storey
 * they share: the ward's is the only plate on the plaza's top row, and the
 * other three sit on the front walk, columns apart.
 *
 * THE ARCHIVE IS THE EXCEPTION, because it is a door and not a room: its span is
 * one tile, which holds no word. It takes `ARCHIVE_SIGN_WIDTH_TILES` and runs
 * RIGHTWARDS from the door along the wall row - rightwards because the door is in
 * the near outer wall at `building.col` and there is no wall to the left of it.
 */
function civicSign(
  geometry: Geometry,
  room: OfficeCivicRoom,
  hostId: string | null,
): void {
  geometry.signs.push({
    kind: "civic",
    tile: room.signTile,
    widthTiles:
      room.kind === "archive" ? ARCHIVE_SIGN_WIDTH_TILES : room.bounds.cols,
    text: room.name,
    ownerAgentId: null,
    hostId,
    agentIds: [],
    civicRoomId: room.civicRoomId,
  });
}
interface SpotPlacement {
  readonly kind: OfficeErrandKind;
  readonly fixtureId: string;
  readonly tile: OfficeTilePos;
  readonly actionTile: OfficeTilePos;
  readonly facing: OfficeFacing;
  readonly floorIndex: number;
}
function spot(placement: SpotPlacement): OfficeErrandSpot {
  return {
    ...placement,
    approachTile: placement.tile,
    // Nothing this view sets an errand at is also a seat; see `seatId`.
    seatId: null,
    audience: { kind: placement.kind === "whiteboard" ? "leads" : "floor" },
  };
}
function placeFixture(
  geometry: Geometry,
  kind: OfficeErrandKind,
  tile: OfficeTilePos,
): void {
  for (const part of OBLIQUE_FIXTURES[kind] ?? []) {
    prop(geometry, part.name, tile.col + part.col, tile.row + part.row);
  }
}
/**
 * The amenities along wing 0's plaza, in the order they are laid.
 *
 * Hoisted out of `plazaProps` because the civic bay is placed PAST them and has
 * to know where they stop without laying them a second time.
 */
const PLAZA_FIXTURES: ReadonlyArray<readonly [OfficeErrandKind, number]> = [
  ["cafe", 2],
  ["cafe", 2],
  ["coffee", 1],
  ["sofa", 2],
  ["pingpong", 2],
  ["nap", 1],
  ["nap", 1],
  ["read", 1],
  ["treadmill", 1],
  ["cooler", 1],
  ["water-plant", 1],
];
/** What every wing after the first adds: two tables and two nap spots. */
const PLAZA_WING_FIXTURES: ReadonlyArray<readonly [OfficeErrandKind, number]> =
  [
    ["cafe", 2],
    ["cafe", 2],
    ["nap", 1],
    ["nap", 1],
  ];
const PLAZA_FIXTURE_COL = 4;
const PLAZA_WING_STEP = 23;
const PLAZA_WING_PITCH = 3;
/** A team board letters its own single tile, the one its art stands on. */
const BOARD_PLATE_TILES = 1;
/**
 * The narrowest plate a NAME survives on. One tile is 25.6 px at close-up and a
 * six-character name measures 48.8, so the ladder answers with initials there -
 * a reading that looks like a different agent rather than like a short one.
 */
const PLATE_MIN_TILES = 2;
/** How far an idle member of a team recedes in Building, so a live room reads. */
const TEAM_IDLE_ALPHA = 0.55;
/** Where the HQ's board hangs, in columns from the first desk of its storey. */
const HQ_BOARD_COL = 10;
const RECEPTION_COL = 3;
const RECEPTION_WIDTH_TILES = 2;

function plazaProps(
  geometry: Geometry,
  building: Building,
  floorIndex: number,
): OfficeErrandSpot[] {
  const spots: OfficeErrandSpot[] = [];
  const row = building.plazaRow;
  const start = building.col + PLAZA_FIXTURE_COL;
  let col = start;
  for (const [i, [kind, width]] of PLAZA_FIXTURES.entries()) {
    const tile = { col, row: row + (kind === "pingpong" ? 3 : 1) };
    placeFixture(geometry, kind, tile);
    for (let dx = 0; dx < width; dx += 1)
      geometry.walkable[tile.row][tile.col + dx] = false;
    const id = `${hostKey(building.hostId)}/plaza/${i}`;
    if (kind === "pingpong") {
      spots.push(
        spot({
          kind: kind,
          fixtureId: id,
          tile: { col: col - 1, row: tile.row },
          actionTile: tile,
          facing: "right",
          floorIndex: floorIndex,
        }),
        spot({
          kind: kind,
          fixtureId: id,
          tile: { col: col + width, row: tile.row },
          actionTile: tile,
          facing: "left",
          floorIndex: floorIndex,
        }),
      );
    } else {
      spots.push(
        spot({
          kind: kind,
          fixtureId: id,
          tile: { col: col, row: row + 2 },
          actionTile: tile,
          facing: "up",
          floorIndex: floorIndex,
        }),
      );
      if (kind === "cafe")
        spots.push(
          spot({
            kind: kind,
            fixtureId: id,
            tile: { col: col + 1, row: row + 2 },
            actionTile: tile,
            facing: "up",
            floorIndex: floorIndex,
          }),
        );
    }
    col += width;
  }
  // Every additional wing gets two tables and two nap spots, each a fixture.
  for (let wing = 1; wing < building.wings; wing += 1) {
    for (const [i, [kind, width]] of PLAZA_WING_FIXTURES.entries()) {
      const tile = {
        col: start + wing * PLAZA_WING_STEP + i * PLAZA_WING_PITCH,
        row: row + 1,
      };
      if (tile.col + 2 >= building.col + building.width) continue;
      placeFixture(geometry, kind, tile);
      for (let dx = 0; dx < width; dx += 1)
        geometry.walkable[tile.row][tile.col + dx] = false;
      spots.push(
        spot({
          kind: kind,
          fixtureId: `${hostKey(building.hostId)}/plaza/wing-${wing}/${i}`,
          tile: { col: tile.col, row: row + 2 },
          actionTile: tile,
          facing: "up",
          floorIndex: floorIndex,
        }),
      );
    }
  }
  prop(geometry, "reception", building.col + RECEPTION_COL, row + 3);
  for (let dx = 0; dx < RECEPTION_WIDTH_TILES; dx += 1)
    geometry.walkable[row + 3][building.col + RECEPTION_COL + dx] = false;
  return spots;
}

// ---- The plaza's civic rooms ------------------------------------------- //
//
// A HOST'S FOUR CIVIC ROOMS ARE PHYSICAL, so it has one of each, and they live
// on its PLAZA storey: the only storey with a way in from outside, and the only
// one a vehicle can reach. Every other storey carries `civic: []` and
// `road: null`. An agent that crashes on storey seven walks down to these beds
// the one way this view joins storeys at all, which is the stairwell.

/** How many of the plaza band's five rows the bay takes: all but the lane. */
const PLAZA_BAY_ROWS = 4;
/** Its screen's column apart, the narrowest ward that still holds two beds. */
const PLAZA_BAY_MIN_COLS = 3;
/** The bay's front walk, and so the row its door stands in. */
const PLAZA_BAY_DOOR_ROW = 3;
const BED_WIDTH_TILES = 2;
/** Beds on the bay's first and third rows, so each row has a clear one under it. */
const PLAZA_BED_ROWS: ReadonlyArray<number> = [0, 2];
/** The plaza's aisle row, which is also its street. */
const PLAZA_ROAD_ROW = 4;

/** The last column any plaza amenity occupies, every wing's counted. */
function plazaFixturesEnd(building: Building): number {
  const start = building.col + PLAZA_FIXTURE_COL;
  let end = start - 1;
  for (const [, width] of PLAZA_FIXTURES) end += width;
  for (let wing = 1; wing < building.wings; wing += 1) {
    for (const [i, [, width]] of PLAZA_WING_FIXTURES.entries()) {
      const col = start + wing * PLAZA_WING_STEP + i * PLAZA_WING_PITCH;
      // The wing loop's own clipping guard, so a fixture this building is too
      // narrow to hold does not push the bay off the end of the plaza.
      if (col + 2 >= building.col + building.width) continue;
      end = Math.max(end, col + width - 1);
    }
  }
  return end;
}

/**
 * The screened bay at the plaza's far end: everything past the last wing's
 * amenities, out to the inside face of the right-hand wall.
 *
 * PAST THE AMENITIES RATHER THAN AT A FIXED COLUMN, which is what makes this
 * ward a parameter instead of a fixed room: one wing leaves it six columns and
 * four beds, and every wing after that leaves it room for the formula's eight.
 * The clamp is an invariant rather than a branch - the guard above already
 * keeps three columns clear - but a ward with nowhere to put two beds is not a
 * ward, so it is written down instead of assumed.
 */
function plazaBay(building: Building): OfficeTileRect {
  const wall = building.col + building.width - 1;
  const col = Math.min(
    plazaFixturesEnd(building) + 1,
    wall - PLAZA_BAY_MIN_COLS,
  );
  return {
    col,
    row: building.plazaRow,
    cols: wall - col,
    rows: PLAZA_BAY_ROWS,
  };
}

/**
 * The lane along the plaza's front: the aisle row, wall to wall.
 *
 * This view's lobby row, used exactly as the Floor's is - the entrance stands
 * on it, the reception queue forms on it, and the stroll lane runs along it -
 * so it is the row a vehicle pulls up on. Drawn, never searched: the queue
 * standing on it is people to drive past, not a wall to route around.
 *
 * ONE ROAD PER BUILDING, entered from that building's own four-column gap
 * rather than from the world's left edge, so two hosts never share a kerb. It
 * runs one way across the plaza and out the other side: a vehicle passes every
 * kerb on it without ever turning back along its own tiles.
 */
function plazaRoad(building: Building): OfficeRoad {
  const row = building.plazaRow + PLAZA_ROAD_ROW;
  const tiles: OfficeTilePos[] = [];
  for (let col = building.col; col < building.col + building.width; col += 1)
    tiles.push({ col, row });
  return { entryTile: tiles[0], tiles, exitTile: tiles[tiles.length - 1] };
}

/**
 * The road tile a door in this column opens straight onto - the tile one step
 * out, because every civic door in this view stands on the row above the lane.
 *
 * The fallback cannot fire for a door inside the building, and it is deliberate
 * that it returns a tile the adjacency case will reject rather than a plausible
 * one: a kerb that stopped being next to its door should fail loudly.
 */
function kerbBelow(road: OfficeRoad, col: number): OfficeTilePos {
  return road.tiles.find((tile) => tile.col === col) ?? road.entryTile;
}

/**
 * `<host>/civic/<kind>`, for both storeyed views.
 *
 * THE STOREY ORDINAL IS GONE, and Towers and Building were the near miss that
 * shows why it had to go rather than be pinned: with a previous layout to carry,
 * a new host's storeys are appended and a known host keeps its band, so the ids
 * held - measured, 0 of 10 lost. Planned WITHOUT a previous - a fresh scene, the
 * first sync after a reload - the same arrival moved host-b's civic storey from
 * index 0 to 3 and lost all ten, in both views. So their stability was a
 * property of the carry, not of the id, and a session's first plan is exactly
 * the plan that has no carry.
 */
function civicRoomIdOf(hostId: string | null, kind: OfficeCivicKind): string {
  return [hostKey(hostId), "civic", kind].join("/");
}

interface CivicSeatRun {
  readonly civicRoomId: string;
  readonly kind: "bed" | "lounge";
  readonly tiles: ReadonlyArray<OfficeTilePos>;
  readonly floorIndex: number;
  readonly hostId: string | null;
}

/**
 * One seat per bed or chair, numbered in the order the furniture was laid.
 *
 * The ids are `"<roomId>/<i>"`, which makes them stable for the reason a desk's
 * id is: the room is a function of the host's agent count, and the n-th bed
 * keeps its number whatever else on the plaza moves.
 */
function civicSeatRun(run: CivicSeatRun): OfficeSeat[] {
  const { civicRoomId, kind, tiles, floorIndex, hostId } = run;
  return tiles.map((tile, index) => ({
    seatId: `${civicRoomId}/${index}`,
    kind,
    // A bed is LAIN ON and a chair is SAT IN, so the occupant's tile is the
    // furniture's own - there is no chair beside it to walk to.
    deskTile: tile,
    chairTile: tile,
    facing: "down",
    hitTiles: { width: kind === "bed" ? BED_WIDTH_TILES : 1, height: 1 },
    // Oblique paints a seat on its own tiles; the tiles box already fits.
    hitBox: null,
    floorIndex,
    // A civic seat belongs to no ROOM RUN: it is the bay's, and the bay is the
    // plaza's. `roomId` names a run of desks everywhere else in this view.
    roomId: null,
    hostId,
    manager: false,
    civicRoomId,
  }));
}

interface PlazaCivic {
  readonly rooms: ReadonlyArray<OfficeCivicRoom>;
  readonly seats: ReadonlyArray<OfficeSeat>;
  readonly road: OfficeRoad;
}

/**
 * The plaza's civic rooms, their furniture and the street they face.
 *
 * Two are places that were already standing here and are given
 * their record now: the help desk IS the reception, and the archive is a
 * door in the outer wall. The ward adds beds; waiting agents keep their desks.
 */
function buildPlazaCivic(
  geometry: Geometry,
  building: Building,
  floorIndex: number,
  agents: number,
): PlazaCivic {
  const road = plazaRoad(building);
  const bay = plazaBay(building);
  const capacity = civicCapacityFor(agents);
  const hostId = building.hostId;
  const walkRow = building.plazaRow + PLAZA_BAY_DOOR_ROW;

  // The ward is glazed down its left-hand column so the plaza can see in, with
  // the gap at the bottom for the way through. The screen is the only thing
  // here that blocks: a bed is a tile somebody lies down ON, so bed tiles stay
  // open, and the two clear rows between them mean every bed has a walkable
  // neighbour - all `findOfficePath` needs, since a goal tile always enters.
  for (let row = 0; row < PLAZA_BAY_DOOR_ROW; row += 1) {
    prop(geometry, "glass-partition", bay.col, bay.row + row);
    geometry.walkable[bay.row + row][bay.col] = false;
  }
  const perRow = Math.floor((bay.cols - 1) / BED_WIDTH_TILES);
  const bedCount = Math.min(capacity.beds, perRow * PLAZA_BED_ROWS.length);
  const bedTiles: OfficeTilePos[] = [];
  for (const row of PLAZA_BED_ROWS) {
    for (let i = 0; i < perRow && bedTiles.length < bedCount; i += 1) {
      bedTiles.push({
        col: bay.col + 1 + i * BED_WIDTH_TILES,
        row: bay.row + row,
      });
    }
  }
  const wardDoor: OfficeTilePos = { col: bay.col, row: walkRow };
  const wardId = civicRoomIdOf(hostId, "infirmary");
  // The cross goes ON the doorway rather than beside it. Beside it would be the
  // one tile the way in leads to, and a blocking prop there would seal the ward.
  prop(geometry, "cross-sign", wardDoor.col, wardDoor.row);
  const beds = civicSeatRun({
    civicRoomId: wardId,
    kind: "bed",
    tiles: bedTiles,
    floorIndex,
    hostId,
  });

  // The counter's own end, where the bell is and where the queue forms. NOT the
  // building's entrance, which stands on the lane itself: a door that is a road
  // tile is a door a vehicle drives through.
  const receptionTile: OfficeTilePos = {
    col: building.col + RECEPTION_COL,
    row: walkRow,
  };
  const deskDoor: OfficeTilePos = {
    col: receptionTile.col + RECEPTION_WIDTH_TILES,
    row: walkRow,
  };

  // The records door, in the near outer wall on the far side of the entrance
  // from the counter, so the way out and the way to the archive are never the
  // same walk. Punched walkable like the entrance beside it: an archived agent
  // walks INTO it, and the column outside is the gap between buildings, which
  // has no floor - so opening it joins nothing. A row up from the lane, because
  // nothing drives to the archive and its door is not a kerb.
  const archiveDoor: OfficeTilePos = { col: building.col, row: walkRow };
  geometry.walkable[archiveDoor.row][archiveDoor.col] = true;
  prop(geometry, "records-door", archiveDoor.col, archiveDoor.row);

  const rooms: ReadonlyArray<OfficeCivicRoom> = [
    {
      civicRoomId: wardId,
      kind: "infirmary",
      bounds: bay,
      doorTile: wardDoor,
      signTile: { col: bay.col, row: bay.row },
      name: "Dispensary",
      seatIds: beds.map((seat) => seat.seatId),
      floorIndex,
      // OPEN, like everything else on a plaza. The bay is an AREA of the plaza
      // floor, not a building on it: measured at 309 agents its top row is 1 of
      // 17 blocked. What IS blocked down its left is the run of GLASS
      // PARTITIONS laid above - a screen, stopping short of the door row - and
      // the beds start a column further in, on tiles that stay walkable because
      // a bed is lain on. Nothing here shells its civic rooms, which is why all
      // rooms say the same thing.
      enclosure: "open",
      kerbTile: kerbBelow(road, wardDoor.col),
    },
    {
      civicRoomId: civicRoomIdOf(hostId, "help-desk"),
      kind: "help-desk",
      // THE COUNTER'S OWN ROW AND NOTHING ABOVE IT. The row above is where the
      // plaza's amenities put the tiles they are used FROM, so a room that
      // reached up into it would be a room with a coffee queue inside it. The
      // Floor's front desk can take the row in front of its counter because
      // that floor's queue stands there; this plaza's queue stands on the lane.
      bounds: {
        col: receptionTile.col,
        row: walkRow,
        cols: RECEPTION_WIDTH_TILES + 1,
        rows: 1,
      },
      doorTile: deskDoor,
      signTile: receptionTile,
      name: "Front desk",
      // Standing at a counter is not sitting down, so it carries no seats.
      seatIds: [],
      floorIndex,
      // OPEN: the counter and the tile the queue stands on.
      enclosure: "open",
      kerbTile: kerbBelow(road, deskDoor.col),
    },
    {
      civicRoomId: civicRoomIdOf(hostId, "archive"),
      kind: "archive",
      bounds: { col: archiveDoor.col, row: archiveDoor.row, cols: 1, rows: 1 },
      doorTile: archiveDoor,
      // TWO ROWS ABOVE THE DOOR, and this is what `signTile` being its own field
      // is for. The plate is four tiles wide because one tile holds no word, and
      // the door stands at the plaza's left edge with the front desk's own plate
      // three columns to its right - so four tiles along the walk row would
      // print "Records" straight through "Front desk".
      //
      // ONE ROW UP IS NOT ENOUGH, and that is a SCREEN-space fact rather than a
      // tile one: a plate's backing is a fixed fourteen pixels tall whatever the
      // camera is doing, while a row is sixteen world pixels - 11.2 of them at
      // office zoom. So the row above the walk cleared the tiles and still
      // overlapped "Front desk" by 2.8 pixels of backing, with both complete
      // words mandatory at that band and their centres only 28 pixels apart.
      // Two rows is 22.4 and clears it. Row 18 above carries the Plaza sign and
      // the ward's, and neither reaches this far left: the nearer of them starts
      // 52 pixels past where this plate ends.
      signTile: { col: archiveDoor.col, row: archiveDoor.row - 2 },
      name: "Records",
      seatIds: [],
      floorIndex,
      // OPEN: one tile, and it is a door in the plaza's edge.
      enclosure: "open",
      // Nobody is collected from the archive.
      kerbTile: null,
    },
  ];
  return { rooms, seats: beds, road };
}

interface FloorRequest {
  readonly building: Building;
  readonly bounds: OfficeTileRect;
  readonly corridorTiles: OfficeTilePos[];
  readonly errandSpots: OfficeErrandSpot[];
  /** The plaza storey's three rooms; every other storey's is empty (ruling 1b). */
  readonly civic: ReadonlyArray<OfficeCivicRoom>;
  readonly road: OfficeRoad | null;
}
function floorFor(request: FloorRequest): OfficeFloor {
  const { building, bounds, corridorTiles, errandSpots } = request;
  return {
    hostId: building.hostId,
    bounds,
    doorTile: { col: building.col + 1, row: building.plazaRow + 4 },
    lobbyTile: { col: building.col + 2, row: building.plazaRow + 3 },
    receptionTile: { col: building.col + 3, row: building.plazaRow + 3 },
    receptionQueueTiles: [0, 1, 2].map((i) => ({
      col: building.col + 6 + i,
      row: building.plazaRow + 4,
    })),
    queueFacing: "down",
    corridorTiles,
    clockTile: { col: building.col + 2, row: bounds.row },
    stairsTile: { col: building.col + 1, row: bounds.row },
    errandSpots,
    cafeteria: null,
    gameRoom: null,
    areaSigns: [],
    amenities: [],
    civic: request.civic,
    road: request.road,
  };
}
function paintStairs(
  packing: ObliquePacking,
  geometry: Geometry,
  building: Building,
  bottom: number,
): void {
  // The stairwell alone links storeys. Tower stairwells join on their plaza.
  for (let wing = 0; wing < building.wings; wing += 1) {
    if (packing.mode === "building" && wing > 0) continue;
    const col = building.col + wing * wingStep(packing.mode) + 1;
    for (let row = 2; row < bottom; row += 1) {
      for (let dx = 0; dx < 2; dx += 1) {
        walk(geometry, col + dx, row);
        prop(geometry, "stairs-side", col + dx, row);
      }
    }
  }
}
function paintBuilding(
  packing: ObliquePacking,
  geometry: Geometry,
  building: Building,
): void {
  const bottom = building.plazaRow + 5 + building.quietRows * 2;
  for (let row = 0; row <= bottom; row += 1) {
    for (
      let col = building.col;
      col < building.col + building.width;
      col += 1
    ) {
      let name: OfficeSpriteName = "face";
      if (row < 2) name = "roof-edge";
      else if (row === bottom) name = "slab";
      else if (row >= building.plazaRow && row < building.plazaRow + 5) {
        name = "floor-a";
        if (col > building.col && col < building.col + building.width - 1)
          walk(geometry, col, row);
      }
      prop(geometry, name, col, row);
    }
  }
  paintStairs(packing, geometry, building, bottom);
  prop(geometry, "door", building.col + 1, building.plazaRow + 4);
  sign(geometry.signs, {
    kind: "host",
    tile: { col: building.col, row: bottom },
    widthTiles: building.width,
    text: "",
    ownerAgentId: null,
    hostId: building.hostId,
    agentIds: [],
  });
  // The plaza's own name stops where the ward's bay starts. It used to run to
  // the far wall, which is now somebody else's plate.
  const areaCol = building.col + 3;
  sign(geometry.signs, {
    kind: "area",
    tile: { col: areaCol, row: building.plazaRow },
    widthTiles: plazaBay(building).col - areaCol,
    text: "Plaza",
    ownerAgentId: null,
    hostId: building.hostId,
    agentIds: [],
  });
}
function paintStructure(packing: ObliquePacking, geometry: Geometry): void {
  for (const building of packing.buildings) {
    paintBuilding(packing, geometry, building);
  }
  if (packing.mode !== "building") return;
  for (let i = 1; i < packing.buildings.length; i += 1) {
    const left = packing.buildings[i - 1];
    const right = packing.buildings[i];
    const hq = packing.storeys.find(
      (storey) => storey.building === i - 1 && storey.kind === "hq",
    );
    const row = (hq?.row ?? 2) + 3;
    for (let col = left.col + left.width - 1; col <= right.col + 1; col += 1) {
      walk(geometry, col, row);
      prop(geometry, "skybridge", col, row);
    }
  }
}
interface StoreyLocation {
  readonly building: Building;
  readonly left: number;
  readonly quiet: boolean;
  readonly plaza: boolean;
  readonly bounds: OfficeTileRect;
  readonly aisle: number;
}
interface PlanContext {
  readonly packing: ObliquePacking;
  readonly input: OfficePlanInput;
  readonly geometry: Geometry;
  readonly agents: ReadonlyMap<string, OfficeAgentInput>;
  readonly assigned: ReadonlyMap<string, string>;
  readonly plazas: ReadonlyMap<number, ReadonlyArray<OfficeErrandSpot>>;
}
function storeyLocation(
  packing: ObliquePacking,
  storey: Storey,
): StoreyLocation {
  const building = packing.buildings[storey.building];
  const left = wingCol(packing, building, storey.wing);
  const quiet = storey.kind === "quiet";
  const plaza = storey.kind === "plaza";
  let rows = 4;
  if (plaza) rows = 5;
  else if (quiet) rows = 2;
  const bounds = {
    col: plaza || quiet ? building.col : left - 2,
    row: storey.row,
    cols: plaza || quiet ? building.width : 24,
    rows,
  };
  return { building, left, quiet, plaza, bounds, aisle: storey.row + rows - 1 };
}
function paintAisle(
  context: PlanContext,
  location: StoreyLocation,
): OfficeTilePos[] {
  const { packing, geometry } = context;
  const { building, left, quiet, plaza, bounds, aisle } = location;
  const corridors: OfficeTilePos[] = [];
  if (plaza) {
    // Beyond the door and reception queue, the plaza has its own stroll lane.
    for (
      let col = building.col + 10;
      col < building.col + building.width - 1;
      col += 1
    ) {
      corridors.push({ col, row: aisle });
    }
  }
  if (!plaza) {
    const start =
      packing.mode === "building" || quiet ? building.col + 1 : left - 2;
    const end = quiet ? building.col + building.width - 1 : left + 22;
    for (let col = start; col < end; col += 1) {
      walk(geometry, col, aisle);
      prop(geometry, "slab", col, aisle);
      if (col >= bounds.col) corridors.push({ col, row: aisle });
    }
  }
  return corridors;
}
function paintStoreySpots(
  context: PlanContext,
  storey: Storey,
  location: StoreyLocation,
): OfficeErrandSpot[] {
  const { geometry, plazas } = context;
  const { building, left, quiet, plaza, aisle } = location;
  const canonicalSpots = plazas.get(storey.building) ?? [];
  const spots = quiet
    ? []
    : canonicalSpots.map((item) => ({ ...item, floorIndex: storey.id }));
  if (!quiet && !plaza) {
    const action = { col: left + 21, row: storey.row + 1 };
    placeFixture(geometry, "coffee", action);
    spots.push(
      spot({
        kind: "coffee",
        fixtureId: `${hostKey(building.hostId)}/${storey.id}/coffee`,
        tile: { col: left + 21, row: aisle },
        actionTile: action,
        facing: "up",
        floorIndex: storey.id,
      }),
    );
    for (let col = left; col < left + 22; col += 4)
      prop(geometry, "window", col, storey.row);
    if (storey.kind === "hq" && storey.wing === 0) {
      placeFixture(geometry, "whiteboard", {
        col: left + HQ_BOARD_COL,
        row: storey.row,
      });
      for (let i = 0; i < 3; i += 1)
        spots.push(
          spot({
            kind: "whiteboard",
            fixtureId: `${hostKey(building.hostId)}/hq-board`,
            tile: { col: left + HQ_BOARD_COL + i, row: aisle },
            actionTile: { col: left + HQ_BOARD_COL, row: storey.row },
            facing: "up",
            floorIndex: storey.id,
          }),
        );
    }
  }
  return spots;
}
function materializeSeats(
  context: PlanContext,
  storey: Storey,
  location: StoreyLocation,
): void {
  const { geometry, assigned, agents } = context;
  const { building, quiet } = location;
  for (const slot of storey.slots) {
    const agentId = assigned.get(slot.id);
    const seat: OfficeSeat = {
      seatId: slot.id,
      kind: quiet ? "cubby" : "desk",
      deskTile: { col: slot.col, row: storey.row + (quiet ? 0 : 1) },
      chairTile: { col: slot.col, row: storey.row + (quiet ? 0 : 2) },
      facing: "down",
      hitTiles: { width: quiet ? 1 : 2, height: quiet ? 1 : 2 },
      // Oblique paints a desk on its own tile; the tiles box already fits.
      hitBox: null,
      floorIndex: storey.id,
      roomId: slot.room,
      hostId: building.hostId,
      manager: slot.manager,
      // Desks and cubbies only, until K2 plans this view's bays and lounge.
      civicRoomId: null,
    };
    if (agentId !== undefined && agents.has(agentId)) {
      const desk = { ...seat, agentId };
      geometry.seats.set(slot.id, desk);
      geometry.desks.set(agentId, desk);
    } else geometry.seats.set(slot.id, seat);
  }
}
/**
 * A SOLO FLOOR'S PLATE AT DECREASING LENGTHS, widest first.
 *
 * The count is the part a narrow plate loses LAST, not first. It used to be
 * cut mid-number - `BULLPEN · 9…` on a plate that had room for eleven
 * characters and a reading nineteen long - because the drawing step trims what
 * it is given and this plate was giving it a sentence. Said as a ladder, the
 * words go before the number does, and a plate that can only carry two
 * characters says `BP` rather than half a word.
 *
 * A plate that names a LEAD needs no list: the renderer re-letters it from
 * whoever that agent is called at the cursor, so its ladder is derived there
 * from the current name (`OfficeSignRungs`'s `"name"`).
 */
function soloReadings(
  mode: ObliqueMode,
  count: number,
): readonly [string, ...string[]] {
  if (mode === "towers") return ["Solo desks", "Solos", "SD"];
  return [
    `Bullpen · ${count} live solos`,
    `Bullpen · ${count}`,
    "Bullpen",
    "BP",
  ];
}
/** Where a room stands on its storey: from its first desk to its last. */
function roomColumns(
  storey: Storey,
  room: Room,
): { readonly col: number; readonly cols: number } {
  const slots = storey.slots.filter((slot) => slot.room === room.id);
  const { col } = slots[0];
  return { col, cols: slots[slots.length - 1].col + 2 - col };
}
/** The board every room has, and the partition to the room beside it. */
function furnishRooms(
  context: PlanContext,
  storey: Storey,
  location: StoreyLocation,
): void {
  const { geometry } = context;
  for (const room of storey.rooms) {
    const { col, cols } = roomColumns(storey, room);
    prop(geometry, "board", col + cols - 1, storey.row);
    if (
      col + cols < location.left + 21 &&
      !storey.slots.some((slot) => slot.col === col + cols)
    ) {
      prop(geometry, "partition", col + cols, storey.row + 1);
    }
  }
}
/** Building's team desks, whose occupants recede while they are idle. */
function dimmedSeats(
  packing: ObliquePacking,
  partition: OfficePopulation,
  plates: ReadonlyMap<string, ReadonlyArray<OfficePlate>>,
): ReadonlySet<string> {
  const dimmed = new Set<string>();
  if (packing.mode !== "building") return dimmed;
  const holders = holdersOf(packing);
  for (const { id, room } of packing.storeys.flatMap((item) => item.slots)) {
    if (room === null) continue;
    const holder = holders.get(id);
    const group = plates.get(room)?.at(0)?.group ?? null;
    // An empty desk goes with its room, and so does one whose agent has left.
    const held = holder === undefined ? null : partition.classOf(holder);
    const kind = held ?? (group === null ? null : partition.classOf(group));
    if (kind === "team") dimmed.add(id);
  }
  return dimmed;
}

interface StoreyFacts {
  readonly packing: ObliquePacking;
  readonly facts: OfficeFacts;
  readonly holders: ReadonlyMap<string, string>;
  readonly names: ReadonlyMap<string, string>;
}
/** The HQ's board, which reads everybody there is in the building. */
function hqBoardSign(
  { facts, packing }: StoreyFacts,
  storey: Storey,
): ObliqueSign {
  const { building, left } = storeyLocation(packing, storey);
  const { hostId } = building;
  const host = facts.partition.hosts.find((item) => item.hostId === hostId);
  return {
    kind: "hq-board",
    tile: { col: left + HQ_BOARD_COL, row: storey.row },
    widthTiles: 8,
    text: "HQ",
    ownerAgentId: host?.hqAgentId ?? null,
    hostId,
    agentIds: facts.agents
      .filter((agent) => agent.hostId === hostId)
      .map((agent) => agent.id)
      .filter((agentId) => officeAgentIsShown(facts.partition, agentId)),
  };
}
function plateText(
  { names, packing }: StoreyFacts,
  { agentIds, group }: OfficePlate,
): string {
  if (group !== null) return names.get(group) ?? "Team";
  return soloReadings(packing.mode, agentIds.length)[0];
}
/** A plate over its people's desks, and their count where there is room for it. */
function plateSigns(
  storeyFacts: StoreyFacts,
  storey: Storey,
  span: OfficePlateSpan,
  slots: ReadonlyArray<Slot>,
): ReadonlyArray<ObliqueSign> {
  const { packing } = storeyFacts;
  const { agentIds, group } = span.plate;
  const { col } = slots[span.from];
  const cols = slots[span.until - 1].col + 2 - col;
  // A POD TOO NARROW TO LETTER BOTH ITS PLATE AND ITS BOARD CARRIES NO COUNT:
  // the plate keeps the tile.
  //
  // The board stands on the pod's LAST tile, inside the plate's own span, so
  // the two labels overlap horizontally in every pod whose name letters that
  // far - and the only thing that ever separated them is vertical, the eight
  // world pixels a `pod-plate` board hangs below a bare one. THAT CANNOT WORK
  // AT ANY ZOOM: the separation scales with the camera and a plate's backing
  // is a fixed fourteen pixels, so 8 world px is 12.8 at close-up and short by
  // 1.2. Measured: 13 pairs in Towers at 309 and at 1,000, 2 at 12, 1 in
  // Building - `TEAM-0-LEAD` printed 10.4 px into its own team's count.
  //
  // So the plate stops short of the tile its board letters, which is the rule
  // already stated - a plate is its own arc segment wide - with the
  // segment measured honestly: a board's tile is a FIXTURE's, like the
  // partition beside it, not the plate's to letter over.
  //
  // And where that leaves the plate less than two tiles, the BOARD gives way
  // instead: a two-desk pod cannot carry both readings, and a count on two
  // desks is the fact those two desks already show, while a name cut to fit
  // one tile comes out as manufactured initials (`A-ROOT` resolved to `AR`,
  // measured) - which reads as wrong rather than as short, and is the rung
  // removed from the HQ board's ladder for that reason. The board
  // PROP stays either way: it is furniture, and only its lettering is what a
  // narrow pod has no room for.
  //
  // The fixture stands on the room's last tile, so of a room's plates only the
  // one that reaches it can have a count.
  const boardLettered =
    span.until === slots.length && cols - BOARD_PLATE_TILES >= PLATE_MIN_TILES;
  const shared = {
    ownerAgentId: group,
    hostId: packing.buildings[storey.building].hostId,
    agentIds,
  };
  const plate: ObliqueSign = {
    ...shared,
    kind: "plate",
    tile: { col, row: storey.row },
    widthTiles: boardLettered ? cols - BOARD_PLATE_TILES : cols,
    text: plateText(storeyFacts, span.plate),
    // The pod's own width is the plate's budget, so a plate never reaches
    // into the pod beside it - `cols` above is that width, and this is what
    // makes the renderer honour it rather than centring whatever it is given.
    rungs:
      group === null ? soloReadings(packing.mode, agentIds.length) : "name",
  };
  if (!boardLettered) return [plate];
  const board: ObliqueSign = {
    ...shared,
    kind: "board",
    tile: { col: col + cols - 1, row: storey.row },
    widthTiles: BOARD_PLATE_TILES,
    text: "",
  };
  return [plate, board];
}
/** What the offices say at the play position, for the desks as they are. */
function letteringOf(
  packing: ObliquePacking,
  facts: OfficeFacts,
  plates: ReadonlyMap<string, ReadonlyArray<OfficePlate>>,
): OfficeLettering {
  const holders = holdersOf(packing);
  const names = new Map(facts.agents.map((agent) => [agent.id, agent.name]));
  const storeyFacts: StoreyFacts = { packing, facts, holders, names };
  const rooms: OfficeRoom[] = [];
  const signs: OfficeSign[] = [];
  for (const storey of packing.storeys) {
    if (storey.kind === "hq" && storey.wing === 0) {
      const board = hqBoardSign(storeyFacts, storey);
      // A computer that people are still to come to has desks, and no news.
      if (board.agentIds.length > 0) sign(signs, board);
    }
    const { aisle } = storeyLocation(packing, storey);
    for (const room of storey.rooms) {
      const roomPlateList = plates.get(room.id);
      if (roomPlateList === undefined) continue;
      const { col, cols } = roomColumns(storey, room);
      rooms.push({
        rootAgentId: room.id,
        name: plateText(storeyFacts, roomPlateList[0]),
        bounds: { col, row: storey.row, cols, rows: 3 },
        doorTile: { col, row: aisle },
        signTile: { col, row: storey.row },
        pods: [],
        visitTile: { col, row: aisle },
      });
      const slots = storey.slots.filter((slot) => slot.room === room.id);
      const spans = officePlateSpans(
        roomPlateList,
        slots.map((slot) => holders.get(slot.id) ?? null),
        facts.partition,
      );
      for (const span of spans) {
        for (const item of plateSigns(storeyFacts, storey, span, slots)) {
          sign(signs, item);
        }
      }
    }
  }
  return { rooms, signs };
}
function materializeStorey(context: PlanContext, storey: Storey): void {
  const { packing, geometry } = context;
  const location = storeyLocation(packing, storey);
  const { building, bounds, plaza } = location;
  const corridors = paintAisle(context, location);
  const spots = paintStoreySpots(context, storey, location);
  materializeSeats(context, storey, location);
  furnishRooms(context, storey, location);
  // The three rooms are the HOST's, sized from everyone it is running, and they
  // stand on its plaza alone. Every other storey reaches them by the stairwell.
  const civic = plaza
    ? buildPlazaCivic(geometry, building, storey.id, building.residents)
    : null;
  if (civic !== null) {
    for (const seat of civic.seats) geometry.seats.set(seat.seatId, seat);
    for (const room of civic.rooms) {
      civicSign(geometry, room, building.hostId);
    }
  }
  const spotTiles = new Set(
    spots.map((item) => `${item.tile.col}/${item.tile.row}`),
  );
  geometry.floors.push(
    floorFor({
      building,
      bounds,
      corridorTiles: corridors.filter(
        (tile) => !spotTiles.has(`${tile.col}/${tile.row}`),
      ),
      errandSpots: spots,
      civic: civic?.rooms ?? [],
      road: civic?.road ?? null,
    }),
  );
}
function aliasHqBoards(packing: ObliquePacking, geometry: Geometry): void {
  for (const storey of packing.storeys) {
    if (storey.kind !== "live") continue;
    const hq = packing.storeys.find(
      (candidate) =>
        candidate.building === storey.building &&
        candidate.kind === "hq" &&
        candidate.wing === 0,
    );
    if (hq === undefined) continue;
    const aliases = geometry.floors[hq.id].errandSpots
      .filter((item) => item.kind === "whiteboard")
      .map((item) => ({ ...item, floorIndex: storey.id }));
    const floor = geometry.floors[storey.id];
    geometry.floors[storey.id] = {
      ...floor,
      errandSpots: [...floor.errandSpots, ...aliases],
    };
  }
}
function materialize(
  packing: ObliquePacking,
  input: OfficePlanInput,
): OfficeLayout {
  const size = dimensions(packing);
  const geometry: Geometry = {
    floors: [],
    seats: new Map(),
    desks: new Map(),
    signs: [],
    props: [],
    walkable: Array.from({ length: size.height }, () =>
      Array<boolean>(size.width).fill(false),
    ),
  };
  const agents = new Map(input.agents.map((agent) => [agent.id, agent]));
  paintStructure(packing, geometry);
  const plazas = new Map<number, OfficeErrandSpot[]>();
  for (const storey of packing.storeys) {
    if (storey.kind === "plaza")
      plazas.set(
        storey.building,
        plazaProps(geometry, packing.buildings[storey.building], storey.id),
      );
  }
  const context: PlanContext = {
    packing,
    input,
    geometry,
    agents,
    assigned: holdersOf(packing),
    plazas,
  };
  for (const storey of packing.storeys) materializeStorey(context, storey);
  aliasHqBoards(packing, geometry);
  indexProps(packing, geometry.props);

  const layout: OfficeLayout = {
    view: packing.mode,
    cols: size.width,
    rows: size.height,
    desks: geometry.desks,
    seats: geometry.seats,
    signs: geometry.signs,
    rooms: [],
    floors: geometry.floors,
    doorTile: geometry.floors[0].doorTile,
    lobbyTile: geometry.floors[0].lobbyTile,
    props: geometry.props,
    walkable: geometry.walkable,
    frozen: packing,
    shiftFromPrevious:
      packing.shift === 0 ? null : { col: 0, row: packing.shift },
    stable: true,
  };
  return redressOblique(layout, input);
}
/** Whether a building's HQ now belongs in its corner office. */
function towersOwePlan(layout: OfficeLayout, facts: OfficeFacts): boolean {
  const packing = layout.frozen;
  return (
    packing instanceof ObliquePacking &&
    hqStandsElsewhere(packing, facts.partition)
  );
}
/**
 * The same, or whether a team or a solo now belongs on the other side of the
 * quiet stack.
 */
function buildingOwesPlan(layout: OfficeLayout, facts: OfficeFacts): boolean {
  const { partition } = facts;
  const packing = layout.frozen;
  if (!(packing instanceof ObliquePacking)) return false;
  if (hqStandsElsewhere(packing, partition)) return true;
  return partition.hosts.some((host) => {
    const quiet = new Set(quietIds(host, packing.mode));
    return [
      ...host.teams.flatMap((team) => team.memberAgentIds),
      ...host.solos.map((member) => member.agentId),
    ].some((agentId) => packing.cubby.get(agentId) !== quiet.has(agentId));
  });
}
/** The same offices with every room saying who is in it now. */
function redressOblique(
  layout: OfficeLayout,
  facts: OfficeFacts,
): OfficeLayout {
  const packing = layout.frozen;
  if (!(packing instanceof ObliquePacking)) return layout;
  const plates = roomPlates(packing, facts.partition, holdersOf(packing));
  return withDimmedSeats(
    withOfficeLettering(layout, letteringOf(packing, facts, plates)),
    dimmedSeats(packing, facts.partition, plates),
  );
}
/**
 * ONE DESK A STOREY SAYS `reserve`, nearest the storey's own centre. A vacant
 * storey is nine empty desks, and nine copies of the same word across one floor
 * is not nine facts. The desks themselves - drawn dark, at less than full alpha -
 * carry the rest of the reading.
 */
function spareDesksOblique(
  layout: OfficeLayout,
  facts: OfficeFacts,
  lentSeatIds: ReadonlySet<string>,
): OfficeSpareDesks {
  const packing = layout.frozen;
  if (!(packing instanceof ObliquePacking)) return NO_SPARE_DESKS;
  const { partition, viewport } = facts;
  return chooseSpareDesks(layout, partition, {
    desks: [...layout.seats.values()].filter((seat) => seat.kind === "desk"),
    lentSeatIds,
    needs: deskNeeds(packing.mode, officeHostsNow(partition), viewport),
    buildingOf: (desk) => desk.hostId,
    isBeside: (desk, peopled) =>
      desk.roomId !== null && peopled.has(desk.roomId),
    middleOf: ({ floorIndex }) => {
      const { slots } = packing.storeys[floorIndex];
      return (slots[0].col + slots[slots.length - 1].col) / 2;
    },
  });
}
function withDimmedSeats(
  layout: OfficeLayout,
  dimmed: ReadonlySet<string>,
): OfficeLayout {
  const changed = [...layout.seats.values()].filter(
    (seat) => (seat.idleAlpha !== undefined) !== dimmed.has(seat.seatId),
  );
  if (changed.length === 0) return layout;
  const seats = new Map(layout.seats);
  for (const seat of changed) {
    const idleAlpha = dimmed.has(seat.seatId) ? TEAM_IDLE_ALPHA : undefined;
    seats.set(seat.seatId, { ...seat, idleAlpha });
  }
  const desks = new Map(
    Array.from(layout.desks, ([agentId, desk]): [string, OfficeDesk] => [
      agentId,
      { ...desk, idleAlpha: seats.get(desk.seatId)?.idleAlpha },
    ]),
  );
  return { ...layout, seats, desks };
}
export function planTowers(input: OfficePlanInput): OfficeLayout {
  return materialize(recipe(input, "towers"), input);
}
export function planBuilding(input: OfficePlanInput): OfficeLayout {
  return materialize(recipe(input, "building"), input);
}
function measure(input: OfficePlanInput, mode: ObliqueMode): OfficeSize {
  // Auto measures fresh inputs: count room runs and cubby rows, without
  // allocating seats, signs, props, a walkability mask or a layout.
  if (input.previous !== null) {
    const size = dimensions(recipe(input, mode));
    return {
      width: size.width * OFFICE_TILE,
      height: size.height * OFFICE_TILE,
    };
  }
  let width = 0;
  let height = 0;
  let previousWings: number | null = null;
  for (const host of hostsToBuildFor(input.partition)) {
    const size = sizeBuilding(mode, host, input.viewport, previousWings);
    const { quiet, wings } = size;
    width += buildingWidth(mode, wings) + (previousWings === null ? 0 : 4);
    height = Math.max(
      height,
      12 + 4 * levelsFor(size) + 2 * Math.ceil(quiet.length / (22 * wings)),
    );
    previousWings = wings;
  }
  return { width: width * OFFICE_TILE, height: height * OFFICE_TILE };
}
export function measureTowers(input: OfficePlanInput): OfficeSize {
  return measure(input, "towers");
}
export function measureBuilding(input: OfficePlanInput): OfficeSize {
  return measure(input, "building");
}
export const TOWERS_VIEW: OfficeView = {
  id: "towers",
  label: "Towers",
  description: "Every agent at a desk, in teams across compact towers.",
  plan: planTowers,
  owesPlan: towersOwePlan,
  redress: redressOblique,
  spareDesks: spareDesksOblique,
  measure: measureTowers,
  painter: OBLIQUE_PAINTER,
};
export const BUILDING_VIEW: OfficeView = {
  id: "building",
  label: "Building",
  description: "Live teams at desks, quiet agents in a compact cubby stack.",
  plan: planBuilding,
  owesPlan: buildingOwesPlan,
  redress: redressOblique,
  spareDesks: spareDesksOblique,
  measure: measureBuilding,
  painter: OBLIQUE_PAINTER,
};

/** Storey identity comes from the recipe, independently of its painted bounds. */
export function obliqueIsPlaza(
  layout: OfficeLayout,
  floorIndex: number,
): boolean {
  const packing = layout.frozen;
  return (
    packing instanceof ObliquePacking &&
    packing.storeys.at(floorIndex)?.kind === "plaza"
  );
}
