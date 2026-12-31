/**
 * Recompute desks from the agent set. Stored coordinates would strand desks
 * after creation, archival or reparenting. Place families left to right
 * with the creator at the head.
 *
 * HOSTS ARE FLOORS. Messaging is host-local, so each storey has its own
 * entrance, lobby, reception and clock. Storeys share a wall row without
 * a walkable connection.
 *
 * NESTING IS WALLS. Each root's cabin encloses its subtree. A wall cap
 * sits above the sign face, with side walls and one bottom door. Corridors
 * separate cabins and bands. An aisle runs inside the outer wall and the
 * lobby sits just inside the centred bottom entrance.
 *
 * Reserve plant space in every 5×3 slot so adding a manager's plant
 * cannot shift neighbouring desks. Each two-tile desk has a chair below
 * its left tile and an aisle row for access from below.
 */
import type {
  OfficeAgentInput,
  OfficeAmenity,
  OfficeAmenityKind,
  OfficeAreaSign,
  OfficeCivicKind,
  OfficeCivicRoom,
  OfficeDesk,
  OfficeErrandSpot,
  OfficeFacing,
  OfficeFloor,
  OfficeLayout,
  OfficeProp,
  OfficeRoad,
  OfficeRoom,
  OfficePod,
  OfficePodStyle,
  OfficeSeat,
  OfficeSeatKind,
  OfficeSign,
  OfficeSpotAudience,
  OfficeSpriteName,
  OfficeTilePos,
  OfficeTileRect,
} from "@/lib/comm-graph/office/office-types";
import { withOfficeLettering } from "@/lib/comm-graph/office/office-room-plates";

/** Slot footprint: desk + plant space across, desk / chair / aisle down. */
const SLOT_COLS = 5;
const SLOT_ROWS = 3;
/**
 * A cabin grows toward a square so a big family does not become a corridor,
 * capped at four so no single cabin can outrun the building's band width.
 */
const CABIN_MAX_SLOTS_PER_ROW = 4;
/** One aisle column down the cabin's left edge, one aisle row under its sign. */
const CABIN_AISLE_COLS = 1;
const CABIN_AISLE_ROWS = 1;
/** `wall-top` cap plus the wall face the sign mounts on, matching the building. */
const CABIN_TOP_WALL_ROWS = 2;
const CABIN_LEFT_WALL_COLS = 1;
const CABIN_SIDE_WALL_COLS = CABIN_LEFT_WALL_COLS * 2;
/** The two top wall rows plus the bottom wall the door opens through. */
const CABIN_WALL_ROWS = CABIN_TOP_WALL_ROWS + 1;
/** Corridor between two cabins side by side, and between two bands. */
const CABIN_GAP_TILES = 2;
/** Left tile of the two-tile sign, measured from the cabin's left wall. */
const SIGN_COL_OFFSET = 1;
/** The outline ring a pod wears, one tile thick on every side. */
const POD_OUTLINE_TILES = 1;
/** Free floor after the lead's slot, after each pack row, and after each block. */
const BLOCK_GAP_TILES = 1;
/** The aisle down the right of every block's interior, joining its gap rows. */
const BLOCK_AISLE_COLS = 1;
const POD_STYLES: ReadonlyArray<OfficePodStyle> = [
  "glass",
  "planters",
  "shelves",
];

/** Scale the band limit with population to avoid early wraps or long rows. */
const MIN_BAND_WIDTH_TILES = 24;
const BAND_WIDTH_PER_SLOT = 6;

/** Outer wall column plus the aisle inside it. */
const BUILDING_FIRST_CONTENT_COL = 2;
/** `wall-top`, the wall face, then the aisle inside them. */
const BUILDING_FIRST_CONTENT_ROW = 3;
/** Aisle + wall to the right of the last cabin, as a count past its last index. */
const BUILDING_RIGHT_MARGIN_TILES = 3;
/**
 * Allow a corridor for the last cabin doors, a lobby and the bottom wall.
 * The counter needs its own lobby row or it would block the corridor.
 */
const BUILDING_BOTTOM_MARGIN_TILES = 4;
/** The cap and the wall face under it, at the top of every storey. */
const BUILDING_TOP_WALL_ROWS = 2;

/** An epic with no agents still renders a room; the canvas is never blank. */
const EMPTY_ROOM_COLS = 8;
const EMPTY_ROOM_ROWS = 6;
const WINDOW_SPACING_TILES = 4;
const DESK_WIDTH_TILES = 2;
const PLANT_COL_OFFSET = 2;

/** The counter is two tiles wide and keeps one clear tile beside the door. */
const RECEPTION_WIDTH_TILES = 2;
const RECEPTION_DOOR_GAP_TILES = 1;
/** More than six waiting reads as a crowd, not a queue. */
const MAX_RECEPTION_QUEUE_TILES = 6;
/** The clock hangs on the wall face, clear of the two-tile whiteboard. */
const CLOCK_COL_OFFSET = 2;
/** The stairwell is two tiles square, in the lobby's right-hand corner. */
const STAIRS_TILES = 2;

/**
 * AMENITIES. Reserve columns to the right of the cabin bands in buildFloors
 * so errands can rely on rooms even when cabins fill their bands. Size and
 * select rooms by population to avoid queues and unused space.
 * The scene uses one wall ring and row scheme for every kind.
 *
 * ```
 *   row + 0   `wall-top` cap (the garden wears a `planter` hedge instead)
 *   row + 1   wall face: the room's name sign, and anything wall-mounted
 *   row + 2   fixtures standing against the back wall
 *   row + 3   the aisle they are used from, and where two agents end up talking
 *   row + 4   free-standing furniture: tables, benches, armchairs
 *   row + 5   the seats under it, and the way to the door
 *   row + 6   the bottom wall, with the door through it
 * ```
 *
 * End shallow rooms early. Padding would deepen the entire stack.
 */
const ROOM_FACE_ROW = 1;
const ROOM_FIXTURE_ROW = 2;
const ROOM_AISLE_ROW = 3;
const ROOM_TABLE_ROW = 4;
const ROOM_SEAT_ROW = 5;
/** A room with furniture on its table row: down to the seat row, plus its wall. */
const FURNISHED_ROOM_ROWS = ROOM_SEAT_ROW + 2;
/** A room whose fixtures all stand on the back wall: the aisle is its last row. */
const SHALLOW_ROOM_ROWS = ROOM_AISLE_ROW + 2;
/** Keep even sparse rooms wide enough to read as rooms. */
const ROOM_MIN_COLS = 10;
/** The door goes in the bottom wall, two columns short of the right wall. */
const ROOM_DOOR_RIGHT_OFFSET = 3;
/** Left tile of a room's own two-tile name sign, clear of the menu board. */
const AREA_SIGN_COL_OFFSET = 4;
/**
 * The archive door is only one tile wide. Four tiles fit the name in all
 * views, each of which positions the plate via signTile.
 */
export const ARCHIVE_SIGN_WIDTH_TILES = 4;
/** One corridor tile between two rooms, stacked or side by side. */
const ROOM_GAP_TILES = 1;
/**
 * Leave space for the lobby, counter and exit beside the amenity columns.
 * This allowance includes both outer walls.
 */
const AMENITY_MIN_LEFT_COLS = 6;
/** How many agents a floor needs before each optional room appears. */
const NAP_MIN_AGENTS = 3;
const GARDEN_MIN_AGENTS = 6;
const GYM_MIN_AGENTS = 10;

/** The break room's three back-wall fixtures, two columns apart. */
const CAFETERIA_COFFEE_COL_OFFSET = 1;
const CAFETERIA_COOLER_COL_OFFSET = 3;
const CAFETERIA_VENDING_COL_OFFSET = 5;
/** A table is two tiles wide, and each of its tiles seats one agent. */
const CAFE_TABLE_WIDTH_TILES = 2;
const CAFETERIA_TABLE_COL_OFFSET = 1;
/** Two clear columns between tables, so the seat row can still be walked. */
const CAFE_TABLE_PITCH_TILES = 4;
/** Past the vending machine, each sofa seats two on the aisle in front. */
const CAFETERIA_SOFA_COL_OFFSET = 7;
const SOFA_WIDTH_TILES = 2;
const SOFA_PITCH_TILES = SOFA_WIDTH_TILES + 1;
/** Tables and sofas per head, floored and capped so neither runs off the wall. */
const CAFE_TABLES_PER_AGENT = 3;
const CAFE_MIN_TABLES = 2;
const CAFE_MAX_TABLES = 6;
const CAFE_SOFAS_PER_AGENT = 6;
const CAFE_MIN_SOFAS = 1;
const CAFE_MAX_SOFAS = 3;

/**
 * Keep ping-pong and the arcade on small floors. Add games as more players
 * arrive. Reserve a column on each side of each table so players face off.
 */
const GAME_FOOSBALL_MIN_AGENTS = 4;
const GAME_CHESS_MIN_AGENTS = 8;
const GAME_ARCADE_COL_OFFSET = 1;
const PINGPONG_TABLE_WIDTH_TILES = 2;
const FOOSBALL_WIDTH_TILES = 2;
const CHESS_WIDTH_TILES = 1;
/** First standing column of the table row, then one clear column per group. */
const GAME_TABLE_FIRST_COL = 1;
const GAME_TABLE_GROUP_GAP = 1;
/** The dartboard hangs on the wall face; its throwing line is two rows below. */
const GAME_DARTBOARD_COL_OFFSET = 7;
const DARTS_SPOT_ROW_OFFSET = 2;
/** The television, with its own sofa under it and the console seats in front. */
const GAME_TV_COL_OFFSET = 9;

/** The nap room: bags in a grid, a clear row under each so every one is reachable. */
const NAP_BAGS_PER_AGENT = 3;
const NAP_MIN_BAGS = 2;
const NAP_MAX_BAGS = 6;
const NAP_BAGS_PER_ROW = 3;
const NAP_BAG_PITCH_TILES = 2;
const NAP_BAG_COL_OFFSET = 1;

/** The library: bookcases along the back wall, armchairs out on the floor. */
const LIBRARY_BOOKCASES_PER_AGENT = 8;
const LIBRARY_MIN_BOOKCASES = 3;
const LIBRARY_MAX_BOOKCASES = 5;
const LIBRARY_BOOKCASE_COL_OFFSET = 1;
const LIBRARY_CHAIRS_PER_AGENT = 4;
const LIBRARY_MIN_CHAIRS = 1;
const LIBRARY_MAX_CHAIRS = 4;
const LIBRARY_CHAIR_COL_OFFSET = 1;
const LIBRARY_CHAIR_PITCH_TILES = 2;

/** The garden: grass under a hedge, trees along the back, benches to sit on. */
const GARDEN_TREES_PER_AGENT = 10;
const GARDEN_MIN_TREES = 2;
const GARDEN_MAX_TREES = 4;
const GARDEN_TREE_COL_OFFSET = 1;
const GARDEN_TREE_PITCH_TILES = 2;
const GARDEN_BENCHES_PER_AGENT = 5;
const GARDEN_MIN_BENCHES = 1;
const GARDEN_MAX_BENCHES = 3;
const GARDEN_BENCH_COL_OFFSET = 1;
const BENCH_WIDTH_TILES = 2;
const GARDEN_BENCH_PITCH_TILES = BENCH_WIDTH_TILES + 1;
/** Places to simply stand on the grass, spread along the garden's own aisle. */
const GARDEN_STROLL_COL_OFFSETS: ReadonlyArray<number> = [2, 5, 8];
const GARDEN_THIRD_STROLL_MIN_AGENTS = 12;

/** The gym: treadmills against the back wall, one clear row to step on from. */
const GYM_TREADMILLS_PER_AGENT = 6;
const GYM_MIN_TREADMILLS = 1;
const GYM_MAX_TREADMILLS = 3;
const GYM_TREADMILL_COL_OFFSET = 1;
const GYM_TREADMILL_PITCH_TILES = 2;

/**
 * THE CIVIC ROOMS. Scale beds and lounge chairs with population, capped at
 * 24 seats per storey to bound the number of agents sent walking.
 */
const INFIRMARY_BEDS_PER_AGENT = 25;
const INFIRMARY_MIN_BEDS = 2;
const INFIRMARY_MAX_BEDS = 8;
const LOUNGE_CHAIRS_PER_AGENT = 12;
const LOUNGE_MIN_CHAIRS = 4;
const LOUNGE_MAX_CHAIRS = 16;

/** Agents lie on beds. Keep a clear row below each bed row for access. */
const BED_WIDTH_TILES = 2;
const INFIRMARY_BEDS_PER_ROW = 3;
const INFIRMARY_BED_COL_OFFSET = 1;
/** The bed plus one clear column, so two beds never touch. */
const INFIRMARY_BED_PITCH_TILES = BED_WIDTH_TILES + 1;
const INFIRMARY_BED_ROW_PITCH = 2;

/**
 * Two rows face each other across low tables. Keep chair offsets odd so
 * the lounge width rule can keep the doorway clear.
 */
const LOUNGE_CHAIR_COL_OFFSET = 1;
const LOUNGE_CHAIR_PITCH_TILES = 2;
const LOW_TABLE_WIDTH_TILES = 2;
const LOUNGE_TABLE_COL_OFFSET = 2;
const LOUNGE_TABLE_PITCH_TILES = 4;
const LOUNGE_CHAIRS_PER_TABLE = 4;

/** Fallback fittings, on a floor with no room for a cafeteria. */
const CORNER_COFFEE_COL_OFFSET = 3;
const CORNER_COOLER_COL_OFFSET = 5;

/**
 * Use the spare slot column past the manager's plant. A bin in the left
 * aisle would block access from the lower desks to the door.
 */
const BIN_COL_OFFSET = 3;
/** The bin's throwing line: the cabin aisle two rows under it, looking up. */
const BIN_SPOT_ROW_OFFSET = 2;

/** How many corridor spots one floor offers, and how wide the sample is. */
const MAX_CORRIDOR_SPOTS = 4;
/** More than three windows to stand at reads as a floor with nothing else to do. */
const MAX_WINDOW_SPOTS = 3;

// ---- Amenity sizing --------------------------------------------------- //

/** Count partial groups too, then clamp to each amenity's limits. */
function scaledCount(
  agents: number,
  perAgent: number,
  low: number,
  high: number,
): number {
  return Math.min(high, Math.max(low, Math.ceil(agents / perAgent)));
}

/** Reserve space and place furniture from one spec so rooms fit the walls. */
interface RoomSpecBase {
  /** Written on the room's sign and carried on its record. */
  readonly name: string;
  readonly cols: number;
  readonly rows: number;
}

interface AmenitySpecBase extends RoomSpecBase {
  readonly kind: OfficeAmenityKind;
}

interface CafeteriaSpec extends AmenitySpecBase {
  readonly kind: "cafeteria";
  readonly tables: number;
  readonly sofas: number;
}

interface GameSpec extends AmenitySpecBase {
  readonly kind: "game";
  readonly foosball: boolean;
  readonly chess: boolean;
}

interface NapSpec extends AmenitySpecBase {
  readonly kind: "nap";
  readonly bags: number;
}

interface LibrarySpec extends AmenitySpecBase {
  readonly kind: "library";
  readonly bookcases: number;
  readonly chairs: number;
}

interface GardenSpec extends AmenitySpecBase {
  readonly kind: "garden";
  readonly trees: number;
  readonly benches: number;
  readonly strolls: number;
}

interface GymSpec extends AmenitySpecBase {
  readonly kind: "gym";
  readonly treadmills: number;
}

