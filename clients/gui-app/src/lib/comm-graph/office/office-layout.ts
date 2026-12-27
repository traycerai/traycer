/**
 * The office floor plan: a pure function of WHO EXISTS, never a stored
 * coordinate.
 *
 * Same discipline as the graph mode's dagre pass - an agent that is created,
 * archived or reparented would strand a persisted desk, so the plan is
 * recomputed from the agent set instead. That makes ORDER the whole design:
 * the set is walked as families, so a lineage reads left to right along a row
 * and a creator sits at the head of the people it created.
 *
 * HOSTS ARE FLOORS. The set is first split by `hostId`, and each group gets its
 * own storey of the same building: its own wall ring, its own cabins, its own
 * lobby, door, reception and clock. Storeys stack downward sharing one wall row
 * between them, and `walkable` never joins two of them - messaging is
 * host-local, so an agent has nowhere to walk to on another floor. A
 * single-host epic therefore renders exactly the building it always did.
 *
 * NESTING IS WALLS. Every root agent gets its own walled CABIN and its whole
 * subtree sits inside it, so "who is in whose room" is readable at a glance
 * rather than inferred from adjacency. A cabin has a `wall-top` cap, the wall
 * face below it that carries the name sign, side walls, and one walkable door
 * in the bottom wall. Cabins tile left to right into bands on the building
 * floor with a corridor between them, and the building itself is the outer
 * wall ring with an aisle inside it, the entrance centred on the bottom wall
 * and the lobby directly inside that.
 *
 * Desks are laid into a fixed SLOT grid, 5 columns by 3 rows each: a two-tile
 * desk with a chair below its left tile, one tile of plant space that only a
 * manager uses, and a full aisle row underneath so characters can always walk
 * between desk rows and reach any chair from below. Every slot is 5 wide
 * whether or not it holds a plant, because a manager-only widening would make a
 * desk's column depend on how many managers precede it - and then promoting one
 * agent would shuffle the whole floor.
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
const CABIN_MIN_SLOTS_PER_ROW = 1;
const CABIN_MAX_SLOTS_PER_ROW = 4;
/** One aisle column down the cabin's left edge, one aisle row under its sign. */
const CABIN_AISLE_COLS = 1;
const CABIN_AISLE_ROWS = 1;
/** `wall-top` cap plus the wall face the sign mounts on, matching the building. */
const CABIN_TOP_WALL_ROWS = 2;
const CABIN_LEFT_WALL_COLS = 1;
/** Left and right wall columns. */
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

/**
 * Where a band wraps. The floor is looked at as a whole, so the limit grows
 * with the population rather than with whichever cabin happens to be widest -
 * a fixed limit would either wrap a small epic pointlessly or let a large one
 * run off the side.
 */
const MIN_BAND_WIDTH_TILES = 24;
const BAND_WIDTH_PER_SLOT = 6;

/** Outer wall column plus the aisle inside it. */
const BUILDING_FIRST_CONTENT_COL = 2;
/** `wall-top`, the wall face, then the aisle inside them. */
const BUILDING_FIRST_CONTENT_ROW = 3;
/** Aisle + wall to the right of the last cabin, as a count past its last index. */
const BUILDING_RIGHT_MARGIN_TILES = 3;
/**
 * Corridor + lobby + wall below the lowest band. The corridor is not
 * decoration: a cabin in the last band opens its door onto it.
 *
 * The lobby gets a row of its OWN, below that corridor, because the reception
 * counter stands on it - two tiles of furniture across the only walkable row
 * at the bottom of the building would cut the floor in half, and every walk
 * from a desk to reception would tour the whole storey to get around it.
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
 * AMENITIES. Every one is a walled room standing in the columns RESERVED to the
 * right of the cabin bands: a wall ring with a single door, its name on its own
 * wall face, and fixtures inside that the errand engine has somewhere to send
 * people. Their footprint is reserved out of the floor's width (see
 * `buildFloors`) rather than fitted into whatever gap the cabins happen to
 * leave, because a room that sometimes exists is a room the errand engine
 * cannot rely on.
 *
 * WHICH rooms exist, and how big each one is, follows the floor's AGENT COUNT.
 * A break room sized for two is a queue for twenty, and a gym on a floor of one
 * is a corridor with a treadmill in it - so the amenities grow with the
 * population instead of being fixed art that only reads right at one size.
 *
 * Every kind shares one row layout, so no room can drift into looking like a
 * different sort of place and the scene can paint any of them with one ring:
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
 * A kind that needs fewer rows simply ENDS EARLIER rather than being padded to
 * a common height: rooms are stacked into columns, so a row of padding in one
 * of them costs the storey a row of depth for nothing.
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
/**
 * Narrower than this a room reads as a cupboard, so every kind takes it as a
 * floor whatever its own fixtures came to. It is also exactly what the break
 * room has always been, which is what keeps a small epic's storey the one it
 * has always had.
 */
const ROOM_MIN_COLS = 10;
/** The door goes in the bottom wall, two columns short of the right wall. */
const ROOM_DOOR_RIGHT_OFFSET = 3;
/** Left tile of a room's own two-tile name sign, clear of the menu board. */
const AREA_SIGN_COL_OFFSET = 4;
/**
 * THE ARCHIVE'S PLATE, in tiles: the one civic sign whose room cannot size it.
 *
 * The archive is a door in the outer wall, one tile wide, and a one-tile plate
 * can say nothing. Four holds every view's word for it. Where it hangs is each
 * view's own: its `signTile` says, and why.
 */
export const ARCHIVE_SIGN_WIDTH_TILES = 4;
/** One corridor tile between two rooms, stacked or side by side. */
const ROOM_GAP_TILES = 1;
/**
 * Interior columns a storey keeps to the LEFT of its amenity columns, both
 * outer walls included: enough that the lobby, the counter and the way out are
 * never squeezed into the last few tiles of a floor that is all break room.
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
/**
 * The sofas stand against the break room's back wall, past the vending machine,
 * with their seats on the aisle tiles in front. Two tiles wide like the tables,
 * so each seats a pair rather than one lounger.
 */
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
 * The game room. The ping-pong table and the arcade cabinet are always there;
 * the rest arrives as the floor fills up, because a foosball table nobody has a
 * second player for is furniture rather than a game.
 *
 * Its table row packs left to right, each piece with a standing column either
 * side of it: those columns ARE the spots, which is what makes two players face
 * each other across the thing they are playing.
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
 * THE CIVIC ROOMS. Two of them stand in the amenity columns and are sized the
 * same way every other room there is - one per so many heads, floored and
 * capped - because a floor of two with eight beds is a ward and a floor of a
 * thousand with two is a queue.
 *
 * The bounds are what the budget rests on rather than the exact rates: the caps
 * below put at most 24 civic seats on any storey whatever its population, which
 * is the ceiling on everything this layer ever sets walking.
 */
