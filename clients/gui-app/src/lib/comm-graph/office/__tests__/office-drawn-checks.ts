/**
 * Holds an office that was travelled to against one opened at the same position
 * in the same window: `faultsAfter`. Each kind of thing is held by the rule that
 * `office-drawn-kinds.ts` gives it.
 *
 * `officeMiscounts` compares with nothing: two offices can be wrong in the same
 * way, so what a sign counts is worked out from the picture and the window.
 */
import {
  emptyDesksOf,
  frameOf,
  HOST_NAMES,
  LETTERED_ZOOMS,
  lettersAt,
  officeDrawing,
  openOffice,
  placesOf,
  type DrawnOffice,
  type OfficeDrawing,
  type OfficeTrip,
  type Tally,
} from "@/lib/comm-graph/office/__tests__/office-drawn";
import {
  OFFICE_COUNTING_KINDS,
  officeDrawnRule,
  seatsEverybodyAnew,
  type OfficeDrawnKind,
  type OfficePlaceRule,
} from "@/lib/comm-graph/office/__tests__/office-drawn-kinds";
import {
  officeShownGroupOf,
  type OfficeGroupId,
} from "@/lib/comm-graph/office/office-room-plates";
import {
  compareHeat,
  OFFICE_SIGN_PLATE_MAX_CHARS,
  officePlateRungs,
  type OfficeSignToDraw,
} from "@/lib/comm-graph/office/office-signs";
import type {
  OfficeDesk,
  OfficeLayout,
  OfficeSceneInput,
  OfficeSeat,
  OfficeSign,
  OfficeViewId,
} from "@/lib/comm-graph/office/office-types";
import { frozenOf } from "@/lib/comm-graph/office/views/mission-control/mission-control-plan";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";

type PlaceCheck = (
  trip: OfficeTrip,
  opened: DrawnOffice,
) => ReadonlyArray<string>;

function isOblique({ viewId }: DrawnOffice): boolean {
  return viewId === "building" || viewId === "towers";
}

function groupOf(office: DrawnOffice, agentId: string): OfficeGroupId {
  return officeShownGroupOf(office.input.partition, agentId) ?? null;
}

/** The desks of the people shown, the quiet stack aside. */
function desksShown({ input, layout }: DrawnOffice): ReadonlyArray<OfficeDesk> {
  return [...layout.desks.values()].filter(
    (desk) => desk.kind !== "cubby" && input.visibleAgentIds.has(desk.agentId),
  );
}

function isUnder(sign: OfficeSign, desk: OfficeSeat): boolean {
  const { col } = desk.deskTile;
  return (
    col < sign.tile.col + sign.widthTiles &&
    sign.tile.col < col + desk.hitTiles.width
  );
}

/** The room a sign hangs in, by the desks it hangs over. */
function roomUnder(layout: OfficeLayout, sign: OfficeSign): string | null {
  for (const seat of layout.seats.values()) {
    const isBelow = seat.deskTile.row === sign.tile.row + 1;
    if (seat.kind === "desk" && isBelow && isUnder(sign, seat)) {
      return seat.roomId;
    }
  }
  return null;
}

/** The desks a plate speaks of: under it, or in the room it is hung in. */
function desksAt(
  office: DrawnOffice,
  sign: OfficeSign,
): ReadonlyArray<OfficeDesk> {
  const desks = desksShown(office);
  if (isOblique(office)) {
    return desks.filter(
      (desk) => desk.deskTile.row === sign.tile.row + 1 && isUnder(sign, desk),
    );
  }
  if (office.viewId === "mission-control") {
    return desks.filter(
      (desk) =>
        Math.abs(desk.deskTile.row - sign.tile.row) <= 2 && isUnder(sign, desk),
    );
  }
  const isHere = ({ col, row }: OfficeSign["tile"]): boolean =>
    col === sign.tile.col && row === sign.tile.row;
  const room = office.layout.rooms.find(
    ({ rootAgentId, signTile }) =>
      isHere(signTile) ||
      desks.some((one) => one.roomId === rootAgentId && isHere(one.chairTile)),
  );
  return desks.filter((desk) => desk.roomId === room?.rootAgentId);
}

