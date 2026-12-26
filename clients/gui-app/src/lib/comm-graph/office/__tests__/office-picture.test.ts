import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useCommGraphTimelineProjection } from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { commGraphNamedAgentIds } from "@/lib/comm-graph/comm-graph-picture";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";
import {
  partitionOfficePopulation,
  type OfficePopulation,
} from "@/lib/comm-graph/office/office-population";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import type { OfficeViewId } from "@/lib/comm-graph/office/office-view-vocabulary";
import { officeAgent } from "@/lib/comm-graph/office/__tests__/office-agent-fixtures";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import {
  OFFICE_TILE,
  type OfficeAgentInput,
  type OfficeAgentStatus,
  type OfficeLayout,
  type OfficeRect,
  type OfficeSceneInput,
  type OfficeSeat,
} from "@/lib/comm-graph/office/office-types";
import { readCityFrozen } from "@/lib/comm-graph/office/views/isometric/iso-plan-core";
import {
  OFFICE_VIEW_IDS,
  OFFICE_VIEWS,
  type OfficeDeskState,
  type OfficePlanInput,
  type OfficeView,
} from "@/lib/comm-graph/office/views/office-view";
import { frozenOf } from "@/lib/comm-graph/office/views/mission-control/mission-control-plan";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

function agent(
  id: string,
  parentId: string | null,
  createdAt: number,
): OfficeAgentInput {
  return officeAgent({ id, parentId, createdAt });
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
  return shownOfficePopulation({
    agents: picture.agents,
    namedAgentIds: new Set(picture.named),
  });
}

function inputOf(picture: Picture): OfficeSceneInput {
  return {
    agents: picture.agents,
    recordedAgents: picture.agents,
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

  it("renames a room after who still sits in it, and gives it up when empty, without a plan", () => {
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

    it("moves into the manager's office when it is planned", () => {
      const first = view.plan(planInput(withSecond, null, new Map()));

      const next = view.plan(planInput(headless, first, new Map()));

      expect(seatIdIn(next, "r")).toBe(seatIdIn(first, "hq"));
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

  it("gives the second root the corner office and the spire at one plan when the HQ leaves", () => {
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

    expect(plans()).toBe(2);
    const layout = layoutOf(scene);
    expect(layout.desks.get("r")?.manager).toBe(true);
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
    // The lot it left is nobody's, so it no longer reads as its name.
    expect(
      layout.rooms.find((room) => room.rootAgentId === "unattributed/hq/hq")
        ?.name,
    ).toBe("Solo lots");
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

/**
 * Two computers. On the first: an HQ, a team with a team inside it, a second
 * team, a solo, and a second root with one report. On the second: an HQ, a
 * team and a solo.
 */
function onHost(
  hostId: string,
  id: string,
  parentId: string | null,
  createdAt: number,
): OfficeAgentInput {
  return officeAgent({ id, parentId, createdAt, hostId });
}

const FEED_AGENTS = [
  onHost("h1", "hq", null, 10),
  onHost("h1", "a", "hq", 11),
  onHost("h1", "a1", "a", 12),
  onHost("h1", "sub", "a", 13),
  onHost("h1", "sub1", "sub", 14),
  onHost("h1", "b", "hq", 15),
  onHost("h1", "b1", "b", 16),
  onHost("h1", "s", "hq", 17),
  onHost("h1", "r", null, 20),
  onHost("h1", "r1", "r", 21),
  onHost("h2", "k", null, 30),
  onHost("h2", "c", "k", 31),
  onHost("h2", "c1", "c", 32),
  onHost("h2", "t", "k", 33),
];

function position(
  ids: ReadonlyArray<string>,
  named: ReadonlyArray<string>,
  activity: ReadonlyArray<readonly [string, number]>,
): Picture {
  return {
    agents: FEED_AGENTS.filter((one) => ids.includes(one.id)),
    named,
    activity: new Map(activity),
    statusById: new Map(),
  };
}

const EARLY = position(
  ["hq", "a", "a1", "s", "k", "t"],
  ["a1", "t"],
  [["a1", 2]],
);
const JOINED = position(
  ["hq", "a", "a1", "sub", "sub1", "s", "b", "b1", "k", "t", "c", "c1"],
  ["a1", "sub1", "b1", "t", "c1"],
  [
    ["a1", 4],
    ["b1", 9],
  ],
);
const FULL = position(
  FEED_AGENTS.map((one) => one.id),
  ["a1", "sub1", "b1", "r1", "t", "c1"],
  [
    ["a1", 24],
    ["r1", 4],
  ],
);
/** The HQ, the first team's lead and the first solo have gone. */
const THINNED = position(
  ["a1", "sub", "sub1", "b", "b1", "r", "r1", "k", "t", "c", "c1"],
  ["a1", "sub1", "r1", "t", "c1"],
  [
    ["a1", 100],
    ["r1", 4],
  ],
);
const FEED = [EARLY, JOINED, FULL, THINNED];

function feedInput(picture: Picture): OfficeSceneInput {
  return { ...inputOf(picture), recordedAgents: FEED_AGENTS };
}

function sceneThrough(
  view: OfficeView,
  pictures: ReadonlyArray<Picture>,
): OfficeScene {
  const scene = new OfficeScene(view, null);
  for (const picture of pictures) scene.sync(feedInput(picture));
  return scene;
}

/** What the office says about who is where, wherever it has put them. */
function saidBy(scene: OfficeScene, picture: Picture) {
  const layout = layoutOf(scene);
  const lettering = layout.signs.filter((sign) =>
    ["hq-board", "plate", "board", "room", "pod"].includes(sign.kind),
  );
  const city = readCityFrozen(layout);
  return {
    plates: new Set(
      lettering
        .filter(
          (sign) => sign.kind === "hq-board" || sign.ownerAgentId !== null,
        )
        .map((sign) =>
          JSON.stringify([
            sign.kind,
            sign.ownerAgentId,
            sign.text,
            [...sign.agentIds].sort(),
          ]),
        ),
    ),
    solos: new Set(
      lettering
        .filter((sign) => sign.kind === "plate" && sign.ownerAgentId === null)
        .flatMap((sign) => sign.agentIds),
    ),
    // Campus writes how many solos a room has, and no roster.
    soloCount: lettering
      .filter((sign) => sign.kind === "plate" && sign.ownerAgentId === null)
      .reduce((sum, sign) => sum + Number(/\d+/.exec(sign.text)?.[0] ?? 0), 0),
    heads: partitionOf(picture).hosts.map(({ hqAgentId }) => {
      if (hqAgentId === null) return null;
      const desk = layout.desks.get(hqAgentId);
      return {
        hqAgentId,
        inHeadsPlace: desk?.manager,
        kind: desk?.kind,
        spire: city?.spireSeatIds.has(seatIdIn(layout, hqAgentId)),
      };
    }),
    storeys: picture.agents.map((one) => [
      one.id,
      city?.storeysBySeatId.get(seatIdIn(layout, one.id)),
    ]),
  };
}

describe.each(OFFICE_VIEW_IDS)(
  "%s view: one position, however it is reached",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];

    it.each([
      ["before anybody else joined", 0],
      ["before the last arrivals", 1],
      ["after some have gone", 3],
    ])("says the same %s", (_where, index) => {
      const picture = FEED[index];
      const opened = saidBy(sceneThrough(view, [picture]), picture);

      const playedOn = sceneThrough(view, FEED.slice(0, index + 1));
      // Everybody there at an earlier position is there at FULL too, so this
      // way back is past arrivals and makes no plan.
      const steppedBack = sceneThrough(view, [EARLY, JOINED, FULL, picture]);

      expect(saidBy(playedOn, picture)).toEqual(opened);
      expect(saidBy(steppedBack, picture)).toEqual(opened);
    });
  },
);

describe.each(OFFICE_VIEW_IDS)(
  "%s view: a plate changes, no desk moves",
  (viewId) => {
    // Members leave and every team keeps its side of the quiet stack. City
    // writes no roster, so there it is a lead that leaves.
    const members = ["a1", "sub1", "s", "t"];
    const leaving: Record<OfficeViewId, ReadonlyArray<string>> = {
      floor: members,
      towers: members,
      building: members,
      "mission-control": members,
      campus: members,
      city: ["a", "s", "t"],
    };

    it("keeps every desk while the lettering follows who is there", () => {
      const named = ["a1", "sub", "b1", "r1", "c1"];
      const before = { ...FULL, named };
      const after: Picture = {
        ...before,
        agents: before.agents.filter(
          (one) => !leaving[viewId].includes(one.id),
        ),
      };
      const { scene, plans } = sceneCounting(OFFICE_VIEWS[viewId]);
      scene.sync(feedInput(before));
      const desks = new Map(layoutOf(scene).desks);
      const signs = layoutOf(scene).signs;

      scene.sync(feedInput(after));

      expect(plans()).toBe(1);
      expect(layoutOf(scene).desks).toEqual(desks);
      expect(layoutOf(scene).signs).not.toEqual(signs);
    });
  },
);

describe.each(["towers", "building", "mission-control", "city"] as const)(
  "%s view: the head's seat is taken at once",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];
    const next = agent("r", null, 20);
    const report = agent("r1", "r", 21);
    const older = agent("older", null, 5);
    const olderReport = agent("older1", "older", 6);
    const before: Picture = {
      ...PICTURE,
      agents: [...EVERYONE, next, report],
      named: [...ALL_TEAMS_TALKING, "r1"],
    };
    const headless: Picture = {
      ...before,
      agents: [...without("hq"), next, report],
    };

    function inHeadsPlace(scene: OfficeScene): ReadonlyArray<string> {
      return [...layoutOf(scene).desks.values()]
        .filter((desk) => desk.manager)
        .map((desk) => desk.agentId);
    }

    it("seats the next root there on the sync the HQ leaves, at one plan", () => {
      const { scene, plans } = sceneCounting(view);
      scene.sync(inputOf(before));
      expect(inHeadsPlace(scene)).toEqual(["hq"]);

      scene.sync(inputOf(headless));

      expect(layoutOf(scene).desks.get("r")?.manager).toBe(true);
      expect(plans()).toBe(2);
      scene.sync(inputOf(headless));
      expect(plans()).toBe(2);
    });

    it("moves the head twice at most when an older root's record is late", () => {
      const { scene, plans } = sceneCounting(view);
      scene.sync(inputOf(before));
      scene.sync(inputOf(headless));
      const late: Picture = {
        ...headless,
        agents: [...headless.agents, older, olderReport],
        named: [...headless.named, "older1"],
      };

      scene.sync(inputOf(late));

      expect(layoutOf(scene).desks.get("older")?.manager).toBe(true);
      expect(layoutOf(scene).desks.get("r")?.manager).toBe(false);
      expect(plans()).toBe(3);
      scene.sync(inputOf(late));
      expect(plans()).toBe(3);
    });
  },
);

describe.each(["towers", "building", "mission-control", "city"] as const)(
  "%s view: an HQ with nobody under it",
  (viewId) => {
    it("is replaced in its seat by the next root, at one plan", () => {
      // Nobody changes side of the quiet stack when this HQ goes: the only
      // thing owed is its seat.
      const next = agent("r", null, 20);
      const report = agent("r1", "r", 21);
      const before: Picture = {
        ...PICTURE,
        agents: [HQ, next, report],
        named: ["r1"],
      };
      const { scene, plans } = sceneCounting(OFFICE_VIEWS[viewId]);
      scene.sync(inputOf(before));

      scene.sync(inputOf({ ...before, agents: [next, report] }));

      expect(layoutOf(scene).desks.get("r")?.manager).toBe(true);
      expect(plans()).toBe(2);
    });
  },
);

describe.each(["towers", "building", "mission-control"] as const)(
  "%s view: a host with no root yet",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];

    it("has a corner office already, and the root takes it", () => {
      // `a`'s own parent is not here yet, so nobody on this host is its HQ.
      const rootless: Picture = { ...PICTURE, agents: without("hq") };
      const { scene, plans } = sceneCounting(view);
      scene.sync(inputOf(rootless));
      expect(
        [...layoutOf(scene).desks.values()].filter((desk) => desk.manager),
      ).toEqual([]);
      const corners = () =>
        [...layoutOf(scene).seats.values()].filter((seat) => seat.manager);
      const offices = corners().map((seat) => seat.seatId);

      scene.sync(inputOf(PICTURE));

      expect(layoutOf(scene).desks.get("hq")?.manager).toBe(true);
      expect(offices).toContain(seatIdIn(layoutOf(scene), "hq"));
      expect(plans()).toBe(2);
    });
  },
);

describe("City view: a district with no root yet", () => {
  it("gets an HQ lot when the root arrives, at one plan, and no other", () => {
    // `a`'s own parent is not here yet, so nobody on this host is its HQ.
    const rootless = without("hq");
    const { scene, plans } = sceneCounting(OFFICE_VIEWS.city);
    scene.sync(inputOf({ ...PICTURE, agents: rootless }));
    const headsLots = () =>
      [...layoutOf(scene).desks.values()]
        .filter((desk) => desk.manager)
        .map((desk) => desk.agentId);
    expect(headsLots()).toEqual([]);
    // The lot and the tile, not the point on screen: a district that takes a
    // block in may be drawn from another origin.
    const lots = () =>
      rootless.map(({ id }) => {
        const desk = layoutOf(scene).desks.get(id);
        return [id, desk?.seatId, desk?.deskTile];
      });
    const before = lots();

    scene.sync(inputOf(PICTURE));

    expect(headsLots()).toEqual(["hq"]);
    expect(lots()).toEqual(before);
    expect(plans()).toBe(2);
  });
});

describe.each(["towers", "mission-control", "city"] as const)(
  "%s view: a feed that catches up",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];
    // Both older than anybody in the office, so a floor planned from scratch
    // would seat them ahead of people already at their desks.
    const olderSolo = agent("early", "hq", 2);
    const olderWorker = agent("a0", "a", 3);
    const recorded = [...EVERYONE, olderSolo, olderWorker];

    function catchingUp(
      agents: ReadonlyArray<OfficeAgentInput>,
      task: ReadonlyArray<OfficeAgentInput>,
      feedSettled: boolean,
    ): OfficeSceneInput {
      return {
        ...inputOf({ ...PICTURE, agents }),
        // The store hands over a new list on every change, the same agents in
        // it or not.
        recordedAgents: [...task],
        feedSettled,
      };
    }

    it.each([
      ["a solo the task already had", olderSolo],
      ["an older worker of a full team", olderWorker],
    ])("moves nobody for %s", (_who, joiner) => {
      const { scene } = sceneCounting(view);
      scene.sync(catchingUp(EVERYONE, recorded, true));
      const before = placesOf(scene, EVERYONE);
      scene.sync(catchingUp(EVERYONE, recorded, false));
      scene.sync(catchingUp([...EVERYONE, joiner], recorded, false));

      scene.sync(catchingUp([...EVERYONE, joiner], recorded, true));

      expect(placesOf(scene, EVERYONE)).toEqual(before);
    });

    it("plans from scratch once the task has gained an agent", () => {
      const joined = [...EVERYONE, olderWorker];
      const { scene } = sceneCounting(view);
      scene.sync(catchingUp(EVERYONE, EVERYONE, true));
      scene.sync(catchingUp(joined, joined, false));

      scene.sync(catchingUp(joined, joined, true));

      const opened = new OfficeScene(view, null);
      opened.sync(catchingUp(joined, joined, true));
      expect(placesOf(scene, joined)).toEqual(placesOf(opened, joined));
    });
  },
);

