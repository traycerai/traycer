/**
 * THE SIGNS AN OFFICE HAS TO HAVE of who is where, each at its own place.
 *
 * They are worked out from the people shown and the desks they have, never from
 * the signs the office offers: a board that is missing over one room is not made
 * up for by another board of the same team. `signFaults` holds the office to
 * them, and the canvas to every number on them.
 */
import { z } from "zod";
import {
  LETTERED_ZOOMS,
  lettersAt,
  signsWrittenAt,
  type DrawnOffice,
} from "@/lib/comm-graph/office/__tests__/office-drawn";
import { officeLodForZoom } from "@/lib/comm-graph/office/office-lod";
import {
  officeShownGroupOf,
  type OfficeGroupId,
} from "@/lib/comm-graph/office/office-room-plates";
import {
  compareHeat,
  OFFICE_SIGN_FONT_PX,
  OFFICE_SIGN_PADDING_Y,
  OFFICE_SIGN_PLATE_MAX_CHARS,
  officePlateRungs,
  type OfficeSignToDraw,
} from "@/lib/comm-graph/office/office-signs";
import type {
  OfficeSeat,
  OfficeSign,
  OfficeSignKind,
  OfficeTilePos,
} from "@/lib/comm-graph/office/office-types";
import { OFFICE_TILE } from "@/lib/comm-graph/office/office-types";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";

