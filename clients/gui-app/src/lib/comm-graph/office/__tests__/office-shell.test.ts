/**
 * The shell only grows: its size, its capacity for desks, beds, chairs and civic
 * seats, and a capacity on a sign. Capacity is counted per computer (City: per
 * district), whether or not a desk is drawn at the moment. One exception, once
 * per opened office: at the first settle, when the history is whole for the
 * first time, the office is laid out anew with the draft as its minimum. It
 * keeps every computer, is never narrower and never has less capacity; only its
 * height (City: depth) may come down. Floor and Campus draw no empty desk: the
 * desks drawn follow the people shown, and size, beds, chairs and civic seats
 * are held. Civic seats are the beds and the chairs.
 */
import { describe, expect, it } from "vitest";
import {
  capacityOf,
  type Tally,
} from "@/lib/comm-graph/office/__tests__/office-drawn";
import type { OfficeMeasure } from "@/lib/comm-graph/office/__tests__/office-drawn-kinds";
import {
  agent,
  HQ,
  inputAt,
  layoutOf,
  sceneDrawing,
  solos,
  teamOf,
  type Position,
} from "@/lib/comm-graph/office/__tests__/office-scene-fixtures";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import type {
  OfficeAgentInput,
  OfficeLayout,
  OfficeSceneInput,
  OfficeViewId,
} from "@/lib/comm-graph/office/office-types";
import {
  OFFICE_VIEW_IDS,
  OFFICE_VIEWS,
  type OfficePlanInput,
  type OfficeView,
} from "@/lib/comm-graph/office/views/office-view";

interface Window {
  readonly width: number;
  readonly height: number;
}
const WIDE: Window = { width: 1400, height: 820 };
const NARROW: Window = { width: 500, height: 900 };

/** Floor and Campus seat everybody anew and draw no empty desk. */
function seatsEverybodyAnew(viewId: OfficeViewId): boolean {
  return viewId === "floor" || viewId === "campus";
}

function on(
  hostId: string,
  people: ReadonlyArray<OfficeAgentInput>,
): ReadonlyArray<OfficeAgentInput> {
  return people.map((one) => ({ ...one, hostId }));
}

const BOSS = on("host-a", [HQ]);
const SOLOS_A = on("host-a", solos("s", 30, 100));
const SOLOS_B = on("host-b", solos("r", 30, 200));
const TEAM_A = on("host-a", teamOf("t", 6, 300));
const TEAM_B = on("host-b", teamOf("u", 6, 400));
/** People whose record names no computer. */
const NO_COMPUTER = solos("o", 3, 700);
const ON_COMPUTERS = [...BOSS, ...SOLOS_A, ...TEAM_A, ...SOLOS_B, ...TEAM_B];
const LARGE = [...ON_COMPUTERS, ...NO_COMPUTER];
const HANDFUL = [...BOSS, ...SOLOS_A.slice(0, 2), ...TEAM_A.slice(0, 2)];

/** The people named, and the quiet ones beside them. */
function position(
  named: ReadonlyArray<OfficeAgentInput>,
  quiet: ReadonlyArray<OfficeAgentInput>,
): Position {
  return { agents: [...named, ...quiet], ahead: [], quiet };
}

interface Moment {
  readonly people: ReadonlyArray<OfficeAgentInput>;
  readonly window: Window;
  readonly cursorMs: number | null;
  readonly feedSettled: boolean;
}

function live(people: ReadonlyArray<OfficeAgentInput>, window: Window): Moment {
  return { people, window, cursorMs: null, feedSettled: true };
}

function sceneInput(moment: Moment): OfficeSceneInput {
  return {
    ...inputAt(position(moment.people, []), moment.cursorMs),
    viewport: moment.window,
    feedSettled: moment.feedSettled,
  };
}

interface Shell {
  readonly cols: number;
  readonly rows: number;
  readonly computers: ReadonlyArray<string | null>;
  /** By kind of seat, how many each computer has. */
  readonly capacity: ReadonlyMap<OfficeMeasure, Tally>;
}

function shellOf(layout: OfficeLayout): Shell {
  return {
    cols: layout.cols,
    rows: layout.rows,
    computers: layout.floors.map((floor) => floor.hostId),
    capacity: capacityOf(layout),
  };
}

type Measure = "cols" | "rows" | OfficeMeasure;