describe("Floor view: cabin lettering follows who is at the desks", () => {
  // One cabin for `boss` and everybody under them: two leads with a pod each,
  // a third pod inside the first, and one report with nobody of their own.
  const family = [
    agent("boss", null, 1),
    agent("east", "boss", 2),
    agent("east1", "east", 3),
    agent("inner", "east", 4),
    agent("inner1", "inner", 5),
    agent("west", "boss", 6),
    agent("west1", "west", 7),
    agent("lone", "boss", 8),
  ];
  const neighbours = [agent("other", null, 9), agent("other1", "other", 10)];
  const task = [...family, ...neighbours];

  function after(leavers: ReadonlyArray<string>) {
    const { scene, plans } = sceneCounting(OFFICE_VIEWS.floor);
    const showing = (agents: ReadonlyArray<OfficeAgentInput>) => ({
      ...inputOf({ ...PICTURE, agents, named: [] }),
      recordedAgents: task,
    });
    scene.sync(showing(task));
    const planned = layoutOf(scene);
    scene.sync(showing(task.filter((one) => !leavers.includes(one.id))));
    expect(plans()).toBe(1);
    return { planned, layout: layoutOf(scene) };
  }

  function signsOf(layout: OfficeLayout) {
    return new Set(
      layout.signs
        .filter((sign) => sign.kind === "room" || sign.kind === "pod")
        .map((sign) => JSON.stringify([sign.kind, sign.text, sign.tile])),
    );
  }

  function cabinOf(layout: OfficeLayout, rootId: string) {
    const room = layout.rooms.find((one) => one.rootAgentId === rootId);
    if (room === undefined) throw new Error(`${rootId} has no cabin`);
    return room;
  }

  function podPlateOf(layout: OfficeLayout, leadId: string) {
    const pod = cabinOf(layout, "boss").pods.find(
      (one) => one.leadAgentId === leadId,
    );
    if (pod === undefined) throw new Error(`${leadId} has no pod`);
    return pod.plateTile;
  }

  const wallsOf = (layout: OfficeLayout) =>
    layout.rooms.map(({ bounds, pods }) => ({ bounds, pods }));

  it("names a cabin whose root left after the first of its people", () => {
    const { planned, layout } = after(["boss"]);

    const door = cabinOf(planned, "boss").signTile;
    const loneDesk = planned.desks.get("lone")?.deskTile;
    expect(cabinOf(layout, "boss").name).toBe("east");
    expect(signsOf(layout)).toEqual(
      new Set(
        [
          ["room", "east", door],
          // Every other family has its own sign, at its pod or its desk.
          ["room", "west", podPlateOf(planned, "west")],
          ["room", "lone", loneDesk],
          // A lead inside a family keeps the pod's plate.
          ["pod", "inner", podPlateOf(planned, "inner")],
          ["room", "other", cabinOf(planned, "other").signTile],
        ].map((sign) => JSON.stringify(sign)),
      ),
    );
    expect(wallsOf(layout)).toEqual(wallsOf(planned));
  });

  it("hangs no sign on a cabin everybody left", () => {
    const { planned, layout } = after(["other", "other1"]);

    expect(cabinOf(layout, "other").name).toBe("");
    expect(signsOf(layout)).toEqual(
      new Set(
        [
          ["room", "boss", cabinOf(planned, "boss").signTile],
          ["pod", "east", podPlateOf(planned, "east")],
          ["pod", "inner", podPlateOf(planned, "inner")],
          ["pod", "west", podPlateOf(planned, "west")],
        ].map((sign) => JSON.stringify(sign)),
      ),
    );
    expect(wallsOf(layout)).toEqual(wallsOf(planned));
  });
});

describe.each(["towers", "building", "mission-control", "city"] as const)(
  "%s view: a head's seat nobody has",
  (viewId) => {
    it("is not lent to anybody who wakes", () => {
      const sleepers = Array.from({ length: 30 }, (_, index) =>
        agent(`z${index}`, "hq", 40 + index),
      );
      const before: Picture = {
        ...PICTURE,
        agents: [HQ, ...sleepers],
        named: [],
      };
      const { scene } = sceneCounting(OFFICE_VIEWS[viewId]);
      scene.sync(inputOf(before));
      const headsPlace = placesOf(scene, [HQ]).get("hq");
      scene.sync(inputOf({ ...before, agents: sleepers }));

      scene.sync(
        inputOf({
          ...before,
          agents: sleepers,
          statusById: new Map(sleepers.map((one) => [one.id, "working"])),
        }),
      );

      for (const place of placesOf(scene, sleepers).values()) {
        expect(place).not.toEqual(headsPlace);
      }
    });
  },
);

describe.each([
  "towers",
  "building",
  "mission-control",
  "campus",
  "city",
] as const)("%s view: what a team's plate reads", (viewId) => {
  it("is the name of whoever leads it", () => {
    const { scene } = sceneCounting(OFFICE_VIEWS[viewId]);
    scene.sync(
      inputOf({
        ...PICTURE,
        agents: EVERYONE.map((one) => ({ ...one, name: `Name of ${one.id}` })),
      }),
    );

    const plates = layoutOf(scene).signs.filter(
      (sign) => sign.kind === "plate" && sign.ownerAgentId !== null,
    );
    expect(plates.map((plate) => plate.ownerAgentId)).toEqual(
      expect.arrayContaining(["a", "b", "c"]),
    );
    for (const plate of plates) {
      expect(plate.text).toBe(`Name of ${plate.ownerAgentId}`);
    }
  });
});

describe.each(["towers", "building"] as const)(
  "%s view: each computer's HQ board",
  (viewId) => {
    it("reads that computer's agents and is that HQ's", () => {
      const { scene } = sceneCounting(OFFICE_VIEWS[viewId]);
      scene.sync(feedInput(FULL));

      const boards = layoutOf(scene).signs.filter(
        (sign) => sign.kind === "hq-board",
      );
      expect(
        boards.map((board) => [board.ownerAgentId, [...board.agentIds].sort()]),
      ).toEqual([
        ["hq", ["a", "a1", "b", "b1", "hq", "r", "r1", "s", "sub", "sub1"]],
        ["k", ["c", "c1", "k", "t"]],
      ]);
    });
  },
);

/** Everybody in `agents` there and named, as a message would leave them. */
function allNamed(agents: ReadonlyArray<OfficeAgentInput>): Picture {
  return { ...PICTURE, agents, named: agents.map((one) => one.id) };
}

/** A scene of `viewId` that has been shown each of these in turn. */
function shownInTurn(
  viewId: OfficeViewId,
  steps: ReadonlyArray<ReadonlyArray<OfficeAgentInput>>,
) {
  const counting = sceneCounting(OFFICE_VIEWS[viewId]);
  for (const agents of steps) counting.scene.sync(inputOf(allNamed(agents)));
  return counting;
}

/** The same list with these agents now under somebody else. */
function reparented(
  agents: ReadonlyArray<OfficeAgentInput>,
  parents: Readonly<Record<string, string | null>>,
): ReadonlyArray<OfficeAgentInput> {
  return agents.map((one) =>
    one.id in parents ? { ...one, parentId: parents[one.id] } : one,
  );
}

/** Every sign of these kinds: what it reads, whose it is and where it hangs. */
function signsIn(scene: OfficeScene, kinds: ReadonlyArray<string>) {
  return layoutOf(scene)
    .signs.filter((sign) => kinds.includes(sign.kind))
    .map((sign) => [
      sign.kind,
      sign.text,
      sign.ownerAgentId,
      sign.tile.col,
      sign.tile.row,
      sign.widthTiles,
    ]);
}

function deskOf(scene: OfficeScene, agentId: string) {
  const desk = layoutOf(scene).desks.get(agentId);
  if (desk === undefined) throw new Error(`${agentId} has no desk`);
  return desk;
}

describe("Towers view: two groups in one room", () => {
  const teamB = [...TEAM_B, agent("b2", "b", 16)];
  const solos = [
    agent("s", "hq", 20),
    agent("x", "hq", 21),
    agent("t", "hq", 22),
  ];

  it("plates each group over its own desks, once", () => {
    const before = [HQ, ...TEAM_A, ...teamB, ...solos];
    // The bullpen's first solo joins team a, and one of team a and one of team
    // b move under `x`, who has no room of its own.
    const after = reparented(before, { s: "a", a2: "x", b1: "x" });

    const { scene } = shownInTurn("towers", [before, after]);

    expect(signsIn(scene, ["plate", "board"])).toEqual([
      ["plate", "hq", "hq", 3, 2, 2],
      // Team a's longer run; its shorter one, past `a2`, has no plate.
      ["plate", "a", "a", 3, 6, 4],
      ["plate", "x", "x", 7, 6, 2],
      ["plate", "b", "b", 10, 6, 5],
      ["board", "", "b", 15, 6, 1],
      // Laid out for the solos, so theirs although `s` sits first.
      ["plate", "Solo desks", null, 17, 6, 5],
      ["board", "", null, 22, 6, 1],
    ]);
  });

  it("gives a desk whose holder left to the plate before it", () => {
    const sub = [
      agent("p", "a", 3),
      agent("c", "p", 4),
      agent("d1", "a", 5),
      agent("d2", "a", 6),
      agent("d3", "a", 7),
    ];
    const before = [HQ, agent("a", "hq", 2), ...sub, agent("m", "a", 8)];
    const gone = ["p", "d1", "d2", "d3"];

    const { scene, plans } = shownInTurn("towers", [
      before,
      before.filter((one) => !gone.includes(one.id)),
    ]);

    expect(plans()).toBe(1);
    expect(signsIn(scene, ["plate"])).toEqual([
      ["plate", "hq", "hq", 3, 2, 2],
      ["plate", "a", "a", 3, 6, 4],
      ["plate", "Solo desks", null, 7, 6, 8],
    ]);
  });
});

