/**
 * 1. Who is shown, and every text that states a fact about people (a name, a
 * status, a count of a group or of the office) depend only on the picture at the
 * position and the viewport as it is now. Text that belongs to a place follows
 * the place: a kept building, floor or district keeps its name, and a room's
 * plate counts the people shown who sit in that room.
 * 2. Empty desks and reserve labels: their number depends only on the shown
 * people and the viewport as it is now. Nothing ahead of the position and nothing
 * from an earlier viewport changes it.
 * 3. Where a shown person sits may depend on the way there, only so: a person
 * keeps the place they had, unless somebody shown really took it in between;
 * nobody is given a place another shown person or present team holds.
 * 4. Floor and Campus seat everybody anew on an arrival and draw no empty desk.
 * 5. The shell (size, beds, chairs, a capacity on a sign) only grows. One
 * exception, once per opened office: at the first settle, when the history is
 * whole for the first time, the office is laid out anew with the draft as its
 * minimum. It keeps every computer the draft had and is never narrower and never
 * has fewer desks, beds, chairs or civic seats; only its height (City: its
 * depth) may come down.
 */
import { describe, expect, it } from "vitest";
import {
  agent,
  HQ,
  here,
  idsOf,
  inputAt,
  layoutOf,
  sceneDrawing,
  seatIdIn,
  solos,
  teamOf,
  type Position,
} from "@/lib/comm-graph/office/__tests__/office-scene-fixtures";
import type { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import {
  officeSignsToDraw,
  type OfficeSignToDraw,
} from "@/lib/comm-graph/office/office-signs";
import type {
  OfficeAgentInput,
  OfficeLayout,
  OfficeSceneInput,
  OfficeSeat,
  OfficeSize,
} from "@/lib/comm-graph/office/office-types";
import { frozenOf } from "@/lib/comm-graph/office/views/mission-control/mission-control-plan";
import {
  OFFICE_VIEWS,
  type OfficeDeskState,
  type OfficeView,
} from "@/lib/comm-graph/office/views/office-view";

const GROWING_VIEWS = [
  "building",
  "towers",
  "mission-control",
  "city",
] as const;
type GrowingView = (typeof GROWING_VIEWS)[number];

const USUAL: OfficeSize = { width: 1400, height: 820 };
const WIDE: OfficeSize = { width: 1600, height: 350 };
const TALL: OfficeSize = { width: 500, height: 900 };
// Of the sweeps' sizes, `LOW` differs from `USUAL` in its height alone and from
// `NARROW` in its width alone, and each of those changes how many desks stand
// empty.
const LOW: OfficeSize = { width: 1400, height: 350 };
const NARROW: OfficeSize = { width: 500, height: 350 };
const SIZES: ReadonlyArray<OfficeSize> = [USUAL, LOW, NARROW];

const THREE = teamOf("a", 3, 20);
const FOUR = teamOf("b", 4, 30);
const SIX = teamOf("d", 6, 40);
const LARGE = teamOf("big", 20, 60);
const LONERS = solos("s", 9, 100);

/** In the order they are reached; the last one is live. */
const POSITIONS: ReadonlyArray<Position> = [
  {
    agents: [HQ, ...THREE, ...FOUR, ...LONERS.slice(0, 8)],
    ahead: LONERS.slice(8),
    quiet: [],
  },
  here(HQ, ...LONERS.slice(0, 3), ...SIX),
  here(HQ, ...LARGE, ...LONERS.slice(0, 2)),
  here(HQ, ...THREE, ...FOUR, ...LONERS),
  {
    agents: [HQ, ...THREE, ...FOUR, ...LONERS.slice(0, 3)],
    ahead: [],
    quiet: FOUR,
  },
  {
    agents: [HQ, ...THREE, ...SIX.slice(0, 4), ...LONERS.slice(0, 6)],
    ahead: SIX.slice(4),
    quiet: [],
  },
];
const INDEXES = POSITIONS.map((_position, index) => index);

/** What these cases ask of a scene that was drawn. */
interface Office {
  readonly scene: OfficeScene;
  readonly states: () => ReadonlyMap<string, OfficeDeskState>;
  readonly drawnSeats: () => ReadonlyMap<string, string | null>;
  readonly lettered: () => ReadonlyArray<string>;
  readonly emptyDesks: () => ReadonlyArray<OfficeSeat>;
}

function inputFor(at: number, size: OfficeSize): OfficeSceneInput {
  const isLive = at === POSITIONS.length - 1;
  return {
    ...inputAt(POSITIONS[at], isLive ? null : (at + 1) * 1000),
    viewport: size,
  };
}

function openedAt(view: OfficeView, at: number, size: OfficeSize): Office {
  const office = sceneDrawing(view);
  office.scene.sync(inputFor(at, size));
  return office;
}

function sizeName({ width, height }: OfficeSize): string {
  return `${width}x${height}`;
}

/** What is drawn, from one reading of the frame. */
interface Seen {
  /** Every seat that is drawn with who is at it, and the ones that say reserve. */
  readonly picture: string;
  /** How many desks stand empty and how many say so, building by building. */
  readonly numbers: string;
  /** What each board drawn close up counts: one entry a team, one a bullpen. */
  readonly boards: string;
  readonly plates: string;
  /** Who is drawn. */
  readonly people: string;
}

/** The signs the canvas draws at its closest. */
function signsDrawn(
  office: Office,
  viewId: GrowingView,
  input: OfficeSceneInput,
): ReadonlyArray<OfficeSignToDraw> {
  const layout = layoutOf(office.scene);
  return officeSignsToDraw({
    signs: layout.signs,
    floors: layout.floors,
    visibleAgentIds: input.visibleAgentIds,
    statusById: input.statusById,
    nameById: new Map(input.agents.map((one) => [one.id, one.name])),
    hostNameById: new Map(),
    civicTally: office.scene.civicTally(),
    projector: OFFICE_VIEWS[viewId].painter.projector(layout),
    lod: 2,
    zoom: 2,
    clock: { nowMs: 0, reducedMotion: true },
    measure: (text) => text.length * 7,
  });
}

/** How many each board that is drawn counts. */
function boardsDrawn(
  office: Office,
  viewId: GrowingView,
  input: OfficeSceneInput,
): string {
  const counted = new Map<string, Set<string>>();
  for (const { sign } of signsDrawn(office, viewId, input)) {
    const isBoard =
      sign.kind === "board" ||
      sign.kind === "hq-board" ||
      (sign.kind === "plate" && sign.isBoardToo === true);
    if (!isBoard) continue;
    const of =
      sign.kind === "hq-board"
        ? "hq"
        : (sign.ownerAgentId ?? `solos of ${sign.hostId}`);
    const roster = counted.get(of) ?? new Set<string>();
    for (const agentId of sign.agentIds) {
      if (input.visibleAgentIds.has(agentId)) roster.add(agentId);
    }
    counted.set(of, roster);
  }
  return [...counted]
    .map(([of, roster]) => `${of}:${roster.size}`)
    .sort()
    .join(" ");
}

function seen(
  office: Office,
  viewId: GrowingView,
  input: OfficeSceneInput,
): Seen {
  const drawn = [...office.states()].sort(([one], [other]) =>
    one.localeCompare(other),
  );
  const { seats, signs } = layoutOf(office.scene);
  const counts = new Map<string, readonly [number, number]>();
  for (const [seatId, state] of drawn) {
    const seat = seats.get(seatId);
    if (state.agentId !== null || seat?.civicRoomId !== null) continue;
    // Mission control is one hall, whoever's computer a console is marked for.
    const building = viewId === "mission-control" ? "hall" : `${seat.hostId}`;
    const [empty, said] = counts.get(building) ?? [0, 0];
    const says = state.saysReserve === true ? 1 : 0;
    counts.set(building, [empty + 1, said + says]);
  }
  return {
    boards: boardsDrawn(office, viewId, input),
    picture: JSON.stringify(
      drawn.map(([seatId, state]) => [
        seatId,
        state.agentId,
        state.saysReserve === true,
      ]),
    ),
    numbers: [...counts]
      .sort()
      .map(([building, [empty, said]]) => `${building}:${empty}+${said}`)
      .join(" "),
    plates: signs
      .flatMap((sign) => (sign.kind === "plate" ? [sign.text] : []))
      .sort()
      .join("|"),
    people: drawn
      .flatMap(([, state]) => (state.agentId === null ? [] : [state.agentId]))
      .sort()
      .join(),
  };
}

/** `seen` of an office opened at a position, each one opened once. */
function openedSeen(
  viewId: GrowingView,
): (at: number, size: OfficeSize) => Seen {
  const known = new Map<string, Seen>();
  return (at, size) => {
    const key = `${at} ${sizeName(size)}`;
    const found =
      known.get(key) ??
      seen(
        openedAt(OFFICE_VIEWS[viewId], at, size),
        viewId,
        inputFor(at, size),
      );
    known.set(key, found);
    return found;
  };
}

function differs(
  wrong: string[],
  trip: string,
  got: string,
  wanted: string,
): void {
  if (got !== wanted) wrong.push(`${trip}: ${got}, wanted ${wanted}`);
}

/** Who has which seat, of the people the office has a place for. */
function seatsNow(office: Office): ReadonlyMap<string, string> {
  return new Map(
    [...layoutOf(office.scene).desks.values()].map((desk) => [
      desk.agentId,
      desk.seatId,
    ]),
  );
}

/** Whoever has another seat than in `before`. */
function movedSince(
  before: ReadonlyMap<string, string>,
  office: Office,
  trip: string,
): ReadonlyArray<string> {
  return [...seatsNow(office)]
    .filter(([agentId, seatId]) => before.get(agentId) !== seatId)
    .map(([agentId]) => `${trip}: ${agentId} moved`);
}

describe.each(GROWING_VIEWS)("%s view: the rules", (viewId) => {
  const view = OFFICE_VIEWS[viewId];
  const wanted = openedSeen(viewId);
  const trips = INDEXES.flatMap((at) =>
    INDEXES.filter((other) => other !== at).map((other) => ({
      at,
      other,
      size: SIZES[(at + other) % SIZES.length],
    })),
  );

  // Each trip starts opened at one position, so its first step is one reached
  // from elsewhere and its second one gone back to.
  it("draws what an office opened at a position draws, reached from elsewhere or gone back to", () => {
    const wrong: string[] = [];
    for (const { at, other, size } of trips) {
      const office = openedAt(view, at, size);
      office.scene.sync(inputFor(other, size));
      const reached = seen(office, viewId, inputFor(other, size));
      const trip = `${at}-${other} at ${sizeName(size)}`;
      differs(wrong, trip, reached.numbers, wanted(other, size).numbers);
      differs(
        wrong,
        `${trip}, boards`,
        reached.boards,
        wanted(other, size).boards,
      );
      office.scene.sync(inputFor(at, size));

      const back = seen(office, viewId, inputFor(at, size));
      differs(wrong, `${trip}-${at}`, back.picture, wanted(at, size).picture);
      differs(
        wrong,
        `${trip}-${at}, boards`,
        back.boards,
        wanted(at, size).boards,
      );
    }

    expect(wrong).toEqual([]);
  });

  it("counts for the window as it is after a resize, and moves nobody", () => {
    const wrong: string[] = [];
    for (const at of INDEXES) {
      for (const from of SIZES) {
        for (const to of SIZES.filter((size) => size !== from)) {
          const trip = `${at}, ${sizeName(from)} to ${sizeName(to)}`;
          // One input, so that nothing but the window's size changes.
          const input = inputFor(at, from);
          const office = sceneDrawing(view);
          office.scene.sync(input);
          const seats = seatsNow(office);
          const shell = [...layoutOf(office.scene).seats.keys()];

          office.scene.sync({ ...input, viewport: to });

          const got = seen(office, viewId, { ...input, viewport: to });
          differs(wrong, trip, got.numbers, wanted(at, to).numbers);
          differs(wrong, `${trip}, boards`, got.boards, wanted(at, to).boards);
          const after = layoutOf(office.scene).seats;
          const lost = shell.filter((id) => !after.has(id));
          if (lost.length > 0) wrong.push(`${trip}: lost ${lost.join()}`);
          wrong.push(...movedSince(seats, office, trip));
        }
      }
    }

    expect(wrong).toEqual([]);
  });

  it("says nothing of people who are still to come", () => {
    const wrong: string[] = [];
    for (const at of INDEXES) {
      const position: Position = { ...POSITIONS[at], ahead: [] };
      const size = SIZES[at % SIZES.length];
      const without = sceneDrawing(view);
      without.scene.sync({ ...inputAt(position, 1000), viewport: size });
      const drawn = (office: Office, input: OfficeSceneInput): string => {
        const { picture, plates, boards } = seen(office, viewId, input);
        return [picture, plates, boards].join();
      };
      for (const [who, ahead] of aheadOf(position)) {
        const input = {
          ...inputAt({ ...position, ahead }, 1000),
          viewport: size,
        };
        const opened = sceneDrawing(view);
        opened.scene.sync(input);
        differs(
          wrong,
          `${at}: ${who}, opened so`,
          drawn(opened, input),
          drawn(without, input),
        );
        const open = sceneDrawing(view);
        open.scene.sync({ ...inputAt(position, 1000), viewport: size });
        open.scene.sync(input);
        differs(
          wrong,
          `${at}: ${who}, arriving`,
          drawn(open, input),
          drawn(without, input),
        );
      }
    }

    expect(wrong).toEqual([]);
  });

  it("holds the rules along longer trips with a resize on the way", () => {
    const random = seeded(8192);
    const below = (count: number) => Math.floor(random() * count);
    const wrong: string[] = [];
    for (let trip = 0; trip < 12; trip += 1) {
      const steps = Array.from({ length: 3 + below(3) }, () =>
        below(POSITIONS.length),
      );
      const sizes = tripSizes(steps.length, below);
      wrong.push(...wrongOnTheWay(viewId, wanted, steps, sizes));
    }

    expect(wrong).toEqual([]);
  });
});

/** People to have ahead of `position`, a kind of them at a time. */
function aheadOf(
  position: Position,
): ReadonlyArray<readonly [string, ReadonlyArray<OfficeAgentInput>]> {
  const lead = position.agents.find((one) =>
    position.agents.some((other) => other.parentId === one.id && one !== HQ),
  );
  const joiner =
    lead === undefined ? [] : [agent(`${lead.id}-new`, lead.id, 400)];
  return [
    ["a solo", solos("n", 1, 500)],
    ["several solos", solos("n", 6, 500)],
    ["a new member of a team", joiner],
    ["a new team", teamOf("new", 5, 600)],
  ];
}

/** A small generator of the same numbers every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** One size for each step: the window is resized once on the way. */
function tripSizes(
  length: number,
  below: (count: number) => number,
): ReadonlyArray<OfficeSize> {
  const from = SIZES[below(SIZES.length)];
  const to = SIZES[below(SIZES.length)];
  const at = 1 + below(length - 1);
  return Array.from({ length }, (_unused, step) => (step < at ? from : to));
}

/** The last place each agent was shown at, by kind, and who was last at each. */
interface Places {
  readonly of: Map<string, string>;
  readonly lastAt: Map<string, string>;
}

interface Sitter {
  readonly seat: OfficeSeat;
  readonly agentId: string;
}

/** The team each agent is in at `position`, or `null`. */
function teamsIn(position: Position): (agentId: string) => string | null {
  const { partition } = inputAt(position, null);
  return (agentId) => partition.teamOf(agentId)?.teamId ?? null;
}

/** Whether a seat is in another team's room, or kept free for another team. */
function isHeld(
  layout: OfficeLayout,
  seatId: string,
  own: {
    readonly team: string | null;
    readonly teamOf: (agentId: string) => string | null;
  },
  sitters: ReadonlyArray<Sitter>,
): boolean {
  const isOthers = (team: string | null): boolean =>
    team !== null && team !== own.team;
  const roomId = layout.seats.get(seatId)?.roomId ?? null;
  const inRoom =
    roomId !== null &&
    sitters.some(
      ({ agentId, seat }) =>
        seat.roomId === roomId && isOthers(own.teamOf(agentId)),
    );
  const keptFree =
    layout.view === "mission-control" &&
    (frozenOf(layout)?.teamReserveSeatIds.some(
      (entry) =>
        entry.seatId === seatId &&
        isOthers(entry.teamId) &&
        sitters.some(({ agentId }) => own.teamOf(agentId) === entry.teamId),
    ) ??
      false);
  return inRoom || keptFree;
}

/**
 * Whoever had a place that nobody shown has been at since and is now seated
 * elsewhere, though no other team that is here holds it; and notes where
 * everybody is.
 */
function movedWithoutCause(
  office: Office,
  position: Position,
  places: Places,
): ReadonlyArray<string> {
  const layout = layoutOf(office.scene);
  const shown = new Set(idsOf(position.agents));
  const drawn: ReadonlyArray<Sitter> = [...office.drawnSeats()].flatMap(
    ([seatId, agentId]) => {
      const seat = layout.seats.get(seatId);
      return agentId !== null && seat !== undefined ? [{ seat, agentId }] : [];
    },
  );
  const teams = teamsIn(position);
  const moved: string[] = [];
  for (const { seat, agentId } of drawn) {
    if (seat.manager || seat.civicRoomId !== null) continue;
    const before = places.of.get(`${seat.kind}/${agentId}`);
    if (
      before === undefined ||
      before === seat.seatId ||
      places.lastAt.get(before) !== agentId ||
      isHeld(layout, before, { team: teams(agentId), teamOf: teams }, drawn)
    ) {
      continue;
    }
    moved.push(`${agentId} left ${before} for ${seat.seatId}`);
  }
  for (const { seat, agentId } of drawn) {
    if (!shown.has(agentId) || seat.manager) continue;
    places.of.set(`${seat.kind}/${agentId}`, seat.seatId);
    places.lastAt.set(seat.seatId, agentId);
  }
  return moved;
}

/** Whether the rules are broken at any step of a trip, or at the end of it. */
function wrongOnTheWay(
  viewId: GrowingView,
  wanted: (at: number, size: OfficeSize) => Seen,
  steps: ReadonlyArray<number>,
  sizes: ReadonlyArray<OfficeSize>,
): ReadonlyArray<string> {
  const view = OFFICE_VIEWS[viewId];
  const office = sceneDrawing(view);
  const places: Places = { of: new Map(), lastAt: new Map() };
  const wrong: string[] = [];
  const name = `${steps.join("-")} at ${sizes.map(sizeName).join()}`;
  let shell: ReadonlyArray<string> = [];
  for (const [step, at] of steps.entries()) {
    office.scene.sync(inputFor(at, sizes[step]));
    const trip = `${name}, step ${step}`;
    const { seats } = layoutOf(office.scene);
    if (shell.some((id) => !seats.has(id))) wrong.push(`${trip}: lost seats`);
    shell = [...seats.keys()];
    const drawn = new Set(office.drawnSeats().values());
    const missing = idsOf(POSITIONS[at].agents).filter((id) => !drawn.has(id));
    if (missing.length > 0) {
      wrong.push(`${trip}: not drawn ${missing.join()}`);
    }
    for (const moved of movedWithoutCause(office, POSITIONS[at], places)) {
      wrong.push(`${trip}: ${moved}`);
    }
  }
  const last = steps.length - 1;
  const opened = wanted(steps[last], sizes[last]);
  const got = seen(office, viewId, inputFor(steps[last], sizes[last]));
  differs(wrong, name, got.numbers, opened.numbers);
  differs(wrong, `${name}, boards`, got.boards, opened.boards);
  differs(wrong, `${name}, people`, got.people, opened.people);
  return wrong;
}

describe.each(["floor", "campus"] as const)("%s view: the rules", (viewId) => {
  it("draws no empty desk at any position, however it was reached", () => {
    const office = sceneDrawing(OFFICE_VIEWS[viewId]);
    const found = [...INDEXES, 0, 2].flatMap((at, step) => {
      office.scene.sync(inputFor(at, SIZES[step % SIZES.length]));
      return office.emptyDesks().map((seat) => `${at}: ${seat.seatId}`);
    });

    expect(found).toEqual([]);
  });

  it("plans once for an office that opens with people still to come", () => {
    const view = OFFICE_VIEWS[viewId];
    let plans = 0;
    const office = sceneDrawing({
      ...view,
      plan: (input) => {
        plans += 1;
        return view.plan(input);
      },
    });

    office.scene.sync(inputFor(0, USUAL));

    expect(plans).toBe(1);
  });
});

/** An office of these people, live, in a window of this size. */
function inputOfPeople(
  agents: ReadonlyArray<OfficeAgentInput>,
  size: OfficeSize,
): OfficeSceneInput {
  return { ...inputAt(here(...agents), null), viewport: size };
}

/** A scene of `view` that has been given each of these in turn, live. */
function through(
  view: OfficeView,
  steps: ReadonlyArray<ReadonlyArray<OfficeAgentInput>>,
): Office {
  const office = sceneDrawing(view);
  for (const agents of steps) {
    office.scene.sync(inputOfPeople(agents, USUAL));
  }
  return office;
}

/** How many desks stand empty, and how many of them say so. */
function emptyAndSaid(office: Office): readonly [number, number] {
  return [office.emptyDesks().length, office.lettered().length];
}

describe.each(["building", "towers"] as const)(
  "%s view: the number of empty desks and words",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];
    const crowd = [HQ, ...solos("c", 40, 100)];

    it.each([
      { from: WIDE, to: TALL },
      { from: TALL, to: WIDE },
    ])("is that of the window as it is, resized from $from.width", (step) => {
      const { from, to } = step;
      const office = sceneDrawing(view);
      office.scene.sync(inputOfPeople(crowd, from));
      office.scene.sync(inputOfPeople(crowd, to));
      const opened = sceneDrawing(view);
      opened.scene.sync(inputOfPeople(crowd, to));

      expect(emptyAndSaid(office)).toEqual(emptyAndSaid(opened));
      if (viewId === "building" && to === TALL) {
        expect(emptyAndSaid(office)).toEqual([22, 3]);
      }
    });

    it("is not changed by a message ahead, in an office with room to spare", () => {
      const loners = solos("c", 20, 100);
      const nine: Position = here(HQ, ...loners.slice(0, 9));
      const tenth: Position = { ...nine, ahead: loners.slice(9, 10) };
      const [without, withIt] = [nine, tenth].map((position) => {
        const office = sceneDrawing(view);
        office.scene.sync(inputAt(here(HQ, ...loners), 1000));
        office.scene.sync(inputAt(position, 2000));
        return office;
      });

      const input = inputAt(tenth, 2000);
      expect(seen(withIt, viewId, input).picture).toBe(
        seen(without, viewId, input).picture,
      );
      if (viewId === "building") {
        expect(emptyAndSaid(withIt)).toEqual([17, 2]);
      }
    });
  },
);

