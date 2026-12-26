import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";
import { partitionOfficePopulation } from "@/lib/comm-graph/office/office-population";
import { busyAgentIds } from "@/lib/comm-graph/office/__tests__/busy-agent-ids";
import { officeAgent } from "@/lib/comm-graph/office/__tests__/office-agent-fixtures";
import { openOffice } from "@/lib/comm-graph/office/__tests__/office-drawn";
import {
  agent,
  here,
  HQ,
  inputAt,
  solos,
} from "@/lib/comm-graph/office/__tests__/office-scene-fixtures";
import { describe, expect, it } from "vitest";
import { agentAppearance } from "@/lib/comm-graph/office/office-appearance";
import { OBLIQUE_CIVIC_KINDS } from "@/lib/comm-graph/office/__tests__/civic-rooms-expected";
import { civicCapacityFor } from "@/lib/comm-graph/office/office-layout";
import { findOfficePath } from "@/lib/comm-graph/office/office-path";
import { officeSpriteSize } from "@/lib/comm-graph/office/office-pixel-art";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import { OfficeSeatBook } from "@/lib/comm-graph/office/office-seat-book";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { type OfficePopulation } from "@/lib/comm-graph/office/office-population";
import {
  OFFICE_SIGN_FONT_PX,
  OFFICE_SIGN_LETTER_SPACING_EM,
  OFFICE_SIGN_NARROW_PLATE_MAX_CHARS,
  OFFICE_SIGN_PADDING_X,
  OFFICE_SIGN_PLATE_MAX_CHARS,
  officeSignCenterX,
  officeSignsToDraw,
  type OfficeSignToDraw,
} from "@/lib/comm-graph/office/office-signs";
import {
  makeTestEpic,
  type OfficeTestEpic,
  type OfficeTestEpicShape,
} from "@/lib/comm-graph/office/office-test-epic";
import type {
  OfficeAgentInput,
  OfficeAgentStatus,
  OfficeCivicKind,
  OfficeCivicRoom,
  OfficeDrawable,
  OfficeFloor,
  OfficeLayout,
  OfficeLod,
  OfficeRect,
  OfficeSeat,
  OfficeSign,
  OfficeSceneInput,
  OfficeSize,
  OfficeTileRect,
} from "@/lib/comm-graph/office/office-types";
import {
  OFFICE_LABEL_GAP,
  OFFICE_TILE,
} from "@/lib/comm-graph/office/office-types";
import type { OfficeSpareDesks } from "@/lib/comm-graph/office/office-spare-desks";
import type {
  OfficeDeskState,
  OfficeFacts,
  OfficePainter,
  OfficePlanInput,
} from "../office-view";
import {
  BUILDING_VIEW,
  measureBuilding,
  measureTowers,
  obliqueIsPlaza,
  planBuilding,
  planTowers,
  TOWERS_VIEW,
} from "../oblique/oblique-plan";
import { OBLIQUE_FIXTURES } from "../oblique/oblique-painter";

/**
 * NOTHING IN ANY WARD, AND NO ARCHIVE TALLY: what a case that is not about the
 * civic signs hands the resolver.
 *
 * The storeys passed beside it are the real plan's, so a civic sign that does
 * appear still resolves against its own room - it just counts nobody.
 */
const NO_CIVIC_COUNTS = {
  occupiedByRoom: new Map<string, number>(),
};

/** A stopped clock with motion unreduced: no sign in these cases blinks. */
const STILL_SIGN_CLOCK = { nowMs: 0, reducedMotion: false };

/**
 * A plate's width in the face it is ACTUALLY DRAWN IN, derived the same way
 * `office-signs.test.ts` and `office-board-fit.test.ts` derive it, rather than
 * hard-coded: `ctx.letterSpacing` counts towards `measureText` as well as the
 * painted glyphs, so leaving the tracking out under-reports every plate by the
 * exact margin that separates a rung that fits from one that overflows the
 * room it names.
 */
const MONOSPACE_ADVANCE_EM = 0.6;
const CHAR_PX =
  OFFICE_SIGN_FONT_PX * (MONOSPACE_ADVANCE_EM + OFFICE_SIGN_LETTER_SPACING_EM);
const PLATE_PADDING_PX = OFFICE_SIGN_PADDING_X * 2;
function measure(text: string): number {
  return text.length * CHAR_PX + PLATE_PADDING_PX;
}

const SHAPES: ReadonlyArray<OfficeTestEpicShape> = [
  "triage",
  "one-team",
  "many-roots",
  "two-hosts",
];
const SCALES: ReadonlyArray<number> = [12, 309, 1000];
const VIEWPORTS: ReadonlyArray<OfficeSize> = [
  { width: 1280, height: 700 },
  { width: 680, height: 440 },
];

function populationFor(epic: OfficeTestEpic): OfficePopulation {
  return shownOfficePopulation({
    agents: epic.agents,
    namedAgentIds: busyAgentIds(epic.statusById),
  });
}

interface InputOptions {
  readonly previous: OfficeLayout | null;
  readonly needsCapacity: ReadonlyArray<string>;
  readonly occupancy: ReadonlyMap<string, string>;
  readonly placesHad: OfficePlanInput["placesHad"];
  readonly atWork: ReadonlySet<string>;
}

function inputFor(
  epic: OfficeTestEpic,
  viewport: OfficeSize,
  options: InputOptions,
): OfficePlanInput {
  return {
    agents: epic.agents,
    partition: populationFor(epic),
    occupancy: options.occupancy,
    needsCapacity: options.needsCapacity,
    placesHad: options.placesHad,
    atWork: options.atWork,
    activityById: new Map(epic.agents.map((agent) => [agent.id, 0])),
    viewport,
    previous: options.previous,
    draft: null,
  };
}

function inputForPartition(
  epic: OfficeTestEpic,
  partition: OfficePopulation,
  viewport: OfficeSize,
  options: InputOptions,
): OfficePlanInput {
  return {
    ...inputFor(epic, viewport, options),
    partition,
  };
}

function sceneInputFor(args: {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  readonly statusById: ReadonlyMap<string, OfficeAgentStatus>;
  readonly partition: OfficePopulation;
}): OfficeSceneInput {
  return {
    agents: args.agents,
    visibleAgentIds: new Set(args.agents.map((agent) => agent.id)),
    statusById: args.statusById,
    partition: args.partition,
    activityById: new Map<string, number>(),
    viewport: canvasViewport(VIEWPORTS[0]),
    openRequestsByReceiver: new Map<string, number>(),
    pulse: null,
    pulseKey: null,
    stepMs: 800,
    cursorMs: null,
    clockMs: 0,
    playing: false,
    reducedMotion: false,
    feedSettled: false,
  };
}

function initialInput(
  epic: OfficeTestEpic,
  viewport: OfficeSize,
): OfficePlanInput {
  return inputFor(epic, viewport, {
    previous: null,
    needsCapacity: [],
    placesHad: new Map(),
    atWork: new Set(),
    occupancy: new Map(),
  });
}

function hostKey(hostId: string | null): string {
  return hostId ?? "<unattributed>";
}

function withinRect(
  rect: {
    readonly col: number;
    readonly row: number;
    readonly cols: number;
    readonly rows: number;
  },
  tile: { readonly col: number; readonly row: number },
): boolean {
  return (
    tile.col >= rect.col &&
    tile.col < rect.col + rect.cols &&
    tile.row >= rect.row &&
    tile.row < rect.row + rect.rows
  );
}

function assertSeats(
  layout: OfficeLayout,
  agentIds: ReadonlySet<string>,
): void {
  const seatIds = new Set<string>();
  for (const seat of layout.seats.values()) {
    expect(seatIds.has(seat.seatId)).toBe(false);
    seatIds.add(seat.seatId);
    expect(layout.floors[seat.floorIndex]).toBeDefined();
  }

  const occupants = new Set<string>();
  for (const [agentId, desk] of layout.desks) {
    expect(agentIds.has(agentId)).toBe(true);
    expect(occupants.has(agentId)).toBe(false);
    occupants.add(agentId);
    expect(layout.seats.get(desk.seatId)).toEqual(desk);

    const floor = layout.floors[desk.floorIndex];
    expect(desk.hostId).toBe(floor.hostId);
    expect(layout.walkable[desk.chairTile.row]?.[desk.chairTile.col]).toBe(
      false,
    );
    expect(findOfficePath(layout, desk.chairTile, floor.doorTile)).not.toBe(
      null,
    );
  }
  expect(occupants).toEqual(agentIds);
}

function assertFloors(layout: OfficeLayout): void {
  for (const floor of layout.floors) {
    for (const tile of floor.corridorTiles) {
      expect(layout.walkable[tile.row]?.[tile.col]).toBe(true);
      expect(tile.row).toBeGreaterThanOrEqual(floor.bounds.row);
      expect(tile.row).toBeLessThan(floor.bounds.row + floor.bounds.rows);
    }
    for (const spot of floor.errandSpots) {
      expect(spot.floorIndex).toBe(layout.floors.indexOf(floor));
      expect(
        layout.walkable[spot.approachTile.row]?.[spot.approachTile.col],
      ).toBe(true);
    }
  }
}

function assertRooms(layout: OfficeLayout): void {
  for (const desk of layout.desks.values()) {
    if (desk.roomId === null) continue;
    const room = layout.rooms.find(
      (candidate) => candidate.rootAgentId === desk.roomId,
    );
    expect(room).toBeDefined();
    if (room !== undefined)
      expect(withinRect(room.bounds, desk.deskTile)).toBe(true);
  }
  for (const room of layout.rooms) {
    if (room.visitTile !== null) {
      expect(layout.walkable[room.visitTile.row]?.[room.visitTile.col]).toBe(
        true,
      );
    }
  }
  const corridorViolations: Array<{
    readonly roomId: string;
    readonly floorIndex: number;
    readonly col: number;
    readonly row: number;
  }> = [];
  for (const room of layout.rooms) {
    for (const [floorIndex, floor] of layout.floors.entries()) {
      for (const tile of floor.corridorTiles) {
        if (withinRect(room.bounds, tile)) {
          corridorViolations.push({
            roomId: room.rootAgentId,
            floorIndex,
            col: tile.col,
            row: tile.row,
          });
        }
      }
    }
  }
  expect(corridorViolations).toEqual([]);
}

function assertSigns(
  layout: OfficeLayout,
  agentIds: ReadonlySet<string>,
): void {
  for (const sign of layout.signs) {
    if (sign.ownerAgentId !== null)
      expect(agentIds.has(sign.ownerAgentId)).toBe(true);
  }
}

function assertPlanContract(layout: OfficeLayout, epic: OfficeTestEpic): void {
  const agentIds = new Set(epic.agents.map((agent) => agent.id));
  expect(layout.desks.size).toBe(epic.agents.length);
  assertSeats(layout, agentIds);
  assertFloors(layout);
  assertRooms(layout);
  assertSigns(layout, agentIds);
}

/**
 * A STOREY'S OWN SLOTS per floor, which is what "nine seats per storey" counts.
 *
 * The civic seats on a plaza belong to the host's four rooms rather than to any
 * storey's packing, and there are as many of them as the population asks for -
 * at 309 agents the plaza carries eight beds and sixteen chairs, which would
 * drown the number this is about.
 */
function seatsByFloor(layout: OfficeLayout): Map<number, number> {
  const result = new Map<number, number>();
  for (const seat of layout.seats.values()) {
    if (seat.civicRoomId !== null) continue;
    result.set(seat.floorIndex, (result.get(seat.floorIndex) ?? 0) + 1);
  }
  return result;
}

function agentsByHost(epic: OfficeTestEpic): Map<string, number> {
  const result = new Map<string, number>();
  for (const agent of epic.agents) {
    const key = hostKey(agent.hostId);
    result.set(key, (result.get(key) ?? 0) + 1);
  }
  return result;
}

function floorIndicesByHost(layout: OfficeLayout): Map<string, Set<number>> {
  const result = new Map<string, Set<number>>();
  for (const seat of layout.seats.values()) {
    const floor = layout.floors[seat.floorIndex];
    const key = hostKey(floor.hostId);
    const indices = result.get(key);
    if (indices === undefined) result.set(key, new Set([seat.floorIndex]));
    else indices.add(seat.floorIndex);
  }
  return result;
}

function appendIdleAgent(
  epic: OfficeTestEpic,
  parentId: string | null,
): OfficeTestEpic {
  const id = `growth-${epic.agents.length}`;
  const first = epic.agents[0];
  const newcomer: OfficeAgentInput = {
    ...first,
    id,
    name: id,
    parentId,
    hostId: first.hostId,
    archivedAt: null,
    archived: false,
    createdAt: first.createdAt + epic.agents.length + 1,
  };
  return {
    agents: [...epic.agents, newcomer],
    statusById: new Map(epic.statusById).set(id, "idle"),
  };
}

function occupiedReserves(layout: OfficeLayout): ReadonlyMap<string, string> {
  const assignedSeatIds = new Set(
    [...layout.desks.values()].map((desk) => desk.seatId),
  );
  return new Map(
    [...layout.seats.values()]
      .filter((seat) => !assignedSeatIds.has(seat.seatId))
      .map((seat) => [seat.seatId, "reserved-for-test"]),
  );
}

function expectExistingDesksStable(
  before: OfficeLayout,
  after: OfficeLayout,
  rowShift: number,
): void {
  for (const [agentId, desk] of before.desks) {
    const next = after.desks.get(agentId);
    expect(next).toBeDefined();
    if (next === undefined) continue;
    expect(next.seatId).toBe(desk.seatId);
    expect(next.deskTile).toEqual({
      col: desk.deskTile.col,
      row: desk.deskTile.row + rowShift,
    });
    expect(next.chairTile).toEqual({
      col: desk.chairTile.col,
      row: desk.chairTile.row + rowShift,
    });
  }
}

function canvasViewport(viewport: OfficeSize): OfficeSize {
  const directoryWidth = Math.min(viewport.width * 0.3, 240);
  return { width: viewport.width - directoryWidth, height: viewport.height };
}

function fitZoom(size: OfficeSize, viewport: OfficeSize): number {
  return Math.min(viewport.width / size.width, viewport.height / size.height);
}

