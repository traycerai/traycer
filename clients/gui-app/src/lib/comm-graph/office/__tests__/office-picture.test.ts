import { describe, expect, it } from "vitest";
import {
  partitionOfficePopulation,
  type OfficePopulation,
} from "@/lib/comm-graph/office/office-population";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import type {
  OfficeAgentInput,
  OfficeAgentStatus,
  OfficeAppearance,
  OfficeLayout,
  OfficeRect,
  OfficeSceneInput,
} from "@/lib/comm-graph/office/office-types";
import { readCityFrozen } from "@/lib/comm-graph/office/views/isometric/iso-plan-core";
import {
  OFFICE_VIEW_IDS,
  OFFICE_VIEWS,
  type OfficePlanInput,
  type OfficeView,
} from "@/lib/comm-graph/office/views/office-view";

const APPEARANCE: OfficeAppearance = {
  skin: "#e0b08a",
  hair: "#3a2a1a",
  hairStyle: 0,
  shirt: "#3b6fd6",
  pants: "#22262b",
  accent: "#7fd6ff",
};

function agent(
  id: string,
  parentId: string | null,
  createdAt: number,
): OfficeAgentInput {
  return {
    id,
    name: id,
    kind: "chat",
    hostId: null,
    archivedAt: null,
    modelTier: "medium",
    harnessId: null,
    model: null,
    parentId,
    archived: false,
    createdAt,
    appearance: APPEARANCE,
  };
}

/** An HQ, three teams under it and one solo. */
const HQ = agent("hq", null, 10);
const TEAM_A = [
  agent("a", "hq", 11),
  agent("a1", "a", 12),
  agent("a2", "a", 13),
];
const TEAM_B = [agent("b", "hq", 14), agent("b1", "b", 15)];
const TEAM_C = [agent("c", "hq", 16), agent("c1", "c", 17)];
const SOLO = agent("s", "hq", 18);
const EVERYWHERE: OfficeRect = { x: 0, y: 0, width: 8000, height: 8000 };
const EVERYONE = [HQ, ...TEAM_A, ...TEAM_B, ...TEAM_C, SOLO];
const ALL_TEAMS_TALKING = ["a1", "b1", "c1"];

interface Picture {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  readonly named: ReadonlyArray<string>;
  readonly activity: ReadonlyMap<string, number>;
  readonly statusById: ReadonlyMap<string, OfficeAgentStatus>;
}

const PICTURE: Picture = {
  agents: EVERYONE,
  named: ALL_TEAMS_TALKING,
  activity: new Map(),
  statusById: new Map(),
};

function partitionOf(picture: Picture): OfficePopulation {
  return partitionOfficePopulation({
    agents: picture.agents,
    namedAgentIds: new Set(picture.named),
  });
}

function inputOf(picture: Picture): OfficeSceneInput {
  return {
    agents: picture.agents,
    visibleAgentIds: new Set(picture.agents.map((one) => one.id)),
    statusById: picture.statusById,
    partition: partitionOf(picture),
    activityById: picture.activity,
    viewport: { width: 1040, height: 700 },
    openRequestsByReceiver: new Map(),
    pulse: null,
    pulseKey: null,
    stepMs: 800,
    cursorMs: null,
    cursorIndex: null,
    clockMs: 0,
    playing: false,
    reducedMotion: true,
    feedSettled: true,
  };
}

/** A scene of `view` that says how many plans it has made. */
function sceneCounting(view: OfficeView): {
  readonly scene: OfficeScene;
  readonly plans: () => number;
} {
  let plans = 0;
  const counted: OfficeView = {
    ...view,
    plan: (input) => {
      plans += 1;
      return view.plan(input);
    },
  };
  return { scene: new OfficeScene(counted, null), plans: () => plans };
}

function layoutOf(scene: OfficeScene): OfficeLayout {
  const layout = scene.layout();
  if (layout === null) throw new Error("expected a layout");
  return layout;
}

/** Where in the world each agent's seat is found. */
function placesOf(
  scene: OfficeScene,
  agents: ReadonlyArray<OfficeAgentInput>,
): ReadonlyMap<string, OfficeRect> {
  return new Map(
    agents.map((one) => {
      const place = scene.locate(one.id);
      if (place === null) throw new Error(`${one.id} has no place`);
      return [one.id, place];
    }),
  );
}