describe("Campus view: two groups in one room", () => {
  // Eleven in team a, so the last three sit in a second room, and `c`, under
  // `p`, is in it.
  const team = [
    agent("a", "hq", 2),
    ...Array.from({ length: 8 }, (_, index) =>
      agent(`m${index}`, "a", 3 + index),
    ),
    agent("p", "a", 11),
    agent("c", "p", 12),
    agent("z", "a", 13),
  ];
  const before = [HQ, ...team];

  it("keeps the room its team's and counts the solo left in it", () => {
    const { scene } = shownInTurn("campus", [
      before,
      before.filter((one) => one.id !== "p"),
    ]);

    expect(signsIn(scene, ["plate"])).toEqual([
      ["plate", "hq", "hq", 7, 8, 2],
      ["plate", "a", "a", 2, 13, 2],
      ["plate", "a", "a", 13, 13, 2],
      // At the solo's own desk, clear of the room's title.
      ["plate", "Bullpen · 1 solos", null, 16, 15, 2],
    ]);
  });
});

describe("City view: a block that somebody else now sits first in", () => {
  it("keeps its team's title and hangs no plate for the solo", () => {
    const solo = [HQ, agent("x", "hq", 2), agent("w", "hq", 3)];
    const led = [...solo, agent("c0", "x", 4), agent("c1", "x", 5)];
    const moved = reparented(led, { c0: "hq" });

    const { scene } = shownInTurn("city", [solo, led, moved]);

    expect(signsIn(scene, ["plate"])).toEqual([
      ["plate", "hq", "hq", 8, 8, 2],
      ["plate", "x", "x", 12, 8, 2],
    ]);
  });
});

describe("Oblique views: desks that emptied are used again", () => {
  const leadB = [agent("b", "hq", 14), agent("b1", "b", 15)];
  const office = [HQ, ...TEAM_A, ...leadB];
  const withoutA = [HQ, ...leadB];

  function newTeam(lead: string, size: number, createdAt: number) {
    return [
      agent(lead, "hq", createdAt),
      ...Array.from({ length: size - 1 }, (_, index) =>
        agent(`${lead}${index}`, lead, createdAt + 1 + index),
      ),
    ];
  }

  it("seats a new team in the room a team left empty", () => {
    // The first takes the whole of the HQ's floor, so the next is left with
    // the live floor, where team a sat.
    const arrivals = [...newTeam("d", 8, 30), ...newTeam("e", 3, 50)];

    const { scene } = shownInTurn("towers", [
      office,
      withoutA,
      [...withoutA, ...arrivals],
    ]);

    expect(["e", "e0", "e1"].map((id) => deskOf(scene, id).deskTile)).toEqual([
      { col: 3, row: 7 },
      { col: 5, row: 7 },
      { col: 7, row: 7 },
    ]);
  });

  it("carves no room out of desks that are still in one", () => {
    const four = [HQ, ...TEAM_A, agent("a3", "a", 14)];
    const two = four.filter((one) => one.id !== "a2" && one.id !== "a3");
    const arrivals = [...newTeam("d", 8, 30), ...newTeam("e", 2, 50)];

    const { scene } = shownInTurn("towers", [four]);
    const stillInARoom = ["a2", "a3"].map((id) => deskOf(scene, id).deskTile);
    scene.sync(inputOf(allNamed(two)));

    scene.sync(inputOf(allNamed([...two, ...arrivals])));

    for (const id of ["e", "e0"]) {
      expect(stillInARoom).not.toContainEqual(deskOf(scene, id).deskTile);
    }
    expect(deskOf(scene, "e").roomId).toBe(deskOf(scene, "e0").roomId);
  });

  it("titles a room for whoever is left in it, and holds its desks for them", () => {
    // Team a's members move to team b as `a` leaves, and another joins b.
    const moved = [
      HQ,
      ...reparented([agent("a1", "a", 12), agent("a2", "a", 13)], {
        a1: "b",
        a2: "b",
      }),
      ...leadB,
      agent("b3", "b", 40),
    ];

    const { scene } = shownInTurn("towers", [office, moved]);

    expect(deskOf(scene, "b3").deskTile).toEqual({ col: 3, row: 7 });
    expect(deskOf(scene, "b3").roomId).toBe(deskOf(scene, "a1").roomId);
  });

  it("gives a newcomer the desk of somebody who left on the same sync", () => {
    const team = [HQ, ...TEAM_A];
    const { scene } = shownInTurn("towers", [team]);
    const freed = deskOf(scene, "a2").deskTile;

    scene.sync(
      inputOf(
        allNamed([
          ...team.filter((one) => one.id !== "a2"),
          agent("a9", "a", 30),
        ]),
      ),
    );

    expect(deskOf(scene, "a9").deskTile).toEqual(freed);
  });

  it("seats the last of a crowd at its new room's spare desk", () => {
    const small = [HQ, agent("a", "hq", 11), agent("a1", "a", 12)];
    // One takes the desk team a has spare, eight open a room, one is over.
    const crowd = Array.from({ length: 10 }, (_, index) =>
      agent(`n${index}`, "a", 30 + index),
    );

    const { scene } = shownInTurn("building", [small, [...small, ...crowd]]);

    expect(deskOf(scene, "n9").roomId).toBe(deskOf(scene, "n8").roomId);
  });
});

describe("City view: the lot of somebody who left", () => {
  it("goes to the next arrival of that team", () => {
    const team = [HQ, ...TEAM_A];
    const { scene } = shownInTurn("city", [team]);
    const freed = deskOf(scene, "a2").seatId;

    scene.sync(
      inputOf(
        allNamed([
          ...team.filter((one) => one.id !== "a2"),
          agent("a9", "a", 30),
        ]),
      ),
    );

    expect(deskOf(scene, "a9").seatId).toBe(freed);
  });
});

describe("Floor view: a sign that changes in one thing only", () => {
  it("renames the plate of a lead inside a family", () => {
    const family = [
      agent("boss", null, 1),
      agent("east", "boss", 2),
      agent("inner", "east", 3),
      agent("inner1", "inner", 4),
    ];
    const renamed = family.map((one) =>
      one.id === "inner" ? { ...one, name: "Renamed" } : one,
    );

    const { scene, plans } = shownInTurn("floor", [family, renamed]);

    expect(plans()).toBe(1);
    expect(
      layoutOf(scene)
        .signs.filter((sign) => sign.ownerAgentId === "inner")
        .map((sign) => sign.text),
    ).toEqual(["Renamed"]);
  });

  it("hands a cabin's sign to a successor of the same name", () => {
    const named = [agent("boss", null, 1), agent("lone", "boss", 2)].map(
      (one) => ({ ...one, name: "Worker" }),
    );

    const { scene, plans } = shownInTurn("floor", [named, named.slice(1)]);

    expect(plans()).toBe(1);
    expect(
      layoutOf(scene)
        .signs.filter((sign) => sign.kind === "room")
        .map((sign) => [sign.text, sign.ownerAgentId]),
    ).toEqual([["Worker", "lone"]]);
  });
});

describe("Mission control: the hall's lettering follows who is there", () => {
  const office = [
    HQ,
    ...TEAM_A,
    agent("a3", "a", 14),
    agent("b", "hq", 15),
    agent("b1", "b", 16),
  ];

  function podsOf(scene: OfficeScene) {
    return layoutOf(scene).rooms.flatMap((room) =>
      room.pods.map((pod) => [
        pod.leadAgentId,
        pod.bounds.col,
        pod.bounds.cols,
      ]),
    );
  }

  it("is named after the HQ", () => {
    const { scene } = shownInTurn("mission-control", [
      office.map((one) => ({ ...one, name: `Name of ${one.id}` })),
    ]);

    expect(layoutOf(scene).rooms.map((room) => room.name)).toEqual([
      "Name of hq",
    ]);
  });

  it("outlines only the consoles a team still has", () => {
    const { scene, plans } = shownInTurn("mission-control", [
      office,
      office.filter((one) => one.id !== "a3"),
    ]);

    expect(plans()).toBe(1);
    expect(podsOf(scene)).toEqual([
      ["a", 11, 6],
      ["a", 19, 2],
      ["b", 29, 6],
    ]);
  });

  it("takes a departed team's outline, reserve and floor tint away", () => {
    const { scene } = shownInTurn("mission-control", [office]);
    const tileUnderB = () =>
      scene
        .frame(2, EVERYWHERE)
        .floor.find(
          (drawable) =>
            drawable.kind === "sprite" &&
            drawable.x === 29 * OFFICE_TILE &&
            drawable.y === 8 * OFFICE_TILE,
        );
    const tinted = tileUnderB();

    scene.sync(
      inputOf(allNamed(office.filter((one) => !one.id.startsWith("b")))),
    );

    expect(podsOf(scene)).toEqual([["a", 11, 10]]);
    expect(tileUnderB()).not.toEqual(tinted);
  });

  it("tints a console for its holder's new team, also where no sign changes", () => {
    const settled = [...office, agent("s", "hq", 17)];
    // The first takes the team's spare console, the other one past the solo.
    const grown = [...settled, agent("x", "a", 20), agent("y", "a", 21)];
    const { scene } = shownInTurn("mission-control", [settled, grown]);
    const { deskTile, seatId } = deskOf(scene, "y");
    const teamAtDesk = () =>
      layoutOf(scene)
        .rooms.flatMap((room) => room.pods)
        .find((pod) => pod.bounds.col === deskTile.col)?.leadAgentId;
    const tileUnderDesk = () =>
      scene
        .frame(2, EVERYWHERE)
        .floor.find(
          (drawable) =>
            drawable.kind === "sprite" &&
            drawable.x === deskTile.col * OFFICE_TILE &&
            drawable.y === deskTile.row * OFFICE_TILE,
        );
    const signs = signsIn(scene, ["hq-board", "plate"]);
    const tinted = tileUnderDesk();
    expect(teamAtDesk()).toBe("a");

    scene.sync(inputOf(allNamed(reparented(grown, { y: "b" }))));

    expect(deskOf(scene, "y").seatId).toBe(seatId);
    expect(signsIn(scene, ["hq-board", "plate"])).toEqual(signs);
    expect(teamAtDesk()).toBe("b");
    expect(tileUnderDesk()).not.toEqual(tinted);
  });
});

describe("City view: the spire goes when nobody heads the computer", () => {
  it("comes off a head as busy as a building can stand tall", () => {
    const workers = [agent("w", "hq", 11), agent("w1", "hq", 12)];
    const busy = (agents: ReadonlyArray<OfficeAgentInput>): Picture => ({
      ...allNamed(agents),
      activity: new Map([["hq", 44]]),
    });
    const { scene, plans } = sceneCounting(OFFICE_VIEWS.city);
    scene.sync(inputOf(busy([HQ, ...workers])));
    expect(readCityFrozen(layoutOf(scene))?.spireSeatIds.size).toBe(1);

    scene.sync(inputOf(busy(workers)));

    expect(plans()).toBe(1);
    expect(readCityFrozen(layoutOf(scene))?.spireSeatIds.size).toBe(0);
  });
});

