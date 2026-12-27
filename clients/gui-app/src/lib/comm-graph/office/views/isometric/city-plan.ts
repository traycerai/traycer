/**
 * CITY: one building per agent, a block per team, a skyline of activity.
 *
 * A lot is two tiles - the building, and the doorway under it - and lots pair
 * up with a walkable aisle beside every PAIR, so a door always has a street to
 * open onto without spending a whole column on each one. The character's seat
 * IS the doorway: `deskTile` is the building, `chairTile` is the door, and it
 * faces down, which is why a City agent reads as standing in its own doorway
 * rather than sitting behind a desk.
 *
 * HEIGHT IS READ, NEVER REMEMBERED. A building stands as tall as the messages
 * its agent has in the picture being drawn ({@link STOREYS_PER_ACTIVITY}), so
 * one play position shows one skyline however it was reached. That is not a
 * plan: {@link redressCity} restates the heights of the buildings already
 * standing and moves nobody, because the world keeps the headroom of the
 * tallest tower there can be.
 *
 * CITY IS APPEND-STABLE. Every block's rectangle and every lot index ride in
 * `frozen`, and a later plan only ever ADDS: an arrival takes a free lot in its
 * own team's block, then any free lot in its district, and only then an annex
 * appended after everything already placed. Only the HQ moves house, into and
 * out of the block that is the corner office. Districts take column bands, so a
 * district that grows downward never displaces the one beside it and no seat
 * ever needs a `shiftFromPrevious`.
 */
import {
  OFFICE_CHARACTER_HEIGHT,
  type OfficeCivicRoom,
  type OfficeDesk,
  type OfficeFloor,
  type OfficeLayout,
  type OfficeProp,
  type OfficeRect,
  type OfficeRoad,
  type OfficeRoom,
  type OfficeSeat,
  type OfficeSign,
  type OfficeSize,
  type OfficeSpriteName,
  type OfficeTilePos,
  type OfficeTileRect,
} from "@/lib/comm-graph/office/office-types";
import { officeSeatClaims } from "@/lib/comm-graph/office/views/seat-claims";
import { officeGroupOf } from "@/lib/comm-graph/office/office-room-plates";
import {
  officeHostsNow,
  type OfficeHostPopulation,
  type OfficePopulation,
} from "@/lib/comm-graph/office/office-population";
import {
  ARCHIVE_SIGN_WIDTH_TILES,
  civicCapacityFor,
} from "@/lib/comm-graph/office/office-layout";
import {
  isoCityBuildingBox,
  isoFurnitureBox,
  ISO_PAINTER,
} from "@/lib/comm-graph/office/views/isometric/iso-painter";
import {
  buildIsoCafe,
  buildIsoCourtyard,
  buildIsoIndex,
  civicRoomIdOf,
  civicSeat,
  districtLane,
  isoBlankGrid,
  isoFloorOf,
  isoHostKey,
  isoHostSign,
  isoLetterRooms,
  isoNearSquareWidth,
  isoPaintDistrict,
  isoShelfPack,
  isoShelfStart,
  readCityFrozen,
  ISO_CAFE_COLS,
  ISO_CAFE_ROWS,
  ISO_COURTYARD_BENCHES,
  ISO_COURTYARD_COLS,
  ISO_COURTYARD_ROWS,
  ISO_BLOCK_GAP,
  ISO_DISTRICT_GAP,
  ISO_DISTRICT_RING,
  ISO_SEAT_ID_NONE,
  ISO_SIGN_WIDTH_TILES,
  type CityFrozen,
  type CityFrozenBlock,
  type CityFrozenDistrict,
  type IsoBlockSpec,
  type IsoCourtyardBuild,
  type IsoDistrictBuild,
  type IsoGrid,
  type IsoShelfCursor,
} from "@/lib/comm-graph/office/views/isometric/iso-plan-core";
import {
  isoProjectAt,
  ISO_HALF_HEIGHT,
  ISO_HALF_WIDTH,
  ISO_SPIRE_LIFT,
  ISO_STOREY_HEIGHT,
  type IsoOrigin,
} from "@/lib/comm-graph/office/views/isometric/iso-projector";
import type {
  OfficeFacts,
  OfficePlanInput,
  OfficeView,
} from "@/lib/comm-graph/office/views/office-view";
import {
  chooseSpareDesks,
  desksToHave,
  type OfficeDeskLoans,
  type OfficeDeskNeed,
  type OfficeDeskNeeds,
  type OfficeSpareDesks,
} from "@/lib/comm-graph/office/office-spare-desks";

/** A lot: the building's tile, and the doorway under it. */
const LOT_ROWS = 2;
/** Two lots share one aisle: three columns buy two front doors. */
const LOTS_PER_GROUP = 2;
const GROUP_COLS = 3;

/**
 * `3 + min(11, floor(activity / 4))`: three storeys, then one per four
 * messages, to fourteen.
 *
 * IT USED TO BE `1 + min(6, …)`, and that is the whole of why the reading was
 * "does it represent high rises? but people are too large in front of
 * the buildings". A storey is {@link ISO_STOREY_HEIGHT} = 8 sprite pixels and
 * a character is {@link OFFICE_CHARACTER_HEIGHT} = 20, so the FLOOR of that
 * range was a building 8 px tall standing next to a person two and a half
 * times its height, and the CEILING was 56 px - under three people. A city of
 * buildings nobody could enter without stooping does not read as a city at any
 * zoom, and no amount of window art fixes a silhouette.
 *
 * Three storeys is 24 px, just over a person: a shopfront, which is what an
 * agent that has said almost nothing should be. Fourteen is 112 px, five and a
 * half people: a high rise. The HQ takes the ceiling and a spire on top of it
 * ({@link ISO_SPIRE_LIFT}), so the corner office still towers over the tallest
 * thing anybody else can build.
 *
 * The ceiling is a deliberate stop well short of "as tall as the data allows".
 * These are isometric buildings drawn in FRONT of whatever is behind them, so
 * every storey added is more street hidden from the reader - and a tower that
 * buries the agents walking past it has traded a readable office for a
 * skyline. Fourteen clears the low-rise problem with the streets still visible
 * between the blocks.
 *
 * The pitch is untouched, and that is load-bearing: `block-left` /
 * `block-right` are authored to stack at exactly 8 px, so height comes from
 * the NUMBER of slabs and never from the spacing between them.
 */
const STOREYS_PER_ACTIVITY = 4;
const CITY_MAX_STOREYS = 14;
const CITY_MIN_STOREYS = 3;

/**
 * Spare lots a block is built with. One per team, because a team block is
 * small and a spare lot in every one of thirty of them is thirty empty
 * buildings; the district's other blocks and, past those, an annex are what
 * catch an arrival when that one is taken.
 */
const TEAM_RESERVE_LOTS = 1;
/** Solos are split into neighbourhoods, so no single block dwarfs the shelf. */
const SOLO_CHUNK_MEMBERS = 32;
const SOLO_CHUNK_RESERVE = 4;

/**
 * `H`: the tallest tower there can be and the spire on it. One number for every
 * City, so a skyline that rises moves no tile.
 */
const CITY_STACK_HEIGHT = CITY_MAX_STOREYS * ISO_STOREY_HEIGHT + ISO_SPIRE_LIFT;

/**
 * THE DISTRICT'S FOOT, three rows deep where its sides keep one.
 *
 * The host plate hangs on the last row of the district (`isoHostSign`), and a
 * plate's backing is a fixed fourteen screen pixels tall however far out the
 * camera is. Two plates `d` apart in `col + row` clear each other by
 * `(d * 8 + overhang(lower) - overhang(upper)) * zoom` pixels; the host plate
 * hangs off two-tile art with no overhang and a lot's plate off one-tile art
 * with eight, so the pair clears by `(d * 8 - 8) * zoom` and needs 14. That is
 * `d >= 4` at office zoom and `d >= 3` at close-up, so FOUR is the number, and
 * plate widths never enter it.
 *
 * With a one-row foot the last lot row ends one row above the plate, and a
 * two-row lot puts its own plate exactly two rows above it: `d = 2`, which
 * overprints by 8.4 px at 0.7 and 1.2 px at 1.6. Measured across populations
 * 8-140 plus eight larger ones, that happens at TWENTY-TWO of them - 15-17,
 * 50-52, 85-91, 99-105, 112, 160 - every one with the same signature, a lot
 * plate two rows above the host plate in its own column. Three rows here makes
 * the smallest `d` four, and the sweep finds nothing at any population.
 *
 * THREE RATHER THAN FOUR because the lot's own body pays for one row: a two-row
 * lot ending at the last content row has its plate one row above that, so a
 * three-row foot puts four rows between the two plates. A one-row lot would need
 * four, and City has none - the smallest lot is a two-row door pair.
 *
 * ITS OWN WITNESS, now that the civic quarter is planned. When this constant
 * arrived, the 22 populations it was measured on were all outside the three the
 * plate case runs, so nothing in the suite reddened when it was wrong - a gap
 * stated plainly at the time. The quarter closes it: the WAREHOUSE band is the
 * lowest thing in the district, so its plate is the one nearest the host's.
 * Measured by putting this back to 1 with the quarter in place - the shared plate
 * case reds at all three populations, `civic "WAREHOUSE" at 1,24 overlaps host
 * "UNATTRIBUTED" at 1,26 by 2.8 px` and the same at 1,56 and 1,83.
 *
 * IT IS CITY'S OWN, NOT `ISO_DISTRICT_RING`. Raising the shared ring to 3 was
 * measured and fails three ways: it does not fix City at all, because the ring
 * grows on every side and content and plate shift down together leaving `d` at
 * 2 and all 22 populations still overprinting; it breaks Campus, whose walk to
 * its civic seats and kerbs reds at 12 and 309 agents; and it costs four rows
 * and four columns in both views instead of two rows in one. This costs +2 rows
 * and no columns: 18x16 -> 18x18, 44x48 -> 44x50, 70x81 -> 70x83. (Those figures
 * are from before the civic quarter, which moved every City row count again; the
 * +2 this constant is responsible for is unchanged.)
 */
