/**
 * Use real plans and per-rect scene queries. A nonsquare isometric region
 * projects to a parallelogram, so the painter can use its four projected
 * corners and declare zero overhang. Even a zero overhang must be cached
 * per layout to avoid repeated work before the floor cache is consulted.
 */
import { busyAgentIds } from "@/lib/comm-graph/office/__tests__/busy-agent-ids";
import { describe, expect, it } from "vitest";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import { makeTestEpic } from "@/lib/comm-graph/office/office-test-epic";
import type {
  OfficeAgentInput,
  OfficeAgentStatus,
  OfficeBlockFill,
  OfficeDrawable,
  OfficeLayout,
  OfficePoint,
  OfficeRect,
  OfficeSceneInput,
} from "@/lib/comm-graph/office/office-types";
import {
  overviewFillOf,
  overviewSamplePoints,
  overviewShapeContains,
  overviewShapesOf,
  OVERVIEW_FRACTIONS,
} from "@/lib/comm-graph/office/views/__tests__/overview-shapes";
import {
  OFFICE_VIEWS,
  type OfficePlanInput,
  type OfficeView,
} from "@/lib/comm-graph/office/views/office-view";

const VIEWS: ReadonlyArray<OfficeView> = [
  OFFICE_VIEWS.campus,
  OFFICE_VIEWS.city,
];

/** The canvas every scene here is built against; only the sweep geometry and the real pan below read anything narrower. */
const VIEWPORT = { width: 1280, height: 700 };

function sceneInputFor(
  agents: ReadonlyArray<OfficeAgentInput>,
  statusById: ReadonlyMap<string, OfficeAgentStatus>,
): OfficeSceneInput {
  return {
    agents,
    visibleAgentIds: new Set(agents.map((agent) => agent.id)),
    statusById,
    partition: shownOfficePopulation({
      agents,
      namedAgentIds: busyAgentIds(statusById),
    }),
    activityById: new Map<string, number>(),
    viewport: VIEWPORT,
    openRequestsByReceiver: new Map<string, number>(),
    pulse: null,
    pulseKey: null,
    stepMs: 0,
    cursorMs: null,
    clockMs: 0,
    playing: false,
    reducedMotion: true,
    feedSettled: false,
  };
}

/** Whole-layout floor at lod 0: the ground truth the sweep below checks a real frame against. */
function wholeMapFloor(
  view: OfficeView,
  layout: OfficeLayout,
): ReadonlyArray<OfficeDrawable> {
  return view.painter.floor(
    layout,
    { col: 0, row: 0, cols: layout.cols, rows: layout.rows },
    0,
  );
}

/** The topmost region painting a point, the way the renderer's own draw order resolves it. */
function topmostAt(
  floor: ReadonlyArray<OfficeDrawable>,
  point: OfficePoint,
): OfficeDrawable | undefined {
  return overviewShapesOf(floor).findLast((region) =>
    overviewShapeContains(region.shape, point),
  )?.drawable;
}

interface OverviewMiss {
  readonly point: OfficePoint;
  readonly wanted: OfficeBlockFill | null;
  readonly actual: OfficeBlockFill | null;
}

/**
 * Nine points per region - both near corners, both edge midpoints and the
 * centre, along each of its own two edges - checked against a real per-rect
 * `scene.frame(0, …)` query rather than the whole-map floor it is compared to.
 * Sample along the projected edges as in t5-overview-handoff.test.ts.
 * Bounding-box corners can fall outside the painted parallelogram.
 */
function sweepOverviewBlocks(
  scene: OfficeScene,
  view: OfficeView,
  layout: OfficeLayout,
): ReadonlyArray<OverviewMiss> {
  const whole = wholeMapFloor(view, layout);
  const misses: OverviewMiss[] = [];
  for (const region of overviewShapesOf(whole)) {
    for (const point of overviewSamplePoints(
      region.shape,
      OVERVIEW_FRACTIONS,
    )) {
      const rect: OfficeRect = { x: point.x, y: point.y, width: 1, height: 1 };
      const wanted = topmostAt(whole, point);
      if (wanted === undefined) continue;
      const actual = topmostAt(scene.frame(0, rect).floor, point);
      if (
        actual === undefined ||
        overviewFillOf(actual) !== overviewFillOf(wanted)
      ) {
        misses.push({
          point,
          wanted: overviewFillOf(wanted),
          actual: actual === undefined ? null : overviewFillOf(actual),
        });
      }
    }
  }
  return misses;
}