describe.each(["towers", "building"] as const)(
  "%s view: a building with every desk taken",
  (viewId) => {
    it("gives the old head the desk the new head just left", () => {
      // `r` is older than `hq`, and heads the computer once nobody is over it.
      const first = [
        agent("r", "hq", 0),
        HQ,
        ...Array.from({ length: 7 }, (_, index) =>
          agent(`s${index}`, "hq", 20 + index),
        ),
      ];
      const full = [
        ...first,
        ...Array.from({ length: 18 }, (_, index) =>
          agent(`n${index}`, "hq", 30 + index),
        ),
      ];
      const { scene } = shownInTurn(viewId, [first, full]);
      const left = deskOf(scene, "r").seatId;
      const { rows } = layoutOf(scene);

      scene.sync(inputOf(allNamed(reparented(full, { r: null }))));

      expect(deskOf(scene, "r").manager).toBe(true);
      expect(deskOf(scene, "hq").seatId).toBe(left);
      expect(layoutOf(scene).rows).toBe(rows);
    });
  },
);

describe("Towers view: a corner office with no head", () => {
  it("stays empty when every other desk is taken", () => {
    const first = Array.from({ length: 8 }, (_, index) =>
      agent(`s${index}`, "gone", 3 + index),
    );
    const full = [
      ...first,
      ...Array.from({ length: 18 }, (_, index) =>
        agent(`n${index}`, "gone", 20 + index),
      ),
    ];

    const { scene } = shownInTurn("towers", [
      first,
      full,
      [...full, agent("late", "gone", 90)],
    ]);

    expect(
      [...layoutOf(scene).desks.values()].filter((desk) => desk.manager),
    ).toEqual([]);
  });
});

describe("a history source that falls behind", () => {
  it("is planned from scratch when an agent it had moves to another parent", () => {
    const moved = reparented(EVERYONE, { a2: "b" });
    const behind = (
      agents: ReadonlyArray<OfficeAgentInput>,
      feedSettled: boolean,
    ) => ({ ...inputOf(allNamed(agents)), feedSettled });
    const { scene } = sceneCounting(OFFICE_VIEWS.towers);
    scene.sync(behind(EVERYONE, true));
    scene.sync(behind(moved, false));

    scene.sync(behind(moved, true));

    const opened = new OfficeScene(OFFICE_VIEWS.towers, null);
    opened.sync(behind(moved, true));
    expect(placesOf(scene, moved)).toEqual(placesOf(opened, moved));
  });
});

/**
 * The office at one position, on which EVERYONE is there and `newcomer` has
 * been given a place by a message ahead, or has been reached by it.
 */
function inputAhead(
  newcomer: OfficeAgentInput | null,
  reached: boolean,
): OfficeSceneInput {
  const agents = newcomer === null ? EVERYONE : [...EVERYONE, newcomer];
  const newcomerIds = newcomer === null ? [] : [newcomer.id];
  const drawnIds = reached ? newcomerIds : [];
  const shown = new Set([...EVERYONE.map((one) => one.id), ...drawnIds]);
  const named = ["a1", "b1"];
  return {
    ...inputOf({ ...PICTURE, agents }),
    visibleAgentIds: shown,
    partition: partitionOfficePopulation({
      agents,
      shownAgentIds: shown,
      namedAgentIds: new Set([...named, ...drawnIds]),
      aheadAgentIds: new Set([...named, ...newcomerIds]),
    }),
  };
}

/** What the office says of anybody, to somebody looking at it. */
function saidOfPeople(scene: OfficeScene) {
  const layout = layoutOf(scene);
  const city = readCityFrozen(layout);
  return {
    plates: layout.signs
      .flatMap((sign) =>
        sign.kind === "plate"
          ? [`${sign.text}|${sign.ownerAgentId}|${sign.agentIds.join()}`]
          : [],
      )
      .sort(),
    hqBoards: layout.signs
      .flatMap((sign) =>
        sign.kind === "hq-board"
          ? [
              `${sign.text}|${sign.ownerAgentId}|${sign.hostId}|${sign.agentIds.join()}`,
            ]
          : [],
      )
      .sort(),
    people: EVERYONE.map((one) => {
      const seatId = seatIdIn(layout, one.id);
      return {
        agentId: one.id,
        desk: layout.desks.get(one.id)?.kind,
        room: scene.whereabouts(one.id),
        storeys: city?.storeysBySeatId.get(seatId),
        spire: city?.spireSeatIds.has(seatId),
      };
    }),
  };
}

function isDrawn(scene: OfficeScene, agentId: string): boolean {
  return scene
    .frame(2, EVERYWHERE)
    .hitRegions.some((region) => region.agentId === agentId);
}

const NEWCOMERS = [
  { who: "a child of a shown solo", newcomer: agent("kid", "s", 40) },
  { who: "a member of a shown team", newcomer: agent("a3", "a", 41) },
  { who: "a member of a quiet team", newcomer: agent("c2", "c", 42) },
  {
    who: "a root on a computer nobody is on yet",
    newcomer: onHost("elsewhere", "far", null, 43),
  },
];

describe.each(OFFICE_VIEW_IDS)(
  "%s view: somebody only a message ahead names",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];

    it.each(NEWCOMERS)(
      "says nothing of $who until the message is reached",
      ({ newcomer }) => {
        const alone = inputAhead(null, false);
        const ahead = inputAhead(newcomer, false);
        const { scene } = sceneCounting(view);
        scene.sync(alone);
        const said = saidOfPeople(scene);
        const mounted = new OfficeScene(view, null);
        mounted.sync(ahead);

        scene.sync(ahead);

        expect(saidOfPeople(scene)).toEqual(said);
        expect(saidOfPeople(mounted)).toEqual(said);
        expect(isDrawn(scene, newcomer.id)).toBe(false);
        expect(isDrawn(mounted, newcomer.id)).toBe(false);
        const kept = seatIdIn(layoutOf(scene), newcomer.id);

        scene.sync(inputAhead(newcomer, true));

        expect(isDrawn(scene, newcomer.id)).toBe(true);
        // Where the HQ has a seat of its own, a root on an empty computer
        // moves to it; a member of a team the Building had put away comes out
        // of the quiet stack with it.
        const movesWhenReached =
          (newcomer.id === "far" &&
            ["towers", "building", "city"].includes(viewId)) ||
          (newcomer.id === "c2" && viewId === "building");
        expect(seatIdIn(layoutOf(scene), newcomer.id) === kept).toBe(
          !movesWhenReached,
        );
      },
    );

    it("keeps the very same layout for a newer message naming nobody new", () => {
      const ahead = inputAhead(agent("a3", "a", 41), false);
      const { scene } = sceneCounting(view);
      scene.sync(ahead);
      const before = layoutOf(scene);

      scene.sync(inputAhead(agent("a3", "a", 41), false));

      expect(layoutOf(scene)).toBe(before);
    });
  },
);

/** The office with `agents` given a place, of whom only `shownIds` are there. */
function inputShowing(
  agents: ReadonlyArray<OfficeAgentInput>,
  shownIds: ReadonlyArray<string>,
): OfficeSceneInput {
  const shown = new Set(shownIds);
  const named = new Set(agents.map((one) => one.id));
  return {
    ...inputOf({ ...PICTURE, agents }),
    visibleAgentIds: shown,
    partition: partitionOfficePopulation({
      agents,
      shownAgentIds: shown,
      namedAgentIds: named,
      aheadAgentIds: named,
    }),
  };
}

function idsOf(agents: ReadonlyArray<OfficeAgentInput>): string[] {
  return agents.map((one) => one.id);
}

describe("Building view: a room for people who are all still to come", () => {
  const joiners = ["a3", "a4", "a5"].map((id, index) =>
    agent(id, "a", 30 + index),
  );
  const joined = [...EVERYONE, ...joiners];

  it("keeps it through the next plan, and plates it when the first is shown", () => {
    const { scene, plans } = sceneCounting(OFFICE_VIEWS.building);
    scene.sync(inputShowing(EVERYONE, idsOf(EVERYONE)));
    scene.sync(inputShowing(joined, idsOf(EVERYONE)));
    const room = deskOf(scene, "a4").roomId;
    expect(room).not.toBe(deskOf(scene, "a").roomId);
    const plannedRooms = () =>
      layoutOf(scene).rooms.map((one) => one.rootAgentId);
    expect(plannedRooms()).not.toContain(room);
    const loner = officeAgent({ id: "o", parentId: "nobody", createdAt: 40 });

    scene.sync(inputShowing([...joined, loner], idsOf(EVERYONE)));

    expect(plans()).toBe(3);
    expect(deskOf(scene, "a4").roomId).toBe(room);

    scene.sync(
      inputShowing([...joined, loner], idsOf([...EVERYONE, ...joiners])),
    );

    expect(plans()).toBe(3);
    expect(plannedRooms()).toContain(room);
  });

  it("still gives up a room that is empty", () => {
    const { scene, plans } = sceneCounting(OFFICE_VIEWS.building);
    scene.sync(inputShowing(EVERYONE, idsOf(EVERYONE)));
    const room = deskOf(scene, "c").roomId;
    const seatsInIt = () =>
      [...layoutOf(scene).seats.values()].filter(
        (seat) => seat.roomId === room,
      );
    expect(seatsInIt()).not.toEqual([]);
    const left = [...without("c", "c1"), ...joiners];

    scene.sync(inputShowing(left, idsOf(left)));

    expect(plans()).toBe(2);
    expect(layoutOf(scene).rooms.map((one) => one.rootAgentId)).not.toContain(
      room,
    );
  });
});

describe("Mission control: the hall and somebody still to come", () => {
  const view = OFFICE_VIEWS["mission-control"];
  /** The first takes team a's spare console; the second sits elsewhere. */
  const first = agent("a3", "a", 30);
  const second = agent("a4", "a", 31);
  const loner = officeAgent({ id: "o", parentId: "nobody", createdAt: 50 });
  const everyoneShown = idsOf(EVERYONE);

  function hallOf(scene: OfficeScene) {
    const layout = layoutOf(scene);
    return {
      plates: layout.signs.flatMap((sign) =>
        sign.kind === "plate"
          ? [[sign.ownerAgentId, sign.tile, sign.widthTiles]]
          : [],
      ),
      pods: layout.rooms.flatMap((room) => room.pods),
    };
  }

  it("keeps its plates and outlines through the messages ahead and another plan", () => {
    const { scene, plans } = sceneCounting(view);
    scene.sync(inputShowing(EVERYONE, everyoneShown));
    const before = hallOf(scene);
    expect(before.plates).toHaveLength(3);

    scene.sync(inputShowing([...EVERYONE, first], everyoneShown));

    expect(plans()).toBe(2);
    expect(hallOf(scene)).toEqual(before);

    scene.sync(inputShowing([...EVERYONE, first, second], everyoneShown));

    expect(plans()).toBe(3);
    expect(hallOf(scene)).toEqual(before);

    const all = [...EVERYONE, first, second, loner];
    scene.sync(inputShowing(all, everyoneShown));

    expect(plans()).toBe(4);
    expect(hallOf(scene)).toEqual(before);

    scene.sync(inputShowing(all, [...everyoneShown, "a3", "a4"]));

    // Both are inside the team's outline: the first where the spare was, and
    // the second in a part of its own, which changes no plate.
    const after = hallOf(scene);
    expect(after.plates).toEqual(before.plates);
    expect(after.pods.filter((pod) => pod.leadAgentId === "a")).toHaveLength(2);
    expect(before.pods.filter((pod) => pod.leadAgentId === "a")).toHaveLength(
      1,
    );
  });

  // Team a's lead sits at the left end of its run, and team b's at the right.
  it.each([
    { end: "left", lead: "a", hidden: "a1" },
    { end: "right", lead: "b", hidden: "b1" },
  ])(
    "opens a fresh hall with a plate that skips an older hidden member, lead at the $end",
    ({ lead, hidden }) => {
      const agents = [...EVERYONE, agent("b2", "b", 20)];
      const rest = agents.filter((one) => one.id !== hidden);
      const waiting = new OfficeScene(view, null);
      const without = new OfficeScene(view, null);

      waiting.sync(inputShowing(agents, idsOf(rest)));
      without.sync(inputShowing(rest, idsOf(rest)));

      const widthOf = (scene: OfficeScene) =>
        layoutOf(scene).signs.find(
          (sign) => sign.kind === "plate" && sign.ownerAgentId === lead,
        )?.widthTiles;
      expect(widthOf(waiting)).toBeDefined();
      expect(widthOf(waiting)).toBe(widthOf(without));
    },
  );
});