const INFIRMARY_BEDS_PER_AGENT = 25;
const INFIRMARY_MIN_BEDS = 2;
const INFIRMARY_MAX_BEDS = 8;
const LOUNGE_CHAIRS_PER_AGENT = 12;
const LOUNGE_MIN_CHAIRS = 4;
const LOUNGE_MAX_CHAIRS = 16;

/**
 * The infirmary: beds in a grid, laid out exactly as the nap room lays its
 * bags, with a clear row under every row of them. A bed is two tiles wide and
 * is LAIN ON, so the row behind it must never be the only way to reach it.
 */
const BED_WIDTH_TILES = 2;
const INFIRMARY_BEDS_PER_ROW = 3;
const INFIRMARY_BED_COL_OFFSET = 1;
/** The bed plus one clear column, so two beds never touch. */
const INFIRMARY_BED_PITCH_TILES = BED_WIDTH_TILES + 1;
const INFIRMARY_BED_ROW_PITCH = 2;

/**
 * The lounge: two rows of chairs facing each other across a low table, on the
 * break room's own row layout. Chairs stand at ODD column offsets on both rows,
 * which is what the width rule below leans on - a room whose door opened onto a
 * chair would sit somebody in the doorway.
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
 * The waste bin, in the manager desk's own slot: the spare column past the
 * plant, on the desk row. Deliberately NOT the cabin's left aisle column -
 * that column is how a character gets between slot rows, and a bin standing in
 * it would wall a cabin's lower desks off from its door.
 */
const BIN_COL_OFFSET = 3;
/** The bin's throwing line: the cabin aisle two rows under it, looking up. */
const BIN_SPOT_ROW_OFFSET = 2;

/** How many corridor spots one floor offers, and how wide the sample is. */
const MAX_CORRIDOR_SPOTS = 4;
/** More than three windows to stand at reads as a floor with nothing else to do. */
const MAX_WINDOW_SPOTS = 3;

// ---- Amenity sizing --------------------------------------------------- //

/**
 * How many of a thing a floor of this size gets: one per `perAgent` heads,
 * never fewer than `low` and never more than `high`. Every amenity count is
 * drawn through this one function so a floor cannot end up with a room that
 * scales on a rule of its own.
 */
function scaledCount(
  agents: number,
  perAgent: number,
  low: number,
  high: number,
): number {
  return Math.min(high, Math.max(low, Math.ceil(agents / perAgent)));
}

/**
 * The size and contents of one amenity, decided BEFORE anything is placed. The
 * storey's width and depth are reserved from these, and the placement pass
 * reads the same values back - a room that measured itself twice could land
 * outside the wall that was widened for it.
 */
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

/**
 * Anything the column packer stacks. The packer reads only `cols` and `rows`,
 * which is exactly why an amenity and a civic room can share it: where a room
 * GOES is a question about its footprint, and what it is for is a question for
 * the pass that stands its furniture up.
 */
type RoomSpec = AmenitySpec | CivicColumnSpec;

/**
 * How many beds and chairs a floor of this size gets.
 *
 * EXPORTED, and the single source for every view: K2 sizes five more offices
 * from these numbers, and the first live sitting moves them in one place. The
 * bounds are the contract - two to eight beds, four to sixteen chairs - and the
 * rates inside them are a proposal.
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
    // The nap room's rule, and for the nap room's reason: a clear row under
    // every row of beds, the last of them included. It also lands the row
    // inside the door on a clear one, whatever the bed count.
    rows: ROOM_FIXTURE_ROW + bedRows * INFIRMARY_BED_ROW_PITCH + 1,
  };
}

/** Chairs split evenly between the back row and the front one, tables between. */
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
    // ODD, always. The door sits `ROOM_DOOR_RIGHT_OFFSET` short of the right
    // wall and opens onto the front chair row, and the chairs on that row are
    // at odd offsets - so an even width would put a chair in the doorway. One
    // extra column is the whole cost of never having to special-case it.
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