/** What no step may bring down, in this view. */
function heldBy(viewId: OfficeViewId): ReadonlyArray<Measure> {
  const all: ReadonlyArray<Measure> = [
    "cols",
    "rows",
    "beds there are",
    "chairs there are",
  ];
  return seatsEverybodyAnew(viewId) ? all : [...all, "desks there are"];
}

/** Where `after` has less of this than `before`. */
function lossesOf(
  before: Shell,
  after: Shell,
  measure: Measure,
): ReadonlyArray<string> {
  if (measure === "cols" || measure === "rows") {
    return after[measure] < before[measure]
      ? [`${measure} ${before[measure]} to ${after[measure]}`]
      : [];
  }
  return [...(before.capacity.get(measure) ?? [])].flatMap(([host, count]) => {
    const left = after.capacity.get(measure)?.get(host) ?? 0;
    return left < count ? [`${measure} on ${host}: ${count} to ${left}`] : [];
  });
}

/** The measures of `after` that are under `before`'s, and computers gone. */
function losses(
  before: Shell,
  after: Shell,
  measures: ReadonlyArray<Measure>,
): ReadonlyArray<string> {
  return [
    ...measures.flatMap((measure) => lossesOf(before, after, measure)),
    ...before.computers
      .filter((hostId) => !after.computers.includes(hostId))
      .map((hostId) => `computer ${String(hostId)} gone`),
  ];
}