const CITY_FOOT_RING_ROWS = 3;

/**
 * THE CIVIC QUARTER'S OWN GEOMETRY, in City's words.
 *
 * `Hospital` is a BAND, not a packed block, for the reason the Mission-control
 * medbay and Campus's sick bay are: its position is part of a promise. It has to
 * stand at the district's first content column so its door faces the lane and
 * its kerb is a lane tile one step away, and a shelf packer decides positions by
 * size. So it is laid under everything the packer placed, at that column - a wall
 * row with a cross on it, and a row of beds behind it.
 *
 * `Bus stop` and `Warehouse` are bands for a weaker reason than the hospital's -
 * nothing is promised about either position - and one strong one, the plates.
 *
 * `Warehouse` IS A BAND TOO. It is a door, nothing drives to it, and nothing
 * about its position is promised except the ROW its plate hangs on: one row from
 * the hospital's, the two overprint by 8.4 px at office zoom. A shelf packer
 * cannot promise a row, since it puts a block wherever that district's blocks
 * leave a gap. As a band its row is known, which is what makes the plate
 * clearances below a construction rather than a hope. It is as wide as its own
 * plate, which is what `ARCHIVE_SIGN_WIDTH_TILES` says.
 *
 * `Bus stop` is a shelter of its own at the lane - two tiles of shelter, and the
 * seats on the pavement row in front of them, the same reading Campus's benches
 * have: the shelter is furniture nobody stands on, and the tile a waiting agent
 * sits on is a tile of pavement.
 *
 * IT IS AT THE STREET BUT CARRIES NO KERB. `kerbTile` is where a vehicle stops
 * FOR THAT ROOM - the ambulance at the ward, the van at the counter - and no view
 * gives its waiting room one: nobody is collected from a waiting room. The
 * band standing beside the lane is the plan's "road side", not a promise that
 * something pulls up.
 *
 * `Police station` is the district's RECEPTION, re-signed. Not a second
 * counter beside it - the help desk is the counter that was already there.
 */
const HOSPITAL_ROWS = 2;
const HOSPITAL_WALL_COLS = 1;
const BED_WIDTH_TILES = 2;
const WAREHOUSE_COLS = ARCHIVE_SIGN_WIDTH_TILES;
const WAREHOUSE_ROWS = 2;
/** The shelter itself; its seats stand on the row in front of it. */
const SHELTER_ROWS = 2;
/** Two tiles of shelter, which is what the `bus-shelter` sprite spans. */
const SHELTER_COLS = 2;

/** How many agents this district houses, which sets its civic capacity. */
function cityDistrictAgents(work: CityDistrictWork): number {
  let total = 0;
  for (const need of work.needs) total += need.memberAgentIds.length;
  return total;
}

/**
 * TWO ROWS BETWEEN THE LAST LOT AND THE FIRST BAND, and the two is measured.
 *
 * A civic plate's backing must clear every other plate's by 14 screen px, and
 * what separates two plates stacked in an isometric view is
 * `(d * 8 + overhang(lower) - overhang(upper)) * zoom` where `d` is the
 * difference in `col + row`. A civic plate's art is a 32x16 sign, overhang 0; a
 * lot's is a `pod-plate`, overhang 8. So a lot plate ABOVE a civic one needs
 * `(d * 8 - 8) * 0.7 >= 14`, which is `d >= 3.5`, which is `d >= 4`.
 *
 * A lot block's plate hangs on its own first row and the smallest block is the
 * two-row door pair, so the nearest plate above the bands sits at
 * `contentBottom - 2`. One gap row puts the hospital's plate at `d = 3`, and two
 * make it `d = 4`, which clears at 16.8 px whatever the columns do.
 *
 * FOUR MEASUREMENTS, and which plate rule was in force matters to each - so they
 * are attributed rather than pooled, because the first two were taken while the
 * plates were still sized by their rooms' frontage:
 *
 *   frontage plates, one gap row: the suite's own populations red - `AGENT-ROOT`
 *   over `HOSPITAL` by 2.8 px at 12 agents, `TEAM-5-LEAD` over it by a whole 14
 *   at 309.
 *
 *   frontage plates, two gap rows: still red at the pinned populations -
 *   `TEAM-5-LEAD` at 309 and `TEAM-19-LEAD` at 1,000, both by 8.4 px. This is
 *   what makes `CITY_CIVIC_PLATE_TILES` load-bearing and not a second belt.
 *
 *   six-tile plates, one gap row: 26 overprints across the sweep, every one the
 *   same-column pair at 2.8 px - and NONE of them at 12, 309 or 1,000. The shared
 *   plate suite samples 15 agents (`office-plans.test.ts`'s `TRIAGE_SCALES`) for
 *   exactly this reason: that case reds under the one-gap-row mutant while City's
 *   own structural clearance case asserts the two rows against the rooms the
 *   packer placed - two guards now, not one.
 *
 *   six-tile plates, two gap rows - as shipped: zero overprints, in both
 *   isometric views, across every population in the sweep.
 *
 * Between the bands themselves ONE gap is enough, because both plates are civic
 * and the overhangs cancel: `d = 3` gives `24 * 0.7 = 16.8`.
 */
const CITY_CIVIC_CLEARANCE_ROWS = 2;

/**
 * THE THREE BANDS, and the rows a district owes them.
 *
 * All three stand at the first content column, because the first of them is
 * promised to the lane - the hospital's kerb is a lane tile one step from its own
 * door - and a column is the only line in a shelf-packed district whose position
 * is known before the packing. The lane runs the district's whole height, so
 * "beside the lane" costs a row band rather than a place in the shelf, and once
 * one band is paid for the other two ride the same decision.
 *
 * Laid UNDER everything the packer placed, hospital first, then the bus stop,
 * then the warehouse, each separated by the walkable gap two blocks keep.
 */
interface CityCivicBands {
  readonly hospitalRow: number;
  readonly shelterRow: number;
  readonly shedRow: number;
  /** Rows the district comes to, foot band included. */
  readonly rows: number;
}

function cityCivicBands(contentBottom: number): CityCivicBands {
  const hospitalRow = contentBottom + CITY_CIVIC_CLEARANCE_ROWS;
  const shelterRow = hospitalRow + HOSPITAL_ROWS + ISO_BLOCK_GAP;
  const shedRow = shelterRow + SHELTER_ROWS + ISO_BLOCK_GAP;
  return {
    hospitalRow,
    shelterRow,
    shedRow,
    rows: shedRow + WAREHOUSE_ROWS + CITY_FOOT_RING_ROWS,
  };
}

/** The row the packer's own blocks come down to, gaps and all. */
function cityContentBottom(district: PlacedDistrict): number {
  let bottom = 0;
  for (const block of district.blocks) {
    bottom = Math.max(bottom, block.rect.row + block.rect.rows);
  }
  return bottom;
}

/**
 * ONE READING of a district's bands, for the two callers that need it.
 *
 * `extentOf` sizes the world and `buildDistrict` lays the furniture out, and
 * the second inside the first is the whole point: a world one row short of its
 * own hospital would put a bed off the grid. Both read it here so neither can
 * drift - the defect that shape invites is not a wrong formula, it is two right
 * ones that stop agreeing.
 */
function cityCivicBandsOf(district: PlacedDistrict): CityCivicBands {
  return cityCivicBands(cityContentBottom(district));
}