/** One sign that has to be there. */
interface DueSign {
  /** For a fault. */
  readonly name: string;
  readonly isIt: (sign: OfficeSign) => boolean;
  /** Whether a number says how many these are. */
  readonly isRight: (said: string) => boolean;
  /** Whether it has to say one wherever it is lettered at this zoom. */
  readonly countsAt: (zoom: number) => boolean;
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

/** Between a plate's name and its count. */
const SEPARATOR = " · ";

interface PlateReading {
  /** The form of its name a plate says, or `null` for one that says none. */
  readonly name: string | null;
  /** What it says besides, `""` for nothing. */
  readonly rest: string;
}

/** The canvas cuts a plate's text to its longest length. */
function cutToPlate(text: string): string {
  return text.length <= OFFICE_SIGN_PLATE_MAX_CHARS
    ? text
    : `${text.slice(0, OFFICE_SIGN_PLATE_MAX_CHARS - 1)}…`;
}

/**
 * A plate taken apart at its last separator. A shorter form of a name can look
 * like a count, "2" or "Ops A · 2", so the text alone does not say which it is:
 * a plate that owes a count has one at its end, and any other one is its name
 * wherever it can be.
 */
export function readPlate(
  office: DrawnOffice,
  { sign, text }: OfficeSignToDraw,
  owesCount: boolean,
): PlateReading {
  const owner = sign.ownerAgentId;
  const names =
    owner === null
      ? SOLO_NAMES
      : [
          cutToPlate(nameOf(office, owner)),
          ...officePlateRungs(nameOf(office, owner)),
        ];
  const said = cutToPlate(text);
  if (!owesCount && names.includes(said)) return { name: said, rest: "" };
  const end = said.lastIndexOf(SEPARATOR);
  const name = end < 0 ? null : said.slice(0, end);
  return name !== null && names.includes(name)
    ? { name, rest: said.slice(end + SEPARATOR.length) }
    : { name: null, rest: said };
}

/** The number on a sign, or `null` for one that only names. */
function countOn(
  office: DrawnOffice,
  entry: OfficeSignToDraw,
  owesCount: boolean,
): string | null {
  if (entry.sign.kind !== "plate") return entry.text;
  const { rest } = readPlate(office, entry, owesCount);
  return rest === "" ? null : rest.replace(/ live solos$/, "");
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

const GROUP = z.string().nullable();
const OBLIQUE_RECORD = z.object({
  storeys: z.array(
    z.object({ rooms: z.array(z.object({ id: z.string(), group: GROUP })) }),
  ),
});
const CAMPUS_RECORD = z.object({ plannedFor: z.map(z.string(), GROUP) });
const CITY_RECORD = z.object({
  blocks: z.array(z.object({ blockId: z.string(), ownerAgentId: GROUP })),
});

/** Whom each room was laid out for, which nobody but the plan can say. */
export function laidOutFor({
  layout,
  viewId,
}: DrawnOffice): ReadonlyMap<string, OfficeGroupId> {
  switch (viewId) {
    case "building":
    case "towers":
      return new Map(
        OBLIQUE_RECORD.parse(layout.frozen)
          .storeys.flatMap((storey) => storey.rooms)
          .map(({ group, id }) => [id, group]),
      );
    case "campus":
      return CAMPUS_RECORD.parse(layout.frozen).plannedFor;
    case "city":
      return new Map(
        CITY_RECORD.parse(layout.frozen).blocks.map((block) => [
          block.blockId,
          block.ownerAgentId,
        ]),
      );
    case "floor":
    case "mission-control":
      return new Map();
  }
}

interface DeskHere {
  readonly seat: OfficeSeat;
  /** Who has it, `null` for nobody who is shown. */
  readonly agentId: string | null;
  readonly group: OfficeGroupId | undefined;
}

/** A room that somebody shown has a desk in. */
interface RoomHere {
  readonly roomId: string;
  readonly signTile: OfficeTilePos | null;
  readonly desks: ReadonlyArray<DeskHere>;
  /** The group its sign names. */
  readonly title: OfficeGroupId;
  /** Every group with a plate in it, the title first. */
  readonly groups: ReadonlyArray<OfficeGroupId>;
}

/**
 * The rooms people are in. Each is named after the group it was laid out for
 * while any of it is there, and after whoever has its first desk otherwise. The
 * solos have a plate in every room that they are in, and a team that no room is
 * named after has one in the first.
 */
export function roomsHere(office: DrawnOffice): ReadonlyArray<RoomHere> {
  const { input, layout, viewId } = office;
  const holders = new Map(
    Array.from(layout.desks, ([agentId, { seatId }]) => [seatId, agentId]),
  );
  const desksIn = new Map<string | null, DeskHere[]>();
  for (const seat of layout.seats.values()) {
    if (seat.kind !== "desk") continue;
    const holder = holders.get(seat.seatId) ?? "";
    const group = officeShownGroupOf(input.partition, holder);
    const desk = { seat, group, agentId: group === undefined ? null : holder };
    desksIn.set(seat.roomId, [...(desksIn.get(seat.roomId) ?? []), desk]);
  }
  const signTiles = new Map(
    layout.rooms.map((room) => [room.rootAgentId, room.signTile]),
  );
  const purposes = laidOutFor(office);
  const taken = [...purposes].flatMap(([roomId, purpose]) => {
    const desks = desksIn.get(roomId) ?? [];
    // Building and Towers hang their plates along a row of desks.
    if (viewId === "building" || viewId === "towers") {
      desks.sort(
        (one, other) => one.seat.deskTile.col - other.seat.deskTile.col,
      );
    }
    const groups = new Set(
      desks.flatMap(({ group }) => (group === undefined ? [] : [group])),
    );
    if (groups.size === 0) return [];
    const [first] = groups;
    const title = groups.has(purpose) ? purpose : first;
    return [{ roomId, desks, groups, title }];
  });
  const named = new Set(taken.map(({ title }) => title));
  return taken.map(({ desks, groups, roomId, title }) => {
    const others = [...groups].filter(
      (group) => group !== title && (group === null || !named.has(group)),
    );
    for (const group of others) named.add(group);
    const signTile = signTiles.get(roomId) ?? null;
    return { roomId, signTile, desks, title, groups: [title, ...others] };
  });
}

/**
 * The longest row of desks in a room that a group's plate hangs over: its own
 * people's, and each empty one or one of nobody named here with the desk before.
 */
function runOf(
  { desks, groups, title }: RoomHere,
  group: OfficeGroupId,
): ReadonlyArray<OfficeSeat> {
  let owner = title;
  let run: OfficeSeat[] = [];
  let longest = run;
  for (const desk of desks) {
    if (desk.group !== undefined && groups.includes(desk.group)) {
      if (desk.group !== owner) run = [];
      owner = desk.group;
    }
    if (owner !== group) continue;
    run.push(desk.seat);
    if (run.length > longest.length) longest = run;
  }
  return longest;
}

function shownOf(
  { input: { partition } }: DrawnOffice,
  group: string,
): ReadonlyArray<string> {
  return [...partition.members.keys()].filter(
    (agentId) => officeShownGroupOf(partition, agentId) === group,
  );
}

function hangsAt(
  sign: OfficeSign,
  at: {
    readonly kind: OfficeSignKind;
    readonly group: OfficeGroupId;
    readonly col: number;
    readonly row: number;
    readonly widthTiles: number;
  },
): boolean {
  return (
    sign.kind === at.kind &&
    sign.ownerAgentId === at.group &&
    sign.tile.col === at.col &&
    sign.tile.row === at.row &&
    sign.widthTiles === at.widthTiles
  );
}

const ALWAYS = (): boolean => true;
const NEVER = (): boolean => false;

/** Building and Towers: a plate over each group's desks, and boards at the end. */
function obliqueSigns(office: DrawnOffice): ReadonlyArray<DueSign> {
  const { partition } = office.input;
  const hung = roomsHere(office).flatMap((room) =>
    room.groups.map((group) => ({ room, group, run: runOf(room, group) })),
  );
  const here = ({ desks }: RoomHere, group: OfficeGroupId): string[] =>
    desks.flatMap((desk) =>
      desk.agentId !== null && desk.group === group ? [desk.agentId] : [],
    );
  const solosOn = (hostId: string | null): number =>
    hung
      .filter(({ group, run }) => group === null && run[0].hostId === hostId)
      .reduce((all, { room }) => all + here(room, null).length, 0);
  const teamsWithRun = new Set(
    hung.flatMap(({ group, run }) =>
      group !== null && run.length > 1 ? [group] : [],
    ),
  );
  const reserve = office.viewId === "building" ? 1 : 0;
  return hung.flatMap(({ group, room, run }): ReadonlyArray<DueSign> => {
    const seated = here(room, group);
    const all = group === null ? seated : shownOf(office, group);
    const isDue =
      group === null
        ? solosOn(run[0].hostId) > 1
        : partition.classOf(group) === "team" && all.length + reserve > 1;
    const { col, row } = run[0].deskTile;
    const cols = run[run.length - 1].deskTile.col + 2 - col;
    const at = { group, row: row - 1 };
    const who = `${group ?? "the solos"} in ${room.roomId}`;
    const isShared = seated.length < all.length;
    const plate: DueSign = {
      name: `the plate of ${who}`,
      isIt: (sign) =>
        hangsAt(sign, { ...at, kind: "plate", col, widthTiles: cols }),
      isRight: (said) =>
        said ===
        (isShared ? `${seated.length}/${all.length}` : `${all.length}`),
      countsAt:
        isDue && (group === null || !teamsWithRun.has(group)) ? ALWAYS : NEVER,
    };
    if (!isDue || run.length === 1) return [plate];
    const widthTiles = cols - 1;
    return [
      {
        ...plate,
        isIt: (sign) =>
          hangsAt(sign, { ...at, kind: "plate", col, widthTiles }),
        countsAt: NEVER,
      },
      {
        name: `the board of ${who}`,
        isIt: (sign) =>
          hangsAt(sign, {
            ...at,
            kind: "board",
            col: col + widthTiles,
            widthTiles: 1,
          }),
        isRight: (said) => countsAll(office, said, all),
        countsAt: ALWAYS,
      },
    ];
  });
}

/** The head's board: the five hottest by name, or how many there are. */
function headBoards(office: DrawnOffice): ReadonlyArray<DueSign> {
  const { input, viewId } = office;
  const isHall = viewId === "mission-control";
  const shown = input.agents.filter((one) => input.visibleAgentIds.has(one.id));
  const hosts = new Set(shown.map((one) => (isHall ? null : one.hostId)));
  return [...hosts].map((hostId) => {
    const roster = shown
      .filter((one) => isHall || one.hostId === hostId)
      .map((one) => one.id)
      .sort((left, right) => compareHeat(left, right, input.statusById));
    const names = roster.slice(0, 5).map((agentId) => nameOf(office, agentId));
    return {
      name: `the head's board of ${roster.length} on ${hostId}`,
      isIt: (sign) =>
        sign.kind === "hq-board" && (isHall || sign.hostId === hostId),
      isRight: (said) =>
        countsAll(office, said, roster) ||
        said === names.join(" · ") ||
        said === names.map((name) => name.split(" ")[0]).join(" · "),
      countsAt: ALWAYS,
    };
  });
}

/** Mission control: a plate over each lead's consoles, which only names them. */
function consolePlates({ input, layout }: DrawnOffice): ReadonlyArray<DueSign> {
  return [...layout.desks.values()].flatMap((desk) => {
    const { agentId, chairTile, kind } = desk;
    const member = input.partition.members.get(agentId);
    const isLead = member?.shown === true && member.teamId === agentId;
    if (kind !== "console" || !isLead) return [];
    return [
      {
        name: `the plate of ${agentId}`,
        isIt: (sign: OfficeSign) =>
          sign.kind === "plate" &&
          sign.ownerAgentId === agentId &&
          sign.tile.row === chairTile.row &&
          sign.tile.col <= chairTile.col &&
          chairTile.col < sign.tile.col + sign.widthTiles,
        isRight: NEVER,
        countsAt: NEVER,
      },
    ];
  });
}

/**
 * Campus and City: a room's own sign, and a plate at the first desk of every
 * other group in it. Campus counts the solos of a cabin, and says so close up.
 */
function cabinPlates(office: DrawnOffice): ReadonlyArray<DueSign> {
  const isCampus = office.viewId === "campus";
  return roomsHere(office).flatMap((room) =>
    room.groups.flatMap((group) => {
      if (group === null && !isCampus) return [];
      const own = room.desks.filter((desk) => desk.group === group);
      const tile = group === room.title ? room.signTile : own[0].seat.chairTile;
      if (tile === null) return [];
      return [
        {
          name: `the plate of ${group ?? "the solos"} in ${room.roomId}`,
          isIt: (sign: OfficeSign) =>
            hangsAt(sign, { ...tile, kind: "plate", group, widthTiles: 2 }),
          isRight: (said: string) => group === null && said === `${own.length}`,
          countsAt: (zoom: number) =>
            group === null && officeLodForZoom(zoom) === 2,
        },
      ];
    }),
  );
}

function dueSigns(office: DrawnOffice): ReadonlyArray<DueSign> {
  switch (office.viewId) {
    case "building":
    case "towers":
      return [...headBoards(office), ...obliqueSigns(office)];
    case "mission-control":
      return [...headBoards(office), ...consolePlates(office)];
    case "campus":
    case "city":
      return cabinPlates(office);
    // Its signs name one person each, and have no number.
    case "floor":
      return [];
  }
}

const OF_WHO_IS_WHERE: ReadonlySet<OfficeSignKind> = new Set([
  "board",
  "plate",
  "hq-board",
]);

/** Every sign that is due hangs once, at its place, and no other one hangs. */
function misplaced(
  { input, layout }: DrawnOffice,
  due: ReadonlyArray<DueSign>,
): ReadonlyArray<string> {
  const hung = layout.signs.filter(
    ({ kind, ownerAgentId }) =>
      OF_WHO_IS_WHERE.has(kind) &&
      (ownerAgentId === null || input.visibleAgentIds.has(ownerAgentId)),
  );
  return [
    ...due.flatMap(({ isIt, name }) => {
      const count = hung.filter(isIt).length;
      return count === 1 ? [] : [`${name} hangs ${count} times`];
    }),
    ...hung
      .filter((sign) => !due.some((one) => one.isIt(sign)))
      .map(
        ({ kind, ownerAgentId, tile }) =>
          `a ${kind} of ${ownerAgentId} at ${tile.col},${tile.row} is not due`,
      ),
  ];
}

/**
 * How far under the top of its tile the letters of a sign stand, in the office's
 * own pixels: a board's on the wall, and a plate's in the lower half of the tile.
 */
function lettersUnder(kind: OfficeSignKind): number {
  return kind === "plate" ? 19 : 11;
}

/** The backing of one line of a sign, on the screen. */
const SIGN_LINE_PX = OFFICE_SIGN_FONT_PX + OFFICE_SIGN_PADDING_Y * 2;

/**
 * Whether the canvas has the text of a sign over the tiles the sign hangs on. The
 * head's board and Campus's count of the solos may stand one line higher, out of the
 * way of the others.
 */
function isWritten(
  office: DrawnOffice,
  zoom: number,
): (entry: OfficeSignToDraw) => boolean {
  const { layout, viewId } = office;
  const projector = OFFICE_VIEWS[viewId].painter.projector(layout);
  const left = [...signsWrittenAt(office, zoom)];
  const givesWay = ({ kind, ownerAgentId }: OfficeSign): boolean =>
    kind === "hq-board" || (viewId === "campus" && ownerAgentId === null);
  return ({ shiftLeftPx, sign, text }) => {
    const corner = projector.project(sign.tile.col, sign.tile.row);
    const middle = (sign.widthTiles * OFFICE_TILE) / 2;
    const x = (corner.x + middle) * zoom - shiftLeftPx;
    const y = (corner.y + lettersUnder(sign.kind)) * zoom;
    const lines = givesWay(sign) ? [y, y - SIGN_LINE_PX] : [y];
    const index = left.findIndex(
      (one) =>
        one.text === text.toUpperCase() &&
        Math.abs(one.x - x) < 0.5 &&
        lines.some((line) => Math.abs(one.y - line) < 0.5),
    );
    if (index < 0) return false;
    left.splice(index, 1);
    return true;
  };
}

/** What one sign has wrong at one zoom. */
function misread(
  office: DrawnOffice,
  due: DueSign,
  entry: OfficeSignToDraw | undefined,
  zoom: number,
): string | null {
  const owesCount = due.countsAt(zoom);
  const said = entry === undefined ? null : countOn(office, entry, owesCount);
  if (said === null) return owesCount ? `${due.name} has no number` : null;
  return due.isRight(said) ? null : `${due.name} reads ${said}`;
}

/**
 * What is wrong with the signs of who is where: one that is missing or not due,
 * a number that is missing or wrong at a zoom that letters it, and one that the
 * canvas leaves out for want of room.
 */
export function signFaults(office: DrawnOffice): ReadonlyArray<string> {
  const due = dueSigns(office);
  const faults = LETTERED_ZOOMS.flatMap((zoom) => {
    const { signs } = lettersAt(office, zoom);
    const isDrawn = isWritten(office, zoom);
    return due.flatMap((one) => {
      const entry = signs.find(({ sign }) => one.isIt(sign));
      const wrong = misread(office, one, entry, zoom);
      const isLeftOut =
        entry !== undefined &&
        countOn(office, entry, one.countsAt(zoom)) !== null &&
        !isDrawn(entry);
      return [
        ...(wrong === null ? [] : [wrong]),
        ...(isLeftOut ? [`the canvas leaves out ${one.name}`] : []),
      ].map((text) => `at ${zoom.toFixed(2)} ${text}`);
    });
  });
  return [...misplaced(office, due), ...faults];
}