describe("Building view: who has which desk", () => {
  const view = OFFICE_VIEWS.building;

  it("has as many to spare for six as an office opened for them, with one plan and nobody moved", () => {
    const loners = solos("c", 6, 100);
    let plans = 0;
    const office = sceneDrawing({
      ...view,
      plan: (input) => {
        plans += 1;
        return view.plan(input);
      },
    });
    office.scene.sync(inputAt(here(HQ, ...loners.slice(0, 1)), null));
    const before = seatsNow(office);
    plans = 0;

    office.scene.sync(inputAt(here(HQ, ...loners), null));
    const opened = sceneDrawing(view);
    opened.scene.sync(inputAt(here(HQ, ...loners), null));

    expect(office.emptyDesks()).toHaveLength(20);
    expect(opened.emptyDesks()).toHaveLength(20);
    expect(plans).toBe(1);
    for (const [agentId, seatId] of before) {
      expect(seatsNow(office).get(agentId)).toBe(seatId);
    }
  });

  it("gives a desk back to the one before a sleeper who had it since", () => {
    const [w, x, y] = solos("c", 3, 100);
    const office = through(view, [[HQ, w, x]]);
    const desk = seatIdIn(layoutOf(office.scene), x.id);
    office.scene.sync(inputOfPeople([HQ, w, y], USUAL));
    expect(office.drawnSeats().get(desk)).toBe(y.id);

    office.scene.sync(inputAt({ ...here(HQ, x, y), quiet: [y] }, null));

    expect(office.drawnSeats().get(desk)).toBe(x.id);
  });

  it("asks for no plan when the people it was opened with ahead arrive", () => {
    const loners = solos("c", 40, 100);
    let plans = 0;
    const office = sceneDrawing({
      ...view,
      plan: (input) => {
        plans += 1;
        return view.plan(input);
      },
    });
    office.scene.sync(
      inputAt(
        {
          agents: [HQ, ...loners.slice(0, 2)],
          ahead: loners.slice(2),
          quiet: [],
        },
        1000,
      ),
    );
    plans = 0;

    office.scene.sync(inputAt(here(HQ, ...loners), 2000));

    expect(plans).toBe(0);
  });

  it("counts the desk a sleeper wakes at among the ones to spare, as they wake", () => {
    const loners = solos("c", 30, 100);
    const sleeper = agent("x", "hq", 200);
    const few = [HQ, ...loners.slice(0, 2), sleeper];
    const office = through(view, [[HQ, ...loners, sleeper]]);
    const desk = seatIdIn(layoutOf(office.scene), "x");
    const asleep: Position = { ...here(...few), quiet: [sleeper] };
    office.scene.sync(inputAt(asleep, null));
    const before = office.emptyDesks().length;
    // Their own desk is not one of those, and they are not at it.
    expect(office.drawnSeats().has(desk)).toBe(false);

    office.scene.sync({
      ...inputAt(asleep, null),
      statusById: new Map([["x", "working"]]),
    });

    expect(office.drawnSeats().get(desk)).toBe("x");
    expect(office.emptyDesks()).toHaveLength(before - 1);

    office.scene.sync(inputAt(asleep, null));

    expect(office.emptyDesks()).toHaveLength(before);
  });

  it("keeps the desk of a sleeper who starts working as somebody new arrives", () => {
    const sleeper = agent("x", "hq", 100);
    const newcomer = agent("y", "hq", 101);
    const awake = here(HQ, sleeper);
    const office = sceneDrawing(view);
    office.scene.sync(inputAt(awake, null));
    const desk = seatIdIn(layoutOf(office.scene), "x");
    office.scene.sync(inputAt({ ...awake, quiet: [sleeper] }, null));
    expect(office.drawnSeats().get(desk)).not.toBe("x");

    office.scene.sync({
      ...inputAt({ ...here(HQ, sleeper, newcomer), quiet: [sleeper] }, null),
      statusById: new Map([["x", "working"]]),
    });

    const drawn = office.drawnSeats();
    expect(drawn.get(desk)).toBe("x");
    expect([...drawn.values()]).toContain("y");
  });
});