/**
 * Where each piece on the game room's table row starts, packed left to right
 * with a standing column either side of every piece. Returned as one shape so
 * the sizing pass and the placement pass can never disagree about the packing.
 */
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
  // The television is the right-most thing on the wall face and its sofa
  // stands under it, so the room has to be wide enough for both. Everything
  // mounted on that wall arrives with a table on the row below, so a room that
  // has only the cabinet in it is measured on the cabinet.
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
 * Which rooms this floor gets, in the order they stack down its columns.
 *
 * The cafeteria, the game room and the library are unconditional: a floor with
 * nowhere to eat, nothing to play and nothing to read is the still office all
 * of this exists to replace. The rest are earned, because a room whose whole
 * point is that several agents use it reads as abandoned on a floor of two.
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
 * Every room the columns hold, in the order they stack.
 *
 * The two civic rooms are UNCONDITIONAL wherever the amenities are, at their
 * minimum on the smallest floor: an infirmary is not a reward for having enough
 * agents, it is where a crashed one goes, and a storey that sometimes had one
 * would be a storey the scene could not rely on. The LOUNGE follows the
 * cafeteria because it is the break room's neighbour on this view; the
 * INFIRMARY comes last, which puts it lowest in its column and so nearest the
 * road its kerb stands on.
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
 * The shortest column that holds these rooms in at most TWO columns.
 *
 * Two is the cap because past it the building is wider than it is readable, so
 * a storey is DEEPENED to fit its rooms rather than widened again - which costs
 * a small floor some empty corridor along its bottom, and that is the cheaper
 * of the two.
 *
 * Every split of the list into two contiguous runs is tried and the best one
 * wins. Greedy packing at that height can only put MORE rooms in the first
 * column than the winning split did, so whatever is left is a suffix of the
 * split's second run and fits under the same ceiling - which is what makes one
 * measurement here enough for the packer below.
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
 * Stacks the rooms down the reserved columns, opening a NEW column to the left
 * whenever the next one would run past the storey's last usable row. A column
 * is as wide as its widest room, so a narrow gym does not reserve a break
 * room's width for the whole storey.
 *
 * The FIRST column - the one against the right wall - has its own last row,
 * because the stairwell stands in that corner on a multi-storey building and
 * a room packed down to the corridor would have the stairs cut into its
 * bottom wall. Reserving the rows here is what keeps the two apart; the
 * stairwell is placed later and checks nothing.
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
 * Drop the infirmary to the foot of its own column, so its door opens straight
 * onto the lobby row - which is the road - instead of onto a corridor
 * mid-storey.
 *
 * THIS IS WHAT MAKES THE KERB MEAN ANYTHING. The placement rule is that the
 * infirmary sits on the road side with its kerb one tile from its door, and an
 * ambulance three hundred rows from the beds it came for is not in the same
 * frame as them. Anchoring the ROOM is how that is bought here: the road stays
 * the straight lobby row, monotone in `+col` with no reversal and no vertical
 * leg, and `kerbOnRoad` lands one tile below the door by construction rather
 * than by arithmetic that happens to agree.
 *
 * It costs nothing. `localRows` is measured from the column's STACKED height,
 * which this does not change - the room moves down inside a column that was
 * already reserved for it, and the slack it leaves above is corridor either
 * way. Measured at 1, 2, 6, 12, 40, 309 and 1000 agents, and on a three-storey
 * building: the grid is identical to the packing without it, and the door sits
 * exactly one row above the road on every storey.
 *
 * It is the LAST spec in the column order, so nothing is packed below it and
 * moving it down can collide with nothing. It never moves UP.
 *
 * IN THE FIRST COLUMN OF A MULTI-STOREY BUILDING IT CLEARS THE WELL SIDEWAYS
 * RATHER THAN GIVING UP THE ROAD. The stairwell holds that column's bottom
 * corner, and this used to leave the infirmary where the packer put it - two
 * rows short of the road, with `kerbOnRoad` still taking its door's column, so
 * the kerb measured 3 on every storey but the last. That was part A's stopgap
 * outliving the contract that replaced it: the kerb PROMISES distance 1, and a
 * ward whose door cannot reach the road cannot keep that promise by arithmetic.
 *
 * So the room steps left by `STAIRS_TILES` and anchors to `lastRow` like every
 * other column. The reserved band stays for every OTHER first-column room -
 * the band exists so a room's bottom wall is not cut by the well, and a room
 * that clears the well's columns needs none of it. Nothing is packed below the
 * infirmary, which is the same argument that lets it move down at all.
 *
 * The column widens by `STAIRS_TILES` only when it has to: the infirmary is
 * usually its column's widest room, so stepping left needs `STAIRS_TILES` more
 * width than the column had. `packing.width` feeds `localCols`, so a storey
 * that needs the room grows by exactly that and no more.
 */
function anchorInfirmaryToRoad(
  packing: AmenityPacking,
  lastRow: number,
  firstColumnLastRow: number,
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
        // `Math.max` for the same reason the plain branch below compares: this
        // anchors DOWNWARD only, and a column that already packed it lower
        // keeps what the packer chose.
        row: Math.max(placement.row, lastRow - placement.spec.rows + 1),
      };
    }
    const columnLastRow =
      placement.rightOffset === 0 ? firstColumnLastRow : lastRow;
    const row = columnLastRow - placement.spec.rows + 1;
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
 * One agent's subtree, sized as a rectangle.
 *
 * A leaf is one desk slot. An agent with children is a BLOCK: its own slot at
 * the top-left, its children's blocks packed into rows underneath, and enough
 * room around them that the whole thing can be walked. A block whose agent has
 * children becomes a POD when it is placed - drawn with a tinted floor and an
 * outline, so a sub-team reads as a region without the cabin becoming two rooms.
 *
 * Two pieces of slack are what make the packing routable, and neither is
 * decoration:
 *
 * - a GAP ROW after the lead's slot and after every pack row, so the bottom
 *   edge of any child block always touches free floor;
 * - an AISLE COLUMN down the right of every block's interior, so those gap rows
 *   are joined to each other and to the block's own opening.
 *
 * Without them a pod that filled its parent's width would seal off everything
 * below it, and the desks down there would be drawn but unreachable.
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
  /**
   * This storey's column rooms - amenities and the two civic ones - already
   * packed. Carried rather than recomputed: the width reservation and the
   * placement read the same answer or a room lands outside the wall that was
   * widened for it.
   */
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
 * The canonical order over agents: creation time, ties broken by id.
 *
 * Exported because the population partition has to agree with the packing
 * about who came first - "the first-created root is HQ" and "a lineage reads
 * left to right" are the same statement read twice, and two copies of this
 * comparison drifting apart would put the HQ occupant in somebody else's room.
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
 * A stable, dependency-free spread over agent ids, for the choices the PLAN
 * makes - which outline a pod wears, which tint it starts on.
 *
 * The same FNV-1a the scene uses for its own per-agent variety, and
 * deliberately a second copy rather than a shared import: the floor plan must
 * not depend on the simulation, and one of the two changing its mixing is not
 * a reason for the other to move every desk.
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
    Math.max(CABIN_MIN_SLOTS_PER_ROW, Math.ceil(Math.sqrt(children.length))),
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
    cols: Math.max(SLOT_COLS, contentCols) + BLOCK_AISLE_COLS,
    rows: SLOT_ROWS + BLOCK_GAP_TILES + contentRows,
    isPod: true,
  };
}