/**
 * How many points a sweep actually put a question to, so an empty one cannot
 * pass. Only the points the whole map RESOLVES count: `sweepOverviewBlocks`
 * skips the others, so counting the full grid would let a sweep that skipped
 * every comparison still report samples.
 */
function sweepSampleCount(view: OfficeView, layout: OfficeLayout): number {
  const whole = wholeMapFloor(view, layout);
  let count = 0;
  for (const region of overviewShapesOf(whole)) {
    for (const point of overviewSamplePoints(
      region.shape,
      OVERVIEW_FRACTIONS,
    )) {
      if (topmostAt(whole, point) !== undefined) count += 1;
    }
  }
  return count;
}

// ---- H1: the grown-City parallelogram geometry ------------------------- //

const CITY_APPEND_COUNTS: ReadonlyArray<number> = [0, 90, 1000];

/**
 * Reuse the scene so City freezes the district width across appends.
 * At 3, 93 and 1,003 agents the district grows from 19x25 to 19x58 to
 * 19x429 tiles. The capped hospital needs 17 columns plus a ring on each
 * side. Height includes three civic bands with their clearances and a
 * three-row foot, two rows deeper than the sides to clear the host plate.
 */
function growAppendedCity(): OfficeScene {
  const view = OFFICE_VIEWS.city;
  const scene = new OfficeScene(view, null);
  const base = makeTestEpic("one-team", 3, 1).agents;
  for (const appended of CITY_APPEND_COUNTS) {
    const extra: ReadonlyArray<OfficeAgentInput> = Array.from(
      { length: appended },
      (_unused, index): OfficeAgentInput => ({
        ...base[0],
        id: `appended-${index}`,
        name: `Appended ${index}`,
        parentId: null,
        createdAt: 100_000 + index,
        archived: false,
        archivedAt: null,
      }),
    );
    const agents = [...base, ...extra];
    const statusById = new Map<string, OfficeAgentStatus>(
      agents.map((agent) => [agent.id, "working"]),
    );
    const input = sceneInputFor(agents, statusById);
    scene.sync(input);
  }
  return scene;
}

describe("the grown-City overview coverage (H1)", () => {
  it("covers every painted point of the final append-grown City district (19x429 tiles)", () => {
    const view = OFFICE_VIEWS.city;
    const scene = growAppendedCity();
    const layout = scene.layout();
    if (layout === null) throw new Error("no layout");
    expect({ cols: layout.cols, rows: layout.rows }).toEqual({
      cols: 19,
      rows: 429,
    });
    const misses = sweepOverviewBlocks(scene, view, layout);
    expect(misses).toEqual([]);
    // Anti-vacuity: a sweep with nothing to sample proves nothing.
    expect(sweepSampleCount(view, layout)).toBeGreaterThan(0);
  });

  it("keeps the district's own far corner visible at a real 1280x700 canvas panned to zoom 0.5", () => {
    const view = OFFICE_VIEWS.city;
    const scene = growAppendedCity();
    const layout = scene.layout();
    if (layout === null) throw new Error("no layout");
    const storey = overviewShapesOf(wholeMapFloor(view, layout)).find(
      (region) => overviewFillOf(region.drawable) === "storey",
    );
    if (storey === undefined) throw new Error("no whole-map storey");
    // The district's own far corner, and a 2560x1400 world rect - what a real
    // 1280x700 CSS canvas asks for at zoom 0.5 - panned so that corner sits
    // ten pixels inside the camera's own.
    // Derive the point from painted ground. Use the same extent for the
    // origin and the camera size or the point can fall outside the query.
    const CAMERA = { width: 2560, height: 1400 };
    const [corner] = overviewSamplePoints(storey.shape, [0.999]);
    const point: OfficeRect = { x: corner.x, y: corner.y, width: 1, height: 1 };
    const camera: OfficeRect = {
      x: corner.x + 10 - CAMERA.width,
      y: corner.y + 10 - CAMERA.height,
      width: CAMERA.width,
      height: CAMERA.height,
    };
    const wanted = topmostAt(wholeMapFloor(view, layout), corner);
    if (wanted === undefined) {
      throw new Error("no whole-map region at the district's own corner");
    }
    const floor = scene.frame(0, camera).floor;
    expect(topmostAt(floor, corner)).toEqual(wanted);
    expect(topmostAt(scene.frame(0, point).floor, corner)).toEqual(wanted);
  });

  it("still covers the same nine points of every region on fresh, near-square Campus and City triage(1000) layouts", () => {
    // Guard against a fix specific to the tall append-grown shape.
    const misses: OverviewMiss[] = [];
    let samples = 0;
    for (const view of VIEWS) {
      const epic = makeTestEpic("triage", 1000, 1);
      const scene = new OfficeScene(view, null);
      scene.sync(sceneInputFor(epic.agents, epic.statusById));
      const layout = scene.layout();
      if (layout === null) throw new Error("no layout");
      misses.push(...sweepOverviewBlocks(scene, view, layout));
      samples += sweepSampleCount(view, layout);
    }
    expect(misses).toEqual([]);
    // Anti-vacuity, per view: 32 Campus regions and 60 City ones at this
    // roster, nine points each.
    expect(samples).toBeGreaterThan(500);
  });
});