function without(...ids: string[]): ReadonlyArray<OfficeAgentInput> {
  return EVERYONE.filter((one) => !ids.includes(one.id));
}

function seatIdIn(layout: OfficeLayout, agentId: string): string {
  const desk = layout.desks.get(agentId);
  if (desk === undefined) throw new Error(`${agentId} has no desk`);
  return desk.seatId;
}

describe.each(OFFICE_VIEW_IDS)("%s view: who comes and goes", (viewId) => {
  const view = OFFICE_VIEWS[viewId];

  it("makes no plan when somebody leaves and moves nobody who stayed", () => {
    const { scene, plans } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const stayed = without("a2");
    const before = placesOf(scene, stayed);

    scene.sync(inputOf({ ...PICTURE, agents: stayed }));

    expect(plans()).toBe(1);
    expect(placesOf(scene, stayed)).toEqual(before);
    expect(scene.locate("a2")).toBeNull();
  });

  it("gives somebody who comes back the same desk without a plan", () => {
    const { scene, plans } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const before = placesOf(scene, EVERYONE);
    scene.sync(inputOf({ ...PICTURE, agents: without("a2") }));

    scene.sync(inputOf(PICTURE));

    expect(plans()).toBe(1);
    expect(placesOf(scene, EVERYONE)).toEqual(before);
  });

  it.each([
    ["parent", { parentId: "b" }],
    ["host", { hostId: "elsewhere" }],
    ["time of creation", { createdAt: 99 }],
  ])("plans again when somebody's %s changes", (_what, change) => {
    const { scene, plans } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));

    scene.sync(
      inputOf({
        ...PICTURE,
        agents: EVERYONE.map((one) =>
          one.id === "a2" ? { ...one, ...change } : one,
        ),
      }),
    );

    expect(plans()).toBe(2);
  });

  it("does not plan for a new name", () => {
    const { scene, plans } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const before = placesOf(scene, EVERYONE);

    scene.sync(
      inputOf({
        ...PICTURE,
        agents: EVERYONE.map((one) =>
          one.id === "a" ? { ...one, name: "Renamed" } : one,
        ),
      }),
    );

    expect(plans()).toBe(1);
    expect(placesOf(scene, EVERYONE)).toEqual(before);
  });

  it("says the same facts played to a position as mounted there, and moves nobody it need not", () => {
    const { scene, plans } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const stayed = without("a2", "s");
    const before = placesOf(scene, stayed);
    scene.sync(inputOf({ ...PICTURE, agents: without("s") }));
    const last: Picture = {
      ...PICTURE,
      agents: stayed,
      named: ["b1", "c1"],
      activity: new Map([["b1", 24]]),
    };
    scene.sync(inputOf(last));
    const mounted = new OfficeScene(view, null);
    mounted.sync(inputOf(last));

    const facts = (of: OfficeScene) => {
      const layout = layoutOf(of);
      const city = readCityFrozen(layout);
      return stayed.map((one) => ({
        agentId: one.id,
        kind: layout.desks.get(one.id)?.kind,
        storeys: city?.storeysBySeatId.get(seatIdIn(layout, one.id)),
        spire: city?.spireSeatIds.has(seatIdIn(layout, one.id)),
      }));
    };
    expect(facts(scene)).toEqual(facts(mounted));

    // Team A went quiet: only the Building puts it anywhere else.
    const moving = viewId === "building" ? ["a", "a1"] : [];
    const after = placesOf(scene, stayed);
    for (const one of stayed) {
      if (moving.includes(one.id)) {
        expect(after.get(one.id)).not.toEqual(before.get(one.id));
      } else if (viewId !== "city") {
        expect(after.get(one.id)).toEqual(before.get(one.id));
      }
    }
    expect(plans()).toBe(viewId === "building" ? 2 : 1);
  });
});