describe("Mission control: a team's spare console that somebody has", () => {
  const view = OFFICE_VIEWS["mission-control"];
  const loner = officeAgent({ id: "o", parentId: "nobody", createdAt: 50 });
  const everyoneShown = idsOf(EVERYONE);

  /** Team a's plate and outline, by their widths in tiles. */
  function teamAOf(scene: OfficeScene) {
    const layout = layoutOf(scene);
    return {
      plates: layout.signs.flatMap((sign) =>
        sign.kind === "plate" && sign.ownerAgentId === "a"
          ? [sign.widthTiles]
          : [],
      ),
      pods: layout.rooms.flatMap((room) =>
        room.pods.flatMap((pod) =>
          pod.leadAgentId === "a" ? [pod.bounds.cols] : [],
        ),
      ),
    };
  }

  /** Three consoles of two tiles, and none to spare. */
  const THREE_MEMBERS = { plates: [6], pods: [6] };

  // `x` is under `p`, who is under the lead of team a. With `p`'s record gone
  // `x` has nobody above and is a solo, at the console it was given.
  it.each([
    {
      how: "shown, then another plan",
      arrivesShown: true,
      newcomers: [loner],
      planned: 3,
    },
    {
      how: "still to come, then another plan",
      arrivesShown: false,
      newcomers: [loner],
      planned: 3,
    },
    {
      how: "still to come, and no other plan",
      arrivesShown: false,
      newcomers: [],
      planned: 2,
    },
  ])(
    "is not the team's when its holder left the team, having arrived $how",
    ({ arrivesShown, newcomers, planned }) => {
      const p = agent("p", "a", 30);
      const x = agent("x", "p", 31);
      const before = [...everyoneShown, "p"];
      const { scene, plans } = sceneCounting(view);
      scene.sync(inputShowing([...EVERYONE, p], before));
      scene.sync(
        inputShowing(
          [...EVERYONE, p, x],
          arrivesShown ? [...before, "x"] : before,
        ),
      );

      const without = [...EVERYONE, x, ...newcomers];
      scene.sync(inputShowing(without, idsOf(without)));

      expect(plans()).toBe(planned);
      expect(teamAOf(scene)).toEqual(THREE_MEMBERS);
    },
  );

  const joiner = agent("a3", "a", 30);
  const joined = [...EVERYONE, joiner];

  // Somebody hidden again keeps the console, so it is not drawn empty.
  it.each([
    { how: "is hidden again", listed: joined, others: [], drawn: undefined },
    { how: "has gone", listed: EVERYONE, others: [], drawn: null },
    {
      how: "is hidden again, after another plan",
      listed: joined,
      others: [loner],
      drawn: undefined,
    },
    {
      how: "has gone, after another plan",
      listed: EVERYONE,
      others: [loner],
      drawn: null,
    },
  ])("is in the team's outline once its holder $how", (step) => {
    const { drawn, listed, others } = step;
    const unseen = sceneDrawing(view);
    const played = sceneDrawing(view);
    unseen.scene.sync(inputShowing(EVERYONE, everyoneShown));
    unseen.scene.sync(inputShowing(joined, everyoneShown));
    const seat = seatIdIn(layoutOf(unseen.scene), joiner.id);
    played.scene.sync(inputShowing(EVERYONE, everyoneShown));
    played.scene.sync(inputShowing(joined, idsOf(joined)));
    expect(played.drawnSeats().get(seat)).toBe(joiner.id);
    if (others.length > 0) {
      const all = [...joined, ...others];
      unseen.scene.sync(inputShowing(all, idsOf([...EVERYONE, ...others])));
      played.scene.sync(inputShowing(all, idsOf(all)));
    }

    const end = inputShowing(
      [...listed, ...others],
      idsOf([...EVERYONE, ...others]),
    );
    unseen.scene.sync(end);
    played.scene.sync(end);

    expect(teamAOf(played.scene)).toEqual(teamAOf(unseen.scene));
    expect(teamAOf(played.scene)).not.toEqual(THREE_MEMBERS);
    expect(played.drawnSeats()).toEqual(unseen.drawnSeats());
    expect(played.drawnSeats().get(seat)).toBe(drawn);
  });

  it("gives the next member of the team that console once its holder has gone", () => {
    const next = agent("a4", "a", 31);
    const { scene } = sceneCounting(view);
    scene.sync(inputShowing(EVERYONE, everyoneShown));
    scene.sync(inputShowing(joined, idsOf(joined)));
    const seat = seatIdIn(layoutOf(scene), joiner.id);
    scene.sync(inputShowing(EVERYONE, everyoneShown));

    const all = [...EVERYONE, next];
    scene.sync(inputShowing(all, idsOf(all)));

    expect(seatIdIn(layoutOf(scene), next.id)).toBe(seat);
  });

  /** Team c's plate, by its width in tiles. */
  function teamCPlates(scene: OfficeScene) {
    return layoutOf(scene).signs.flatMap((sign) =>
      sign.kind === "plate" && sign.ownerAgentId === "c"
        ? [sign.widthTiles]
        : [],
    );
  }

  it("gives a team that left and came back its consoles and its spare again", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputShowing(EVERYONE, everyoneShown));
    const before = teamCPlates(scene);
    const seats = TEAM_C.map((one) => seatIdIn(layoutOf(scene), one.id));
    // Somebody joining another team makes the plan made while they are away.
    const stayed = [...without("c", "c1"), joiner];
    scene.sync(inputShowing(stayed, idsOf(stayed)));

    scene.sync(inputShowing(joined, idsOf(joined)));

    expect(TEAM_C.map((one) => seatIdIn(layoutOf(scene), one.id))).toEqual(
      seats,
    );
    expect(teamCPlates(scene)).toEqual(before);
  });

  /** Solos in the order they were created: they take consoles in a row. */
  const fillers = solos("f", 4, 40);

  it("seats a team back at none of its consoles together, with a spare", () => {
    const { scene } = sceneCounting(view);
    const all = [...EVERYONE, ...fillers];
    scene.sync(inputShowing(all, idsOf(all)));
    const before = teamCPlates(scene);
    const oldSpare = frozenOf(layoutOf(scene))?.teamReserveSeatIds.find(
      (entry) => entry.teamId === "c",
    )?.seatId;
    const left = TEAM_C.map((one) => seatIdIn(layoutOf(scene), one.id));
    const takers = solos("t", 2, 90);
    const stayed = [...without("c", "c1"), ...fillers, ...takers];
    scene.sync(inputShowing(stayed, idsOf(stayed)));
    expect(takers.map((one) => seatIdIn(layoutOf(scene), one.id))).toEqual(
      left,
    );

    const back = [...all, ...takers];
    scene.sync(inputShowing(back, idsOf(back)));

    expect(teamCPlates(scene)).toEqual(before);
    const spare = frozenOf(layoutOf(scene))?.teamReserveSeatIds.find(
      (entry) => entry.teamId === "c",
    )?.seatId;
    expect(
      [...layoutOf(scene).desks.values()].map((desk) => desk.seatId),
    ).not.toContain(spare);
    expect(
      TEAM_C.map((one) => seatIdIn(layoutOf(scene), one.id)),
    ).not.toContain(oldSpare);
  });

  it("leaves a team the spare it set aside while the team it was first set aside for was away", () => {
    const teamC = [...TEAM_C, agent("c2", "c", 19)];
    const others = without("c", "c1");
    const all = [...others, ...teamC];
    const { scene } = sceneCounting(view);
    scene.sync(inputShowing(all, idsOf(all)));
    const reserveOf = (teamId: string) =>
      frozenOf(layoutOf(scene))?.teamReserveSeatIds.find(
        (entry) => entry.teamId === teamId,
      )?.seatId;
    const spare = reserveOf("c");
    // The lead stays, so the new team's spare lands where c's was.
    const newTeam = teamOf("d", 8, 90);
    const away = [...others, teamC[0], ...newTeam];
    scene.sync(inputShowing(away, idsOf(away)));
    expect(reserveOf("d")).toBe(spare);

    const newMember = agent("c3", "c", 20);
    const back = [...all, ...newTeam, newMember];
    scene.sync(inputShowing(back, idsOf(back)));

    expect(reserveOf("d")).toBe(spare);
    for (const one of [...teamC, newMember]) {
      expect(seatIdIn(layoutOf(scene), one.id)).not.toBe(spare);
    }
    const next = agent("d-8", "d", 110);
    const joinedBack = [...back, next];
    scene.sync(inputShowing(joinedBack, idsOf(joinedBack)));
    expect(seatIdIn(layoutOf(scene), next.id)).toBe(spare);
  });

  it("seats somebody who left and came back at their console again", () => {
    const { scene } = sceneCounting(view);
    scene.sync(inputShowing(EVERYONE, everyoneShown));
    const seat = seatIdIn(layoutOf(scene), "c1");
    const stayed = [...without("c1"), joiner];
    scene.sync(inputShowing(stayed, idsOf(stayed)));
    expect(layoutOf(scene).desks.has("c1")).toBe(false);

    scene.sync(inputShowing(joined, idsOf(joined)));

    expect(seatIdIn(layoutOf(scene), "c1")).toBe(seat);
  });

  // Three solos in a row leave, and a team arrives that takes the third's
  // console for its spare.
  it.each([
    { there: "while that team is there", stays: true },
    { there: "once that team has gone", stays: false },
  ])(
    "gives a console that became a team's spare back to who had it only $there",
    ({ stays }) => {
      const pre = solos("f", 2, 30);
      const three = solos("x", 3, 40);
      const all = [...EVERYONE, ...pre, ...three];
      const { scene } = sceneCounting(view);
      scene.sync(inputShowing(all, idsOf(all)));
      const last = three[2];
      const seat = seatIdIn(layoutOf(scene), last.id);
      const newTeam = teamOf("d", 8, 90);
      const away = [...EVERYONE, ...pre, ...newTeam];
      scene.sync(inputShowing(away, idsOf(away)));
      expect(
        frozenOf(layoutOf(scene))?.teamReserveSeatIds.find(
          (entry) => entry.teamId === "d",
        )?.seatId,
      ).toBe(seat);

      const back = [...EVERYONE, ...pre, ...(stays ? newTeam : []), last];
      scene.sync(inputShowing(back, idsOf(back)));

      expect(seatIdIn(layoutOf(scene), last.id) === seat).toBe(!stays);
    },
  );
});

describe("Mission control: members whose lead is on another computer", () => {
  const members = ["m0", "m1", "m2"];

  // With somebody created before them on that computer, their run of consoles
  // ends at the far side of a section, and the first of them takes that end.
  it.each([
    { end: "left", before: 0, leftToRight: ["m0", "m1", "m2"] },
    { end: "right", before: 1, leftToRight: ["m1", "m2", "m0"] },
  ])(
    "seats them together, the first at the $end end",
    ({ before, leftToRight }) => {
      const agents = [
        onHost("h1", "top", null, 0),
        onHost("h1", "lead", "top", 1),
        onHost("h1", "mate", "lead", 2),
        ...Array.from({ length: before }, (_, index) =>
          onHost("h2", `f${index}`, "gone", 3 + index),
        ),
        ...members.map((id, index) => onHost("h2", id, "lead", 100 + index)),
      ];
      const scene = new OfficeScene(OFFICE_VIEWS["mission-control"], null);

      scene.sync(inputShowing(agents, idsOf(agents)));

      const colOf = (id: string) => deskOf(scene, id).deskTile.col;
      expect(
        [...members].sort((left, right) => colOf(left) - colOf(right)),
      ).toEqual(leftToRight);
    },
  );
});

describe("an office with nobody there yet", () => {
  const KINDS = ["hq-board", "plate", "room", "pod"];

  it.each([
    // The Floor's glass walls are part of the building it packed.
    { viewId: "floor", first: ["room"], walls: 3 },
    { viewId: "towers", first: ["hq-board", "plate"], walls: 0 },
    { viewId: "building", first: ["hq-board", "plate"], walls: 0 },
    { viewId: "mission-control", first: ["hq-board"], walls: 0 },
    { viewId: "campus", first: ["plate"], walls: 0 },
    { viewId: "city", first: ["plate"], walls: 0 },
  ] as const)(
    "$viewId: says and draws nothing until the first is shown",
    ({ viewId, first, walls }) => {
      const { scene } = sceneCounting(OFFICE_VIEWS[viewId]);
      const said = () =>
        [
          ...new Set(
            layoutOf(scene)
              .signs.map((sign) => sign.kind)
              .filter((kind) => KINDS.includes(kind)),
          ),
        ].sort();
      const drawn = () => idsOf(EVERYONE).filter((id) => isDrawn(scene, id));
      const pods = () => layoutOf(scene).rooms.flatMap((room) => room.pods);

      scene.sync(inputShowing(EVERYONE, []));

      expect(said()).toEqual([]);
      expect(drawn()).toEqual([]);
      expect(pods()).toHaveLength(walls);

      scene.sync(inputShowing(EVERYONE, ["hq"]));

      expect(said()).toEqual(first);
      expect(drawn()).toEqual(["hq"]);
    },
  );
});