// ---- H2: the per-frame room-population memo ---------------------------- //

// `Reflect.get` is declared as returning `any`; read it through a narrower
// type so the trap hands back `unknown` rather than smuggling `any` out. Same
// shape as the counted-array proxy in `campus-plan.test.ts` / `city-plan.test.ts`.
const reflectGet: (
  target: object,
  key: string | symbol,
  receiver: unknown,
) => unknown = Reflect.get;

interface RoomReadCounter {
  reads: number;
}

/**
 * How many times the scene actually asked the painter for a fresh overhang,
 * as opposed to answering out of `overhangCache`. A memo keyed correctly on
 * `layoutVersion` ticks this once per re-plan and never again until the next
 * one; a memo that forgot to check the version ticks it once ever, however
 * many re-plans follow.
 */
interface OverhangRecomputeCounter {
  recomputes: number;
}

/**
 * A transparent numeric-index counting Proxy over `layout.rooms`: the wrapped
 * array reads back the identical objects, in the identical order, and the
 * plan's own frozen index over it sees nothing different - only every INDEX
 * read (`for...of` reads indices through the iterator, so it counts too) is
 * tallied. A memo that never re-walks the room population reads zero here,
 * however large the roster or however many frames ask for it.
 */
function countedRooms<T>(
  items: ReadonlyArray<T>,
  counter: RoomReadCounter,
): ReadonlyArray<T> {
  return new Proxy(items, {
    get(target, prop, receiver): unknown {
      if (typeof prop === "string" && /^\d+$/.test(prop)) counter.reads += 1;
      return reflectGet(target, prop, receiver);
    },
  });
}

function withCountedRooms(
  view: OfficeView,
  roomCounter: RoomReadCounter,
  overhangCounter: OverhangRecomputeCounter,
): OfficeView {
  return {
    ...view,
    plan: (planInput: OfficePlanInput): OfficeLayout => {
      const layout = view.plan(planInput);
      return { ...layout, rooms: countedRooms(layout.rooms, roomCounter) };
    },
    painter: {
      ...view.painter,
      blockOverhangPx: (layout: OfficeLayout): number => {
        overhangCounter.recomputes += 1;
        return view.painter.blockOverhangPx(layout);
      },
    },
  };
}

const MANY_ROOTS_COUNTS: ReadonlyArray<number> = [10, 100, 1000];
/** The measured room counts - identical for Campus and City, since both plan one room per lineage root/team. */
const MANY_ROOTS_ROOM_COUNTS: ReadonlyArray<number> = [6, 51, 501];

/** `many-roots(n, 1)`, with every odd-indexed agent made the child of the preceding root - turning a flat forest of loners into small real teams. */
function manyRootsAgents(count: number): {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  readonly statusById: ReadonlyMap<string, OfficeAgentStatus>;
} {
  const epic = makeTestEpic("many-roots", count, 1);
  const agents = epic.agents.map((agent, index): OfficeAgentInput => ({
    ...agent,
    parentId: index % 2 === 1 ? epic.agents[index - 1].id : null,
    archived: false,
    archivedAt: null,
  }));
  const statusById = new Map<string, OfficeAgentStatus>(
    agents.map((agent) => [agent.id, "working"]),
  );
  return { agents, statusById };
}

interface RepeatedFrameRecord {
  readonly rooms: number;
  readonly reads: number;
  readonly frames: ReadonlyArray<ReadonlyArray<OfficeDrawable>>;
}