describe("Building view: rooms and the quiet stack follow the messages", () => {
  const view = OFFICE_VIEWS.building;
  const quietA: Picture = { ...PICTURE, named: ["b1", "c1"] };

  function seatsOf(scene: OfficeScene, ids: ReadonlyArray<string>) {
    return ids.map((id) => layoutOf(scene).desks.get(id));
  }

  it("moves only the team whose last message left the picture, and moves only it back", () => {
    const { scene, plans } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const teamA = ["a", "a1", "a2"];
    const others = EVERYONE.filter((one) => !teamA.includes(one.id));
    const othersPlaces = placesOf(scene, others);
    const othersSeats = others.map((one) => seatIdIn(layoutOf(scene), one.id));
    const aPlaces = placesOf(scene, TEAM_A);
    expect(seatsOf(scene, ["s"])[0]?.kind).toBe("cubby");
    expect(seatsOf(scene, teamA).map((desk) => desk?.kind)).toEqual([
      "desk",
      "desk",
      "desk",
    ]);

    scene.sync(inputOf(quietA));

    expect(plans()).toBe(2);
    expect(seatsOf(scene, teamA).map((desk) => desk?.kind)).toEqual([
      "cubby",
      "cubby",
      "cubby",
    ]);
    for (const [id, place] of placesOf(scene, TEAM_A)) {
      expect(place).not.toEqual(aPlaces.get(id));
    }
    expect(placesOf(scene, others)).toEqual(othersPlaces);
    expect(others.map((one) => seatIdIn(layoutOf(scene), one.id))).toEqual(
      othersSeats,
    );
    scene.sync(inputOf(quietA));
    expect(plans()).toBe(2);

    scene.sync(inputOf({ ...PICTURE, named: ["a2", "b1", "c1"] }));

    expect(plans()).toBe(3);
    const back = seatsOf(scene, teamA);
    expect(back.map((desk) => desk?.kind)).toEqual(["desk", "desk", "desk"]);
    expect(new Set(back.map((desk) => desk?.roomId)).size).toBe(1);
    expect(back[0]?.roomId).not.toBeNull();
    expect(placesOf(scene, others)).toEqual(othersPlaces);
  });

  it("fills a cubby somebody left before it takes a new one", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(quietA));
    const freed = ["a", "a1", "a2"].map((id) => seatIdIn(layoutOf(scene), id));
    scene.sync(inputOf(PICTURE));

    scene.sync(
      inputOf({ ...PICTURE, agents: [...EVERYONE, agent("t", "hq", 30)] }),
    );

    expect(freed).toContain(seatIdIn(layoutOf(scene), "t"));
  });

  it("renames a room after who still sits in it, and gives it up when empty, at the next plan", () => {
    const { scene, plans } = sceneCounting(view);
    // Both of the lead's reports talk, so both stay at desks without it.
    const talking: Picture = {
      ...PICTURE,
      named: ["a1", "a2", "b1", "c1"],
    };
    scene.sync(inputOf(talking));
    const roomOf = (id: string): string => {
      const roomId = layoutOf(scene).desks.get(id)?.roomId;
      if (roomId === undefined || roomId === null) {
        throw new Error(`${id} is in no room`);
      }
      return roomId;
    };
    const roomA = roomOf("a1");
    /** Who each room plate is for, and whose name it carries. */
    const plates = () =>
      layoutOf(scene).signs.flatMap((sign) =>
        sign.kind === "plate"
          ? [{ owner: sign.ownerAgentId, agents: sign.agentIds }]
          : [],
      );
    const leadsPlate = { owner: "a", agents: ["a", "a1", "a2"] };
    const emptiedPlate = { owner: "c", agents: ["c", "c1"] };
    expect(plates()).toContainEqual(leadsPlate);
    expect(plates()).toContainEqual(emptiedPlate);
    const left = without("a", "c", "c1");

    scene.sync(inputOf({ ...talking, agents: left }));

    expect(plans()).toBe(1);
    expect(plates()).toContainEqual(leadsPlate);
    expect(plates()).toContainEqual(emptiedPlate);

    scene.sync(
      inputOf({ ...talking, agents: [...left, agent("t", "hq", 30)] }),
    );

    expect(plans()).toBe(2);
    expect(roomOf("a1")).toBe(roomA);
    expect(plates()).toContainEqual({ owner: null, agents: ["a1", "a2"] });
    expect(plates().flatMap((plate) => plate.agents)).not.toContain("c");
    expect(plates().filter((plate) => plate.agents.length === 0)).toEqual([]);
  });

  it("gives a new HQ the manager's office at that plan, and the old one another desk", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const corner = seatIdIn(layoutOf(scene), "hq");
    const founder = agent("founder", null, 1);

    scene.sync(inputOf({ ...PICTURE, agents: [...EVERYONE, founder] }));

    expect(seatIdIn(layoutOf(scene), "founder")).toBe(corner);
    expect(seatIdIn(layoutOf(scene), "hq")).not.toBe(corner);
  });

  it("holds the spare desk of a new room for that team", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const joiners = ["a3", "a4", "a5"].map((id, index) =>
      agent(id, "a", 30 + index),
    );
    const loners = Array.from({ length: 10 }, (_, index) =>
      agent(`o${index}`, "nobody", 40 + index),
    );
    const agents = [...EVERYONE, ...joiners, ...loners];
    const named = [...ALL_TEAMS_TALKING, ...loners.map((one) => one.id)];

    scene.sync(inputOf({ ...PICTURE, agents, named }));

    const layout = layoutOf(scene);
    const newRoom = layout.desks.get("a4")?.roomId;
    expect(newRoom).not.toBe(layout.desks.get("a")?.roomId);
    const seats = [...layout.seats.values()].filter(
      (seat) => seat.roomId === newRoom,
    );
    const sitting = [...layout.desks.values()].filter(
      (desk) => desk.roomId === newRoom,
    );
    expect(seats.length - sitting.length).toBe(1);
    expect(sitting.every((desk) => desk.agentId.startsWith("a"))).toBe(true);
  });

  it("leaves a departed HQ's office empty for an arrival with no team", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const corner = seatIdIn(layoutOf(scene), "hq");
    const loner = agent("o", "nobody", 30);

    scene.sync(
      inputOf({
        ...PICTURE,
        agents: [...without("hq"), loner],
        named: [...ALL_TEAMS_TALKING, "o"],
      }),
    );

    const layout = layoutOf(scene);
    expect(seatIdIn(layout, "o")).not.toBe(corner);
    // Nobody is HQ now, so the office is nobody's.
    expect(
      layout.signs.find((sign) => sign.text === "HQ")?.ownerAgentId,
    ).toBeNull();
  });

  describe("a second root that becomes HQ", () => {
    const second = agent("r", null, 20);
    const withSecond: Picture = {
      ...PICTURE,
      agents: [...EVERYONE, second],
      named: [...ALL_TEAMS_TALKING, "r"],
    };
    const headless: Picture = {
      ...withSecond,
      agents: [...without("hq"), second],
    };

    it("moves into the manager's office at the next plan", () => {
      const first = view.plan(planInput(withSecond, null, new Map()));

      const next = view.plan(planInput(headless, first, new Map()));

      expect(seatIdIn(next, "r")).toBe(seatIdIn(first, "hq"));
    });

    it("keeps its own desk while a waking agent is in the office", () => {
      const first = view.plan(planInput(withSecond, null, new Map()));
      const corner = seatIdIn(first, "hq");

      const next = view.plan(
        planInput(headless, first, new Map([[corner, "s"]])),
      );

      expect(seatIdIn(next, "r")).toBe(seatIdIn(first, "r"));
    });
  });

  it("never gives the manager's office to an arrival", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const corner = seatIdIn(layoutOf(scene), "hq");
    const agents = [...without("hq"), agent("t", "a", 30)];

    scene.sync(inputOf({ ...PICTURE, agents }));

    expect(seatIdIn(layoutOf(scene), "t")).not.toBe(corner);
  });

  it("plans again for somebody back to a desk a waking agent took", () => {
    const { scene, plans } = sceneCounting(view);
    // Enough quiet agents that waking them all fills every free desk.
    const sleepers = Array.from({ length: 30 }, (_, index) =>
      agent(`z${index}`, "hq", 40 + index),
    );
    const everyone = [...EVERYONE, ...sleepers];
    const picture: Picture = { ...PICTURE, agents: everyone };
    scene.sync(inputOf(picture));
    const gone = placesOf(scene, everyone).get("a2");
    const stayed = everyone.filter((one) => one.id !== "a2");
    scene.sync(inputOf({ ...picture, agents: stayed }));
    const woken: Picture = {
      ...picture,
      agents: stayed,
      statusById: new Map(sleepers.map((one) => [one.id, "working"])),
    };
    scene.sync(inputOf(woken));
    const taker = sleepers.find(
      (one) =>
        placesOf(scene, [one]).get(one.id)?.x === gone?.x &&
        placesOf(scene, [one]).get(one.id)?.y === gone?.y,
    );
    if (taker === undefined) throw new Error("expected a2's desk to be taken");
    expect(plans()).toBe(1);

    scene.sync(inputOf({ ...woken, agents: everyone }));

    expect(plans()).toBe(2);
    const places = placesOf(scene, everyone);
    expect(places.get("a2")).not.toEqual(places.get(taker.id));
  });

  it("keeps the new HQ out of the manager's office while a waking agent is in it", () => {
    const first = view.plan(planInput(PICTURE, null, new Map()));
    const corner = seatIdIn(first, "hq");
    const founder = agent("founder", null, 1);

    const next = view.plan(
      planInput(
        { ...PICTURE, agents: [...EVERYONE, founder] },
        first,
        new Map([[corner, "s"]]),
      ),
    );

    expect(seatIdIn(next, "founder")).not.toBe(corner);
    expect(next.signs.find((sign) => sign.text === "HQ")?.ownerAgentId).toBe(
      "founder",
    );
  });
});