function nameOf(office: DrawnOffice, agentId: string): string {
  return office.input.agents.find((one) => one.id === agentId)?.name ?? agentId;
}

const SOLO_NAMES: ReadonlyArray<string> = [
  "Bullpen",
  "BP",
  "Solo desks",
  "Solos",
  "SD",
];

interface PlateReading {
  /** The form of its name a plate says, or `null` for one that says none. */
  readonly name: string | null;
  /** What it says besides, `""` for nothing. */
  readonly rest: string;
}

/** A plate taken apart. The canvas cuts a plate's text to its longest length. */
function readPlate(
  office: DrawnOffice,
  { sign, text }: OfficeSignToDraw,
): PlateReading {
  const owner = sign.ownerAgentId;
  const names =
    owner === null
      ? SOLO_NAMES
      : [nameOf(office, owner), ...officePlateRungs(nameOf(office, owner))];
  const said =
    text.length <= OFFICE_SIGN_PLATE_MAX_CHARS
      ? text
      : `${text.slice(0, OFFICE_SIGN_PLATE_MAX_CHARS - 1)}…`;
  const name =
    names.find((one) => said === one || said.startsWith(`${one} `)) ?? null;
  const rest = name === null ? said : said.slice(name.length);
  return { name, rest: rest.replace(/^ (?:· )?/, "") };
}

/** Whether `said` is how many these are, or how many in each state. */
function countsAll(
  office: DrawnOffice,
  said: string,
  agentIds: ReadonlyArray<string>,
): boolean {
  const counts = { doing: 0, waiting: 0, idle: 0, archived: 0 };
  for (const agentId of agentIds) {
    const status = office.input.statusById.get(agentId) ?? "idle";
    if (status === "working" || status === "background") counts.doing += 1;
    else if (status === "idle" || status === "archived") counts[status] += 1;
    else counts.waiting += 1;
  }
  const states = Object.entries(counts).filter(
    ([state, count]) => state !== "archived" || count > 0,
  );
  const spelled = states.map(([state, count]) => `${count} ${state}`);
  const short = states.map(
    ([state, count]) => `${count}${state.slice(0, 1).toUpperCase()}`,
  );
  return [
    `${agentIds.length}`,
    spelled.join(" · "),
    ...[" · ", " ", ""].map((between) => short.join(between)),
  ].includes(said);
}

/** One group in one room of Building or Towers. */
interface GroupHere {
  readonly roomId: string | null;
  readonly group: OfficeGroupId;
  /** Whoever of it has a desk in this room. */
  readonly here: ReadonlyArray<string>;
  /** Everybody of the team, and of the solos the ones in this room. */
  readonly all: ReadonlyArray<string>;
  /** Whether an office opened now has two desks side by side for it. */
  readonly isDue: boolean;
}

function groupsHere(office: DrawnOffice): ReadonlyArray<GroupHere> {
  const { input, viewId } = office;
  const { partition } = input;
  const desks = desksShown(office);
  const rooms = new Map<string | null, Map<OfficeGroupId, string[]>>();
  for (const { agentId, roomId } of desks) {
    const groups = rooms.get(roomId) ?? new Map<OfficeGroupId, string[]>();
    const group = groupOf(office, agentId);
    rooms.set(roomId, groups);
    groups.set(group, [...(groups.get(group) ?? []), agentId]);
  }
  const solosOn = (hostId: string | null): number =>
    desks.filter(
      (desk) =>
        desk.hostId === hostId && groupOf(office, desk.agentId) === null,
    ).length;
  const reserve = viewId === "building" ? 1 : 0;
  return [...rooms].flatMap(([roomId, groups]) =>
    [...groups].map(([group, here]): GroupHere => {
      if (group === null) {
        const { hostId } = desks.find((one) => one.agentId === here[0]) ?? {
          hostId: null,
        };
        return { roomId, group, here, all: here, isDue: solosOn(hostId) > 1 };
      }
      const all = [...partition.members.keys()].filter(
        (agentId) => officeShownGroupOf(partition, agentId) === group,
      );
      const isTeam = partition.classOf(group) === "team";
      const isDue = isTeam && all.length + reserve > 1;
      return { roomId, group, here, all, isDue };
    }),
  );
}