/**
 * One cabin per root, each holding its whole subtree in depth-first order.
 *
 * Reparenting can leave a cycle in the recorded lineage, which has no root to
 * be reached from. Those agents are claimed afterwards in the same canonical
 * order, each opening its own cabin - an odd floor plan rather than a hang, and
 * still every agent with a desk.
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
 * Cabins tile left to right into bands, top-aligned, wrapping when the band
 * would outgrow the floor's width budget. Order is fixed by the plan list, so
 * a later agent joining a family grows that family's cabin without moving any
 * cabin that was already placed before it.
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
 * Agents split into storeys, one per host, in host-id order with the
 * hostless group last. A storey that was there stays, with nobody on it or not.
 *
 * `null` is its OWN group rather than being folded into some arbitrary host:
 * a record that predates host binding is not evidence that it lived on the
 * alphabetically-first machine.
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
    // The amenities' footprint is reserved here rather than claimed later: they
    // stand to the RIGHT of every cabin band, and a room fitted into leftover
    // space would move whenever a family grew.
    //
    // They are not a reward for having enough agents either: a one-agent epic
    // is exactly where an empty floor reads as broken, so the storey is widened
    // AND deepened to fit its rooms whatever the cabins came to. Only the
    // EMPTY-epic room opts out - it has no floor to furnish.
    const specs = residents === 0 ? [] : roomSpecsFor(residents);
    const localRows =
      residents === 0
        ? EMPTY_ROOM_ROWS
        : Math.max(
            had?.rows ?? 0,
            contentBottom + BUILDING_BOTTOM_MARGIN_TILES,
            // The cap, the wall face, the rooms, and the corridor row the
            // lowest room's door opens onto - plus the stairwell's rows, which
            // the first column cannot use, so it still holds what the height
            // was measured for.
            BUILDING_TOP_WALL_ROWS + minColumnHeight(specs) + 2 + stairsRows,
          );
    // The lowest room's bottom wall must sit ABOVE the lobby row, or its door
    // would open onto the storey's outer wall: the last row a room may
    // occupy is the one over the corridor, which is what the height floor
    // above was measured for.
    const lastRoomRow = originRow + localRows - 3;
    const packing = anchorInfirmaryToRoad(
      packAmenities(
        specs,
        originRow + BUILDING_TOP_WALL_ROWS,
        lastRoomRow,
        lastRoomRow - stairsRows,
      ),
      lastRoomRow,
      lastRoomRow - stairsRows,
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
 * Standing room at the counter, nearest first.
 *
 * The BELL is at the counter's right end, so the queue forms on that side and
 * only spreads left once the right has run out - somebody waiting for
 * attention stands where the attention is.
 *
 * Only tiles that are actually walkable survive, so a floor whose cabins come
 * down close to the lobby simply offers fewer places to wait rather than
 * queueing people into a wall.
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
    if (
      tiles.some((chosen) => chosen.col === tile.col && chosen.row === tile.row)
    ) {
      continue;
    }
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
 * The packing makes GEOMETRY. The identities the contract puts on a layout -
 * seat ids, floor and room ownership, spot anchors, corridors, signs - are
 * added afterwards by the decoration at the foot of this file, from exactly
 * the answers the scene derives for itself today.
 *
 * They are separated because the packing is what must not move: the split
 * keeps "where things are" one body of code with one test, and makes the new
 * vocabulary a pass over its output rather than an edit inside it.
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
   * The beds and chairs inside this storey's civic rooms. They join
   * `OfficeLayout.seats` with every other seat, which is the whole reason the
   * seat book, `locate`, hit-testing and the culling index need no new path.
   */
  readonly civicSeats: ReadonlyArray<OfficeSeat>;
  readonly road: OfficeRoad;
}

// ---- Fitting out a storey -------------------------------------------- //

/**
 * The mutable half of the plan, threaded through every fitting-out pass. Props
 * and walkability move together: nearly everything placed on a floor is a thing
 * you cannot walk through, and keeping the two in one value is what stops a
 * prop from being drawn over a tile agents still route across.
 */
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

/**
 * Every tile a walker can get to from `start`. One flood per storey answers the
 * question every errand spot has to pass - a spot behind a wall is a spot the
 * scene would send someone to and never see them arrive.
 */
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
 * One amenity as PLACED: the spec that sized it, its outer bounds, its single
 * door and the tile its name sign hangs on. Every fixture inside it is derived
 * from the spec and these bounds on demand rather than stored, so the pass that
 * stands the furniture up and the pass that lays the errand spots over it can
 * only ever be reading the same arithmetic.
 */
interface RoomPlan {
  readonly spec: RoomSpec;
  readonly bounds: OfficeTileRect;
  readonly doorTile: OfficeTilePos;
  readonly signTile: OfficeTilePos;
}

/** A placed room that is an AMENITY: the same plan, narrowed by its spec. */
interface AmenityPlan extends RoomPlan {
  readonly spec: AmenitySpec;
}

/** A placed room that is CIVIC: the infirmary or the lounge. */
interface CivicPlan extends RoomPlan {
  readonly spec: CivicColumnSpec;
}

function isCivicPlan(plan: RoomPlan): plan is CivicPlan {
  return plan.spec.kind === "infirmary" || plan.spec.kind === "waiting-room";
}

function isAmenityPlan(plan: RoomPlan): plan is AmenityPlan {
  return !isCivicPlan(plan);
}

/**
 * The corner fittings a floor with no amenities keeps instead.
 *
 * Reachable only by the EMPTY-epic room now that every furnished storey is
 * widened to fit its rooms. Kept for exactly that case: a room with no agents
 * still wants something in the corner, and it has no cabins to widen around.
 */
interface CornerFittings {
  readonly coffeeTile: OfficeTilePos;
  readonly coolerTile: OfficeTilePos | null;
}

/**
 * Turns a packed placement into real tiles, once the building's final width is
 * known. Rooms hug the RIGHT interior edge, so the offset the packer recorded
 * is measured from there rather than from the storey's own width - a narrow
 * storey in a tall building still lines its rooms up with everyone else's.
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

/**
 * Beds in rows along the back of the infirmary, laid exactly as the nap room
 * lays its bags. Somebody in one lies with their head to the wall, so the
 * facing is `down` - the same way the bed sprite is drawn.
 */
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
 * Two rows of chairs looking at each other across the low table: the back row
 * on the fixture row facing down, the front row on the seat row facing up.
 *
 * BACK ROW FIRST, and the order is the seat order: a floor that seats its
 * waiting agents in arrival order seats them along one wall before it starts
 * the other, which reads as a room filling up rather than as a room dealt out.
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
 * A walled room's own ring and its door, shared by every amenity. Mirrors a
 * cabin's - cap, wall face, sides, one walkable door - so the scene can paint
 * any of them with the same two sprites. The garden's hedge is the same ring;
 * only the sprite the scene reaches for differs.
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
 * Furniture a character stands or lies ON rather than beside: a sleeping bag,
 * an armchair, a treadmill. Its tile stays WALKABLE, because the errand spot is
 * that same tile - a spot the grid calls solid is a spot the flood cannot
 * reach and `addSpot` refuses outright.
 *
 * Two agents never share one, because the scene claims a spot's tile for as
 * long as its errand lasts.
 */
