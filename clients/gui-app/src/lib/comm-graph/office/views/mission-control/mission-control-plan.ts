/**
 * Mission control: one amphitheatre, one floor, console tiers facing a board.
 *
 * Geometry, top to bottom: a four-row `big-board` with a lounge beside it, the
 * HQ occupant at a podium facing the room, then tiers of 12+2r consoles. A
 * team is a contiguous run; its lead sits at the aisle end. Growth appends a
 * tier at the bottom and never moves a seat that already exists.
 */
import {
  ARCHIVE_SIGN_WIDTH_TILES,
  civicCapacityFor,
  compareByCreation,
} from "@/lib/comm-graph/office/office-layout";
import { OFFICE_TILE } from "@/lib/comm-graph/office/office-types";
import {
  officeHostsNow,
  type OfficeHostPopulation,
  type OfficePopulation,
} from "@/lib/comm-graph/office/office-population";
import {
  officeAgentIsShown,
  officeGroupOf,
  withOfficeLettering,
} from "@/lib/comm-graph/office/office-room-plates";
import {
  chooseSpareDesks,
  desksToHave,
  NO_SPARE_DESKS,
  type OfficeDeskLoans,
  type OfficeDeskNeeds,
  type OfficeSpareDesks,
} from "@/lib/comm-graph/office/office-spare-desks";
import {
  officeSeatClaims,
  type OfficeSeatClaim,
} from "@/lib/comm-graph/office/views/seat-claims";
import type {
  OfficeFacts,
  OfficePlanInput,
} from "@/lib/comm-graph/office/views/office-view";
import type {
  OfficeAgentInput,
  OfficeAmenity,
  OfficeAreaSign,
  OfficeCivicKind,
  OfficeCivicRoom,
  OfficeDesk,
  OfficeErrandSpot,
  OfficeFacing,
  OfficeFloor,
  OfficeLayout,
  OfficeProp,
  OfficeRoom,
  OfficeSeat,
  OfficeSign,
  OfficeSize,
  OfficeSpriteName,
  OfficeTilePos,
  OfficeTileRect,
} from "@/lib/comm-graph/office/office-types";

const VIEW_ID = "mission-control" as const;
const ROOM_ID = "hall";
const SEAT_ID_NONE = "-";
const FLOOR_INDEX = 0;

export const TIER_BASE_SEATS = 12;
export const TIER_SEAT_GROWTH = 2;
export const AISLE_EVERY = 12;
export const ROWS_PER_TIER = 3;
const CONSOLE_WIDTH_TILES = 2;
const MIN_SIDE_TILES = 2;

const BOARD_ROWS = 4;
const BOARD_COLS = 24;
const LOUNGE_COLS = 18;
const WHITEBOARD_WIDTH_TILES = 2;

const HQ_CHAIR_ROW = 5;
const PODIUM_ROW = 6;
const WALKWAY_ROW = 7;
export const TIERS_ORIGIN_ROW = 8;
const FOOT_ROWS = 2;

// ---- The amphitheatre's civic rooms ----------------------------------- //
//
// The hall is ONE storey for ONE host set, so its four rooms are the hall's:
// a medbay band under the last tier, a gallery block in the side aisle the
// tiers never reach, the front desk that was already standing in the lounge,
// and a records door at the back. THE HALL HAS NO STREET AND NEVER WILL -
// nothing drives into an amphitheatre - so every one of the four names a null
// kerb, and the medbay is marked by a siren light rather than by an ambulance.

/** A row of beds and the walk in front of them. */
const MEDBAY_ROWS = 2;
const MEDBAY_BED_WIDTH_TILES = 2;
/** The two columns every tier leaves clear, by `originColFor`'s own floor. */
const GALLERY_COLS = MIN_SIDE_TILES;

const QUEUE_FACING: OfficeFacing = "down";
const CONSOLE_FACING: OfficeFacing = "up";
const PODIUM_FACING: OfficeFacing = "down";

const QUEUE_LENGTH = 4;
const ROOM_SIGN_WIDTH_TILES = 2;

export interface MissionControlTeamReserve {
  readonly teamId: string;
  readonly seatId: string;
}

export interface MissionControlHostBand {
  readonly col: number;
  readonly row: number;
  readonly sprite: OfficeSpriteName;
}

export interface MissionControlFrozen {
  readonly tierSeatCounts: ReadonlyArray<number>;
  readonly centerCol: number;
  /** Of a team that is not here now as well, which gets its own again. */
  readonly teamReserveSeatIds: ReadonlyArray<MissionControlTeamReserve>;
  /** The most people there have been at once, whom the medbay has beds for. */
  readonly residents: number;
  readonly hostBands: ReadonlyArray<MissionControlHostBand>;
  readonly bandByTile: Readonly<Record<string, OfficeSpriteName>>;
  readonly podByTile: Readonly<Record<string, OfficeSpriteName>>;
}

interface ConsoleSlot {
  readonly index: number;
  readonly tier: number;
  readonly indexInTier: number;
  readonly deskTile: OfficeTilePos;
  readonly chairTile: OfficeTilePos;
  readonly aisleEnd: boolean;
}

interface SlotFill {
  agentId: string | null;
  teamId: string | null;
  hostId: string | null;
  /** Its team's spare console, also while somebody still to come has it. */
  reserveForTeamId: string | null;
}

interface Placement {
  readonly agentId: string | null;
  readonly teamId: string | null;
  readonly hostId: string | null;
  readonly reserveForTeamId: string | null;
}

interface LoungeFixture {
  readonly sprite: OfficeSpriteName;
  readonly col: number;
  readonly row: number;
  readonly widthTiles: number;
  readonly occupiable: boolean;
}

function tileKey(tile: OfficeTilePos): string {
  return `${tile.col},${tile.row}`;
}