describe("Building view: the camera and people still to come", () => {
  const view = OFFICE_VIEWS.building;
  const loners = solos("c", 60, 100);
  const few: Position = {
    agents: [HQ, ...loners.slice(0, 2)],
    ahead: loners.slice(2),
    quiet: [],
  };

  it("reports no shift for an office that opens taller for them", () => {
    const office = sceneDrawing(view);

    office.scene.sync(inputAt(few, 1000));

    const alone = sceneDrawing(view);
    alone.scene.sync(inputAt({ ...few, ahead: [] }, 1000));
    expect(layoutOf(office.scene).rows).toBeGreaterThan(
      layoutOf(alone.scene).rows,
    );
    expect(office.scene.takeShift()).toBeNull();
  });

  it("reports the shift of an open office that grows for them", () => {
    const office = sceneDrawing(view);
    office.scene.sync(inputAt({ ...few, ahead: [] }, 1000));
    const { rows } = layoutOf(office.scene);
    office.scene.takeShift();

    office.scene.sync(inputAt(few, 1000));

    expect(layoutOf(office.scene).rows).toBeGreaterThan(rows);
    expect(office.scene.takeShift()).not.toBeNull();
  });
});

describe.each(GROWING_VIEWS)(
  "%s view: a place somebody else used",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];
    const first = agent("x", "hq", 100);
    const second = agent("y", "hq", 101);
    /** The second is given the desk the first one left. */
    function deskGiven(office: Office): string {
      office.scene.sync(inputOfPeople([HQ], USUAL));
      office.scene.sync(inputOfPeople([HQ, first], USUAL));
      const desk = seatIdIn(layoutOf(office.scene), "x");
      office.scene.sync(inputOfPeople([HQ, second], USUAL));
      expect(office.drawnSeats().get(desk)).toBe("y");
      return desk;
    }

    it("is its first holder's again once the other has gone", () => {
      const office = sceneDrawing(view);
      const desk = deskGiven(office);

      office.scene.sync(inputOfPeople([HQ, first], USUAL));

      expect(office.drawnSeats().get(desk)).toBe("x");
    });

    it("is given back to somebody hidden while the other was given it", () => {
      const w = agent("w", "hq", 99);
      const office = sceneDrawing(view);
      office.scene.sync(inputAt(here(HQ, w, first), null));
      const desk = seatIdIn(layoutOf(office.scene), "x");
      office.scene.sync(
        inputAt({ agents: [HQ, w, second], ahead: [first], quiet: [] }, 2000),
      );

      office.scene.sync(
        inputAt({ agents: [HQ, w, first], ahead: [second], quiet: [] }, 1000),
      );

      expect(office.drawnSeats().get(desk)).toBe("x");
    });

    it("stays the other's while they are still here", () => {
      const office = sceneDrawing(view);
      const desk = deskGiven(office);

      office.scene.sync(inputOfPeople([HQ, first, second], USUAL));

      expect(office.drawnSeats().get(desk)).toBe("y");
      expect([...office.drawnSeats().values()]).toContain("x");
    });
  },
);