function planInput(
  picture: Picture,
  previous: OfficeLayout | null,
  occupancy: ReadonlyMap<string, string>,
): OfficePlanInput {
  return {
    agents: picture.agents,
    partition: partitionOf(picture),
    activityById: picture.activity,
    occupancy,
    needsCapacity: [],
    viewport: { width: 1040, height: 700 },
    previous,
  };
}

describe("Mission control: who keeps which console", () => {
  const view = OFFICE_VIEWS["mission-control"];

  function swapped(layout: OfficeLayout): ReadonlyMap<string, string> {
    return new Map([
      [seatIdIn(layout, "a1"), "a2"],
      [seatIdIn(layout, "a2"), "a1"],
    ]);
  }

  it("goes by the seat book first", () => {
    const first = view.plan(planInput(PICTURE, null, new Map()));

    const next = view.plan(planInput(PICTURE, first, swapped(first)));

    expect(seatIdIn(next, "a2")).toBe(seatIdIn(first, "a1"));
    expect(seatIdIn(next, "a1")).toBe(seatIdIn(first, "a2"));
  });

  it("goes by the last plan for anybody the book does not name", () => {
    const first = view.plan(planInput(PICTURE, null, new Map()));
    const moved = view.plan(planInput(PICTURE, first, swapped(first)));

    const next = view.plan(planInput(PICTURE, moved, new Map()));

    expect(seatIdIn(next, "a1")).toBe(seatIdIn(moved, "a1"));
    expect(seatIdIn(next, "a2")).toBe(seatIdIn(moved, "a2"));
  });

  it("gives a console to one agent, and an agent one console", () => {
    const first = view.plan(planInput(PICTURE, null, new Map()));
    const taken = seatIdIn(first, "a1");

    const next = view.plan(planInput(PICTURE, first, new Map([[taken, "a2"]])));

    expect(seatIdIn(next, "a2")).toBe(taken);
    const seatIds = [...next.desks.values()].map((desk) => desk.seatId);
    expect(new Set(seatIds).size).toBe(EVERYONE.length);
  });
});