/** What a board or a plate counts, or `null` for a plate that only names. */
function countOn(office: DrawnOffice, entry: OfficeSignToDraw): string | null {
  if (entry.sign.kind === "board") return entry.text;
  const said = readPlate(office, entry).rest.replace(/ live solos$/, "");
  return said === "" ? null : said;
}

/** What the boards and the plates of a group's room count, at one zoom. */
function groupMiscounts(
  office: DrawnOffice,
  signs: ReadonlyArray<OfficeSignToDraw>,
  one: GroupHere,
): ReadonlyArray<string> {
  const { all, group, here, isDue, roomId } = one;
  const who = `${group ?? "the solos"} in ${roomId}`;
  const counts = signs.flatMap((entry) => {
    const { kind, ownerAgentId } = entry.sign;
    const isOwn = kind === "board" || kind === "plate";
    const said =
      isOwn && ownerAgentId === group ? countOn(office, entry) : null;
    if (said === null) return [];
    const isHere = roomUnder(office.layout, entry.sign) === roomId;
    return [{ isBoard: kind === "board", isHere, said }];
  });
  const inRoom = counts.filter(({ isHere }) => isHere);
  const wrong = inRoom
    .filter(({ isBoard, said }) =>
      isBoard || here.length === all.length
        ? !countsAll(office, said, all)
        : said !== `${here.length}/${all.length}`,
    )
    .map(
      ({ said }) => `${who} reads ${said} for ${here.length} of ${all.length}`,
    );
  // A team is counted once at least, wherever its people sit. A room of solos
  // speaks for itself alone.
  const isSaid = (group === null ? inRoom : counts).length > 0;
  if (isDue && !isSaid) wrong.push(`${who} says nothing of ${all.length}`);
  if (!isDue && group !== null && isSaid) {
    wrong.push(`${who} counts, and is due none`);
  }
  return wrong;
}

/** The head's board: the five hottest by name, or how many there are. */
function headBoardMiscounts(
  office: DrawnOffice,
  signs: ReadonlyArray<OfficeSignToDraw>,
): ReadonlyArray<string> {
  const { input, viewId } = office;
  const isHall = viewId === "mission-control";
  const shown = input.agents.filter((one) => input.visibleAgentIds.has(one.id));
  const hosts = isHall ? [null] : [...new Set(shown.map((one) => one.hostId))];
  if (shown.length === 0) return [];
  return hosts.flatMap((hostId) => {
    const roster = shown
      .filter((one) => isHall || one.hostId === hostId)
      .map((one) => one.id)
      .sort((left, right) => compareHeat(left, right, input.statusById));
    const names = roster.slice(0, 5).map((agentId) => nameOf(office, agentId));
    const said = signs
      .filter(({ sign }) => sign.kind === "hq-board")
      .filter(({ sign }) => isHall || sign.hostId === hostId)
      .map(({ text }) => text);
    const isRight =
      said.length === 1 &&
      (countsAll(office, said[0], roster) ||
        said[0] === names.join(" · ") ||
        said[0] === names.map((name) => name.split(" ")[0]).join(" · "));
    return isRight
      ? []
      : [`the head's board reads ${said.join(" and ")} for ${roster.length}`];
  });
}