describe.each(GROWING_VIEWS)(
  "%s view: a place kept for somebody still to come",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];
    const [a, b, s, t, u, v] = solos("c", 6, 100);

    /** An office taken through these positions, one after another. */
    function walked(positions: ReadonlyArray<Position>): Office {
      const office = sceneDrawing(view);
      for (const [step, position] of positions.entries()) {
        office.scene.sync(inputAt(position, (step + 1) * 1000));
      }
      return office;
    }

    function deskOfEach(
      office: Office,
      agents: ReadonlyArray<OfficeAgentInput>,
    ): ReadonlyArray<string> {
      return agents.map((one) => seatIdIn(layoutOf(office.scene), one.id));
    }

    it("is theirs again when whoever was given it has gone back to their own", () => {
      // `b` sits down first though `a` is the older, so that seating the two
      // afresh in order of age would swap their desks.
      const before = [
        here(HQ, s, t),
        here(HQ, u, v),
        here(HQ, u, v, b),
        here(HQ, u, v, a, b),
      ];
      const kept = deskOfEach(walked(before), [a, b]);
      const office = walked([
        ...before,
        { agents: [HQ, u, v], ahead: [s, t], quiet: [] },
        { agents: [HQ, s, t], ahead: [a, b], quiet: [] },
        here(HQ, s, t, a, b),
      ]);

      expect(deskOfEach(office, [a, b])).toEqual(kept);
    });

    it("stays with whoever is first shown at it", () => {
      // Arriving in an open office, `a` takes the first desk that is free.
      const before = [here(HQ), here(HQ, a)];
      const desk = deskOfEach(walked(before), [a]);
      const office = walked([
        ...before,
        { agents: [HQ], ahead: [s], quiet: [] },
        { agents: [HQ, s], ahead: [a], quiet: [] },
        here(HQ, s, a),
      ]);

      expect(deskOfEach(office, [s])).toEqual(desk);
      expect(deskOfEach(office, [a])).not.toEqual(desk);
    });
  },
);