function addOccupiableProp(context: PlanContext, prop: OfficeProp): void {
  context.props.push(prop);
}

/** The break room's fittings: the machines on the back wall, tables to eat at. */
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

/**
 * The game room's fittings. The cabinet and the ping-pong table are always
 * there; the foosball table, the dartboard, the chess table and the television
 * arrive with the floor's population.
 */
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

/** Bookcases along the back wall, armchairs out in front of them. */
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

/** Trees along the back of the garden, benches to sit on in front of them. */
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
 * A civic room's ring and the furniture that is NOT a seat.
 *
 * The beds and the lounge chairs are deliberately absent: they are seats, and a
 * seat's own furniture is drawn by the painter from `layout.seats`, the way
 * every reserve desk on every other view already is. Standing them up as props
 * here as well would draw each one twice and would put a seat's art somewhere
 * the per-seat budget cannot see it.
 *
 * Their TILES stay open all the same, which is the half the plan does own: a
 * bed is lain on and a chair is sat in, so the tile a seat's occupant ends up
 * on has to be one the floor can route to. Nobody strolls through a civic room
 * - it owns no errand spots, and `corridorTilesOf` cuts its bounds out of the
 * stroll tiles - so leaving the grid open there costs nothing.
 */
function buildCivicRoom(context: PlanContext, plan: CivicPlan): void {
  buildRoomShell(context, plan.bounds, plan.doorTile);
  const { spec } = plan;
  if (spec.kind === "infirmary") {
    // The cross over the door tells the room apart from the nap room at a
    // glance, which is the whole job of a two-tile sign nobody can read yet.
    addBlockingProp(context, {
      sprite: { name: "cross-sign" },
      tile: {
        col: plan.bounds.col + plan.bounds.cols - 2,
        row: plan.bounds.row + ROOM_FACE_ROW,
      },
    });
    return;
  }
  // The table is furniture you sit AROUND, so it blocks like a cafe table -
  // and the gaps its pitch leaves are what keep the aisle row joined to the
  // seat row, and so to the door.
  for (const tile of loungeTableTiles(spec, plan.bounds)) {
    addWideProp(context, "low-table", tile, LOW_TABLE_WIDTH_TILES);
  }
}

/** The ring every amenity wears, and then whatever that kind stands inside it. */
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

/**
 * What a floor with no room for a cafeteria gets: the machine in the corner it
 * always stood in, and the cooler two columns along so the pair still has an
 * aisle tile each to be used from.
 */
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
  if (coolerCol <= 0) return { coffeeTile, coolerTile: null };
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
  /**
   * The storey's civic rooms. Present ONLY so that no errand spot lands inside
   * one: a civic room is somewhere a status sends you, never somewhere an idle
   * agent wanders to, so it contributes no spots of its own.
   */
  readonly civic: ReadonlyArray<CivicPlan>;
  readonly corner: CornerFittings | null;
  readonly rooms: ReadonlyArray<PlacedRoom>;
  readonly stairsTile: OfficeTilePos | null;
}

/**
 * Records one spot, or refuses it. Every refusal is a case that would otherwise
 * become a character standing in a wall, on a desk, or in the queue somebody
 * else is waiting in.
 */
function addSpot(
  builder: SpotBuilder,
  kind: OfficeErrandSpot["kind"],
  tile: OfficeTilePos,
  facing: OfficeFacing,
): boolean {
  const { context } = builder;
  if (tile.row < 0 || tile.row >= context.rows) return false;
  if (tile.col < 0 || tile.col >= context.cols) return false;
  if (!context.walkable[tile.row][tile.col]) return false;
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
  // TWO cooler spots, side by side and turned toward each other: a water cooler
  // is where two people talk, and a single spot can only ever hold a monologue.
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
  // One seat per sofa tile, on the aisle in front of it. The facing looks AT
  // the sofa, as every spot's does; the scene turns whoever sits down back
  // toward the room, which is the way a person on a sofa actually faces.
  for (const sofa of cafeteriaSofaTiles(spec, bounds)) {
    for (let offset = 0; offset < SOFA_WIDTH_TILES; offset += 1) {
      addSpot(builder, "sofa", { col: sofa.col + offset, row: aisleRow }, "up");
    }
  }
}

/**
 * The two standing columns either side of a piece on the game room's table row,
 * turned toward EACH OTHER rather than toward the table - the same arrangement
 * the cooler pair uses, and for the same reason: these are the errands that are
 * two people rather than one.
 */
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
    // The throwing line, back from the board and looking up at it - the same
    // shape as a cabin's bin, so one toss reads like the other.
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

/**
 * A spot ON the fixture itself - the bag you lie on, the chair you read in, the
 * treadmill you walk on. The tile is the furniture, so the facing is where the
 * occupant ends up looking rather than what it is looking at.
 */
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

/** Whatever this kind of room gives an idle agent to do, once it is standing. */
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
  if (cooler === null) return;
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
 * Two spots per cabin plant, stacked under it. The near one is where you stand
 * to WATER it, close enough that a can held at the hand reaches the leaves; the
 * far one is the older errand of simply standing and looking at it, moved a row
 * back so the two can never be the same tile.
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

/** One throwing line per cabin bin: the aisle two rows under it, looking up. */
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
 * The corridor tile directly outside each cabin's door, looking in. A peek is
 * paid to SOMEBODY ELSE'S room - the scene is what refuses an agent its own
 * doorway, because the plan does not know who is idle.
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
 * Beside the stairwell, looking at it. Only a stacked building has one, so a
 * single-floor epic simply offers no such spot - which is what makes the errand
 * multi-floor-only without the scene having to count storeys.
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