describe("Building view: desks kept while their area changes hands", () => {
  it("stops dimming a solo left in a team's area, and dims it again with the team", () => {
    const { scene, plans } = sceneCounting(OFFICE_VIEWS.building);
    const named = { ...PICTURE, named: ["a1", "a2", "b1", "c1"] };
    scene.sync(inputOf(named));
    const dimming = () =>
      ["a1", "a2", "b1"].map((id) => deskOf(scene, id).idleAlpha !== undefined);
    expect(dimming()).toEqual([true, true, true]);

    scene.sync(inputOf({ ...named, agents: without("a") }));

    expect(dimming()).toEqual([false, false, true]);

    scene.sync(inputOf(named));

    expect(dimming()).toEqual([true, true, true]);
    const seat = layoutOf(scene).seats.get(deskOf(scene, "a").seatId);
    expect(seat?.idleAlpha).toBeDefined();
    expect(plans()).toBe(1);
  });

  it("dims the desk nobody holds in a team's room", () => {
    const { scene } = sceneCounting(OFFICE_VIEWS.building);

    scene.sync(inputOf(PICTURE));

    const layout = layoutOf(scene);
    const held = new Set(Array.from(layout.desks.values(), (d) => d.seatId));
    const room = deskOf(scene, "a").roomId;
    const empty = [...layout.seats.values()].filter(
      (seat) => seat.roomId === room && !held.has(seat.seatId),
    );
    expect(empty).not.toEqual([]);
    expect(empty.filter((seat) => seat.idleAlpha === undefined)).toEqual([]);
  });

  it("sends a solo to the quiet stack and back on messages alone, and nobody else", () => {
    const { scene, plans } = sceneCounting(OFFICE_VIEWS.building);
    const talking = { ...PICTURE, named: [...ALL_TEAMS_TALKING, "s"] };
    const others = without("s");
    scene.sync(inputOf(talking));
    const places = placesOf(scene, others);
    expect(deskOf(scene, "s").kind).toBe("desk");

    scene.sync(inputOf(PICTURE));

    expect(deskOf(scene, "s").kind).toBe("cubby");
    expect(placesOf(scene, others)).toEqual(places);

    scene.sync(inputOf(talking));

    expect(deskOf(scene, "s").kind).toBe("desk");
    expect(placesOf(scene, others)).toEqual(places);
    expect(plans()).toBe(3);
  });
});

describe("Building view: desks while a message ahead names somebody new", () => {
  it.each(NEWCOMERS)(
    "leaves everybody who is there in their seat for $who",
    ({ newcomer }) => {
      const { scene } = sceneCounting(OFFICE_VIEWS.building);
      const seats = () =>
        EVERYONE.map((one) => seatIdIn(layoutOf(scene), one.id));
      scene.sync(inputAhead(null, false));
      const before = seats();

      scene.sync(inputAhead(newcomer, false));

      expect(seats()).toEqual(before);
    },
  );
});

describe("Floor view: the names on the doors", () => {
  // A lead under the HQ and a later root, each with a report, all still to come.
  const coming = [
    agent("d", "hq", 40),
    agent("d1", "d", 41),
    agent("r", null, 42),
    agent("r1", "r", 43),
  ];
  const all = [...EVERYONE, ...coming];
  const namedAfter = (scene: OfficeScene) =>
    layoutOf(scene).signs.flatMap((sign) =>
      sign.kind === "room" || sign.kind === "pod" ? [sign.ownerAgentId] : [],
    );

  it("names no room or pod after somebody still to come, until they are shown", () => {
    const { scene } = sceneCounting(OFFICE_VIEWS.floor);

    scene.sync(inputShowing(all, idsOf(EVERYONE)));

    expect(namedAfter(scene)).toContain("a");
    expect(namedAfter(scene)).not.toContain("d");
    expect(namedAfter(scene)).not.toContain("r");

    scene.sync(inputShowing(all, idsOf(all)));

    expect(namedAfter(scene)).toContain("d");
    expect(namedAfter(scene)).toContain("r");
  });
});

/** A scene of `view`, and which seats its painter is asked to draw. */
function sceneDrawing(view: OfficeView) {
  const asked = new Map<string, OfficeDeskState>();
  const scene = new OfficeScene(
    {
      ...view,
      painter: {
        ...view.painter,
        seatProps: (layout, seat, state, lod) => {
          asked.set(seat.seatId, state);
          return view.painter.seatProps(layout, seat, state, lod);
        },
      },
    },
    null,
  );
  const world = { x: -8000, y: -8000, width: 24000, height: 24000 };
  /** What the painter is told about each seat that is drawn, close up. */
  const states = (): ReadonlyMap<string, OfficeDeskState> => {
    // A seat is only asked about again when its band or its state changes.
    scene.frame(1, world);
    asked.clear();
    scene.frame(2, world);
    return new Map(asked);
  };
  /** Who is at each seat that is drawn, `null` at an empty one. */
  const drawnSeats = (): ReadonlyMap<string, string | null> =>
    new Map(Array.from(states(), ([id, state]) => [id, state.agentId]));
  /** The seats that are drawn saying `reserve`. */
  const lettered = (): ReadonlyArray<string> =>
    [...states()]
      .flatMap(([id, state]) => (state.saysReserve === true ? [id] : []))
      .sort();
  /** The desks drawn with nobody at them, beds and waiting chairs aside. */
  const emptyDesks = (): ReadonlyArray<OfficeSeat> =>
    [...drawnSeats()].flatMap(([id, holder]) => {
      const seat = layoutOf(scene).seats.get(id);
      return holder === null && seat?.civicRoomId === null ? [seat] : [];
    });
  const hoverable = () =>
    scene.frame(2, world).hitRegions.map((region) => region.agentId);
  return { scene, drawnSeats, hoverable, lettered, emptyDesks };
}

describe.each(OFFICE_VIEW_IDS)(
  "%s view: desks with nobody at them",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];
    // The Floor and the Campus give every desk to somebody.
    const hasEmptyDesks = viewId !== "floor" && viewId !== "campus";

    it("draws the desk somebody left with them at it only once they are back", () => {
      const { scene, drawnSeats, hoverable } = sceneDrawing(view);
      scene.sync(inputOf(PICTURE));
      const seat = seatIdIn(layoutOf(scene), "a2");
      expect(drawnSeats().get(seat)).toBe("a2");

      scene.sync(inputOf({ ...PICTURE, agents: without("a2") }));

      // Beside their team, so it is the first to be drawn empty.
      expect(drawnSeats().get(seat)).toBe(hasEmptyDesks ? null : undefined);
      expect(hoverable()).not.toContain("a2");

      scene.sync(inputOf(PICTURE));

      expect(drawnSeats().get(seat)).toBe("a2");
    });

    it("does not draw the desk of somebody hidden again, who keeps their place", () => {
      const { scene, drawnSeats, hoverable } = sceneDrawing(view);
      scene.sync(inputShowing(EVERYONE, idsOf(EVERYONE)));
      const seat = seatIdIn(layoutOf(scene), "a2");

      scene.sync(inputShowing(EVERYONE, idsOf(without("a2"))));

      expect(seatIdIn(layoutOf(scene), "a2")).toBe(seat);
      expect(drawnSeats().has(seat)).toBe(false);
      expect(hoverable()).not.toContain("a2");

      scene.sync(inputShowing(EVERYONE, idsOf(EVERYONE)));

      expect(drawnSeats().get(seat)).toBe("a2");
    });

    it("does not draw a desk of somebody still to come until they are shown", () => {
      const { scene, drawnSeats } = sceneDrawing(view);
      scene.sync(inputShowing(EVERYONE, idsOf(without("a2"))));
      const seat = seatIdIn(layoutOf(scene), "a2");
      expect(drawnSeats().has(seat)).toBe(false);

      scene.sync(inputShowing(EVERYONE, idsOf(EVERYONE)));

      expect(drawnSeats().get(seat)).toBe("a2");
    });

    it("stands with nobody in it once everybody has gone", () => {
      const { scene, drawnSeats, hoverable, emptyDesks } = sceneDrawing(view);
      scene.sync(inputOf(PICTURE));

      scene.sync(inputShowing([], []));

      expect([...drawnSeats().values()].filter((id) => id !== null)).toEqual(
        [],
      );
      expect(emptyDesks().length > 0).toBe(hasEmptyDesks);
      // Beds and waiting chairs are drawn whoever is here.
      const civic = [...layoutOf(scene).seats.values()].flatMap((seat) =>
        seat.civicRoomId === null ? [] : [seat.seatId],
      );
      expect([...drawnSeats().keys()]).toEqual(expect.arrayContaining(civic));
      expect(hoverable()).toEqual([]);
      expect(
        layoutOf(scene).signs.filter(
          (sign) => sign.ownerAgentId !== null || sign.agentIds.length > 0,
        ),
      ).toEqual([]);
    });
  },
);

describe.each([
  { viewId: "towers", leaver: "a2", joiner: agent("a3", "a", 30) },
  { viewId: "building", leaver: "a2", joiner: agent("a3", "a", 30) },
  { viewId: "city", leaver: "a2", joiner: agent("a3", "a", 30) },
  // Mission control gives a joiner its team's spare console before any other,
  // so the desk somebody left goes to one who joins no team.
  { viewId: "mission-control", leaver: "c1", joiner: agent("t", "hq", 30) },
] as const)(
  "$viewId view: a desk that has been drawn",
  ({ viewId, leaver, joiner }) => {
    const view = OFFICE_VIEWS[viewId];

    it("is not drawn once a plan gives the spare desk to somebody still to come", () => {
      const spareJoiner = agent("a3", "a", 30);
      const { scene, drawnSeats } = sceneDrawing(view);
      scene.sync(inputShowing(EVERYONE, idsOf(EVERYONE)));
      const before = drawnSeats();

      scene.sync(inputShowing([...EVERYONE, spareJoiner], idsOf(EVERYONE)));

      const seat = seatIdIn(layoutOf(scene), spareJoiner.id);
      expect(before.get(seat)).toBe(null);
      expect(drawnSeats().has(seat)).toBe(false);
    });

    it("is not drawn when the desk its holder left goes to somebody still to come, until they are shown", () => {
      const { scene, drawnSeats } = sceneDrawing(view);
      scene.sync(inputShowing(EVERYONE, idsOf(EVERYONE)));
      const seat = seatIdIn(layoutOf(scene), leaver);
      const stayed = without(leaver);
      scene.sync(inputShowing(stayed, idsOf(stayed)));

      scene.sync(inputShowing([...stayed, joiner], idsOf(stayed)));

      expect(seatIdIn(layoutOf(scene), joiner.id)).toBe(seat);
      expect(drawnSeats().has(seat)).toBe(false);

      const all = [...stayed, joiner];
      scene.sync(inputShowing(all, idsOf(all)));

      expect(drawnSeats().get(seat)).toBe(joiner.id);
    });

    it("draws a desk that was to spare empty again once who took it has gone", () => {
      const spareJoiner = agent("a3", "a", 30);
      const joined = [...EVERYONE, spareJoiner];
      const { scene, drawnSeats } = sceneDrawing(view);
      scene.sync(inputShowing(EVERYONE, idsOf(EVERYONE)));
      scene.sync(inputShowing(joined, idsOf(joined)));
      const seat = seatIdIn(layoutOf(scene), spareJoiner.id);
      expect(drawnSeats().get(seat)).toBe(spareJoiner.id);

      scene.sync(inputShowing(EVERYONE, idsOf(EVERYONE)));

      expect(drawnSeats().get(seat)).toBe(null);
    });
  },
);