describe.each(GROWING_VIEWS)("%s view: beds and chairs", (viewId) => {
  const view = OFFICE_VIEWS[viewId];
  const many = [HQ, ...solos("c", 60, 100)];
  const few = [HQ, ...solos("c", 2, 100)];
  const civicIn = (office: Office): number =>
    [...layoutOf(office.scene).seats.values()].filter(
      (seat) => seat.civicRoomId !== null,
    ).length;

  it("are as many after most people have gone as before", () => {
    const office = through(view, [many]);
    const before = civicIn(office);
    expect(before).toBeGreaterThan(civicIn(through(view, [few])));

    office.scene.sync(inputOfPeople(few, USUAL));
    // Somebody new makes a plan.
    office.scene.sync(inputOfPeople([...few, agent("new", "hq", 300)], USUAL));

    expect(civicIn(office)).toBe(before);
  });
});

/** Agents of another computer, under the HQ. */
function elsewhere(count: number): ReadonlyArray<OfficeAgentInput> {
  return solos("far", count, 200).map((one) => ({ ...one, hostId: "second" }));
}

describe("City view: a computer whose people have all gone", () => {
  it("keeps its district, and gives its people their lots back", () => {
    const home = [HQ, ...teamOf("a", 3, 20)];
    const far = elsewhere(4);
    const office = through(OFFICE_VIEWS.city, [[...home, ...far]]);
    const lots = far.map((one) => seatIdIn(layoutOf(office.scene), one.id));

    office.scene.sync(inputOfPeople(home, USUAL));
    // Somebody new makes a plan while they are away.
    office.scene.sync(inputOfPeople([...home, agent("new", "hq", 300)], USUAL));

    const standing = layoutOf(office.scene).seats;
    expect(lots.filter((id) => !standing.has(id))).toEqual([]);

    office.scene.sync(inputOfPeople([...home, ...far], USUAL));

    expect(far.map((one) => seatIdIn(layoutOf(office.scene), one.id))).toEqual(
      lots,
    );
  });
});

