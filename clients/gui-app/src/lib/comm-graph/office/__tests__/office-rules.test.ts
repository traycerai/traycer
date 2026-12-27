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
 * 5. The shell only grows: its size, its capacity for desks, beds, chairs and
 * civic seats, and a capacity on a sign. Capacity is counted per computer (City:
 * per district), whether or not a desk is drawn at the moment. One exception,
 * once per opened office: at the first settle the office is laid out anew with
 * the draft as its minimum. It keeps every computer, is never narrower and never
 * has less capacity; only its height (City: depth) may come down. In Floor and
 * Campus, where rule 4 draws no empty desk, the desks drawn follow the people
 * shown; rule 5 holds their size, beds, chairs and civic seats.
 *
 * On rule 5: Mission control is one hall for all computers: any console is for
 * anybody, so there the capacity is the hall's.
 *
 * `office-drawn-kinds.ts` has every kind of thing that is drawn and which rule
 * holds it, and `office-drawn.test.ts` holds them to it.
 */
import { describe, expect, it } from "vitest";
import {
  lettersAt,
  openOffice,
  type DrawnOffice,
} from "@/lib/comm-graph/office/__tests__/office-drawn";
import { officeMiscounts } from "@/lib/comm-graph/office/__tests__/office-drawn-checks";
import { travel } from "@/lib/comm-graph/office/__tests__/office-drawn-trips";
import {
  INDEXES,
  inputFor,
  POSITIONS,
  seeded,
  SIZES,
  sizeName,
  tripSizes,
  USUAL,
} from "@/lib/comm-graph/office/__tests__/office-positions";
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
import type {
  OfficeAgentInput,
  OfficeLayout,
  OfficeSceneInput,
  OfficeSeat,
  OfficeSize,
  OfficeViewId,
} from "@/lib/comm-graph/office/office-types";
import { frozenOf } from "@/lib/comm-graph/office/views/mission-control/mission-control-plan";
import {
  OFFICE_VIEW_IDS,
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

const WIDE: OfficeSize = { width: 1600, height: 350 };
const TALL: OfficeSize = { width: 500, height: 900 };

/** What these cases ask of a scene that was drawn. */
interface Office {
  readonly scene: OfficeScene;
  readonly states: () => ReadonlyMap<string, OfficeDeskState>;
  readonly drawnSeats: () => ReadonlyMap<string, string | null>;
  readonly lettered: () => ReadonlyArray<string>;
  readonly emptyDesks: () => ReadonlyArray<OfficeSeat>;
}

function openedAt(view: OfficeView, at: number, size: OfficeSize): Office {
  const office = sceneDrawing(view);
  office.scene.sync(inputFor(at, size));
  return office;
}

/** Who is at each seat that is drawn, and which of the empty ones say reserve. */
function seatsDrawn(office: Office): string {
  const drawn = [...office.states()].sort(([one], [other]) =>
    one.localeCompare(other),
  );
  return JSON.stringify(
    drawn.map(([seatId, state]) => [
      seatId,
      state.agentId,
      state.saysReserve === true,
    ]),
  );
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

  it("has everybody back at their seat, and the same desks empty, when gone back to", () => {
    const wrong: string[] = [];
    for (const at of INDEXES) {
      for (const other of INDEXES.filter((index) => index !== at)) {
        const size = SIZES[(at + other) % SIZES.length];
        const office = openedAt(view, at, size);
        const before = seatsDrawn(office);

        office.scene.sync(inputFor(other, size));
        office.scene.sync(inputFor(at, size));

        const trip = `${at}-${other}-${at} at ${sizeName(size)}`;
        differs(wrong, trip, seatsDrawn(office), before);
      }
    }

    expect(wrong).toEqual([]);
  });

  it("moves nobody and takes no seat away when the window is resized", () => {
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
    const drawn = (office: DrawnOffice): string =>
      JSON.stringify([
        [...office.seated].sort(),
        [...office.reserved].sort(),
        lettersAt(office, 2)
          .signs.map(({ text }) => text)
          .sort(),
      ]);
    for (const at of INDEXES) {
      const position: Position = { ...POSITIONS[at], ahead: [] };
      const viewport = SIZES[at % SIZES.length];
      const alone = { ...inputAt(position, 1000), viewport };
      const without = drawn(openOffice(viewId)(alone));
      for (const [who, ahead] of aheadOf(position)) {
        const input = { ...inputAt({ ...position, ahead }, 1000), viewport };
        const opened = openOffice(viewId)(input);
        differs(wrong, `${at}: ${who}, opened so`, drawn(opened), without);
        const sync = openOffice(viewId);
        sync(alone);
        const arriving = drawn(sync(input));
        differs(wrong, `${at}: ${who}, arriving`, arriving, without);
      }
    }

    expect(wrong).toEqual([]);
  });

  it("draws everybody, at the place they had, along longer trips with a resize on the way", () => {
    const random = seeded(8192);
    const below = (count: number) => Math.floor(random() * count);
    const wrong: string[] = [];
    for (let trip = 0; trip < 12; trip += 1) {
      const steps = Array.from({ length: 3 + below(3) }, () =>
        below(POSITIONS.length),
      );
      const sizes = tripSizes(steps.length, below);
      wrong.push(...wrongOnTheWay(view, steps, sizes));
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

/** Whoever is not drawn or has lost their place at any step of a trip. */
function wrongOnTheWay(
  view: OfficeView,
  steps: ReadonlyArray<number>,
  sizes: ReadonlyArray<OfficeSize>,
): ReadonlyArray<string> {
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

      expect(seatsDrawn(withIt)).toBe(seatsDrawn(without));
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

  it("marks no console of a computer whose people have all left, as if they had never been there", () => {
    const office = through(view, [[...home, ...elsewhere(5)], home]);

    expect(marksAndSigns(office)).toBe(marksAndSigns(through(view, [home])));
  });

  it("marks no row where all a computer has is the console its team keeps free", () => {
    // The team takes the hall's first row, and its free console opens the next.
    const team = teamOf("t", 12, 100).map((one) => onHost("second", one));
    const layout = layoutOf(through(view, [[HQ, ...team]]).scene);

    const rows = team.flatMap(({ id }) => {
      const row = layout.desks.get(id)?.deskTile.row ?? 0;
      return [row, row + 1];
    });
    const marked = Object.keys(frozenOf(layout)?.bandByTile ?? {}).map((tile) =>
      Number(tile.split(",")[1]),
    );
    expect(new Set(marked)).toEqual(new Set(rows));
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
      expect(emptyAndSaid(office)).toEqual(emptyAndSaid(opened));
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

describe.each(["building", "towers"] as const)("%s view: numbers", (viewId) => {
  const [lead, member] = teamOf("a", 2, 20);
  const loners = solos("s", 6, 100);

  /** What is lettered of each team after a trip. */
  function saidAfter(
    steps: ReadonlyArray<ReadonlyArray<OfficeAgentInput>>,
    zoom: number,
    kind: "board" | "plate",
  ): ReadonlyArray<string> {
    const sync = openOffice(viewId);
    const offices = steps.map((agents) => sync(inputOfPeople(agents, USUAL)));
    return lettersAt(offices[offices.length - 1], zoom).signs.flatMap(
      ({ sign, text }) =>
        sign.kind === kind &&
        sign.ownerAgentId !== null &&
        sign.ownerAgentId !== HQ.id
          ? [text]
          : [],
    );
  }

  it("say on each plate of a team that sits in two rooms how many are in that room", () => {
    const steps = [
      [HQ, lead],
      [HQ, lead, ...loners],
      [HQ, lead, ...loners, member],
    ];

    expect(saidAfter(steps, 4, "plate")).toEqual(["a · 1/2", "a · 1/2"]);
  });

  it("are there from the lowest zoom with any letters, for two people as for a hundred", () => {
    const teams = [
      ...teamOf("two", 2, 20),
      ...teamOf("twelve", 12, 30),
      ...teamOf("hundred", 100, 50),
    ];

    expect(new Set(saidAfter([[HQ, ...teams]], 0.7, "board"))).toEqual(
      new Set(["2", "12", "100"]),
    );
  });
});

describe.each(OFFICE_VIEW_IDS)(
  "%s view: the signs of who is where",
  (viewId) => {
    const [first, second, lead] = [1, 2, 3].map((index) =>
      agent(`root-${index}`, null, 100 * index),
    );
    const [one, other] = [1, 2].map((index) =>
      agent(`member-${index}`, lead.id, 300 + index),
    );
    const beforeTheirHead = (name: string) => [
      { ...agent("squad", HQ.id, 20), name },
      agent("alone-1", HQ.id, 21),
      agent("squad-1", "squad", 22),
      agent("alone-2", HQ.id, 23),
    ];

    it.each([
      {
        title: "right above the sign of a sick bay",
        steps: [
          [first, second, agent("child", second.id, 201), lead, one, other],
          [lead, other],
        ],
      },
      {
        title: "in the room of a lead who has gone to another computer",
        steps: [
          [first, lead, one, other],
          [first, onHost("second", lead), one, other],
        ],
      },
      ...["Wide Team 2 Squad", "2", "Ops A · 2 Crew"].map((name) => ({
        title: `over the team "${name}"`,
        steps: [beforeTheirHead(name), [HQ, ...beforeTheirHead(name)]],
      })),
    ])("are all lettered $title", ({ steps }) => {
      const { office } = travel(
        viewId,
        steps.map((people) => inputOfPeople(people, USUAL)),
      );

      expect(officeMiscounts(office)).toEqual([]);
    });
  },
);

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

describe("City view: the lots of a team", () => {
  const onOne = (one: OfficeAgentInput) => ({ ...one, hostId: "h1" });
  const [hq, ...others] = [
    HQ,
    ...teamOf("t", 6, 200),
    ...solos("s", 6, 300),
  ].map(onOne);
  const team = others.slice(0, 6);
  const alone = others.slice(6);
  const older = onOne(agent("older", null, 1));
  const roots = alone.map((one) => ({ ...one, parentId: null }));
  const fourAlone = here(hq, ...alone.slice(0, 4));
  const fiveAlone = here(hq, ...alone.slice(0, 5));

  /** The lot somebody has after a trip, as its block and its number there. */
  function lotAfter(steps: ReadonlyArray<Position>, agentId: string): string {
    const sync = openOffice("city");
    const [last] = steps.map((step) => sync(inputAt(step, null))).slice(-1);
    return seatIdIn(last.layout, agentId).replace(
      /^.*?(?=team|solos|annex)/,
      "",
    );
  }

  it.each([
    {
      title: "are not for a newcomer, though only two of the team are left",
      steps: [
        here(hq, ...team),
        here(hq, ...team.slice(0, 2), ...alone.slice(0, 4)),
        here(hq, ...team.slice(0, 2), ...alone.slice(0, 5)),
        here(hq, ...team.slice(0, 2), ...alone.slice(0, 6)),
      ],
      lots: { s3: "solos/0/3", s4: "annex/0/0", s5: "annex/0/1" },
    },
    {
      title: "are for a newcomer while the team is away, after those of nobody",
      steps: [here(hq, ...team), fourAlone, fiveAlone],
      lots: { s3: "solos/0/3", s4: "team/t/0" },
    },
    {
      title: "are for a newcomer only when no lot of nobody is free",
      steps: [
        here(hq, ...team),
        here(hq, team[0], team[1], ...alone.slice(0, 5)),
        fiveAlone,
        here(hq, ...alone),
      ],
      lots: { s4: "annex/0/0", s5: "annex/0/1" },
    },
    {
      title: "are for nobody still to come once the team is back before them",
      steps: [
        here(hq, ...team),
        fourAlone,
        { ...fourAlone, ahead: [alone[4]] },
        here(hq, ...team, ...alone.slice(0, 5)),
      ],
      lots: { t: "team/t/0", s4: "annex/0/0" },
    },
    {
      title: "stay with whoever is at one when the team comes back",
      steps: [
        here(hq, ...team),
        fourAlone,
        fiveAlone,
        here(hq, ...team, ...alone.slice(0, 5)),
      ],
      lots: { s4: "team/t/0", "t-1": "team/t/1" },
    },
    {
      title: "are not given back to somebody else once the team is there again",
      steps: [
        here(hq, ...team),
        fourAlone,
        here(hq, ...alone),
        here(hq, team[0], team[2], ...alone.slice(0, 4)),
        here(hq, team[0], team[2], ...alone.slice(0, 4), alone[5]),
      ],
      lots: { "t-2": "team/t/2", s5: "annex/0/0" },
    },
    {
      title: "are given back to its own people, each their own",
      steps: [
        here(hq, ...team),
        here(hq, team[0], team[2]),
        here(hq, team[0], team[2], team[4]),
      ],
      lots: { "t-4": "team/t/4" },
    },
    {
      title: "are anybody's once the team is on another computer",
      steps: [
        here(hq, ...team),
        here(
          hq,
          ...team.map((one) => ({ ...one, hostId: "h2" })),
          ...alone.slice(0, 5),
        ),
      ],
      lots: { s4: "team/t/0" },
    },
    {
      title: "are anybody's once the team is part of the former head's",
      steps: [
        here(hq, ...team),
        here(older, hq, ...team),
        here(older, hq, ...team, ...roots.slice(0, 4)),
        here(older, hq, ...team, ...roots.slice(0, 5)),
      ],
      lots: { t: "team/t/0", s4: "team/t/6" },
    },
  ])("$title", ({ lots, steps }) => {
    const found = Object.keys(lots).map((id) => [id, lotAfter(steps, id)]);

    expect(Object.fromEntries(found)).toEqual(lots);
  });
});

/** Who goes to a head's desk or leaves it on the way, and who is at one then. */
function roleMoves(
  viewId: OfficeViewId,
  positions: ReadonlyArray<ReadonlyArray<OfficeAgentInput>>,
) {
  const { byRole, office, strayed } = travel(
    viewId,
    positions.map((people) => inputOfPeople(people, USUAL)),
  );
  const heads = [...office.layout.desks.values()].filter(
    ({ agentId, manager }) =>
      manager && office.input.visibleAgentIds.has(agentId),
  );
  return { byRole, strayed, atIt: heads.map(({ agentId }) => agentId) };
}

describe.each(["building", "towers", "city", "mission-control"] as const)(
  "%s view: the desk of a computer's head",
  (viewId) => {
    const [first, second, ...others] = ["a", "b", "c", "d", "e"].map(
      (id, index) => agent(id, null, 100 + index),
    );

    it("is the next one's as soon as the head has left the task", () => {
      expect(
        roleMoves(viewId, [
          [first, second, ...others],
          [second, ...others],
        ]),
      ).toEqual({
        byRole: [`${second.id} is the head`],
        strayed: [],
        atIt: [second.id],
      });
    });

    it("is left for another one by a head who is it no more", () => {
      expect(
        roleMoves(viewId, [
          [second, ...others],
          [first, second, ...others],
        ]),
      ).toEqual({
        byRole: [`${second.id} is no longer the head`],
        strayed: [],
        atIt: [first.id],
      });
    });

    it("is left for the first desk free of those shown, also if it is kept for somebody still to come", () => {
      const people = [second, ...others];
      const seatAfter = (ahead: ReadonlyArray<OfficeAgentInput>): string => {
        const { office } = travel(
          viewId,
          [
            { ...here(...people), ahead: [...ahead, first] },
            { ...here(first, ...people), ahead },
          ].map((step) => inputAt(step, null)),
        );
        return seatIdIn(office.layout, second.id);
      };

      expect(seatAfter([agent("next", null, 300)])).toBe(seatAfter([]));
    });

    it("is not left for a desk that another team here keeps free", () => {
      const team = [agent("t", null, 200), agent("t-1", "t", 201)];
      const alone = ["w", "x", "y", "z"].map((id, index) =>
        agent(id, null, 300 + index),
      );
      // One more alone at a time, until the desks that are nobody's are taken.
      const before = Array.from({ length: alone.length + 1 }, (_one, count) => [
        second,
        ...team,
        ...alone.slice(0, count),
      ]);

      expect(
        roleMoves(viewId, [...before, [first, second, ...team, ...alone]]),
      ).toEqual({
        byRole: [`${second.id} is no longer the head`],
        strayed: [],
        atIt: [first.id],
      });
    });
  },
);

describe.each(["building", "towers", "city", "mission-control"] as const)(
  "%s view: a desk kept for somebody still to come",
  (viewId) => {
    const lead = agent("lead", null, 100);
    const [one, other, second] = [1, 2, 3].map((index) =>
      agent(`member-${index}`, lead.id, 100 + index),
    );
    const last = agent("last", second.id, 104);
    // Kept in the room of the team, in place of somebody who has left.
    const kept = [
      here(HQ, lead, one, other, second),
      { ...here(HQ, lead, one, second), ahead: [last] },
    ];

    /** Who comes to a desk that is not theirs, and whether two sit in one room. */
    function after(steps: ReadonlyArray<Position>) {
      const { office, strayed } = travel(
        viewId,
        steps.map((step) => inputAt(step, null)),
      );
      return { office, strayed };
    }

    it("is theirs when they come in as one of the team", () => {
      const { office: before } = after(kept);
      const { office, strayed } = after([
        ...kept,
        here(HQ, lead, one, second, last),
      ]);

      expect(strayed).toEqual([]);
      expect(seatIdIn(office.layout, last.id)).toBe(
        seatIdIn(before.layout, last.id),
      );
    });

    it("is the team's when they come in as nobody's", () => {
      const { office: before } = after(kept);
      const { office, strayed } = after([...kept, here(HQ, lead, one, last)]);

      expect(strayed).toEqual([]);
      expect(seatIdIn(office.layout, last.id)).not.toBe(
        seatIdIn(before.layout, last.id),
      );
    });

    it("is the team's also when they were not in the task in between", () => {
      const { strayed } = after([
        ...kept,
        here(HQ, lead, one, second),
        here(HQ, lead, one, last),
      ]);

      expect(strayed).toEqual([]);
    });

    it("is the team's also when they are on another computer by then", () => {
      const first = [HQ, lead, other].map((person) => onHost("first", person));

      const { strayed } = after([
        { ...here(...first), ahead: [onHost("first", one)] },
        here(...first, onHost("second", one)),
      ]);

      expect(strayed).toEqual([]);
    });
  },
);

describe("Mission control: the one head's desk of all computers", () => {
  it("is for the next of their heads once the first has left the task", () => {
    const head = onHost("first", agent("a", null, 100));
    const elder = onHost("second", agent("b", null, 101));
    const younger = onHost("first", agent("c", null, 102));

    expect(
      roleMoves("mission-control", [
        [head, elder, younger],
        [elder, younger],
      ]),
    ).toEqual({
      byRole: [`${elder.id} is the head`],
      strayed: [],
      atIt: [elder.id],
    });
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