describe("a history source that is still behind", () => {
  it("is planned for again once it has caught up", () => {
    const { scene, plans } = sceneCounting(OFFICE_VIEWS.floor);
    scene.sync(inputOf(PICTURE));
    const grown: Picture = {
      ...PICTURE,
      agents: [...EVERYONE, agent("t", "hq", 30)],
    };

    scene.sync({ ...inputOf(grown), feedSettled: false });
    scene.sync(inputOf(grown));

    expect(plans()).toBe(3);
  });
});

describe("Towers view: a team arriving together", () => {
  function roomsAfterArrival(gone: ReadonlyArray<string>, count: number) {
    const { scene } = sceneCounting(OFFICE_VIEWS.towers);
    scene.sync(inputOf(PICTURE));
    const teamRoom = layoutOf(scene).desks.get("a")?.roomId;
    const freed = gone.map((id) => seatIdIn(layoutOf(scene), id));
    scene.sync(inputOf({ ...PICTURE, agents: without(...gone) }));
    const arrivals = Array.from({ length: count }, (_, index) =>
      agent(`new-${index}`, "a", 30 + index),
    );
    scene.sync(
      inputOf({ ...PICTURE, agents: [...without(...gone), ...arrivals] }),
    );
    const desks = arrivals.map((one) => layoutOf(scene).desks.get(one.id));
    return { teamRoom, freed, desks };
  }

  it("takes the desks its team has free first, then a room of its own", () => {
    const { teamRoom, freed, desks } = roomsAfterArrival(["a2"], 3);

    expect(desks[0]?.seatId).toBe(freed[0]);
    expect(desks[0]?.roomId).toBe(teamRoom);
    expect(desks[1]?.roomId).not.toBe(teamRoom);
    expect(desks[1]?.roomId).not.toBeNull();
    expect(desks[2]?.roomId).toBe(desks[1]?.roomId);
  });

  it("sits together in one new room where its team has none free", () => {
    const { teamRoom, desks } = roomsAfterArrival([], 3);

    const rooms = new Set(desks.map((desk) => desk?.roomId));
    expect(rooms.size).toBe(1);
    expect(rooms).not.toContain(teamRoom);
    expect(rooms).not.toContain(null);
  });
});