describe("Mission control: a hall that its people fill", () => {
  const view = OFFICE_VIEWS["mission-control"];

  it("has as many consoles to spare as one opened for them, with nobody moved", () => {
    // A team that takes every console of the smallest hall.
    const full = [HQ, ...teamOf("t", 12, 100)];
    const office = through(view, [full.slice(0, 3)]);
    const before = seatsNow(office);

    office.scene.sync(inputOfPeople(full, USUAL));

    const opened = through(view, [full]);
    expect(opened.emptyDesks().length).toBeGreaterThan(0);
    expect(office.emptyDesks()).toHaveLength(opened.emptyDesks().length);
    for (const [agentId, seatId] of before) {
      expect(seatsNow(office).get(agentId)).toBe(seatId);
    }
  });
});

describe("Mission control: two computers", () => {
  const view = OFFICE_VIEWS["mission-control"];
  const home = [HQ, ...solos("near", 3, 100)];
  const marksAndSigns = (office: Office): string =>
    JSON.stringify([
      frozenOf(layoutOf(office.scene))?.bandByTile,
      layoutOf(office.scene).signs.map((sign) => [sign.text, sign.tile]),
    ]);

  it("marks the consoles of a computer whose people are shown after it opened", () => {
    const far = elsewhere(3);
    const office = sceneDrawing(view);
    office.scene.sync(inputAt({ agents: home, ahead: far, quiet: [] }, 1000));

    office.scene.sync(inputAt(here(...home, ...far), 2000));

    const marks = frozenOf(layoutOf(office.scene))?.bandByTile ?? {};
    expect(new Set(Object.values(marks)).size).toBeGreaterThan(1);
  });

  it("marks the floor and letters it as an office opened there does", () => {
    const position = [...home, ...elsewhere(1)];
    const office = through(view, [[...home, ...elsewhere(5)], position]);

    const opened = through(view, [position]);
    expect(marksAndSigns(office)).toBe(marksAndSigns(opened));
    // Both computers' consoles are marked, each as its own.
    const marks = frozenOf(layoutOf(opened.scene))?.bandByTile ?? {};
    expect(new Set(Object.values(marks)).size).toBeGreaterThan(1);
  });
});

describe("Mission control: the console a team keeps free", () => {
  const view = OFFICE_VIEWS["mission-control"];
  const teamA = teamOf("a", 3, 20);
  const pair = teamA.slice(0, 2);
  const [third] = teamA.slice(2);
  const teamB = teamOf("b", 2, 40);
  const reserveOf = (office: Office, teamId: string): string | undefined =>
    frozenOf(layoutOf(office.scene))?.teamReserveSeatIds.find(
      (entry) => entry.teamId === teamId,
    )?.seatId;

  it("stays with the team that set it aside while its first owner was away", () => {
    const office = through(view, [
      [HQ, ...pair],
      [HQ, ...teamA],
    ]);
    const console = seatIdIn(layoutOf(office.scene), third.id);
    office.scene.sync(inputOfPeople([HQ, ...teamB], USUAL));
    expect(reserveOf(office, "b")).toBe(console);

    office.scene.sync(inputOfPeople([HQ, ...teamA, ...teamB], USUAL));

    expect(seatIdIn(layoutOf(office.scene), third.id)).not.toBe(console);
    expect(office.drawnSeats().get(console)).toBe(null);
    expect(reserveOf(office, "b")).toBe(console);
  });

  it("is not cleared of who is at it when the team comes back", () => {
    const loners = solos("c", 3, 100);
    const office = through(view, [[HQ, ...pair]]);
    const console = reserveOf(office, "a");
    office.scene.sync(inputOfPeople([HQ, ...loners], USUAL));
    const sitter = [...seatsNow(office)].find(
      ([, seatId]) => seatId === console,
    );

    office.scene.sync(inputOfPeople([HQ, ...pair, ...loners], USUAL));

    expect(sitter).not.toBeUndefined();
    expect(seatsNow(office).get(sitter?.[0] ?? "")).toBe(console);
  });
});