/** A cabin of solos in the other views, which says how many it has. */
function bullpenMiscounts(
  office: DrawnOffice,
  signs: ReadonlyArray<OfficeSignToDraw>,
): ReadonlyArray<string> {
  return signs.flatMap((entry) => {
    if (entry.sign.kind !== "plate" || entry.sign.ownerAgentId !== null) {
      return [];
    }
    const solos = desksAt(office, entry.sign).filter(
      ({ agentId }) => groupOf(office, agentId) === null,
    );
    const { rest } = readPlate(office, entry);
    return rest === `${solos.length}`
      ? []
      : [`a cabin of ${solos.length} solos reads ${entry.text}`];
  });
}

/** A computer with empty desks, none of which says that it is one. */
function silentSpares(office: DrawnOffice): ReadonlyArray<string> {
  const drawn = emptyDesksOf(office);
  const says = drawn.get("empty desks that say reserve");
  return [...(drawn.get("empty desks")?.keys() ?? [])]
    .filter((building) => says?.has(building) !== true)
    .map((building) => `no empty desk of ${building} says that it is one`);
}

/**
 * Every count that is due is there and reads as the picture has it: each board
 * and each plate for itself, at every zoom that letters them. Where the empty
 * desks have words, some of them do on each computer.
 */
export function officeMiscounts(office: DrawnOffice): ReadonlyArray<string> {
  const groups = isOblique(office) ? groupsHere(office) : [];
  const hasHeadBoard = isOblique(office) || office.viewId === "mission-control";
  const silent = hasHeadBoard ? silentSpares(office) : [];
  const miscounts = LETTERED_ZOOMS.flatMap((zoom) => {
    const { signs } = lettersAt(office, zoom);
    const wrong = [
      ...groups.flatMap((one) => groupMiscounts(office, signs, one)),
      ...(hasHeadBoard ? headBoardMiscounts(office, signs) : []),
      ...(isOblique(office) ? [] : bullpenMiscounts(office, signs)),
    ];
    return wrong.map((text) => `at ${zoom.toFixed(2)} ${text}`);
  });
  return [...silent, ...miscounts];
}

function platesOf({ layout }: DrawnOffice): ReadonlyArray<OfficeSign> {
  return layout.signs.filter((sign) => sign.kind === "plate");
}

function teamsPlated(office: DrawnOffice): string {
  const owners = platesOf(office).flatMap((sign) => sign.ownerAgentId ?? []);
  return [...new Set(owners)].sort().join(" ");
}

/**
 * The teams with a plate are the ones that have one in an office opened now.
 * Each hangs by a desk of its own people, over nobody that another one hangs
 * over, and says a form of the name; in Building and Towers nobody at a desk is
 * without one.
 */
const plates: PlaceCheck = ({ office }, opened) => {
  const wrong: string[] = [];
  if (teamsPlated(office) !== teamsPlated(opened)) {
    wrong.push(`plates ${teamsPlated(office)}, opened ${teamsPlated(opened)}`);
  }
  const all = platesOf(office);
  const under = new Map(all.map((sign) => [sign, desksAt(office, sign)]));
  for (const [sign, desks] of under) {
    const isOwn = ({ agentId }: OfficeDesk): boolean =>
      groupOf(office, agentId) === sign.ownerAgentId;
    if (!desks.some(isOwn)) {
      wrong.push(`the plate of ${sign.ownerAgentId} hangs by nobody of it`);
    }
  }
  if (isOblique(office)) {
    for (const desk of desksShown(office)) {
      const over = all.filter((sign) => under.get(sign)?.includes(desk));
      if (over.length > 1) wrong.push(`two plates hang over ${desk.agentId}`);
      const group = groupOf(office, desk.agentId);
      const isNamed = all.some(
        (sign) =>
          sign.ownerAgentId === group &&
          (group !== null || roomUnder(office.layout, sign) === desk.roomId),
      );
      if (!isNamed) wrong.push(`${desk.agentId} is on no plate`);
    }
  }
  for (const zoom of LETTERED_ZOOMS) {
    for (const entry of lettersAt(office, zoom).signs) {
      if (entry.sign.kind !== "plate") continue;
      const { name, rest } = readPlate(office, entry);
      if (name === null && !/^\d/.test(rest)) {
        wrong.push(`the plate of ${entry.sign.ownerAgentId} reads ${rest}`);
      }
    }
  }
  return wrong;
};