describe.each([
  { viewId: "floor", heldBy: "a1", when: "after a new plan", settled: true },
  { viewId: "campus", heldBy: "a1", when: "after a new plan", settled: true },
  {
    viewId: "towers",
    heldBy: "a1",
    when: "as the feed settles",
    settled: false,
  },
  {
    viewId: "building",
    heldBy: "a1",
    when: "as the feed settles",
    settled: false,
  },
  { viewId: "city", heldBy: "a1", when: "as the feed settles", settled: false },
  {
    viewId: "mission-control",
    heldBy: "s",
    when: "as the feed settles",
    settled: false,
  },
] as const)(
  "$viewId view: a floor packed from scratch",
  ({ viewId, heldBy, when, settled }) => {
    it(`does not draw a desk that is only for somebody still to come, ${when}`, () => {
      // Older than the rest of team a, so they are seated ahead of them.
      const joiner = agent("a3", "a", 0);
      const { scene, drawnSeats } = sceneDrawing(OFFICE_VIEWS[viewId]);
      scene.sync({
        ...inputShowing(EVERYONE, idsOf(EVERYONE)),
        feedSettled: settled,
      });
      const seat = seatIdIn(layoutOf(scene), heldBy);
      expect(drawnSeats().get(seat)).toBe(heldBy);

      scene.sync(inputShowing([...EVERYONE, joiner], idsOf(EVERYONE)));

      expect(seatIdIn(layoutOf(scene), joiner.id)).toBe(seat);
      expect(drawnSeats().has(seat)).toBe(false);
    });
  },
);

describe.each([
  // The floor packs its rooms from the start, so two teams are needed before
  // one lands on desks that were somebody's.
  { viewId: "building", sizes: [3, 4] },
  { viewId: "mission-control", sizes: [2] },
] as const)(
  "$viewId view: a team that arrives on desks others left",
  ({ viewId, sizes }) => {
    it("has a desk beside it drawn, though it was somebody's before", () => {
      const arrivals = sizes.flatMap((size, team) => {
        const lead = `new${team}`;
        return [
          agent(lead, "hq", 30 + team * 10),
          ...Array.from({ length: size - 1 }, (_unused, index) =>
            agent(`${lead}-${index}`, lead, 31 + team * 10 + index),
          ),
        ];
      });
      const { scene, drawnSeats } = sceneDrawing(OFFICE_VIEWS[viewId]);
      scene.sync(inputOf(PICTURE));
      const held = new Set(
        [...layoutOf(scene).desks.values()].map((desk) => desk.seatId),
      );
      scene.sync(inputOf(allNamed([HQ])));

      scene.sync(inputOf(allNamed([HQ, ...arrivals])));

      const layout = layoutOf(scene);
      const theirs = new Set(
        arrivals.map((one) => layout.desks.get(one.id)?.roomId),
      );
      const reserves = new Set(
        frozenOf(layout)?.teamReserveSeatIds.map((entry) => entry.seatId),
      );
      const taken = new Set(
        [...layout.desks.values()].map((desk) => desk.seatId),
      );
      const beside = [...layout.seats.values()].filter(
        (seat) =>
          held.has(seat.seatId) &&
          !taken.has(seat.seatId) &&
          (viewId === "mission-control"
            ? reserves.has(seat.seatId)
            : seat.roomId !== null && theirs.has(seat.roomId)),
      );
      expect(beside).not.toEqual([]);
      for (const seat of beside) {
        expect(drawnSeats().get(seat.seatId)).toBe(null);
      }
    });
  },
);

/**
 * `length` messages, the worker `w` named by the first and the last alone, and
 * the rest all between the two `rest` names.
 */
function historyOf(
  length: number,
  rest: readonly [string, string],
): ReadonlyArray<CommGraphEvent> {
  const [sender, receiver] = rest;
  return Array.from({ length }, (_unused, index): CommGraphEvent => {
    const isOfWorker = index === 0 || index === length - 1;
    return {
      eventId: `row-${String(index).padStart(4, "0")}-ffffffffffff`,
      hostId: "host-a",
      id: index + 1,
      timestamp: 100 + index,
      kind: "a2a_message",
      senderAgentId: isOfWorker ? "a1" : sender,
      receiverAgentId: isOfWorker ? "w" : receiver,
      responseId: null,
      inReplyTo: null,
      expectReply: false,
      messageText: "hi",
      noticeReason: null,
      originKind: null,
      originChatId: null,
      originRefId: null,
      peerEpicId: null,
    };
  });
}

/** Where the rest of a long history's messages go, `w` being in team a. */
const RESTS = [
  { between: "two of the worker's team", rest: ["a1", "a2"] as const },
  // The other teams go quiet and come back on the way there and back.
  { between: "that team and another", rest: ["a1", "b1"] as const },
];

describe.each(OFFICE_VIEW_IDS)(
  "%s view: what is drawn at a position does not depend on where the person has been",
  (viewId) => {
    const EPIC = "epic-office-long-history";
    const view = OFFICE_VIEWS[viewId];
    const agents = [...EVERYONE, agent("w", "a", 20)];
    const records = {
      nodes: agents.map((one): CommGraphAgentNode => ({
        id: one.id,
        kind: "chat",
        name: one.name,
        hostId: "host-a",
        parentId: one.parentId,
        harnessId: null,
        model: null,
        archived: false,
        archivedAt: null,
        createdAt: one.createdAt,
      })),
      workerIds: new Set(["w"]),
    };

    afterEach(() => {
      cleanup();
      useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    });

    /** What the tile hands the office, held on the message at `index`. */
    function inputHeldOn(
      history: ReadonlyArray<CommGraphEvent>,
      index: number,
    ): OfficeSceneInput {
      useCommGraphTimelineStore
        .getState()
        .setCursor(EPIC, commGraphCursorForEvent(history[index]));
      const rendered = renderHook(() =>
        useCommGraphTimelineProjection(EPIC, history, records, null),
      );
      const picture = rendered.result.current;
      rendered.unmount();
      const placedIds = new Set(picture.placedAgents.map((one) => one.id));
      const placed = agents.filter((one) => placedIds.has(one.id));
      return {
        ...inputOf({ ...PICTURE, agents: placed }),
        visibleAgentIds: picture.visibleAgentIds,
        partition: partitionOfficePopulation({
          agents: placed,
          shownAgentIds: picture.visibleAgentIds,
          namedAgentIds: commGraphNamedAgentIds(picture.drawnEvents),
          aheadAgentIds: commGraphNamedAgentIds(picture.placedEvents),
        }),
        cursorMs: picture.position?.timestamp ?? null,
      };
    }

    /** An office taken through these positions in turn. */
    function officeThrough(
      history: ReadonlyArray<CommGraphEvent>,
      indexes: ReadonlyArray<number>,
    ) {
      const office = sceneDrawing(view);
      for (const index of indexes) {
        office.scene.sync(inputHeldOn(history, index));
      }
      return office;
    }

    describe.each(RESTS)("the rest between $between", ({ rest }) => {
      it.each([
        {
          held: "past the worker's message",
          length: 2_002,
          at: 2_000,
          away: 0,
          atDesk: false,
        },
        {
          held: "with the worker's message in the picture",
          length: 2_002,
          at: 1_000,
          away: 2_000,
          atDesk: true,
        },
      ])("draws the same $held, gone back to", (step) => {
        const history = historyOf(step.length, rest);
        const opened = officeThrough(history, [step.at]);
        const returned = officeThrough(history, [step.at, step.away, step.at]);
        const seat = seatIdIn(layoutOf(returned.scene), "w");

        expect(returned.drawnSeats()).toEqual(opened.drawnSeats());
        expect(returned.drawnSeats().get(seat)).toBe(
          step.atDesk ? "w" : undefined,
        );
      });

      // Not the Floor: it packs everybody anew when somebody comes and moves
      // nobody when somebody goes, so the rest stay where the worker's coming
      // put them.
      it.skipIf(viewId === "floor")(
        "draws the same where the worker has no place, gone back to",
        () => {
          // Past the worker's first message and short of its last by more than
          // the picture reaches either way.
          const history = historyOf(3_002, rest);
          const opened = officeThrough(history, [2_500]);
          const returned = officeThrough(history, [2_500, 0, 2_500]);
          expect(layoutOf(opened.scene).desks.has("w")).toBe(false);

          expect(returned.drawnSeats()).toEqual(opened.drawnSeats());
        },
      );
    });
  },
);

describe("Building view: a cubby somebody left", () => {
  it("is not drawn", () => {
    const { scene, drawnSeats } = sceneDrawing(OFFICE_VIEWS.building);
    scene.sync(inputOf(PICTURE));
    const seat = seatIdIn(layoutOf(scene), "s");
    expect(deskOf(scene, "s").kind).toBe("cubby");
    expect(drawnSeats().get(seat)).toBe("s");

    scene.sync(inputOf({ ...PICTURE, agents: without("s") }));

    expect(drawnSeats().has(seat)).toBe(false);
  });
});

/** Who has a place, who of them is there, and who a message has named. */
interface Position {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  /** Known, and only a message ahead names them. */
  readonly ahead: ReadonlyArray<OfficeAgentInput>;
  /** Here, and in no message near enough. */
  readonly quiet: ReadonlyArray<OfficeAgentInput>;
}

/** The input for `position`, held at `cursorMs` or live. */
function inputAt(
  position: Position,
  cursorMs: number | null,
): OfficeSceneInput {
  const agents = [...position.agents, ...position.ahead];
  const shown = new Set(idsOf(position.agents));
  const quiet = new Set(idsOf(position.quiet));
  const named = new Set(idsOf(agents).filter((id) => !quiet.has(id)));
  return {
    ...inputOf({ ...PICTURE, agents }),
    visibleAgentIds: shown,
    partition: partitionOfficePopulation({
      agents,
      shownAgentIds: shown,
      namedAgentIds: named,
      aheadAgentIds: named,
    }),
    cursorMs,
  };
}

function here(...agents: ReadonlyArray<OfficeAgentInput>): Position {
  return { agents, ahead: [], quiet: [] };
}

/** A lead under the HQ, with `size - 1` under them. */
function teamOf(
  lead: string,
  size: number,
  createdAt: number,
): ReadonlyArray<OfficeAgentInput> {
  return [
    agent(lead, "hq", createdAt),
    ...Array.from({ length: size - 1 }, (_unused, index) =>
      agent(`${lead}-${index + 1}`, lead, createdAt + 1 + index),
    ),
  ];
}

/** Agents under the HQ with nobody under them, so in no team. */
function solos(
  prefix: string,
  count: number,
  createdAt: number,
): ReadonlyArray<OfficeAgentInput> {
  return Array.from({ length: count }, (_unused, index) =>
    agent(`${prefix}${index}`, "hq", createdAt + index),
  );
}

describe.each(["towers", "building", "mission-control", "city"] as const)(
  "%s view: the empty desks of a position, after any other",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];
    const three = teamOf("a", 3, 20);
    const four = teamOf("b", 4, 30);
    const eight = teamOf("d", 8, 40);
    const large = teamOf("big", 25, 60);
    const loners = solos("s", 9, 100);
    /** In the order they are reached; the last one is live. */
    const positions: ReadonlyArray<Position> = [
      {
        agents: [HQ, ...three, ...four, ...loners.slice(0, 8)],
        ahead: loners.slice(8),
        quiet: [],
      },
      here(HQ, ...loners.slice(0, 3), ...eight),
      here(HQ, ...large, ...loners.slice(0, 2)),
      here(HQ, ...three, ...four, ...loners),
      {
        agents: [HQ, ...three, ...four, ...loners.slice(0, 3)],
        ahead: [],
        quiet: four,
      },
      {
        agents: [HQ, ...three, ...eight.slice(0, 5), ...loners.slice(0, 6)],
        ahead: eight.slice(5),
        quiet: [],
      },
    ];
    const indexes = positions.map((_position, index) => index);

    function officeThrough(steps: ReadonlyArray<number>) {
      const office = sceneDrawing(view);
      for (const step of steps) {
        const isLive = step === positions.length - 1;
        office.scene.sync(
          inputAt(positions[step], isLive ? null : (step + 1) * 1000),
        );
      }
      return office;
    }

    it("draws what a scene opened there draws, gone back to, and no more reached from elsewhere", () => {
      const wrong: string[] = [];
      for (const at of indexes) {
        const opened = officeThrough([at]);
        const drawn = [...opened.drawnSeats()].sort();
        const words = opened.lettered();
        const empties = opened.emptyDesks().length;
        for (const away of indexes.filter((index) => index !== at)) {
          const back = officeThrough([at, away, at]);
          const backDrawn = [...back.drawnSeats()].sort();
          if (JSON.stringify(backDrawn) !== JSON.stringify(drawn)) {
            wrong.push(`${at}-${away}-${at}: other desks`);
          }
          if (JSON.stringify(back.lettered()) !== JSON.stringify(words)) {
            wrong.push(`${at}-${away}-${at}: other words`);
          }
          const reached = officeThrough([away, at]).emptyDesks().length;
          if (reached > empties) {
            wrong.push(`${away}-${at}: ${reached} empty, opened ${empties}`);
          }
        }
      }

      expect(wrong).toEqual([]);
    });
  },
);