/** Somebody on this computer. */
function onHost(hostId: string, one: OfficeAgentInput): OfficeAgentInput {
  return { ...one, hostId };
}

describe.each(GROWING_VIEWS)(
  "%s view: somebody on another computer",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];
    const heads = [
      onHost("first", HQ),
      onHost("second", agent("other-hq", null, 11)),
    ];
    const x = agent("x", "hq", 100);
    const onFirst = onHost("first", x);
    const onSecond = onHost("second", x);

    /** Whoever is drawn in the building of a computer they are not on. */
    function misplaced(
      office: Office,
      input: OfficeSceneInput,
    ): ReadonlyArray<string> {
      // Mission control is one hall for every computer.
      if (viewId === "mission-control") return [];
      const { seats, floors } = layoutOf(office.scene);
      const hostOf = new Map(input.agents.map((one) => [one.id, one.hostId]));
      return [...office.drawnSeats()].flatMap(([seatId, agentId]) => {
        const floor = floors.at(seats.get(seatId)?.floorIndex ?? floors.length);
        return agentId !== null && floor?.hostId !== hostOf.get(agentId)
          ? [`${agentId} at ${seatId}`]
          : [];
      });
    }

    function expectAsOpened(office: Office, input: OfficeSceneInput): void {
      const opened = sceneDrawing(view);
      opened.scene.sync(input);
      expect(misplaced(office, input)).toEqual([]);
      expect([...office.drawnSeats().values()]).toContain("x");
      expect(seen(office, viewId, input).numbers).toBe(
        seen(opened, viewId, input).numbers,
      );
    }

    it.each([
      { how: "after being gone", gone: [heads] },
      { how: "without ever being gone", gone: [] },
    ])("is seated there $how", ({ gone }) => {
      const moved = inputOfPeople([...heads, onSecond], USUAL);
      const office = through(view, [[...heads, onFirst], ...gone]);

      office.scene.sync(moved);

      expectAsOpened(office, moved);
    });

    it("is seated there, working, after a desk and the quiet stack here", () => {
      const awake = here(...heads, onFirst);
      const office = sceneDrawing(view);
      office.scene.sync(inputAt(awake, null));
      office.scene.sync(inputAt({ ...awake, quiet: [onFirst] }, null));
      const moved: OfficeSceneInput = {
        ...inputAt({ ...here(...heads, onSecond), quiet: [onSecond] }, null),
        statusById: new Map([["x", "working"]]),
      };

      office.scene.sync(moved);

      expectAsOpened(office, moved);
    });

    it("leaves the desk they had borrowed here", () => {
      const working = (one: OfficeAgentInput): OfficeSceneInput => ({
        ...inputAt({ ...here(...heads, one), quiet: [one] }, null),
        statusById: new Map([["x", "working"]]),
      });
      const office = sceneDrawing(view);
      office.scene.sync(working(onFirst));

      office.scene.sync(working(onSecond));

      expectAsOpened(office, working(onSecond));
    });
  },
);

describe("Building view: a desk in the room of a team that is there", () => {
  const view = OFFICE_VIEWS.building;
  const [p, q] = solos("c", 2, 100);
  const team = teamOf("t", 5, 200);
  const stayed = team.filter((one) => one.id !== "t-1");

  it("is not given to somebody else who starts working, who gets another at once", () => {
    const office = sceneDrawing(view);
    const walk: ReadonlyArray<Position> = [
      here(HQ),
      here(HQ, p),
      here(HQ, p, q),
      { agents: [HQ, p, q], ahead: [], quiet: [q] },
      { agents: [HQ, p, q, ...team], ahead: [], quiet: [q] },
    ];
    office.scene.sync(inputAt(walk[0], null));
    office.scene.sync(inputAt(walk[1], null));
    office.scene.sync(inputAt(walk[2], null));
    const former = seatIdIn(layoutOf(office.scene), q.id);
    office.scene.sync(inputAt(walk[3], null));
    office.scene.sync(inputAt(walk[4], null));
    const { roomId } = layoutOf(office.scene).seats.get(
      seatIdIn(layoutOf(office.scene), "t"),
    ) ?? { roomId: null };
    expect(layoutOf(office.scene).seats.get(former)?.roomId).toBe(roomId);
    const left: Position = {
      agents: [HQ, p, q, ...stayed],
      ahead: [],
      quiet: [q],
    };
    office.scene.sync(inputAt(left, null));
    const working: OfficeSceneInput = {
      ...inputAt(left, null),
      statusById: new Map([[q.id, "working"]]),
    };

    office.scene.sync(working);

    const [given] = [...office.drawnSeats()].filter(([, id]) => id === q.id);
    expect(layoutOf(office.scene).seats.get(given[0])?.kind).toBe("desk");
    expect(layoutOf(office.scene).seats.get(given[0])?.roomId).not.toBe(roomId);
    const opened = sceneDrawing(view);
    opened.scene.sync(working);
    expect(office.emptyDesks()).toHaveLength(opened.emptyDesks().length);
  });

  it("is left empty when more start working than there are other desks", () => {
    const whole = teamOf("v", 7, 400);
    const kept = whole.filter((one) => ["v", "v-1", "v-4"].includes(one.id));
    const sleepers = solos("s", 28, 500);
    const working = sleepers.slice(0, 20);
    const atRest: Position = {
      agents: [HQ, ...kept, ...sleepers],
      ahead: [],
      quiet: sleepers,
    };
    const office = sceneDrawing(view);
    office.scene.sync(
      inputAt({ ...here(HQ, ...whole, ...sleepers), quiet: sleepers }, null),
    );
    office.scene.sync(inputAt(atRest, null));

    office.scene.sync({
      ...inputAt(atRest, null),
      statusById: new Map(working.map((one) => [one.id, "working"])),
    });

    const layout = layoutOf(office.scene);
    const teamRoom = layout.seats.get(seatIdIn(layout, "v"))?.roomId;
    const rooms = [...office.drawnSeats()].flatMap(([seatId, agentId]) => {
      const seat = layout.seats.get(seatId);
      return working.some((one) => one.id === agentId) && seat?.kind === "desk"
        ? [seat.roomId]
        : [];
    });
    expect(rooms).toHaveLength(working.length);
    expect(rooms).not.toContain(teamRoom);
  });
});