const WARDS = { infirmary: "failure", "waiting-room": "awaiting" } as const;

/**
 * As many beds and chairs are taken as there are people who want one, or all of
 * them, and the sign says so.
 */
const bedsAndChairs: PlaceCheck = ({ office }) => {
  const { input, layout, scene, viewId } = office;
  const isHall = viewId === "mission-control";
  const wrong: string[] = [];
  const taken = scene.civicTally().occupiedByRoom;
  const rooms = layout.floors.flatMap((floor) =>
    floor.civic.map((room) => ({ hostId: isHall ? null : floor.hostId, room })),
  );
  for (const [kind, status] of Object.entries(WARDS)) {
    const wards = rooms.filter(({ room }) => room.kind === kind);
    for (const hostId of new Set(wards.map((ward) => ward.hostId))) {
      const own = wards.filter((ward) => ward.hostId === hostId);
      const seats = own.flatMap(({ room }) => room.seatIds).length;
      const used = own
        .map(({ room }) => taken.get(room.civicRoomId) ?? 0)
        .reduce((all, count) => all + count, 0);
      const wanting = input.agents.filter(
        (one) =>
          input.visibleAgentIds.has(one.id) &&
          input.statusById.get(one.id) === status &&
          (isHall || one.hostId === hostId),
      ).length;
      if (used !== Math.min(wanting, seats)) {
        wrong.push(`${used} of ${seats} taken for ${wanting} on ${hostId}`);
      }
    }
  }
  const signs = LETTERED_ZOOMS.flatMap((zoom) => lettersAt(office, zoom).signs);
  for (const { sign, subtext, text } of signs) {
    if (sign.kind !== "civic") continue;
    const room = rooms.find((one) => one.room.civicRoomId === sign.civicRoomId);
    const count = taken.get(sign.civicRoomId ?? "") ?? 0;
    const counted = `${sign.text} · ${count} of ${room?.room.seatIds.length}`;
    if ((text !== sign.text && text !== counted) || subtext !== null) {
      wrong.push(`${sign.text} reads ${text}, not ${counted}`);
    }
  }
  return wrong;
};

function countersOf(office: DrawnOffice): string {
  const places = placesOf(office);
  return office.input.agents
    .filter((one) => places.get(one.id) === "counter")
    .map((one) => `${one.hostId}`)
    .sort()
    .join(" ");
}

/** As many are at the counter as in an office opened now, each with a reason. */
const counter: PlaceCheck = ({ office }, opened) => [
  ...(countersOf(office) === countersOf(opened)
    ? []
    : [`counter ${countersOf(office)}, opened ${countersOf(opened)}`]),
  ...[...placesOf(office)]
    .filter(([, place]) => place === "counter")
    .filter(([id]) => office.input.statusById.get(id) !== "attention")
    .map(([agentId]) => `${agentId} is at the counter without a reason`),
];

/** The seat each agent is in: a bed or a chair before a desk, and a cubby last. */
function seatsHeld({
  layout,
  seated,
}: DrawnOffice): ReadonlyMap<string, OfficeSeat> {
  const order = ["cubby", "desk", "console", "lounge", "bed"];
  const held = new Map<string, OfficeSeat>();
  for (const [seatId, agentId] of seated) {
    const seat = layout.seats.get(seatId);
    if (agentId === null || seat === undefined) continue;
    const other = held.get(agentId);
    const isBetter =
      other === undefined ||
      order.indexOf(seat.kind) > order.indexOf(other.kind);
    if (isBetter) held.set(agentId, seat);
  }
  return held;
}