function sameTile(left: OfficeTilePos, right: OfficeTilePos): boolean {
  return left.col === right.col && left.row === right.row;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isTeamReserve(value: unknown): value is MissionControlTeamReserve {
  if (value === null || typeof value !== "object") return false;
  if (!("teamId" in value) || !("seatId" in value)) return false;
  return typeof value.teamId === "string" && typeof value.seatId === "string";
}

function isHostBand(value: unknown): value is MissionControlHostBand {
  if (value === null || typeof value !== "object") return false;
  if (!("col" in value) || !("row" in value) || !("sprite" in value)) {
    return false;
  }
  return (
    isFiniteNumber(value.col) &&
    isFiniteNumber(value.row) &&
    typeof value.sprite === "string"
  );
}

function isFrozenPayload(value: {
  readonly tierSeatCounts: unknown;
  readonly centerCol: unknown;
  readonly teamReserveSeatIds: unknown;
  readonly residents: unknown;
  readonly hostBands: unknown;
  readonly bandByTile: unknown;
  readonly podByTile: unknown;
}): boolean {
  if (!Array.isArray(value.tierSeatCounts)) return false;
  if (!value.tierSeatCounts.every(isFiniteNumber)) return false;
  if (!isFiniteNumber(value.centerCol)) return false;
  if (!Array.isArray(value.teamReserveSeatIds)) return false;
  if (!value.teamReserveSeatIds.every(isTeamReserve)) return false;
  if (!isFiniteNumber(value.residents)) return false;
  if (!Array.isArray(value.hostBands)) return false;
  if (!value.hostBands.every(isHostBand)) return false;
  if (!isSpriteRecord(value.bandByTile)) return false;
  return isSpriteRecord(value.podByTile);
}

/**
 * STRUCTURAL, AND THAT IS SAFE ONLY BECAUSE `frozen` NEVER OUTLIVES A BUILD.
 *
 * Every field is required, so adding one to {@link MissionControlFrozen} makes
 * this reject any payload written before it existed - and a rejection here is
 * not a small thing: `frozenOf` returns `null`, `pack` falls to `packFresh`,
 * and every agent in the hall moves to a different console.
 *
 * That is fine today because there is no payload this validator can be handed
 * except one the same build just produced. `office-scene.ts` passes its own
 * in-memory layout as `input.previous` and nothing else ever constructs one:
 * `frozen` is not serialized anywhere (`tierSeatCounts` and
 * `teamReserveSeatIds` appear nowhere outside this directory), and what an
 * office tile persists is its camera and its Auto choice, neither of which
 * carries a packing.
 *
 * So the rule for the next person: the moment a packing starts crossing a
 * version boundary - persisted to a store, sent over the wire - this becomes a
 * migration surface, and a new required field becomes a silent re-pack on
 * upgrade. Accept the older shape and derive the missing field from the
 * packing rather than tightening this.
 */
export function isMissionControlFrozen(
  value: unknown,
): value is MissionControlFrozen {
  if (value === null || typeof value !== "object") return false;
  if (!("tierSeatCounts" in value)) return false;
  if (!("centerCol" in value)) return false;
  if (!("teamReserveSeatIds" in value)) return false;
  if (!("residents" in value)) return false;
  if (!("hostBands" in value)) return false;
  if (!("bandByTile" in value)) return false;
  if (!("podByTile" in value)) return false;
  return isFrozenPayload(value);
}

function isSpriteRecord(
  value: unknown,
): value is Readonly<Record<string, OfficeSpriteName>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function frozenOf(
  layout: OfficeLayout | null,
): MissionControlFrozen | null {
  if (layout === null || layout.view !== VIEW_ID) return null;
  if (!isMissionControlFrozen(layout.frozen)) return null;
  return layout.frozen;
}

export function seatingWidth(seatCount: number): number {
  if (seatCount <= 0) return 0;
  const gaps = Math.floor((seatCount - 1) / AISLE_EVERY);
  return seatCount * CONSOLE_WIDTH_TILES + gaps;
}

export function tierSeatCount(tier: number): number {
  return TIER_BASE_SEATS + TIER_SEAT_GROWTH * tier;
}

function tiersToHold(seats: number): number[] {
  if (seats <= 0) return [];
  const counts: number[] = [];
  let capacity = 0;
  while (capacity < seats) {
    const next = tierSeatCount(counts.length);
    counts.push(next);
    capacity += next;
  }
  return counts;
}

function deskColInTier(indexInTier: number, originCol: number): number {
  const gapsBefore = Math.floor(indexInTier / AISLE_EVERY);
  return originCol + indexInTier * CONSOLE_WIDTH_TILES + gapsBefore;
}

export function originColFor(seatCount: number, centerCol: number): number {
  const width = seatingWidth(seatCount);
  return Math.max(MIN_SIDE_TILES, centerCol - Math.floor(width / 2));
}

function isAisleEnd(indexInTier: number, seatCount: number): boolean {
  if (indexInTier === 0 || indexInTier === seatCount - 1) return true;
  const inGroup = indexInTier % AISLE_EVERY;
  return inGroup === 0 || inGroup === AISLE_EVERY - 1;
}

function consoleSeatId(index: number): string {
  return `${SEAT_ID_NONE}/${FLOOR_INDEX}/${ROOM_ID}/${index}`;
}

function podiumSeatId(): string {
  return `${SEAT_ID_NONE}/${FLOOR_INDEX}/${ROOM_ID}/podium`;
}

function agentsById(
  agents: ReadonlyArray<OfficeAgentInput>,
): ReadonlyMap<string, OfficeAgentInput> {
  return new Map(agents.map((agent) => [agent.id, agent]));
}

function podiumAgentId(
  partition: OfficePopulation,
  byId: ReadonlyMap<string, OfficeAgentInput>,
): string | null {
  let best: OfficeAgentInput | null = null;
  for (const member of partition.members.values()) {
    if (member.agentClass !== "hq") continue;
    const agent = byId.get(member.agentId);
    if (agent === undefined) continue;
    if (best === null || compareByCreation(agent, best) < 0) best = agent;
  }
  return best === null ? null : best.id;
}

/**
 * A team's consoles: whoever is there, the spare one, and then whoever is still
 * to come, so that those keep nobody who is there apart.
 */
function teamPlacements(
  partition: OfficePopulation,
  team: { readonly teamId: string; readonly hostId: string | null },
  memberIds: ReadonlyArray<string>,
): ReadonlyArray<Placement> {
  const placed = (agentId: string): Placement => ({
    ...team,
    agentId,
    reserveForTeamId: null,
  });
  const isShown = (agentId: string) => officeAgentIsShown(partition, agentId);
  return [
    ...memberIds.filter(isShown).map(placed),
    { ...team, agentId: null, reserveForTeamId: team.teamId },
    ...memberIds.filter((agentId) => !isShown(agentId)).map(placed),
  ];
}

function placementsFor(
  partition: OfficePopulation,
  hosts: ReadonlyArray<OfficeHostPopulation>,
  hqId: string | null,
): ReadonlyArray<Placement> {
  const placements: Placement[] = [];
  for (const host of hosts) {
    if (host.hqAgentId !== null && host.hqAgentId !== hqId) {
      placements.push({
        agentId: host.hqAgentId,
        teamId: null,
        hostId: host.hostId,
        reserveForTeamId: null,
      });
    }
    for (const { memberAgentIds, teamId } of host.teams) {
      placements.push(
        ...teamPlacements(
          partition,
          { teamId, hostId: host.hostId },
          memberAgentIds,
        ),
      );
    }
    for (const solo of host.solos) {
      if (solo.agentId === hqId) continue;
      placements.push({
        agentId: solo.agentId,
        teamId: solo.teamId,
        hostId: host.hostId,
        reserveForTeamId: null,
      });
    }
  }
  return placements;
}

function initialCenterCol(tierCounts: ReadonlyArray<number>): number {
  let widest = BOARD_COLS + 1 + LOUNGE_COLS;
  for (const count of tierCounts) {
    widest = Math.max(widest, seatingWidth(count));
  }
  return Math.floor((widest + 2 * MIN_SIDE_TILES) / 2);
}

function colsFor(tierCounts: ReadonlyArray<number>, centerCol: number): number {
  let right = BOARD_COLS + 1 + LOUNGE_COLS + MIN_SIDE_TILES;
  const boardOrigin = Math.max(1, centerCol - Math.floor(BOARD_COLS / 2));
  right = Math.max(right, boardOrigin + BOARD_COLS + 1 + LOUNGE_COLS);
  for (const count of tierCounts) {
    const origin = originColFor(count, centerCol);
    right = Math.max(right, origin + seatingWidth(count) + MIN_SIDE_TILES);
  }
  return Math.max(right + 1, 16);
}

/**
 * The row the medbay's beds stand on: straight under the last tier.
 *
 * `ROWS_PER_TIER` is three and a tier uses two of them, so the row above this
 * one is already the last tier's clear row - the band needs no gap of its own to
 * be walked into.
 */
function medbayRowOf(tierCount: number): number {
  return TIERS_ORIGIN_ROW + tierCount * ROWS_PER_TIER;
}

function rowsFor(tierCount: number): number {
  return medbayRowOf(tierCount) + MEDBAY_ROWS + FOOT_ROWS;
}

function buildSlots(
  tierCounts: ReadonlyArray<number>,
  centerCol: number,
): ReadonlyArray<ConsoleSlot> {
  const slots: ConsoleSlot[] = [];
  let index = 0;
  for (let tier = 0; tier < tierCounts.length; tier += 1) {
    const count = tierCounts[tier];
    const origin = originColFor(count, centerCol);
    const consoleRow = TIERS_ORIGIN_ROW + tier * ROWS_PER_TIER;
    const chairRow = consoleRow + 1;
    for (let i = 0; i < count; i += 1) {
      const col = deskColInTier(i, origin);
      slots.push({
        index,
        tier,
        indexInTier: i,
        deskTile: { col, row: consoleRow },
        chairTile: { col, row: chairRow },
        aisleEnd: isAisleEnd(i, count),
      });
      index += 1;
    }
  }
  return slots;
}

function preferAisleEnd(left: ConsoleSlot, right: ConsoleSlot): ConsoleSlot {
  if (left.aisleEnd && !right.aisleEnd) return left;
  if (right.aisleEnd && !left.aisleEnd) return right;
  return left;
}

function emptyFills(count: number): SlotFill[] {
  const fills: SlotFill[] = [];
  for (let i = 0; i < count; i += 1) {
    fills.push({
      agentId: null,
      teamId: null,
      hostId: null,
      reserveForTeamId: null,
    });
  }
  return fills;
}

function fillRun(
  fills: SlotFill[],
  slots: ReadonlyArray<ConsoleSlot>,
  start: number,
  run: ReadonlyArray<Placement>,
): void {
  const end = start + run.length - 1;
  const left = slots[start];
  const right = slots[end];
  const namedLead = run.find(
    (placement) =>
      placement.agentId !== null &&
      placement.reserveForTeamId === null &&
      placement.agentId === placement.teamId,
  );
  const leadPlacement =
    namedLead === undefined
      ? run.find(
          (placement) =>
            placement.agentId !== null && placement.reserveForTeamId === null,
        )
      : namedLead;
  const others = run.filter((placement) => placement !== leadPlacement);
  const reserveAt = others.findIndex(
    (placement) => placement.reserveForTeamId !== null,
  );
  // Somebody whose team is on another computer sits alone, with none to spare.
  const spare = reserveAt < 0 ? others.length : reserveAt;
  const leadSlot = preferAisleEnd(left, right);
  const leadAtLeft = leadSlot.index === left.index;
  const ordered: Placement[] = [];
  if (leadAtLeft) {
    if (leadPlacement !== undefined) ordered.push(leadPlacement);
    ordered.push(...others);
  } else {
    ordered.push(
      ...others.slice(spare + 1),
      ...others.slice(spare, spare + 1),
      ...others.slice(0, spare),
    );
    if (leadPlacement !== undefined) ordered.push(leadPlacement);
  }
  for (let offset = 0; offset < ordered.length; offset += 1) {
    const placement = ordered[offset];
    fills[start + offset] = {
      agentId: placement.agentId,
      teamId: placement.teamId,
      hostId: placement.hostId,
      reserveForTeamId: placement.reserveForTeamId,
    };
  }
}

function rangeIsFree(
  used: ReadonlyArray<boolean>,
  start: number,
  length: number,
): boolean {
  if (start < 0 || start + length > used.length) return false;
  for (let i = 0; i < length; i += 1) {
    if (used[start + i]) return false;
  }
  return true;
}

function slotIsRightAisle(
  slots: ReadonlyArray<ConsoleSlot>,
  index: number,
): boolean {
  const slot = slots[index];
  const inGroup = slot.indexInTier % AISLE_EVERY;
  if (inGroup === AISLE_EVERY - 1) return true;
  if (index === slots.length - 1) return true;
  return slots[index + 1].tier !== slot.tier;
}

function firstAisleAlignedStart(
  slots: ReadonlyArray<ConsoleSlot>,
  used: ReadonlyArray<boolean>,
  length: number,
): number {
  for (let i = 0; i < slots.length; i += 1) {
    if (!slots[i].aisleEnd) continue;
    if (slotIsRightAisle(slots, i)) {
      if (rangeIsFree(used, i - length + 1, length)) return i - length + 1;
    } else if (rangeIsFree(used, i, length)) {
      return i;
    }
  }
  return -1;
}

function markUsed(used: boolean[], start: number, length: number): void {
  for (let i = 0; i < length; i += 1) used[start + i] = true;
}

function firstUnused(used: ReadonlyArray<boolean>): number {
  for (let i = 0; i < used.length; i += 1) {
    if (!used[i]) return i;
  }
  return -1;
}

function fillPacked(
  fills: SlotFill[],
  slots: ReadonlyArray<ConsoleSlot>,
  placements: ReadonlyArray<Placement>,
): boolean {
  const used: boolean[] = [];
  for (let i = 0; i < fills.length; i += 1) used.push(false);

  let index = 0;
  const singles: Placement[] = [];
  while (index < placements.length) {
    const current = placements[index];
    if (current.teamId !== null && current.reserveForTeamId === null) {
      const teamId = current.teamId;
      const run: Placement[] = [];
      while (index < placements.length && placements[index].teamId === teamId) {
        run.push(placements[index]);
        index += 1;
      }
      const start = firstAisleAlignedStart(slots, used, run.length);
      if (start < 0) return false;
      fillRun(fills, slots, start, run);
      markUsed(used, start, run.length);
      continue;
    }
    singles.push(current);
    index += 1;
  }
  for (const placement of singles) {
    const free = firstUnused(used);
    if (free < 0) return false;
    fills[free] = {
      agentId: placement.agentId,
      teamId: placement.teamId,
      hostId: placement.hostId,
      reserveForTeamId: placement.reserveForTeamId,
    };
    used[free] = true;
  }
  return true;
}

function appendTiersUntil(counts: number[], needed: number): void {
  let capacity = 0;
  for (const count of counts) capacity += count;
  while (capacity < needed) {
    const next = tierSeatCount(counts.length);
    counts.push(next);
    capacity += next;
  }
}

function hostOfAgent(input: OfficePlanInput, agentId: string): string | null {
  return input.partition.members.get(agentId)?.hostId ?? null;
}

function teamOfAgent(input: OfficePlanInput, agentId: string): string | null {
  return input.partition.members.get(agentId)?.teamId ?? null;
}

interface Packing {
  readonly tierCounts: ReadonlyArray<number>;
  readonly centerCol: number;
  readonly cols: number;
  readonly rows: number;
  readonly slots: ReadonlyArray<ConsoleSlot>;
  readonly fills: ReadonlyArray<SlotFill>;
  readonly hqId: string | null;
  readonly podiumCol: number;
  readonly boardOriginCol: number;
  readonly loungeOriginCol: number;
  readonly teamReserves: ReadonlyArray<MissionControlTeamReserve>;
  readonly residents: number;
}

interface Tiers {
  readonly tierCounts: ReadonlyArray<number>;
  readonly centerCol: number;
  readonly slots: ReadonlyArray<ConsoleSlot>;
  readonly fills: ReadonlyArray<SlotFill>;
}

/** The tiers that a new hall seats these people in, for no fewer consoles. */
function tiersFor(
  placements: ReadonlyArray<Placement>,
  consoles: number,
): Tiers {
  const tierCounts = tiersToHold(Math.max(placements.length, consoles));
  let centerCol = initialCenterCol(tierCounts);
  let slots = buildSlots(tierCounts, centerCol);
  let fills = emptyFills(slots.length);
  let seated = fillPacked(fills, slots, placements);
  while (!seated && tierCounts.length < 64) {
    appendTiersUntil(tierCounts, slots.length + 1);
    centerCol = initialCenterCol(tierCounts);
    slots = buildSlots(tierCounts, centerCol);
    fills = emptyFills(slots.length);
    seated = fillPacked(fills, slots, placements);
  }
  return { tierCounts, centerCol, slots, fills };
}

/** What a hall opened now for these people has. The podium is not a console. */
function consoleNeeds(
  partition: OfficePopulation,
  hosts: ReadonlyArray<OfficeHostPopulation>,
  hqId: string | null,
): OfficeDeskNeeds {
  const { fills, slots } = tiersFor(placementsFor(partition, hosts, hqId), 0);
  const withSpare = new Set(
    slots
      .filter((slot) => fills[slot.index].agentId === null)
      .map((slot) => slot.tier),
  );
  return new Map([[null, { desks: slots.length, spareRows: withSpare.size }]]);
}

/** How many consoles the hall has to have. */
function consolesToHave(
  partition: OfficePopulation,
  hqId: string | null,
): number {
  const toHave = desksToHave(partition, (hosts) =>
    consoleNeeds(partition, hosts, hqId),
  );
  return toHave.get(null) ?? 0;
}

function packFresh(
  input: OfficePlanInput,
  draft: MissionControlFrozen | null,
): Packing {
  const { agents, partition } = input;
  const hqId = podiumAgentId(partition, agentsById(agents));
  const drafted = draft?.tierSeatCounts ?? [];
  const tiers = tiersFor(
    placementsFor(partition, partition.hosts, hqId),
    drafted.reduce((sum, count) => sum + count, 0),
  );
  const { centerCol, tierCounts } = tiers;
  return finishPacking({
    ...tiers,
    cols: colsFor(tierCounts, centerCol),
    rows: rowsFor(tierCounts.length),
    hqId,
    residents: Math.max(agents.length, draft?.residents ?? 0),
  });
}

function consoleIndexFromSeatId(seatId: string): number | null {
  const prefix = `${SEAT_ID_NONE}/${FLOOR_INDEX}/${ROOM_ID}/`;
  if (!seatId.startsWith(prefix)) return null;
  const raw = seatId.slice(prefix.length);
  if (raw === "podium") return null;
  const index = Number.parseInt(raw, 10);
  if (!Number.isFinite(index) || index < 0) return null;
  return index;
}

/** Everybody the last plan's consoles leave standing. */
function collectArrivals(
  input: OfficePlanInput,
  takenAgents: ReadonlySet<string>,
): ReadonlyArray<OfficeAgentInput> {
  return input.agents.filter((agent) => !takenAgents.has(agent.id));
}

/** Whether a team is there, and not only an agent who once led it. */
function isTeamHere(partition: OfficePopulation, teamId: string): boolean {
  return partition.teamOf(teamId)?.teamId === teamId;
}

/**
 * Whose next member each console is kept free for: the first of the teams here
 * that has it on record. A team's own is before the one of a team that was away,
 * so what was set aside in the meantime stays set aside.
 */
function reserveOwners(
  reserves: ReadonlyArray<MissionControlTeamReserve>,
  partition: OfficePopulation,
): ReadonlyMap<string, string> {
  const owners = new Map<string, string>();
  for (const { teamId, seatId } of reserves) {
    if (owners.has(seatId) || !isTeamHere(partition, teamId)) continue;
    owners.set(seatId, teamId);
  }
  return owners;
}

/** Whether a console is kept free for a team that the agent is not in. */
function isAnothers(
  owners: ReadonlyMap<string, string>,
  [seatId, agentId]: OfficeSeatClaim,
  { partition }: OfficeFacts,
): boolean {
  const owner = owners.get(seatId);
  return owner !== undefined && owner !== officeGroupOf(partition, agentId);
}

/** The consoles as they are being given out, and who has one or the podium. */
interface Pinning {
  readonly input: OfficePlanInput;
  readonly fills: SlotFill[];
  readonly taken: Set<string>;
}

/**
 * Gives each of the consoles to its agent, unless somebody has it, or it is
 * kept free for a team that the agent is not in and the agent is not at it
 * already.
 *
 * Whoever has the podium gets no console, and whoever just lost it had none, so
 * that agent is left standing for the arrivals' pass.
 *
 * Answers the ones that are kept free for a team, each with what else its agent
 * could have had: whether the team has any use for them, only the rest can say.
 */
function pinConsoles(
  { fills, input, taken }: Pinning,
  pins: Iterable<OfficeSeatClaim>,
  owners: ReadonlyMap<string, string>,
): ReadonlyArray<OfficeSeatClaim> {
  const keptFree: OfficeSeatClaim[] = [];
  const waiting = new Set<string>();
  for (const pin of pins) {
    const [seatId, agentId] = pin;
    const index = consoleIndexFromSeatId(seatId);
    if (index === null || index >= fills.length) continue;
    if (taken.has(agentId) || fills[index].agentId !== null) continue;
    const member = input.partition.members.get(agentId);
    if (member === undefined) continue;
    const { hostId, teamId } = member;
    const stays =
      input.placesHad.get(seatId)?.at(0) === agentId &&
      input.occupancy.get(seatId) === agentId;
    if (waiting.has(agentId) || (isAnothers(owners, pin, input) && !stays)) {
      keptFree.push(pin);
      waiting.add(agentId);
      continue;
    }
    fills[index] = { agentId, teamId, hostId, reserveForTeamId: null };
    taken.add(agentId);
  }
  return keptFree;
}

/** Keeps free the console each team that is here has beside it for its next member. */
function restoreTeamReserves(
  owners: ReadonlyMap<string, string>,
  partition: OfficePopulation,
  fills: SlotFill[],
): Map<string, number> {
  const reserveByTeam = new Map<string, number>();
  for (const [seatId, teamId] of owners) {
    const index = consoleIndexFromSeatId(seatId);
    if (index === null || index >= fills.length) continue;
    reserveByTeam.set(teamId, index);
    const { agentId } = fills[index];
    if (agentId === null) {
      fills[index].teamId = teamId;
      fills[index].hostId = partition.teamOf(teamId)?.hostId ?? null;
    }
    if (agentId === null || !officeAgentIsShown(partition, agentId)) {
      fills[index].reserveForTeamId = teamId;
    }
  }
  return reserveByTeam;
}

function firstOpenFill(fills: ReadonlyArray<SlotFill>, start: number): number {
  for (let i = start; i < fills.length; i += 1) {
    if (fills[i].agentId === null && fills[i].reserveForTeamId === null) {
      return i;
    }
  }
  return -1;
}

function lastTierStartIndex(slots: ReadonlyArray<ConsoleSlot>): number {
  if (slots.length === 0) return 0;
  const last = slots[slots.length - 1];
  return last.index - last.indexInTier;
}

function extendFillsTo(fills: SlotFill[], count: number): void {
  while (fills.length < count) {
    fills.push({
      agentId: null,
      teamId: null,
      hostId: null,
      reserveForTeamId: null,
    });
  }
}

function reserveIndexFor(
  fills: ReadonlyArray<SlotFill>,
  reserveByTeam: ReadonlyMap<string, number>,
  teamId: string | null,
): number {
  if (teamId === null) return -1;
  const reserved = reserveByTeam.get(teamId);
  if (reserved === undefined) return -1;
  if (reserved < 0 || reserved >= fills.length) return -1;
  if (fills[reserved].agentId !== null) return -1;
  return reserved;
}

function growOpenIndex(request: {
  fills: SlotFill[];
  slots: ConsoleSlot[];
  counts: number[];
  readonly centerCol: number;
  readonly reserveByTeam: ReadonlyMap<string, number>;
  readonly teamId: string | null;
}): number {
  const { fills, slots, counts, centerCol, reserveByTeam, teamId } = request;
  let index = reserveIndexFor(fills, reserveByTeam, teamId);
  if (index >= 0) return index;
  index = firstOpenFill(fills, lastTierStartIndex(slots));
  if (index >= 0) return index;
  const previousLength = fills.length;
  growSlots({ fills, slots, counts, centerCol }, slots.length + 1);
  return firstOpenFill(fills, previousLength);
}

function fillOccupied(fills: ReadonlyArray<SlotFill>): boolean[] {
  const used: boolean[] = [];
  for (const fill of fills) {
    used.push(fill.agentId !== null || fill.reserveForTeamId !== null);
  }
  return used;
}

/** Appends tiers until the hall has `needed` consoles. */
function growSlots(
  request: {
    fills: SlotFill[];
    slots: ConsoleSlot[];
    counts: number[];
    readonly centerCol: number;
  },
  needed: number,
): void {
  if (request.slots.length >= needed) return;
  appendTiersUntil(request.counts, needed);
  const grown = buildSlots(request.counts, request.centerCol);
  request.slots.length = 0;
  for (const slot of grown) request.slots.push(slot);
  extendFillsTo(request.fills, request.slots.length);
}

function seatOneArrival(request: {
  readonly input: OfficePlanInput;
  readonly agent: OfficeAgentInput;
  readonly teamId: string | null;
  fills: SlotFill[];
  slots: ConsoleSlot[];
  counts: number[];
  readonly centerCol: number;
  readonly takenAgents: Set<string>;
  readonly reserveByTeam: Map<string, number>;
}): void {
  const { agent, teamId, fills, takenAgents, reserveByTeam } = request;
  const index = growOpenIndex({
    fills,
    slots: request.slots,
    counts: request.counts,
    centerCol: request.centerCol,
    reserveByTeam,
    teamId,
  });
  if (index < 0) return;
  const { partition } = request.input;
  fills[index] = {
    agentId: agent.id,
    teamId: teamId ?? partition.members.get(agent.id)?.teamId ?? null,
    hostId: hostOfAgent(request.input, agent.id),
    reserveForTeamId: officeAgentIsShown(partition, agent.id)
      ? null
      : fills[index].reserveForTeamId,
  };
  takenAgents.add(agent.id);
  if (teamId !== null && reserveByTeam.get(teamId) === index) {
    reserveByTeam.delete(teamId);
  }
}

function membersInTeamOrder(
  input: OfficePlanInput,
  teamId: string,
  members: ReadonlyArray<OfficeAgentInput>,
): ReadonlyArray<OfficeAgentInput> {
  const remaining = new Map(members.map((agent) => [agent.id, agent] as const));
  const ordered: OfficeAgentInput[] = [];
  const team = input.partition.teamOf(teamId);
  const roster =
    team === null ? members.map((agent) => agent.id) : team.memberAgentIds;
  for (const id of roster) {
    const agent = remaining.get(id);
    if (agent === undefined) continue;
    ordered.push(agent);
    remaining.delete(id);
  }
  for (const leftover of remaining.values()) ordered.push(leftover);
  return ordered;
}

function placeNewTeamRun(request: {
  readonly input: OfficePlanInput;
  readonly teamId: string;
  readonly members: ReadonlyArray<OfficeAgentInput>;
  fills: SlotFill[];
  slots: ConsoleSlot[];
  counts: number[];
  readonly centerCol: number;
  readonly takenAgents: Set<string>;
  readonly reserveByTeam: Map<string, number>;
}): void {
  const members = membersInTeamOrder(
    request.input,
    request.teamId,
    request.members,
  );
  const { teamId, fills, slots, takenAgents, reserveByTeam } = request;
  const hostId = hostOfAgent(request.input, teamId);
  const length = members.length + 1;
  let start = firstAisleAlignedStart(slots, fillOccupied(fills), length);
  while (start < 0 && request.counts.length < 64) {
    growSlots(
      { fills, slots, counts: request.counts, centerCol: request.centerCol },
      slots.length + 1,
    );
    start = firstAisleAlignedStart(slots, fillOccupied(fills), length);
  }
  if (start < 0) return;
  const run = teamPlacements(
    request.input.partition,
    { teamId, hostId },
    members.map((agent) => agent.id),
  );
  fillRun(fills, slots, start, run);
  for (const agent of members) takenAgents.add(agent.id);
  for (let i = start; i < start + length; i += 1) {
    if (fills[i].reserveForTeamId === teamId) {
      reserveByTeam.set(teamId, i);
      break;
    }
  }
}

function seatArrivals(request: {
  readonly input: OfficePlanInput;
  readonly arrivals: ReadonlyArray<OfficeAgentInput>;
  readonly established: ReadonlySet<string>;
  fills: SlotFill[];
  slots: ConsoleSlot[];
  counts: number[];
  readonly centerCol: number;
  readonly takenAgents: Set<string>;
  readonly reserveByTeam: Map<string, number>;
}): void {
  const { input, arrivals, established, takenAgents, reserveByTeam } = request;
  const newTeams = new Map<string, OfficeAgentInput[]>();
  const joiners: OfficeAgentInput[] = [];
  const solos: OfficeAgentInput[] = [];
  for (const agent of arrivals) {
    if (takenAgents.has(agent.id)) continue;
    const member = input.partition.members.get(agent.id);
    const teamId = member?.agentClass === "team" ? member.teamId : null;
    if (teamId === null) {
      solos.push(agent);
      continue;
    }
    if (established.has(teamId) || reserveByTeam.has(teamId)) {
      joiners.push(agent);
      continue;
    }
    const group = newTeams.get(teamId) ?? [];
    group.push(agent);
    newTeams.set(teamId, group);
  }
  for (const agent of joiners) {
    const member = input.partition.members.get(agent.id);
    seatOneArrival({
      input,
      agent,
      teamId: member?.agentClass === "team" ? member.teamId : null,
      fills: request.fills,
      slots: request.slots,
      counts: request.counts,
      centerCol: request.centerCol,
      takenAgents,
      reserveByTeam,
    });
  }
  for (const [teamId, members] of newTeams) {
    placeNewTeamRun({
      input,
      teamId,
      members,
      fills: request.fills,
      slots: request.slots,
      counts: request.counts,
      centerCol: request.centerCol,
      takenAgents,
      reserveByTeam,
    });
  }
  for (const agent of solos) {
    seatOneArrival({
      input,
      agent,
      teamId: null,
      fills: request.fills,
      slots: request.slots,
      counts: request.counts,
      centerCol: request.centerCol,
      takenAgents,
      reserveByTeam,
    });
  }
}

/** The teams that somebody who has a console is in. */
function establishedTeamIds(
  input: OfficePlanInput,
  seated: ReadonlySet<string>,
): Set<string> {
  const known = new Set<string>();
  for (const agentId of seated) {
    const teamId = teamOfAgent(input, agentId);
    if (teamId !== null) known.add(teamId);
  }
  return known;
}

function ensureTeamReserves(request: {
  readonly input: OfficePlanInput;
  readonly established: ReadonlySet<string>;
  fills: SlotFill[];
  slots: ConsoleSlot[];
  counts: number[];
  readonly centerCol: number;
  readonly reserveByTeam: Map<string, number>;
}): void {
  const { input, established, fills, reserveByTeam } = request;
  for (const host of input.partition.hosts) {
    for (const team of host.teams) {
      if (established.has(team.teamId)) continue;
      if (reserveByTeam.has(team.teamId)) continue;
      const index = growOpenIndex({
        fills,
        slots: request.slots,
        counts: request.counts,
        centerCol: request.centerCol,
        reserveByTeam,
        teamId: null,
      });
      if (index < 0) continue;
      fills[index] = {
        agentId: null,
        teamId: team.teamId,
        hostId: host.hostId,
        reserveForTeamId: team.teamId,
      };
      reserveByTeam.set(team.teamId, index);
    }
  }
}

function packFromPrevious(
  input: OfficePlanInput,
  previous: MissionControlFrozen,
): Packing {
  const hqId = podiumAgentId(input.partition, agentsById(input.agents));
  const counts = [...previous.tierSeatCounts];
  const centerCol = previous.centerCol;

  const slots = [...buildSlots(counts, centerCol)];
  const fills = emptyFills(slots.length);
  const takenAgents = new Set(hqId === null ? [] : [hqId]);
  const pinning: Pinning = { input, fills, taken: takenAgents };
  // A team that is back at none of its consoles is seated as a new one, and has
  // none kept free.
  const ownersNow = (): ReadonlyMap<string, string> => {
    const known = establishedTeamIds(input, takenAgents);
    return reserveOwners(
      previous.teamReserveSeatIds.filter(({ teamId }) => known.has(teamId)),
      input.partition,
    );
  };
  const keptFree = pinConsoles(
    pinning,
    [
      ...officeSeatClaims(input),
      ...Array.from(
        input.previous?.desks.values() ?? [],
        ({ agentId, seatId }): OfficeSeatClaim => [seatId, agentId],
      ),
    ],
    reserveOwners(previous.teamReserveSeatIds, input.partition),
  );
  const owners = ownersNow();
  for (const pin of keptFree) pinConsoles(pinning, [pin], owners);
  const arrivals = collectArrivals(input, takenAgents);
  const established = establishedTeamIds(input, takenAgents);
  const reserveByTeam = restoreTeamReserves(
    ownersNow(),
    input.partition,
    fills,
  );
  seatArrivals({
    input,
    arrivals,
    established,
    fills,
    slots,
    counts,
    centerCol,
    takenAgents,
    reserveByTeam,
  });
  ensureTeamReserves({
    input,
    established,
    fills,
    slots,
    counts,
    centerCol,
    reserveByTeam,
  });
  growSlots(
    { fills, slots, counts, centerCol },
    consolesToHave(input.partition, hqId),
  );

  const packing = finishPacking({
    tierCounts: counts,
    centerCol,
    cols: colsFor(counts, centerCol),
    rows: rowsFor(counts.length),
    slots,
    fills,
    hqId,
    residents: Math.max(previous.residents, input.agents.length),
  });
  return {
    ...packing,
    teamReserves: withPreviousReserves(packing.teamReserves, previous),
  };
}

/**
 * A team's reserve stays on record while somebody has it or the team is away,
 * because wherever they are not there it is the team's again.
 */
function withPreviousReserves(
  current: ReadonlyArray<MissionControlTeamReserve>,
  previous: MissionControlFrozen,
): ReadonlyArray<MissionControlTeamReserve> {
  const known = new Set(current.map((entry) => entry.teamId));
  return [
    ...current,
    ...previous.teamReserveSeatIds.filter(({ teamId }) => !known.has(teamId)),
  ];
}

function finishPacking(request: {
  readonly tierCounts: ReadonlyArray<number>;
  readonly centerCol: number;
  readonly cols: number;
  readonly rows: number;
  readonly slots: ReadonlyArray<ConsoleSlot>;
  readonly fills: ReadonlyArray<SlotFill>;
  readonly hqId: string | null;
  readonly residents: number;
}): Packing {
  const boardOriginCol = Math.max(
    1,
    request.centerCol - Math.floor(BOARD_COLS / 2),
  );
  const loungeOriginCol = boardOriginCol + BOARD_COLS + 1;
  const podiumCol = Math.max(1, request.centerCol - 1);
  const teamReserves: MissionControlTeamReserve[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < request.fills.length; i += 1) {
    const fill = request.fills[i];
    if (fill.reserveForTeamId === null) continue;
    if (seen.has(fill.reserveForTeamId)) continue;
    seen.add(fill.reserveForTeamId);
    teamReserves.push({
      teamId: fill.reserveForTeamId,
      seatId: consoleSeatId(i),
    });
  }
  return {
    tierCounts: request.tierCounts,
    centerCol: request.centerCol,
    cols: request.cols,
    rows: request.rows,
    slots: request.slots,
    fills: request.fills,
    hqId: request.hqId,
    podiumCol,
    boardOriginCol,
    loungeOriginCol,
    teamReserves,
    residents: request.residents,
  };
}

function pack(input: OfficePlanInput): Packing {
  const previous = frozenOf(input.previous);
  if (previous !== null) return packFromPrevious(input, previous);
  return packFresh(input, frozenOf(input.draft));
}

function inBounds(cols: number, rows: number, tile: OfficeTilePos): boolean {
  return tile.col >= 0 && tile.row >= 0 && tile.col < cols && tile.row < rows;
}

function blankWalkable(cols: number, rows: number): boolean[][] {
  const grid: boolean[][] = [];
  for (let row = 0; row < rows; row += 1) {
    const line: boolean[] = [];
    for (let col = 0; col < cols; col += 1) line.push(true);
    grid.push(line);
  }
  return grid;
}

function blockTile(
  walkable: boolean[][],
  cols: number,
  rows: number,
  tile: OfficeTilePos,
): void {
  if (!inBounds(cols, rows, tile)) return;
  walkable[tile.row][tile.col] = false;
}

function loungeFixtures(loungeOriginCol: number): ReadonlyArray<LoungeFixture> {
  const c = loungeOriginCol;
  return [
    {
      sprite: "reception",
      col: c + 3,
      row: 1,
      widthTiles: 2,
      occupiable: false,
    },
    {
      sprite: "coffee-machine",
      col: c + 10,
      row: 2,
      widthTiles: 1,
      occupiable: false,
    },
    {
      sprite: "water-cooler",
      col: c + 12,
      row: 2,
      widthTiles: 1,
      occupiable: false,
    },
    { sprite: "plant", col: c + 14, row: 2, widthTiles: 1, occupiable: false },
    {
      sprite: "cafe-table",
      col: c + 1,
      row: 3,
      widthTiles: 2,
      occupiable: false,
    },
    {
      sprite: "cafe-table",
      col: c + 5,
      row: 3,
      widthTiles: 2,
      occupiable: false,
    },
    { sprite: "bin", col: c + 16, row: 3, widthTiles: 1, occupiable: false },
    { sprite: "sofa", col: c + 1, row: 5, widthTiles: 2, occupiable: false },
    { sprite: "armchair", col: c + 5, row: 5, widthTiles: 1, occupiable: true },
    {
      sprite: "bookcase",
      col: c + 7,
      row: 5,
      widthTiles: 1,
      occupiable: false,
    },
    {
      sprite: "sleep-bag",
      col: c + 10,
      row: 5,
      widthTiles: 1,
      occupiable: true,
    },
    {
      sprite: "sleep-bag",
      col: c + 12,
      row: 5,
      widthTiles: 1,
      occupiable: true,
    },
    {
      sprite: "pingpong-table",
      col: c + 8,
      row: 6,
      widthTiles: 2,
      occupiable: false,
    },
    {
      sprite: "treadmill",
      col: c + 12,
      row: 6,
      widthTiles: 1,
      occupiable: true,
    },
  ];
}

function blockFixture(
  walkable: boolean[][],
  cols: number,
  rows: number,
  fixture: LoungeFixture,
): void {
  if (fixture.occupiable) return;
  for (let offset = 0; offset < fixture.widthTiles; offset += 1) {
    blockTile(walkable, cols, rows, {
      col: fixture.col + offset,
      row: fixture.row,
    });
  }
}

function buildWalkable(packing: Packing): boolean[][] {
  const { cols, rows } = packing;
  const walkable = blankWalkable(cols, rows);
  for (
    let col = packing.boardOriginCol;
    col < packing.boardOriginCol + BOARD_COLS;
    col += 1
  ) {
    for (let row = 0; row < BOARD_ROWS; row += 1) {
      blockTile(walkable, cols, rows, { col, row });
    }
  }
  blockTile(walkable, cols, rows, {
    col: packing.podiumCol,
    row: PODIUM_ROW,
  });
  blockTile(walkable, cols, rows, {
    col: packing.podiumCol + 1,
    row: PODIUM_ROW,
  });
  blockTile(walkable, cols, rows, {
    col: packing.podiumCol,
    row: HQ_CHAIR_ROW,
  });
  for (const slot of packing.slots) {
    blockTile(walkable, cols, rows, slot.deskTile);
    blockTile(walkable, cols, rows, {
      col: slot.deskTile.col + 1,
      row: slot.deskTile.row,
    });
    blockTile(walkable, cols, rows, slot.chairTile);
  }
  for (const fixture of loungeFixtures(packing.loungeOriginCol)) {
    blockFixture(walkable, cols, rows, fixture);
  }
  const spine = packing.loungeOriginCol;
  for (let row = 0; row <= WALKWAY_ROW; row += 1) {
    if (inBounds(cols, rows, { col: spine, row })) {
      walkable[row][spine] = true;
    }
  }
  return walkable;
}

interface SpotSink {
  readonly spots: OfficeErrandSpot[];
  readonly used: Set<string>;
  readonly walkable: boolean[][];
  readonly cols: number;
  readonly rows: number;
}

interface SpotSpec {
  readonly kind: OfficeErrandSpot["kind"];
  readonly tile: OfficeTilePos;
  readonly facing: OfficeFacing;
  readonly fixtureId: string;
  readonly actionTile: OfficeTilePos | null;
}

function addSpot(sink: SpotSink, spec: SpotSpec): void {
  if (!inBounds(sink.cols, sink.rows, spec.tile)) return;
  if (!sink.walkable[spec.tile.row][spec.tile.col]) return;
  const key = tileKey(spec.tile);
  if (sink.used.has(key)) return;
  sink.used.add(key);
  sink.spots.push({
    kind: spec.kind,
    tile: spec.tile,
    facing: spec.facing,
    audience: { kind: "floor" },
    fixtureId: spec.fixtureId,
    approachTile: spec.tile,
    // The hall's beds and gallery seats carry no errand; see `seatId`.
    seatId: null,
    actionTile: spec.actionTile,
    floorIndex: FLOOR_INDEX,
  });
}

function loungeSpotSpecs(loungeOriginCol: number): ReadonlyArray<SpotSpec> {
  const c = loungeOriginCol;
  return [
    {
      kind: "coffee",
      tile: { col: c + 10, row: 3 },
      facing: "up",
      fixtureId: "lounge/coffee",
      actionTile: { col: c + 10, row: 2 },
    },
    {
      kind: "cooler",
      tile: { col: c + 11, row: 2 },
      facing: "right",
      fixtureId: "lounge/cooler",
      actionTile: { col: c + 12, row: 2 },
    },
    {
      kind: "cooler",
      tile: { col: c + 13, row: 2 },
      facing: "left",
      fixtureId: "lounge/cooler",
      actionTile: { col: c + 12, row: 2 },
    },
    {
      kind: "water-plant",
      tile: { col: c + 14, row: 3 },
      facing: "up",
      fixtureId: "lounge/plant",
      actionTile: { col: c + 14, row: 2 },
    },
    {
      kind: "cafe",
      tile: { col: c + 1, row: 4 },
      facing: "up",
      fixtureId: "lounge/cafe/0",
      actionTile: { col: c + 1, row: 3 },
    },
    {
      kind: "cafe",
      tile: { col: c + 2, row: 4 },
      facing: "up",
      fixtureId: "lounge/cafe/0",
      actionTile: { col: c + 1, row: 3 },
    },
    {
      kind: "cafe",
      tile: { col: c + 5, row: 4 },
      facing: "up",
      fixtureId: "lounge/cafe/1",
      actionTile: { col: c + 5, row: 3 },
    },
    {
      kind: "cafe",
      tile: { col: c + 6, row: 4 },
      facing: "up",
      fixtureId: "lounge/cafe/1",
      actionTile: { col: c + 5, row: 3 },
    },
    {
      kind: "bin",
      tile: { col: c + 16, row: 4 },
      facing: "up",
      fixtureId: "lounge/bin",
      actionTile: { col: c + 16, row: 3 },
    },
    {
      kind: "sofa",
      tile: { col: c + 1, row: 6 },
      facing: "up",
      fixtureId: "lounge/sofa",
      actionTile: { col: c + 1, row: 5 },
    },
    {
      kind: "sofa",
      tile: { col: c + 2, row: 6 },
      facing: "up",
      fixtureId: "lounge/sofa",
      actionTile: { col: c + 1, row: 5 },
    },
    {
      kind: "read",
      tile: { col: c + 5, row: 5 },
      facing: "down",
      fixtureId: "lounge/read",
      actionTile: { col: c + 7, row: 5 },
    },
    {
      kind: "nap",
      tile: { col: c + 10, row: 5 },
      facing: "down",
      fixtureId: "lounge/nap/0",
      actionTile: null,
    },
    {
      kind: "nap",
      tile: { col: c + 12, row: 5 },
      facing: "down",
      fixtureId: "lounge/nap/1",
      actionTile: null,
    },
    {
      kind: "pingpong",
      tile: { col: c + 7, row: 6 },
      facing: "right",
      fixtureId: "lounge/pingpong",
      actionTile: { col: c + 8, row: 6 },
    },
    {
      kind: "pingpong",
      tile: { col: c + 10, row: 6 },
      facing: "left",
      fixtureId: "lounge/pingpong",
      actionTile: { col: c + 8, row: 6 },
    },
    {
      kind: "treadmill",
      tile: { col: c + 12, row: 6 },
      facing: "up",
      fixtureId: "lounge/treadmill",
      actionTile: null,
    },
  ];
}

function buildSpots(
  packing: Packing,
  walkable: boolean[][],
  reserved: ReadonlySet<string>,
): ReadonlyArray<OfficeErrandSpot> {
  const spots: OfficeErrandSpot[] = [];
  const sink: SpotSink = {
    spots,
    used: new Set(reserved),
    walkable,
    cols: packing.cols,
    rows: packing.rows,
  };
  for (const spec of loungeSpotSpecs(packing.loungeOriginCol)) {
    addSpot(sink, spec);
  }
  for (
    let col = packing.boardOriginCol;
    col < packing.boardOriginCol + BOARD_COLS;
    col += 4
  ) {
    addSpot(sink, {
      kind: "whiteboard",
      tile: { col, row: BOARD_ROWS },
      facing: "up",
      fixtureId: `board/whiteboard/${col}`,
      actionTile: { col, row: BOARD_ROWS - 1 },
    });
  }
  return spots;
}

function buildProps(packing: Packing): ReadonlyArray<OfficeProp> {
  const props: OfficeProp[] = [];
  for (let row = 0; row < BOARD_ROWS; row += 1) {
    for (
      let col = packing.boardOriginCol;
      col < packing.boardOriginCol + BOARD_COLS;
      col += WHITEBOARD_WIDTH_TILES
    ) {
      props.push({ sprite: { name: "whiteboard" }, tile: { col, row } });
    }
  }
  for (const fixture of loungeFixtures(packing.loungeOriginCol)) {
    props.push({
      sprite: { name: fixture.sprite },
      tile: { col: fixture.col, row: fixture.row },
    });
  }
  return props;
}

function corridorTilesOf(
  packing: Packing,
  walkable: boolean[][],
  reserved: ReadonlySet<string>,
): ReadonlyArray<OfficeTilePos> {
  const tiles: OfficeTilePos[] = [];
  for (let tier = 0; tier < packing.tierCounts.length; tier += 1) {
    const aisleRow = TIERS_ORIGIN_ROW + tier * ROWS_PER_TIER + 2;
    for (let col = 1; col < packing.cols - 1; col += 1) {
      if (!walkable[aisleRow][col]) continue;
      const tile: OfficeTilePos = { col, row: aisleRow };
      if (reserved.has(tileKey(tile))) continue;
      tiles.push(tile);
    }
  }
  for (let col = 1; col < packing.cols - 1; col += 1) {
    if (!walkable[WALKWAY_ROW][col]) continue;
    const tile: OfficeTilePos = { col, row: WALKWAY_ROW };
    if (reserved.has(tileKey(tile))) continue;
    tiles.push(tile);
  }
  return tiles;
}

function queueTiles(request: {
  readonly packing: Packing;
  readonly walkable: boolean[][];
  readonly reception: OfficeTilePos;
  readonly door: OfficeTilePos;
  readonly lobby: OfficeTilePos;
}): ReadonlyArray<OfficeTilePos> {
  const { packing, walkable, reception, door, lobby } = request;
  const candidates: OfficeTilePos[] = [
    { col: reception.col, row: reception.row + 1 },
    { col: reception.col + 1, row: reception.row + 1 },
    { col: reception.col + 2, row: reception.row },
    { col: reception.col + 2, row: reception.row + 1 },
    { col: reception.col - 1, row: reception.row },
    { col: reception.col - 1, row: reception.row + 1 },
    { col: reception.col, row: reception.row + 2 },
    { col: reception.col + 1, row: reception.row + 2 },
  ];
  const tiles: OfficeTilePos[] = [];
  for (const tile of candidates) {
    if (tiles.length >= QUEUE_LENGTH) break;
    if (!inBounds(packing.cols, packing.rows, tile)) continue;
    if (!walkable[tile.row][tile.col]) continue;
    if (sameTile(tile, door) || sameTile(tile, lobby)) continue;
    if (tiles.some((chosen) => sameTile(chosen, tile))) continue;
    tiles.push(tile);
  }
  return tiles;
}

/**
 * ONE TEAM'S SEATS ON ONE TIER: the arc segment a plate is allowed to cover.
 *
 * The packing seats a team in contiguous slots, but contiguous slots are not
 * always one tier - a team longer than the seats left in its aisle group runs
 * on into the next tier - and a plate names the segment it SITS OVER, so the
 * span stops where the lead's row does. Aisle gaps inside the segment count
 * towards the width because the plate is drawn straight across them, and the
 * team's reserve seat counts too: it is the team's tinted band either way.
 */
interface TierRun {
  /** The segment's leftmost console tile, on the row the plate hangs on. */
  readonly tile: OfficeTilePos;
  /** Its span in tiles, the trailing console's second tile included. */
  readonly widthTiles: number;
}

function sameTeamOnTier(
  packing: Packing,
  index: number,
  tier: number,
  teamId: string,
): boolean {
  return (
    packing.slots[index].tier === tier && packing.fills[index].teamId === teamId
  );
}

/** The arc segment around one seat: its team's run, clipped to its own tier. */
function tierRunAt(packing: Packing, index: number, teamId: string): TierRun {
  const slot = packing.slots[index];
  let first = index;
  while (first > 0 && sameTeamOnTier(packing, first - 1, slot.tier, teamId)) {
    first -= 1;
  }
  let last = index;
  while (
    last + 1 < packing.slots.length &&
    sameTeamOnTier(packing, last + 1, slot.tier, teamId)
  ) {
    last += 1;
  }
  const leftCol = packing.slots[first].deskTile.col;
  return {
    tile: { col: leftCol, row: slot.chairTile.row },
    widthTiles:
      packing.slots[last].deskTile.col - leftCol + CONSOLE_WIDTH_TILES,
  };
}

function buildSigns(
  packing: Packing,
  facts: OfficeFacts,
  byId: ReadonlyMap<string, OfficeAgentInput>,
): ReadonlyArray<OfficeSign> {
  const signs: OfficeSign[] = [];
  const agentIds = facts.agents
    .map((agent) => agent.id)
    .filter((agentId) => officeAgentIsShown(facts.partition, agentId));
  const hq = packing.hqId === null ? null : byId.get(packing.hqId);
  if (agentIds.length > 0) {
    signs.push({
      kind: "hq-board",
      tile: { col: packing.boardOriginCol, row: 0 },
      widthTiles: Math.min(8, BOARD_COLS),
      text: hq === undefined || hq === null ? "" : hq.name,
      ownerAgentId: packing.hqId,
      hostId: hq === undefined || hq === null ? null : hq.hostId,
      agentIds,
      civicRoomId: null,
    });
  }
  // A PLATE IS ITS OWN ARC SEGMENT WIDE, and hangs over it rather than beside
  // it. It used to be one tile at the lead's aisle end, which is a budget no
  // reading of a name ever fits: the drawing step sizes the box from the
  // measured text and centres it on the sign's own tiles, so `team-26-lead`
  // over a two-seat run reached three consoles either side and the next
  // opaque box painted over it - the amphitheatre half of M3. Handed the run
  // it names, the box can never leave it, and two runs on a tier are disjoint
  // by construction, so two plates on a tier cannot overlap.
  const leadPlates = new Map<string, TierRun>();
  for (let i = 0; i < packing.slots.length; i += 1) {
    const fill = packing.fills[i];
    if (fill.agentId === null || fill.teamId === null) continue;
    if (fill.agentId !== fill.teamId) continue;
    leadPlates.set(fill.teamId, tierRunAt(packing, i, fill.teamId));
  }
  for (const [teamId, run] of leadPlates) {
    const lead = byId.get(teamId);
    signs.push({
      kind: "plate",
      tile: run.tile,
      widthTiles: run.widthTiles,
      text: lead === undefined ? teamId : lead.name,
      ownerAgentId: teamId,
      hostId: lead === undefined ? null : lead.hostId,
      agentIds: [],
      civicRoomId: null,
      // The lead is re-lettered at the cursor, so the ladder is derived from
      // whatever it is called there: `team-26-lead`, `team-26`, `t-26`, `t2l`,
      // and no plate at all where even the initials overflow the run - at
      // which point the team keeps the name its hover card has always carried.
      rungs: "name",
    });
  }
  return signs;
}

function podBoundsOf(tiles: ReadonlyArray<OfficeTilePos>): OfficeTileRect {
  const first = tiles[0];
  let minCol = first.col;
  let maxCol = first.col;
  let minRow = first.row;
  let maxRow = first.row;
  for (const tile of tiles) {
    minCol = Math.min(minCol, tile.col);
    maxCol = Math.max(maxCol, tile.col);
    minRow = Math.min(minRow, tile.row);
    maxRow = Math.max(maxRow, tile.row);
  }
  return {
    col: minCol,
    row: minRow,
    cols: maxCol - minCol + CONSOLE_WIDTH_TILES,
    rows: maxRow - minRow + 1,
  };
}

function flushTeamRun(request: {
  readonly packing: Packing;
  readonly teamId: string;
  readonly start: number;
  readonly end: number;
  readonly tint: "cool" | "warm";
  readonly style: OfficeRoom["pods"][number]["style"];
  readonly pods: OfficeRoom["pods"][number][];
}): void {
  if (request.end <= request.start) return;
  const tiles: OfficeTilePos[] = [];
  for (let i = request.start; i < request.end; i += 1) {
    const slot = request.packing.slots[i];
    tiles.push(slot.deskTile, slot.chairTile);
  }
  const bounds = podBoundsOf(tiles);
  request.pods.push({
    leadAgentId: request.teamId,
    depth: 1,
    bounds,
    plateTile: { col: bounds.col - 1, row: bounds.row + 1 },
    style: request.style,
    tint: request.tint,
  });
}

function teamTintOf(
  tintFor: Map<string, "cool" | "warm">,
  teamId: string,
  tintIndex: { value: number },
): "cool" | "warm" {
  const existing = tintFor.get(teamId);
  if (existing !== undefined) return existing;
  const tint = tintIndex.value % 2 === 0 ? "cool" : "warm";
  tintFor.set(teamId, tint);
  tintIndex.value += 1;
  return tint;
}

function teamPods(packing: Packing): OfficeRoom["pods"] {
  const pods: OfficeRoom["pods"][number][] = [];
  const tintFor = new Map<string, "cool" | "warm">();
  const tintIndex = { value: 0 };
  let runTeam: string | null = null;
  let runStart = 0;
  for (let i = 0; i <= packing.slots.length; i += 1) {
    const teamId = i < packing.fills.length ? packing.fills[i].teamId : null;
    const sameRow =
      i < packing.slots.length &&
      runTeam !== null &&
      packing.slots[i].deskTile.row === packing.slots[runStart].deskTile.row;
    if (teamId !== null && teamId === runTeam && sameRow) continue;
    if (runTeam !== null) {
      const tint = teamTintOf(tintFor, runTeam, tintIndex);
      flushTeamRun({
        packing,
        teamId: runTeam,
        start: runStart,
        end: i,
        tint,
        style: tint === "warm" ? "planters" : "glass",
        pods,
      });
    }
    if (teamId === null || i >= packing.slots.length) {
      runTeam = null;
      continue;
    }
    teamTintOf(tintFor, teamId, tintIndex);
    runTeam = teamId;
    runStart = i;
  }
  return pods;
}

function buildDesks(
  packing: Packing,
  byId: ReadonlyMap<string, OfficeAgentInput>,
): {
  readonly desks: ReadonlyMap<string, OfficeDesk>;
  readonly seats: ReadonlyMap<string, OfficeSeat>;
} {
  const desks = new Map<string, OfficeDesk>();
  const seats = new Map<string, OfficeSeat>();
  if (packing.hqId !== null) {
    const hq = byId.get(packing.hqId);
    const seat: OfficeDesk = {
      seatId: podiumSeatId(),
      kind: "desk",
      deskTile: { col: packing.podiumCol, row: PODIUM_ROW },
      chairTile: { col: packing.podiumCol, row: HQ_CHAIR_ROW },
      facing: PODIUM_FACING,
      hitTiles: { width: CONSOLE_WIDTH_TILES, height: 1 },
      // A console sits on the tiles it is measured in.
      hitBox: null,
      floorIndex: FLOOR_INDEX,
      roomId: ROOM_ID,
      hostId: hq === undefined ? null : hq.hostId,
      manager: true,
      civicRoomId: null,
      agentId: packing.hqId,
    };
    desks.set(packing.hqId, seat);
    seats.set(seat.seatId, seat);
  } else {
    const reserve: OfficeSeat = {
      seatId: podiumSeatId(),
      kind: "desk",
      deskTile: { col: packing.podiumCol, row: PODIUM_ROW },
      chairTile: { col: packing.podiumCol, row: HQ_CHAIR_ROW },
      facing: PODIUM_FACING,
      hitTiles: { width: CONSOLE_WIDTH_TILES, height: 1 },
      // A console sits on the tiles it is measured in.
      hitBox: null,
      floorIndex: FLOOR_INDEX,
      roomId: ROOM_ID,
      hostId: null,
      manager: true,
      civicRoomId: null,
    };
    seats.set(reserve.seatId, reserve);
  }
  for (let i = 0; i < packing.slots.length; i += 1) {
    const slot = packing.slots[i];
    const fill = packing.fills[i];
    const base: OfficeSeat = {
      seatId: consoleSeatId(i),
      kind: "console",
      deskTile: slot.deskTile,
      chairTile: slot.chairTile,
      facing: CONSOLE_FACING,
      hitTiles: { width: CONSOLE_WIDTH_TILES, height: 1 },
      // A console sits on the tiles it is measured in.
      hitBox: null,
      floorIndex: FLOOR_INDEX,
      roomId: ROOM_ID,
      hostId: fill.hostId,
      manager: false,
      civicRoomId: null,
    };
    seats.set(base.seatId, base);
    if (fill.agentId === null) continue;
    const desk: OfficeDesk = { ...base, agentId: fill.agentId };
    desks.set(fill.agentId, desk);
    seats.set(base.seatId, desk);
  }
  return { desks, seats };
}

function visitTileOf(
  packing: Packing,
  walkable: boolean[][],
): OfficeTilePos | null {
  const candidates: OfficeTilePos[] = [
    { col: packing.podiumCol, row: WALKWAY_ROW },
    { col: packing.podiumCol - 1, row: WALKWAY_ROW },
    { col: packing.podiumCol + 2, row: WALKWAY_ROW },
    { col: packing.podiumCol - 1, row: HQ_CHAIR_ROW },
    { col: packing.podiumCol + 2, row: HQ_CHAIR_ROW },
  ];
  for (const tile of candidates) {
    if (!inBounds(packing.cols, packing.rows, tile)) continue;
    if (walkable[tile.row][tile.col]) return tile;
  }
  return null;
}

function hostPalette(index: number): {
  readonly even: OfficeSpriteName;
  readonly odd: OfficeSpriteName;
} {
  if (index % 2 === 0) {
    return { even: "floor-pod-warm-a", odd: "floor-pod-warm-b" };
  }
  return { even: "floor-pod-a", odd: "floor-pod-b" };
}

function hostBandsOf(packing: Packing): ReadonlyArray<MissionControlHostBand> {
  const byHost = new Map<string, OfficeTilePos[]>();
  for (let i = 0; i < packing.slots.length; i += 1) {
    const { agentId, hostId } = packing.fills[i];
    if (agentId === null || hostId === null) continue;
    const tiles = byHost.get(hostId) ?? [];
    tiles.push(packing.slots[i].deskTile);
    byHost.set(hostId, tiles);
  }
  const hosts = [...byHost.keys()].sort();
  const bands: MissionControlHostBand[] = [];
  for (let h = 0; h < hosts.length; h += 1) {
    const palette = hostPalette(h);
    const byRow = new Map<number, number>();
    const tiles = byHost.get(hosts[h]);
    if (tiles === undefined) continue;
    for (const tile of tiles) {
      const current = byRow.get(tile.row);
      if (current === undefined || tile.col < current) {
        byRow.set(tile.row, tile.col);
      }
    }
    for (const [row, col] of byRow) {
      const even = (col - 1 + row) % 2 === 0;
      bands.push({
        col: col - 1,
        row,
        sprite: even ? palette.even : palette.odd,
      });
      const chairEven = (col - 1 + row + 1) % 2 === 0;
      bands.push({
        col: col - 1,
        row: row + 1,
        sprite: chairEven ? palette.even : palette.odd,
      });
    }
  }
  return bands;
}

function bandByTileOf(
  bands: ReadonlyArray<MissionControlHostBand>,
): Record<string, OfficeSpriteName> {
  const out: Record<string, OfficeSpriteName> = {};
  for (const band of bands) {
    out[`${band.col},${band.row}`] = band.sprite;
  }
  return out;
}

function podFloorSprite(
  tint: "cool" | "warm",
  col: number,
  row: number,
): OfficeSpriteName {
  const even = (col + row) % 2 === 0;
  if (tint === "warm") {
    return even ? "floor-pod-warm-a" : "floor-pod-warm-b";
  }
  return even ? "floor-pod-a" : "floor-pod-b";
}

function podByTileOf(
  pods: OfficeRoom["pods"],
): Record<string, OfficeSpriteName> {
  const out: Record<string, OfficeSpriteName> = {};
  for (const pod of pods) {
    for (let r = 0; r < pod.bounds.rows; r += 1) {
      for (let c = 0; c < pod.bounds.cols; c += 1) {
        const col = pod.bounds.col + c;
        const row = pod.bounds.row + r;
        out[`${col},${row}`] = podFloorSprite(pod.tint, col, row);
      }
    }
  }
  return out;
}

/**
 * `-/civic/<kind>`, the hall's four rooms.
 *
 * One hall serves every host, with one room of each kind, so the kind alone
 * names a room. Its floor is no part of the id, as in every other view: a
 * consumer reads `FLOOR_INDEX` off the room and its seats.
 */
function civicRoomIdOf(kind: OfficeCivicKind): string {
  return [SEAT_ID_NONE, "civic", kind].join("/");
}

interface CivicSeatRun {
  readonly civicRoomId: string;
  readonly kind: "bed" | "lounge";
  readonly tiles: ReadonlyArray<OfficeTilePos>;
}

/**
 * One seat per bed or gallery chair, numbered as it was laid.
 *
 * `roomId` is the HALL, unlike every other view's civic seats. There is exactly
 * one room here and every seat in the amphitheatre resolves to it; a `null`
 * would be a seat in no room at all, which this view has never had.
 */
function civicSeatRun(run: CivicSeatRun): ReadonlyArray<OfficeSeat> {
  return run.tiles.map((tile, index) => ({
    seatId: `${run.civicRoomId}/${index}`,
    kind: run.kind,
    // A bed is LAIN ON and a gallery seat is SAT IN: the occupant's tile is the
    // furniture's own, so there is no chair beside it to walk to.
    deskTile: tile,
    chairTile: tile,
    // Everything in this hall faces the board, the beds included.
    facing: CONSOLE_FACING,
    hitTiles: {
      width: run.kind === "bed" ? MEDBAY_BED_WIDTH_TILES : 1,
      height: 1,
    },
    // Laid out on the tile grid it is drawn on; the tiles box already fits.
    hitBox: null,
    floorIndex: FLOOR_INDEX,
    roomId: ROOM_ID,
    hostId: null,
    manager: false,
    civicRoomId: run.civicRoomId,
  }));
}

interface HallCivic {
  readonly rooms: ReadonlyArray<OfficeCivicRoom>;
  readonly seats: ReadonlyArray<OfficeSeat>;
  readonly props: ReadonlyArray<OfficeProp>;
  readonly signs: ReadonlyArray<OfficeSign>;
}

/**
 * The hall's four civic rooms, their furniture and their plates.
 *
 * The two that were already standing take their record and nothing else: the
 * front desk IS the lounge's reception counter, and the archive is a door
 * at the back of the hall. The medbay and the gallery are new furniture, and
 * both are laid where the amphitheatre has room by construction rather than by
 * luck - the band under the last tier, and the two columns `originColFor`'s
 * `MIN_SIDE_TILES` floor keeps every tier out of.
 */
function buildHallCivic(packing: Packing): HallCivic {
  const capacity = civicCapacityFor(packing.residents);
  const bedRow = medbayRowOf(packing.tierCounts.length);
  const walkRow = bedRow + 1;
  const lounge = packing.loungeOriginCol;

  // ---- The medbay ----------------------------------------------------- //
  const bedRoom = Math.floor(
    (packing.cols - 2 * MIN_SIDE_TILES) / MEDBAY_BED_WIDTH_TILES,
  );
  const bedCount = Math.min(capacity.beds, Math.max(0, bedRoom));
  const bedTiles = Array.from({ length: bedCount }, (_unused, i) => ({
    col: MIN_SIDE_TILES + i * MEDBAY_BED_WIDTH_TILES,
    row: bedRow,
  }));
  const medbayId = civicRoomIdOf("infirmary");
  const beds = civicSeatRun({
    civicRoomId: medbayId,
    kind: "bed",
    tiles: bedTiles,
  });
  // Its way in is the walk in front of the beds, which is where the light hangs
  // too: nothing drives here, so what marks a medbay is a lamp, not a kerb.
  const medbayDoor: OfficeTilePos = { col: MIN_SIDE_TILES, row: walkRow };

  // ---- The gallery ---------------------------------------------------- //
  // Down the side aisle in two columns, filling a row at a time from the first
  // tier, so a hall with one tier still seats the formula's four.
  const galleryId = civicRoomIdOf("waiting-room");
  const galleryRows = Math.ceil(capacity.chairs / GALLERY_COLS);
  const chairTiles: OfficeTilePos[] = [];
  for (let row = 0; row < galleryRows; row += 1) {
    for (let col = 0; col < GALLERY_COLS; col += 1) {
      if (chairTiles.length >= capacity.chairs) break;
      const tile = { col, row: TIERS_ORIGIN_ROW + row };
      if (tile.row >= bedRow) break;
      chairTiles.push(tile);
    }
  }
  const chairs = civicSeatRun({
    civicRoomId: galleryId,
    kind: "lounge",
    tiles: chairTiles,
  });

  // ---- The front desk and the archive --------------------------------- //
  const receptionTile: OfficeTilePos = { col: lounge + 3, row: 1 };
  // The tile in front of the counter's left end, inside the queue's own standing
  // room. Row 2 carries the lounge's coffee, cooler and plant from `lounge + 10`
  // on, so these two columns of it are clear - checked, because on the plaza the
  // row in front of a counter turned out to be where amenities are used from.
  const deskDoor: OfficeTilePos = { col: receptionTile.col, row: 2 };
  // At the back, on the first of the foot rows and away from the medbay's end of
  // the band: the way out of the hall and the way to the archive are never the
  // same walk.
  const archiveDoor: OfficeTilePos = {
    col: Math.max(0, packing.cols - 1 - MIN_SIDE_TILES),
    row: packing.rows - FOOT_ROWS,
  };

  const rooms: ReadonlyArray<OfficeCivicRoom> = [
    {
      civicRoomId: medbayId,
      kind: "infirmary",
      bounds: {
        col: MIN_SIDE_TILES,
        row: bedRow,
        cols: bedCount * MEDBAY_BED_WIDTH_TILES,
        rows: MEDBAY_ROWS,
      },
      doorTile: medbayDoor,
      signTile: { col: MIN_SIDE_TILES, row: bedRow },
      name: "Medbay",
      seatIds: beds.map((seat) => seat.seatId),
      floorIndex: FLOOR_INDEX,
      // ONE HALL FOR EVERY HOST, which is this view's whole shape: a single
      // storey the entire epic is dispatched from, so its ward is every host's
      // ward. All four of this hall's rooms are the same.
      // OPEN. Mission control is ONE AMPHITHEATRE and none of its four rooms is
      // a building: the medbay is an area of the hall floor (0 of 16 tiles
      // blocked across its top row at 309 agents), the gallery is seating, the
      // dispatch desk is a counter and Records is a door. A hall has walls; its
      // areas do not.
      enclosure: "open",
      // NOTHING DRIVES INTO AN AMPHITHEATRE. The hall plans no road, so
      // there is no tile a kerb could name.
      kerbTile: null,
    },
    {
      civicRoomId: galleryId,
      kind: "waiting-room",
      bounds: {
        col: 0,
        row: TIERS_ORIGIN_ROW,
        cols: GALLERY_COLS,
        rows: galleryRows,
      },
      doorTile: { col: 0, row: TIERS_ORIGIN_ROW },
      signTile: { col: 0, row: TIERS_ORIGIN_ROW },
      name: "Gallery",
      seatIds: chairs.map((seat) => seat.seatId),
      floorIndex: FLOOR_INDEX,
      // OPEN. Mission control is ONE AMPHITHEATRE and none of its four rooms is
      // a building: the medbay is an area of the hall floor (0 of 16 tiles
      // blocked across its top row at 309 agents), the gallery is seating, the
      // dispatch desk is a counter and Records is a door. A hall has walls; its
      // areas do not.
      enclosure: "open",
      kerbTile: null,
    },
    {
      civicRoomId: civicRoomIdOf("help-desk"),
      kind: "help-desk",
      bounds: {
        col: receptionTile.col,
        row: receptionTile.row,
        cols: 2,
        rows: 2,
      },
      doorTile: deskDoor,
      // OVER THE DOOR RATHER THAN OVER THE COUNTER, for the reason the records
      // plate moved off the walk row: the counter stands on row 1 and the
      // lounge's own `area` plate sits on row 0 directly beside it, and two
      // plates one row apart overlap in SCREEN space however cleanly their tiles
      // separate - a backing is fourteen fixed pixels and a row is 11.2 at
      // office zoom. "Front desk" and "Lounge" overlapped by 2.8 vertically and
      // 28.8 horizontally. Row 2 is this room's other row, the tile somebody
      // steps up on, and it is 22.4 pixels clear of the lounge's label.
      signTile: deskDoor,
      name: "Front desk",
      // Standing at a counter is not sitting down.
      seatIds: [],
      floorIndex: FLOOR_INDEX,
      // OPEN. Mission control is ONE AMPHITHEATRE and none of its four rooms is
      // a building: the medbay is an area of the hall floor (0 of 16 tiles
      // blocked across its top row at 309 agents), the gallery is seating, the
      // dispatch desk is a counter and Records is a door. A hall has walls; its
      // areas do not.
      enclosure: "open",
      kerbTile: null,
    },
    {
      civicRoomId: civicRoomIdOf("archive"),
      kind: "archive",
      bounds: { col: archiveDoor.col, row: archiveDoor.row, cols: 1, rows: 1 },
      doorTile: archiveDoor,
      // ENDING AT THE DOOR, running LEFTWARDS to get there. The plate is four
      // tiles wide because the archive is a door and one tile holds no word, and
      // this door is in the back-RIGHT corner of the hall - three columns from
      // the wall - so four tiles rightwards would run off the plan. The oblique
      // views hang the same plate the other way round for the same reason: their
      // door is at the left edge. A plate reads into its door either way.
      signTile: {
        col: Math.max(0, archiveDoor.col - ARCHIVE_SIGN_WIDTH_TILES + 1),
        row: archiveDoor.row,
      },
      name: "Records",
      seatIds: [],
      floorIndex: FLOOR_INDEX,
      // OPEN. Mission control is ONE AMPHITHEATRE and none of its four rooms is
      // a building: the medbay is an area of the hall floor (0 of 16 tiles
      // blocked across its top row at 309 agents), the gallery is seating, the
      // dispatch desk is a counter and Records is a door. A hall has walls; its
      // areas do not.
      enclosure: "open",
      kerbTile: null,
    },
  ];

  return {
    rooms,
    seats: [...beds, ...chairs],
    props: [
      // FRAME 0 - the unlit lens - and only that. K4's sign pass owns the
      // alternation, because it is the one that already reads occupancy and
      // paints with a clock in hand; an empty ward is a dark beacon, which is
      // what frame 0 is for.
      { sprite: { name: "siren-light" }, tile: medbayDoor },
      { sprite: { name: "records-door" }, tile: archiveDoor },
    ],
    // A civic plate names its ROOM rather than an agent, so it is always drawn,
    // and it carries the room's id so a counter can be read off the room under
    // the cursor instead of being baked into the text at plan time.
    signs: rooms.map((room) => ({
      kind: "civic",
      tile: room.signTile,
      // A PLATE IS AS WIDE AS THE ROOM IT NAMES, which is what decides how
      // much of its reading survives: the resolver measures the room's word and
      // its counter against the plate's own pixels, so a Medbay spanning eight
      // tiles and plated with two had 51 of them at close-up and dropped the
      // count its frontage could have carried twice over.
      //
      // THE ARCHIVE IS THE ONE FIXED PLATE, and wider than the archive at that,
      // because it is a DOOR - one tile, which holds no word. Every other
      // room here is a room and is measured as one, the way the oblique plazas
      // already do it.
      widthTiles:
        room.kind === "archive" ? ARCHIVE_SIGN_WIDTH_TILES : room.bounds.cols,
      text: room.name,
      ownerAgentId: null,
      hostId: null,
      agentIds: [],
      civicRoomId: room.civicRoomId,
    })),
  };
}

export function planMissionControl(input: OfficePlanInput): OfficeLayout {
  const packing = pack(input);
  const byId = agentsById(input.agents);
  const walkable = buildWalkable(packing);
  const doorTile: OfficeTilePos = {
    col: packing.loungeOriginCol,
    row: 1,
  };
  if (inBounds(packing.cols, packing.rows, doorTile)) {
    walkable[doorTile.row][doorTile.col] = true;
  }
  const lobbyTile: OfficeTilePos = {
    col: packing.loungeOriginCol,
    row: 2,
  };
  const receptionTile: OfficeTilePos = {
    col: packing.loungeOriginCol + 3,
    row: 1,
  };
  const receptionQueueTiles = queueTiles({
    packing,
    walkable,
    reception: receptionTile,
    door: doorTile,
    lobby: lobbyTile,
  });
  const reserved = new Set<string>([
    tileKey(doorTile),
    tileKey(lobbyTile),
    ...receptionQueueTiles.map(tileKey),
  ]);
  // The four rooms are reserved BEFORE the errand spots and the stroll tiles are
  // chosen, so nobody queues for coffee inside the medbay and nobody strolls
  // through the gallery. The gallery's own columns sit on tier aisle rows, which
  // is where `corridorTilesOf` would otherwise look.
  const civic = buildHallCivic(packing);
  for (const room of civic.rooms) {
    for (
      let row = room.bounds.row;
      row < room.bounds.row + room.bounds.rows;
      row += 1
    )
      for (
        let col = room.bounds.col;
        col < room.bounds.col + room.bounds.cols;
        col += 1
      )
        reserved.add(tileKey({ col, row }));
  }
  const errandSpots = buildSpots(packing, walkable, reserved);
  for (const spot of errandSpots) reserved.add(tileKey(spot.approachTile));
  const corridorTiles = corridorTilesOf(packing, walkable, reserved);
  const { desks, seats: consoles } = buildDesks(packing, byId);
  const seats = new Map([
    ...consoles,
    ...civic.seats.map((seat) => [seat.seatId, seat] as const),
  ]);
  const loungeSign: OfficeSign = {
    kind: "area",
    tile: { col: packing.loungeOriginCol, row: 0 },
    widthTiles: ROOM_SIGN_WIDTH_TILES,
    text: "Lounge",
    ownerAgentId: null,
    hostId: null,
    agentIds: [],
    civicRoomId: null,
  };
  const visitTile = visitTileOf(packing, walkable);
  const room: OfficeRoom = {
    rootAgentId: ROOM_ID,
    name: "",
    bounds: {
      col: 0,
      row: 0,
      cols: packing.cols,
      rows: packing.rows,
    },
    doorTile,
    signTile: { col: packing.boardOriginCol, row: 0 },
    pods: [],
    visitTile,
  };
  const areaSigns: ReadonlyArray<OfficeAreaSign> = [
    { name: "Lounge", signTile: { col: packing.loungeOriginCol, row: 0 } },
  ];
  const amenities: ReadonlyArray<OfficeAmenity> = [];
  const floor: OfficeFloor = {
    hostId: null,
    bounds: { col: 0, row: 0, cols: packing.cols, rows: packing.rows },
    doorTile,
    lobbyTile,
    receptionTile,
    receptionQueueTiles,
    queueFacing: QUEUE_FACING,
    corridorTiles,
    clockTile: {
      col: packing.boardOriginCol + BOARD_COLS - 1,
      row: 0,
    },
    stairsTile: null,
    errandSpots,
    cafeteria: null,
    gameRoom: null,
    areaSigns,
    amenities,
    civic: civic.rooms,
    // THE HALL HAS NO STREET AND NEVER WILL: nothing drives into an
    // amphitheatre, so the medbay is marked by a siren light rather than by an
    // ambulance and all four rooms name a null kerb.
    road: null,
  };
  const frozen: MissionControlFrozen = {
    tierSeatCounts: packing.tierCounts,
    centerCol: packing.centerCol,
    teamReserveSeatIds: packing.teamReserves,
    residents: packing.residents,
    hostBands: [],
    bandByTile: {},
    podByTile: {},
  };
  const layout: OfficeLayout = {
    view: VIEW_ID,
    cols: packing.cols,
    rows: packing.rows,
    desks,
    seats,
    signs: [loungeSign, ...civic.signs],
    rooms: [room],
    floors: [floor],
    doorTile,
    lobbyTile,
    props: [...buildProps(packing), ...civic.props],
    walkable,
    frozen,
    shiftFromPrevious: null,
    stable: true,
  };
  return redressMissionControl(layout, input);
}

/**
 * Whether the podium is now somebody else's than whoever stands on it, or somebody
 * would come to the console that another team keeps free.
 */
export function missionControlOwesPlan(
  layout: OfficeLayout,
  facts: OfficeFacts,
  comingTo: ReadonlyMap<string, OfficeSeat>,
): boolean {
  const { agents, partition } = facts;
  const hqId = podiumAgentId(partition, agentsById(agents));
  if (hqId !== null && layout.desks.get(hqId)?.seatId !== podiumSeatId()) {
    return true;
  }
  const owners = reserveOwners(
    frozenOf(layout)?.teamReserveSeatIds ?? [],
    partition,
  );
  return [...comingTo].some(([agentId, { seatId }]) =>
    isAnothers(owners, [seatId, agentId], facts),
  );
}

/**
 * The same hall with every team's band, plate and spare console where its
 * people sit now, and a mark in front of every row for the computers they are on.
 */
export function redressMissionControl(
  layout: OfficeLayout,
  facts: OfficeFacts,
): OfficeLayout {
  const frozen = frozenOf(layout);
  if (frozen === null) return layout;
  const { partition } = facts;
  const slots = buildSlots(frozen.tierSeatCounts, frozen.centerCol);
  const fills = emptyFills(slots.length);
  for (const { agentId, seatId } of layout.desks.values()) {
    const index = consoleIndexFromSeatId(seatId);
    const member = partition.members.get(agentId);
    // The console of somebody still to come says what an empty one does.
    if (index === null || member?.shown !== true) continue;
    const { hostId, teamId } = member;
    fills[index] = { agentId, teamId, hostId, reserveForTeamId: null };
  }
  restoreTeamReserves(
    reserveOwners(frozen.teamReserveSeatIds, partition),
    partition,
    fills,
  );
  const byId = agentsById(facts.agents);
  const hqId = podiumAgentId(partition, byId);
  const packing = finishPacking({
    tierCounts: frozen.tierSeatCounts,
    centerCol: frozen.centerCol,
    cols: layout.cols,
    rows: layout.rows,
    slots,
    fills,
    hqId,
    residents: frozen.residents,
  });
  const pods = teamPods(packing);
  const name = hqId === null ? undefined : byId.get(hqId)?.name;
  const lettered = withOfficeLettering(layout, {
    rooms: layout.rooms.map((room) => ({
      ...room,
      name: name ?? "Mission control",
      pods,
    })),
    signs: buildSigns(packing, facts, byId),
  });
  const hostBands = hostBandsOf(packing);
  const bandByTile = bandByTileOf(hostBands);
  const tiles = Object.entries(bandByTile);
  const sameBands =
    tiles.length === Object.keys(frozen.bandByTile).length &&
    tiles.every(([tile, sprite]) => frozen.bandByTile[tile] === sprite);
  if (lettered === layout && sameBands) return layout;
  return {
    ...lettered,
    // A floor is drawn again with its signs, and the marks are part of it.
    signs: sameBands ? lettered.signs : [...lettered.signs],
    frozen: { ...frozen, hostBands, bandByTile, podByTile: podByTileOf(pods) },
  };
}

/**
 * The consoles to spare, the ones the teams here have beside them first, and the
 * podium while nobody has it.
 *
 * ONE CONSOLE A TIER SAYS `reserve`, nearest the tier's centre, where the eye
 * already is; the others say it with their own dimmed furniture.
 */
export function spareConsoles(
  layout: OfficeLayout,
  facts: OfficeFacts,
  loans: OfficeDeskLoans,
): OfficeSpareDesks {
  const frozen = frozenOf(layout);
  if (frozen === null) return NO_SPARE_DESKS;
  const { partition } = facts;
  const hqId = podiumAgentId(partition, agentsById(facts.agents));
  const owners = reserveOwners(frozen.teamReserveSeatIds, partition);
  const spare = chooseSpareDesks(layout, partition, {
    desks: [...layout.seats.values()].filter((seat) => seat.kind === "console"),
    loans,
    needs: consoleNeeds(partition, officeHostsNow(partition), hqId),
    buildingOf: () => null,
    isBeside: (desk) => owners.has(desk.seatId),
    middleOf: () => frozen.centerCol,
  });
  if (hqId !== null) return spare;
  return { ...spare, seatIds: new Set([...spare.seatIds, podiumSeatId()]) };
}

export function measureMissionControl(input: OfficePlanInput): OfficeSize {
  const packing = pack(input);
  return {
    width: packing.cols * OFFICE_TILE,
    height: packing.rows * OFFICE_TILE,
  };
}