function assertWorldSpriteInBounds(
  drawable: OfficeDrawable,
  bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  },
): void {
  if (drawable.kind !== "sprite") return;
  const size = officeSpriteSize(drawable.sprite);
  expect(drawable.x).toBeGreaterThanOrEqual(bounds.x);
  expect(drawable.y).toBeGreaterThanOrEqual(bounds.y);
  expect(drawable.x + size.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  expect(drawable.y + size.height).toBeLessThanOrEqual(
    bounds.y + bounds.height,
  );
}

function idleDeskState(agentId: string | null): OfficeDeskState {
  return {
    agentId,
    name: agentId,
    accentId: null,
    status: "idle",
    sheeted: false,
    openRequests: 0,
    screenFrame: 0,
    harnessId: null,
    modelTier: "medium",
  };
}

function assertSpotSpritesInBounds(
  layout: OfficeLayout,
  painter: OfficePainter,
  lod: OfficeLod,
  bounds: OfficeRect,
): void {
  for (const floor of layout.floors) {
    for (const spot of floor.errandSpots) {
      for (const world of painter.spotProps(layout, spot, lod))
        assertWorldSpriteInBounds(world.drawable, bounds);
    }
  }
}

describe("oblique plans: shared contract", () => {
  for (const plan of [planTowers, planBuilding]) {
    describe(plan === planTowers ? "Towers" : "Building", () => {
      for (const shape of SHAPES) {
        for (const count of SCALES) {
          it(`${shape} at ${count} agents seats and routes every agent`, () => {
            const epic = makeTestEpic(shape, count, 1);
            const input = initialInput(epic, VIEWPORTS[0]);
            const inputAgents = [...input.agents];
            const inputPartition = input.partition;
            const layout = plan(input);
            assertPlanContract(layout, epic);
            expect(input.agents).toEqual(inputAgents);
            expect(input.partition).toBe(inputPartition);
          });
        }
      }

      it("reports the same measured world size as the real plan", () => {
        for (const viewport of VIEWPORTS) {
          const epic = makeTestEpic("triage", 309, 1);
          const input = initialInput(epic, viewport);
          const layout = plan(input);
          const measure = plan === planTowers ? measureTowers : measureBuilding;
          expect(measure(input)).toEqual({
            width: layout.cols * OFFICE_TILE,
            height: layout.rows * OFFICE_TILE,
          });
        }
      });
    });
  }
});

describe("Towers packing", () => {
  it("uses nine seats per storey and leaves one vacant storey per tower", () => {
    for (const shape of SHAPES) {
      const epic = makeTestEpic(shape, 309, 1);
      const layout = planTowers(initialInput(epic, VIEWPORTS[0]));
      const floors = seatsByFloor(layout);
      const counts = agentsByHost(epic);
      const byHost = floorIndicesByHost(layout);

      for (const count of floors.values()) expect(count).toBe(9);
      for (const key of counts.keys()) {
        const hostFloors = byHost.get(key) ?? new Set<number>();
        const seatFloors = [...hostFloors].map(
          (floorIndex) => layout.floors[floorIndex],
        );
        const towerColumns = new Set(
          seatFloors
            .filter((floor) => floor.bounds.rows === 4)
            .map((floor) => floor.bounds.col),
        );
        const columns = [...towerColumns];
        const span = Math.max(...columns) - Math.min(...columns) + 26;
        expect(span % 26).toBe(0);
        expect(span / 26).toBe(towerColumns.size);
        const liveFloors = seatFloors.filter(
          (floor) => floor.bounds.rows === 4 && floor.bounds.row > 2,
        );
        expect(towerColumns.size).toBeGreaterThan(0);
        const occupied = new Set(
          [...layout.desks.values()]
            .filter((desk) => hostKey(desk.hostId) === key)
            .map((desk) => desk.floorIndex),
        );
        expect(
          liveFloors.filter(
            (floor) => !occupied.has(layout.floors.indexOf(floor)),
          ).length,
        ).toBe(towerColumns.size);
      }
    }
  });

  it("freezes the tower count chosen from the first viewport aspect", () => {
    const epic = makeTestEpic("triage", 309, 1);
    const first = planTowers(initialInput(epic, VIEWPORTS[0]));
    const resized = planTowers(
      inputFor(epic, VIEWPORTS[1], {
        previous: first,
        needsCapacity: [],
        placesHad: new Map(),
        atWork: new Set(),
        occupancy: new Map(),
      }),
    );
    expect(resized.stable).toBe(true);
    expect(resized.cols).toBe(first.cols);
    expect(resized.rows).toBe(first.rows);
    for (const [agentId, desk] of first.desks) {
      expect(resized.desks.get(agentId)?.deskTile).toEqual(desk.deskTile);
      expect(resized.desks.get(agentId)?.chairTile).toEqual(desk.chairTile);
    }
  });

  it("uses a free reserve for an arrival without moving existing tower desks", () => {
    const beforeEpic = makeTestEpic("one-team", 12, 1);
    const before = planTowers(initialInput(beforeEpic, VIEWPORTS[0]));
    const afterEpic = appendIdleAgent(
      beforeEpic,
      beforeEpic.agents[1]?.id ?? null,
    );
    const after = planTowers(
      inputFor(afterEpic, VIEWPORTS[0], {
        previous: before,
        needsCapacity: [],
        placesHad: new Map(),
        atWork: new Set(),
        occupancy: new Map(),
      }),
    );
    expect(after.shiftFromPrevious).toBeNull();
    expectExistingDesksStable(before, after, 0);
    expect(after.desks.has("growth-12")).toBe(true);
  });

  it("inserts a storey on every tower when a reserve-exhausted arrival lands", () => {
    const beforeEpic = makeTestEpic("one-team", 12, 1);
    const before = planTowers(initialInput(beforeEpic, VIEWPORTS[0]));
    const afterEpic = appendIdleAgent(
      beforeEpic,
      beforeEpic.agents[1]?.id ?? null,
    );
    const after = planTowers(
      inputFor(afterEpic, VIEWPORTS[0], {
        previous: before,
        needsCapacity: ["growth-12"],
        placesHad: new Map(),
        atWork: new Set(),
        occupancy: occupiedReserves(before),
      }),
    );
    expect(after.shiftFromPrevious).toEqual({ col: 0, row: 4 });
    expectExistingDesksStable(before, after, 4);
    expect(after.desks.has("growth-12")).toBe(true);
  });
});

describe("Building packing", () => {
  it("marks only live team-room desks for idle dimming", () => {
    const source = makeTestEpic("triage", 40, 1);
    const allWorking: OfficeTestEpic = {
      agents: source.agents,
      statusById: new Map(
        source.agents.map((agent) => [agent.id, "working" as const]),
      ),
    };
    const partition = populationFor(allWorking);
    const teamIds = new Set(
      partition.hosts.flatMap((host) =>
        host.teams.flatMap((team) => team.memberAgentIds),
      ),
    );
    const layout = planBuilding(initialInput(allWorking, VIEWPORTS[0]));
    const teamDesks = [...layout.desks.values()].filter((desk) =>
      teamIds.has(desk.agentId),
    );
    const nonTeamDesks = [...layout.desks.values()].filter(
      (desk) => !teamIds.has(desk.agentId) && desk.kind === "desk",
    );
    expect(teamDesks.length).toBeGreaterThan(0);
    expect(nonTeamDesks.length).toBeGreaterThan(0);
    for (const desk of teamDesks) expect(desk.idleAlpha).toBe(0.55);
    for (const desk of nonTeamDesks) expect(desk.idleAlpha).toBeUndefined();
    const towers = planTowers(initialInput(allWorking, VIEWPORTS[0]));
    expect(
      [...towers.seats.values()].every((seat) => seat.idleAlpha === undefined),
    ).toBe(true);

    const cold = makeTestEpic("one-team", 12, 1);
    const coldEpic: OfficeTestEpic = {
      agents: cold.agents,
      statusById: new Map(cold.agents.map((agent) => [agent.id, "idle"])),
    };
    const coldLayout = planBuilding(initialInput(coldEpic, VIEWPORTS[0]));
    const cubbies = [...coldLayout.seats.values()].filter(
      (seat) => seat.kind === "cubby",
    );
    expect(cubbies.length).toBeGreaterThan(0);
    for (const cubby of cubbies) expect(cubby.idleAlpha).toBeUndefined();
  });

  it("does not hand an arrival the cubby that occupancy gives to somebody planned at another", () => {
    const source = makeTestEpic("one-team", 12, 1);
    const cold: OfficeTestEpic = {
      agents: source.agents,
      statusById: new Map(source.agents.map((agent) => [agent.id, "idle"])),
    };
    const before = planBuilding(initialInput(cold, VIEWPORTS[0]));
    const cubbies = [...before.desks.values()].filter(
      (desk) => desk.kind === "cubby",
    );
    const holder = cubbies.at(0);
    const gone = cubbies.at(-1);
    if (holder === undefined || gone === undefined || holder === gone) {
      throw new Error("expected two agents in cubbies");
    }
    // The cubby of somebody who has gone, which the book now gives to another.
    const occupancy = new Map(
      [...before.desks.values()].map((desk) => [desk.seatId, desk.agentId]),
    );
    occupancy.delete(holder.seatId);
    occupancy.set(gone.seatId, holder.agentId);
    const grown = appendIdleAgent(
      {
        agents: cold.agents.filter((agent) => agent.id !== gone.agentId),
        statusById: cold.statusById,
      },
      null,
    );
    const arrival = grown.agents[grown.agents.length - 1].id;

    const after = planBuilding(
      inputForPartition(grown, populationFor(grown), VIEWPORTS[0], {
        previous: before,
        needsCapacity: [],
        placesHad: new Map(),
        atWork: new Set(),
        occupancy,
      }),
    );

    expect(after.desks.get(arrival)?.kind).toBe("cubby");
    expect(after.desks.get(arrival)?.seatId).not.toBe(gone.seatId);
    const seatIds = [...after.desks.values()].map((desk) => desk.seatId);
    expect(seatIds).toHaveLength(grown.agents.length);
    expect(new Set(seatIds).size).toBe(seatIds.length);
  });

  it("keeps area and aggregate solo plates ownerless through name refresh", () => {
    const source = makeTestEpic("triage", 60, 1);
    const epic: OfficeTestEpic = {
      agents: source.agents,
      statusById: new Map(
        source.agents.map((agent) => [agent.id, "working" as const]),
      ),
    };
    for (const view of [TOWERS_VIEW, BUILDING_VIEW]) {
      const partition = populationFor(epic);
      const scene = new OfficeScene(view, null);
      scene.sync(
        sceneInputFor({
          agents: epic.agents,
          statusById: epic.statusById,
          partition,
        }),
      );
      const before = scene.layout();
      if (before === null) throw new Error("expected a scene layout");
      const aggregate = before.signs.filter(
        (sign) =>
          sign.kind === "area" ||
          (sign.kind === "plate" &&
            (sign.text === "Solo desks" || sign.text.startsWith("Bullpen ·"))),
      );
      expect(aggregate.length).toBeGreaterThan(0);
      for (const sign of aggregate) expect(sign.ownerAgentId).toBeNull();
      const aggregateKeys = new Set(
        aggregate.map(
          (sign) =>
            `${sign.kind}:${sign.tile.col}:${sign.tile.row}:${sign.hostId ?? ""}`,
        ),
      );
      const texts = aggregate.map((sign) => sign.text);

      const renamedAgents = epic.agents.map((agent) => ({
        ...agent,
        name: `renamed-${agent.id}`,
      }));
      const renamedPartition = shownOfficePopulation({
        agents: renamedAgents,
        namedAgentIds: busyAgentIds(epic.statusById),
      });
      scene.sync(
        sceneInputFor({
          agents: renamedAgents,
          statusById: epic.statusById,
          partition: renamedPartition,
        }),
      );
      const after = scene.layout();
      if (after === null) throw new Error("expected renamed layout");
      const afterAggregate = after.signs.filter((sign) =>
        aggregateKeys.has(
          `${sign.kind}:${sign.tile.col}:${sign.tile.row}:${sign.hostId ?? ""}`,
        ),
      );
      expect(afterAggregate).toHaveLength(aggregate.length);
      for (const sign of afterAggregate) expect(sign.ownerAgentId).toBeNull();
      expect(afterAggregate.map((sign) => sign.text)).toEqual(texts);
    }
  });

  it("grows the building for solo arrivals rather than give them a desk a team room keeps free", () => {
    const source = makeTestEpic("triage", 40, 1);
    const base: OfficeTestEpic = {
      agents: source.agents,
      statusById: new Map(
        source.agents.map((agent) => [agent.id, "working" as const]),
      ),
    };
    const before = planBuilding(initialInput(base, VIEWPORTS[0]));
    const occupancy = new Map(
      [...before.desks.values()].map((desk) => [desk.seatId, desk.agentId]),
    );
    const freeRoomSeats = [...before.seats.values()].filter(
      (seat) => !occupancy.has(seat.seatId) && seat.roomId !== null,
    );
    const freeBullpenSeats = [...before.seats.values()].filter(
      (seat) =>
        !occupancy.has(seat.seatId) &&
        seat.roomId === null &&
        // A bed and a waiting-room chair carry no `roomId` either, and neither
        // is a seat an ARRIVAL can be given: the seat book hands those out, for
        // a crash or a wait, and hands them back. Counting them here would ask
        // for more arrivals than there are desks to borrow.
        seat.civicRoomId === null,
    );
    expect(freeRoomSeats.length).toBeGreaterThan(0);
    const template = source.agents.at(0);
    if (template === undefined) throw new Error("expected a source agent");
    const arrivals = Array.from(
      { length: freeBullpenSeats.length + 1 },
      (_unused, index) => ({
        ...template,
        id: `new-solo-${index}`,
        name: `new-solo-${index}`,
        parentId: null,
        createdAt: 100_000 + index,
        archived: false,
        archivedAt: null,
      }),
    );
    const grown: OfficeTestEpic = {
      agents: [...base.agents, ...arrivals],
      statusById: new Map([
        ...base.statusById,
        ...arrivals.map((agent) => [agent.id, "working"] as const),
      ]),
    };
    const afterPartition = shownOfficePopulation({
      agents: grown.agents,
      namedAgentIds: busyAgentIds(grown.statusById),
    });
    const after = planBuilding(
      inputForPartition(grown, afterPartition, VIEWPORTS[0], {
        previous: before,
        needsCapacity: [],
        placesHad: new Map(),
        atWork: new Set(),
        occupancy,
      }),
    );
    // The bullpen is one desk short of the arrivals, and a team has desks free.
    const teamRooms = new Set(
      [...before.desks.values()].flatMap((desk) =>
        desk.roomId === null ? [] : [desk.roomId],
      ),
    );
    const keptFree = freeRoomSeats.filter(
      (seat) => seat.roomId !== null && teamRooms.has(seat.roomId),
    );
    expect(keptFree.length).toBeGreaterThan(0);
    const taken = new Set([...after.desks.values()].map((desk) => desk.seatId));
    expect(keptFree.filter((seat) => taken.has(seat.seatId))).toEqual([]);
    expect(arrivals.every((agent) => after.desks.has(agent.id))).toBe(true);
    expect(after.floors.length).toBeGreaterThan(before.floors.length);

    const team = afterPartition.hosts
      .flatMap((host) => host.teams)
      .find((candidate) => candidate.teamId === "team-0-lead");
    if (team === undefined) throw new Error("expected team-0 roster");
    const teamSigns = after.signs.filter(
      (sign) =>
        sign.ownerAgentId === team.leadAgentId &&
        (sign.kind === "plate" || sign.kind === "board"),
    );
    expect(teamSigns.length).toBeGreaterThan(0);
    for (const sign of teamSigns) {
      expect(sign.agentIds).toEqual(team.memberAgentIds);
    }
  });

  it("gives live teams rooms with one reserve seat per room and puts the rest in partition order cubbies", () => {
    for (const shape of SHAPES) {
      const epic = makeTestEpic(shape, 309, 1);
      const partition = populationFor(epic);
      const layout = planBuilding(initialInput(epic, VIEWPORTS[0]));
      const expectedCubbies: string[] = [];
      for (const host of partition.hosts) {
        for (const team of host.teams) {
          if (!team.live) expectedCubbies.push(...team.memberAgentIds);
        }
        for (const solo of host.solos) {
          if (!solo.named) expectedCubbies.push(solo.agentId);
        }
      }
      const cubbies = [...layout.desks.values()]
        .filter((desk) => desk.kind === "cubby")
        .sort(
          (a, b) =>
            a.floorIndex - b.floorIndex ||
            a.deskTile.row - b.deskTile.row ||
            a.deskTile.col - b.deskTile.col,
        )
        .map((desk) => desk.agentId);
      expect(cubbies).toEqual(expectedCubbies);

      for (const team of partition.hosts.flatMap((host) => host.teams)) {
        if (!team.live) continue;
        const roomIds = new Set(
          team.memberAgentIds.map(
            (agentId) => layout.desks.get(agentId)?.roomId,
          ),
        );
        expect(roomIds.has(null)).toBe(false);
        for (const roomId of roomIds) {
          if (roomId === null) continue;
          const seats = [...layout.seats.values()].filter(
            (seat) => seat.roomId === roomId,
          );
          const desks = [...layout.desks.values()].filter(
            (desk) => desk.roomId === roomId,
          );
          expect(seats.length - desks.length).toBe(1);
          expect(desks.every((desk) => desk.kind === "desk")).toBe(true);
        }
      }
    }
  });

  it("appends a live storey with a four-row shift when capacity is exhausted", () => {
    const beforeEpic = makeTestEpic("one-team", 12, 1);
    const before = planBuilding(initialInput(beforeEpic, VIEWPORTS[0]));
    const afterEpic = appendIdleAgent(
      beforeEpic,
      beforeEpic.agents[1]?.id ?? null,
    );
    const assignedSeatIds = new Set(
      [...before.desks.values()].map((desk) => desk.seatId),
    );
    const occupiedReserves = new Map(
      [...before.seats.values()]
        .filter((seat) => !assignedSeatIds.has(seat.seatId))
        .map((seat) => [seat.seatId, "reserved-for-test"]),
    );
    const after = planBuilding(
      inputFor(afterEpic, VIEWPORTS[0], {
        previous: before,
        needsCapacity: ["growth-12"],
        placesHad: new Map(),
        atWork: new Set(),
        occupancy: occupiedReserves,
      }),
    );
    expect(after.shiftFromPrevious).toEqual({ col: 0, row: 4 });
    expect(after.rows).toBeGreaterThan(before.rows);
    expect(after.stable).toBe(true);
    for (const [agentId, desk] of before.desks) {
      const moved = after.desks.get(agentId);
      expect(moved?.deskTile).toEqual({
        col: desk.deskTile.col,
        row: desk.deskTile.row + 4,
      });
      expect(moved?.chairTile).toEqual({
        col: desk.chairTile.col,
        row: desk.chairTile.row + 4,
      });
    }
  });

  it("appends a cubby storey without shifting the existing world when a row fills", () => {
    const baseEpic = makeTestEpic("many-roots", 45, 1);
    const beforeEpic: OfficeTestEpic = {
      agents: baseEpic.agents,
      statusById: new Map(baseEpic.agents.map((agent) => [agent.id, "idle"])),
    };
    const before = planBuilding(initialInput(beforeEpic, VIEWPORTS[0]));
    const afterEpic = appendIdleAgent(beforeEpic, null);
    const after = planBuilding(
      inputFor(afterEpic, VIEWPORTS[0], {
        previous: before,
        needsCapacity: [],
        placesHad: new Map(),
        atWork: new Set(),
        occupancy: new Map(),
      }),
    );
    expect(after.shiftFromPrevious).toBeNull();
    expect(after.rows).toBeGreaterThan(before.rows);
    expect(after.stable).toBe(true);
  });

  it("keeps cubby geometry across a status flip and takes a team a message names into a room", () => {
    const base = makeTestEpic("one-team", 6, 1);
    const coldEpic: OfficeTestEpic = {
      agents: base.agents,
      statusById: new Map(base.agents.map((agent) => [agent.id, "idle"])),
    };
    const before = planBuilding(initialInput(coldEpic, VIEWPORTS[0]));
    const flipped: OfficeTestEpic = {
      agents: coldEpic.agents,
      statusById: new Map(coldEpic.statusById).set(
        coldEpic.agents[2]?.id ?? "",
        "working",
      ),
    };
    const afterFlip = planBuilding(
      inputForPartition(flipped, populationFor(coldEpic), VIEWPORTS[0], {
        previous: before,
        needsCapacity: [],
        placesHad: new Map(),
        atWork: new Set(),
        occupancy: new Map(),
      }),
    );
    expectExistingDesksStable(before, afterFlip, 0);
    const hqId = base.agents[0]?.id;
    for (const [agentId, desk] of before.desks) {
      expect(desk.kind).toBe(agentId === hqId ? "desk" : "cubby");
      expect(afterFlip.desks.get(agentId)?.kind).toBe(desk.kind);
    }

    const appended = appendIdleAgent(coldEpic, coldEpic.agents[1]?.id ?? null);
    const named: OfficeTestEpic = {
      agents: appended.agents,
      statusById: new Map(appended.statusById).set("growth-6", "working"),
    };
    const afterChild = planBuilding(
      inputFor(named, VIEWPORTS[0], {
        previous: before,
        needsCapacity: [],
        placesHad: new Map(),
        atWork: new Set(),
        occupancy: new Map(),
      }),
    );
    const desks = [...afterChild.desks.values()];
    expect(desks).toHaveLength(7);
    expect(desks.every((desk) => desk.kind === "desk")).toBe(true);
    const teamRooms = new Set(
      desks.filter((desk) => desk.agentId !== hqId).map((desk) => desk.roomId),
    );
    expect(teamRooms.has(null)).toBe(false);
  });

  it("places a second host in an adjacent building and marks the skybridge", () => {
    const epic = makeTestEpic("two-hosts", 60, 1);
    const layout = planBuilding(initialInput(epic, VIEWPORTS[0]));
    const hostIds = new Set(epic.agents.map((agent) => hostKey(agent.hostId)));
    const floorHosts = new Set(
      layout.floors.map((floor) => hostKey(floor.hostId)),
    );
    expect(floorHosts.size).toBe(hostIds.size);
    expect(layout.signs.filter((sign) => sign.kind === "host")).toHaveLength(
      hostIds.size,
    );
    expect(layout.props.some((prop) => prop.sprite.name === "skybridge")).toBe(
      true,
    );
  });
});

describe("oblique painters", () => {
  it("classifies overview floors by their plan kind rather than row count", () => {
    for (const view of [TOWERS_VIEW, BUILDING_VIEW]) {
      const layout = view.plan(
        initialInput(
          makeTestEpic("triage", 309, 1),
          canvasViewport(VIEWPORTS[0]),
        ),
      );
      const plazaIndex = layout.floors.findIndex((_, index) =>
        obliqueIsPlaza(layout, index),
      );
      expect(plazaIndex).toBeGreaterThanOrEqual(0);
      if (plazaIndex < 0) throw new Error("expected a canonical plaza floor");
      const storeyIndex = layout.floors.findIndex(
        (floor, index) => index !== plazaIndex && floor.bounds.rows === 4,
      );
      expect(storeyIndex).toBeGreaterThan(0);
      if (storeyIndex <= 0) throw new Error("expected a storey floor");
      const plaza = layout.floors[plazaIndex];
      const storey = layout.floors[storeyIndex];
      const resized = {
        ...layout,
        floors: layout.floors.map((floor, index) => {
          if (index === plazaIndex) {
            return { ...floor, bounds: { ...floor.bounds, rows: 4 } };
          }
          if (index === storeyIndex) {
            return { ...floor, bounds: { ...floor.bounds, rows: 5 } };
          }
          return floor;
        }),
      };
      const plazaBlocks = view.painter
        .floor(resized, { ...plaza.bounds, rows: 4 }, 0)
        .filter(
          (drawable) =>
            drawable.kind === "block" &&
            drawable.x === plaza.bounds.col * OFFICE_TILE &&
            drawable.y === plaza.bounds.row * OFFICE_TILE &&
            drawable.width === plaza.bounds.cols * OFFICE_TILE &&
            drawable.height === 4 * OFFICE_TILE,
        );
      const storeyBlocks = view.painter
        .floor(resized, { ...storey.bounds, rows: 5 }, 0)
        .filter(
          (drawable) =>
            drawable.kind === "block" &&
            drawable.x === storey.bounds.col * OFFICE_TILE &&
            drawable.y === storey.bounds.row * OFFICE_TILE &&
            drawable.width === storey.bounds.cols * OFFICE_TILE &&
            drawable.height === 5 * OFFICE_TILE,
        );
      expect(plazaBlocks).toEqual(
        expect.arrayContaining([expect.objectContaining({ fill: "plaza" })]),
      );
      expect(storeyBlocks).toEqual(
        expect.arrayContaining([expect.objectContaining({ fill: "storey" })]),
      );
    }
  });

  for (const view of [TOWERS_VIEW, BUILDING_VIEW]) {
    it(`${view.id} bounds repeated visible fixture reads to the viewport`, () => {
      const epic = makeTestEpic("triage", 1000, 1);
      let propReads = 0;
      const wrappedView = {
        ...view,
        plan: (input: OfficePlanInput): OfficeLayout => {
          const layout = view.plan(input);
          return {
            ...layout,
            props: new Proxy(layout.props, {
              get(target, key, receiver) {
                if (typeof key === "string" && /^\d+$/.test(key)) {
                  propReads += 1;
                }
                const value: unknown = Reflect.get(target, key, receiver);
                return value;
              },
            }),
          };
        },
      };
      const data = sceneInputFor({
        agents: epic.agents,
        statusById: epic.statusById,
        partition: populationFor(epic),
      });
      const scene = new OfficeScene(wrappedView, null);
      scene.sync(data);
      const layout = scene.layout();
      if (layout === null) throw new Error("expected a scene layout");
      const plaza = layout.floors.at(0);
      if (plaza === undefined) throw new Error("expected a plaza floor");
      const rect = {
        x: plaza.bounds.col * OFFICE_TILE,
        y: plaza.bounds.row * OFFICE_TILE,
        width: 400,
        height: 80,
      };
      scene.frame(1, rect);
      propReads = 0;
      scene.frame(1, rect);
      expect(propReads, `${view.id} repeated frame prop reads`).toBeLessThan(
        10_000,
      );
    });
  }

  const chunkSource = makeTestEpic("many-roots", 3, 1);
  const chunkEpic: OfficeTestEpic = {
    agents: chunkSource.agents.map((agent, index) => ({
      ...agent,
      hostId: `host-${index}`,
    })),
    statusById: chunkSource.statusById,
  };
  for (const view of [TOWERS_VIEW, BUILDING_VIEW]) {
    it(`${view.id} includes static sprites overlapping a 512px chunk edge`, () => {
      const layout = view.plan(initialInput(chunkEpic, VIEWPORTS[0]));
      const all = view.painter.floor(
        layout,
        { col: 0, row: 0, cols: layout.cols, rows: layout.rows },
        1,
      );
      const reception = all.find(
        (drawable) =>
          drawable.kind === "sprite" &&
          drawable.sprite.name === "reception" &&
          drawable.x === 1008,
      );
      expect(reception).toBeDefined();
      const leftChunk = view.painter.floor(
        layout,
        { col: 32, row: 0, cols: 32, rows: 32 },
        1,
      );
      const rightChunk = view.painter.floor(
        layout,
        { col: 64, row: 0, cols: 32, rows: 32 },
        1,
      );
      expect(
        leftChunk.some(
          (drawable) =>
            drawable.kind === "sprite" &&
            drawable.sprite.name === "reception" &&
            drawable.x === 1008,
        ),
      ).toBe(true);
      expect(
        rightChunk.some(
          (drawable) =>
            drawable.kind === "sprite" &&
            drawable.sprite.name === "reception" &&
            drawable.x === 1008,
        ),
      ).toBe(true);
    });
  }

  it("uses a world stream and an identity projector for both plans", () => {
    const epic = makeTestEpic("triage", 309, 1);
    for (const view of [TOWERS_VIEW, BUILDING_VIEW]) {
      const layout = view.plan(
        initialInput(epic, canvasViewport(VIEWPORTS[0])),
      );
      const painter = view.painter;
      const projector = painter.projector(layout);
      expect(painter.depth).toBe("world");
      expect(projector.project(2.5, 3)).toEqual({ x: 40, y: 48 });
      expect(projector.bounds).toEqual({
        x: 0,
        y: 0,
        width: layout.cols * OFFICE_TILE,
        height: layout.rows * OFFICE_TILE,
      });

      const desk = [...layout.desks.values()].find(
        (candidate) => candidate.kind === "desk",
      );
      expect(desk).toBeDefined();
      if (desk !== undefined) {
        const front = painter
          .seatProps(layout, desk, idleDeskState(desk.agentId), 2)
          .find(
            (item) =>
              item.drawable.kind === "sprite" &&
              item.drawable.sprite.name === "desk-front",
          );
        expect(front).toBeDefined();
        if (front !== undefined) {
          expect(front.depth).toBe(
            (desk.chairTile.row + 1) * OFFICE_TILE + 0.1,
          );
          expect(front.depth).toBeLessThan(
            (desk.chairTile.row + 2) * OFFICE_TILE,
          );
        }
      }
    }
  });

  it("draws cubby frames and overview silhouettes without desk props", () => {
    const epic = makeTestEpic("triage", 309, 1);
    const layout = planBuilding(
      initialInput(epic, canvasViewport(VIEWPORTS[0])),
    );
    const cubby = [...layout.desks.values()].find(
      (candidate) => candidate.kind === "cubby",
    );
    expect(cubby).toBeDefined();
    if (cubby === undefined) return;
    const painter = BUILDING_VIEW.painter;
    expect(
      painter.seatProps(layout, cubby, idleDeskState(cubby.agentId), 0),
    ).toEqual([]);
    const overview = painter.seatProps(
      layout,
      cubby,
      idleDeskState(cubby.agentId),
      1,
    );
    const close = painter.seatProps(
      layout,
      cubby,
      idleDeskState(cubby.agentId),
      2,
    );
    const overviewNames = overview.flatMap((item) =>
      item.drawable.kind === "sprite" ? [item.drawable.sprite.name] : [],
    );
    const closeNames = close.flatMap((item) =>
      item.drawable.kind === "sprite" ? [item.drawable.sprite.name] : [],
    );
    expect(overviewNames).toEqual(
      expect.arrayContaining(["cubby", "silhouette"]),
    );
    expect(closeNames).toContain("cubby");
    expect(closeNames).not.toContain("silhouette");
    for (const name of [...overviewNames, ...closeNames]) {
      expect(name).not.toMatch(/monitor|nameplate|envelope/);
    }
  });

  it("emits a canonical plaza fixture once and suppresses its live-floor aliases", () => {
    const epic = makeTestEpic("triage", 309, 1);
    const layout = planBuilding(
      initialInput(epic, canvasViewport(VIEWPORTS[0])),
    );
    const entries = layout.floors.flatMap((floor) =>
      floor.errandSpots.map((spot) => ({ hostId: floor.hostId, spot })),
    );
    const groups = new Map<string, typeof entries>();
    for (const entry of entries) {
      const key = `${hostKey(entry.hostId)}/${entry.spot.fixtureId}`;
      const group = groups.get(key);
      if (group === undefined) groups.set(key, [entry]);
      else group.push(entry);
    }
    const group = [...groups.values()].find((candidates) => {
      const floors = new Set(
        candidates.map((candidate) => candidate.spot.floorIndex),
      );
      return floors.size > 1;
    });
    expect(group).toBeDefined();
    if (group === undefined) return;
    const emitted = group.map((entry) => ({
      entry,
      props: BUILDING_VIEW.painter.spotProps(layout, entry.spot, 1),
    }));
    const canonical = emitted.find((entry) => entry.props.length > 0);
    expect(canonical).toBeDefined();
    if (canonical === undefined) return;
    for (const alias of emitted.filter(
      (entry) =>
        entry.entry.spot.floorIndex !== canonical.entry.spot.floorIndex,
    )) {
      expect(alias.props).toEqual([]);
    }
  });

  it("clips the overview block map to the requested tile chunk", () => {
    const epic = makeTestEpic("triage", 309, 1);
    for (const view of [TOWERS_VIEW, BUILDING_VIEW]) {
      const layout = view.plan(
        initialInput(epic, canvasViewport(VIEWPORTS[0])),
      );
      const tiles = { col: 5, row: 5, cols: 8, rows: 8 };
      const blocks = view.painter.floor(layout, tiles, 0);
      expect(blocks.length).toBeGreaterThan(0);
      expect(
        blocks.some(
          (block) => block.kind === "block" && block.fill === "building",
        ),
      ).toBe(true);
      expect(
        blocks.some(
          (block) => block.kind === "block" && block.fill === "storey",
        ),
      ).toBe(true);
      for (const block of blocks) {
        expect(block.kind).toBe("block");
        if (block.kind !== "block") continue;
        expect(block.x).toBeGreaterThanOrEqual(tiles.col * OFFICE_TILE);
        expect(block.y).toBeGreaterThanOrEqual(tiles.row * OFFICE_TILE);
        expect(block.x + block.width).toBeLessThanOrEqual(
          (tiles.col + tiles.cols) * OFFICE_TILE,
        );
        expect(block.y + block.height).toBeLessThanOrEqual(
          (tiles.row + tiles.rows) * OFFICE_TILE,
        );
      }
    }
  });

  it("uses the occupant team accent on cubbies", () => {
    const layout = planBuilding(
      initialInput(
        makeTestEpic("triage", 309, 1),
        canvasViewport(VIEWPORTS[0]),
      ),
    );
    const cubby = [...layout.seats.values()].find(
      (seat) => seat.kind === "cubby",
    );
    if (cubby === undefined) throw new Error("Expected a cubby");
    const state = { ...idleDeskState("occupant"), accentId: "team-lead" };
    const props = BUILDING_VIEW.painter.seatProps(layout, cubby, state, 1);
    const frame = props.find(
      (item) =>
        item.drawable.kind === "sprite" &&
        item.drawable.sprite.name === "cubby",
    );
    if (frame?.drawable.kind !== "sprite")
      throw new Error("Expected a cubby frame");
    expect(frame.drawable.sprite.tint).toBe(
      agentAppearance("team-lead", "chat", null).shirt,
    );
    expect(
      props.find(
        (item) =>
          item.drawable.kind === "sprite" &&
          item.drawable.sprite.name === "silhouette",
      )?.ownerAgentId,
    ).toBe("occupant");
  });

  it("aliases lead-only HQ boards across live storeys within each host", () => {
    for (const view of [TOWERS_VIEW, BUILDING_VIEW]) {
      const layout = view.plan(
        initialInput(
          makeTestEpic("two-hosts", 309, 1),
          canvasViewport(VIEWPORTS[0]),
        ),
      );
      for (const [floorIndex, floor] of layout.floors.entries()) {
        const boards = floor.errandSpots.filter(
          (spot) => spot.kind === "whiteboard",
        );
        const desks = [...layout.seats.values()].filter(
          (seat) => seat.floorIndex === floorIndex && seat.kind === "desk",
        );
        if (desks.length === 0) {
          expect(boards).toHaveLength(0);
          continue;
        }
        if (floor.bounds.row > 2) expect(boards).toHaveLength(3);
        for (const board of boards) {
          expect(board.audience).toEqual({ kind: "leads" });
          const canonical = layout.floors.find(
            (candidate) =>
              candidate.bounds.row <= board.tile.row &&
              candidate.bounds.row + candidate.bounds.rows > board.tile.row &&
              candidate.bounds.col <= board.tile.col &&
              candidate.bounds.col + candidate.bounds.cols > board.tile.col,
          );
          expect(canonical?.hostId).toBe(floor.hostId);
          expect(
            canonical?.errandSpots.some(
              (spot) => spot.fixtureId === board.fixtureId,
            ),
          ).toBe(true);
        }
      }
    }
  });

  it("keeps lod-one and lod-two emitted sprites inside projected bounds", () => {
    const epic = makeTestEpic("triage", 309, 1);
    for (const view of [TOWERS_VIEW, BUILDING_VIEW]) {
      const layout = view.plan(
        initialInput(epic, canvasViewport(VIEWPORTS[0])),
      );
      const painter = view.painter;
      const projector = painter.projector(layout);
      const tileRect = { col: 0, row: 0, cols: layout.cols, rows: layout.rows };
      for (const lod of [1, 2] as const) {
        for (const drawable of painter.floor(layout, tileRect, lod)) {
          assertWorldSpriteInBounds(drawable, projector.bounds);
        }
        for (const seat of layout.seats.values()) {
          const desk = [...layout.desks.values()].find(
            (candidate) => candidate.seatId === seat.seatId,
          );
          const state = idleDeskState(desk?.agentId ?? null);
          for (const world of painter.seatProps(layout, seat, state, lod)) {
            assertWorldSpriteInBounds(world.drawable, projector.bounds);
          }
        }
        assertSpotSpritesInBounds(layout, painter, lod, projector.bounds);
      }
    }
  });
});

describe("oblique fit ranges", () => {
  const fitPins = {
    towers: {
      wide: { 309: 0.68359375, 1000: 0.4166666667 },
      narrow: { 309: 0.3814102564, 1000: 0.2288461538 },
    },
    building: {
      wide: { 309: 0.9943181818, 1000: 0.6842105263 },
      narrow: { 309: 0.6071428571, 1000: 0.4131944444 },
    },
  } as const;

  for (const viewport of VIEWPORTS) {
    for (const count of [309, 1000] as const) {
      it(`pins measured ${viewport.width}x${viewport.height} fit at ${count}`, () => {
        const epic = makeTestEpic("triage", count, 1);
        const canvas = canvasViewport(viewport);
        const input = initialInput(epic, canvas);
        const wide = viewport.width > 1000;
        for (const [name, measure] of [
          ["towers", measureTowers],
          ["building", measureBuilding],
        ] as const) {
          const zoom = fitZoom(measure(input), canvas);
          const expected = fitPins[name][wide ? "wide" : "narrow"][count];
          expect(
            zoom,
            `${name} ${count} at ${viewport.width}x${viewport.height}`,
          ).toBeGreaterThanOrEqual(expected * 0.9);
          expect(
            zoom,
            `${name} ${count} at ${viewport.width}x${viewport.height}`,
          ).toBeLessThanOrEqual(expected * 1.1);
        }
      });
    }
  }
});

/**
 * Rule 2 (finding M3-towers): a plate's box used to be centred on its
 * text at whatever length the plan wrote, never checked against the pod it
 * sat over - `TEAM-6-LE│TEAM-8-LEAD│TEAM-10-LEAD` clipped across three
 * neighbouring pods because nothing shrank the reading OR checked its box
 * against the next one's. The general property below is `office-board-fit
 * .test.ts`'s own shape, run over every resolved PLATE (not board) the two
 * bench populations produce: it fits its own pod in pixels, it fits the
 * renderer's character budget (so nothing is left for the renderer to cut),
 * and no two plates on one storey's row overlap. The case after it pins the
 * live sitting's own reproduction.
 */
describe("oblique plates: fixup 6 rule 2 - plates fit their pods and never overlap", () => {
  const ZOOMS: ReadonlyArray<number> = [0.7, 0.92, 1.6];
  const BENCH_POPULATIONS: ReadonlyArray<{
    readonly label: string;
    readonly epic: OfficeTestEpic;
  }> = [
    { label: "two-hosts/400", epic: makeTestEpic("two-hosts", 400, 1) },
    { label: "many-roots/1000", epic: makeTestEpic("many-roots", 1000, 1) },
  ];

  function plateFitAndOverlapOffenders(args: {
    readonly label: string;
    readonly viewId: string;
    readonly drawn: ReadonlyArray<OfficeSignToDraw>;
    readonly zoom: number;
  }): string[] {
    const { label, viewId, drawn, zoom } = args;
    const offenders: string[] = [];
    for (const entry of drawn) {
      const available = entry.sign.widthTiles * OFFICE_TILE * zoom;
      const measured = measure(entry.text);
      if (measured > available) {
        offenders.push(
          `${label}/${viewId}/zoom=${zoom}: "${entry.text}" measures ${measured}px over its ${available}px pod`,
        );
      }
      const maxChars =
        entry.sign.widthTiles >= 2
          ? OFFICE_SIGN_PLATE_MAX_CHARS
          : OFFICE_SIGN_NARROW_PLATE_MAX_CHARS;
      if (entry.text.length > maxChars) {
        offenders.push(
          `${label}/${viewId}/zoom=${zoom}: "${entry.text}" is ${entry.text.length} chars, over its ${maxChars}-char budget`,
        );
      }
    }
    // NO TWO PLATES ON ONE STOREY'S ROW OVERLAP. Grouped by the sign's own
    // tile row, which is the storey: two plates on different storeys stack
    // above and below each other and were never the finding's overlap.
    const byRow = new Map<number, OfficeSignToDraw[]>();
    for (const entry of drawn) {
      const row = entry.sign.tile.row;
      const bucket = byRow.get(row);
      if (bucket === undefined) byRow.set(row, [entry]);
      else bucket.push(entry);
    }
    for (const bucket of byRow.values()) {
      const boxes = bucket
        .map((entry) => {
          const width = measure(entry.text);
          const center = officeSignCenterX(entry) * zoom;
          return {
            left: center - width / 2,
            right: center + width / 2,
            text: entry.text,
          };
        })
        .sort((a, b) => a.left - b.left);
      for (let i = 1; i < boxes.length; i += 1) {
        if (boxes[i].left < boxes[i - 1].right) {
          offenders.push(
            `${label}/${viewId}/zoom=${zoom}: "${boxes[i - 1].text}" overlaps "${boxes[i].text}"`,
          );
        }
      }
    }
    return offenders;
  }

  it("keeps every resolved plate within its own pod's pixels and the renderer's character budget, and never overlapping its neighbour on the same storey, across both bench populations and every supported zoom", () => {
    const offenders: string[] = [];
    let combinationsChecked = 0;
    for (const { label, epic } of BENCH_POPULATIONS) {
      const statusById = new Map(epic.statusById);
      const names = new Map(epic.agents.map((agent) => [agent.id, agent.name]));
      const visibleAgentIds = new Set(epic.agents.map((agent) => agent.id));
      for (const view of [TOWERS_VIEW, BUILDING_VIEW]) {
        const layout = view.plan(initialInput(epic, VIEWPORTS[0]));
        // EVERY plate, not only the ones that declare a ladder: "the plates
        // this view draws all fit" is the property, and a filter on the field
        // the fix added would make the case pass on a plan that had stopped
        // declaring one.
        const plates = layout.signs.filter((sign) => sign.kind === "plate");
        expect(plates.length).toBeGreaterThan(0);
        for (const zoom of ZOOMS) {
          combinationsChecked += 1;
          const drawn = officeSignsToDraw({
            floors: layout.floors,
            civicTally: NO_CIVIC_COUNTS,
            clock: STILL_SIGN_CLOCK,
            signs: plates,
            visibleAgentIds,
            statusById,
            nameById: names,
            hostNameById: new Map(),
            zoom,
            measure,
            projector: view.painter.projector(layout),
            lod: 1,
          });
          offenders.push(
            ...plateFitAndOverlapOffenders({
              label,
              viewId: view.id,
              drawn,
              zoom,
            }),
          );
        }
      }
    }
    // Not vacuous: real plates, on both populations and views, were actually
    // exercised - otherwise an empty `offenders` array would prove nothing.
    expect(combinationsChecked).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });

  it("keeps team-6/-8/-10's adjacent two- and three-desk pods on Towers from colliding, at the live sitting's own reproduction", () => {
    const epic = makeTestEpic("two-hosts", 400, 1);
    const statusById = new Map(epic.statusById);
    const names = new Map(epic.agents.map((agent) => [agent.id, agent.name]));
    const visibleAgentIds = new Set(epic.agents.map((agent) => agent.id));
    const layout = TOWERS_VIEW.plan(initialInput(epic, VIEWPORTS[0]));
    const plates = ["team-6-lead", "team-8-lead", "team-10-lead"].map(
      (text) => {
        const sign = layout.signs.find(
          (candidate) => candidate.kind === "plate" && candidate.text === text,
        );
        if (sign === undefined) throw new Error(`expected a ${text} plate`);
        return sign;
      },
    );
    const resolvedAt = (zoom: number) =>
      officeSignsToDraw({
        floors: layout.floors,
        civicTally: NO_CIVIC_COUNTS,
        clock: STILL_SIGN_CLOCK,
        signs: plates,
        visibleAgentIds,
        statusById,
        nameById: names,
        hostNameById: new Map(),
        zoom,
        measure,
        projector: TOWERS_VIEW.painter.projector(layout),
        lod: 1,
      });
    for (const zoom of [0.7, 0.92, 1.6]) {
      const drawn = resolvedAt(zoom);
      expect(drawn).toHaveLength(3);
      const sorted = [...drawn].sort(
        (a, b) => officeSignCenterX(a) - officeSignCenterX(b),
      );
      for (let i = 1; i < sorted.length; i += 1) {
        const prevRight =
          officeSignCenterX(sorted[i - 1]) * zoom +
          measure(sorted[i - 1].text) / 2;
        const nextLeft =
          officeSignCenterX(sorted[i]) * zoom - measure(sorted[i].text) / 2;
        // NO OVERLAP. The reproduction was `TEAM-6-LE│TEAM-8-LEAD│TEAM-10-
        // LEAD` clipping across three pods; the boxes below never cross now.
        expect(nextLeft).toBeGreaterThanOrEqual(prevRight);
      }
    }
    // The two FOUR-TILE pods never keep the full `team-N-lead` reading - the
    // reproduction's own overflow - while the EIGHT-TILE `team-10-lead` pod
    // has the room for it at office zoom.
    const byText = new Map(
      resolvedAt(1).map((entry) => [entry.sign.text, entry.text]),
    );
    // All three plates resolve at office zoom: a dropped plate would make the
    // two negative readings below pass on `undefined`.
    expect(byText.size).toBe(3);
    expect(byText.get("team-6-lead")).not.toBe("team-6-lead");
    expect(byText.get("team-8-lead")).not.toBe("team-8-lead");
    expect(byText.get("team-10-lead")).toBe("team-10-lead");
  });

  it("pins team-26-lead's own pod ladder at zooms 0.7, 0.92 and 1.6", () => {
    const epic = makeTestEpic("two-hosts", 400, 1);
    const statusById = new Map(epic.statusById);
    const names = new Map(epic.agents.map((agent) => [agent.id, agent.name]));
    const visibleAgentIds = new Set(epic.agents.map((agent) => agent.id));
    const layout = TOWERS_VIEW.plan(initialInput(epic, VIEWPORTS[0]));
    const sign = layout.signs.find(
      (candidate) =>
        candidate.kind === "plate" && candidate.text === "team-26-lead",
    );
    if (sign === undefined) throw new Error("expected a team-26-lead plate");
    // FIVE tiles at this population - checked here rather than assumed, since
    // the pod a real plan gives a lead is a fact about the packing. Six until
    // the plate stopped short of the tile its own team board letters: the pod is
    // still six wide, and the sixth is the board's.
    expect(sign.widthTiles).toBe(5);
    const resolvedAt = (zoom: number): string | undefined =>
      officeSignsToDraw({
        floors: layout.floors,
        civicTally: NO_CIVIC_COUNTS,
        clock: STILL_SIGN_CLOCK,
        signs: [sign],
        visibleAgentIds,
        statusById,
        nameById: names,
        hostNameById: new Map(),
        zoom,
        measure,
        projector: TOWERS_VIEW.painter.projector(layout),
        lod: 1,
      })[0]?.text;
    // At 0.7 the team's count needs some of the plate's pixels for the board.
    expect(resolvedAt(0.7)).toBe("t-26");
    expect(resolvedAt(0.92)).toBe("team-26");
    expect(resolvedAt(1.6)).toBe("team-26-lead");
  });
});

/** Which desks `BUILDING_VIEW` draws with nobody at them, for these facts. */
function spareDesksOf(
  layout: OfficeLayout,
  facts: OfficeFacts,
): OfficeSpareDesks {
  if (BUILDING_VIEW.spareDesks === null) {
    throw new Error("expected Building to draw empty desks");
  }
  return BUILDING_VIEW.spareDesks(layout, facts, {
    lent: new Map(),
    owed: new Map(),
  });
}

/** Nine empty desks on a storey would otherwise say the same word nine times. */
describe("oblique views: one empty desk of a storey says reserve", () => {
  const input = initialInput(makeTestEpic("two-hosts", 400, 1), VIEWPORTS[0]);

  function officeWithSpares() {
    const layout = planBuilding(input);
    const spare = spareDesksOf(layout, input);
    const desks = [...layout.seats.values()].filter(
      (seat) => seat.kind === "desk",
    );
    const drawnEmpty = desks.filter((seat) => spare.seatIds.has(seat.seatId));
    /** What the painter draws at a desk the scene shows as empty. */
    const propsOf = (seat: OfficeSeat) =>
      BUILDING_VIEW.painter.seatProps(
        layout,
        seat,
        {
          ...idleDeskState(null),
          saysReserve: spare.letteredSeatIds.has(seat.seatId),
        },
        2,
      );
    return { spare, desks, drawnEmpty, propsOf };
  }

  it("letters one drawn desk of each storey that has any, on two-hosts/400 Building", () => {
    const { spare, drawnEmpty, propsOf } = officeWithSpares();
    const storeys = new Set(drawnEmpty.map((seat) => seat.floorIndex));
    const lettered = drawnEmpty.filter((seat) =>
      propsOf(seat).some(
        (item) =>
          item.drawable.kind === "label" && item.drawable.text === "reserve",
      ),
    );

    expect(storeys.size).toBeGreaterThan(9);
    expect(drawnEmpty.length).toBeGreaterThan(50);
    expect(lettered.map((seat) => seat.seatId).sort()).toEqual(
      [...spare.letteredSeatIds].sort(),
    );
    expect(lettered.map((seat) => seat.floorIndex).sort()).toEqual(
      [...storeys].sort(),
    );
  });

  it("letters the drawn desk nearest the storey's own centre column", () => {
    const { spare, desks, drawnEmpty } = officeWithSpares();
    for (const floorIndex of new Set(
      drawnEmpty.map((seat) => seat.floorIndex),
    )) {
      const cols = desks
        .filter((seat) => seat.floorIndex === floorIndex)
        .map((seat) => seat.deskTile.col);
      const centre = (Math.min(...cols) + Math.max(...cols)) / 2;
      const [nearest] = drawnEmpty
        .filter((seat) => seat.floorIndex === floorIndex)
        .sort(
          (one, other) =>
            Math.abs(one.deskTile.col - centre) -
              Math.abs(other.deskTile.col - centre) ||
            one.deskTile.col - other.deskTile.col,
        );

      expect(spare.letteredSeatIds).toContain(nearest.seatId);
    }
  });

  it("letters below the desk front's own bottom edge, not across its face", () => {
    const { spare, drawnEmpty, propsOf } = officeWithSpares();
    const deskFrontHeight = officeSpriteSize({ name: "desk-front" }).height;
    let checked = 0;
    for (const seat of drawnEmpty) {
      if (!spare.letteredSeatIds.has(seat.seatId)) continue;
      const props = propsOf(seat);
      const deskFront = props.find(
        (item) =>
          item.drawable.kind === "sprite" &&
          item.drawable.sprite.name === "desk-front",
      );
      const label = props.find(
        (item) =>
          item.drawable.kind === "label" && item.drawable.text === "reserve",
      );
      if (deskFront === undefined || deskFront.drawable.kind !== "sprite") {
        throw new Error("expected the lettered desk to draw a desk-front");
      }
      if (label === undefined || label.drawable.kind !== "label") {
        throw new Error("expected the lettered desk to carry the label");
      }
      expect(deskFront.drawable.y).toBeGreaterThanOrEqual(
        seat.deskTile.row * OFFICE_TILE,
      );
      // The line a seated agent's name tag lands on, so an empty desk letters
      // level with the occupied one beside it.
      expect(label.drawable.y).toBe(
        (seat.chairTile.row + 1) * OFFICE_TILE + OFFICE_LABEL_GAP,
      );
      expect(label.drawable.y).toBeGreaterThanOrEqual(
        deskFront.drawable.y + deskFrontHeight,
      );
      checked += 1;
    }
    expect(checked).toBeGreaterThan(0);
  });
});

/**
 * The plaza's four civic rooms.
 *
 * Towers and Building share one plaza builder, so every case here runs both
 * modes at both viewports: the bay's width is a function of how many wings the
 * viewport bought, and that is exactly the parameter the bed count rides on.
 */
describe("plaza civic rooms", () => {
  const MODES: ReadonlyArray<readonly [string, typeof planTowers]> = [
    ["towers", planTowers],
    ["building", planBuilding],
  ];
  /** Every sprite this view stands up for an errand, from the recipe itself. */
  const FIXTURE_SPRITES = new Set(
    Object.values(OBLIQUE_FIXTURES).flatMap((parts) =>
      parts.map((part) => part.name),
    ),
  );

  interface PlazaCase {
    readonly layout: OfficeLayout;
    readonly floor: OfficeFloor;
    readonly index: number;
    readonly agents: number;
    readonly label: string;
  }

  function plazasOf(layout: OfficeLayout): ReadonlyArray<number> {
    return layout.floors.flatMap((floor, index) =>
      floor.civic.length > 0 ? [index] : [],
    );
  }

  /**
   * Every plaza of every mode at every scale and viewport, one at a time.
   *
   * The driver exists because these cases would otherwise be four loops deep
   * before their first assertion, and because it can carry the FALSIFIER for
   * all of them: each case walks `floor.civic`, so a view that quietly stopped
   * planning civic rooms would run no assertions at all and report green. The
   * count check below is what turns that into a red.
   */
  function eachPlaza(
    shape: OfficeTestEpicShape,
    scales: ReadonlyArray<number>,
    check: (entry: PlazaCase) => void,
  ): void {
    let seen = 0;
    for (const [name, plan] of MODES) {
      for (const agents of scales) {
        for (const viewport of VIEWPORTS) {
          const epic = makeTestEpic(shape, agents, 1);
          const layout = plan(initialInput(epic, viewport));
          const label = `${name}/${shape}/${agents}/${viewport.width}`;
          const plazas = plazasOf(layout);
          expect(
            plazas.length,
            `${label}: no storey plans a civic room`,
          ).toBeGreaterThan(0);
          for (const index of plazas) {
            seen += 1;
            check({
              layout,
              floor: layout.floors[index],
              index,
              agents,
              label: `${label}/${index}`,
            });
          }
        }
      }
    }
    expect(seen, "no plaza was checked").toBeGreaterThan(0);
  }

  function roomOf(floor: OfficeFloor, kind: OfficeCivicKind): OfficeCivicRoom {
    const found = floor.civic.find((room) => room.kind === kind);
    if (found === undefined) throw new Error(`expected a ${kind}`);
    return found;
  }

  function keysOf(rect: OfficeTileRect): ReadonlyArray<string> {
    const keys: string[] = [];
    for (let row = rect.row; row < rect.row + rect.rows; row += 1)
      for (let col = rect.col; col < rect.col + rect.cols; col += 1)
        keys.push(`${col}/${row}`);
    return keys;
  }

  function civicKeysOf(floor: OfficeFloor): Set<string> {
    return new Set(floor.civic.flatMap((room) => keysOf(room.bounds)));
  }

  function propsByTile(layout: OfficeLayout): Map<string, Set<string>> {
    const found = new Map<string, Set<string>>();
    for (const prop of layout.props) {
      const key = `${prop.tile.col}/${prop.tile.row}`;
      const bucket = found.get(key) ?? new Set<string>();
      bucket.add(prop.sprite.name);
      found.set(key, bucket);
    }
    return found;
  }

  it("gives every host's plaza the four rooms, and no other storey any", () => {
    eachPlaza("two-hosts", [309], ({ layout, floor, index, label }) => {
      // A ROOM IS PHYSICAL, so a host has one of each, on the one storey with a
      // way in from outside. No aliases: an alias would draw the bay's block
      // once per storey in the overview, and hand K3 two ids for one kerb.
      expect(obliqueIsPlaza(layout, index), label).toBe(true);
      expect(
        floor.civic.map((room) => room.kind),
        label,
      ).toEqual(OBLIQUE_CIVIC_KINDS);
      expect(floor.road, label).not.toBeNull();
      for (const room of floor.civic) {
        expect(room.floorIndex, `${label}/${room.kind}`).toBe(index);
      }
    });
    for (const [name, plan] of MODES) {
      const epic = makeTestEpic("two-hosts", 309, 1);
      const layout = plan(initialInput(epic, VIEWPORTS[0]));
      for (const [index, floor] of layout.floors.entries()) {
        if (obliqueIsPlaza(layout, index)) continue;
        expect(floor.civic, `${name}/${index}`).toEqual([]);
        expect(floor.road, `${name}/${index}`).toBeNull();
      }
      // Every agent's host has a plaza it can be carried to.
      const hosts = new Set(
        plazasOf(layout).map((index) => layout.floors[index].hostId),
      );
      for (const agent of epic.agents)
        expect(hosts.has(agent.hostId ?? null), name).toBe(true);
      expect(hosts.size, name).toBe(
        new Set(epic.agents.map((agent) => agent.hostId ?? null)).size,
      );
    }
  });

  it("sizes the ward from the host's population, and stands up no waiting room", () => {
    eachPlaza("triage", SCALES, ({ floor, agents, label }) => {
      const want = civicCapacityFor(agents);
      const beds = roomOf(floor, "infirmary").seatIds.length;
      // THE FORMULA IN FULL, at every scale and both viewports: the bay is
      // placed past the last wing's amenities, so the columns a bigger
      // population buys are columns the ward gets.
      expect(beds, `${label} beds`).toBe(want.beds);
      // Said separately, so a view that fell back on the contract's floor of
      // two would still be visible as a shortfall rather than as a formula.
      expect(beds, `${label} beds`).toBeGreaterThanOrEqual(2);
      // Standing at a counter is not sitting down, and nobody sits in a door.
      expect(roomOf(floor, "help-desk").seatIds, label).toEqual([]);
      expect(roomOf(floor, "archive").seatIds, label).toEqual([]);
      // No waiting room here any more (a deliberate simplification - an
      // awaiting agent now keeps its ordinary desk instead), and none of the
      // three remaining rooms is secretly wearing its old name.
      expect(
        floor.civic.find((room) => room.kind === "waiting-room"),
        label,
      ).toBeUndefined();
    });
  });

  it("runs one lane along the plaza's front and kerbs the doors on it", () => {
    eachPlaza("two-hosts", [309], ({ floor, label }) => {
      const road = floor.road;
      if (road === null) throw new Error(`expected a road for ${label}`);

      // The plaza's own aisle row: the entrance stands on it, the reception
      // queue forms on it, and the stroll lane runs along it.
      expect(road.entryTile.row, label).toBe(floor.doorTile.row);
      for (const tile of floor.receptionQueueTiles)
        expect(tile.row, label).toBe(road.entryTile.row);

      // A THROUGH-ROAD THAT NEVER REVERSES: a vehicle drives in past every kerb
      // and out the far end, so K3 only ever needs `right` and its mirror.
      expect(road.entryTile, label).not.toEqual(road.exitTile);
      expect(
        new Set(road.tiles.map((tile) => `${tile.col}/${tile.row}`)).size,
        label,
      ).toBe(road.tiles.length);
      expect(road.tiles.at(0), label).toEqual(road.entryTile);
      expect(road.tiles.at(-1), label).toEqual(road.exitTile);
      for (const [i, tile] of road.tiles.entries()) {
        expect(tile.row, label).toBe(road.entryTile.row);
        if (i > 0) expect(tile.col, label).toBe(road.tiles[i - 1].col + 1);
      }
      // Its own building's lane, entered from that building's own gap.
      expect(road.entryTile.col, label).toBe(floor.bounds.col);
      expect(road.exitTile.col, label).toBe(
        floor.bounds.col + floor.bounds.cols - 1,
      );

      const onRoad = new Set(
        road.tiles.map((tile) => `${tile.col}/${tile.row}`),
      );
      for (const room of floor.civic) assertKerb(room, onRoad, label);
    });
  });

  /** A door is never a road tile, no lane runs through a room, and each vehicle-served room has a kerb on the road one step from its own door; the archive has none. */
  function assertKerb(
    room: OfficeCivicRoom,
    onRoad: ReadonlySet<string>,
    label: string,
  ): void {
    const at = `${label}/${room.kind}`;
    expect(onRoad.has(`${room.doorTile.col}/${room.doorTile.row}`), at).toBe(
      false,
    );
    for (const key of keysOf(room.bounds))
      expect(onRoad.has(key), `${at}/${key}`).toBe(false);
    const kerb = room.kerbTile;
    // Only the archive names no kerb - nobody is collected from it.
    if (room.kind === "archive") {
      expect(kerb, at).toBeNull();
      return;
    }
    if (kerb === null) throw new Error(`expected a kerb for ${at}`);
    expect(onRoad.has(`${kerb.col}/${kerb.row}`), at).toBe(true);
    expect(
      Math.abs(kerb.col - room.doorTile.col) +
        Math.abs(kerb.row - room.doorTile.row),
      at,
    ).toBe(1);
  }

  it("stands the bay and the chair run clear of everything already there", () => {
    eachPlaza("triage", SCALES, ({ layout, floor, label }) => {
      const civic = civicKeysOf(floor);

      // THE BAY IS PLACED PAST THE AMENITIES, by arithmetic that mirrors the one
      // laying them. Reading the fixture sprite names back out of the recipe is
      // what makes this a guard against those two drifting rather than a second
      // copy of one of them.
      for (const prop of layout.props) {
        if (!FIXTURE_SPRITES.has(prop.sprite.name)) continue;
        const key = `${prop.tile.col}/${prop.tile.row}`;
        expect(civic.has(key), `${label}/${prop.sprite.name}/${key}`).toBe(
          false,
        );
      }
      // And nobody strolls, queues or takes a coffee through a civic room.
      const visited = [
        ...floor.errandSpots.map((spot) => spot.tile),
        ...floor.errandSpots.flatMap((spot) =>
          spot.actionTile === null ? [] : [spot.actionTile],
        ),
        ...floor.receptionQueueTiles,
        ...floor.corridorTiles,
      ];
      for (const tile of visited)
        expect(
          civic.has(`${tile.col}/${tile.row}`),
          `${label}/${tile.col}`,
        ).toBe(false);
    });
  });

  it("leaves every bed and chair reachable from the plaza's entrance", () => {
    eachPlaza("triage", [309], ({ layout, floor, index, label }) => {
      const seats = [...layout.seats.values()].filter(
        (seat) => seat.civicRoomId !== null && seat.floorIndex === index,
      );
      expect(seats.length, label).toBeGreaterThan(0);
      for (const seat of seats) {
        // A bed is LAIN ON: its own tile is the occupant's, so the grid has to
        // route there. The goal tile always enters, so what this proves is that
        // the tile has a walkable neighbour to arrive from.
        expect(
          findOfficePath(layout, floor.doorTile, seat.chairTile),
          `${label}/${seat.seatId}`,
        ).not.toBeNull();
      }
    });
  });

  it("screens the ward, marks its door, and opens records onto nothing", () => {
    eachPlaza("triage", [309], ({ layout, floor, label }) => {
      const props = propsByTile(layout);
      const ward = roomOf(floor, "infirmary");
      // Glazed down the bay's left-hand column, and the screen BLOCKS: the
      // plaza sees the ward through it and nobody walks in sideways.
      for (let row = ward.bounds.row; row < ward.doorTile.row; row += 1) {
        const at = `${label}/${row}`;
        expect(props.get(`${ward.bounds.col}/${row}`), at).toContain(
          "glass-partition",
        );
        expect(layout.walkable[row][ward.bounds.col], at).toBe(false);
      }
      // The cross goes ON the doorway, which stays walkable - beside it is the
      // one tile the way in leads to, and a blocking prop there seals the ward.
      expect(
        props.get(`${ward.doorTile.col}/${ward.doorTile.row}`),
        label,
      ).toContain("cross-sign");
      expect(layout.walkable[ward.doorTile.row][ward.doorTile.col], label).toBe(
        true,
      );

      const archive = roomOf(floor, "archive");
      const door = archive.doorTile;
      expect(props.get(`${door.col}/${door.row}`), label).toContain(
        "records-door",
      );
      // Walkable, because an archived agent walks INTO it - and it opens on the
      // gap between buildings, which has no floor, so it joins nothing.
      expect(layout.walkable[door.row][door.col], label).toBe(true);
      if (door.col > 0)
        expect(layout.walkable[door.row][door.col - 1], label).toBe(false);
    });
  });

  it("names each room on its own plate, clear of the plaza's own", () => {
    eachPlaza("two-hosts", [309], ({ layout, floor, label }) => {
      const plates = layout.signs.filter((sign) => sign.kind === "civic");
      expect(plates.length, label).toBeGreaterThan(0);
      for (const room of floor.civic) {
        const at = `${label}/${room.kind}`;
        const plate = plates.find(
          (candidate) => candidate.civicRoomId === room.civicRoomId,
        );
        if (plate === undefined) throw new Error(`no plate for ${at}`);
        expect(plate.text, at).toBe(room.name);
        expect(plate.tile, at).toEqual(room.signTile);
        // A civic plate names the ROOM, never an agent, so it is always drawn.
        expect(plate.ownerAgentId, at).toBeNull();
        expect(plate.hostId, at).toBe(floor.hostId);
      }
      expect(plates.length, label).toBe(
        plazasOf(layout).reduce(
          (sum, index) => sum + layout.floors[index].civic.length,
          0,
        ),
      );
      // The plaza's own name now stops where the ward's bay starts.
      const area = layout.signs.find(
        (sign) =>
          sign.kind === "area" &&
          sign.hostId === floor.hostId &&
          sign.text === "Plaza",
      );
      if (area === undefined) throw new Error(`expected a Plaza sign ${label}`);
      expect(area.tile.col + area.widthTiles, label).toBe(
        roomOf(floor, "infirmary").bounds.col,
      );
    });
  });

  it("draws the beds from the seats, and the bay at the overview, with no lounge chair left to draw", () => {
    for (const [label, view] of [
      ["towers", TOWERS_VIEW],
      ["building", BUILDING_VIEW],
    ] as const) {
      const epic = makeTestEpic("triage", 309, 1);
      const layout = view.plan(initialInput(epic, VIEWPORTS[0]));
      const painter = view.painter;
      const seatsOfKind = (kind: string): ReadonlyArray<OfficeSeat> =>
        [...layout.seats.values()].filter((seat) => seat.kind === kind);
      const bed = seatsOfKind("bed").at(0);
      if (bed === undefined) throw new Error(`${label} planned no bed`);
      // The waiting room (and its lounge chairs) is gone - a deliberate
      // simplification, and this is its bounded regression: an awaiting agent
      // now keeps an ordinary desk instead of a chair furnished nowhere else.
      expect(seatsOfKind("lounge"), label).toEqual([]);

      const spritesOf = (
        seat: OfficeSeat,
        agentId: string | null,
      ): ReadonlyArray<string> =>
        painter
          .seatProps(layout, seat, idleDeskState(agentId), 2)
          .flatMap((world) =>
            world.drawable.kind === "sprite"
              ? [world.drawable.sprite.name]
              : [],
          );
      // A CIVIC SEAT IS FURNITURE LIKE ANY OTHER SEAT: its art comes out of
      // `seatProps`, where the per-seat drawable budget can count it.
      expect(spritesOf(bed, null), label).toEqual(["bed"]);
      expect(spritesOf(bed, "agent-1"), label).toEqual(["bed", "bed-occupied"]);
      // Nothing of a seat is drawn at the overview; the block map speaks there.
      expect(
        painter.seatProps(layout, bed, idleDeskState(null), 0),
        label,
      ).toEqual([]);

      const blocks = painter.floor(
        layout,
        { col: 0, row: 0, cols: layout.cols, rows: layout.rows },
        0,
      );
      const civic = blocks.filter(
        (drawable) => drawable.kind === "block" && drawable.fill === "civic",
      );
      const rooms = plazasOf(layout).reduce(
        (sum, index) => sum + layout.floors[index].civic.length,
        0,
      );
      expect(rooms, label).toBeGreaterThan(0);
      expect(civic, label).toHaveLength(rooms);
    }
  });

  it("gives an awaiting agent an ordinary desk, not a lounge seat, in Building", () => {
    // The bounded regression root asked for: Building plans no waiting-room
    // civic room and no `lounge` seat anywhere, and an agent whose status
    // would once have queued it into that room is still seated somewhere
    // real - the seat book's fallback to an ordinary desk, not a stranded
    // agent with nowhere to sit.
    const epic = makeTestEpic("triage", 40, 1);
    const layout = planBuilding(initialInput(epic, VIEWPORTS[0]));
    expect(
      [...layout.seats.values()].some((seat) => seat.kind === "lounge"),
    ).toBe(false);
    expect(
      layout.floors.some((floor) =>
        floor.civic.some((room) => room.kind === "waiting-room"),
      ),
    ).toBe(false);
    for (const agent of epic.agents) {
      const desk = layout.desks.get(agent.id);
      expect(desk, agent.id).toBeDefined();
    }
  });
});

/**
 * A pod plate and its own team board used to print over each other
 * at close-up.
 *
 * The board stands on the pod's LAST tile, inside the plate's span, so the two
 * labels overlap horizontally in every pod whose name letters that far. The only
 * thing separating them was vertical - the eight world pixels a `pod-plate`
 * board hangs below a bare one - and that cannot work at any zoom, because the
 * separation scales with the camera while a plate's backing is a fixed fourteen
 * pixels: 12.8 at 1.6, short by 1.2. Measured before: 13 overlapping pairs in
 * Towers at 309 and at 1,000, 2 at 12, 1 in Building at 309 and at 1,000.
 *
 * The rule is a sentence rather than a number: a plate stops short of the tile
 * its board letters, and A POD TOO NARROW TO LETTER BOTH CARRIES NO COUNT - the
 * plate keeps the tile. The pods that gave way the other way round were the
 * two-tile ones, where a one-tile plate resolved `A-ROOT` to `AR`: manufactured
 * initials, which read as a different agent rather than as a short name, and are
 * the rung removed from the HQ board's ladder for that reason.
 *
 * The negative half is the point of this case: a WIDE pod must still letter its
 * count. A rule that suppressed every board would pass an overlap sweep too.
 */
describe("oblique plates: finding 5 - a plate never letters over its own board", () => {
  /** A board letters its own tile; a plate needs two to carry a name. */
  const BOARD_TILES = 1;
  const PLATE_MIN = 2;

  it("gives each pod's plate the tiles its board does not need", () => {
    let narrow = 0;
    let wide = 0;
    for (const n of [12, 309, 1000]) {
      const epic = makeTestEpic("two-hosts", n, 1);
      for (const view of [TOWERS_VIEW, BUILDING_VIEW]) {
        const layout = view.plan(initialInput(epic, VIEWPORTS[0]));
        const plates = layout.signs.filter((sign) => sign.kind === "plate");
        expect(plates.length).toBeGreaterThan(0);
        for (const room of layout.rooms) {
          const cols = room.bounds.cols;
          const plate = plates.find(
            (sign) =>
              sign.tile.col === room.bounds.col &&
              sign.tile.row === room.bounds.row,
          );
          if (plate === undefined) continue;
          const board = layout.signs.find(
            (sign) =>
              sign.kind === "board" &&
              sign.tile.col === room.bounds.col + cols - 1 &&
              sign.tile.row === room.bounds.row,
          );
          // THE BOARD'S ART STAYS EITHER WAY. It is furniture; only its lettering
          // is what a narrow pod has no room for.
          expect(
            layout.props.some(
              (item) =>
                item.sprite.name === "board" &&
                item.tile.col === room.bounds.col + cols - 1 &&
                item.tile.row === room.bounds.row,
            ),
          ).toBe(true);
          if (cols - BOARD_TILES >= PLATE_MIN) {
            wide += 1;
            // The plate stops one tile short, and the count is still lettered.
            expect(plate.widthTiles).toBe(cols - BOARD_TILES);
            expect(board).toBeDefined();
          } else {
            narrow += 1;
            // The plate keeps the whole pod and the board says nothing.
            expect(plate.widthTiles).toBe(cols);
            expect(board).toBeUndefined();
          }
        }
      }
    }
    // BOTH HALVES EXERCISED, or the case is only testing one of them: a rule that
    // suppressed every count or none would fail here rather than pass. Counted
    // over all three populations and both views rather than within each, because
    // a 12-agent Building is all two-desk pods and has no wide one to letter.
    expect(wide).toBeGreaterThan(0);
    expect(narrow).toBeGreaterThan(0);
  });
});

describe("oblique plans: whoever comes back", () => {
  function under(parentId: string | null, id: string, createdAt: number) {
    return officeAgent({ id, parentId, createdAt });
  }
  const HQ = under(null, "hq", 1);
  /** A lead under the HQ, with `size - 1` under them. */
  function team(lead: string, size: number, createdAt: number) {
    return [
      under("hq", lead, createdAt),
      ...Array.from({ length: size - 1 }, (_unused, index) =>
        under(lead, `${lead}${index + 1}`, createdAt + 1 + index),
      ),
    ];
  }
  /** Somebody under the HQ with nobody under them, so in no team. */
  function solo(id: string, createdAt: number) {
    return under("hq", id, createdAt);
  }
  function idsOf(agents: ReadonlyArray<OfficeAgentInput>) {
    return agents.map((one) => one.id);
  }

  interface Step {
    readonly there: ReadonlyArray<OfficeAgentInput>;
    /** Who a message names; anybody else is for the quiet stack. */
    readonly named: ReadonlyArray<OfficeAgentInput>;
  }
  /** Everybody there is named. */
  function all(...there: ReadonlyArray<OfficeAgentInput>): Step {
    return { there, named: there };
  }

  /**
   * The plans of these steps, each grown from the one before and told the places
   * that the seat book has for whoever is there.
   */
  function planned(
    plan: (input: OfficePlanInput) => OfficeLayout,
    steps: ReadonlyArray<Step>,
  ): ReadonlyArray<OfficeLayout> {
    const layouts: OfficeLayout[] = [];
    const book = new OfficeSeatBook();
    for (const { there, named } of steps) {
      const ids = idsOf(there);
      const layout = plan({
        agents: there,
        partition: shownOfficePopulation({
          agents: there,
          namedAgentIds: new Set(idsOf(named)),
        }),
        occupancy: new Map(),
        needsCapacity: [],
        placesHad: book.placesHad(new Set(ids), () => true),
        atWork: new Set(),
        activityById: new Map(),
        viewport: VIEWPORTS[0],
        previous: layouts.at(-1) ?? null,
        draft: null,
      });
      book.adopt(layout, ids, "keep");
      book.noteWhoIsThere(ids);
      layouts.push(layout);
    }
    return layouts;
  }

  function deskOf(layout: OfficeLayout, agent: OfficeAgentInput) {
    const desk = layout.desks.get(agent.id);
    if (desk === undefined) throw new Error(`${agent.id} has no desk`);
    return desk;
  }
  function seatsOf(
    layout: OfficeLayout,
    agents: ReadonlyArray<OfficeAgentInput>,
  ) {
    return agents.map((one) => deskOf(layout, one).seatId);
  }
  /** The desks of the room `agent` is in, and those of them nobody has. */
  function roomOf(layout: OfficeLayout, agent: OfficeAgentInput) {
    const { roomId } = deskOf(layout, agent);
    const seats = [...layout.seats.values()].filter(
      (seat) => seat.roomId === roomId,
    );
    const held = new Set([...layout.desks.values()].map((desk) => desk.seatId));
    return {
      desks: seats.map((seat) => seat.seatId).sort(),
      free: seats.flatMap((seat) =>
        held.has(seat.seatId) ? [] : [seat.seatId],
      ),
    };
  }
  function expectNobodyShares(layout: OfficeLayout): void {
    const taken = [...layout.desks.values()].map((desk) => desk.seatId);
    expect(new Set(taken).size).toBe(taken.length);
  }

  it("gives a Building team that went quiet its desks, its room and its spare again", () => {
    const a = team("a", 3, 10);
    const b = team("b", 3, 20);
    const c = team("c", 3, 30);
    const there = [HQ, ...a, ...b, ...c];
    const [before, quiet, after] = planned(planBuilding, [
      all(...there),
      { there, named: b },
      { there, named: [...b, ...c] },
    ]);
    expect(deskOf(quiet, c[0]).kind).toBe("cubby");

    expect(seatsOf(after, c)).toEqual(seatsOf(before, c));
    expect(new Set(c.map((one) => deskOf(after, one).roomId)).size).toBe(1);
    const room = roomOf(before, c[0]);
    expect(room.free).toHaveLength(1);
    expect(roomOf(after, c[0]).desks).toEqual(room.desks);
    expect(roomOf(after, c[0]).free).toEqual(room.free);
    const drawn = spareDesksOf(after, {
      agents: there,
      partition: shownOfficePopulation({
        agents: there,
        namedAgentIds: new Set(idsOf([...b, ...c])),
      }),
      activityById: new Map(),
      viewport: VIEWPORTS[0],
    }).seatIds;
    expect(drawn).toContain(room.free[0]);
  });

  const s1 = solo("s1", 11);
  const s2 = solo("s2", 12);
  const s3 = solo("s3", 13);
  const s4 = solo("s4", 14);
  const solos = [HQ, s1, s2, s3, s4];

  it.each([
    { others: "nobody else at a desk", stay: [], room: [s3, s4] },
    {
      others: "another still in a room with a free desk",
      stay: [s2],
      room: [s1, s2, s3, s4],
    },
  ])(
    "gives two in no team their own desks in Building, with $others",
    ({ stay, room }) => {
      const [before, , after] = planned(planBuilding, [
        all(...solos),
        { there: solos, named: stay },
        { there: solos, named: [...stay, s3, s4] },
      ]);

      expect(seatsOf(after, [s3, s4])).toEqual(seatsOf(before, [s3, s4]));
      expect(deskOf(after, s3).roomId).toBe(deskOf(after, s4).roomId);
      // No desk is set aside beside them for a next one.
      expect(roomOf(after, s3).desks).toEqual(
        [...seatsOf(before, room)].sort(),
      );
    },
  );

  const large = team("a", 10, 10);
  const [lead] = large;
  const secondRoom = large[9];

  it("gives the one who alone left a large team's second room their own desk", () => {
    const stayed = large.filter((one) => one !== secondRoom);
    const [before, , after] = planned(planBuilding, [
      all(HQ, ...large),
      all(HQ, ...stayed),
      all(HQ, ...large),
    ]);
    expect(deskOf(before, secondRoom).roomId).not.toBe(
      deskOf(before, lead).roomId,
    );
    expect(roomOf(before, lead).free).toHaveLength(1);

    expect(deskOf(after, secondRoom).seatId).toBe(
      deskOf(before, secondRoom).seatId,
    );
  });

  it("seats somebody elsewhere once their desk is somebody else's, and gives one that two had to the later of them", () => {
    const newcomer = solo("n", 20);
    const [before, , taken, , returned] = planned(planBuilding, [
      all(HQ, s1, s2),
      all(HQ, s2),
      all(HQ, s2, newcomer),
      all(HQ, s2),
      all(HQ, s1, s2, newcomer),
    ]);
    const desk = deskOf(before, s1).seatId;
    expect(deskOf(taken, newcomer).seatId).toBe(desk);

    expect(deskOf(returned, newcomer).seatId).toBe(desk);
    expectNobodyShares(returned);
  });

  it("gives a desk that two had to the one before, while the later one is asleep in the quiet stack", () => {
    const newcomer = solo("n", 20);
    const everybody = [HQ, s1, s2, newcomer];
    const [before, , taken, , returned] = planned(planBuilding, [
      all(HQ, s1, s2),
      all(HQ, s2),
      all(HQ, s2, newcomer),
      all(HQ, s2),
      { there: everybody, named: [s1, s2] },
    ]);
    const desk = deskOf(before, s1).seatId;
    expect(deskOf(taken, newcomer).seatId).toBe(desk);
    expect(deskOf(returned, newcomer).kind).toBe("cubby");

    expect(deskOf(returned, s1).seatId).toBe(desk);
    expectNobodyShares(returned);
  });

  it("does not take back a desk that is now another team's spare", () => {
    // Nine in no team, so the last one's desk is the ninth of a storey.
    const nine = Array.from({ length: 9 }, (_unused, index) =>
      solo(`p${index}`, 11 + index),
    );
    const ninth = nine[8];
    // Eight and a spare, which only an empty storey has in a row.
    const d = team("d", 8, 30);
    const [before, , after] = planned(planBuilding, [
      all(HQ, ...nine),
      all(HQ, ...d),
      all(HQ, ...d, ninth),
    ]);
    const desk = deskOf(before, ninth).seatId;
    expect(roomOf(after, d[0]).free).toEqual([desk]);

    expect(deskOf(after, ninth).seatId).not.toBe(desk);
  });

  it("keeps a free desk for whoever comes back to it, ahead of an arrival earlier in the order", () => {
    const early = solo("early", 5);
    const [before, , after] = planned(planBuilding, [
      all(HQ, s1, s2),
      all(HQ, s2),
      all(HQ, early, s1, s2),
    ]);

    expect(deskOf(after, s1).seatId).toBe(deskOf(before, s1).seatId);
  });

  it("keeps a free desk for whoever comes back to it, ahead of a team that arrives", () => {
    const d = team("d", 3, 30);
    const [before, , after] = planned(planBuilding, [
      all(...solos),
      all(HQ),
      all(HQ, s1, ...d),
    ]);

    expect(deskOf(after, s1).seatId).toBe(deskOf(before, s1).seatId);
    expectNobodyShares(after);
  });

  it("seats every returning team before a team that arrives earlier in the order", () => {
    const a = team("a", 3, 10);
    // Eight and a spare, which only an empty storey has in a row.
    const d = team("d", 8, 2);
    const [before, , after] = planned(planBuilding, [
      all(HQ, ...a),
      all(HQ),
      all(HQ, ...d, ...a),
    ]);

    expect(seatsOf(after, a)).toEqual(seatsOf(before, a));
    expectNobodyShares(after);
  });

  it("gives somebody their own desk back though it was an earlier team's spare", () => {
    const a = team("a", 3, 10);
    // Enough to fill the free desks ahead of the team's, and its four after them.
    const crowd = Array.from({ length: 12 }, (_unused, index) =>
      solo(`n${index}`, 40 + index),
    );
    const last = crowd[11];
    const report = under(last.id, "r", 90);
    const [before, crowded, , after] = planned(planBuilding, [
      all(HQ, ...a),
      { there: [HQ, ...a, ...crowd], named: crowd },
      { there: [HQ, ...a, last], named: [] },
      all(HQ, ...a, last, report),
    ]);
    expect(roomOf(before, a[0]).free).toEqual([deskOf(crowded, last).seatId]);

    expect(deskOf(after, last).seatId).toBe(deskOf(crowded, last).seatId);
    expectNobodyShares(after);
  });

  it("takes no desk that somebody came back to in the same plan for a room's spare", () => {
    const a = team("a", 3, 10);
    // Enough to fill the free desks ahead of the team's, and its four after them.
    const crowd = Array.from({ length: 12 }, (_unused, index) =>
      solo(`n${index}`, 40 + index),
    );
    const last = crowd[11];
    const [before, crowded, , after] = planned(planBuilding, [
      all(HQ, ...a),
      { there: [HQ, ...a, ...crowd], named: crowd },
      { there: [HQ, ...a], named: [] },
      all(HQ, ...a, last),
    ]);
    const spare = roomOf(before, a[0]).free;
    expect(spare).toEqual([deskOf(crowded, last).seatId]);

    expect(seatsOf(after, a)).toEqual(seatsOf(before, a));
    expect(deskOf(after, last).seatId).toBe(spare[0]);
    expect(roomOf(after, a[0]).free).toEqual([]);
    expectNobodyShares(after);
  });

  it("draws the desk beside a team empty before any built earlier", () => {
    // Enough rooms that the late team's is built after many free desks.
    const early = Array.from({ length: 10 }, (_unused, index) =>
      team(`e${index}`, 4, 100 + index * 10),
    ).flat();
    // Arriving with the late team and ahead of it, these fill the desks that
    // were free.
    const ahead = [
      ...team("w", 7, 240),
      ...["x", "y", "z", "v"].flatMap((id, index) =>
        team(id, 8, 250 + index * 10),
      ),
    ];
    const late = team("late", 3, 300);
    const [, grown] = planned(planBuilding, [
      all(HQ, ...early),
      all(HQ, ...early, ...ahead, ...late),
    ]);
    const there = [HQ, ...late];
    const beside = roomOf(grown, late[0]).free;

    const drawn = spareDesksOf(grown, {
      agents: there,
      partition: shownOfficePopulation({
        agents: there,
        namedAgentIds: new Set(idsOf(there)),
      }),
      activityById: new Map(),
      viewport: VIEWPORTS[0],
    }).seatIds;

    expect(beside).toHaveLength(1);
    expect(drawn).toContain(beside[0]);
  });

  it("gives whoever goes back to the quiet stack their own cubby, ahead of somebody new there", () => {
    const early = solo("early", 5);
    const nobodyNamed = (...there: ReadonlyArray<OfficeAgentInput>): Step => ({
      there,
      named: [],
    });
    const [before, , after] = planned(planBuilding, [
      nobodyNamed(HQ, s1, s2, s3),
      nobodyNamed(HQ),
      nobodyNamed(HQ, early, s3),
    ]);
    expect(deskOf(before, s3).kind).toBe("cubby");

    expect(deskOf(after, s3).seatId).toBe(deskOf(before, s3).seatId);
    expectNobodyShares(after);
  });

  describe("with desks to go back to, in the plan after", () => {
    const a = team("a", 3, 10);
    const c = team("c", 3, 30);
    const [lead, one, two] = a;
    const comer = c[1];

    /**
     * The plan after `before`: of these agents, with these desks to go back to.
     * Those `waking` are named by nobody and at work.
     */
    function regrown(
      before: OfficeLayout,
      agents: ReadonlyArray<OfficeAgentInput>,
      placesHad: ReadonlyArray<readonly [string, ReadonlyArray<string>]>,
      waking: ReadonlyArray<OfficeAgentInput>,
    ): OfficeLayout {
      const asleep = new Set(idsOf(waking));
      const layout = planBuilding({
        agents,
        partition: shownOfficePopulation({
          agents,
          namedAgentIds: new Set(idsOf(agents).filter((id) => !asleep.has(id))),
        }),
        occupancy: new Map(),
        needsCapacity: [],
        placesHad: new Map(placesHad),
        atWork: asleep,
        activityById: new Map(),
        viewport: VIEWPORTS[0],
        previous: before,
        draft: null,
      });
      expectNobodyShares(layout);
      return layout;
    }
    /** The office of two teams, and the desk that the first one keeps free. */
    function twoTeams() {
      const there = [HQ, ...a, ...c];
      const [before] = planned(planBuilding, [all(...there)]);
      return { there, before, spare: roomOf(before, lead).free[0] };
    }

    it("gives a former holder a desk in a room where nobody was seen yet", () => {
      const { there, before, spare } = twoTeams();

      const after = regrown(before, there, [[spare, [comer.id]]], []);

      expect(deskOf(after, comer).seatId).toBe(spare);
    });

    it("keeps a former holder out of the room of another team that was seen there", () => {
      const { there, before, spare } = twoTeams();

      const after = regrown(
        before,
        there,
        [
          [deskOf(before, one).seatId, [one.id]],
          [spare, [comer.id]],
        ],
        [],
      );

      expect(deskOf(after, comer).seatId).toBe(deskOf(before, comer).seatId);
    });

    it.each([
      {
        who: "somebody who was at it before",
        earlier: (id: string) => [id],
      },
      { who: "somebody who was only given it", earlier: () => [] },
    ])(
      "keeps the desk of a sleeper at work free and moves off $who",
      ({ earlier }) => {
        // Somebody else keeps their room a room.
        const s3 = solo("s3", 13);
        const there = [HQ, s1, s2, s3, ...c];
        const [before] = planned(planBuilding, [all(...there)]);
        const desk = deskOf(before, s1).seatId;

        const after = regrown(
          before,
          there,
          [[desk, [s2.id, ...earlier(s1.id)]]],
          [s2],
        );

        expect(deskOf(after, s1).seatId).not.toBe(desk);
        expect(
          [...after.desks.values()].map((held) => held.seatId),
        ).not.toContain(desk);
      },
    );

    it("keeps that desk from an earlier claimant of another team who comes into the room", () => {
      const { there, before } = twoTeams();
      const desk = deskOf(before, one).seatId;
      const beside = deskOf(before, lead).seatId;

      // The first team is quiet, so nobody of it has a desk in its room.
      const after = regrown(
        before,
        there,
        [
          [desk, [two.id, c[2].id]],
          [beside, [c[1].id]],
        ],
        a,
      );

      expect(deskOf(after, c[1]).seatId).toBe(beside);
      expect(deskOf(after, c[2]).seatId).toBe(deskOf(before, c[2]).seatId);
      expect(
        [...after.desks.values()].map((held) => held.seatId),
      ).not.toContain(desk);
    });

    it("still counts the one given a desk when whoever had been there moves on", () => {
      const rest = [...team("b", 3, 20), ...team("e", 3, 40)];
      const there = [HQ, ...a, ...rest, ...c, s1, s2, s3];
      const [first] = planned(planBuilding, [all(...there)]);
      // The team's room, and two of its desks.
      const low = deskOf(first, one).seatId;
      const beside = deskOf(first, two).seatId;
      // Somebody without a team was given the one, and somebody the other.
      const before = regrown(
        first,
        there,
        [
          [low, [s1.id]],
          [beside, [s2.id]],
        ],
        [],
      );
      expect(seatsOf(before, [s1, s2])).toEqual([low, beside]);
      const high = deskOf(before, c[2]);
      expect(high.floorIndex).toBeGreaterThan(deskOf(before, s1).floorIndex);
      const own = deskOf(before, c[1]).seatId;
      const ids = new Set(idsOf(there));

      const after = planBuilding({
        agents: there,
        partition: partitionOfficePopulation({
          agents: there,
          shownAgentIds: new Set(idsOf(there).filter((id) => id !== s3.id)),
          namedAgentIds: ids,
          aheadAgentIds: ids,
        }),
        occupancy: new Map(),
        needsCapacity: [],
        placesHad: new Map([
          [low, [one.id]],
          [high.seatId, [s1.id]],
          [own, [s2.id]],
          [beside, [s3.id]],
        ]),
        atWork: new Set(),
        activityById: new Map(),
        viewport: VIEWPORTS[0],
        previous: before,
        draft: null,
      });

      expect(seatsOf(after, [one, s1, s2])).toEqual([low, high.seatId, own]);
      expect(deskOf(after, s3).seatId).toBe(deskOf(before, s3).seatId);
    });

    it("keeps nobody out of a room of people without a team", () => {
      const there = [HQ, s1, s2, ...c];
      const [before] = planned(planBuilding, [all(...there)]);
      const desk = deskOf(before, s2).seatId;

      const after = regrown(
        before,
        there,
        [
          [deskOf(before, s1).seatId, [s1.id]],
          [desk, [comer.id]],
        ],
        [],
      );

      expect(deskOf(before, s1).roomId).toBe(deskOf(before, s2).roomId);
      expect(deskOf(after, comer).seatId).toBe(desk);
    });
  });
});

describe("Building: whoever is not there yields the seat they had", () => {
  const hq = officeAgent({ id: "hq", parentId: null, createdAt: 1 });
  // Has a desk before theirs, and is gone by the next plan.
  const gone = officeAgent({ id: "gone", parentId: "hq", createdAt: 2 });
  const stays = officeAgent({ id: "stays", parentId: "hq", createdAt: 3 });
  const coming = officeAgent({ id: "coming", parentId: "hq", createdAt: 20 });
  // Enough between the two that `coming` sits a storey higher.
  const between = Array.from({ length: 9 }, (_unused, index) =>
    officeAgent({
      id: `between-${index}`,
      parentId: "hq",
      createdAt: 4 + index,
    }),
  );
  const agents = [hq, gone, stays, ...between, coming];
  const ids = new Set(agents.map((agent) => agent.id));

  /** A plan of them all, of whom `shown` are there. */
  function planOf(
    shown: ReadonlySet<string>,
    previous: OfficeLayout | null,
    placesHad: OfficePlanInput["placesHad"],
  ): OfficeLayout {
    const known =
      previous === null ? agents : agents.filter((agent) => agent !== gone);
    return planBuilding({
      agents: known,
      partition: partitionOfficePopulation({
        agents: known,
        shownAgentIds: shown,
        namedAgentIds: ids,
        aheadAgentIds: ids,
      }),
      occupancy: new Map(
        Array.from(previous?.desks.values() ?? [], (desk) => [
          desk.seatId,
          desk.agentId,
        ]),
      ),
      needsCapacity: [],
      placesHad,
      atWork: new Set(),
      activityById: new Map(),
      viewport: VIEWPORTS[0],
      previous,
      draft: null,
    });
  }
  /** The office of them all, and the plan after it with one still to come. */
  function after(hadOwnPlace: boolean) {
    const before = planOf(ids, null, new Map());
    const seatOf = (layout: OfficeLayout, id: string) =>
      layout.desks.get(id)?.seatId;
    expect(before.desks.get(coming.id)?.floorIndex).toBeGreaterThan(
      before.desks.get(stays.id)?.floorIndex ?? Number.POSITIVE_INFINITY,
    );
    const theirs = seatOf(before, stays.id);
    const other = seatOf(before, coming.id);
    if (theirs === undefined || other === undefined) {
      throw new Error("an agent has no seat");
    }
    // `stays` was given the seat that `coming` had.
    const layout = planOf(
      new Set([...ids].filter((id) => id !== coming.id)),
      before,
      new Map([
        [theirs, [coming.id]],
        ...(hadOwnPlace ? [[other, [stays.id]] as const] : []),
      ]),
    );
    return {
      theirs,
      other,
      stays: seatOf(layout, stays.id),
      coming: seatOf(layout, coming.id),
    };
  }

  it("leaves somebody there at it, who has no place of their own", () => {
    const seats = after(false);

    expect(seats.stays).toBe(seats.theirs);
    expect(seats.coming).not.toBe(seats.theirs);
  });

  it("gives it back in the same plan where the one there has a place a storey up", () => {
    const seats = after(true);

    expect(seats.stays).toBe(seats.other);
    expect(seats.coming).toBe(seats.theirs);
  });
});

describe("what a room's plate and board say", () => {
  const hq = officeAgent({ id: "hq", parentId: null, createdAt: 1 });
  function under(parentId: string, id: string, createdAt: number) {
    return officeAgent({ id, parentId, createdAt });
  }
  /** Agents under the HQ with nobody under them, `s0` first. */
  function soloists(count: number): ReadonlyArray<OfficeAgentInput> {
    return Array.from({ length: count }, (_unused, index) =>
      under("hq", `s${index}`, 10 + index),
    );
  }
  /** Lead `a` under the HQ, with `size - 1` under them. */
  function teamA(size: number): ReadonlyArray<OfficeAgentInput> {
    return [
      under("hq", "a", 2),
      ...Array.from({ length: size - 1 }, (_unused, index) =>
        under("a", `a${index + 1}`, 3 + index),
      ),
    ];
  }
  function factsOf(
    agents: ReadonlyArray<OfficeAgentInput>,
    shown: ReadonlyArray<OfficeAgentInput>,
  ) {
    const ids = new Set(agents.map((agent) => agent.id));
    return {
      agents,
      partition: partitionOfficePopulation({
        agents,
        shownAgentIds: new Set(shown.map((agent) => agent.id)),
        namedAgentIds: ids,
        aheadAgentIds: ids,
      }),
      activityById: new Map<string, number>(),
      viewport: VIEWPORTS[0],
    };
  }
  function opened(
    plan: (input: OfficePlanInput) => OfficeLayout,
    agents: ReadonlyArray<OfficeAgentInput>,
  ): OfficeLayout {
    return plan({
      ...factsOf(agents, agents),
      occupancy: new Map(),
      needsCapacity: [],
      placesHad: new Map(),
      atWork: new Set(),
      previous: null,
      draft: null,
    });
  }
  /** Each plate and board: whose, where, how wide and how many people. */
  function hung(layout: OfficeLayout): ReadonlyArray<string> {
    return layout.signs
      .filter((sign) => sign.kind === "plate" || sign.kind === "board")
      .map(
        (sign) =>
          `${sign.kind} ${sign.ownerAgentId ?? "solos"} ${sign.tile.col},${sign.tile.row}+${sign.widthTiles} of ${sign.agentIds.length}${besideAndCounted(sign)}`,
      );
  }
  /** The board at a plate's end, or whom a plate counts itself. */
  function besideAndCounted(sign: OfficeSign): string {
    const { boardTiles, seatedAgentIds } = sign;
    const board = boardTiles === undefined ? "" : `, board ${boardTiles}`;
    const counted =
      seatedAgentIds === undefined
        ? ""
        : `, counts ${seatedAgentIds.join(" ")}`;
    return `${board}${counted}`;
  }
  /** The readings of the plates that count. */
  function countingReadings(layout: OfficeLayout) {
    return layout.signs
      .filter((sign) => sign.seatedAgentIds !== undefined)
      .map((sign) => sign.rungs);
  }
  const HQ_PLATE = "plate hq 3,2+2 of 1";

  it.each([
    {
      count: 1,
      expected: [HQ_PLATE, "plate solos 3,6+2 of 1"],
      readings: [],
    },
    {
      count: 10,
      expected: [
        HQ_PLATE,
        "plate solos 3,6+17 of 9, board 1",
        "board solos 20,6+1 of 9",
        "plate solos 3,10+2 of 1, counts s9",
      ],
      readings: [["Bullpen", "BP"]],
    },
    {
      count: 19,
      expected: [
        HQ_PLATE,
        "plate solos 3,6+17 of 9, board 1",
        "board solos 20,6+1 of 9",
        "plate solos 26,6+17 of 9, board 1",
        "board solos 43,6+1 of 9",
        "plate solos 3,10+2 of 1, counts s18",
      ],
      readings: [["Bullpen", "BP"]],
    },
  ])(
    "gives each room of $count solos in Building the board it is due",
    ({ count, expected, readings }) => {
      const layout = opened(planBuilding, [hq, ...soloists(count)]);

      expect(hung(layout)).toEqual(expected);
      expect(countingReadings(layout)).toEqual(readings);
    },
  );

  it.each([
    {
      others: "nine in the computer's other room",
      stay: 9,
      expected: [
        HQ_PLATE,
        "plate solos 3,6+17 of 9, board 1",
        "board solos 20,6+1 of 9",
        "plate solos 3,10+17 of 1, board 1",
        "board solos 20,10+1 of 1",
      ],
    },
    {
      others: "nobody else",
      stay: 0,
      expected: [HQ_PLATE, "plate solos 3,10+18 of 1"],
    },
  ])(
    "counts the last solo of a room for its board with $others",
    ({ stay, expected }) => {
      const all = [hq, ...soloists(18)];
      const before = opened(planBuilding, all);

      const after = OFFICE_VIEWS.building.redress(
        before,
        factsOf(all, [hq, ...soloists(stay), ...soloists(10).slice(9)]),
      );

      expect(hung(after)).toEqual(expected);
    },
  );

  it("counts no solo of another computer for a room's board", () => {
    const [first, second] = soloists(2);
    const layout = opened(planBuilding, [
      hq,
      { ...first, hostId: "host-1" },
      { ...second, hostId: "host-2" },
    ]);

    expect(hung(layout).filter((line) => line.startsWith("board"))).toEqual([]);
    expect(countingReadings(layout)).toEqual([]);
  });

  it("gives a team one board where it has two desks side by side, and none to its single desk", () => {
    const layout = opened(planTowers, [hq, ...teamA(10)]);

    expect(hung(layout)).toEqual([
      HQ_PLATE,
      "plate a 3,6+17 of 10, board 1",
      "board a 20,6+1 of 10",
      "plate a 3,10+2 of 10",
    ]);
  });

  it("counts whoever of a team sits at its single desk on the plate there, and stands the others' board on their own last tile", () => {
    const all = [hq, ...teamA(4)];
    // The second and fourth desks of the team's room go to two solos.
    const moved = all.map((agent) =>
      agent.id === "a1" || agent.id === "a3"
        ? { ...agent, parentId: "hq" }
        : agent,
    );

    const after = OFFICE_VIEWS.building.redress(
      opened(planBuilding, all),
      factsOf(moved, moved),
    );

    expect(hung(after)).toEqual([
      HQ_PLATE,
      "plate a 3,6+2 of 2, counts a a2",
      "plate solos 9,6+3 of 2, board 1",
      "board solos 12,6+1 of 2",
    ]);
    expect(countingReadings(after)).toEqual(["name"]);
  });

  it.each([
    {
      view: "Building, whose room keeps a desk free",
      plan: planBuilding,
      expected: ["plate a 3,6+3 of 1, board 1", "board a 6,6+1 of 1"],
    },
    { view: "Towers", plan: planTowers, expected: ["plate a 3,6+2 of 1"] },
  ])(
    "gives a team of one on its computer a board in $view alone",
    ({ plan, expected }) => {
      const [lead, report] = teamA(2);
      const layout = opened(plan, [
        { ...hq, hostId: "host-1" },
        { ...lead, hostId: "host-1" },
        { ...report, hostId: "host-2" },
      ]);

      expect(hung(layout).filter((line) => line.includes(" a "))).toEqual(
        expected,
      );
    },
  );
});

describe("a team with its two people in two rooms", () => {
  it.each(["building", "towers"] as const)(
    "has each single-desk plate count its own one of the team of two, in %s",
    (viewId) => {
      const open = openOffice(viewId);
      const lead = agent("a", "hq", 11);
      const six = solos("s", 6, 20);
      open(inputAt(here(HQ, lead), null));
      open(inputAt(here(HQ, lead, ...six), null));

      const office = open(
        inputAt(here(HQ, lead, ...six, agent("a1", "a", 40)), null),
      );

      expect(
        office.layout.signs
          .filter((sign) => sign.kind === "plate" && sign.ownerAgentId === "a")
          .map(({ tile, agentIds, seatedAgentIds }) => ({
            row: tile.row,
            agentIds,
            seatedAgentIds,
          })),
      ).toEqual([
        { row: 2, agentIds: ["a", "a1"], seatedAgentIds: ["a1"] },
        { row: 6, agentIds: ["a", "a1"], seatedAgentIds: ["a"] },
      ]);
    },
  );
});