/** What this district's population is owed, from the shared rates. */
function cityCivicCapacity(district: PlacedDistrict): {
  readonly beds: number;
  readonly chairs: number;
} {
  return civicCapacityFor(district.frozen.residents);
}

/**
 * EVERY CIVIC PLATE IN CITY IS SIX TILES, and never the room's frontage.
 *
 * WHY NOT THE FRONTAGE. A plate is centred over the tiles it spans, so a plate as
 * wide as an eight-bed ward hangs its lettering EIGHT TILES into the district -
 * and the district is where the lot plates are. Measured with the ward plated by
 * its own frontage, sweeping every population from 8 to 140 and then 160, 200,
 * 250, 309, 400, 500, 700 and 1,000: 48 overprints, every one the same structural
 * pair - a lot plate four columns right and six rows above the hospital's sign,
 * `col + row` two apart, 1.2 to 8.4 px deep at office zoom. Campus takes none in
 * the same sweep; its bench row widens its whole shelf, so its ward's plate
 * centres over its own band rather than under someone else's lots.
 *
 * WHY SIX AND NOT FOUR. Four is the archive's width and would have been the
 * tidier borrowing, but a plate's width is what the sign resolver measures its
 * COUNTER against, and `OFFICE_TILE` is 16: four tiles are 102 px at close-up,
 * and `Hospital · 8 of 8` measures 124. Four would therefore have cost this view
 * a counter it can afford - the one rung the ladder gives up - on a room seventeen
 * columns wide. Six tiles are 154 px against City's longest rung at 137
 * (`Police station · 12`, `Bus stop · 16 of 16`), so every room here keeps its
 * count, and the same sweep at six is still clean in both views.
 *
 * Anchored at the room's own first column, the lettering sits over the way in -
 * the ward's aisle corner, the shelter, the shed's door - which is where a
 * building's name belongs anyway.
 */
const CITY_CIVIC_PLATE_TILES = 6;

/** The bus stop's width: the shelter, or its seat row if that is wider. */
function shelterCols(chairs: number): number {
  return Math.max(SHELTER_COLS, chairs);
}

/** How wide the hospital's band comes to at this bed count. */
function hospitalCols(beds: number): number {
  return HOSPITAL_WALL_COLS + beds * BED_WIDTH_TILES;
}

const PARK_BLOCK: IsoBlockSpec = {
  blockId: "park",
  cols: ISO_COURTYARD_COLS,
  rows: ISO_COURTYARD_ROWS,
};
const CAFE_BLOCK: IsoBlockSpec = {
  blockId: "cafe",
  cols: ISO_CAFE_COLS,
  rows: ISO_CAFE_ROWS,
};

/** Columns a row of `perRow` lots costs, aisles included. */
function colsForLots(perRow: number): number {
  return Math.ceil(perRow / LOTS_PER_GROUP) * GROUP_COLS;
}

/**
 * Where lot `index` stands: its building, and the doorway under it.
 *
 * Derived rather than stored. A block's rectangle and its `perRow` are what the
 * freezing has to carry; the lots inside follow from those two, so a lot cannot
 * drift out of step with the block that holds it.
 */
export function cityLotTiles(
  block: CityFrozenBlock,
  index: number,
): { readonly building: OfficeTilePos; readonly door: OfficeTilePos } {
  const lotCol = index % block.perRow;
  const lotRow = Math.floor(index / block.perRow);
  const group = Math.floor(lotCol / LOTS_PER_GROUP);
  const building: OfficeTilePos = {
    col: block.rect.col + group * GROUP_COLS + (lotCol % LOTS_PER_GROUP),
    row: block.rect.row + lotRow * LOT_ROWS,
  };
  return { building, door: { col: building.col, row: building.row + 1 } };
}

/**
 * The walkable street a lot's door opens onto: the aisle its PAIR shares.
 *
 * The neighbouring lot is a door too, and a door is a chair - blocked to
 * everyone but its own occupant. So "one to the right" is the wrong answer for
 * the left lot of a pair, and the aisle column is the right one for both.
 */
export function cityLotAisle(
  block: CityFrozenBlock,
  index: number,
): OfficeTilePos {
  const lotCol = index % block.perRow;
  const group = Math.floor(lotCol / LOTS_PER_GROUP);
  return {
    col: block.rect.col + group * GROUP_COLS + LOTS_PER_GROUP,
    row: block.rect.row + Math.floor(index / block.perRow) * LOT_ROWS + 1,
  };
}

/** What a block is FOR, before it has a rectangle. */
interface CityBlockNeed {
  readonly localId: string;
  readonly kind: CityFrozenBlock["kind"];
  readonly ownerAgentId: string | null;
  readonly memberAgentIds: ReadonlyArray<string>;
  readonly reserve: number;
}

interface CityDistrictWork {
  readonly hostKey: string;
  readonly hostId: string | null;
  readonly hqAgentId: string | null;
  readonly needs: ReadonlyArray<CityBlockNeed>;
}

interface CityPlacedBlock extends CityFrozenBlock {
  readonly districtIndex: number;
  readonly hostId: string | null;
}

interface LotGrid {
  readonly perRow: number;
  readonly lotRows: number;
}

function lotGridFor(
  members: number,
  reserve: number,
  widthBudget: number,
): LotGrid {
  const lots = Math.max(1, members + reserve);
  const maxPerRow = Math.max(
    1,
    Math.floor(widthBudget / GROUP_COLS) * LOTS_PER_GROUP,
  );
  const perRow = Math.min(maxPerRow, Math.max(1, Math.ceil(Math.sqrt(lots))));
  return { perRow, lotRows: Math.max(1, Math.ceil(lots / perRow)) };
}

function specFor(need: CityBlockNeed, widthBudget: number): IsoBlockSpec {
  const grid = lotGridFor(
    need.memberAgentIds.length,
    need.reserve,
    widthBudget,
  );
  return {
    blockId: need.localId,
    cols: colsForLots(grid.perRow),
    rows: grid.lotRows * LOT_ROWS,
  };
}

function needsFor(host: OfficeHostPopulation): ReadonlyArray<CityBlockNeed> {
  const needs: CityBlockNeed[] = [];
  if (host.hqAgentId !== null) {
    needs.push({
      localId: `hq/${host.hqAgentId}`,
      kind: "hq",
      ownerAgentId: host.hqAgentId,
      memberAgentIds: [host.hqAgentId],
      reserve: 0,
    });
  }
  for (const team of host.teams) {
    needs.push({
      localId: `team/${team.teamId}`,
      kind: "team",
      ownerAgentId: team.leadAgentId,
      memberAgentIds: team.memberAgentIds,
      reserve: TEAM_RESERVE_LOTS,
    });
  }
  const solos = host.solos.map((member) => member.agentId);
  const chunks = Math.max(1, Math.ceil(solos.length / SOLO_CHUNK_MEMBERS));
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    needs.push({
      localId: `solos/${chunk}`,
      kind: "solos",
      ownerAgentId: null,
      memberAgentIds: solos.slice(
        chunk * SOLO_CHUNK_MEMBERS,
        (chunk + 1) * SOLO_CHUNK_MEMBERS,
      ),
      reserve: SOLO_CHUNK_RESERVE,
    });
  }
  return needs;
}

function workFor(host: OfficeHostPopulation): CityDistrictWork {
  return {
    hostKey: isoHostKey(host.hostId),
    hostId: host.hostId,
    hqAgentId: host.hqAgentId,
    needs: needsFor(host),
  };
}

/** The districts to build: one for each computer, and any that already stands. */
function districtWork(
  hosts: ReadonlyArray<OfficeHostPopulation>,
  standing: ReadonlyArray<CityFrozenDistrict>,
): ReadonlyArray<CityDistrictWork> {
  const work = hosts.map(workFor);
  const peopled = new Set(work.map((district) => district.hostKey));
  for (const { hostId, hostKey } of standing) {
    if (peopled.has(hostKey)) continue;
    work.push({ hostKey, hostId, hqAgentId: null, needs: [] });
  }
  if (work.length === 0) {
    work.push({
      hostKey: isoHostKey(null),
      hostId: null,
      hqAgentId: null,
      needs: [
        {
          localId: "solos/0",
          kind: "solos",
          ownerAgentId: null,
          memberAgentIds: [],
          reserve: SOLO_CHUNK_RESERVE,
        },
      ],
    });
  }
  return work;
}

interface PlacedDistrict {
  readonly frozen: CityFrozenDistrict;
  readonly blocks: ReadonlyArray<CityPlacedBlock>;
  readonly work: CityDistrictWork;
  readonly districtIndex: number;
}