/**
 * A handful of places to simply stand, sampled evenly across the floor's
 * columns. Column-major order is what makes "evenly spaced index" mean "spread
 * left to right" rather than "four tiles of the same corridor".
 */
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
      if (!context.walkable[row][col]) continue;
      const tile: OfficeTilePos = { col, row };
      const key = tileKey(tile);
      if (builder.used.has(key) || builder.blocked.has(key)) continue;
      if (!builder.reachable.has(key)) continue;
      if (request.rooms.some((room) => withinRect(room.bounds, tile))) continue;
      // Inside an amenity you are AT that amenity; a corridor spot in the nap
      // room would have somebody standing between the beds doing nothing. A
      // civic room is worse than pointless: an idle agent loitering in the
      // infirmary is the one reading the layer exists to prevent.
      if (request.amenities.some((plan) => withinRect(plan.bounds, tile))) {
        continue;
      }
      if (request.civic.some((plan) => withinRect(plan.bounds, tile))) continue;
      candidates.push(tile);
    }
  }
  if (candidates.length === 0) return;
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

/**
 * Everything one recursive walk produces: a desk per agent and a pod per agent
 * that has children.
 */
interface PlacedBlocks {
  readonly desks: Map<string, PlacedDesk>;
  readonly pods: OfficePod[];
}

/**
 * Which outline a lead's child pods wear, and which tint they take.
 *
 * STYLE round-robins from a seeded start, so the first three pods under one
 * lead are always three different outlines - with three styles that is the most
 * that can be promised, and promising it for the first two only would be
 * weaker for no gain. It deliberately does NOT exclude the parent's style: with
 * one excluded there would be two left, and three siblings could not all
 * differ.
 *
 * TINT is what keeps nesting legible instead, alternating every level so a pod
 * inside a pod never shares its parent's floor.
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
 * Walks one block into desks and pods. The lead takes the slot at the top-left
 * of its own interior; its children pack into rows underneath, each pod inset by
 * its outline so the ring has a tile of its own to sit on.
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
 * One bin per cabin, in the manager's own slot: the spare column past the
 * plant, on the desk row. Every slot is five wide whether or not it holds a
 * plant, so that column exists in every cabin - and taking it leaves the
 * slot's LAST column free, which is the one a character uses to get between
 * slot rows when the cabin's left aisle is busy.
 *
 * Skipped where the tile is already spoken for, so a bin can never be the
 * thing that walls a desk off from its door.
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
 * A pod's outline: the ring of tiles around its interior, blocked so the region
 * reads as bounded, with ONE opening in the bottom edge on the interior's own
 * aisle column - which is the column every gap row inside the pod already runs
 * into, and the tile below it is the parent's gap row.
 *
 * The plate's tile is part of the ring and stays blocked; a plate is furniture
 * on the boundary, not a way in.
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
 * Blocks every surviving pod's outline, after dropping any pod the cabin door
 * cannot reach the inside of - such a pod is emitted as plain slots instead, so
 * its desks stay part of the cabin rather than sitting behind a sealed wall.
 *
 * The packing is built not to produce one: every pod's opening sits on the
 * aisle its own gap rows run into, and the tile beyond it is the parent's gap
 * row. So this is the check that SAYS so rather than a case anyone has seen -
 * and it is worth its cost because the alternative failure is invisible on a
 * small epic and silently strands a whole sub-team on a large one.
 *
 * Each round tests on a COPY of the grid: a ring that has to come back off
 * cannot be un-blocked in place without also un-blocking whatever else shares
 * those tiles.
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
  /** This storey's index in the stack; a civic room's id is built from it. */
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
 * `<host>/civic/<kind>`; `SEAT_ID_NONE` stands in for the host a floor does not
 * have.
 *
 * NO FLOOR ORDINAL. A floor's index is its position in the partition's host-id
 * ordering, so a host arriving lexically earlier would rename every later
 * floor's civic rooms and seats, and the book would drop the claims held in
 * them. A host owns one room of each kind, so the two together name it.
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
 * A packed civic room, as the contract carries it: its record, and one seat per
 * bed or chair.
 *
 * The seat ids are `"<roomId>/<i>"` in the order the furniture was laid, which
 * makes them stable for the same reason a desk's id is - the room is a function
 * of the storey's agent count, and the n-th bed keeps its number whatever else
 * moves.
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
      // WALLED, because `buildCivicRoom` gives every room this builder serves a
      // shell - `buildRoomShell` on the same bounds, walls and door - before the
      // record is made. The shell is why the bounds are 10x9 and 17x7 here
      // rather than the size of the furniture inside them.
      enclosure: "walled",
      // Nothing drives to the lounge, so it names no kerb. The infirmary
      // stops a vehicle at the road tile its door opens ONTO - the row below
      // its own bottom wall, because `anchorInfirmaryToRoad` put the room at
      // the foot of its column for exactly this reason. One tile from the
      // door, as the placement rule asks, rather than one column of the road
      // that happens to share its col.
      kerbTile:
        spec.kind === "infirmary" ? kerbOnRoad(road, plan.doorTile.col) : null,
    },
    seats,
  };
}

/**
 * The road tile a room at this column stops a vehicle on.
 *
 * The road spans the storey, so the tile in the door's own column is always one
 * of its own - and on this floor that tile is straight down the aisle the door
 * opens onto, which is as close as a kerb can be to a door that is in a wall.
 */
function kerbOnRoad(road: OfficeRoad, col: number): OfficeTilePos {
  const found = road.tiles.find((tile) => tile.col === col);
  return found ?? road.entryTile;
}