/** Every place the hover card can name in this office. */
function placeNames({
  input,
  layout,
}: DrawnOffice): ReadonlySet<string | null> {
  return new Set([
    "Quiet stack",
    "Open floor",
    "Corridor",
    "Help desk",
    ...layout.signs.map((sign) => sign.text),
    ...layout.rooms.map((room) => room.name),
    ...input.agents.map((one) => one.name),
    ...layout.floors.flatMap((floor) => [
      ...floor.areaSigns.map((area) => area.name),
      ...floor.civic.map((room) => room.name),
    ]),
  ]);
}

/**
 * Everybody has a seat, on their own computer. Their name tag is as wide as the
 * seat, their body faces as it does, and the hover card names a place that is
 * there.
 */
const seats: PlaceCheck = ({ office }) => {
  const { input, layout, scene, viewId } = office;
  const held = seatsHeld(office);
  const places = placesOf(office);
  const names = placeNames(office);
  const frame = frameOf(office, 2);
  const drawn = [
    ...frame.actors,
    ...(frame.world ?? []).map(({ drawable }) => drawable),
  ];
  const widths = new Map(
    drawn.flatMap((one) =>
      one.kind === "label" && one.ownerAgentId !== null
        ? [[one.ownerAgentId, one.fitTiles] as const]
        : [],
    ),
  );
  const facings = new Map(
    frame.hitRegions.flatMap(({ agentId, sprite }) =>
      sprite?.name === "character" ? [[agentId, sprite.facing] as const] : [],
    ),
  );
  return input.agents.flatMap(({ hostId, id }) => {
    if (!input.visibleAgentIds.has(id)) return [];
    const seat = held.get(id);
    if (seat === undefined) return [`${id} has no seat`];
    const wrong: string[] = [];
    const isAway =
      viewId !== "mission-control" &&
      layout.floors[seat.floorIndex].hostId !== hostId;
    if (isAway) wrong.push(`${id} of ${hostId} sits at ${seat.seatId}`);
    const where = scene.whereabouts(id);
    if (!names.has(where)) wrong.push(`${id} is said to be at ${where}`);
    if (places.get(id) === "counter") return wrong;
    const width = widths.get(id) ?? seat.hitTiles.width;
    if (width !== seat.hitTiles.width)
      wrong.push(`${id} has a tag of ${width}`);
    const facing = facings.get(id) ?? seat.facing;
    if (facing !== seat.facing) wrong.push(`${id} faces ${facing}`);
    return wrong;
  });
};

function tally(keys: ReadonlyArray<string>): string {
  return [...keys].sort().join("; ");
}

/** A board at the end of each room, and a partition where the next one is off. */
function obliqueFurniture({ layout }: DrawnOffice): ReadonlyArray<string> {
  const desks = [...layout.seats.values()].filter(
    ({ kind }) => kind === "desk",
  );
  const wanted: string[] = [];
  for (const roomId of new Set(desks.map((desk) => desk.roomId))) {
    if (roomId === null) continue;
    const own = desks.filter((desk) => desk.roomId === roomId);
    const { floorIndex } = own[0];
    const { row } = own[0].deskTile;
    const onStorey = desks
      .filter((desk) => desk.floorIndex === floorIndex)
      .filter((desk) => desk.deskTile.row === row)
      .map((desk) => desk.deskTile.col);
    const end = Math.max(...own.map((desk) => desk.deskTile.col)) + 2;
    wanted.push(`board ${end - 1},${row - 1}`);
    const isLast = end > Math.min(...onStorey) + 20;
    if (!isLast && !onStorey.includes(end)) {
      wanted.push(`partition ${end},${row}`);
    }
  }
  const standing = layout.props
    .filter(({ sprite }) => ["board", "partition"].includes(sprite.name))
    .map(({ sprite, tile }) => `${sprite.name} ${tile.col},${tile.row}`);
  return tally(standing) === tally(wanted)
    ? []
    : ["the boards and partitions are not at the ends of the rooms"];
}