/**
 * THE WIDEST THE BANDS CAN EVER BE, which is what the budget has to clear.
 *
 * Read from `civicCapacityFor` at an impossible population rather than written
 * down, because the cap is that function's to own: `office-layout` says two to
 * eight beds and four to sixteen chairs, and a second copy of the eight here is
 * a number that goes stale silently the first time the rates move.
 *
 * IT IS THE CAP AND NOT THIS DISTRICT'S COUNT, and that is the point. A width
 * budget is FROZEN at the first plan, so a district sized for the twelve agents
 * it opened with would have no room for the eight-bed ward it owes at three
 * hundred - and its band would run out of its own column band into the district
 * beside it. Paying the cap once, up front, is what makes the bands safe under
 * append: the band's rows follow the population, its ceiling never does.
 */
const CITY_CIVIC_BAND_COLS = ((): number => {
  const cap = civicCapacityFor(Number.MAX_SAFE_INTEGER);
  return Math.max(
    hospitalCols(cap.beds),
    shelterCols(cap.chairs),
    WAREHOUSE_COLS,
  );
})();

function widthBudgetFor(work: CityDistrictWork): number {
  const loose = Number.MAX_SAFE_INTEGER;
  return Math.max(
    CITY_CIVIC_BAND_COLS,
    isoNearSquareWidth([
      PARK_BLOCK,
      CAFE_BLOCK,
      ...work.needs.map((need) => specFor(need, loose)),
    ]),
  );
}

interface PendingBlock {
  readonly spec: IsoBlockSpec;
  readonly kind: CityFrozenBlock["kind"];
  readonly ownerAgentId: string | null;
  readonly perRow: number;
}

/**
 * Places whatever this district does not already have, after whatever it does.
 *
 * The shelf cursor is the frozen part that matters: blocks already placed keep
 * their rectangles for ever, and the next one starts where the last plan
 * stopped. That is the whole of City's append-stability.
 *
 * New blocks go on tallest-first, which is the standard shelf heuristic and
 * costs nothing here: within one call every block is new, so ordering them
 * cannot move a block that already exists.
 */
interface PlaceDistrictArgs {
  readonly work: CityDistrictWork;
  /** What the last plan froze about this district, or `null` for a new one. */
  readonly known: CityFrozenDistrict | null;
  /** The district it had in the draft, which it is at least as wide as. */
  readonly drafted: CityFrozenDistrict | null;
  readonly knownBlocks: ReadonlyArray<CityFrozenBlock>;
  readonly districtIndex: number;
  /** Where a district with nothing frozen starts: right of the last one. */
  readonly fallbackCol: number;
}

function placeDistrict(args: PlaceDistrictArgs): PlacedDistrict {
  const { work, drafted, known, knownBlocks, districtIndex } = args;
  const widthBudget =
    known?.widthBudget ??
    Math.max(widthBudgetFor(work), drafted?.widthBudget ?? 0);
  const col = known?.col ?? args.fallbackCol;
  const originCol = col + ISO_DISTRICT_RING;
  const placed = new Map<string, CityPlacedBlock>();
  for (const block of knownBlocks) {
    placed.set(block.blockId, { ...block, districtIndex, hostId: work.hostId });
  }

  const pending: PendingBlock[] = [];
  const addPending = (
    spec: IsoBlockSpec,
    kind: CityFrozenBlock["kind"],
    ownerAgentId: string | null,
    perRow: number,
  ): void => {
    const blockId = `${work.hostKey}/${spec.blockId}`;
    if (placed.has(blockId)) return;
    pending.push({ spec: { ...spec, blockId }, kind, ownerAgentId, perRow });
  };
  addPending(PARK_BLOCK, "park", null, 0);
  addPending(CAFE_BLOCK, "cafe", null, 0);
  for (const need of work.needs) {
    const grid = lotGridFor(
      need.memberAgentIds.length,
      need.reserve,
      widthBudget,
    );
    addPending(
      specFor(need, widthBudget),
      need.kind,
      need.ownerAgentId,
      grid.perRow,
    );
  }
  pending.sort((left, right) => {
    // THE PARK FIRST, whatever its size, and this is a promise rather than a
    // preference. The district's entrance hangs on the courtyard's lobby tile,
    // `districtLane` promises that entrance stands ON the lane, and the kerb
    // contract asks for a road tile ONE STEP from the help desk's own door -
    // which IS that lobby tile, because the police station is the
    // reception that was already there.
    //
    // Measured before this line existed: the tallest-first order below put the
    // park wherever its height fell, and at a thousand agents the lobby landed
    // 59 columns from the lane, where `expectKerbPromise` wants 1. The comment
    // at `addPending` above already said the park went first; the sort was
    // quietly undoing it.
    if (left.kind !== right.kind) {
      if (left.kind === "park") return -1;
      if (right.kind === "park") return 1;
    }
    if (left.spec.rows !== right.spec.rows) {
      return right.spec.rows - left.spec.rows;
    }
    if (left.spec.cols !== right.spec.cols) {
      return right.spec.cols - left.spec.cols;
    }
    return left.spec.blockId < right.spec.blockId ? -1 : 1;
  });

  const packed = isoShelfPack(
    pending.map((entry) => entry.spec),
    widthBudget,
    originCol,
    known?.cursor ?? isoShelfStart(originCol, ISO_DISTRICT_RING),
  );
  for (const [index, rect] of packed.placed.entries()) {
    const entry = pending[index];
    placed.set(rect.blockId, {
      blockId: rect.blockId,
      hostKey: work.hostKey,
      kind: entry.kind,
      ownerAgentId: entry.ownerAgentId,
      rect: { col: rect.col, row: rect.row, cols: rect.cols, rows: rect.rows },
      perRow: entry.perRow,
      capacity: entry.perRow === 0 ? 0 : (rect.rows / LOT_ROWS) * entry.perRow,
      districtIndex,
      hostId: work.hostId,
    });
  }

  return {
    frozen: {
      hostKey: work.hostKey,
      hostId: work.hostId,
      col,
      widthBudget,
      cursor: packed.cursor,
      residents: Math.max(
        (known ?? drafted)?.residents ?? 0,
        cityDistrictAgents(work),
      ),
    },
    blocks: [...placed.values()],
    work,
    districtIndex,
  };
}

/** A block of more lots, for a district that has too few. */
function annexFor(
  district: PlacedDistrict,
  lots: number,
  index: number,
): { readonly block: CityPlacedBlock; readonly cursor: IsoShelfCursor } {
  const widthBudget = district.frozen.widthBudget;
  const grid = lotGridFor(lots, 0, widthBudget);
  const packed = isoShelfPack(
    [
      {
        blockId: `${district.frozen.hostKey}/annex/${index}`,
        cols: colsForLots(grid.perRow),
        rows: grid.lotRows * LOT_ROWS,
      },
    ],
    widthBudget,
    district.frozen.col + ISO_DISTRICT_RING,
    district.frozen.cursor,
  );
  const rect = packed.placed[0];
  return {
    block: {
      blockId: rect.blockId,
      hostKey: district.frozen.hostKey,
      kind: "solos",
      ownerAgentId: null,
      rect: { col: rect.col, row: rect.row, cols: rect.cols, rows: rect.rows },
      perRow: grid.perRow,
      capacity: grid.perRow * grid.lotRows,
      districtIndex: district.districtIndex,
      hostId: district.frozen.hostId,
    },
    cursor: packed.cursor,
  };
}

/**
 * A seat's name, from identities that OUTLIVE the current plan.
 *
 * The host, the block (a team id, an HQ occupant, a solo chunk) and the lot
 * index are all facts about who works where; the district's position in this
 * plan's host ordering is not. Naming a seat after that ordering meant a host
 * arriving earlier in the alphabet renamed every seat in every later district,
 * which threw away the seat book's claims and the frozen lot assignments and
 * moved people who had not moved.
 */
function seatIdOf(block: CityPlacedBlock, index: number): string {
  return [block.hostId ?? ISO_SEAT_ID_NONE, block.blockId, index].join("/");
}

/** Every lot of a block, by seat. */
function lotSeatIds(block: CityPlacedBlock): ReadonlyArray<string> {
  return Array.from({ length: block.capacity }, (_, index) =>
    seatIdOf(block, index),
  );
}

/** A free-lot cursor per block, so seating a thousand agents stays linear. */
class LotLedger {
  private readonly owners = new Map<string, string>();
  private readonly seats = new Map<string, string>();
  private readonly cursors = new Map<string, number>();

  take(agentId: string, seatId: string): boolean {
    if (this.owners.has(seatId) || this.seats.has(agentId)) return false;
    this.owners.set(seatId, agentId);
    this.seats.set(agentId, seatId);
    return true;
  }

  hasSeat(agentId: string): boolean {
    return this.seats.has(agentId);
  }