describe("the per-frame room-population memo (H2)", () => {
  for (const view of VIEWS) {
    it(`${view.id}: five repeated identical overview frames read no room entries at all`, () => {
      const records: RepeatedFrameRecord[] = [];
      for (const count of MANY_ROOTS_COUNTS) {
        const { agents, statusById } = manyRootsAgents(count);
        const counter: RoomReadCounter = { reads: 0 };
        // This case is only about room reads; the overhang side of the
        // instrumented view is exercised by the H2 cases below.
        const overhangCounter: OverhangRecomputeCounter = { recomputes: 0 };
        const countedView = withCountedRooms(view, counter, overhangCounter);
        const scene = new OfficeScene(countedView, null);
        scene.sync(sceneInputFor(agents, statusById));
        const layout = scene.layout();
        if (layout === null) throw new Error("no layout");
        const rect: OfficeRect = {
          x: -100_000,
          y: -100_000,
          width: 1280,
          height: 700,
        };
        // Warm the scene once - the first frame is never free, whatever the
        // fix - then reset the counter before the repeats the case is about.
        const warm = scene.frame(0, rect).floor;
        counter.reads = 0;
        const repeats: ReadonlyArray<OfficeDrawable>[] = [];
        for (let frame = 0; frame < 5; frame += 1) {
          repeats.push(scene.frame(0, rect).floor);
        }
        records.push({
          rooms: layout.rooms.length,
          reads: counter.reads,
          frames: [warm, ...repeats],
        });
      }
      expect(records.map((record) => record.rooms)).toEqual(
        MANY_ROOTS_ROOM_COUNTS,
      );
      // Overhang lookup runs before the floor cache. A warm plan must
      // avoid a full room walk on every frame.
      expect(records.map((record) => record.reads)).toEqual([0, 0, 0]);
      // Also check the frames so fewer reads cannot hide changed output.
      for (const record of records) {
        const [warm, ...repeats] = record.frames;
        for (const repeat of repeats) expect(repeat).toEqual(warm);
      }
    });
  }
});

// ---- H2: the overhang memo's own invalidation --------------------------- //

/**
 * Frame staticVersion exposes layoutVersion. Replan a painted scene to
 * catch overhang reuse across versions. Status changes that leave the
 * layout version unchanged keep the memo. Suspend clears it even at
 * the same version.
 */
const LIFECYCLE_RESYNC_COUNTS: ReadonlyArray<number> = [10, 1000];

/** The same far-off rect the room-population memo above warms with: guaranteed empty, so nothing about the floor's CONTENT can mask a wrong call count. */
const OFF_MAP_OVERVIEW_RECT: OfficeRect = {
  x: -100_000,
  y: -100_000,
  width: 1280,
  height: 700,
};