type AmenitySpec =
  | CafeteriaSpec
  | GameSpec
  | NapSpec
  | LibrarySpec
  | GardenSpec
  | GymSpec;

/**
 * The two civic rooms that take a column of their own. The help desk is the
 * reception counter already standing in the lobby and the archive is a door in
 * the outer wall, so neither is sized or packed here.
 */
interface InfirmarySpec extends RoomSpecBase {
  readonly kind: "infirmary";
  readonly beds: number;
}

interface LoungeSpec extends RoomSpecBase {
  readonly kind: "waiting-room";
  readonly chairs: number;
}

type CivicColumnSpec = InfirmarySpec | LoungeSpec;

/** Only the footprint matters for packing. Furnish rooms after placement. */
type RoomSpec = AmenitySpec | CivicColumnSpec;

/**
 * Shared across views. Rates may change within the fixed bounds of 2–8 beds
 * and 4–16 lounge chairs per storey.
 */
export function civicCapacityFor(agents: number): {
  readonly beds: number;
  readonly chairs: number;
} {
  return {
    beds: scaledCount(
      agents,
      INFIRMARY_BEDS_PER_AGENT,
      INFIRMARY_MIN_BEDS,
      INFIRMARY_MAX_BEDS,
    ),
    chairs: scaledCount(
      agents,
      LOUNGE_CHAIRS_PER_AGENT,
      LOUNGE_MIN_CHAIRS,
      LOUNGE_MAX_CHAIRS,
    ),
  };
}

function infirmarySpecFor(agents: number): InfirmarySpec {
  const { beds } = civicCapacityFor(agents);
  const bedRows = Math.ceil(beds / INFIRMARY_BEDS_PER_ROW);
  const lastBed =
    pitchedCol(
      INFIRMARY_BED_COL_OFFSET,
      INFIRMARY_BED_PITCH_TILES,
      Math.min(beds, INFIRMARY_BEDS_PER_ROW) - 1,
    ) +
    BED_WIDTH_TILES -
    1;
  return {
    kind: "infirmary",
    name: "Infirmary",
    beds,
    cols: colsForLastFixture(lastBed),
    // Leave a clear row below each bed row, including inside the door.
    rows: ROOM_FIXTURE_ROW + bedRows * INFIRMARY_BED_ROW_PITCH + 1,
  };
}

function loungeChairsPerRow(chairs: number): {
  readonly back: number;
  readonly front: number;
} {
  const back = Math.ceil(chairs / 2);
  return { back, front: chairs - back };
}

function loungeTableCount(chairs: number): number {
  return Math.max(1, Math.ceil(chairs / LOUNGE_CHAIRS_PER_TABLE));
}

function loungeSpecFor(agents: number): LoungeSpec {
  const { chairs } = civicCapacityFor(agents);
  const perRow = loungeChairsPerRow(chairs);
  const lastChair = pitchedCol(
    LOUNGE_CHAIR_COL_OFFSET,
    LOUNGE_CHAIR_PITCH_TILES,
    perRow.back - 1,
  );
  const lastTable =
    pitchedCol(
      LOUNGE_TABLE_COL_OFFSET,
      LOUNGE_TABLE_PITCH_TILES,
      loungeTableCount(chairs) - 1,
    ) +
    LOW_TABLE_WIDTH_TILES -
    1;
  const fitted = colsForLastFixture(Math.max(lastChair, lastTable));
  return {
    kind: "waiting-room",
    name: "Lounge",
    chairs,
    // Odd width puts the door at an even offset (width minus three),
    // clear of the odd front-row chair offsets.
    cols: fitted % 2 === 0 ? fitted + 1 : fitted,
    rows: FURNISHED_ROOM_ROWS,
  };
}

/** The width a room needs to hold a run of fixtures, plus its two walls. */
function colsForLastFixture(lastCol: number): number {
  return Math.max(ROOM_MIN_COLS, lastCol + 2);
}

/** Left column of the `index`th fixture in a run laid at a fixed pitch. */
function pitchedCol(first: number, pitch: number, index: number): number {
  return first + index * pitch;
}

function cafeteriaSpecFor(agents: number): CafeteriaSpec {
  const tables = scaledCount(
    agents,
    CAFE_TABLES_PER_AGENT,
    CAFE_MIN_TABLES,
    CAFE_MAX_TABLES,
  );
  const sofas = scaledCount(
    agents,
    CAFE_SOFAS_PER_AGENT,
    CAFE_MIN_SOFAS,
    CAFE_MAX_SOFAS,
  );
  const lastTable =
    pitchedCol(CAFETERIA_TABLE_COL_OFFSET, CAFE_TABLE_PITCH_TILES, tables - 1) +
    CAFE_TABLE_WIDTH_TILES -
    1;
  const lastSofa =
    pitchedCol(CAFETERIA_SOFA_COL_OFFSET, SOFA_PITCH_TILES, sofas - 1) +
    SOFA_WIDTH_TILES -
    1;
  return {
    kind: "cafeteria",
    name: "Cafeteria",
    tables,
    sofas,
    cols: colsForLastFixture(Math.max(lastTable, lastSofa)),
    rows: FURNISHED_ROOM_ROWS,
  };
}

/** Share table and standing columns between sizing and placement. */
interface GameTableColumns {
  readonly pingpong: number;
  readonly foosball: number | null;
  readonly chess: number | null;
  /** The right-hand standing column of the last piece. */
  readonly last: number;
}

function gameTableColumnsOf(spec: GameSpec): GameTableColumns {
  // A group is a standing column, the piece itself, and a second standing
  // column: `width + 2`, and then a clear column before the next group.
  const stride = (width: number): number => width + 2 + GAME_TABLE_GROUP_GAP;
  let cursor = GAME_TABLE_FIRST_COL;
  const pingpong = cursor + 1;
  cursor += stride(PINGPONG_TABLE_WIDTH_TILES);
  let foosball: number | null = null;
  if (spec.foosball) {
    foosball = cursor + 1;
    cursor += stride(FOOSBALL_WIDTH_TILES);
  }
  let chess: number | null = null;
  if (spec.chess) {
    chess = cursor + 1;
    cursor += stride(CHESS_WIDTH_TILES);
  }
  return {
    pingpong,
    foosball,
    chess,
    // The last group's right-hand standing column, the trailing gap undone.
    last: cursor - GAME_TABLE_GROUP_GAP - 1,
  };
}

function gameSpecFor(agents: number): GameSpec {
  const sized: GameSpec = {
    kind: "game",
    name: "Game room",
    foosball: agents >= GAME_FOOSBALL_MIN_AGENTS,
    chess: agents >= GAME_CHESS_MIN_AGENTS,
    cols: ROOM_MIN_COLS,
    rows: FURNISHED_ROOM_ROWS,
  };
  const tables = gameTableColumnsOf(sized);
  // Allow for the sofa below the TV. The dartboard arrives with foosball
  // and the TV with chess, leaving just the cabinet on smaller floors.
  const lastMounted = sized.chess
    ? GAME_TV_COL_OFFSET + SOFA_WIDTH_TILES - 1
    : GAME_DARTBOARD_COL_OFFSET;
  const lastFixture = sized.foosball ? lastMounted : GAME_ARCADE_COL_OFFSET;
  return {
    ...sized,
    cols: colsForLastFixture(Math.max(tables.last, lastFixture)),
  };
}

function napSpecFor(agents: number): NapSpec {
  const bags = scaledCount(
    agents,
    NAP_BAGS_PER_AGENT,
    NAP_MIN_BAGS,
    NAP_MAX_BAGS,
  );
  const bagRows = Math.ceil(bags / NAP_BAGS_PER_ROW);
  const lastBag = pitchedCol(
    NAP_BAG_COL_OFFSET,
    NAP_BAG_PITCH_TILES,
    Math.min(bags, NAP_BAGS_PER_ROW) - 1,
  );
  return {
    kind: "nap",
    name: "Nap room",
    bags,
    cols: colsForLastFixture(lastBag),
    // A clear row under every row of bags, the last of them included: a bag is
    // walked ONTO, and a row of them backed straight onto the wall would be
    // reachable only across the bags beside it.
    rows: ROOM_FIXTURE_ROW + bagRows * NAP_BAG_PITCH_TILES + 1,
  };
}

function librarySpecFor(agents: number): LibrarySpec {
  const bookcases = scaledCount(
    agents,
    LIBRARY_BOOKCASES_PER_AGENT,
    LIBRARY_MIN_BOOKCASES,
    LIBRARY_MAX_BOOKCASES,
  );
  const chairs = scaledCount(
    agents,
    LIBRARY_CHAIRS_PER_AGENT,
    LIBRARY_MIN_CHAIRS,
    LIBRARY_MAX_CHAIRS,
  );
  const lastCase = LIBRARY_BOOKCASE_COL_OFFSET + bookcases - 1;
  const lastChair = pitchedCol(
    LIBRARY_CHAIR_COL_OFFSET,
    LIBRARY_CHAIR_PITCH_TILES,
    chairs - 1,
  );
  return {
    kind: "library",
    name: "Library",
    bookcases,
    chairs,
    cols: colsForLastFixture(Math.max(lastCase, lastChair)),
    rows: FURNISHED_ROOM_ROWS,
  };
}

function gardenSpecFor(agents: number): GardenSpec {
  const trees = scaledCount(
    agents,
    GARDEN_TREES_PER_AGENT,
    GARDEN_MIN_TREES,
    GARDEN_MAX_TREES,
  );
  const benches = scaledCount(
    agents,
    GARDEN_BENCHES_PER_AGENT,
    GARDEN_MIN_BENCHES,
    GARDEN_MAX_BENCHES,
  );
  const lastTree = pitchedCol(
    GARDEN_TREE_COL_OFFSET,
    GARDEN_TREE_PITCH_TILES,
    trees - 1,
  );
  const lastBench =
    pitchedCol(GARDEN_BENCH_COL_OFFSET, GARDEN_BENCH_PITCH_TILES, benches - 1) +
    BENCH_WIDTH_TILES -
    1;
  return {
    kind: "garden",
    name: "Garden",
    trees,
    benches,
    strolls:
      agents >= GARDEN_THIRD_STROLL_MIN_AGENTS
        ? GARDEN_STROLL_COL_OFFSETS.length
        : GARDEN_STROLL_COL_OFFSETS.length - 1,
    cols: colsForLastFixture(Math.max(lastTree, lastBench)),
    rows: FURNISHED_ROOM_ROWS,
  };
}

function gymSpecFor(agents: number): GymSpec {
  const treadmills = scaledCount(
    agents,
    GYM_TREADMILLS_PER_AGENT,
    GYM_MIN_TREADMILLS,
    GYM_MAX_TREADMILLS,
  );
  return {
    kind: "gym",
    name: "Gym",
    treadmills,
    cols: colsForLastFixture(
      pitchedCol(
        GYM_TREADMILL_COL_OFFSET,
        GYM_TREADMILL_PITCH_TILES,
        treadmills - 1,
      ),
    ),
    rows: SHALLOW_ROOM_ROWS,
  };
}

/**
 * Stack in list order. Always offer food, games and books. Add shared
 * spaces as the population grows so they do not stand empty.
 */
function amenitySpecsFor(agents: number): ReadonlyArray<AmenitySpec> {
  const specs: AmenitySpec[] = [cafeteriaSpecFor(agents), gameSpecFor(agents)];
  if (agents >= NAP_MIN_AGENTS) specs.push(napSpecFor(agents));
  specs.push(librarySpecFor(agents));
  if (agents >= GARDEN_MIN_AGENTS) specs.push(gardenSpecFor(agents));
  if (agents >= GYM_MIN_AGENTS) specs.push(gymSpecFor(agents));
  return specs;
}

/**
 * Include both civic rooms wherever amenities exist. Put the lounge beside
 * the cafeteria in packing order and the infirmary last so crashed agents
 * always have a destination that can move down to the road.
 */
function roomSpecsFor(agents: number): ReadonlyArray<RoomSpec> {
  const [cafeteria, ...rest] = amenitySpecsFor(agents);
  return [cafeteria, loungeSpecFor(agents), ...rest, infirmarySpecFor(agents)];
}

/** One room's slot in the reserved columns, before the building's width is known. */
interface RoomPlacement {
  readonly spec: RoomSpec;
  /** Columns between this room's RIGHT edge and the storey's right interior edge. */
  readonly rightOffset: number;
  /** Absolute row of the room's own cap. */
  readonly row: number;
}

interface AmenityPacking {
  readonly placements: ReadonlyArray<RoomPlacement>;
  /** Total width the columns claim, gaps between them included. */
  readonly width: number;
}

/** A run of rooms stacked one under the other, corridor rows included. */
function stackedHeight(specs: ReadonlyArray<RoomSpec>): number {
  let height = 0;
  for (const spec of specs) height += spec.rows + ROOM_GAP_TILES;
  return Math.max(0, height - ROOM_GAP_TILES);
}

/**
 * Deepen the floor to keep it readable at most two columns wide. Try every
 * contiguous split. At the best height, greedy packing takes at least the
 * winning prefix, so the remaining suffix fits the second column.
 */
function minColumnHeight(specs: ReadonlyArray<RoomSpec>): number {
  let best = stackedHeight(specs);
  for (let split = 1; split < specs.length; split += 1) {
    const height = Math.max(
      stackedHeight(specs.slice(0, split)),
      stackedHeight(specs.slice(split)),
    );
    best = Math.min(best, height);
  }
  return best;
}

/**
 * Stack downward, wrapping left by the widest room plus a gap. Stop the
 * rightmost column early on multi-storey floors to protect the stairwell.
 * The later stairs pass assumes the corner is clear.
 */
function packAmenities(
  specs: ReadonlyArray<RoomSpec>,
  firstRow: number,
  lastRow: number,
  firstColumnLastRow: number,
): AmenityPacking {
  const placements: RoomPlacement[] = [];
  let rightOffset = 0;
  let columnCols = 0;
  let row = firstRow;
  for (const spec of specs) {
    const columnLastRow = rightOffset === 0 ? firstColumnLastRow : lastRow;
    if (columnCols > 0 && row + spec.rows - 1 > columnLastRow) {
      rightOffset += columnCols + ROOM_GAP_TILES;
      columnCols = 0;
      row = firstRow;
    }
    placements.push({ spec, rightOffset, row });
    columnCols = Math.max(columnCols, spec.cols);
    row += spec.rows + ROOM_GAP_TILES;
  }
  return { placements, width: rightOffset + columnCols };
}

/**
 * The infirmary door must be one tile above its kerb on the straight lobby
 * road, which runs left to right without turns or reversals.
 * Move the room down within the reserved height. It is packed last,
 * so nothing lies below it. Keep any slack above as corridor.
 * In the rightmost column, shift left by the stairwell width to reach the
 * road without blocking the stairs. Other rooms still leave those rows
 * free. Grow the reserved width only as needed to fit the shifted room.
 */
function anchorInfirmaryToRoad(
  packing: AmenityPacking,
  lastRow: number,
  stairsRows: number,
): AmenityPacking {
  let width = packing.width;
  const placements = packing.placements.map((placement) => {
    if (placement.spec.kind !== "infirmary") return placement;
    if (placement.rightOffset === 0 && stairsRows > 0) {
      const rightOffset = STAIRS_TILES;
      width = Math.max(width, rightOffset + placement.spec.cols);
      return {
        ...placement,
        rightOffset,
        // Never move a room up from its packed row.
        row: Math.max(placement.row, lastRow - placement.spec.rows + 1),
      };
    }
    const row = lastRow - placement.spec.rows + 1;
    return row > placement.row ? { ...placement, row } : placement;
  });
  return { placements, width };
}