  firstFree(block: CityPlacedBlock): string | null {
    let cursor = this.cursors.get(block.blockId) ?? 0;
    while (cursor < block.capacity) {
      const seatId = seatIdOf(block, cursor);
      if (!this.owners.has(seatId)) {
        this.cursors.set(block.blockId, cursor);
        return seatId;
      }
      cursor += 1;
    }
    this.cursors.set(block.blockId, cursor);
    return null;
  }

  assignments(): ReadonlyMap<string, string> {
    return this.seats;
  }

  ownerOf(seatId: string): string | null {
    return this.owners.get(seatId) ?? null;
  }
}

interface CityPack {
  readonly districts: ReadonlyArray<PlacedDistrict>;
  readonly ledger: LotLedger;
  readonly skyline: Skyline;
  readonly cols: number;
  readonly rows: number;
}

/** Storeys for an agent with this many messages in the picture. */
function storeysFor(activity: number): number {
  return (
    CITY_MIN_STOREYS +
    Math.min(
      CITY_MAX_STOREYS - CITY_MIN_STOREYS,
      Math.floor(activity / STOREYS_PER_ACTIVITY),
    )
  );
}

interface Skyline {
  readonly storeysBySeatId: ReadonlyMap<string, number>;
  readonly spireSeatIds: ReadonlySet<string>;
}

/** How tall the building of every seat stands, and which carry the spire. */
function skylineOf(
  seatIds: Iterable<string>,
  ownerOf: (seatId: string) => string | null,
  facts: OfficeFacts,
): Skyline {
  const hqIds = new Set(facts.partition.hosts.map((host) => host.hqAgentId));
  const storeysBySeatId = new Map<string, number>();
  const spireSeatIds = new Set<string>();
  for (const seatId of seatIds) {
    const agentId = ownerOf(seatId);
    // The corner office is the tallest thing on the skyline whatever it has
    // been doing; the spire on it is what says which one it is.
    if (agentId !== null && hqIds.has(agentId)) {
      storeysBySeatId.set(seatId, CITY_MAX_STOREYS);
      spireSeatIds.add(seatId);
      continue;
    }
    const activity =
      agentId === null ? 0 : (facts.activityById.get(agentId) ?? 0);
    storeysBySeatId.set(seatId, storeysFor(activity));
  }
  return { storeysBySeatId, spireSeatIds };
}

function districtsByHost(
  districts: ReadonlyArray<CityFrozenDistrict>,
): ReadonlyMap<string, CityFrozenDistrict> {
  return new Map(districts.map((district) => [district.hostKey, district]));
}

function blocksByHost(
  blocks: ReadonlyArray<CityFrozenBlock>,
): ReadonlyMap<string, ReadonlyArray<CityFrozenBlock>> {
  const byHost = new Map<string, CityFrozenBlock[]>();
  for (const block of blocks) {
    const bucket = byHost.get(block.hostKey);
    if (bucket === undefined) byHost.set(block.hostKey, [block]);
    else bucket.push(block);
  }
  return byHost;
}

/**
 * The whole packing: districts, lots, who is in which, and how tall each
 * building stands. `plan` dresses this; `measure` reads its size and stops.
 *
 * Seating is three passes, in this order and for this reason: a seat the book
 * says is SPOKEN FOR is never handed to anybody else; an agent that was planned
 * before keeps the lot it had, or the whole point of freezing is lost; and only
 * then does an arrival get the first free lot in the block it belongs to.
 */
function placeAllDistricts(
  input: OfficePlanInput,
  previous: CityFrozen | null,
  draft: CityFrozen | null,
): ReadonlyArray<PlacedDistrict> {
  const before = previous?.districts ?? [];
  const drafted = (draft?.districts ?? []).filter((one) => one.residents > 0);
  const knownByHost = districtsByHost(before);
  const draftedByHost = districtsByHost(drafted);
  const knownBlocks = blocksByHost(previous?.blocks ?? []);
  // A district whose band is not frozen yet opens to the right of every band
  // that is, which is what lets a NEW host appear without moving an old one.
  let fallbackCol = Math.max(0, ...before.map(rightEdgeOf));
  const districts: PlacedDistrict[] = [];
  const works = districtWork(
    input.partition.hosts,
    previous === null ? drafted : before,
  );
  for (const [districtIndex, work] of works.entries()) {
    const known = knownByHost.get(work.hostKey) ?? null;
    const district = placeDistrict({
      work,
      known,
      drafted: draftedByHost.get(work.hostKey) ?? null,
      knownBlocks: knownBlocks.get(work.hostKey) ?? [],
      districtIndex,
      fallbackCol,
    });
    districts.push(district);
    if (known === null) fallbackCol = rightEdgeOf(district.frozen);
  }
  return districts;
}

/** Where the next district may start: past this band and its dead columns. */
function rightEdgeOf(district: CityFrozenDistrict): number {
  return (
    district.col +
    district.widthBudget +
    ISO_DISTRICT_RING * 2 +
    ISO_DISTRICT_GAP
  );
}

/**
 * The team a block is for while it is there, or `null` for a block that is
 * anybody's: one of no team, or one whose team is not there now.
 */
function teamHolding(
  partition: OfficePopulation,
  { hostKey, kind, ownerAgentId }: CityFrozenBlock,
): string | null {
  if (kind !== "team" || ownerAgentId === null) return null;
  const team = partition.teamOf(ownerAgentId);
  if (team?.teamId !== ownerAgentId) return null;
  return isoHostKey(team.hostId) === hostKey ? ownerAgentId : null;
}

/**
 * The lots people were last at, the ones the book has already spoken for, and the
 * ones the last plan froze, each as long as its agent is on that computer.
 *
 * An HQ block's lot is for its HQ alone, and an HQ takes no other. Nobody comes to
 * a lot in the block of another team that is there: only whoever has been at one and
 * still has it stays.
 */
function honourExistingSeats(
  input: OfficePlanInput,
  districts: ReadonlyArray<PlacedDistrict>,
  previous: CityFrozen | null,
  ledger: LotLedger,
): void {
  const { partition } = input;
  const blockOf = new Map(
    districts
      .flatMap((district) => district.blocks)
      .flatMap((block) =>
        lotSeatIds(block).map((seatId) => [seatId, block] as const),
      ),
  );
  const claim = (agentId: string, seatId: string): void => {
    const member = partition.members.get(agentId);
    const block = blockOf.get(seatId);
    if (member === undefined || block?.hostId !== member.hostId) return;
    const hqOfLot = block.kind === "hq" ? block.ownerAgentId : null;
    const hq = member.agentClass === "hq" ? agentId : null;
    if (hqOfLot !== hq) return;
    const team = teamHolding(partition, block);
    const stays =
      previous?.seatIdByAgentId.get(agentId) === seatId &&
      input.placesHad.get(seatId)?.includes(agentId) === true;
    if (team === null || team === officeGroupOf(partition, agentId) || stays) {
      ledger.take(agentId, seatId);
    }
  };
  for (const [seatId, agentId] of officeSeatClaims(input)) {
    claim(agentId, seatId);
  }
  for (const [agentId, seatId] of previous?.seatIdByAgentId ?? []) {
    claim(agentId, seatId);
  }
}

/** The first free lot in any of these blocks, in their order. */
function firstFreeLotIn(
  blocks: ReadonlyArray<CityPlacedBlock>,
  ledger: LotLedger,
): string | null {
  for (const block of blocks) {
    const spare = ledger.firstFree(block);
    if (spare !== null) return spare;
  }
  return null;
}

/**
 * Everyone still standing, after the frozen lots have been handed back.
 *
 * An arrival tries its own block first, then the blocks of no team, and then those
 * of the teams that are away. Who finds none is reported as unseated.
 */
function seatArrivals(
  input: OfficePlanInput,
  districts: ReadonlyArray<PlacedDistrict>,
  ledger: LotLedger,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const { partition } = input;
  const unseatedByHost = new Map<string, string[]>();
  const noted = new Set<string>();
  const noteUnseated = (hostKey: string, agentId: string): void => {
    if (noted.has(agentId)) return;
    noted.add(agentId);
    const bucket = unseatedByHost.get(hostKey);
    if (bucket === undefined) unseatedByHost.set(hostKey, [agentId]);
    else bucket.push(agentId);
  };
  const present = new Set(input.agents.map((agent) => agent.id));
  for (const district of districts) {
    const byBlockId = new Map(
      district.blocks.map((block) => [block.blockId, block]),
    );
    const ofNoTeam = district.blocks.filter((block) => block.kind === "solos");
    const ofTeamsAway = district.blocks.filter(
      (block) =>
        block.kind === "team" && teamHolding(partition, block) === null,
    );
    for (const need of district.work.needs) {
      const own = byBlockId.get(`${district.frozen.hostKey}/${need.localId}`);
      for (const agentId of need.memberAgentIds) {
        if (!present.has(agentId) || ledger.hasSeat(agentId)) continue;
        const mine = own === undefined ? null : ledger.firstFree(own);
        if (mine !== null && ledger.take(agentId, mine)) continue;
        const spare =
          firstFreeLotIn(ofNoTeam, ledger) ??
          firstFreeLotIn(ofTeamsAway, ledger);
        if (spare !== null && ledger.take(agentId, spare)) continue;
        noteUnseated(district.frozen.hostKey, agentId);
      }
    }
  }
  // The partition is built from the same agent set, so anybody still missing
  // here is the reparenting-cycle case rather than an expected one.
  for (const agent of input.agents) {
    if (ledger.hasSeat(agent.id)) continue;
    noteUnseated(isoHostKey(agent.hostId), agent.id);
  }
  return unseatedByHost;
}