describe("Building view: a desk whose holder is known but not there", () => {
  const view = OFFICE_VIEWS.building;
  const loners = solos("s", 9, 100);
  const eight = teamOf("d", 8, 40);
  const ninthAhead: Position = {
    agents: [HQ, ...loners.slice(0, 8)],
    ahead: loners.slice(8),
    quiet: [],
  };

  it("is not drawn, also after another team used the storey", () => {
    const opened = sceneDrawing(view);
    opened.scene.sync(inputAt(ninthAhead, 1000));
    const seat = seatIdIn(layoutOf(opened.scene), "s8");
    const played = sceneDrawing(view);
    played.scene.sync(inputAt(ninthAhead, 1000));

    played.scene.sync(inputAt(here(HQ, ...eight), 2000));
    // The desk is the new team's spare, and drawn as that.
    expect(played.drawnSeats().get(seat)).toBe(null);
    played.scene.sync(inputAt(ninthAhead, 1000));

    expect(played.drawnSeats().has(seat)).toBe(false);
    expect(played.drawnSeats()).toEqual(opened.drawnSeats());
  });
});

describe("City view: the empty lots of a position", () => {
  const view = OFFICE_VIEWS.city;
  const small = here(HQ, ...teamOf("a", 3, 20), ...solos("s", 9, 100));
  const big = here(HQ, ...teamOf("big", 25, 60));

  it("are as many after a bigger team has been there", () => {
    const opened = sceneDrawing(view);
    opened.scene.sync(inputAt(small, 1000));
    const played = sceneDrawing(view);
    played.scene.sync(inputAt(small, 1000));

    played.scene.sync(inputAt(big, 2000));
    played.scene.sync(inputAt(small, 1000));

    expect(played.emptyDesks()).toHaveLength(opened.emptyDesks().length);
  });

  it("never include the HQ's own lot", () => {
    const { scene, emptyDesks } = sceneDrawing(view);
    scene.sync(inputOf(PICTURE));
    const lot = seatIdIn(layoutOf(scene), "hq");

    scene.sync(inputOf({ ...PICTURE, agents: without("hq") }));

    expect(layoutOf(scene).seats.get(lot)?.manager).toBe(true);
    expect(emptyDesks()).not.toEqual([]);
    expect(emptyDesks().map((seat) => seat.seatId)).not.toContain(lot);
  });
});

describe("Mission control: the podium", () => {
  it("is drawn empty while the only root is not there yet, as a scene opened there draws it", () => {
    const view = OFFICE_VIEWS["mission-control"];
    const rootAhead = inputShowing(EVERYONE, idsOf(without("hq")));
    const opened = sceneDrawing(view);
    opened.scene.sync(rootAhead);
    const played = sceneDrawing(view);
    played.scene.sync(inputShowing(EVERYONE, idsOf(EVERYONE)));
    const podium = seatIdIn(layoutOf(played.scene), "hq");
    expect(played.drawnSeats().get(podium)).toBe("hq");

    played.scene.sync(rootAhead);

    expect(played.drawnSeats().get(podium)).toBe(null);
    expect(opened.drawnSeats().get(podium)).toBe(null);
  });
});

describe.each(["towers", "building"] as const)(
  "%s view: two computers, the second the larger",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];
    /** A small office, on the computer whose building is built first. */
    const first = [
      agent("hq", null, 10),
      ...teamOf("a", 3, 20),
      ...solos("f", 1, 30),
    ].map((one) => ({ ...one, hostId: "early" }));
    const onSecond = (count: number) =>
      Array.from({ length: count }, (_unused, team) =>
        teamOf(`t${team}`, 8, 100 + team * 10),
      ).flat();
    const small = here(...first, ...onSecond(6));
    const big = here(...first, ...onSecond(12));

    it("counts the second building no wider than the first", () => {
      const opened = sceneDrawing(view);
      opened.scene.sync(inputAt(small, 1000));
      const played = sceneDrawing(view);
      played.scene.sync(inputAt(small, 1000));

      played.scene.sync(inputAt(big, 2000));
      played.scene.sync(inputAt(small, 1000));

      expect(played.emptyDesks()).toHaveLength(opened.emptyDesks().length);
    });
  },
);

describe.each(["towers", "building", "mission-control"] as const)(
  "%s view: the word on an empty desk",
  (viewId) => {
    it("is said by one drawn desk of every row that has one, in a grown office", () => {
      const office = sceneDrawing(OFFICE_VIEWS[viewId]);
      const large = here(HQ, ...teamOf("big", 25, 60));
      office.scene.sync(inputAt(large, 1000));

      office.scene.sync(
        inputAt(here(HQ, ...teamOf("a", 2, 20), ...solos("s", 6, 100)), 2000),
      );

      const rowOf = (seat: OfficeSeat) =>
        `${seat.floorIndex}/${seat.deskTile.row}`;
      const drawn = office.emptyDesks();
      const words = new Set(office.lettered());
      expect(
        drawn
          .filter((seat) => words.has(seat.seatId))
          .map(rowOf)
          .sort(),
      ).toEqual([...new Set(drawn.map(rowOf))].sort());
      expect(words.size).toBeGreaterThan(0);
    });
  },
);

describe("Building view: somebody working out of the quiet stack", () => {
  const view = OFFICE_VIEWS.building;
  const x = agent("x", "hq", 11);
  const y = agent("y", "hq", 12);
  const q = agent("q", "hq", 13);
  const z = agent("z", "hq", 14);
  const before: Position = { agents: [HQ, x, y, q], ahead: [], quiet: [q] };
  // Somebody new in the quiet stack makes a plan, and takes no desk.
  const after: Position = { agents: [HQ, y, q, z], ahead: [], quiet: [q, z] };

  it("gives the desk it borrowed back to its holder at an earlier position", () => {
    let desk = "";
    // The holder's desk is the only one that stands empty, so it is the one
    // borrowed.
    const leaving: OfficeView = {
      ...view,
      spareDesks: () => ({
        seatIds: new Set([desk]),
        letteredSeatIds: new Set(),
      }),
    };
    const opened = sceneDrawing(leaving);
    const played = sceneDrawing(leaving);
    played.scene.sync(inputAt(before, 1000));
    desk = seatIdIn(layoutOf(played.scene), "x");
    opened.scene.sync(inputAt(before, 1000));
    const cubby = seatIdIn(layoutOf(played.scene), "q");
    played.scene.sync({
      ...inputAt(after, null),
      statusById: new Map([["q", "working"]]),
    });
    expect(played.drawnSeats().get(desk)).toBe("q");

    played.scene.sync(inputAt(before, 1000));

    expect(seatIdIn(layoutOf(played.scene), "x")).toBe(desk);
    expect(played.drawnSeats().get(cubby)).toBe("q");
    // And they are back at their cubby, not still standing at that desk.
    const whereIsQ = (scene: OfficeScene) =>
      scene
        .frame(2, EVERYWHERE)
        .hitRegions.filter((region) => region.agentId === "q");
    expect(whereIsQ(played.scene)).toEqual(whereIsQ(opened.scene));
    expect(played.drawnSeats()).toEqual(opened.drawnSeats());
  });

  it("borrows a desk that is drawn empty before one that is not", () => {
    let chosen = "";
    const { scene, drawnSeats } = sceneDrawing({
      ...view,
      // The last free desk in seat order is the only one that stands empty.
      spareDesks: (layout) => {
        const taken = new Set(
          [...layout.desks.values()].map((desk) => desk.seatId),
        );
        const free = [...layout.seats.values()]
          .filter((seat) => seat.kind === "desk" && !taken.has(seat.seatId))
          .map((seat) => seat.seatId)
          .sort();
        chosen = free[free.length - 1];
        return { seatIds: new Set([chosen]), letteredSeatIds: new Set() };
      },
    });
    scene.sync(inputAt(before, null));
    expect(drawnSeats().get(chosen)).toBe(null);

    scene.sync({
      ...inputAt(before, null),
      statusById: new Map([["q", "working"]]),
    });

    expect(drawnSeats().get(chosen)).toBe("q");
  });
});

describe.each(["mission-control", "city"] as const)(
  "%s view: a team that arrived after the office grew",
  (viewId) => {
    it("has the desk beside it drawn empty, ahead of those built before it", () => {
      const { scene, drawnSeats } = sceneDrawing(OFFICE_VIEWS[viewId]);
      const large = teamOf("big", 25, 60);
      const late = teamOf("late", 3, 200);
      scene.sync(inputOf(allNamed([HQ, ...large])));
      scene.sync(inputOf(allNamed([HQ, ...large, ...late])));

      scene.sync(inputOf(allNamed([HQ, ...late])));

      const layout = layoutOf(scene);
      const room = layout.desks.get("late")?.roomId;
      const reserve = frozenOf(layout)?.teamReserveSeatIds.find(
        (entry) => entry.teamId === "late",
      )?.seatId;
      const taken = new Set(
        [...layout.desks.values()].map((desk) => desk.seatId),
      );
      const beside = [...layout.seats.values()].filter(
        (seat) =>
          !taken.has(seat.seatId) &&
          (viewId === "mission-control"
            ? seat.seatId === reserve
            : seat.roomId === room),
      );
      expect(beside).not.toEqual([]);
      for (const seat of beside) {
        expect(drawnSeats().get(seat.seatId)).toBe(null);
      }
    });
  },
);

describe("an office with fewer desks than a new one would have", () => {
  const extra = solos("m", 60, 300);
  const crowd = [...EVERYONE, ...extra];

  it("offers no HQ lot in City, however many lots would be built", () => {
    const layout = OFFICE_VIEWS.city.plan(
      planInput(allNamed(EVERYONE), null, new Map()),
    );
    const { spareDesks } = OFFICE_VIEWS.city;
    if (spareDesks === null) throw new Error("expected City to draw lots");
    const lot = seatIdIn(layout, "hq");
    const left = crowd.filter((one) => one.id !== "hq");

    const spare = spareDesks(
      layout,
      planInput(allNamed(left), null, new Map()),
    );

    expect(layout.seats.get(lot)?.manager).toBe(true);
    expect(spare.seatIds.size).toBeGreaterThan(0);
    expect(spare.seatIds).not.toContain(lot);
  });
});

describe("an empty desk that starts or stops saying reserve", () => {
  it("is asked of the painter again, with no other change to it", () => {
    let lettered: ReadonlyArray<string> = [];
    const view = OFFICE_VIEWS.building;
    const office = sceneDrawing({
      ...view,
      spareDesks: (layout) => {
        const taken = new Set(
          [...layout.desks.values()].map((desk) => desk.seatId),
        );
        const free = [...layout.seats.keys()].filter((id) => !taken.has(id));
        return {
          seatIds: new Set(free),
          letteredSeatIds: new Set(lettered),
        };
      },
    });
    /** How many desks the frame letters, at the zoom that letters them. */
    const words = () =>
      office.scene
        .frame(2, EVERYWHERE)
        .world?.filter(
          (entry) =>
            entry.drawable.kind === "label" &&
            entry.drawable.text === "reserve",
        ).length;
    office.scene.sync(inputOf(PICTURE));
    const [empty] = office.emptyDesks().filter((seat) => seat.kind === "desk");
    expect(words()).toBe(0);

    lettered = [empty.seatId];
    office.scene.sync(inputOf(PICTURE));

    expect(words()).toBe(1);
  });
});