/** A team's consoles stand on one colour, and nobody else's do. */
function hallColours(office: DrawnOffice): ReadonlyArray<string> {
  const { input, layout } = office;
  const colours = new Map<string, boolean>();
  return [...layout.desks.values()].flatMap(({ agentId, deskTile }) => {
    const member = input.partition.members.get(agentId);
    if (member?.shown !== true || member.agentClass === "hq") return [];
    const tile = `${deskTile.col},${deskTile.row}`;
    const sprite = frozenOf(layout)?.podByTile[tile];
    if (member.teamId === null) {
      return sprite === undefined
        ? []
        : [`${agentId} stands on a team's colour`];
    }
    if (sprite === undefined) return [`${agentId} stands on no colour`];
    const isWarm = sprite.includes("warm");
    const own = colours.get(member.teamId) ?? isWarm;
    colours.set(member.teamId, own);
    return own === isWarm ? [] : [`${agentId} stands on another colour`];
  });
}

/** Everything a plan stands on the floor, by what it is and where. */
function planned(layout: OfficeLayout): string {
  return tally([
    ...layout.props.map(({ sprite, tile }) => JSON.stringify([sprite, tile])),
    ...layout.rooms.map(({ bounds, pods }) =>
      JSON.stringify([bounds, pods.length]),
    ),
    ...[...layout.seats.values()].map(({ deskTile, kind }) =>
      JSON.stringify([kind, deskTile]),
    ),
  ]);
}

/**
 * The boards, partitions and floor tints are where the rooms are now. Floor and
 * Campus stand as their last plan has them, with one desk for each.
 */
const rooms: PlaceCheck = ({ office }) => {
  if (isOblique(office)) return obliqueFurniture(office);
  if (office.viewId === "mission-control") return hallColours(office);
  const { layout, planned: input, viewId } = office;
  const wrong =
    planned(layout) === planned(OFFICE_VIEWS[viewId].plan(input))
      ? []
      : ["something is not where the last plan put it"];
  const seated = [...layout.seats.values()].filter(({ kind }) =>
    ["desk", "cubby"].includes(kind),
  );
  return seatsEverybodyAnew(viewId) && seated.length !== input.agents.length
    ? [...wrong, `${seated.length} desks for ${input.agents.length}`]
    : wrong;
};

/** A place's name that is lettered, and the computer it belongs to. */
interface PlaceName {
  readonly kind: "host" | "area" | "floor";
  readonly text: string;
  readonly hostId: string | null;
}

function namesOf(office: DrawnOffice): ReadonlyArray<PlaceName> {
  const { floors, signs } = lettersAt(office, 4);
  return [
    ...signs.flatMap(({ sign, text }) =>
      sign.kind === "host" || sign.kind === "area"
        ? [{ kind: sign.kind, text, hostId: sign.hostId }]
        : [],
    ),
    ...floors.map(({ text }) => {
      const [hostId] = [...HOST_NAMES].find(([, name]) => name === text) ?? [
        null,
      ];
      return { kind: "floor" as const, text, hostId };
    }),
  ];
}

/**
 * Every place an office opened now names is named. One more is the building of
 * a computer that nobody shown is on, the name of a floor that stands beside
 * another one, or an area that has stood since before.
 */
const names: PlaceCheck = ({ areasStood, office }, opened) => {
  const { input, layout } = office;
  const peopled = new Set(
    input.agents
      .filter((one) => input.visibleAgentIds.has(one.id))
      .map((one) => one.hostId),
  );
  const spare = namesOf(office).map((one) => JSON.stringify(one));
  const missing = namesOf(opened).flatMap((one) => {
    const at = spare.indexOf(JSON.stringify(one));
    if (at < 0) return [`${one.text} is not named`];
    spare.splice(at, 1);
    return [];
  });
  const besides = namesOf(office)
    .filter((one) => spare.includes(JSON.stringify(one)))
    .filter(({ hostId, kind, text }) => {
      const isBeside =
        kind === "floor" &&
        layout.floors.length > 1 &&
        opened.layout.floors.length === 1;
      const hasStood = kind === "area" && areasStood.has(`${hostId} ${text}`);
      return peopled.has(hostId) && !isBeside && !hasStood;
    })
    .map(({ text }) => `${text} is named besides`);
  return [...missing, ...besides];
};