/**
 * The lane along the building's front: the lobby row, end to end.
 *
 * It is the one row of a Floor storey that IS outside everything - the way in,
 * the counter, and the doors of every room in the bottom of a column all open
 * onto it - so it is where a vehicle would pull up. Drawn, never searched: the
 * counter standing on it is furniture a vehicle passes, not a wall it routes
 * around.
 *
 * THE STAIRWELL IS THE SECOND SUCH THING, and it is deliberate that the lane
 * runs under it. On a multi-storey building the well's footprint covers the
 * lobby row at its last two columns, so the road's final tiles before the exit
 * are the well's own - measured at every size, always exactly two, always
 * immediately before `exitTile`. The lane stays end to end anyway: those tiles
 * are already unwalkable, the road consults no layer that knows about them,
 * and a vehicle crosses them in a third of a second. Ending the lane one tile
 * early instead would make a van vanish mid-row, which is a glitch where
 * driving under the stairs is a shrug. Do not shorten the road to "fix" this.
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
  // The rooms were sized and packed with the storey; all that is left here is
  // to turn each slot into tiles and stand its furniture up.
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

  // Decorative only: nobody walks between floors, so the stairwell is a
  // reminder that the building has more than one - never a route. It is FLOOR
  // rather than furniture, so it carries no prop entry: the scene paints it
  // with the floor layer, from this top-left tile.
  const stairsTile = request.multiFloor
    ? placeStairwell({
        cols: context.cols,
        lobbyRow: lobbyTile.row,
        originRow: build.originRow,
        blockTile: (tile) => blockPlanTile(context, tile),
      })
    : null;
  // The rug is the one prop a character may stand on - it marks the lobby.
  context.props.push({ sprite: { name: "rug" }, tile: lobbyTile });

  // The records door, in the outer wall beside the entrance and on the far
  // side from the counter, so the way out and the way to the archive are never
  // the same walk. Walkable like the entrance it stands beside: an archived
  // agent walks INTO it, and the row below is the next storey's wall face, so
  // punching it through joins nothing.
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
    // THE HELP DESK IS THE RECEPTION. It takes a record of its own so that
    // its name, its sign and its kerb come from the same place as the other
    // three rooms' do; the counter, the queue tiles and the queue's facing are
    // untouched, and it carries no seats because standing at a counter is not
    // sitting down.
    {
      civicRoomId: civicRoomIdOf(build.hostId, "help-desk"),
      kind: "help-desk",
      bounds: {
        col: receptionTile.col,
        row: receptionTile.row - 1,
        cols: RECEPTION_WIDTH_TILES,
        rows: 2,
      },
      // Where somebody steps up to the counter: the tile above the BELL END,
      // directly over the kerb below it. A civic room's door and its kerb are
      // a pair - K2's shared adjacency case asserts Manhattan distance 1 - and
      // the counter's left end measured 3 from the bell the kerb sits on. The
      // bell end is the one tile of this counter that is not the counter
      // itself, so the door belongs there and the kerb was always right.
      //
      // Both columns are the SAME clamped expression on purpose: clamping one
      // and not the other puts them back out of step on a floor narrow enough
      // for the clamp to bite.
      //
      // At one and two agents this tile is not walkable - but neither was the
      // left end it replaces, because at those sizes NO tile above the counter
      // is walkable and the queue stands beside it on the counter's own row
      // instead. The move is distance 3 -> 1 at every size and a regression at
      // none.
      doorTile: { col: helpDeskBellCol, row: receptionTile.row - 1 },
      signTile: receptionTile,
      name: "Front desk",
      seatIds: [],
      floorIndex,
      // OPEN: these bounds are the RECEPTION COUNTER, a piece of furniture
      // standing in the lobby. Its tiles are blocked because a counter is
      // solid, and a painter that read that as a wall would box in the one
      // room in the layer whose whole point is that you can walk up to it.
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
      // ONE TILE RIGHT OF THE DOOR, which is a SCREEN-space anchor and not a
      // tile-space one. Centred over the door - one tile left - the plate landed
      // 9.8 pixels inside the front desk's at office zoom: its own row is the
      // last row of the layout at every size, so there is no row below to move
      // to, and the front desk's plate is one row up and four columns left.
      //
      // The overflow that puts them there is the LADDER WORKING, not a fault to
      // truncate away: the word is a civic plate's floor, so "Front desk"
      // measures 76 pixels on the three tiles this floor gives it - 33.6 at 0.7
      // - and is drawn in full regardless. Placement is the half that has to
      // give, and this is that placement. One column left of here clears by 1.4
      // pixels, which is one character of that name away from failing again.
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

/**
 * A name plate on each walled amenity's wall face, mounted exactly where a
 * cabin hangs its own sign. Two tiles along from the room's left wall, which is
 * left of both doors and clear of the menu board the break room already hangs
 * over its coffee machine.
 */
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
 * Everything below turns the packing's geometry into the vocabulary every view
 * shares. It adds fields and reads nothing back into the packing, so the floor
 * plan above is the same floor plan it has always been.
 *
 * The values are TODAY'S values, derived where the scene derives them itself:
 * the storey band decides a seat's floor, the cabin or pod it stands in
 * decides its room, a spot's target is the prop above it in its own column,
 * the corridors are the tiles a stroll may stop on, and the signs are the
 * lettering the prop pass emits. Nothing here is new behaviour; it is the same
 * answers, computed once by the plan instead of repeatedly by the scene.
 */

/** Floor is today's plan, so nothing on it has ever been anything but a desk. */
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
 * The cabin a tile stands in, or `null` where it stands in none.
 *
 * A pod is deliberately NOT a room here, tempting though it is: a pod is a
 * region drawn INSIDE a cabin, and a `roomId` naming one would not resolve in
 * `layout.rooms`. Every consumer of the field - the room a claim prefers, who
 * counts as same-room for a visit, what a hover card says - would then have to
 * know that some room ids are not rooms. Same room means same cabin, which is
 * what it has always meant on this floor.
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
 * Seat ids, and who owns each seat.
 *
 * The id is `"<host>/<room>/<n>"`, and `n` counts within that room in packing
 * order - which is creation order, so an agent joining a room takes the next
 * number and leaves every number before it alone.
 *
 * NO FLOOR ORDINAL, which is X3 and the same defect the civic room ids had. A
 * floor index is a POSITION in the partition's host-id ordering, so one host
 * arriving lexically earlier renamed every desk on every later storey: the book's
 * claims named seats that no longer existed, and what a held desk is was decided
 * again from the plan's own packing rather than from what the agent was holding.
 * Nothing moved when it happened - measured, `host-b/0/root-b/2@10,11` becoming
 * `host-b/1/root-b/2@10,11` - which is exactly why it survived so long.
 *
 * THE HOST ALREADY NAMES THE STOREY here: this view lays one floor per host, so
 * the ordinal was never telling the ids apart. Measured over four fixtures -
 * two-hosts at 120 and 12, many-roots at 60, triage at 309 - no `(host, room)`
 * group spans two floors, so no two desks share a name without it. The storeyed
 * pair are the opposite case and keep their ordinal: one host owns many storeys
 * there, and `(host, room)` spans five of them at 120 agents.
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
      // A desk belongs to no civic room; the civic seats are made beside the
      // rooms that own them, in `buildCivicRecord`.
      civicRoomId: null,
    });
  }
  return desks;
}