/** What each district of a city opened now for these people has, HQs aside. */
function lotNeeds(hosts: ReadonlyArray<OfficeHostPopulation>): OfficeDeskNeeds {
  return new Map(
    hosts.map((host): [string | null, OfficeDeskNeed] => {
      const work = workFor(host);
      const widthBudget = widthBudgetFor(work);
      const lots = work.needs
        .filter((need) => need.kind !== "hq")
        .map((need) => {
          const members = need.memberAgentIds.length;
          const grid = lotGridFor(members, need.reserve, widthBudget);
          return grid.perRow * grid.lotRows;
        });
      const desks = lots.reduce((sum, count) => sum + count, 0);
      // A lot to spare is a dark building, and says nothing in words.
      return [host.hostId, { desks, spareRows: 0 }];
    }),
  );
}

function lotsIn(blocks: ReadonlyArray<CityFrozenBlock>): number {
  return blocks.reduce((sum, block) => sum + block.capacity, 0);
}

/**
 * How many lots a district is short of: of the ones for anybody, and of all it
 * had in the draft. The corner office of a head who has gone since is one of
 * those, and becomes a lot for anybody.
 */
function lotsMissing(
  { blocks, frozen }: PlacedDistrict,
  toHave: ReadonlyMap<string | null, number>,
  draft: CityFrozen | null,
): number {
  const forAnybody = lotsIn(blocks.filter((block) => block.kind !== "hq"));
  const drafted = lotsIn(
    (draft?.blocks ?? []).filter((block) => block.hostKey === frozen.hostKey),
  );
  return Math.max(
    (toHave.get(frozen.hostId) ?? 0) - forAnybody,
    drafted - lotsIn(blocks),
  );
}

/**
 * An annex, appended at the end, for each district with fewer lots than it has to
 * have, or with none that whoever is still standing may take. They get theirs in
 * it, and it has as many to spare as any block of solos.
 */
function growDistricts(
  districts: ReadonlyArray<PlacedDistrict>,
  unseatedByHost: ReadonlyMap<string, ReadonlyArray<string>>,
  missingFrom: (district: PlacedDistrict) => number,
  ledger: LotLedger,
): ReadonlyArray<PlacedDistrict> {
  return districts.map((district) => {
    const mine = unseatedByHost.get(district.frozen.hostKey) ?? [];
    const standing = mine.length > 0 ? mine.length + SOLO_CHUNK_RESERVE : 0;
    const missing = Math.max(missingFrom(district), standing);
    if (missing <= 0) return district;
    const annexIndex = district.blocks.filter((block) =>
      block.blockId.includes("/annex/"),
    ).length;
    const annex = annexFor(district, missing, annexIndex);
    for (const agentId of mine) {
      const seatId = ledger.firstFree(annex.block);
      if (seatId === null) break;
      ledger.take(agentId, seatId);
    }
    return {
      ...district,
      blocks: [...district.blocks, annex.block],
      frozen: { ...district.frozen, cursor: annex.cursor },
    };
  });
}

/** How much world the districts need, headroom aside. */
function extentOf(districts: ReadonlyArray<PlacedDistrict>): {
  readonly cols: number;
  readonly rows: number;
} {
  let cols = 1;
  let rows = 1;
  for (const district of districts) {
    cols = Math.max(
      cols,
      district.frozen.col + district.frozen.widthBudget + ISO_DISTRICT_RING * 2,
    );
    // THE BANDS, not the packer's bottom: the civic quarter is laid under
    // everything placed, so the world has to come down to IT.
    rows = Math.max(rows, cityCivicBandsOf(district).rows);
  }
  return { cols, rows };
}

function packCity(input: OfficePlanInput): CityPack {
  const previous = readCityFrozen(input.previous);
  const draft = readCityFrozen(input.draft);
  const placed = placeAllDistricts(input, previous, draft);
  const ledger = new LotLedger();
  honourExistingSeats(input, placed, previous, ledger);
  const toHave = desksToHave(input.partition, lotNeeds);
  const districts = growDistricts(
    placed,
    seatArrivals(input, placed, ledger),
    (district) => lotsMissing(district, toHave, draft),
    ledger,
  );
  const skyline = skylineOf(
    districts.flatMap((district) => district.blocks.flatMap(lotSeatIds)),
    (seatId) => ledger.ownerOf(seatId),
    input,
  );
  return { districts, ledger, skyline, ...extentOf(districts) };
}

function originOf(world: { readonly rows: number }): IsoOrigin {
  return { rows: world.rows, stackHeight: CITY_STACK_HEIGHT };
}

/**
 * Where a building is PAINTED. It is centred on its occupant's own anchor - the
 * door tile's foot, which is where the scene stands the character - and rises
 * from its lot's corner, so its clickable box is neither the lot nor the door
 * but the column the painter draws between them.
 */
function buildingBoxOf(
  origin: IsoOrigin,
  building: OfficeTilePos,
  door: OfficeTilePos,
  storeys: number,
): OfficeRect {
  return isoCityBuildingBox(
    isoProjectAt(origin, building.col, building.row),
    isoProjectAt(origin, door.col + 0.5, door.row + 1).x,
    storeys,
  );
}

interface CityBuild {
  readonly build: IsoDistrictBuild;
  readonly desks: ReadonlyArray<OfficeDesk>;
  readonly seats: ReadonlyArray<OfficeSeat>;
}

interface CityCivicArgs {
  readonly hostId: string | null;
  readonly floorIndex: number;
  readonly origin: IsoOrigin;
  readonly bounds: OfficeTileRect;
  readonly bands: CityCivicBands;
  readonly beds: number;
  readonly chairs: number;
  readonly courtyard: IsoCourtyardBuild;
}

interface CityCivic {
  readonly rooms: ReadonlyArray<OfficeCivicRoom>;
  readonly seats: ReadonlyArray<OfficeSeat>;
  readonly props: ReadonlyArray<OfficeProp>;
  readonly blocked: ReadonlyArray<OfficeTilePos>;
  readonly signs: ReadonlyArray<OfficeSign>;
  readonly road: OfficeRoad;
}

/**
 * The district's four rooms, in the city's own words.
 *
 * `Hospital` is a ward with a cross over every bed, `Bus stop` a shelter with its
 * seats on the pavement, `Warehouse` the archive's door, and `Police station` the
 * reception that was already there - the help desk is that counter
 * rather than a second one beside it. The first three are bands at the district's
 * foot, in that order; the fourth is up in the park. See the geometry block above
 * for why each is where it is.
 */