interface Forest {
  /** Agents with no parent on this floor, in `(createdAt, id)` order. */
  readonly roots: ReadonlyArray<OfficeAgentInput>;
  readonly childrenByParent: ReadonlyMap<
    string,
    ReadonlyArray<OfficeAgentInput>
  >;
}

/**
 * A leaf occupies one slot. A lead sits above its children at top left.
 * Outline and tint nested teams as pods without adding rooms. Keep a gap
 * row after the lead and each pack row, joined by a right aisle to the
 * opening, or a full-width pod would cut off the desks below.
 */
interface BlockPlan {
  readonly agent: OfficeAgentInput;
  readonly children: ReadonlyArray<BlockPlan>;
  /** How many child blocks sit side by side before the pack wraps. */
  readonly perRow: number;
  /** Interior size, excluding the outline this block gets when it is a pod. */
  readonly cols: number;
  readonly rows: number;
  /** An agent with children; a leaf is only ever a desk slot. */
  readonly isPod: boolean;
}

interface CabinPlan {
  readonly root: OfficeAgentInput;
  /** The root's whole subtree, packed. */
  readonly block: BlockPlan;
  readonly cols: number;
  readonly rows: number;
}

interface PlacedCabin extends CabinPlan {
  /** Top-left tile of the cabin's outer wall, in this storey's own rows. */
  readonly col: number;
  readonly row: number;
}

/** One host's storey, planned in its own rows before the stack is offset. */
interface FloorBuild {
  readonly hostId: string | null;
  readonly cabins: ReadonlyArray<PlacedCabin>;
  readonly localCols: number;
  readonly localRows: number;
  /** Row this storey's `wall-top` cap lands on in the finished plan. */
  readonly originRow: number;
  /** Place rooms from the same packing that reserved their width. */
  readonly rooms: ReadonlyArray<RoomPlacement>;
  readonly residents: number;
}

/** What a storey is never smaller than, however few people it is packed for. */
interface StoreyShell {
  readonly hostId: string | null;
  /** The most people there have been on it, whom its rooms are sized for. */
  readonly residents: number;
  readonly rows: number;
}

/** What the Floor carries from one packing to the next: how big it has been. */
interface FloorShell {
  readonly kind: "floor";
  readonly cols: number;
  readonly storeys: ReadonlyArray<StoreyShell>;
}

const NO_SHELL: FloorShell = { kind: "floor", cols: 0, storeys: [] };

function isFloorShell(value: unknown): value is FloorShell {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "floor"
  );
}

function shellOf(before: OfficeLayout | null): FloorShell {
  return isFloorShell(before?.frozen) ? before.frozen : NO_SHELL;
}

/**
 * Use creation order with ID ties for both population and packing so the
 * first root gets the HQ cabin.
 */