export const OFFICE_PLACE_CHECKS: Readonly<
  Record<Exclude<OfficePlaceRule, "counts">, PlaceCheck>
> = {
  plates,
  "beds and chairs": bedsAndChairs,
  counter,
  seats,
  rooms,
  names,
};

/** An office opened at a position, and everything it draws. */
export interface OpenedOffice {
  readonly office: DrawnOffice;
  readonly drawing: OfficeDrawing;
}

export function openedAt(
  viewId: OfficeViewId,
  input: OfficeSceneInput,
): OpenedOffice {
  const office = openOffice(viewId)(input);
  return { office, drawing: officeDrawing(office) };
}

/**
 * Whoever has a bed, a chair or a place at the counter in only one of the two
 * offices, as when there are not enough for all. What is drawn of them differs
 * with it, and how many there are is a place rule's.
 */
function placedElsewhere(
  one: DrawnOffice,
  other: DrawnOffice,
): (kind: OfficeDrawnKind, said: string) => boolean {
  const places = placesOf(other);
  const ids = [...placesOf(one)]
    .filter(([agentId, place]) => places.get(agentId) !== place)
    .map(([agentId]) => agentId);
  const looks = one.input.agents
    .filter((agent) => ids.includes(agent.id))
    .map((agent) => JSON.stringify(agent.appearance));
  return (kind, said) =>
    ids.some((agentId) => said.includes(agentId)) ||
    (kind === "character" && looks.some((look) => said.includes(look)));
}

function unequal(
  one: Tally,
  other: Tally,
  isExcused: (said: string) => boolean,
): ReadonlyArray<string> {
  return [...new Set([...one.keys(), ...other.keys()])]
    .filter((said) => one.get(said) !== other.get(said) && !isExcused(said))
    .map(
      (said) =>
        `${said} opened ${one.get(said) ?? 0}, here ${other.get(said) ?? 0}`,
    );
}

/** What breaks a rule at the end of a trip, for every kind that is drawn. */
export function faultsAfter(
  trip: OfficeTrip,
  opened: OpenedOffice,
): ReadonlyMap<OfficeDrawnKind, ReadonlyArray<string>> {
  const { office, lost } = trip;
  const drawing = officeDrawing(office);
  const isElsewhere = placedElsewhere(opened.office, office);
  const nothing: Tally = new Map();
  const checked = new Map<string, ReadonlyArray<string>>();
  const faults = new Map<OfficeDrawnKind, ReadonlyArray<string>>();
  const miscounts = officeMiscounts(office);
  const faultsOf = (kind: OfficeDrawnKind): ReadonlyArray<string> => {
    const rule = officeDrawnRule(office.viewId, kind);
    switch (rule) {
      case "equal":
        return unequal(
          opened.drawing.get(kind) ?? nothing,
          drawing.get(kind) ?? nothing,
          (said) => isElsewhere(kind, said),
        );
      case "monotone":
        return lost.get(kind) ?? [];
      case "moving":
        return ["drawn in an office at rest"];
      case "counts":
        return miscounts;
      default: {
        const found =
          checked.get(rule) ?? OFFICE_PLACE_CHECKS[rule](trip, opened.office);
        checked.set(rule, found);
        return found;
      }
    }
  };
  for (const kind of new Set([
    ...opened.drawing.keys(),
    ...drawing.keys(),
    ...lost.keys(),
  ])) {
    const counted = OFFICE_COUNTING_KINDS.has(kind) ? miscounts : [];
    faults.set(kind, [...new Set([...faultsOf(kind), ...counted])]);
  }
  return faults;
}