describe("the block-overhang memo's own invalidation (H2 fixup)", () => {
  for (const view of VIEWS) {
    it(`${view.id}: reuses the scalar through status changes, recomputes once per growth, keeps it through status changes, and drops it on suspend`, () => {
      const roomCounter: RoomReadCounter = { reads: 0 };
      const overhangCounter: OverhangRecomputeCounter = { recomputes: 0 };
      const countedView = withCountedRooms(view, roomCounter, overhangCounter);
      const scene = new OfficeScene(countedView, null);
      // No frame has run yet to read `staticVersion` off; the scene's own
      // `layoutVersion` starts at 0, which is exactly what `emptyFrame()`
      // reports before the first sync.
      let versionBefore = 0;
      const roomReadsByPopulation: number[] = [];
      for (const count of LIFECYCLE_RESYNC_COUNTS) {
        const { agents, statusById } = manyRootsAgents(count);
        const growthInput = sceneInputFor(agents, statusById);
        scene.sync(growthInput);

        // The first frame after growth must replace the cached value.
        const callsBeforeGrowthFrame = overhangCounter.recomputes;
        const growthFrame = scene.frame(0, OFF_MAP_OVERVIEW_RECT);
        expect(growthFrame.staticVersion).toBeGreaterThan(versionBefore);
        expect(overhangCounter.recomputes - callsBeforeGrowthFrame).toBe(1);

        roomCounter.reads = 0;
        for (let frame = 0; frame < 5; frame += 1) {
          expect(scene.frame(0, OFF_MAP_OVERVIEW_RECT).floor).toEqual([]);
        }
        expect(overhangCounter.recomputes - callsBeforeGrowthFrame).toBe(1);
        roomReadsByPopulation.push(roomCounter.reads);

        // A status-only sync: `agentSetSignature` never reads status, so
        // `adoptLayout` re-plans nothing and the SAME layout object comes
        // back - the version cannot have moved under it either.
        const layoutBefore = scene.layout();
        const movedStatusById = new Map(growthInput.statusById);
        movedStatusById.set(agents[0].id, "attention");
        const statusInput = sceneInputFor(agents, movedStatusById);
        scene.sync(statusInput);
        expect(scene.layout()).toBe(layoutBefore);

        const callsBeforeStatusFrames = overhangCounter.recomputes;
        for (let frame = 0; frame < 5; frame += 1) {
          const statusFrame = scene.frame(0, OFF_MAP_OVERVIEW_RECT);
          expect(statusFrame.staticVersion).toBe(growthFrame.staticVersion);
        }
        expect(overhangCounter.recomputes).toBe(callsBeforeStatusFrames);

        versionBefore = growthFrame.staticVersion;
      }
      expect(roomReadsByPopulation).toEqual([0, 0]);

      // Most of them leave: nobody arrives, so nothing is planned again. The
      // rooms' lettering changes, which the floor's version carries.
      const stayed = manyRootsAgents(10);
      const layoutBeforeDeparture = scene.layout();
      const callsBeforeDeparture = overhangCounter.recomputes;
      const currentInput = sceneInputFor(stayed.agents, stayed.statusById);
      scene.sync(currentInput);
      expect(scene.layout()?.seats).toEqual(layoutBeforeDeparture?.seats);
      const departed = scene.frame(0, OFF_MAP_OVERVIEW_RECT);
      expect(departed.staticVersion).toBe(versionBefore + 1);
      expect(overhangCounter.recomputes).toBe(callsBeforeDeparture + 1);
      versionBefore = departed.staticVersion;

      const callsBeforeFirstSuspend = overhangCounter.recomputes;
      scene.suspend();
      const suspendFrame1 = scene.frame(0, OFF_MAP_OVERVIEW_RECT);
      const suspendFrame2 = scene.frame(0, OFF_MAP_OVERVIEW_RECT);
      expect(suspendFrame1.staticVersion).toBe(versionBefore);
      expect(suspendFrame2.staticVersion).toBe(versionBefore);
      expect(overhangCounter.recomputes - callsBeforeFirstSuspend).toBe(1);

      // Also exercise resume between suspend and the next frame.
      scene.suspend();
      scene.resume(currentInput);
      scene.frame(0, OFF_MAP_OVERVIEW_RECT);
      scene.frame(0, OFF_MAP_OVERVIEW_RECT);
      expect(overhangCounter.recomputes - callsBeforeFirstSuspend).toBe(2);
    });
  }
});

/**
 * City's overhang is zero at every size, so the call counts above test
 * invalidation. Paint before each append to exercise replacement of the
 * cached layout, index, projector and origin under a real camera.
 */
describe("the overhang memo across a live City append (H2 fixup)", () => {
  it("keeps a real block visible at every population as the district grows under an already-painted scene", () => {
    const view = OFFICE_VIEWS.city;
    const base = makeTestEpic("one-team", 3, 1);
    const extras = makeTestEpic("many-roots", 1000, 1).agents.map(
      (agent, index): OfficeAgentInput => ({
        ...agent,
        id: `appended-${index}`,
        name: `Appended ${index}`,
        createdAt: 10_000 + index,
        archived: false,
        archivedAt: null,
      }),
    );
    const scene = new OfficeScene(view, null);
    for (const count of [0, 90, 1000]) {
      const agents = [...base.agents, ...extras.slice(0, count)];
      const statusById = new Map<string, OfficeAgentStatus>(
        agents.map((agent) => [agent.id, "working"]),
      );
      const input = sceneInputFor(agents, statusById);
      scene.sync(input);

      const layout = scene.layout();
      if (layout === null) throw new Error("no layout");
      const whole = wholeMapFloor(view, layout);
      const storey = overviewShapesOf(whole).find(
        (region) => overviewFillOf(region.drawable) === "storey",
      );
      if (storey === undefined) throw new Error("no storey region");
      // A point just inside the district's own far corner, and a 2560x1400
      // camera - a real viewport's world rect at zoom 0.5 - positioned so
      // that same point sits 10px inside the camera's own far corner.
      const [corner] = overviewSamplePoints(storey.shape, [0.999]);
      const camera: OfficeRect = {
        x: corner.x + 10 - 2560,
        y: corner.y + 10 - 1400,
        width: 2560,
        height: 1400,
      };
      const wanted = topmostAt(whole, corner);
      if (wanted === undefined) {
        throw new Error("no whole-map region at the district's own corner");
      }
      expect(topmostAt(scene.frame(0, camera).floor, corner)).toEqual(wanted);
    }
  });
});