describe("City view: heights follow the messages", () => {
  const view = OFFICE_VIEWS.city;

  function cityOf(layout: OfficeLayout) {
    const city = readCityFrozen(layout);
    if (city === null) throw new Error("expected City's frozen packing");
    return city;
  }

  function storeysOf(layout: OfficeLayout, agentId: string) {
    return cityOf(layout).storeysBySeatId.get(seatIdIn(layout, agentId));
  }

  function footOf(layout: OfficeLayout, agentId: string) {
    const desk = layout.desks.get(agentId);
    const box = desk?.hitBox;
    if (box === undefined || box === null) throw new Error("expected a box");
    return {
      tile: desk?.deskTile,
      x: box.x,
      bottom: box.y + box.height,
    };
  }

  function withMessages(agentId: string, count: number): Picture {
    return { ...PICTURE, activity: new Map([[agentId, count]]) };
  }

  it.each([
    [0, 3],
    [3, 3],
    [4, 4],
    [23, 8],
    [24, 9],
    [100, 14],
  ])("stands %i messages %i storeys high", (messages, storeys) => {
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(withMessages("b1", messages)));

    expect(storeysOf(layoutOf(scene), "b1")).toBe(storeys);
  });

  it("grows and shrinks a building on its own foot without a plan", () => {
    const { scene, plans } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const low = footOf(layoutOf(scene), "b1");
    const lowTop = layoutOf(scene).desks.get("b1")?.hitBox?.height;
    const version = scene.frame(0, EVERYWHERE).staticVersion;
    if (lowTop === undefined) throw new Error("expected a box");

    scene.sync(inputOf(withMessages("b1", 100)));

    expect(storeysOf(layoutOf(scene), "b1")).toBe(14);
    expect(scene.frame(0, EVERYWHERE).staticVersion).toBe(version);
    expect(footOf(layoutOf(scene), "b1")).toEqual(low);
    expect(layoutOf(scene).desks.get("b1")?.hitBox?.height).toBeGreaterThan(
      lowTop,
    );

    scene.sync(inputOf(PICTURE));

    expect(storeysOf(layoutOf(scene), "b1")).toBe(3);
    expect(layoutOf(scene).desks.get("b1")?.hitBox?.height).toBe(lowTop);
    expect(plans()).toBe(1);
  });

  it("answers the layout it was given when no height changed", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const before = layoutOf(scene);

    scene.sync(inputOf(PICTURE));

    expect(layoutOf(scene)).toBe(before);
  });

  it("draws and finds a redressed building as one planned that tall", () => {
    const tall = withMessages("b1", 100);
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    scene.frame(2, EVERYWHERE);
    scene.sync(inputOf(tall));
    const mounted = new OfficeScene(view, null);
    mounted.sync(inputOf(tall));

    expect(scene.locate("b1")).toEqual(mounted.locate("b1"));
    expect(scene.frame(2, EVERYWHERE).floor).toEqual(
      mounted.frame(2, EVERYWHERE).floor,
    );
    expect(scene.frame(2, EVERYWHERE).world).toEqual(
      mounted.frame(2, EVERYWHERE).world,
    );
    const box = layoutOf(scene).desks.get("b1")?.hitBox;
    if (box === undefined || box === null) throw new Error("expected a box");
    const roof = { x: box.x + box.width / 2, y: box.y + 2 };
    expect(scene.hitTest(roof)).toBe("b1");
  });

  it("flies a message from the roof as it now stands", () => {
    const tall = withMessages("b1", 100);
    const sending = (picture: Picture): OfficeSceneInput => ({
      ...inputOf(picture),
      reducedMotion: false,
      pulseKey: "row-1",
      pulse: {
        kind: "edge",
        edgeId: "b1<->hq",
        pulseKind: "request",
        fromAgentId: "b1",
        toAgentId: "hq",
      },
    });
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    scene.sync(sending(tall));
    scene.tick(50);
    const mounted = new OfficeScene(view, null);
    mounted.sync(inputOf(tall));
    mounted.sync(sending(tall));
    mounted.tick(50);

    const flying = (of: OfficeScene) =>
      of
        .frame(2, EVERYWHERE)
        .overlay.filter((drawable) => drawable.kind === "envelope");
    expect(flying(mounted)).toHaveLength(1);
    expect(flying(scene)).toEqual(flying(mounted));
  });

  it("moves the spire without a plan when the HQ leaves a second root", () => {
    const second = agent("r", null, 20);
    const busy = new Map([
      ["hq", 100],
      ["r", 100],
    ]);
    const { scene, plans } = sceneCounting(view);
    scene.sync(
      inputOf({ ...PICTURE, agents: [...EVERYONE, second], activity: busy }),
    );

    scene.sync(
      inputOf({
        ...PICTURE,
        agents: [...without("hq"), second],
        activity: busy,
      }),
    );

    expect(plans()).toBe(1);
    const layout = layoutOf(scene);
    expect([...cityOf(layout).spireSeatIds]).toEqual([seatIdIn(layout, "r")]);
  });

  it("keeps the tallest skyline inside the world", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const world = scene.worldSize();
    scene.sync(
      inputOf({
        ...PICTURE,
        activity: new Map(EVERYONE.map((one) => [one.id, 10_000])),
      }),
    );

    expect(scene.worldSize()).toEqual(world);
    for (const desk of layoutOf(scene).desks.values()) {
      expect(desk.hitBox?.y).toBeGreaterThanOrEqual(0);
    }
  });

  it("moves the spire to a new HQ and lowers the old one", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const corner = seatIdIn(layoutOf(scene), "hq");
    expect([...cityOf(layoutOf(scene)).spireSeatIds]).toEqual([corner]);

    scene.sync(
      inputOf({
        ...PICTURE,
        agents: [...EVERYONE, agent("founder", null, 1)],
      }),
    );

    const layout = layoutOf(scene);
    expect([...cityOf(layout).spireSeatIds]).toEqual([
      seatIdIn(layout, "founder"),
    ]);
    expect(seatIdIn(layout, "hq")).not.toBe(corner);
    expect(storeysOf(layout, "hq")).toBe(3);
    // The block it left is not lettered with its name any more.
    expect(layout.rooms.filter((room) => room.name === "hq")).toHaveLength(1);
  });

  it("gives a crowd of arrivals no departed HQ's lot", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const corner = seatIdIn(layoutOf(scene), "hq");
    const loners = Array.from({ length: 60 }, (_, index) =>
      agent(`o${index}`, "nobody", 40 + index),
    );

    scene.sync(inputOf({ ...PICTURE, agents: [...without("hq"), ...loners] }));

    const layout = layoutOf(scene);
    for (const one of loners) {
      expect(seatIdIn(layout, one.id)).not.toBe(corner);
    }
  });

  it("gives an arrival no HQ's lot", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputOf(PICTURE));
    const corner = seatIdIn(layoutOf(scene), "hq");

    scene.sync(
      inputOf({
        ...PICTURE,
        agents: [...without("hq"), agent("t", "a", 30)],
      }),
    );

    expect(seatIdIn(layoutOf(scene), "t")).not.toBe(corner);
  });
});