/**
 * What a spot ACTS on: the nearest prop of the right kind standing above it in
 * its own column, which is exactly the lookup the scene does when a paper ball
 * is thrown, a plant is watered or a screen flashes. Spots that act on nothing
 * - a coffee queue, a stroll tile - have no target.
 */
function actionSpriteOf(
  kind: OfficeErrandSpot["kind"],
): OfficeSpriteName | null {
  if (kind === "bin") return "bin";
  if (kind === "darts") return "dartboard";
  if (kind === "water-plant") return "plant";
  if (kind === "arcade") return "arcade";
  if (kind === "console") return "tv";
  // The garden is the one kind that is BOTH a seat and a stroll: its bench
  // seats and its wandering spots are the same errand kind, and the scene
  // tells them apart by looking for the bench standing over the tile
  // (`onSeatedErrand`). So a garden spot's anchor is that bench where there is
  // one, and null where there is not - which is exactly the sitting decision,
  // carried as a field instead of re-derived.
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
 * Which fixture a spot belongs to.
 *
 * On this floor a storey holds at most one table of each kind, and a table's
 * two sides are laid on the same row - so the storey, the kind and the row name
 * exactly the table, which is exactly the pairing the scene makes today when it
 * looks for the agent on the other side. A view that stands two tables of one
 * kind on one row has to issue finer ids than this.
 */
function fixtureIdOf(spot: PlacedSpot, floorIndex: number): string {
  return `${floorIndex}/${spot.kind}/${spot.tile.row}`;
}

/**
 * Who has business at a spot, written out as today's three rules.
 *
 * A bin and a plant belong to the cabin they stand in, and walking into
 * somebody else's room to throw paper away is not a break, it is trespass. A
 * peek is the exact opposite: the point of it is another team's door, which is
 * the cabin whose door is the tile above. Everything else is open to the
 * storey.
 *
 * A bin or a plant standing in no cabin at all is usable by NOBODY, which is
 * what the scene already concludes today - it looks up the agent's own cabin
 * and asks whether the spot is inside it, and a spot inside no cabin is inside
 * nobody's.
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
 * The storey's own corridors: walkable floor between the wall face and the
 * lobby that belongs to nothing in particular. A cabin, an amenity, the door,
 * the lobby, the queue and any tile an errand spot already names are all
 * somewhere to BE, and standing about in one of them is not a stroll.
 */
function corridorTilesOf(
  request: CorridorRequest,
): ReadonlyArray<OfficeTilePos> {
  const { floor } = request;
  const reserved = new Set<string>([
    tileKey(floor.doorTile),
    tileKey(floor.lobbyTile),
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
 * Where a visitor from this cabin stands: the aisle tile under the root's
 * chair, which is where the scene has always put one. One tile per room rather
 * than one per desk, because a visit is a call on the room's own people and
 * every view has to be able to name the place it happens.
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
 * HOW WIDE A CIVIC SIGN IS: the room's own span, from its sign tile to its
 * right wall.
 *
 * Every other sign on this storey is two tiles and overflows them - an `area`
 * plate says `CAFETERIA` over a lobby with nothing beside it to paint on. A
 * civic sign cannot: it is FITTED to its tiles (`officeCivicSignText`), so two
 * tiles is 22 px at office zoom and 51 at close-up, and `Infirmary` measures
 * 69. The ward's own span holds the word and, at close-up, how many beds are
 * taken; two tiles would hold neither.
 *
 * The archive is the exception, and it is one because it is a DOOR rather than
 * a room: its bounds are the single tile the records door stands in, and a
 * one-tile plate can say nothing at all. {@link ARCHIVE_SIGN_WIDTH_TILES} is
 * what its name needs, running rightwards from the record's own `signTile`.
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
    // A civic sign names its ROOM rather than an agent, so it is always drawn -
    // and it carries the room's id so that a counter can be read off the room
    // at the cursor instead of being baked into the text at plan time.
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
  /** Whose cabin each agent belongs in. */
  readonly rootByAgentId: ReadonlyMap<string, string>;
  /** Everybody with somebody under them. */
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
 * The same floor with its cabins and pods named after whoever leads the people
 * at their desks now. The walls and the outlines are furniture: they stay where
 * the plan put them, also around a team that has gone.
 *
 * A cabin's sign names the family it was built for while any of it is there,
 * and the first one at its desks otherwise. Every other family has its sign at
 * its lead's own pod or desk, and a lead inside a family has the pod's plate.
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
 * The packed floor, given the vocabulary the contract puts on every layout.
 *
 * `shiftFromPrevious` is `null` and `stable` is `false` because it re-packs: a
 * fifth child arriving moves the chairs around it, and the scene has to walk
 * whoever moved. All it carries to the next packing is how big it is.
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
  // Beds and lounge chairs are seats like any other: the same registry, the
  // same ids, the same hit boxes. Nothing downstream learns a second way to
  // find out where somebody is.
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
      // `civicSeats` is the packing's own handover to `layout.seats` above and
      // is not part of a storey's record, so it is dropped here rather than
      // riding along as a field nothing reads. The corridor pass still gets
      // the whole `placed` storey: it asks a `PlacedFloor` for its bounds and
      // its civic rooms, and the narrowed record is not one.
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
 * The packed floors' bounding grid: widest floor there has been, and the bottom
 * of the last.
 *
 * ONE COPY, called by both readers. This was written out twice - once in
 * `officeFloorGrid` and once inside `layoutOffice` - and the duplication was a
 * silent trap rather than a cosmetic one: the two were equal only by
 * inspection, so a change to either would have made Auto measure a grid the
 * plan does not produce, and nothing would fail until a view was chosen for a
 * size the floor never has.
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
 * The grid this agent set would pack into, in TILES, and nothing else.
 *
 * `buildFloors` and `gridOfBuilds` are the whole of the Floor's size
 * arithmetic; everything after them in `layoutOffice` fills that grid in. Auto
 * needs the size to choose a view and never looks at what is inside it, so this
 * is exported for `views/floor/floor-measure.ts` to call - and it now shares
 * the fold with the plan rather than restating it, because a measure that
 * disagreed with the plan would pick a view the plan then contradicts.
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
  // Outlines first, and with only the walls and the desks standing: a pod is
  // kept or dropped on whether its cabin can reach INSIDE it, which is a
  // question about the room's structure rather than about its pot plants.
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