function buildCityCivic(args: CityCivicArgs): CityCivic {
  const { hostId, floorIndex, origin, bands } = args;
  const firstCol = args.bounds.col + ISO_DISTRICT_RING;
  const road = districtLane(args.bounds);
  const blocked: OfficeTilePos[] = [];
  const props: OfficeProp[] = [];
  const seats: OfficeSeat[] = [];
  const boxAt = (tile: OfficeTilePos, sprite: OfficeSpriteName): OfficeRect =>
    isoFurnitureBox(isoProjectAt(origin, tile.col, tile.row), { name: sprite });

  // ---- Hospital: a wall with a cross on it, beds behind, aisle open ----- //
  const wardId = civicRoomIdOf(hostId, "infirmary");
  const wardCols = hospitalCols(args.beds);
  const wardRow = bands.hospitalRow;
  for (let col = firstCol; col < firstCol + wardCols; col += 1) {
    blocked.push({ col, row: wardRow });
  }
  // The aisle column stays OPEN below the corner, as Campus's does: the door is
  // in it, and a wall there would leave whoever came through facing a bed with
  // nowhere to step.
  const wardDoor: OfficeTilePos = { col: firstCol, row: wardRow + 1 };
  for (let index = 0; index < args.beds; index += 1) {
    const tile: OfficeTilePos = {
      col: firstCol + HOSPITAL_WALL_COLS + index * BED_WIDTH_TILES,
      row: wardRow + 1,
    };
    // ONE CROSS PER BED, on the wall tile directly above it, and drawn OVER the
    // wall piece there - both stand in `standing`, sorted by y, and a cross
    // hangs sixteen px lower than a wall. So a ward reads as a wall with as many
    // crosses on it as it has beds. Never on the aisle column: that corner is
    // where the plate hangs, and a plate over a cross is two things in one
    // fourteen-px band.
    props.push({
      sprite: { name: "hospital-roof-cross" },
      tile: { col: tile.col, row: wardRow },
    });
    for (let offset = 0; offset < BED_WIDTH_TILES; offset += 1) {
      blocked.push({ col: tile.col + offset, row: tile.row });
    }
    props.push({ sprite: { name: "bed-iso" }, tile });
    seats.push(
      civicSeat({
        seatId: `${wardId}/${String(index)}`,
        civicRoomId: wardId,
        kind: "bed",
        tile,
        widthTiles: BED_WIDTH_TILES,
        floorIndex,
        hostId,
        hitBox: boxAt(tile, "bed-iso"),
      }),
    );
  }

  // ---- Bus stop: a shelter at the lane, its seats in front of it ------- //
  const stopId = civicRoomIdOf(hostId, "waiting-room");
  const shelterRow = bands.shelterRow;
  for (let col = firstCol; col < firstCol + SHELTER_COLS; col += 1) {
    blocked.push({ col, row: shelterRow });
  }
  props.push({
    sprite: { name: "bus-shelter" },
    tile: { col: firstCol, row: shelterRow },
  });
  for (let index = 0; index < args.chairs; index += 1) {
    // IN FRONT OF THE SHELTER, on the pavement: the shelter's own tiles are
    // furniture nobody stands on, and a seat is somewhere a body goes.
    const tile: OfficeTilePos = { col: firstCol + index, row: shelterRow + 1 };
    props.push({ sprite: { name: "lounge-chair-iso" }, tile });
    seats.push(
      civicSeat({
        seatId: `${stopId}/${String(index)}`,
        civicRoomId: stopId,
        kind: "lounge",
        tile,
        widthTiles: 1,
        floorIndex,
        hostId,
        hitBox: boxAt(tile, "lounge-chair-iso"),
      }),
    );
  }

  // ---- Warehouse: the archive's door, at the quarter's foot ------------- //
  const recordsId = civicRoomIdOf(hostId, "archive");
  const shed: OfficeTileRect = {
    col: firstCol,
    row: bands.shedRow,
    cols: WAREHOUSE_COLS,
    rows: WAREHOUSE_ROWS,
  };
  for (let col = shed.col; col < shed.col + shed.cols; col += 1) {
    blocked.push({ col, row: shed.row });
  }
  const recordsDoor: OfficeTilePos = {
    col: shed.col,
    row: shed.row + shed.rows - 1,
  };
  props.push({ sprite: { name: "warehouse-door-iso" }, tile: recordsDoor });

  // ---- Police station: the reception, re-read as a civic room ------ //
  const deskId = civicRoomIdOf(hostId, "help-desk");
  const counter = args.courtyard.receptionTile;
  // ONE STEP OFF THE ENTRANCE, the way Campus's is: the district's entrance
  // stands ON the lane and no civic door may be a road tile, so the door is the
  // lobby tile inside it and the entrance is the kerb.
  const deskDoor = args.courtyard.lobbyTile;
  const deskKerb: OfficeTilePos = { col: args.bounds.col, row: deskDoor.row };

  const rooms: ReadonlyArray<OfficeCivicRoom> = [
    {
      civicRoomId: wardId,
      kind: "infirmary",
      bounds: {
        col: firstCol,
        row: wardRow,
        cols: wardCols,
        rows: HOSPITAL_ROWS,
      },
      doorTile: wardDoor,
      signTile: { col: firstCol, row: wardRow },
      name: "Hospital",
      seatIds: seats
        .filter((seat) => seat.civicRoomId === wardId)
        .map((seat) => seat.seatId),
      floorIndex,
      enclosure: "walled",
      // The lane tile beside the ward's own door, one step from it.
      kerbTile: { col: args.bounds.col, row: wardDoor.row },
    },
    {
      civicRoomId: stopId,
      kind: "waiting-room",
      bounds: {
        col: firstCol,
        row: shelterRow,
        cols: shelterCols(args.chairs),
        rows: SHELTER_ROWS,
      },
      // The pavement in front of the shelter, which is where a queue stands.
      doorTile: { col: firstCol, row: shelterRow + 1 },
      signTile: { col: firstCol, row: shelterRow },
      name: "Bus stop",
      seatIds: seats
        .filter((seat) => seat.civicRoomId === stopId)
        .map((seat) => seat.seatId),
      floorIndex,
      // OPEN: a shelter and a row of chairs on a pavement. Nothing here is a
      // building, and the tiles the seats stand on are walkable street.
      enclosure: "open",
      // Nobody is collected from a bus stop.
      kerbTile: null,
    },
    {
      civicRoomId: deskId,
      kind: "help-desk",
      bounds: { col: counter.col, row: counter.row, cols: 2, rows: 1 },
      doorTile: deskDoor,
      signTile: deskKerb,
      name: "Police station",
      // Standing at a counter is not sitting down, so it carries no seats.
      seatIds: [],
      floorIndex,
      // OPEN: these bounds ARE the reception counter, two tiles of furniture in
      // the middle of an open park.
      enclosure: "open",
      kerbTile: deskKerb,
    },
    {
      civicRoomId: recordsId,
      kind: "archive",
      bounds: shed,
      doorTile: recordsDoor,
      signTile: { col: shed.col, row: shed.row },
      name: "Warehouse",
      seatIds: [],
      floorIndex,
      // WALLED: a shed is a building, and its bounds carry its own back wall.
      enclosure: "walled",
      // Nothing drives to the archive.
      kerbTile: null,
    },
  ];

  const signs: ReadonlyArray<OfficeSign> = rooms.map((room) => ({
    kind: "civic",
    tile: room.signTile,
    widthTiles: CITY_CIVIC_PLATE_TILES,
    text: room.name,
    ownerAgentId: null,
    hostId,
    agentIds: [],
    civicRoomId: room.civicRoomId,
  }));

  return { rooms, seats, props, blocked, signs, road };
}

function buildDistrict(district: PlacedDistrict, pack: CityPack): CityBuild {
  const floorIndex = district.districtIndex;
  const park = district.blocks.find((block) => block.kind === "park");
  const cafeBlock = district.blocks.find((block) => block.kind === "cafe");
  if (park === undefined || cafeBlock === undefined) {
    throw new Error("city district lost its amenities");
  }
  const courtyard = buildIsoCourtyard({
    col: park.rect.col,
    row: park.rect.row,
    floorIndex,
    name: "Park",
    // THE PARK IS UNCHANGED. City's waiting room is the bus shelter at the
    // kerb, because a city is where a vehicle pulls up and a citizen waits at
    // the street - so these benches stay furniture, and stay two.
    benches: ISO_COURTYARD_BENCHES,
    seatIdAt: () => null,
  });
  const cafe = buildIsoCafe({
    col: cafeBlock.rect.col,
    row: cafeBlock.rect.row,
    floorIndex,
    name: "Cafe",
  });

  // The skyline is raised before a single building is built, so the plan can
  // say where each one is PAINTED while it is still laying them out.
  const origin = originOf(pack);

  const rooms: OfficeRoom[] = [];
  const desks: OfficeDesk[] = [];
  const seats: OfficeSeat[] = [];
  const blocked: OfficeTilePos[] = [];
  for (const block of district.blocks) {
    if (block.capacity === 0) continue;
    let visitTile: OfficeTilePos | null = null;
    for (let index = 0; index < block.capacity; index += 1) {
      const tiles = cityLotTiles(block, index);
      blocked.push(tiles.building, tiles.door);
      const seatId = seatIdOf(block, index);
      const storeys =
        pack.skyline.storeysBySeatId.get(seatId) ?? CITY_MIN_STOREYS;
      const seat: OfficeSeat = {
        seatId,
        kind: "desk",
        deskTile: tiles.building,
        chairTile: tiles.door,
        facing: "down",
        hitTiles: { width: 1, height: LOT_ROWS },
        hitBox: buildingBoxOf(origin, tiles.building, tiles.door, storeys),
        floorIndex,
        roomId: block.blockId,
        hostId: block.hostId,
        manager: block.kind === "hq",
        civicRoomId: null,
      };
      seats.push(seat);
      const agentId = pack.ledger.ownerOf(seatId);
      if (agentId !== null) desks.push({ ...seat, agentId });
      // The street beside the block's first door: a visit is a call on the
      // block, and the pavement outside it is where you wait.
      if (visitTile === null) visitTile = cityLotAisle(block, index);
    }
    const signTile: OfficeTilePos = {
      col: block.rect.col,
      row: block.rect.row,
    };
    rooms.push({
      // A block is named by its own id rather than by a lead: a solos block and
      // an annex have no lead, and `roomId` still has to resolve to a room.
      rootAgentId: block.blockId,
      name: "",
      bounds: block.rect,
      doorTile: cityLotAisle(block, 0),
      signTile,
      pods: [],
      visitTile,
    });
  }

  const bands = cityCivicBandsOf(district);
  const bounds: OfficeTileRect = {
    col: district.frozen.col,
    row: 0,
    cols: district.frozen.widthBudget + ISO_DISTRICT_RING * 2,
    rows: bands.rows,
  };
  const capacity = cityCivicCapacity(district);
  const civic = buildCityCivic({
    hostId: district.frozen.hostId,
    floorIndex,
    origin,
    bounds,
    bands,
    beds: capacity.beds,
    chairs: capacity.chairs,
    courtyard,
  });
  const build: IsoDistrictBuild = {
    hostId: district.frozen.hostId,
    bounds,
    courtyard,
    cafe,
    rooms,
    props: [...courtyard.props, ...cafe.props, ...civic.props],
    blocked: [...blocked, ...civic.blocked],
    spots: [],
    signs: civic.signs,
    civic: civic.rooms,
    road: civic.road,
  };
  return { build, desks, seats: [...seats, ...civic.seats] };
}