describe("Building view: somebody working who has no desk", () => {
  const view = OFFICE_VIEWS.building;

  it("is drawn at one on the first sync of the office, however many they are", () => {
    const sleepers = solos("c", 60, 100);
    const input: OfficeSceneInput = {
      ...inputAt({ ...here(HQ, ...sleepers), quiet: sleepers }, null),
      statusById: new Map(sleepers.map((one) => [one.id, "working"])),
    };
    const office = sceneDrawing(view);

    office.scene.sync(input);

    const layout = layoutOf(office.scene);
    const atDesk = [...office.drawnSeats()].flatMap(([seatId, agentId]) =>
      agentId !== null && layout.seats.get(seatId)?.kind === "desk"
        ? [agentId]
        : [],
    );
    expect(atDesk.sort()).toEqual(idsOf([HQ, ...sleepers]).sort());
  });
});

describe("Building view: a borrowed desk and the counter", () => {
  const view = OFFICE_VIEWS.building;

  it("counts the desk among the empty ones once its borrower goes to the counter", () => {
    const loners = solos("c", 4, 100);
    const [sleeper] = loners;
    const position: Position = { ...here(HQ, ...loners), quiet: [sleeper] };
    const withStatus = (status: "working" | "attention"): OfficeSceneInput => ({
      ...inputAt(position, null),
      statusById: new Map([[sleeper.id, status]]),
    });
    const office = sceneDrawing(view);
    office.scene.sync(withStatus("working"));
    const borrowed = [...office.drawnSeats()].find(
      ([, agentId]) => agentId === sleeper.id,
    )?.[0];

    office.scene.sync(withStatus("attention"));

    const opened = sceneDrawing(view);
    opened.scene.sync(withStatus("attention"));
    expect(borrowed).not.toBeUndefined();
    expect(office.drawnSeats().get(borrowed ?? "")).not.toBe(sleeper.id);
    expect(office.emptyDesks()).toHaveLength(opened.emptyDesks().length);
  });
});

describe.each([
  { viewId: "building", oneSolo: "Bullpen 1" },
  { viewId: "towers", oneSolo: "Solos · 1" },
] as const)("$viewId view: boards", ({ viewId, oneSolo }) => {
  const view = OFFICE_VIEWS[viewId];
  const team = teamOf("a", 3, 20);
  const loners = solos("s", 10, 100);

  function boardsOf(agents: ReadonlyArray<OfficeAgentInput>): string {
    const input = inputOfPeople(agents, USUAL);
    return boardsDrawn(through(view, [agents]), viewId, input);
  }

  it("counts a lone solo on no board, and ten of them on their own", () => {
    expect(boardsOf([HQ, ...team, loners[0]])).toBe("a:3 hq:5");
    expect(boardsOf([HQ, ...team, ...loners])).toBe(
      "a:3 hq:14 solos of null:10",
    );
  });

  it("says on the plate of a single desk what its board would say", () => {
    const all = [HQ, ...team, ...loners];

    const drawn = signsDrawn(
      through(view, [all]),
      viewId,
      inputOfPeople(all, USUAL),
    );

    expect(drawn.map(({ text }) => text)).toContain(oneSolo);
  });
});

describe.each(GROWING_VIEWS)("%s view: boards after a trip", (viewId) => {
  const view = OFFICE_VIEWS[viewId];

  it("counts a team and solos whose desks are apart as an office opened there does", () => {
    const [lead, member] = teamOf("a", 2, 20);
    const loners = solos("s", 6, 100);
    const all = [HQ, lead, ...loners, member];
    const office = through(view, [[HQ, lead], [HQ, lead, ...loners], all]);
    const input = inputOfPeople(all, USUAL);

    expect(boardsDrawn(office, viewId, input)).toBe(
      boardsDrawn(through(view, [all]), viewId, input),
    );
  });
});

describe("Building view: a place in what is now a team's room", () => {
  const view = OFFICE_VIEWS.building;
  const [, p] = solos("s", 2, 100);
  const [lead, , , member] = teamOf("u", 4, 300);

  it("is not given back to somebody else who had it before", () => {
    const office = sceneDrawing(view);
    office.scene.sync(inputAt(here(HQ, p, member), null));
    office.scene.sync(inputAt({ ...here(HQ, p, member), quiet: [p] }, null));

    office.scene.sync(inputAt(here(HQ, p, lead, member), null));

    const layout = layoutOf(office.scene);
    const roomOf = (agentId: string): string | null | undefined =>
      layout.seats.get(seatIdIn(layout, agentId))?.roomId;
    expect(roomOf(p.id)).not.toBe(roomOf(member.id));
  });
});

describe("Building view: a desk left by somebody who changes computer", () => {
  const view = OFFICE_VIEWS.building;
  const head = onHost("first", HQ);
  const other = onHost("second", agent("other-hq", null, 11));
  const [p, q, t] = solos("s", 3, 100).map((one) => onHost("first", one));

  it("is for somebody who arrives at the same time", () => {
    const office = through(view, [[head, other, p, q]]);
    const left = seatIdIn(layoutOf(office.scene), q.id);
    const moved = onHost("second", q);

    office.scene.sync({
      ...inputAt({ ...here(head, other, p, moved, t), quiet: [moved] }, null),
      statusById: new Map([[q.id, "working"]]),
    });

    expect(seatIdIn(layoutOf(office.scene), t.id)).toBe(left);
  });
});