export function compareByCreation(
  left: OfficeAgentInput,
  right: OfficeAgentInput,
): number {
  if (left.createdAt !== right.createdAt) {
    return left.createdAt - right.createdAt;
  }
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

/**
 * An agent whose `parentId` names someone outside the set is a root here - the
 * creator is not on this floor, so there is no cabin to sit inside.
 */
function buildForest(agents: ReadonlyArray<OfficeAgentInput>): Forest {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const childrenByParent = new Map<string, OfficeAgentInput[]>();
  const roots: OfficeAgentInput[] = [];
  for (const agent of agents) {
    const parentId = agent.parentId;
    if (parentId === null || parentId === agent.id || !byId.has(parentId)) {
      roots.push(agent);
      continue;
    }
    const siblings = childrenByParent.get(parentId);
    if (siblings === undefined) childrenByParent.set(parentId, [agent]);
    else siblings.push(agent);
  }
  roots.sort(compareByCreation);
  for (const siblings of childrenByParent.values()) {
    siblings.sort(compareByCreation);
  }
  return { roots, childrenByParent };
}

/**
 * Keep this FNV-1a independent of the simulation so changes to scene hashing
 * cannot reshuffle the plan's pod outlines and tints.
 */
function hashAgentId(agentId: string): number {
  let hash = 2166136261;
  for (let index = 0; index < agentId.length; index += 1) {
    hash ^= agentId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** What a child block costs its parent, outline included where it has one. */
function footprintOf(block: BlockPlan): {
  readonly cols: number;
  readonly rows: number;
} {
  const margin = block.isPod ? POD_OUTLINE_TILES * 2 : 0;
  return { cols: block.cols + margin, rows: block.rows + margin };
}

/** The child blocks of one pack row, `perRow` at a time. */
function packRowsOf(
  children: ReadonlyArray<BlockPlan>,
  perRow: number,
): ReadonlyArray<ReadonlyArray<BlockPlan>> {
  const rows: BlockPlan[][] = [];
  for (let index = 0; index < children.length; index += perRow) {
    rows.push(children.slice(index, index + perRow));
  }
  return rows;
}

/**
 * Sizes one agent's subtree from the bottom up. A leaf is a slot; anything else
 * is its own slot plus the rectangle its children pack into, grown toward a
 * square so a large family does not become a corridor.
 */
function blockPlanFor(
  agent: OfficeAgentInput,
  forest: Forest,
  claimed: Set<string>,
): BlockPlan {
  claimed.add(agent.id);
  const children: BlockPlan[] = [];
  for (const child of forest.childrenByParent.get(agent.id) ?? []) {
    // A reparenting cycle can name a child that is already somebody's: it keeps
    // the first desk it was given rather than being drawn twice.
    if (claimed.has(child.id)) continue;
    children.push(blockPlanFor(child, forest, claimed));
  }
  if (children.length === 0) {
    return {
      agent,
      children,
      perRow: 1,
      cols: SLOT_COLS,
      rows: SLOT_ROWS,
      isPod: false,
    };
  }
  const perRow = Math.min(
    CABIN_MAX_SLOTS_PER_ROW,
    Math.ceil(Math.sqrt(children.length)),
  );
  let contentCols = 0;
  let contentRows = 0;
  for (const packRow of packRowsOf(children, perRow)) {
    let rowCols = 0;
    let rowRows = 0;
    for (const child of packRow) {
      const footprint = footprintOf(child);
      // Every block is followed by a free column, so two siblings' outlines
      // never touch and there is always a way between them.
      rowCols += footprint.cols + BLOCK_GAP_TILES;
      rowRows = Math.max(rowRows, footprint.rows);
    }
    contentCols = Math.max(contentCols, rowCols);
    contentRows += rowRows + BLOCK_GAP_TILES;
  }
  return {
    agent,
    children,
    perRow,
    cols: contentCols + BLOCK_AISLE_COLS,
    rows: SLOT_ROWS + BLOCK_GAP_TILES + contentRows,
    isPod: true,
  };
}

/**
 * Collect each root's subtree depth first. Then visit unclaimed agents in
 * creation order so rootless cycles still get desks without looping.
 */
function cabinPlans(
  forest: Forest,
  agents: ReadonlyArray<OfficeAgentInput>,
): ReadonlyArray<CabinPlan> {
  const claimed = new Set<string>();
  const plans: CabinPlan[] = [];
  const collect = (root: OfficeAgentInput): void => {
    if (claimed.has(root.id)) return;
    const block = blockPlanFor(root, forest, claimed);
    plans.push({
      root,
      block,
      cols: block.cols + CABIN_AISLE_COLS + CABIN_SIDE_WALL_COLS,
      rows: block.rows + CABIN_AISLE_ROWS + CABIN_WALL_ROWS,
    });
  };
  for (const root of forest.roots) collect(root);
  for (const agent of [...agents].sort(compareByCreation)) collect(agent);
  return plans;
}

/**
 * Top-align cabins in plan order, wrapping left to right across bands.
 * At a fixed width budget, later growth leaves earlier placements intact.
 */
function placeCabins(
  plans: ReadonlyArray<CabinPlan>,
  totalSlots: number,
): ReadonlyArray<PlacedCabin> {
  const bandLimit = Math.max(
    MIN_BAND_WIDTH_TILES,
    Math.ceil(Math.sqrt(totalSlots)) * BAND_WIDTH_PER_SLOT,
  );
  const placed: PlacedCabin[] = [];
  let col = BUILDING_FIRST_CONTENT_COL;
  let row = BUILDING_FIRST_CONTENT_ROW;
  let bandRows = 0;
  for (const plan of plans) {
    const wouldSpan = col - BUILDING_FIRST_CONTENT_COL + plan.cols;
    // A cabin wider than the whole budget still gets its own band rather than
    // an empty one above it.
    if (bandRows > 0 && wouldSpan > bandLimit) {
      col = BUILDING_FIRST_CONTENT_COL;
      row += bandRows + CABIN_GAP_TILES;
      bandRows = 0;
    }
    placed.push({ ...plan, col, row });
    bandRows = Math.max(bandRows, plan.rows);
    col += plan.cols + CABIN_GAP_TILES;
  }
  return placed;
}

/**
 * Keep previous storeys even when empty. Sort by host ID, with hostless
 * records last because legacy records imply no particular host.
 */
function groupByHost(
  agents: ReadonlyArray<OfficeAgentInput>,
  storeys: ReadonlyArray<StoreyShell>,
): ReadonlyArray<{
  readonly hostId: string | null;
  readonly agents: ReadonlyArray<OfficeAgentInput>;
}> {
  const byHost = new Map<string, OfficeAgentInput[]>();
  const hostless: OfficeAgentInput[] = [];
  for (const { hostId } of storeys) {
    if (hostId !== null) byHost.set(hostId, []);
  }
  for (const agent of agents) {
    const hostId = agent.hostId;
    if (hostId === null) {
      hostless.push(agent);
      continue;
    }
    const group = byHost.get(hostId);
    if (group === undefined) byHost.set(hostId, [agent]);
    else group.push(agent);
  }
  const groups: Array<{
    readonly hostId: string | null;
    readonly agents: ReadonlyArray<OfficeAgentInput>;
  }> = [];
  for (const hostId of Array.from(byHost.keys()).sort()) {
    const group = byHost.get(hostId);
    if (group === undefined) continue;
    groups.push({ hostId, agents: group });
  }
  const hadHostless = storeys.some(({ hostId }) => hostId === null);
  if (hostless.length > 0 || hadHostless) {
    groups.push({ hostId: null, agents: hostless });
  }
  return groups;
}

/**
 * Plans every storey in its own rows, then stacks them sharing a wall row. None
 * has fewer rows or smaller rooms than it had in `shell`.
 */
function buildFloors(
  agents: ReadonlyArray<OfficeAgentInput>,
  shell: FloorShell,
): ReadonlyArray<FloorBuild> {
  const groups = groupByHost(agents, shell.storeys);
  const shellByHost = new Map(
    shell.storeys.map((storey) => [storey.hostId, storey]),
  );
  const shapes =
    groups.length === 0
      ? [{ hostId: null, agents: [] as ReadonlyArray<OfficeAgentInput> }]
      : groups;
  const builds: FloorBuild[] = [];
  // Known before any storey is shaped, because a storey's rooms have to leave
  // the stairwell's corner clear and only a multi-storey building has one.
  const multiFloor = shapes.length > 1;
  const stairsRows = multiFloor ? STAIRS_TILES : 0;
  let originRow = 0;
  for (const group of shapes) {
    const had = shellByHost.get(group.hostId);
    const residents = Math.max(group.agents.length, had?.residents ?? 0);
    const forest = buildForest(group.agents);
    const cabins = placeCabins(
      cabinPlans(forest, group.agents),
      group.agents.length,
    );
    let contentRight = 0;
    let contentBottom = 0;
    for (const cabin of cabins) {
      contentRight = Math.max(contentRight, cabin.col + cabin.cols - 1);
      contentBottom = Math.max(contentBottom, cabin.row + cabin.rows - 1);
    }
    // Reserve width and depth right of the cabins so growing families cannot
    // crowd out amenities. Even one resident needs them. Retain rooms when
    // a previously occupied floor empties.
    const specs = residents === 0 ? [] : roomSpecsFor(residents);
    const localRows =
      residents === 0
        ? EMPTY_ROOM_ROWS
        : Math.max(
            had?.rows ?? 0,
            contentBottom + BUILDING_BOTTOM_MARGIN_TILES,
            // Include top walls, lobby and bottom wall. Add stair rows so
            // the rightmost column still fits the measured stack.
            BUILDING_TOP_WALL_ROWS + minColumnHeight(specs) + 2 + stairsRows,
          );
    // Keep room doors above the lobby so they open onto walkable floor.
    const lastRoomRow = originRow + localRows - 3;
    const packing = anchorInfirmaryToRoad(
      packAmenities(
        specs,
        originRow + BUILDING_TOP_WALL_ROWS,
        lastRoomRow,
        lastRoomRow - stairsRows,
      ),
      lastRoomRow,
      stairsRows,
    );
    const localCols =
      residents === 0
        ? EMPTY_ROOM_COLS
        : Math.max(
            contentRight + BUILDING_RIGHT_MARGIN_TILES + packing.width,
            packing.width + AMENITY_MIN_LEFT_COLS,
          );
    builds.push({
      hostId: group.hostId,
      cabins,
      localCols,
      localRows,
      originRow,
      rooms: packing.placements,
      residents,
    });
    // The storey below reuses this one's bottom wall as its own cap, so the
    // two buildings read as one block rather than as a seam of dead rows.
    originRow += localRows - 1;
  }
  return builds;
}

/**
 * Walls everywhere a storey has one, and nowhere else. Two storeys meet on a
 * SHARED row, which is a wall in both readings - that shared row plus the wall
 * face under it is what makes `walkable` unable to join two floors.
 */
function blankWalkableGrid(
  cols: number,
  rows: number,
  floors: ReadonlyArray<FloorBuild>,
): boolean[][] {
  const wallRows = new Set<number>();
  for (const floor of floors) {
    for (let offset = 0; offset < BUILDING_TOP_WALL_ROWS; offset += 1) {
      wallRows.add(floor.originRow + offset);
    }
    wallRows.add(floor.originRow + floor.localRows - 1);
  }
  const grid: boolean[][] = [];
  for (let row = 0; row < rows; row += 1) {
    const line: boolean[] = [];
    for (let col = 0; col < cols; col += 1) {
      const isWall = wallRows.has(row) || col === 0 || col === cols - 1;
      line.push(!isWall);
    }
    grid.push(line);
  }
  return grid;
}

/** The cabin's own wall ring, minus the one tile its door opens through. */
function blockCabinWalls(walkable: boolean[][], room: PlacedRoom): void {
  const { col, row, cols, rows } = room.bounds;
  const right = col + cols - 1;
  const bottom = row + rows - 1;
  for (let scanCol = col; scanCol <= right; scanCol += 1) {
    for (let topRow = row; topRow < row + CABIN_TOP_WALL_ROWS; topRow += 1) {
      walkable[topRow][scanCol] = false;
    }
    walkable[bottom][scanCol] = false;
  }
  for (
    let scanRow = row + CABIN_TOP_WALL_ROWS;
    scanRow < bottom;
    scanRow += 1
  ) {
    walkable[scanRow][col] = false;
    walkable[scanRow][right] = false;
  }
  walkable[room.doorTile.row][room.doorTile.col] = true;
}

/**
 * Prefer walkable tiles near the right-hand bell, spreading right before
 * left at each distance. Tight quarters can shorten the queue.
 */
function receptionQueueTiles(
  walkable: ReadonlyArray<ReadonlyArray<boolean>>,
  counter: OfficeTilePos,
  doorTile: OfficeTilePos,
  lobbyTile: OfficeTilePos,
): ReadonlyArray<OfficeTilePos> {
  const counterCol = counter.col;
  const lobbyRow = counter.row;
  const bellCol = counterCol + RECEPTION_WIDTH_TILES - 1;
  const candidates: OfficeTilePos[] = [
    { col: bellCol, row: lobbyRow - 1 },
    { col: bellCol + 1, row: lobbyRow },
    { col: bellCol + 1, row: lobbyRow - 1 },
    { col: counterCol, row: lobbyRow - 1 },
  ];
  for (let spread = 2; spread <= MAX_RECEPTION_QUEUE_TILES; spread += 1) {
    candidates.push({ col: bellCol + spread, row: lobbyRow });
    candidates.push({ col: counterCol - (spread - 1), row: lobbyRow });
    candidates.push({ col: bellCol + spread, row: lobbyRow - 1 });
    candidates.push({ col: counterCol - (spread - 1), row: lobbyRow - 1 });
  }
  const tiles: OfficeTilePos[] = [];
  for (const tile of candidates) {
    if (tiles.length >= MAX_RECEPTION_QUEUE_TILES) break;
    if (tile.row < 0 || tile.row >= walkable.length) continue;
    if (tile.col < 0 || tile.col >= walkable[tile.row].length) continue;
    if (!walkable[tile.row][tile.col]) continue;
    if (tile.col === doorTile.col && tile.row === doorTile.row) continue;
    if (tile.col === lobbyTile.col && tile.row === lobbyTile.row) continue;
    tiles.push(tile);
  }
  return tiles;
}

/**
 * The stairwell's top-left tile, or `null` where this floor has no room for
 * one. Blocks the two-by-two footprint as a side effect: a stairwell is not
 * walkable, and it is what keeps `walkable` from joining two floors.
 */
function placeStairwell(args: {
  readonly cols: number;
  readonly lobbyRow: number;
  readonly originRow: number;
  readonly blockTile: (tile: OfficeTilePos) => void;
}): OfficeTilePos | null {
  const { blockTile, cols, lobbyRow, originRow } = args;
  const col = cols - 1 - STAIRS_TILES;
  const row = lobbyRow - (STAIRS_TILES - 1);
  if (col <= 0 || row <= originRow + 1) return null;
  for (let dCol = 0; dCol < STAIRS_TILES; dCol += 1) {
    for (let dRow = 0; dRow < STAIRS_TILES; dRow += 1) {
      blockTile({ col: col + dCol, row: row + dRow });
    }
  }
  return { col, row };
}

// ---- What the packing produces --------------------------------------- //

/*
 * Keep packing independent of decoration. Adding identities, ownership,
 * anchors, corridors and signs must not change the geometry.
 */

/** A desk, as packed. The decoration gives it an identity and an owner. */
interface PlacedDesk {
  readonly agentId: string;
  /** Top-left tile of the two-tile-wide desk. */
  readonly deskTile: OfficeTilePos;
  /** The chair tile, directly below the desk's left tile. */
  readonly chairTile: OfficeTilePos;
  /** A root agent (no parent on the floor) gets a manager desk with a plant. */
  readonly manager: boolean;
}

/** A cabin, as packed. The decoration adds the tile a visitor stands on. */
interface PlacedRoom {
  readonly rootAgentId: string;
  readonly bounds: OfficeTileRect;
  readonly doorTile: OfficeTilePos;
  readonly signTile: OfficeTilePos;
  readonly pods: ReadonlyArray<OfficePod>;
}

/** An errand spot, as packed. The decoration adds its approach and target. */
interface PlacedSpot {
  readonly kind: OfficeErrandSpot["kind"];
  readonly tile: OfficeTilePos;
  readonly facing: OfficeFacing;
}

/** A storey, as packed. The decoration adds its corridors and queue facing. */
interface PlacedFloor {
  readonly hostId: string | null;
  readonly bounds: OfficeTileRect;
  readonly doorTile: OfficeTilePos;
  readonly lobbyTile: OfficeTilePos;
  readonly receptionTile: OfficeTilePos;
  readonly receptionQueueTiles: ReadonlyArray<OfficeTilePos>;
  readonly clockTile: OfficeTilePos;
  readonly stairsTile: OfficeTilePos | null;
  readonly errandSpots: ReadonlyArray<PlacedSpot>;
  readonly cafeteria: OfficeTileRect | null;
  readonly gameRoom: OfficeTileRect | null;
  readonly areaSigns: ReadonlyArray<OfficeAreaSign>;
  readonly amenities: ReadonlyArray<OfficeAmenity>;
  readonly civic: ReadonlyArray<OfficeCivicRoom>;
  /**
   * Merge civic seats into OfficeLayout.seats so claims, locate, hit tests
   * and culling all use the same registry.
   */
  readonly civicSeats: ReadonlyArray<OfficeSeat>;
  readonly road: OfficeRoad;
}

// ---- Fitting out a storey -------------------------------------------- //

/** Update props and walkability together so routes avoid solid furniture. */
interface PlanContext {
  readonly cols: number;
  readonly rows: number;
  readonly props: OfficeProp[];
  readonly walkable: boolean[][];
}

/** Deterministic expansion order, matching the path finder's. */
const FLOOD_OFFSETS: ReadonlyArray<OfficeTilePos> = [
  { col: 0, row: -1 },
  { col: 0, row: 1 },
  { col: -1, row: 0 },
  { col: 1, row: 0 },
];

function tileKey(tile: OfficeTilePos): string {
  return `${tile.col},${tile.row}`;
}

function withinRect(bounds: OfficeTileRect, tile: OfficeTilePos): boolean {
  return (
    tile.col >= bounds.col &&
    tile.col < bounds.col + bounds.cols &&
    tile.row >= bounds.row &&
    tile.row < bounds.row + bounds.rows
  );
}

function blockPlanTile(context: PlanContext, tile: OfficeTilePos): void {
  if (tile.row < 0 || tile.row >= context.rows) return;
  if (tile.col < 0 || tile.col >= context.cols) return;
  context.walkable[tile.row][tile.col] = false;
}

function addBlockingProp(context: PlanContext, prop: OfficeProp): void {
  context.props.push(prop);
  blockPlanTile(context, prop.tile);
}

/** One flood per storey excludes unreachable errand destinations. */
function reachableFrom(
  context: PlanContext,
  start: OfficeTilePos,
): ReadonlySet<string> {
  const seen = new Set<string>();
  if (start.row < 0 || start.row >= context.rows) return seen;
  if (start.col < 0 || start.col >= context.cols) return seen;
  if (!context.walkable[start.row][start.col]) return seen;
  const queue: OfficeTilePos[] = [start];
  seen.add(tileKey(start));
  let head = 0;
  while (head < queue.length) {
    const tile = queue[head];
    head += 1;
    for (const offset of FLOOD_OFFSETS) {
      const next: OfficeTilePos = {
        col: tile.col + offset.col,
        row: tile.row + offset.row,
      };
      if (next.row < 0 || next.row >= context.rows) continue;
      if (next.col < 0 || next.col >= context.cols) continue;
      if (!context.walkable[next.row][next.col]) continue;
      const key = tileKey(next);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push(next);
    }
  }
  return seen;
}

/**
 * Derive fixtures and their errand spots from the same spec and bounds
 * so both passes agree on the geometry.
 */
interface RoomPlan {
  readonly spec: RoomSpec;
  readonly bounds: OfficeTileRect;
  readonly doorTile: OfficeTilePos;
  readonly signTile: OfficeTilePos;
}

interface AmenityPlan extends RoomPlan {
  readonly spec: AmenitySpec;
}

interface CivicPlan extends RoomPlan {
  readonly spec: CivicColumnSpec;
}

function isCivicPlan(plan: RoomPlan): plan is CivicPlan {
  return plan.spec.kind === "infirmary" || plan.spec.kind === "waiting-room";
}

function isAmenityPlan(plan: RoomPlan): plan is AmenityPlan {
  return !isCivicPlan(plan);
}

/** Furnish the empty floor's corner even though it has no amenity rooms. */
interface CornerFittings {
  readonly coffeeTile: OfficeTilePos;
  readonly coolerTile: OfficeTilePos;
}

/**
 * Measure from the building's final right interior edge so narrower storeys
 * align with the rest.
 */
function planRoom(placement: RoomPlacement, cols: number): RoomPlan {
  const { spec } = placement;
  const col = cols - 2 - placement.rightOffset - (spec.cols - 1);
  const bounds: OfficeTileRect = {
    col,
    row: placement.row,
    cols: spec.cols,
    rows: spec.rows,
  };
  return {
    spec,
    bounds,
    // In the bottom wall, two columns short of the right one, so the way out is
    // never the way past somebody eating.
    doorTile: {
      col: col + spec.cols - ROOM_DOOR_RIGHT_OFFSET,
      row: placement.row + spec.rows - 1,
    },
    signTile: {
      col: col + AREA_SIGN_COL_OFFSET,
      row: placement.row + ROOM_FACE_ROW,
    },
  };
}

/** A run of `count` fixtures laid at a fixed pitch along one of a room's rows. */
function pitchedTiles(
  bounds: OfficeTileRect,
  row: number,
  first: number,
  run: { readonly count: number; readonly pitch: number },
): ReadonlyArray<OfficeTilePos> {
  const tiles: OfficeTilePos[] = [];
  for (let index = 0; index < run.count; index += 1) {
    tiles.push({
      col: bounds.col + pitchedCol(first, run.pitch, index),
      row: bounds.row + row,
    });
  }
  return tiles;
}

function cafeteriaTableTiles(
  spec: CafeteriaSpec,
  bounds: OfficeTileRect,
): ReadonlyArray<OfficeTilePos> {
  return pitchedTiles(bounds, ROOM_TABLE_ROW, CAFETERIA_TABLE_COL_OFFSET, {
    count: spec.tables,
    pitch: CAFE_TABLE_PITCH_TILES,
  });
}

function cafeteriaSofaTiles(
  spec: CafeteriaSpec,
  bounds: OfficeTileRect,
): ReadonlyArray<OfficeTilePos> {
  return pitchedTiles(bounds, ROOM_FIXTURE_ROW, CAFETERIA_SOFA_COL_OFFSET, {
    count: spec.sofas,
    pitch: SOFA_PITCH_TILES,
  });
}

function napBagTiles(
  spec: NapSpec,
  bounds: OfficeTileRect,
): ReadonlyArray<OfficeTilePos> {
  const tiles: OfficeTilePos[] = [];
  for (let index = 0; index < spec.bags; index += 1) {
    tiles.push({
      col:
        bounds.col +
        pitchedCol(
          NAP_BAG_COL_OFFSET,
          NAP_BAG_PITCH_TILES,
          index % NAP_BAGS_PER_ROW,
        ),
      // A clear row between rows of bags: a bag is walked ONTO, so the one
      // behind it must not be the only way to reach it.
      row:
        bounds.row +
        ROOM_FIXTURE_ROW +
        Math.floor(index / NAP_BAGS_PER_ROW) * NAP_BAG_PITCH_TILES,
    });
  }
  return tiles;
}

function libraryBookcaseTiles(
  spec: LibrarySpec,
  bounds: OfficeTileRect,
): ReadonlyArray<OfficeTilePos> {
  return pitchedTiles(bounds, ROOM_FIXTURE_ROW, LIBRARY_BOOKCASE_COL_OFFSET, {
    count: spec.bookcases,
    pitch: 1,
  });
}

function libraryChairTiles(
  spec: LibrarySpec,
  bounds: OfficeTileRect,
): ReadonlyArray<OfficeTilePos> {
  return pitchedTiles(bounds, ROOM_TABLE_ROW, LIBRARY_CHAIR_COL_OFFSET, {
    count: spec.chairs,
    pitch: LIBRARY_CHAIR_PITCH_TILES,
  });
}

function gardenTreeTiles(
  spec: GardenSpec,
  bounds: OfficeTileRect,
): ReadonlyArray<OfficeTilePos> {
  return pitchedTiles(bounds, ROOM_FIXTURE_ROW, GARDEN_TREE_COL_OFFSET, {
    count: spec.trees,
    pitch: GARDEN_TREE_PITCH_TILES,
  });
}

function gardenBenchTiles(
  spec: GardenSpec,
  bounds: OfficeTileRect,
): ReadonlyArray<OfficeTilePos> {
  return pitchedTiles(bounds, ROOM_TABLE_ROW, GARDEN_BENCH_COL_OFFSET, {
    count: spec.benches,
    pitch: GARDEN_BENCH_PITCH_TILES,
  });
}

function gymTreadmillTiles(
  spec: GymSpec,
  bounds: OfficeTileRect,
): ReadonlyArray<OfficeTilePos> {
  return pitchedTiles(bounds, ROOM_FIXTURE_ROW, GYM_TREADMILL_COL_OFFSET, {
    count: spec.treadmills,
    pitch: GYM_TREADMILL_PITCH_TILES,
  });
}

/**
 * One civic seat as the plan lays it: the tile its furniture is drawn from and
 * the way its occupant looks. A bed is two tiles wide and lain on lengthwise; a
 * lounge chair is one tile and faces the table across the room.
 */
interface CivicSeatTile {
  readonly tile: OfficeTilePos;
  readonly facing: OfficeFacing;
}

/** Face down to match the bed sprite, head toward the back wall. */
function infirmaryBedTiles(
  spec: InfirmarySpec,
  bounds: OfficeTileRect,
): ReadonlyArray<CivicSeatTile> {
  const tiles: CivicSeatTile[] = [];
  for (let index = 0; index < spec.beds; index += 1) {
    tiles.push({
      tile: {
        col:
          bounds.col +
          pitchedCol(
            INFIRMARY_BED_COL_OFFSET,
            INFIRMARY_BED_PITCH_TILES,
            index % INFIRMARY_BEDS_PER_ROW,
          ),
        row:
          bounds.row +
          ROOM_FIXTURE_ROW +
          Math.floor(index / INFIRMARY_BEDS_PER_ROW) * INFIRMARY_BED_ROW_PITCH,
      },
      facing: "down",
    });
  }
  return tiles;
}

/**
 * Face the rows across the tables. List the back row first so assigning
 * seats in arrival order fills one row before the other.
 */
function loungeChairTiles(
  spec: LoungeSpec,
  bounds: OfficeTileRect,
): ReadonlyArray<CivicSeatTile> {
  const perRow = loungeChairsPerRow(spec.chairs);
  const tiles: CivicSeatTile[] = [];
  const run = (count: number, row: number, facing: OfficeFacing): void => {
    for (let index = 0; index < count; index += 1) {
      tiles.push({
        tile: {
          col:
            bounds.col +
            pitchedCol(
              LOUNGE_CHAIR_COL_OFFSET,
              LOUNGE_CHAIR_PITCH_TILES,
              index,
            ),
          row: bounds.row + row,
        },
        facing,
      });
    }
  };
  run(perRow.back, ROOM_FIXTURE_ROW, "down");
  run(perRow.front, ROOM_SEAT_ROW, "up");
  return tiles;
}

function loungeTableTiles(
  spec: LoungeSpec,
  bounds: OfficeTileRect,
): ReadonlyArray<OfficeTilePos> {
  return pitchedTiles(bounds, ROOM_TABLE_ROW, LOUNGE_TABLE_COL_OFFSET, {
    count: loungeTableCount(spec.chairs),
    pitch: LOUNGE_TABLE_PITCH_TILES,
  });
}

/**
 * Use the cabin ring and single door so the scene can reuse its wall
 * sprites. The garden substitutes a hedge with the same footprint.
 */
function buildRoomShell(
  context: PlanContext,
  bounds: OfficeTileRect,
  doorTile: OfficeTilePos,
): void {
  const { col, row, cols, rows } = bounds;
  const right = col + cols - 1;
  const bottom = row + rows - 1;
  for (let scanCol = col; scanCol <= right; scanCol += 1) {
    for (let top = row; top < row + CABIN_TOP_WALL_ROWS; top += 1) {
      blockPlanTile(context, { col: scanCol, row: top });
    }
    blockPlanTile(context, { col: scanCol, row: bottom });
  }
  for (
    let scanRow = row + CABIN_TOP_WALL_ROWS;
    scanRow < bottom;
    scanRow += 1
  ) {
    blockPlanTile(context, { col, row: scanRow });
    blockPlanTile(context, { col: right, row: scanRow });
  }
  context.walkable[doorTile.row][doorTile.col] = true;
}

/** A two-tile-wide piece of furniture: drawn from its left tile, blocked across. */
function addWideProp(
  context: PlanContext,
  sprite: OfficeSpriteName,
  tile: OfficeTilePos,
  widthTiles: number,
): void {
  context.props.push({ sprite: { name: sprite }, tile });
  for (let offset = 0; offset < widthTiles; offset += 1) {
    blockPlanTile(context, { col: tile.col + offset, row: tile.row });
  }
}

/**
 * Keep the occupied tile walkable or the flood will exclude it. The scene
 * reserves it for one agent for the duration of the errand.
 */
function addOccupiableProp(context: PlanContext, prop: OfficeProp): void {
  context.props.push(prop);
}

function buildCafeteria(
  context: PlanContext,
  spec: CafeteriaSpec,
  bounds: OfficeTileRect,
): void {
  const { col, row } = bounds;
  const fixtureRow = row + ROOM_FIXTURE_ROW;
  // On the wall face over the coffee machine, exactly where a cabin hangs its
  // sign - the board is what says which of the three fixtures is the coffee.
  addBlockingProp(context, {
    sprite: { name: "menu-board" },
    tile: { col: col + CAFETERIA_COFFEE_COL_OFFSET, row: row + ROOM_FACE_ROW },
  });
  addBlockingProp(context, {
    sprite: { name: "coffee-machine" },
    tile: { col: col + CAFETERIA_COFFEE_COL_OFFSET, row: fixtureRow },
  });
  addBlockingProp(context, {
    sprite: { name: "water-cooler" },
    tile: { col: col + CAFETERIA_COOLER_COL_OFFSET, row: fixtureRow },
  });
  addBlockingProp(context, {
    sprite: { name: "vending" },
    tile: { col: col + CAFETERIA_VENDING_COL_OFFSET, row: fixtureRow },
  });
  for (const tile of cafeteriaTableTiles(spec, bounds)) {
    addWideProp(context, "cafe-table", tile, CAFE_TABLE_WIDTH_TILES);
  }
  // Two tiles wide like a table, and blocked across both: a sofa is furniture
  // you sit ON from the front, never a tile the room routes through.
  for (const tile of cafeteriaSofaTiles(spec, bounds)) {
    addWideProp(context, "sofa", tile, SOFA_WIDTH_TILES);
  }
}

function buildGameRoom(
  context: PlanContext,
  spec: GameSpec,
  bounds: OfficeTileRect,
): void {
  const { col, row } = bounds;
  addBlockingProp(context, {
    sprite: { name: "arcade" },
    tile: { col: col + GAME_ARCADE_COL_OFFSET, row: row + ROOM_FIXTURE_ROW },
  });
  const tables = gameTableColumnsOf(spec);
  const tableRow = row + ROOM_TABLE_ROW;
  addWideProp(
    context,
    "pingpong-table",
    { col: col + tables.pingpong, row: tableRow },
    PINGPONG_TABLE_WIDTH_TILES,
  );
  const foosball = tables.foosball;
  if (foosball !== null) {
    addWideProp(
      context,
      "foosball",
      { col: col + foosball, row: tableRow },
      FOOSBALL_WIDTH_TILES,
    );
    addBlockingProp(context, {
      sprite: { name: "dartboard" },
      tile: { col: col + GAME_DARTBOARD_COL_OFFSET, row: row + ROOM_FACE_ROW },
    });
  }
  const chess = tables.chess;
  if (chess === null) return;
  addWideProp(
    context,
    "chess-table",
    { col: col + chess, row: tableRow },
    CHESS_WIDTH_TILES,
  );
  addBlockingProp(context, {
    sprite: { name: "tv" },
    tile: { col: col + GAME_TV_COL_OFFSET, row: row + ROOM_FACE_ROW },
  });
  addWideProp(
    context,
    "sofa",
    { col: col + GAME_TV_COL_OFFSET, row: row + ROOM_FIXTURE_ROW },
    SOFA_WIDTH_TILES,
  );
}

/** Bags in a grid, each one a tile an agent lies down ON. */
function buildNapRoom(
  context: PlanContext,
  spec: NapSpec,
  bounds: OfficeTileRect,
): void {
  for (const tile of napBagTiles(spec, bounds)) {
    addOccupiableProp(context, { sprite: { name: "sleep-bag" }, tile });
  }
}

function buildLibrary(
  context: PlanContext,
  spec: LibrarySpec,
  bounds: OfficeTileRect,
): void {
  for (const tile of libraryBookcaseTiles(spec, bounds)) {
    addBlockingProp(context, { sprite: { name: "bookcase" }, tile });
  }
  for (const tile of libraryChairTiles(spec, bounds)) {
    addOccupiableProp(context, { sprite: { name: "armchair" }, tile });
  }
}

function buildGarden(
  context: PlanContext,
  spec: GardenSpec,
  bounds: OfficeTileRect,
): void {
  for (const tile of gardenTreeTiles(spec, bounds)) {
    addBlockingProp(context, { sprite: { name: "tree" }, tile });
  }
  for (const tile of gardenBenchTiles(spec, bounds)) {
    addWideProp(context, "bench", tile, BENCH_WIDTH_TILES);
  }
}

/** Treadmills against the back wall, each one a tile an agent runs ON. */
function buildGym(
  context: PlanContext,
  spec: GymSpec,
  bounds: OfficeTileRect,
): void {
  for (const tile of gymTreadmillTiles(spec, bounds)) {
    addOccupiableProp(context, { sprite: { name: "treadmill" }, tile });
  }
}

/**
 * The seat painter draws beds and chairs from layout.seats. Props would
 * duplicate them and bypass the seat budget. Leave their tiles open for
 * occupants to reach. Civic rooms have no errands and corridorTilesOf
 * excludes them from strolls.
 */
function buildCivicRoom(context: PlanContext, plan: CivicPlan): void {
  buildRoomShell(context, plan.bounds, plan.doorTile);
  const { spec } = plan;
  if (spec.kind === "infirmary") {
    // The cross distinguishes the infirmary from the nap room at a glance.
    addBlockingProp(context, {
      sprite: { name: "cross-sign" },
      tile: {
        col: plan.bounds.col + plan.bounds.cols - 2,
        row: plan.bounds.row + ROOM_FACE_ROW,
      },
    });
    return;
  }
  // Leave gaps between solid tables to connect the aisle and seat rows
  // to the door.
  for (const tile of loungeTableTiles(spec, plan.bounds)) {
    addWideProp(context, "low-table", tile, LOW_TABLE_WIDTH_TILES);
  }
}

function buildAmenity(context: PlanContext, plan: AmenityPlan): void {
  buildRoomShell(context, plan.bounds, plan.doorTile);
  const { spec } = plan;
  if (spec.kind === "cafeteria") buildCafeteria(context, spec, plan.bounds);
  else if (spec.kind === "game") buildGameRoom(context, spec, plan.bounds);
  else if (spec.kind === "nap") buildNapRoom(context, spec, plan.bounds);
  else if (spec.kind === "library") buildLibrary(context, spec, plan.bounds);
  else if (spec.kind === "garden") buildGarden(context, spec, plan.bounds);
  else buildGym(context, spec, plan.bounds);
}

/** Space the machines two columns apart so each has aisle access. */
function buildCornerFittings(
  context: PlanContext,
  build: FloorBuild,
): CornerFittings {
  const row = build.originRow + BUILDING_TOP_WALL_ROWS;
  const coffeeTile: OfficeTilePos = {
    col: context.cols - CORNER_COFFEE_COL_OFFSET,
    row,
  };
  addBlockingProp(context, {
    sprite: { name: "coffee-machine" },
    tile: coffeeTile,
  });
  const coolerCol = context.cols - CORNER_COOLER_COL_OFFSET;
  const coolerTile: OfficeTilePos = { col: coolerCol, row };
  addBlockingProp(context, {
    sprite: { name: "water-cooler" },
    tile: coolerTile,
  });
  return { coffeeTile, coolerTile };
}

// ---- Errand spots ----------------------------------------------------- //

interface SpotBuilder {
  readonly context: PlanContext;
  readonly spots: PlacedSpot[];
  readonly used: Set<string>;
  /** Tiles the floor already owes to something else: the door, the lobby, the queue. */
  readonly blocked: ReadonlySet<string>;
  readonly reachable: ReadonlySet<string>;
}

interface ErrandSpotRequest {
  readonly context: PlanContext;
  readonly build: FloorBuild;
  readonly lobbyTile: OfficeTilePos;
  readonly blocked: ReadonlySet<string>;
  readonly amenities: ReadonlyArray<AmenityPlan>;
  /** Exclude civic rooms from idle errands. Only status sends agents there. */
  readonly civic: ReadonlyArray<CivicPlan>;
  readonly corner: CornerFittings | null;
  readonly rooms: ReadonlyArray<PlacedRoom>;
  readonly stairsTile: OfficeTilePos | null;
}

/**
 * The flood covers only walkable tiles and stays valid while placing spots.
 * Also exclude reserved tiles and earlier spots to prevent collisions.
 */
function addSpot(
  builder: SpotBuilder,
  kind: OfficeErrandSpot["kind"],
  tile: OfficeTilePos,
  facing: OfficeFacing,
): boolean {
  const key = tileKey(tile);
  if (builder.used.has(key)) return false;
  if (builder.blocked.has(key)) return false;
  if (!builder.reachable.has(key)) return false;
  builder.used.add(key);
  builder.spots.push({ kind, tile, facing });
  return true;
}

function addCafeteriaSpots(
  builder: SpotBuilder,
  spec: CafeteriaSpec,
  bounds: OfficeTileRect,
): void {
  const aisleRow = bounds.row + ROOM_AISLE_ROW;
  addSpot(
    builder,
    "coffee",
    { col: bounds.col + CAFETERIA_COFFEE_COL_OFFSET, row: aisleRow },
    "up",
  );
  // Face the two cooler spots toward each other for conversation.
  const coolerCol = bounds.col + CAFETERIA_COOLER_COL_OFFSET;
  addSpot(builder, "cooler", { col: coolerCol, row: aisleRow }, "right");
  addSpot(builder, "cooler", { col: coolerCol + 1, row: aisleRow }, "left");
  addSpot(
    builder,
    "vending",
    { col: bounds.col + CAFETERIA_VENDING_COL_OFFSET, row: aisleRow },
    "up",
  );
  for (const table of cafeteriaTableTiles(spec, bounds)) {
    for (let offset = 0; offset < CAFE_TABLE_WIDTH_TILES; offset += 1) {
      addSpot(
        builder,
        "cafe",
        { col: table.col + offset, row: bounds.row + ROOM_SEAT_ROW },
        "up",
      );
    }
  }
  // Use one aisle seat per sofa tile. Face the sofa on approach, then let
  // the scene turn the seated agent toward the room.
  for (const sofa of cafeteriaSofaTiles(spec, bounds)) {
    for (let offset = 0; offset < SOFA_WIDTH_TILES; offset += 1) {
      addSpot(builder, "sofa", { col: sofa.col + offset, row: aisleRow }, "up");
    }
  }
}

/** Face the two players toward each other across their table. */
function addFacingPair(
  builder: SpotBuilder,
  kind: OfficeErrandSpot["kind"],
  tile: OfficeTilePos,
  widthTiles: number,
): void {
  addSpot(builder, kind, { col: tile.col - 1, row: tile.row }, "right");
  addSpot(builder, kind, { col: tile.col + widthTiles, row: tile.row }, "left");
}

function addGameRoomSpots(
  builder: SpotBuilder,
  spec: GameSpec,
  bounds: OfficeTileRect,
): void {
  const tables = gameTableColumnsOf(spec);
  const tableRow = bounds.row + ROOM_TABLE_ROW;
  const aisleRow = bounds.row + ROOM_AISLE_ROW;
  addFacingPair(
    builder,
    "pingpong",
    { col: bounds.col + tables.pingpong, row: tableRow },
    PINGPONG_TABLE_WIDTH_TILES,
  );
  addSpot(
    builder,
    "arcade",
    { col: bounds.col + GAME_ARCADE_COL_OFFSET, row: aisleRow },
    "up",
  );
  const foosball = tables.foosball;
  if (foosball !== null) {
    addFacingPair(
      builder,
      "foosball",
      { col: bounds.col + foosball, row: tableRow },
      FOOSBALL_WIDTH_TILES,
    );
    // Match the bin throw, two rows back and facing up.
    addSpot(
      builder,
      "darts",
      {
        col: bounds.col + GAME_DARTBOARD_COL_OFFSET,
        row: bounds.row + ROOM_FACE_ROW + DARTS_SPOT_ROW_OFFSET,
      },
      "up",
    );
  }
  const chess = tables.chess;
  if (chess === null) return;
  addFacingPair(
    builder,
    "chess",
    { col: bounds.col + chess, row: tableRow },
    CHESS_WIDTH_TILES,
  );
  // On the aisle in front of the sofa, looking up at the television over it.
  for (let offset = 0; offset < SOFA_WIDTH_TILES; offset += 1) {
    addSpot(
      builder,
      "console",
      { col: bounds.col + GAME_TV_COL_OFFSET + offset, row: aisleRow },
      "up",
    );
  }
}

/** On the fixture itself, facing describes the occupant's final direction. */
function addOccupiedSpots(
  builder: SpotBuilder,
  kind: OfficeErrandSpot["kind"],
  tiles: ReadonlyArray<OfficeTilePos>,
  facing: OfficeFacing,
): void {
  for (const tile of tiles) addSpot(builder, kind, tile, facing);
}

function addGardenSpots(
  builder: SpotBuilder,
  spec: GardenSpec,
  bounds: OfficeTileRect,
): void {
  // Sitting on a bench you face OUT over the garden, not into the backrest.
  for (const bench of gardenBenchTiles(spec, bounds)) {
    for (let offset = 0; offset < BENCH_WIDTH_TILES; offset += 1) {
      addSpot(
        builder,
        "garden",
        { col: bench.col + offset, row: bounds.row + ROOM_SEAT_ROW },
        "down",
      );
    }
  }
  for (let index = 0; index < spec.strolls; index += 1) {
    addSpot(
      builder,
      "garden",
      {
        col: bounds.col + GARDEN_STROLL_COL_OFFSETS[index],
        row: bounds.row + ROOM_AISLE_ROW,
      },
      "down",
    );
  }
}

function addAmenitySpots(builder: SpotBuilder, plan: AmenityPlan): void {
  const { spec, bounds } = plan;
  if (spec.kind === "cafeteria") addCafeteriaSpots(builder, spec, bounds);
  else if (spec.kind === "game") addGameRoomSpots(builder, spec, bounds);
  else if (spec.kind === "nap") {
    addOccupiedSpots(builder, "nap", napBagTiles(spec, bounds), "down");
  } else if (spec.kind === "library") {
    addOccupiedSpots(builder, "read", libraryChairTiles(spec, bounds), "down");
  } else if (spec.kind === "garden") addGardenSpots(builder, spec, bounds);
  else {
    addOccupiedSpots(
      builder,
      "treadmill",
      gymTreadmillTiles(spec, bounds),
      "up",
    );
  }
}

function addCornerSpots(builder: SpotBuilder, corner: CornerFittings): void {
  addSpot(
    builder,
    "coffee",
    { col: corner.coffeeTile.col, row: corner.coffeeTile.row + 1 },
    "up",
  );
  const cooler = corner.coolerTile;
  addSpot(builder, "cooler", { col: cooler.col, row: cooler.row + 1 }, "right");
  addSpot(
    builder,
    "cooler",
    { col: cooler.col + 1, row: cooler.row + 1 },
    "left",
  );
}

/** The aisle under the storey's own wall face, where its fittings hang. */
function addWallSpots(builder: SpotBuilder, build: FloorBuild): void {
  const faceRow = build.originRow + 1;
  const aisleRow = build.originRow + BUILDING_TOP_WALL_ROWS;
  for (const prop of builder.context.props) {
    if (prop.tile.row !== faceRow) continue;
    if (prop.sprite.name !== "whiteboard") continue;
    addSpot(builder, "whiteboard", { col: prop.tile.col, row: aisleRow }, "up");
  }
  let windows = 0;
  for (const prop of builder.context.props) {
    if (windows >= MAX_WINDOW_SPOTS) break;
    if (prop.tile.row !== faceRow) continue;
    if (prop.sprite.name !== "window") continue;
    const added = addSpot(
      builder,
      "window",
      { col: prop.tile.col, row: aisleRow },
      "up",
    );
    if (added) windows += 1;
  }
}

/**
 * Water from one row below so the can reaches the leaves. Stand one row
 * farther back to look without taking the watering spot.
 */
function addPlantSpots(builder: SpotBuilder, build: FloorBuild): void {
  const top = build.originRow;
  const bottom = top + build.localRows - 1;
  for (const prop of builder.context.props) {
    if (prop.sprite.name !== "plant") continue;
    if (prop.tile.row < top || prop.tile.row > bottom) continue;
    addSpot(
      builder,
      "water-plant",
      { col: prop.tile.col, row: prop.tile.row + 1 },
      "up",
    );
    addSpot(
      builder,
      "plant",
      { col: prop.tile.col, row: prop.tile.row + 2 },
      "up",
    );
  }
}

function addBinSpots(builder: SpotBuilder, build: FloorBuild): void {
  const top = build.originRow;
  const bottom = top + build.localRows - 1;
  for (const prop of builder.context.props) {
    if (prop.sprite.name !== "bin") continue;
    if (prop.tile.row < top || prop.tile.row > bottom) continue;
    addSpot(
      builder,
      "bin",
      { col: prop.tile.col, row: prop.tile.row + BIN_SPOT_ROW_OFFSET },
      "up",
    );
  }
}

/**
 * Look in from outside the door. The scene knows which agent is idle and
 * excludes that agent's own cabin.
 */
function addPeekSpots(
  builder: SpotBuilder,
  build: FloorBuild,
  rooms: ReadonlyArray<PlacedRoom>,
): void {
  const top = build.originRow;
  const bottom = top + build.localRows - 1;
  for (const room of rooms) {
    const door = room.doorTile;
    if (door.row < top || door.row > bottom) continue;
    addSpot(builder, "peek", { col: door.col, row: door.row + 1 }, "up");
  }
}

/**
 * Only stacked buildings offer this errand, so the scene need not count
 * storeys.
 */
function addStairsSpot(
  builder: SpotBuilder,
  stairsTile: OfficeTilePos | null,
): void {
  if (stairsTile === null) return;
  // Left of the well, on each of the two rows it spans: the first that is
  // walkable wins, and a well hard against furniture simply offers none.
  for (let offset = 0; offset < STAIRS_TILES; offset += 1) {
    const tile: OfficeTilePos = {
      col: stairsTile.col - 1,
      row: stairsTile.row + offset,
    };
    if (addSpot(builder, "stairs", tile, "right")) return;
  }
}

/** Sample in column order to spread spots across the floor. */
function addCorridorSpots(
  builder: SpotBuilder,
  request: ErrandSpotRequest,
): void {
  const { context, build } = request;
  const firstRow = build.originRow + BUILDING_TOP_WALL_ROWS + 1;
  const lobbyRow = request.lobbyTile.row;
  const candidates: OfficeTilePos[] = [];
  for (let col = 1; col < context.cols - 1; col += 1) {
    for (let row = firstRow; row < lobbyRow; row += 1) {
      const tile: OfficeTilePos = { col, row };
      const key = tileKey(tile);
      if (builder.used.has(key) || builder.blocked.has(key)) continue;
      if (!builder.reachable.has(key)) continue;
      if (request.rooms.some((room) => withinRect(room.bounds, tile))) continue;
      // Keep idle agents out of rooms reserved for errands or status.
      if (request.amenities.some((plan) => withinRect(plan.bounds, tile))) {
        continue;
      }
      if (request.civic.some((plan) => withinRect(plan.bounds, tile))) continue;
      candidates.push(tile);
    }
  }
  const wanted = Math.min(MAX_CORRIDOR_SPOTS, candidates.length);
  const span = candidates.length - 1;
  for (let index = 0; index < wanted; index += 1) {
    const pick = wanted === 1 ? 0 : Math.floor((index * span) / (wanted - 1));
    addSpot(builder, "corridor", candidates[pick], "down");
  }
}

function errandSpotsFor(request: ErrandSpotRequest): ReadonlyArray<PlacedSpot> {
  const builder: SpotBuilder = {
    context: request.context,
    spots: [],
    used: new Set<string>(),
    blocked: request.blocked,
    // Reachability is asked from the LOBBY rather than from each desk: the
    // corridor that reaches every chair is the same one that reaches the lobby,
    // so one flood answers for the whole storey.
    reachable: reachableFrom(request.context, request.lobbyTile),
  };
  const corner = request.corner;
  if (corner !== null) addCornerSpots(builder, corner);
  for (const plan of request.amenities) addAmenitySpots(builder, plan);
  addWallSpots(builder, request.build);
  addPlantSpots(builder, request.build);
  addBinSpots(builder, request.build);
  addPeekSpots(builder, request.build, request.rooms);
  addStairsSpot(builder, request.stairsTile);
  // Last, so a corridor sample can never take a tile one of the named spots
  // above was going to want.
  addCorridorSpots(builder, request);
  return builder.spots;
}

// ---- Assembly --------------------------------------------------------- //

/** Place a desk per agent and outline non-leaf children as pods. */
interface PlacedBlocks {
  readonly desks: Map<string, PlacedDesk>;
  readonly pods: OfficePod[];
}

/**
 * Cycle from a seeded style so the first three sibling pods differ.
 * Excluding the parent's outline would leave only two styles. Alternate
 * tints by depth to distinguish nested pods from their parents.
 */
function podStyleAt(
  leadId: string,
  depth: number,
  index: number,
): OfficePodStyle {
  const start = hashAgentId(`${leadId}:${depth}`) % POD_STYLES.length;
  return POD_STYLES[(start + index) % POD_STYLES.length];
}

function podTintAt(depth: number, rootId: string): "cool" | "warm" {
  const warmFirst = hashAgentId(rootId) % 2 === 1;
  const oddDepth = depth % 2 === 1;
  return oddDepth === warmFirst ? "warm" : "cool";
}

interface PlaceBlockRequest {
  readonly block: BlockPlan;
  readonly tile: OfficeTilePos;
  readonly depth: number;
  readonly rootId: string;
}

/**
 * Pack children below the top-left lead, insetting each pod by its outline
 * so the ring has its own tiles.
 */
function placeBlock(request: PlaceBlockRequest, out: PlacedBlocks): void {
  const { block, tile, depth, rootId } = request;
  out.desks.set(block.agent.id, {
    agentId: block.agent.id,
    deskTile: { col: tile.col, row: tile.row },
    chairTile: { col: tile.col, row: tile.row + 1 },
    // The cabin's own root, and nobody else: a pod lead heads a region, which
    // its outline and plate already say. Keyed on the ROOT rather than on the
    // nesting depth, because a leaf child of the root sits at depth 0 too.
    manager: block.agent.id === rootId,
  });
  let row = tile.row + SLOT_ROWS + BLOCK_GAP_TILES;
  let podIndex = 0;
  for (const packRow of packRowsOf(block.children, block.perRow)) {
    let col = tile.col;
    let bandRows = 0;
    for (const child of packRow) {
      const footprint = footprintOf(child);
      bandRows = Math.max(bandRows, footprint.rows);
      if (child.isPod) {
        const inner: OfficeTilePos = {
          col: col + POD_OUTLINE_TILES,
          row: row + POD_OUTLINE_TILES,
        };
        out.pods.push({
          leadAgentId: child.agent.id,
          depth: depth + 1,
          bounds: {
            col: inner.col,
            row: inner.row,
            cols: child.cols,
            rows: child.rows,
          },
          // The plate hangs on the ring itself, which is why `bounds` excludes
          // it: the interior is what the team works in.
          plateTile: { col, row },
          style: podStyleAt(block.agent.id, depth, podIndex),
          tint: podTintAt(depth + 1, rootId),
        });
        podIndex += 1;
        placeBlock(
          { block: child, tile: inner, depth: depth + 1, rootId },
          out,
        );
      } else {
        placeBlock({ block: child, tile: { col, row }, depth, rootId }, out);
      }
      col += footprint.cols + BLOCK_GAP_TILES;
    }
    row += bandRows + BLOCK_GAP_TILES;
  }
}

function collectCabins(
  builds: ReadonlyArray<FloorBuild>,
  desks: Map<string, PlacedDesk>,
  rooms: PlacedRoom[],
): void {
  for (const build of builds) {
    for (const cabin of build.cabins) {
      const cabinRow = cabin.row + build.originRow;
      const placed: PlacedBlocks = { desks, pods: [] };
      placeBlock(
        {
          block: cabin.block,
          tile: {
            col: cabin.col + CABIN_LEFT_WALL_COLS + CABIN_AISLE_COLS,
            row: cabinRow + CABIN_TOP_WALL_ROWS + CABIN_AISLE_ROWS,
          },
          depth: 0,
          rootId: cabin.root.id,
        },
        placed,
      );
      rooms.push({
        rootAgentId: cabin.root.id,
        pods: placed.pods,
        bounds: {
          col: cabin.col,
          row: cabinRow,
          cols: cabin.cols,
          rows: cabin.rows,
        },
        doorTile: {
          col: cabin.col + Math.floor((cabin.cols - 1) / 2),
          row: cabinRow + cabin.rows - 1,
        },
        signTile: { col: cabin.col + SIGN_COL_OFFSET, row: cabinRow + 1 },
      });
    }
  }
}

function blockDeskTiles(
  walkable: boolean[][],
  desks: ReadonlyMap<string, PlacedDesk>,
): void {
  for (const desk of desks.values()) {
    for (let offset = 0; offset < DESK_WIDTH_TILES; offset += 1) {
      walkable[desk.deskTile.row][desk.deskTile.col + offset] = false;
    }
    // Blocked in the GENERAL grid: a chair belongs to one agent. The path
    // finder is what grants an exception, by always allowing its own goal.
    walkable[desk.chairTile.row][desk.chairTile.col] = false;
  }
}

function addManagerPlants(
  context: PlanContext,
  desks: ReadonlyMap<string, PlacedDesk>,
): void {
  for (const desk of desks.values()) {
    if (!desk.manager) continue;
    addBlockingProp(context, {
      sprite: { name: "plant" },
      tile: {
        col: desk.deskTile.col + PLANT_COL_OFFSET,
        row: desk.deskTile.row,
      },
    });
  }
}

/**
 * Put one bin past the plant in each manager's five-column slot. Keep the
 * last column open as an alternate aisle. Skip occupied tiles to avoid
 * blocking access to the door.
 */
function addCabinBins(
  context: PlanContext,
  desks: ReadonlyMap<string, PlacedDesk>,
): void {
  for (const desk of desks.values()) {
    if (!desk.manager) continue;
    const tile: OfficeTilePos = {
      col: desk.deskTile.col + BIN_COL_OFFSET,
      row: desk.deskTile.row,
    };
    if (tile.col >= context.cols) continue;
    if (!context.walkable[tile.row][tile.col]) continue;
    addBlockingProp(context, { sprite: { name: "bin" }, tile });
  }
}

/**
 * Open the bottom of the ring on the aisle joining the pod's gap rows to
 * the parent's gap. The plate stays blocked as part of the boundary.
 */
function podOpeningOf(pod: OfficePod): OfficeTilePos {
  return {
    col: pod.bounds.col + pod.bounds.cols - BLOCK_AISLE_COLS,
    row: pod.bounds.row + pod.bounds.rows,
  };
}

function blockPodOutlines(
  context: PlanContext,
  rooms: ReadonlyArray<PlacedRoom>,
): void {
  for (const room of rooms) {
    for (const pod of room.pods) {
      const { col, row, cols, rows } = pod.bounds;
      const left = col - POD_OUTLINE_TILES;
      const top = row - POD_OUTLINE_TILES;
      const right = col + cols;
      const bottom = row + rows;
      for (let scanCol = left; scanCol <= right; scanCol += 1) {
        blockPlanTile(context, { col: scanCol, row: top });
        blockPlanTile(context, { col: scanCol, row: bottom });
      }
      for (let scanRow = top; scanRow <= bottom; scanRow += 1) {
        blockPlanTile(context, { col: left, row: scanRow });
        blockPlanTile(context, { col: right, row: scanRow });
      }
      const opening = podOpeningOf(pod);
      context.walkable[opening.row][opening.col] = true;
    }
  }
}

/**
 * Verify that each opening is reachable from the cabin door so a sealed
 * pod cannot strand a team. Drop unreachable rings but keep their desks.
 * Try each round on a copy. Undoing a ring in place could also unblock
 * other obstacles on those tiles.
 */
function resolvePods(context: PlanContext, rooms: PlacedRoom[]): void {
  for (;;) {
    const trial: PlanContext = {
      cols: context.cols,
      rows: context.rows,
      props: [],
      walkable: context.walkable.map((line) => [...line]),
    };
    blockPodOutlines(trial, rooms);
    let dropped = false;
    for (let index = 0; index < rooms.length; index += 1) {
      const room = rooms[index];
      if (room.pods.length === 0) continue;
      const reachable = reachableFrom(trial, room.doorTile);
      const kept = room.pods.filter((pod) =>
        reachable.has(tileKey(podOpeningOf(pod))),
      );
      if (kept.length === room.pods.length) continue;
      rooms[index] = { ...room, pods: kept };
      dropped = true;
    }
    if (dropped) continue;
    blockPodOutlines(context, rooms);
    return;
  }
}

interface FloorFitRequest {
  readonly context: PlanContext;
  readonly build: FloorBuild;
  readonly doorCol: number;
  readonly multiFloor: boolean;
  readonly rooms: ReadonlyArray<PlacedRoom>;
  readonly floorIndex: number;
}

/** The building's own fittings hang on the OUTER wall, clear of every cabin. */
function addWallFittings(
  context: PlanContext,
  wallFaceRow: number,
): OfficeTilePos {
  addBlockingProp(context, {
    sprite: { name: "whiteboard" },
    tile: { col: BUILDING_FIRST_CONTENT_COL, row: wallFaceRow },
  });
  const clockTile: OfficeTilePos = {
    col: BUILDING_FIRST_CONTENT_COL + CLOCK_COL_OFFSET,
    row: wallFaceRow,
  };
  addBlockingProp(context, { sprite: { name: "clock" }, tile: clockTile });
  for (
    let col = BUILDING_FIRST_CONTENT_COL + WINDOW_SPACING_TILES;
    col <= context.cols - 3;
    col += WINDOW_SPACING_TILES
  ) {
    addBlockingProp(context, {
      sprite: { name: "window" },
      tile: { col, row: wallFaceRow },
    });
  }
  return clockTile;
}

/**
 * Host and kind identify a civic room. Use SEAT_ID_NONE for a missing host.
 * A floor index would change when an earlier host joins, losing seat claims.
 */
function civicRoomIdOf(hostId: string | null, kind: OfficeCivicKind): string {
  return [hostId ?? SEAT_ID_NONE, "civic", kind].join("/");
}

/** One civic room and the seats inside it, ready to go onto the storey. */
interface CivicBuild {
  readonly room: OfficeCivicRoom;
  readonly seats: ReadonlyArray<OfficeSeat>;
}

interface CivicRoomRequest {
  readonly plan: CivicPlan;
  readonly hostId: string | null;
  readonly floorIndex: number;
  /** The storey's road, so a room on it can name the tile a vehicle stops at. */
  readonly road: OfficeRoad;
}

/**
 * Number beds and chairs within each room in placement order so the nth
 * seat keeps its ID when other furniture moves.
 */
function buildCivicRecord(request: CivicRoomRequest): CivicBuild {
  const { floorIndex, hostId, plan, road } = request;
  const { spec } = plan;
  const kind: OfficeCivicKind = spec.kind;
  const civicRoomId = civicRoomIdOf(hostId, kind);
  const placed =
    spec.kind === "infirmary"
      ? infirmaryBedTiles(spec, plan.bounds)
      : loungeChairTiles(spec, plan.bounds);
  const width = spec.kind === "infirmary" ? BED_WIDTH_TILES : 1;
  const seats = placed.map<OfficeSeat>((seat, index) => ({
    seatId: `${civicRoomId}/${index}`,
    kind: spec.kind === "infirmary" ? "bed" : "lounge",
    deskTile: seat.tile,
    // A bed is LAIN ON and a lounge chair is SAT IN, so the occupant's own tile
    // is the furniture's own tile - there is no chair beside it to walk to.
    chairTile: seat.tile,
    facing: seat.facing,
    hitTiles: { width, height: 1 },
    hitBox: null,
    floorIndex,
    // A civic seat belongs to no CABIN: it is the room's, and the room is the
    // storey's. `roomId` names a cabin everywhere else and would not resolve.
    roomId: null,
    hostId,
    manager: false,
    civicRoomId,
  }));
  return {
    room: {
      civicRoomId,
      kind,
      bounds: plan.bounds,
      doorTile: plan.doorTile,
      signTile: plan.signTile,
      name: spec.name,
      seatIds: seats.map((seat) => seat.seatId),
      floorIndex,
      // Use the full shell built by buildCivicRoom, walls included.
      enclosure: "walled",
      // Vehicles skip the lounge. anchorInfirmaryToRoad places the
      // infirmary door one tile above the road in the kerb's column.
      kerbTile:
        spec.kind === "infirmary" ? kerbOnRoad(road, plan.doorTile.col) : null,
    },
    seats,
  };
}

/** The road spans the full floor, so the kerb shares the door's column. */
function kerbOnRoad(road: OfficeRoad, col: number): OfficeTilePos {
  const found = road.tiles.find((tile) => tile.col === col);
  return found ?? road.entryTile;
}

/**
 * Draw the lane along the entire lobby row where vehicles can reach the
 * entrance, counter and doors at the foot of the columns. Vehicles ignore
 * walking obstacles such as the counter. In stacked buildings they pass
 * under the stairs for the two tiles before the exit, about a third of a
 * second. Ending the lane early would make vehicles disappear mid-row.
 */
function roadAlongLobby(cols: number, row: number): OfficeRoad {
  const tiles: OfficeTilePos[] = [];
  for (let col = 0; col < cols; col += 1) tiles.push({ col, row });
  return {
    entryTile: tiles[0],
    tiles,
    exitTile: tiles[tiles.length - 1],
  };
}

function fitFloor(request: FloorFitRequest): PlacedFloor {
  const { build, context, doorCol, floorIndex } = request;
  const bottomRow = build.originRow + build.localRows - 1;
  const doorTile: OfficeTilePos = { col: doorCol, row: bottomRow };
  const lobbyTile: OfficeTilePos = { col: doorCol, row: bottomRow - 1 };
  context.walkable[doorTile.row][doorTile.col] = true;
  const road = roadAlongLobby(context.cols, lobbyTile.row);

  const clockTile = addWallFittings(context, build.originRow + 1);
  const placed = build.rooms.map((placement) =>
    planRoom(placement, context.cols),
  );
  const amenities = placed.filter(isAmenityPlan);
  const civicPlans = placed.filter(isCivicPlan);
  const corner =
    placed.length === 0 ? buildCornerFittings(context, build) : null;
  for (const plan of amenities) buildAmenity(context, plan);
  for (const plan of civicPlans) buildCivicRoom(context, plan);

  // Reception stands on the lobby row, one clear tile short of the door so
  // nobody has to squeeze past the counter to get out.
  const counterCol = Math.max(
    1,
    doorCol - RECEPTION_DOOR_GAP_TILES - RECEPTION_WIDTH_TILES,
  );
  const receptionTile: OfficeTilePos = { col: counterCol, row: lobbyTile.row };
  context.props.push({ sprite: { name: "reception" }, tile: receptionTile });
  for (let offset = 0; offset < RECEPTION_WIDTH_TILES; offset += 1) {
    blockPlanTile(context, { col: counterCol + offset, row: lobbyTile.row });
  }
  const queueTiles = receptionQueueTiles(
    context.walkable,
    receptionTile,
    doorTile,
    lobbyTile,
  );

  // Stairs show a stacked building without connecting floors. The scene
  // paints them from this top-left tile as floor tiles, never props.
  const stairsTile = request.multiFloor
    ? placeStairwell({
        cols: context.cols,
        lobbyRow: lobbyTile.row,
        originRow: build.originRow,
        blockTile: (tile) => blockPlanTile(context, tile),
      })
    : null;
  // Mark the lobby with a walkable rug.
  context.props.push({ sprite: { name: "rug" }, tile: lobbyTile });

  // Keep the archive across the entrance from reception for a separate
  // approach. Agents walk into its door. The next storey's wall face below
  // prevents travel between floors.
  const archiveCol = Math.min(
    doorCol + RECEPTION_WIDTH_TILES,
    context.cols - 2,
  );
  const archiveDoor: OfficeTilePos = { col: archiveCol, row: bottomRow };
  context.walkable[archiveDoor.row][archiveDoor.col] = true;
  context.props.push({ sprite: { name: "records-door" }, tile: archiveDoor });

  // The counter's BELL END: one tile past its right edge, clamped inside the
  // floor. The help desk's door and kerb are both taken from this one column,
  // which is what keeps them a tile apart on every floor width.
  const helpDeskBellCol = Math.min(
    receptionTile.col + RECEPTION_WIDTH_TILES,
    context.cols - 2,
  );

  const civicBuilds = civicPlans.map((plan) =>
    buildCivicRecord({ plan, hostId: build.hostId, floorIndex, road }),
  );
  const civic: ReadonlyArray<OfficeCivicRoom> = [
    ...civicBuilds.map((entry) => entry.room),
    // Reception has a civic record for its name, sign and kerb. Keep the
    // existing counter and queue. People stand here so it needs no seats.
    {
      civicRoomId: civicRoomIdOf(build.hostId, "help-desk"),
      kind: "help-desk",
      bounds: {
        col: receptionTile.col,
        row: receptionTile.row - 1,
        cols: RECEPTION_WIDTH_TILES,
        rows: 2,
      },
      // Put the door directly above the bell kerb for Manhattan distance
      // one. Use the same clamped column for both. On one- and two-agent
      // floors the tiles above the counter can be blocked, so the queue
      // can form beside it instead.
      doorTile: { col: helpDeskBellCol, row: receptionTile.row - 1 },
      signTile: receptionTile,
      name: "Front desk",
      seatIds: [],
      floorIndex,
      // The counter blocks movement as furniture. Drawing walls around it
      // would close off access.
      enclosure: "open",
      // One tile past the counter's right end - the bell end, where the queue
      // forms - rather than on the counter itself.
      kerbTile: kerbOnRoad(road, helpDeskBellCol),
    },
    {
      civicRoomId: civicRoomIdOf(build.hostId, "archive"),
      kind: "archive",
      bounds: { col: archiveDoor.col, row: archiveDoor.row, cols: 1, rows: 1 },
      doorTile: archiveDoor,
      // Shift the plate one tile right for screen clearance. The full
      // Front desk name needs 76 px even at 0.7 zoom, beyond the
      // counter's two tiles. Centring Archive on the door can overlap it by
      // 9.8 px. Keep the name intact and shift horizontally because the
      // door is on the storey's last row.
      signTile: { col: archiveDoor.col + 1, row: archiveDoor.row },
      name: "Archive",
      seatIds: [],
      floorIndex,
      // OPEN: one tile, and that tile is a DOOR in the building's own outer
      // wall. The wall is the building's, not this room's.
      enclosure: "open",
      // Nothing drives to the archive: nobody is collected from it.
      kerbTile: null,
    },
  ];

  const blocked = new Set<string>([
    tileKey(doorTile),
    tileKey(lobbyTile),
    tileKey(archiveDoor),
    ...queueTiles.map(tileKey),
  ]);
  return {
    hostId: build.hostId,
    bounds: {
      col: 0,
      row: build.originRow,
      cols: context.cols,
      rows: build.localRows,
    },
    doorTile,
    lobbyTile,
    receptionTile,
    receptionQueueTiles: queueTiles,
    clockTile,
    stairsTile,
    errandSpots: errandSpotsFor({
      context,
      build,
      lobbyTile,
      blocked,
      amenities,
      civic: civicPlans,
      corner,
      rooms: request.rooms,
      stairsTile,
    }),
    // The two rooms that predate the amenity list stay MIRRORED on their own
    // fields: everything that only knows about a break room keeps working.
    cafeteria: amenityBoundsOf(amenities, "cafeteria"),
    gameRoom: amenityBoundsOf(amenities, "game"),
    areaSigns: areaSignsFor(amenities),
    amenities: amenities.map((plan) => ({
      kind: plan.spec.kind,
      bounds: plan.bounds,
      doorTile: plan.doorTile,
      signTile: plan.signTile,
      name: plan.spec.name,
    })),
    civic,
    civicSeats: civicBuilds.flatMap((entry) => entry.seats),
    road,
  };
}

/** Use the planned wall offset to leave the cafeteria menu board clear. */
function areaSignsFor(
  amenities: ReadonlyArray<AmenityPlan>,
): ReadonlyArray<OfficeAreaSign> {
  return amenities.map((plan) => ({
    name: plan.spec.name,
    signTile: plan.signTile,
  }));
}

/** The bounds of the one room of this kind, for the fields that predate the list. */
function amenityBoundsOf(
  amenities: ReadonlyArray<AmenityPlan>,
  kind: OfficeAmenityKind,
): OfficeTileRect | null {
  const found = amenities.find((plan) => plan.spec.kind === kind);
  return found === undefined ? null : found.bounds;
}

// ---- Decoration ------------------------------------------------------- //

/*
 * Derive the shared view data from the packed geometry without feeding it
 * back into placement. Resolve ownership, spot targets, stroll tiles and
 * lettering once here for the scene.
 */

const FLOOR_SEAT_KIND: OfficeSeatKind = "desk";
/** Seats face up: the screen is ahead and the viewer sees the back of a head. */
const FLOOR_SEAT_FACING: OfficeFacing = "up";
/** Somebody at the counter has their back to the room, as they always have. */
const FLOOR_QUEUE_FACING: OfficeFacing = "down";
/** The desk row and the chair row under it: the box the scene hit-tests today. */
const SEAT_HIT_ROWS = 2;
/** Stands in a seat id for a host or a room that is not there. */
const SEAT_ID_NONE = "-";
/** Cabin and amenity signs are two tiles wide; a pod plate is one. */
const ROOM_SIGN_WIDTH_TILES = 2;
const POD_PLATE_WIDTH_TILES = 1;
/** First content row of a storey, past its cap and its wall face. */
const CORRIDOR_FIRST_ROW_OFFSET = 2;

/** The storey a row belongs to. Storeys share a wall row; the upper one wins. */
function floorIndexOfRow(
  floors: ReadonlyArray<PlacedFloor>,
  row: number,
): number {
  for (let index = 0; index < floors.length; index += 1) {
    const bounds = floors[index].bounds;
    if (row >= bounds.row && row < bounds.row + bounds.rows) return index;
  }
  return 0;
}

/**
 * Claims, visits and hover cards use the enclosing cabin. Pods are regions
 * inside it and have no entry in layout.rooms for a room ID to resolve to.
 */
function roomIdOfTile(
  rooms: ReadonlyArray<PlacedRoom>,
  tile: OfficeTilePos,
): string | null {
  for (const room of rooms) {
    if (withinRect(room.bounds, tile)) return room.rootAgentId;
  }
  return null;
}

/**
 * Number desks within each host and cabin in packing order. Appending a
 * desk leaves earlier IDs intact. A host identifies one storey here, so
 * including a floor index would break claims when an earlier host joins.
 * Views that spread a host and room across storeys still need that index.
 */
function decorateDesks(
  placed: ReadonlyMap<string, PlacedDesk>,
  rooms: ReadonlyArray<PlacedRoom>,
  floors: ReadonlyArray<PlacedFloor>,
): ReadonlyMap<string, OfficeDesk> {
  const desks = new Map<string, OfficeDesk>();
  const nextInRoom = new Map<string, number>();
  for (const [agentId, desk] of placed) {
    const floorIndex = floorIndexOfRow(floors, desk.deskTile.row);
    const hostId = floors[floorIndex].hostId;
    const roomId = roomIdOfTile(rooms, desk.deskTile);
    const group = [hostId ?? SEAT_ID_NONE, roomId ?? SEAT_ID_NONE].join("/");
    const index = nextInRoom.get(group) ?? 0;
    nextInRoom.set(group, index + 1);
    desks.set(agentId, {
      ...desk,
      seatId: `${group}/${index}`,
      kind: FLOOR_SEAT_KIND,
      facing: FLOOR_SEAT_FACING,
      hitTiles: { width: DESK_WIDTH_TILES, height: SEAT_HIT_ROWS },
      // Drawn at its own tile, so the tiles box is the box.
      hitBox: null,
      floorIndex,
      roomId,
      hostId,
      civicRoomId: null,
    });
  }
  return desks;
}

/**
 * Target the nearest matching prop above the spot in its column for actions
 * like throws and watering. Coffee and corridor spots have no target.
 */
function actionSpriteOf(
  kind: OfficeErrandSpot["kind"],
): OfficeSpriteName | null {
  if (kind === "bin") return "bin";
  if (kind === "darts") return "dartboard";
  if (kind === "water-plant") return "plant";
  if (kind === "arcade") return "arcade";
  if (kind === "console") return "tv";
  // Garden seats and strolls share a kind. The scene uses a bench above
  // the spot to distinguish sitting from strolling.
  if (kind === "garden") return "bench";
  return null;
}

function propTileAbove(
  props: ReadonlyArray<OfficeProp>,
  tile: OfficeTilePos,
  name: OfficeSpriteName,
): OfficeTilePos | null {
  let found: OfficeTilePos | null = null;
  for (const prop of props) {
    if (prop.sprite.name !== name) continue;
    if (prop.tile.col !== tile.col) continue;
    if (prop.tile.row >= tile.row) continue;
    if (found !== null && prop.tile.row <= found.row) continue;
    found = prop.tile;
  }
  return found;
}

/**
 * Opposing players share a row. Floor, kind and row pair them because each
 * game has at most one table per floor. Multiple tables of one kind on
 * the same row would need distinct IDs.
 */
function fixtureIdOf(spot: PlacedSpot, floorIndex: number): string {
  return `${floorIndex}/${spot.kind}/${spot.tile.row}`;
}

/**
 * Restrict bin throws and plant watering to cabin members, or nobody if
 * outside a cabin. Peeking excludes members of the cabin behind the door
 * above the spot. Other errands are open to the floor.
 */
function audienceOf(
  spot: PlacedSpot,
  rooms: ReadonlyArray<PlacedRoom>,
): OfficeSpotAudience {
  if (spot.kind === "bin" || spot.kind === "water-plant") {
    const roomId = roomIdOfTile(rooms, spot.tile);
    return roomId === null ? { kind: "nobody" } : { kind: "room", roomId };
  }
  if (spot.kind !== "peek") return { kind: "floor" };
  const doorTile: OfficeTilePos = {
    col: spot.tile.col,
    row: spot.tile.row - 1,
  };
  const owner = rooms.find(
    (room) =>
      room.doorTile.col === doorTile.col && room.doorTile.row === doorTile.row,
  );
  // Unreachable on this plan: `addPeekSpots` puts one spot directly below
  // EVERY room's door and nowhere else. Answered as open floor rather than by
  // throwing, because a plan is not the place to assert about its own packing.
  return owner === undefined
    ? { kind: "floor" }
    : { kind: "not-room", roomId: owner.rootAgentId };
}

interface SpotDecorationRequest {
  readonly spots: ReadonlyArray<PlacedSpot>;
  readonly props: ReadonlyArray<OfficeProp>;
  readonly rooms: ReadonlyArray<PlacedRoom>;
  readonly floorIndex: number;
}

function decorateSpots(
  request: SpotDecorationRequest,
): ReadonlyArray<OfficeErrandSpot> {
  const { floorIndex, props, rooms, spots } = request;
  return spots.map((spot) => {
    const sprite = actionSpriteOf(spot.kind);
    return {
      ...spot,
      audience: audienceOf(spot, rooms),
      fixtureId: fixtureIdOf(spot, floorIndex),
      // On this floor you act from where you stand; an oblique or isometric
      // view can put the approach a tile off the fixture instead.
      approachTile: spot.tile,
      // The Floor furnishes no fixture anybody sits IN; see `seatId`.
      seatId: null,
      actionTile:
        sprite === null ? null : propTileAbove(props, spot.tile, sprite),
      floorIndex,
    };
  });
}

interface CorridorRequest {
  readonly cols: number;
  readonly walkable: ReadonlyArray<ReadonlyArray<boolean>>;
  readonly rooms: ReadonlyArray<PlacedRoom>;
  readonly floor: PlacedFloor;
}

/**
 * Stroll only on unclaimed walkable tiles above the lobby and entrance.
 * Exclude all rooms, queue positions and errand spots.
 */
function corridorTilesOf(
  request: CorridorRequest,
): ReadonlyArray<OfficeTilePos> {
  const { floor } = request;
  const reserved = new Set<string>([
    ...floor.receptionQueueTiles.map(tileKey),
    ...floor.errandSpots.map((spot) => tileKey(spot.tile)),
  ]);
  const tiles: OfficeTilePos[] = [];
  const first = floor.bounds.row + CORRIDOR_FIRST_ROW_OFFSET;
  const last = floor.lobbyTile.row - 1;
  for (let row = first; row <= last; row += 1) {
    for (let col = 1; col < request.cols - 1; col += 1) {
      if (!request.walkable[row][col]) continue;
      const tile: OfficeTilePos = { col, row };
      if (reserved.has(tileKey(tile))) continue;
      if (request.rooms.some((room) => withinRect(room.bounds, tile))) continue;
      if (floor.amenities.some((room) => withinRect(room.bounds, tile))) {
        continue;
      }
      // A civic room is somewhere a STATUS puts you; strolling into one is the
      // reading this layer exists to prevent.
      if (floor.civic.some((room) => withinRect(room.bounds, tile))) continue;
      tiles.push(tile);
    }
  }
  return tiles;
}

/**
 * Visits belong to a cabin, so all its desks share one meeting point in
 * the aisle below the root's chair.
 */
function visitTileOf(
  room: PlacedRoom,
  desks: ReadonlyMap<string, OfficeDesk>,
  walkable: ReadonlyArray<ReadonlyArray<boolean>>,
): OfficeTilePos | null {
  const desk = desks.get(room.rootAgentId);
  if (desk === undefined) return null;
  const tile: OfficeTilePos = {
    col: desk.chairTile.col,
    row: desk.chairTile.row + 1,
  };
  if (tile.row < 0 || tile.row >= walkable.length) return null;
  if (!walkable[tile.row][tile.col]) return null;
  return tile;
}

/**
 * Use the span to the right wall for civic lettering and close-up counts.
 * Two tiles give 22 px at office zoom and 51 px close up, too little for
 * the 69 px Infirmary label. The archive is a one-tile door, so allow
 * {@link ARCHIVE_SIGN_WIDTH_TILES} to the right from its sign tile.
 */
function civicSignWidthTiles(room: OfficeCivicRoom): number {
  if (room.kind === "archive") return ARCHIVE_SIGN_WIDTH_TILES;
  const span = room.bounds.col + room.bounds.cols - room.signTile.col;
  return Math.max(span, ROOM_SIGN_WIDTH_TILES);
}

/**
 * The lettering that names a PLACE: the amenities and the civic rooms. It is
 * nobody's, so it has no owner and is always drawn.
 */
function floorSigns(
  floors: ReadonlyArray<PlacedFloor>,
): ReadonlyArray<OfficeSign> {
  const signs: OfficeSign[] = [];
  for (const floor of floors) {
    for (const sign of floor.areaSigns) {
      signs.push({
        kind: "area",
        tile: sign.signTile,
        widthTiles: ROOM_SIGN_WIDTH_TILES,
        text: sign.name,
        ownerAgentId: null,
        hostId: floor.hostId,
        agentIds: [],
        civicRoomId: null,
      });
    }
    // A civic sign belongs to the room and stays visible without an agent.
    // Use the room ID to read the count at the cursor, since a count stored
    // in the sign text would go stale.
    for (const room of floor.civic) {
      signs.push({
        kind: "civic",
        tile: room.signTile,
        widthTiles: civicSignWidthTiles(room),
        text: room.name,
        ownerAgentId: null,
        hostId: floor.hostId,
        agentIds: [],
        civicRoomId: room.civicRoomId,
      });
    }
  }
  return signs;
}

/** Who leads whom among the agents of one storey, as the packing reads it. */
interface OfficeFamilies {
  readonly rootByAgentId: ReadonlyMap<string, string>;
  readonly leadIds: ReadonlySet<string>;
}

function officeFamilies(
  agents: ReadonlyArray<OfficeAgentInput>,
): OfficeFamilies {
  const rootByAgentId = new Map<string, string>();
  const leadIds = new Set<string>();
  const collect = (block: BlockPlan, rootId: string): void => {
    rootByAgentId.set(block.agent.id, rootId);
    if (block.isPod) leadIds.add(block.agent.id);
    for (const child of block.children) collect(child, rootId);
  };
  for (const group of groupByHost(agents, [])) {
    const forest = buildForest(group.agents);
    for (const { block, root } of cabinPlans(forest, group.agents)) {
      collect(block, root.id);
    }
  }
  return { rootByAgentId, leadIds };
}

/**
 * Update lettering as teams change, leaving walls and outlines in place.
 * Name the cabin for the first family in desk order. Other families use
 * their lead's pod or desk. Nested leads use their pod plates.
 */
export function letterOfficeFloor(
  layout: OfficeLayout,
  agents: ReadonlyArray<OfficeAgentInput>,
): OfficeLayout {
  const { leadIds, rootByAgentId } = officeFamilies(agents);
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  const nameOf = (agentId: string): string => names.get(agentId) ?? "";
  const rootsByRoom = new Map<string | null, Set<string>>();
  for (const { agentId, roomId } of layout.desks.values()) {
    const rootId = rootByAgentId.get(agentId);
    if (rootId === undefined) continue;
    const roots = rootsByRoom.get(roomId);
    if (roots === undefined) rootsByRoom.set(roomId, new Set([rootId]));
    else roots.add(rootId);
  }
  const rooms: OfficeRoom[] = [];
  const signs: OfficeSign[] = [];
  for (const room of layout.rooms) {
    const roots = rootsByRoom.get(room.rootAgentId) ?? new Set<string>();
    // The lead it was built for has its first desk.
    const title = [...roots].at(0);
    rooms.push({ ...room, name: title === undefined ? "" : nameOf(title) });
    const plateTiles = new Map(
      room.pods.map((pod) => [pod.leadAgentId, pod.plateTile]),
    );
    const sign = (
      kind: "room" | "pod",
      agentId: string,
      tile: OfficeTilePos,
    ): void => {
      signs.push({
        kind,
        tile,
        widthTiles:
          kind === "room" ? ROOM_SIGN_WIDTH_TILES : POD_PLATE_WIDTH_TILES,
        text: nameOf(agentId),
        ownerAgentId: agentId,
        hostId: layout.desks.get(agentId)?.hostId ?? null,
        agentIds: [],
        civicRoomId: null,
      });
    };
    for (const rootId of roots) {
      const own = plateTiles.get(rootId) ?? layout.desks.get(rootId)?.deskTile;
      const tile = rootId === title ? room.signTile : own;
      if (tile !== undefined) sign("room", rootId, tile);
    }
    for (const [leadId, plateTile] of plateTiles) {
      if (roots.has(leadId) || !leadIds.has(leadId)) continue;
      sign("pod", leadId, plateTile);
    }
  }
  return withOfficeLettering(layout, { rooms, signs });
}

interface DecorationRequest {
  readonly cols: number;
  readonly rows: number;
  readonly placedDesks: ReadonlyMap<string, PlacedDesk>;
  readonly placedRooms: ReadonlyArray<PlacedRoom>;
  readonly placedFloors: ReadonlyArray<PlacedFloor>;
  readonly props: ReadonlyArray<OfficeProp>;
  readonly walkable: ReadonlyArray<ReadonlyArray<boolean>>;
  readonly shell: FloorShell;
}

/**
 * Repacking can move desks independently. Report no common shift and mark
 * the layout unstable so the scene moves occupants. Keep the shell for the
 * next packing.
 */
function decorateFloorLayout(request: DecorationRequest): OfficeLayout {
  const { cols, rows, props, walkable } = request;
  const desks = decorateDesks(
    request.placedDesks,
    request.placedRooms,
    request.placedFloors,
  );
  const seats = new Map<string, OfficeSeat>();
  for (const desk of desks.values()) seats.set(desk.seatId, desk);
  // Use one registry for locating and hit-testing desks, beds and chairs.
  for (const floor of request.placedFloors) {
    for (const seat of floor.civicSeats) seats.set(seat.seatId, seat);
  }
  const rooms: ReadonlyArray<OfficeRoom> = request.placedRooms.map((room) => ({
    ...room,
    name: "",
    visitTile: visitTileOf(room, desks, walkable),
  }));
  const floors: ReadonlyArray<OfficeFloor> = request.placedFloors.map(
    (placed, floorIndex) => {
      // The seat registry above has already collected civicSeats.
      // Omit it from the public floor but pass the full PlacedFloor to
      // corridorTilesOf for bounds and civic rooms.
      const { civicSeats: _civicSeats, ...floor } = placed;
      return {
        ...floor,
        queueFacing: FLOOR_QUEUE_FACING,
        corridorTiles: corridorTilesOf({
          cols,
          walkable,
          rooms: request.placedRooms,
          floor: placed,
        }),
        errandSpots: decorateSpots({
          spots: floor.errandSpots,
          props,
          rooms: request.placedRooms,
          floorIndex,
        }),
      };
    },
  );
  return {
    view: "floor",
    cols,
    rows,
    desks,
    seats,
    signs: floorSigns(request.placedFloors),
    rooms,
    floors,
    // The FIRST storey's entrance is the building's, so everything that only
    // knows about one door keeps working on a single-host epic.
    doorTile: floors[0].doorTile,
    lobbyTile: floors[0].lobbyTile,
    props,
    walkable,
    frozen: request.shell,
    shiftFromPrevious: null,
    stable: false,
  };
}

/**
 * Keep the widest recorded floor and the last storey's bottom. Share this
 * calculation so Auto measures the same grid that layoutOffice fills.
 */
function gridOfBuilds(
  builds: ReadonlyArray<FloorBuild>,
  shell: FloorShell,
): {
  readonly cols: number;
  readonly rows: number;
} {
  const last = builds[builds.length - 1];
  let { cols } = shell;
  for (const build of builds) cols = Math.max(cols, build.localCols);
  return { cols, rows: last.originRow + last.localRows };
}

/**
 * Return grid dimensions in tiles for views/floor/floor-measure.ts.
 * Auto can choose a view without placing the furniture.
 */
export function officeFloorGrid(
  agents: ReadonlyArray<OfficeAgentInput>,
  before: OfficeLayout | null,
): {
  readonly cols: number;
  readonly rows: number;
} {
  const shell = shellOf(before);
  return gridOfBuilds(buildFloors(agents, shell), shell);
}

/** `before` is the floor these people come to, which this one is as big as. */
export function layoutOffice(
  agents: ReadonlyArray<OfficeAgentInput>,
  before: OfficeLayout | null,
): OfficeLayout {
  const shell = shellOf(before);
  const builds = buildFloors(agents, shell);
  const { cols, rows } = gridOfBuilds(builds, shell);
  const doorCol = Math.floor((cols - 1) / 2);

  const desks = new Map<string, PlacedDesk>();
  const rooms: PlacedRoom[] = [];
  collectCabins(builds, desks, rooms);

  const walkable = blankWalkableGrid(cols, rows, builds);
  for (const room of rooms) blockCabinWalls(walkable, room);
  blockDeskTiles(walkable, desks);

  const context: PlanContext = { cols, rows, props: [], walkable };
  // Check pod access against walls and desks before adding plants. Only
  // structural obstacles should decide whether to keep an outline.
  resolvePods(context, rooms);
  // Before the storeys are fitted out, so a cabin's own furniture is already
  // standing when the errand spots are picked over the finished grid.
  addManagerPlants(context, desks);
  addCabinBins(context, desks);

  const multiFloor = builds.length > 1;
  const floors = builds.map((build, floorIndex) =>
    fitFloor({ context, build, doorCol, multiFloor, rooms, floorIndex }),
  );

  const layout = decorateFloorLayout({
    cols,
    rows,
    placedDesks: desks,
    placedRooms: rooms,
    placedFloors: floors,
    props: context.props,
    walkable,
    shell: {
      kind: "floor",
      cols,
      // The room of an empty epic is nobody's storey.
      storeys: builds.flatMap(({ hostId, localRows, residents }) =>
        residents === 0 ? [] : [{ hostId, residents, rows: localRows }],
      ),
    },
  });
  return letterOfficeFloor(layout, agents);
}