export function planCity(input: OfficePlanInput): OfficeLayout {
  const pack = packCity(input);
  const builds = pack.districts.map((district) =>
    buildDistrict(district, pack),
  );
  const grid: IsoGrid = isoBlankGrid(pack.cols, pack.rows);
  for (const built of builds) isoPaintDistrict(grid, built.build);

  const desks = new Map<string, OfficeDesk>();
  const seats = new Map<string, OfficeSeat>();
  const rooms: OfficeRoom[] = [];
  const props: OfficeProp[] = [];
  const signs: OfficeSign[] = [];
  const floors: OfficeFloor[] = [];
  for (const [floorIndex, built] of builds.entries()) {
    for (const seat of built.seats) seats.set(seat.seatId, seat);
    for (const desk of built.desks) {
      desks.set(desk.agentId, desk);
      seats.set(desk.seatId, desk);
    }
    rooms.push(...built.build.rooms);
    props.push(...built.build.props);
    signs.push(...built.build.signs, isoHostSign(built.build));
    floors.push(isoFloorOf({ build: built.build, floorIndex, grid }));
  }
  for (const floor of floors) {
    for (const sign of floor.areaSigns) {
      signs.push({
        kind: "area",
        tile: sign.signTile,
        widthTiles: ISO_SIGN_WIDTH_TILES,
        text: sign.name,
        ownerAgentId: null,
        hostId: floor.hostId,
        agentIds: [],
        civicRoomId: null,
      });
    }
  }

  const frozen: CityFrozen = {
    kind: "city",
    index: buildIsoIndex({
      props,
      rooms,
      floors,
      spots: floors.flatMap((floor) => floor.errandSpots),
    }),
    districts: pack.districts.map((district) => district.frozen),
    blocks: pack.districts.flatMap((district) => district.blocks),
    seatIdByAgentId: pack.ledger.assignments(),
    storeysBySeatId: pack.skyline.storeysBySeatId,
    spireSeatIds: pack.skyline.spireSeatIds,
    stackHeight: CITY_STACK_HEIGHT,
  };

  const layout: OfficeLayout = {
    view: "city",
    cols: pack.cols,
    rows: pack.rows,
    desks,
    seats,
    signs,
    rooms,
    floors,
    doorTile: floors[0].doorTile,
    lobbyTile: floors[0].lobbyTile,
    props,
    walkable: grid.walkable,
    frozen,
    // Lots are frozen and blocks append, so nothing ever moves: growth adds
    // rows to the world, and rows move the projected ORIGIN, not a tile.
    shiftFromPrevious: null,
    stable: true,
  };
  return letterCity(layout, frozen, input);
}

/**
 * Names every block after whoever has a lot on it now. Solo lots have no plate:
 * a street of them is not a group anybody leads.
 */
function letterCity(
  layout: OfficeLayout,
  frozen: CityFrozen,
  facts: OfficeFacts,
): OfficeLayout {
  return isoLetterRooms(layout, facts, {
    plannedFor: new Map(
      frozen.blocks.map((block) => [block.blockId, block.ownerAgentId]),
    ),
    soloRoomName: () => "Solo lots",
    platesSolos: false,
  });
}

/**
 * Whether a district's HQ now belongs in its corner office, or somebody would come
 * to a lot in the block of another team.
 */
function cityOwesPlan(
  layout: OfficeLayout,
  { partition }: OfficeFacts,
  comingTo: ReadonlyMap<string, OfficeSeat>,
): boolean {
  const hqStandsElsewhere = partition.hosts.some(
    ({ hqAgentId }) =>
      hqAgentId !== null && layout.desks.get(hqAgentId)?.manager !== true,
  );
  if (hqStandsElsewhere) return true;
  const teamAt = new Map(
    readCityFrozen(layout)?.blocks.map((block) => [
      block.blockId,
      teamHolding(partition, block),
    ]),
  );
  return [...comingTo].some(([agentId, { roomId }]) => {
    const team = teamAt.get(roomId ?? "") ?? null;
    return team !== null && team !== officeGroupOf(partition, agentId);
  });
}

/**
 * The same city with every block named and every building as tall as the
 * picture says NOW, and the spire on whoever has the corner office. Nobody
 * moves and nothing is laid out again.
 */
function redressCity(layout: OfficeLayout, facts: OfficeFacts): OfficeLayout {
  const frozen = readCityFrozen(layout);
  if (frozen === null) return layout;
  const lettered = letterCity(layout, frozen, facts);
  const ownerBySeatId = new Map(
    Array.from(frozen.seatIdByAgentId, ([agentId, seatId]) => [
      seatId,
      agentId,
    ]),
  );
  const skyline = skylineOf(
    frozen.storeysBySeatId.keys(),
    (seatId) => ownerBySeatId.get(seatId) ?? null,
    facts,
  );
  const changed = Array.from(skyline.storeysBySeatId).filter(
    ([seatId, storeys]) =>
      storeys !== frozen.storeysBySeatId.get(seatId) ||
      skyline.spireSeatIds.has(seatId) !== frozen.spireSeatIds.has(seatId),
  );
  if (changed.length === 0) return lettered;
  const origin = originOf(layout);
  const seats = new Map(layout.seats);
  const desks = new Map(layout.desks);
  for (const [seatId, storeys] of changed) {
    const seat = seats.get(seatId);
    if (seat === undefined) continue;
    const { deskTile, chairTile } = seat;
    const hitBox = buildingBoxOf(origin, deskTile, chairTile, storeys);
    seats.set(seatId, { ...seat, hitBox });
    const agentId = ownerBySeatId.get(seatId);
    if (agentId !== undefined) desks.set(agentId, { ...seat, hitBox, agentId });
  }
  return { ...lettered, seats, desks, frozen: { ...frozen, ...skyline } };
}

/** The lots to spare. An HQ's lot is for its HQ alone and never stands empty. */
function spareLots(
  layout: OfficeLayout,
  facts: OfficeFacts,
  loans: OfficeDeskLoans,
): OfficeSpareDesks {
  const { partition } = facts;
  return chooseSpareDesks(layout, partition, {
    desks: [...layout.seats.values()].filter(
      (seat) => seat.civicRoomId === null && !seat.manager,
    ),
    loans,
    needs: lotNeeds(officeHostsNow(partition)),
    buildingOf: (desk) => desk.hostId,
    isBeside: (desk, peopled) => peopled.has(desk.roomId),
    middleOf: (desk) => desk.deskTile.col,
  });
}

export function measureCity(input: OfficePlanInput): OfficeSize {
  const pack = packCity(input);
  return {
    width: (pack.cols + pack.rows) * ISO_HALF_WIDTH,
    height:
      (pack.cols + pack.rows) * ISO_HALF_HEIGHT +
      CITY_STACK_HEIGHT +
      OFFICE_CHARACTER_HEIGHT,
  };
}

export const CITY_VIEW: OfficeView = {
  id: "city",
  label: "City",
  description:
    "A team is a city block and an agent is a building; height is how busy it has been, and lit windows are status.",
  plan: planCity,
  owesPlan: cityOwesPlan,
  redress: redressCity,
  spareDesks: spareLots,
  measure: measureCity,
  painter: ISO_PAINTER,
};