/** How many of these people each computer has, keyed as the desks are. */
function peopleOn(people: ReadonlyArray<OfficeAgentInput>): Tally {
  const tally = new Map<string, number>();
  for (const { hostId } of people) {
    const key = JSON.stringify(hostId);
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  return tally;
}

/** The desks an office draws, and how many of them each computer has. */
function drawnDesks(drawing: Drawing): Tally {
  const layout = layoutOf(drawing.scene);
  const tally = new Map<string, number>();
  for (const seatId of drawing.drawnSeats().keys()) {
    const seat = layout.seats.get(seatId);
    if (seat?.kind !== "desk" || seat.civicRoomId !== null) continue;
    const key = JSON.stringify(layout.floors[seat.floorIndex].hostId);
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  return tally;
}

interface Drawing {
  readonly scene: OfficeScene;
  readonly drawnSeats: () => ReadonlyMap<string, string | null>;
}

/** In Floor and Campus, a desk is drawn for each of the people and no other. */
function expectDesksToFollow(
  viewId: OfficeViewId,
  drawing: Drawing,
  people: ReadonlyArray<OfficeAgentInput>,
): void {
  if (!seatsEverybodyAnew(viewId)) return;
  expect(drawnDesks(drawing)).toEqual(peopleOn(people));
}

/** `view`, counting the plans it is asked for. */
function counting(view: OfficeView) {
  const count = { plans: 0 };
  const counted: OfficeView = {
    ...view,
    plan: (input) => {
      count.plans += 1;
      return view.plan(input);
    },
  };
  return { view: counted, count };
}

function seatsOf(layout: OfficeLayout): ReadonlyMap<string, string> {
  return new Map(
    Array.from(layout.desks, ([agentId, desk]) => [agentId, desk.seatId]),
  );
}

function openedAt(view: OfficeView, moment: Moment): OfficeLayout {
  const scene = new OfficeScene(view, null);
  scene.sync(sceneInput(moment));
  return layoutOf(scene);
}

/** Somebody the office has not had before. */
const ONE_MORE = [...HANDFUL, ...on("host-a", solos("z", 1, 900))];
const OTHER_COMPUTER = [...SOLOS_B.slice(0, 3), ...TEAM_B];

function stepsFrom(window: Window): ReadonlyArray<Moment> {
  const other = window === WIDE ? NARROW : WIDE;
  return [
    live(LARGE, window),
    live(HANDFUL, window),
    live(ONE_MORE, window),
    live(ONE_MORE, other),
    live(OTHER_COMPUTER, other),
    { ...live(HANDFUL, other), cursorMs: 500 },
    live(LARGE, other),
  ];
}

const VIEWS_AND_WINDOWS = OFFICE_VIEW_IDS.flatMap((viewId) =>
  [WIDE, NARROW].map((window) => ({ viewId, window })),
);

describe("an office after people come and go", () => {
  it.each(VIEWS_AND_WINDOWS)(
    "$viewId at $window.width wide is never smaller after any step",
    ({ viewId, window }) => {
      const { view, count } = counting(OFFICE_VIEWS[viewId]);
      const drawing = sceneDrawing(view);
      const { scene } = drawing;
      const lost: string[] = [];
      let before: Shell | null = null;
      let plansBeforeArrival = 0;
      let plansAtArrival = 0;

      stepsFrom(window).forEach((moment, step) => {
        const plans = count.plans;
        scene.sync(sceneInput(moment));
        // The third step is one person arriving.
        if (step === 2) {
          plansBeforeArrival = plans;
          plansAtArrival = count.plans;
        }
        expectDesksToFollow(viewId, drawing, moment.people);
        const after = shellOf(layoutOf(scene));
        if (before !== null) {
          lost.push(
            ...losses(before, after, heldBy(viewId)).map(
              (loss) => `step ${step}: ${loss}`,
            ),
          );
        }
        before = after;
      });

      expect(lost).toEqual([]);
      if (seatsEverybodyAnew(viewId)) {
        expect(plansAtArrival).toBeGreaterThan(plansBeforeArrival);
      }
    },
  );
});

describe("a feed that falls behind and catches up", () => {
  it.each(OFFICE_VIEW_IDS)(
    "%s neither comes down nor moves anybody at the catch-up",
    (viewId) => {
      const { view, count } = counting(OFFICE_VIEWS[viewId]);
      const drawing = sceneDrawing(view);
      const { scene, drawnSeats } = drawing;
      const joined = [...HANDFUL, ...on("host-c", solos("n", 3, 500))];
      scene.sync(sceneInput(live(LARGE, WIDE)));
      scene.sync(sceneInput(live(HANDFUL, WIDE)));
      const small = shellOf(layoutOf(scene));
      scene.sync(sceneInput({ ...live(joined, WIDE), feedSettled: false }));
      const behind = layoutOf(scene);
      const seated = drawnSeats();
      const plans = count.plans;

      scene.sync(sceneInput(live(joined, WIDE)));

      expect(losses(small, shellOf(behind), heldBy(viewId))).toEqual([]);
      expectDesksToFollow(viewId, drawing, joined);
      expect(drawnSeats()).toEqual(seated);
      expect(count.plans).toBe(plans);
      if (seatsEverybodyAnew(viewId)) expect(layoutOf(scene)).toBe(behind);
    },
  );
});

/** Few named and many quiet, growing while the messages arrive. */
function draftSyncs(
  named: ReadonlyArray<OfficeAgentInput>,
  quiet: ReadonlyArray<OfficeAgentInput>,
): ReadonlyArray<OfficeSceneInput> {
  return [Math.ceil(quiet.length / 3), quiet.length].map((count) => ({
    ...inputAt(position(named, quiet.slice(0, count)), null),
    viewport: WIDE,
    feedSettled: false,
  }));
}

/** The scene, the draft it showed, and what replaced it at the first settle. */
function settled(
  view: OfficeView,
  drafts: ReadonlyArray<OfficeSceneInput>,
  people: ReadonlyArray<OfficeAgentInput>,
) {
  const drawing = sceneDrawing(view);
  const { scene } = drawing;
  drafts.forEach((input) => scene.sync(input));
  const draft = layoutOf(scene);
  scene.takeShift();
  scene.sync(sceneInput(live(people, WIDE)));
  return { ...drawing, draft, after: layoutOf(scene) };
}

const CROWD = solos("q", 198, 600);
/** Widths and seats; the height alone may come down at the first settle. */
function keptAtFirstSettle(viewId: OfficeViewId): ReadonlyArray<Measure> {
  return heldBy(viewId).filter((measure) => measure !== "rows");
}

describe("the first settle", () => {
  it.each(OFFICE_VIEW_IDS)(
    "%s is at least as wide and as furnished as the draft of more people",
    (viewId) => {
      // The draft has a computer and many people the settled history does not.
      const gone = [
        ...on("host-z", CROWD.slice(0, 40)),
        ...on("host-a", CROWD.slice(40)),
      ];
      const drafts = draftSyncs(
        [...BOSS, ...TEAM_A],
        [...SOLOS_A, ...SOLOS_B, ...gone],
      );

      const office = settled(OFFICE_VIEWS[viewId], drafts, HANDFUL);

      expect(
        losses(
          shellOf(office.draft),
          shellOf(office.after),
          keptAtFirstSettle(viewId),
        ),
      ).toEqual([]);
      expectDesksToFollow(viewId, office, HANDFUL);
    },
  );

  it.each(OFFICE_VIEW_IDS)(
    "%s is seated as if opened settled where the draft was smaller",
    (viewId) => {
      const view = OFFICE_VIEWS[viewId];
      const drafts = draftSyncs([...BOSS], SOLOS_A.slice(0, 3));

      const { after } = settled(view, drafts, LARGE);

      expect(seatsOf(after)).toEqual(
        seatsOf(openedAt(view, live(LARGE, WIDE))),
      );
    },
  );

  it("brings the Building down where the draft had grown tall", () => {
    const people = [...BOSS, ...on("host-a", CROWD)];
    const view = OFFICE_VIEWS.building;
    // A few at a time, so the draft grows level by level.
    const drafts = [10, 40, 80, 120, 160, 199].map((count) => ({
      ...inputAt(position(people.slice(0, count), []), null),
      viewport: WIDE,
      feedSettled: false,
    }));

    const scene = new OfficeScene(view, null);
    drafts.forEach((input) => scene.sync(input));
    const draft = layoutOf(scene);
    scene.sync(sceneInput(live(people, WIDE)));

    const after = layoutOf(scene);
    expect(after.rows).toBeLessThan(draft.rows);
    expect(after.cols).toBeGreaterThanOrEqual(draft.cols);
  });

  it("does not shift the camera for a Building larger than its people need", () => {
    const drafts = draftSyncs([...BOSS], on("host-a", CROWD));

    const { scene, after } = settled(OFFICE_VIEWS.building, drafts, BOSS);

    expect(after.rows).toBeGreaterThan(
      openedAt(OFFICE_VIEWS.building, live(BOSS, WIDE)).rows,
    );
    expect(scene.takeShift()).toBeNull();
  });
});

describe("people leaving while the history is on its way", () => {
  it.each(OFFICE_VIEW_IDS)(
    "%s never comes down before the history is whole, nor narrows then",
    (viewId) => {
      const drawing = sceneDrawing(OFFICE_VIEWS[viewId]);
      const { scene } = drawing;
      const lost: string[] = [];
      let before: Shell | null = null;
      const onTheWay = [LARGE, ON_COMPUTERS, HANDFUL, OTHER_COMPUTER, []].map(
        (people) => ({ ...live(people, WIDE), feedSettled: false }),
      );

      [...onTheWay, live(HANDFUL, WIDE)].forEach((moment) => {
        scene.sync(sceneInput(moment));
        expectDesksToFollow(viewId, drawing, moment.people);
        const after = shellOf(layoutOf(scene));
        const held = moment.feedSettled
          ? keptAtFirstSettle(viewId)
          : heldBy(viewId);
        if (before !== null) lost.push(...losses(before, after, held));
        before = after;
      });

      expect(lost).toEqual([]);
    },
  );
});

/** The head of each of two computers, and a chat under the first one. */
const HEAD_1 = on("h1", [agent("head-1", null, 10)]);
const HEAD_2 = on("h2", [agent("head-2", null, 11)]);
const CHAT = on("h1", [agent("chat", "head-1", 12)]);

/** Who is in the draft and at the settle, and the City's lots on h1 and h2. */
const TWO_COMPUTERS = [
  {
    title: "a chat leaves",
    drafted: [...HEAD_1, ...HEAD_2, ...CHAT],
    whole: [...HEAD_1, ...HEAD_2],
    lots: { drafted: [7, 5], whole: [7, 5] },
  },
  {
    title: "the only one on a computer leaves",
    drafted: [...HEAD_1, ...HEAD_2],
    whole: HEAD_2,
    lots: { drafted: [5, 5], whole: [6, 5] },
  },
  {
    title: "the head of a computer and the chat there leave",
    drafted: [...HEAD_1, ...HEAD_2, ...CHAT],
    whole: HEAD_2,
    lots: { drafted: [7, 5], whole: [9, 5] },
  },
  {
    title: "both heads leave",
    drafted: [...HEAD_1, ...HEAD_2],
    whole: [],
    lots: { drafted: [5, 5], whole: [6, 6] },
  },
  {
    title: "a head arrives where there was none",
    drafted: [...HEAD_2, ...CHAT],
    whole: [...HEAD_1, ...HEAD_2, ...CHAT],
    lots: { drafted: [6, 5], whole: [7, 5] },
  },
];

function twoComputers(
  view: OfficeView,
  drafted: ReadonlyArray<OfficeAgentInput>,
  whole: ReadonlyArray<OfficeAgentInput>,
) {
  const draft = { ...live(drafted, WIDE), feedSettled: false };
  return settled(view, [sceneInput(draft)], whole);
}

function lotsOnBoth(layout: OfficeLayout): ReadonlyArray<number | undefined> {
  const desks = capacityOf(layout).get("desks there are");
  return ["h1", "h2"].map((hostId) => desks?.get(JSON.stringify(hostId)));
}

function hasCornerOffice(layout: OfficeLayout, agentId: string): boolean {
  const desk = layout.desks.get(agentId);
  return desk !== undefined && layout.seats.get(desk.seatId)?.manager === true;
}

describe("the first settle on two computers", () => {
  it.each(
    OFFICE_VIEW_IDS.flatMap((viewId) =>
      TWO_COMPUTERS.map((variant) => ({ viewId, ...variant })),
    ),
  )(
    "$viewId keeps what each computer had when $title",
    ({ viewId, drafted, whole }) => {
      const office = twoComputers(OFFICE_VIEWS[viewId], drafted, whole);

      expect(
        losses(
          shellOf(office.draft),
          shellOf(office.after),
          keptAtFirstSettle(viewId),
        ),
      ).toEqual([]);
      expectDesksToFollow(viewId, office, whole);
    },
  );

  it.each(TWO_COMPUTERS)(
    "City counts its lots when $title",
    ({ drafted, whole, lots }) => {
      const { draft, after } = twoComputers(OFFICE_VIEWS.city, drafted, whole);

      expect(lotsOnBoth(draft)).toEqual(lots.drafted);
      expect(lotsOnBoth(after)).toEqual(lots.whole);
    },
  );

  it.each(OFFICE_VIEW_IDS)(
    "%s has room again for a head who comes back later",
    (viewId) => {
      const both = [...HEAD_1, ...HEAD_2];
      const office = twoComputers(OFFICE_VIEWS[viewId], both, HEAD_2);
      const { after, scene } = office;

      scene.sync(sceneInput(live(both, WIDE)));

      const back = layoutOf(scene);
      expect(losses(shellOf(after), shellOf(back), heldBy(viewId))).toEqual([]);
      expect(back.desks.has("head-1")).toBe(true);
      expectDesksToFollow(viewId, office, both);
    },
  );

  it("gives the City's head who comes back a corner office", () => {
    const both = [...HEAD_1, ...HEAD_2];
    const { scene } = twoComputers(OFFICE_VIEWS.city, both, HEAD_2);

    scene.sync(sceneInput(live(both, WIDE)));

    expect(hasCornerOffice(layoutOf(scene), "head-1")).toBe(true);
  });
});

describe("a draft with nobody in it", () => {
  it.each(OFFICE_VIEW_IDS)(
    "%s leaves no empty building, floor or district behind",
    (viewId) => {
      const view = OFFICE_VIEWS[viewId];
      const empty = { ...sceneInput(live([], WIDE)), feedSettled: false };

      // Everybody has a computer, so nobody fills the room of an empty feed.
      const { after } = settled(view, [empty], ON_COMPUTERS);

      const opened = openedAt(view, live(ON_COMPUTERS, WIDE));
      expect(shellOf(after)).toEqual(shellOf(opened));
      expect(seatsOf(after)).toEqual(seatsOf(opened));
    },
  );
});

function planInput(
  people: ReadonlyArray<OfficeAgentInput>,
  before: Pick<OfficePlanInput, "previous" | "draft">,
): OfficePlanInput {
  const input = sceneInput(live(people, WIDE));
  return {
    agents: input.agents,
    partition: input.partition,
    activityById: input.activityById,
    viewport: input.viewport,
    occupancy: new Map(),
    needsCapacity: [],
    placesHad: new Map(),
    atWork: new Set(),
    ...before,
  };
}

const NOTHING_BEFORE = { previous: null, draft: null };

describe("the size an office is measured at", () => {
  it.each(
    OFFICE_VIEW_IDS.flatMap((viewId) =>
      (["previous", "draft"] as const).map((from) => ({ viewId, from })),
    ),
  )("$viewId after a $from layout is the size it is planned at", (given) => {
    const view = OFFICE_VIEWS[given.viewId];
    const large = view.plan(planInput(LARGE, NOTHING_BEFORE));
    const input = planInput(HANDFUL, {
      ...NOTHING_BEFORE,
      [given.from]: large,
    });

    const { width, height } = view.painter.projector(view.plan(input)).bounds;

    expect(view.measure(input)).toEqual({ width, height });
    expect(view.measure(input)).not.toEqual(
      view.measure(planInput(HANDFUL, NOTHING_BEFORE)),
    );
  });
});
