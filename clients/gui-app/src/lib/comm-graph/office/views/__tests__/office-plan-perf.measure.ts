/**
 * Rule 8 budgets for 1,000 agents per registered view. Leave headroom for
 * machine load while catching lost culling. Browser acceptance measures
 * first useful paint, p95 frame time and heap plateau. These tests cannot
 * measure baking, drawing, GC or paint.
 */
import { busyAgentIds } from "@/lib/comm-graph/office/__tests__/busy-agent-ids";
import { describe, expect, it, vi } from "vitest";
import { countingArrayCtor } from "@/lib/comm-graph/office/__tests__/counting-array-ctor";
import {
  findOfficePath,
  officePathScratch,
} from "@/lib/comm-graph/office/office-path";
import {
  officeSpriteCacheKey,
  OFFICE_SPRITE_CACHE_LIMIT,
} from "@/lib/comm-graph/office/office-pixel-art";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import {
  officeTileRectOf,
  OFFICE_PROJECTION_BLEED_PX,
} from "@/lib/comm-graph/office/office-projection";
import {
  MAX_CONCURRENT_ERRANDS,
  OfficeScene,
  OFFICE_CULL_MARGIN_PX,
} from "@/lib/comm-graph/office/office-scene";
import { makeTestEpic } from "@/lib/comm-graph/office/office-test-epic";
import {
  OFFICE_TILE,
  type OfficeAgentInput,
  type OfficeAgentStatus,
  type OfficeDrawable,
  type OfficeFrame,
  type OfficeLayout,
  type OfficePoint,
  type OfficeRect,
  type OfficeSceneInput,
  type OfficeSeat,
  type OfficeSize,
  type OfficeViewId,
} from "@/lib/comm-graph/office/office-types";
import {
  overviewFillOf,
  overviewSamplePoints,
  overviewShapeContains,
  overviewShapeOf,
  overviewShapesOf,
  OVERVIEW_FRACTIONS,
} from "@/lib/comm-graph/office/views/__tests__/overview-shapes";
import {
  OFFICE_VIEW_IDS,
  OFFICE_VIEWS,
  type OfficePainter,
  type OfficePlanInput,
  type OfficeProjector,
  type OfficeView,
} from "@/lib/comm-graph/office/views/office-view";
import {
  planOfficeStaticChunks,
  OFFICE_STATIC_CHUNK_BUDGET,
} from "@/components/epic-canvas/comm-graph/office/office-static-layer";

const SCALE = 1000;

/** The recording's window, in CSS pixels; the budgets are stated against it. */
const VIEWPORT: OfficeSize = { width: 1280, height: 700 };

/**
 * The tile Auto measures against: the canvas net of the directory and the
 * detail panels, which is what the fits in the execution log were measured at.
 */
const CANVAS: OfficeSize = { width: 1040, height: 700 };

/**
 * Plan ceilings in ms per view. Floor's layoutOffice measured 60–110 ms on
 * triage and 166 ms on independent roots. The other packers took single-digit
 * milliseconds. Each new view must specify a ceiling.
 */
const PLAN_BUDGET_MS: Readonly<Record<OfficeViewId, number>> = {
  floor: 300,
  towers: 100,
  building: 100,
  "mission-control": 100,
  campus: 100,
  city: 100,
};

const MEASURE_BUDGET_MS = 20;

const BUDGET_RUNS = 3;

/**
 * Drawables per visible seat, plus 24 for in-flight envelopes. Separate
 * ceilings prevent a dense view from masking regressions in the others.
 * Measured worst frame body / seats across the 1,000-agent cases:
 *
 * | view            | worst drawables / seat |
 * | --------------- | ---------------------- |
 * | building        | 2.4                    |
 * | campus          | 4.3                    |
 * | towers          | 5.2                    |
 * | floor           | 6.4                    |
 * | mission-control | 7.9                    |
 * | city            | 14.8                   |
 *
 * City draws four sprites per storey (3–14 storeys) plus a roof or sheet.
 * Spires cost extra. Most buildings sit at the three-storey minimum.
 * That costs 13 sprites without a spire. A ceiling of 20
 * leaves 35% headroom versus 52% for Mission Control at 12. A ceiling of
 * 15 barely covers the sample. Counts cannot establish frame time in jsdom.
 */
const FRAME_DRAWABLES_PER_SEAT: Readonly<Record<OfficeViewId, number>> = {
  floor: 12,
  towers: 12,
  building: 12,
  "mission-control": 12,
  campus: 12,
  city: 20,
};
const FRAME_DRAWABLE_SLACK = 24;

/**
 * Run past IDLE_ERRAND_MS plus the widest stagger to cover every idle
 * threshold. Keep sampling for peaks as completed errands free slots.
 */
const MOTION_TICK_MS = 100;
const MOTION_TICKS = 300;

const EPIC = makeTestEpic("triage", SCALE, 1);

function planInputFor(args: {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  readonly statusById: ReadonlyMap<string, OfficeAgentStatus>;
}): OfficePlanInput {
  const { agents, statusById } = args;
  return {
    agents,
    partition: shownOfficePopulation({
      agents,
      namedAgentIds: busyAgentIds(statusById),
    }),
    occupancy: new Map<string, string>(),
    needsCapacity: [],
    placesHad: new Map(),
    atWork: new Set(),
    activityById: new Map<string, number>(),
    viewport: CANVAS,
    previous: null,
    draft: null,
  };
}

function sceneInputFor(args: {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  readonly statusById: ReadonlyMap<string, OfficeAgentStatus>;
}): OfficeSceneInput {
  const { agents, statusById } = args;
  return {
    agents,
    visibleAgentIds: new Set(agents.map((agent) => agent.id)),
    statusById,
    partition: shownOfficePopulation({
      agents,
      namedAgentIds: busyAgentIds(statusById),
    }),
    activityById: new Map<string, number>(),
    viewport: CANVAS,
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

/**
 * An empty status map makes everyone idle. Enable motion to exercise the
 * errand cap under maximum demand.
 */
function idleSceneInput(): OfficeSceneInput {
  return {
    ...sceneInputFor({
      agents: EPIC.agents,
      statusById: new Map<string, OfficeAgentStatus>(),
    }),
    reducedMotion: false,
  };
}

/** Use the fastest run in ms to limit JIT warmup and shared load noise. */
function millisOf(run: () => void): number {
  let best = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < BUDGET_RUNS; attempt += 1) {
    const started = performance.now();
    run();
    best = Math.min(best, performance.now() - started);
  }
  return best;
}

function drawablesOf(frame: OfficeFrame): ReadonlyArray<OfficeDrawable> {
  const world = frame.world;
  return [
    ...frame.floor,
    ...frame.props,
    ...frame.actors,
    ...(world === null ? [] : world.map((entry) => entry.drawable)),
    ...frame.overlay,
  ];
}

function distinctSpritesIn(frame: OfficeFrame): number {
  const keys = new Set<string>();
  for (const drawable of drawablesOf(frame)) {
    if (drawable.kind !== "sprite") continue;
    keys.add(officeSpriteCacheKey(drawable.sprite, "dark"));
  }
  return keys.size;
}

/** Layout is null before first sync. Avoid a non-null assertion. */
function layoutOf(scene: OfficeScene): OfficeLayout {
  const layout = scene.layout();
  if (layout === null) throw new Error("the scene has not planned yet");
  return layout;
}

/**
 * One seat's projected box, derived the way `OfficeScene.seatBox` derives it.
 *
 * The plan's own answer wins where it has one: an isometric seat is painted
 * away from its desk tile and carries the box it went to, which this end
 * cannot recompute.
 */
function seatBoxOf(seat: OfficeSeat, projector: OfficeProjector): OfficeRect {
  if (seat.hitBox !== null) return seat.hitBox;
  const origin = projector.project(seat.deskTile.col, seat.deskTile.row);
  return {
    x: origin.x,
    y: origin.y,
    width: seat.hitTiles.width * OFFICE_TILE,
    height: seat.hitTiles.height * OFFICE_TILE,
  };
}

/**
 * Count seats in the expanded cull rect as OfficeScene.seatsIn does.
 * Empty cubbies paint nothing, but other reserves still cost furniture
 * such as vacant Mission Control consoles. Omitting them lowers the budget.
 */
function paintedSeatsIn(args: {
  readonly layout: OfficeLayout;
  readonly projector: OfficeProjector;
  readonly rect: OfficeRect;
}): number {
  const { layout, projector, rect } = args;
  const left = rect.x - OFFICE_CULL_MARGIN_PX;
  const top = rect.y - OFFICE_CULL_MARGIN_PX;
  const right = rect.x + rect.width + OFFICE_CULL_MARGIN_PX;
  const bottom = rect.y + rect.height + OFFICE_CULL_MARGIN_PX;
  const assigned = new Set<string>();
  for (const desk of layout.desks.values()) assigned.add(desk.seatId);
  let seats = 0;
  for (const seat of layout.seats.values()) {
    if (!assigned.has(seat.seatId) && seat.kind === "cubby") continue;
    // Campus and City draw civic furniture from the plan. Other views draw
    // it from seats. The identity check below catches changes either way.
    const isometric = layout.view === "campus" || layout.view === "city";
    if (isometric && seat.civicRoomId !== null) continue;
    const box = seatBoxOf(seat, projector);
    if (box.x >= right || left >= box.x + box.width) continue;
    if (box.y >= bottom || top >= box.y + box.height) continue;
    seats += 1;
  }
  return seats;
}

/**
 * A viewport-sized rect over somebody's desk, clamped to the world.
 *
 * The world's own corner is not a camera position worth testing: a stacked
 * plan puts sky there and an isometric one puts the diamond's empty shoulder,
 * so a rect there frames no desks and proves nothing about who gets up.
 */
function viewportAround(args: {
  readonly layout: OfficeLayout;
  readonly projector: OfficeProjector;
  readonly world: OfficeSize;
}): OfficeRect {
  const { layout, projector, world } = args;
  if (layout.desks.size === 0) throw new Error("the plan seated nobody");
  const desk = [...layout.desks.values()][0];
  const origin = projector.project(desk.deskTile.col, desk.deskTile.row);
  // Never more than half the world, whatever the window is. A single Building
  // at a thousand agents is not much wider than the recording's window, and a
  // rect that covered it would be testing the gate against nowhere.
  const width = Math.min(VIEWPORT.width, world.width / 2);
  const height = Math.min(VIEWPORT.height, world.height / 2);
  return {
    x: Math.max(0, Math.min(origin.x - width / 2, world.width - width)),
    y: Math.max(0, Math.min(origin.y - height / 2, world.height - height)),
    width,
    height,
  };
}

/**
 * Desks beyond the cull margin cannot enter the frame. Any walker from
 * one of them must have started an errand offscreen.
 */
function agentsSeatedOutside(args: {
  readonly layout: OfficeLayout;
  readonly projector: OfficeProjector;
  readonly rect: OfficeRect;
}): ReadonlySet<string> {
  const { layout, projector, rect } = args;
  // The gate's own margin, and as much again for the gap between the tile a
  // desk is anchored at and the foot point the body seated at it stands on.
  const margin = OFFICE_CULL_MARGIN_PX * 2;
  const left = rect.x - margin;
  const top = rect.y - margin;
  const right = rect.x + rect.width + margin;
  const bottom = rect.y + rect.height + margin;
  const outside = new Set<string>();
  for (const [agentId, desk] of layout.desks) {
    const origin = projector.project(desk.deskTile.col, desk.deskTile.row);
    const width = desk.hitTiles.width * OFFICE_TILE;
    const height = desk.hitTiles.height * OFFICE_TILE;
    const overlaps =
      origin.x < right &&
      left < origin.x + width &&
      origin.y < bottom &&
      top < origin.y + height;
    if (overlaps) continue;
    outside.add(agentId);
  }
  return outside;
}

/**
 * How many filled rects a block map describes: every region the plan has.
 * `room.pods` is already the recursive flattening, one entry per sub-team.
 */
function blockRegionsOf(layout: OfficeLayout): number {
  let regions = layout.floors.length + layout.rooms.length;
  for (const floor of layout.floors) regions += floor.amenities.length;
  for (const room of layout.rooms) regions += room.pods.length;
  return regions;
}

function viewRectsOver(world: OfficeSize): ReadonlyArray<OfficeRect> {
  const rects: OfficeRect[] = [];
  const steps = 4;
  for (let stepY = 0; stepY <= steps; stepY += 1) {
    for (let stepX = 0; stepX <= steps; stepX += 1) {
      rects.push({
        x: Math.max(0, (world.width - VIEWPORT.width) * (stepX / steps)),
        y: Math.max(0, (world.height - VIEWPORT.height) * (stepY / steps)),
        width: VIEWPORT.width,
        height: VIEWPORT.height,
      });
    }
  }
  return rects;
}

/**
 * Wraps a view's painter so every drawable its `seatProps` emits is recorded
 * against the seat it came from, keyed on the drawable OBJECT rather than on
 * anything about it - the scene caches a seat's props (`buildSeatProps`) and
 * hands the very same array back on a later frame instead of asking the
 * painter again, so identity is what keeps a cached return counted against
 * its seat. Counting calls to `seatProps` in place of this would not survive
 * that cache.
 */
function seatIdTrackedView(view: OfficeView): {
  readonly view: OfficeView;
  readonly seatIdByDrawable: WeakMap<OfficeDrawable, string>;
} {
  const seatIdByDrawable = new WeakMap<OfficeDrawable, string>();
  const trackedPainter: OfficePainter = {
    ...view.painter,
    seatProps: (layout, seat, state, lod) => {
      const emitted = view.painter.seatProps(layout, seat, state, lod);
      for (const entry of emitted) {
        seatIdByDrawable.set(entry.drawable, seat.seatId);
      }
      return emitted;
    },
  };
  return { view: { ...view, painter: trackedPainter }, seatIdByDrawable };
}

describe.each(OFFICE_VIEW_IDS)("%s at a thousand agents", (viewId) => {
  const view = OFFICE_VIEWS[viewId];
  const input = planInputFor({
    agents: EPIC.agents,
    statusById: EPIC.statusById,
  });

  it(`plans in under ${PLAN_BUDGET_MS[viewId]} ms`, () => {
    let planned: OfficeLayout | null = null;
    const elapsed = millisOf(() => {
      planned = view.plan(input);
    });

    expect(planned).not.toBeNull();
    expect(elapsed).toBeLessThan(PLAN_BUDGET_MS[viewId]);
  });

  it(`measures in under ${MEASURE_BUDGET_MS} ms, which is what Auto pays`, () => {
    // On first eligibility Auto measures every view before the first useful
    // paint. Keep walkability, spot placement and flood fills out of the
    // packing arithmetic.
    let measured: OfficeSize | null = null;
    const elapsed = millisOf(() => {
      measured = view.measure(input);
    });

    expect(measured).not.toBeNull();
    expect(elapsed).toBeLessThan(MEASURE_BUDGET_MS);
  });

  it("projects affinely, so no frame and no bake falls back to the whole world", () => {
    // officeTileRectOf recovers an affine inverse from three points.
    // A failed affine probe forces full-world floor queries and bakes.
    const layout = view.plan(input);
    const projector = view.painter.projector(layout);

    const tiles = officeTileRectOf({
      projector,
      cols: layout.cols,
      rows: layout.rows,
      rect: { x: 0, y: 0, width: VIEWPORT.width, height: VIEWPORT.height },
      bleedPx: OFFICE_PROJECTION_BLEED_PX,
    });

    expect(tiles).not.toEqual({
      col: 0,
      row: 0,
      cols: layout.cols,
      rows: layout.rows,
    });
    expect(tiles.cols).toBeGreaterThan(0);
    expect(tiles.rows).toBeGreaterThan(0);
  });

  it("never plans more static chunks than the budget, wherever the camera is", () => {
    const layout = view.plan(input);
    const { bounds } = view.painter.projector(layout);
    const world: OfficeSize = {
      width: bounds.width,
      height: bounds.height,
    };
    let planned = 0;

    for (const zoom of [0.7, 1, 1.6, 3]) {
      for (const step of viewRectsOver(world)) {
        const chunks = planOfficeStaticChunks({
          world,
          view: { ...step, width: 1280 / zoom, height: 700 / zoom },
          lod: 1,
          budget: OFFICE_STATIC_CHUNK_BUDGET,
        });
        expect(chunks.length).toBeLessThanOrEqual(OFFICE_STATIC_CHUNK_BUDGET);
        planned += chunks.length;
      }
    }

    expect(planned).toBeGreaterThan(0);
  });

  it("bakes no static chunk at overview, whatever the camera can see", () => {
    const layout = view.plan(input);
    const { bounds } = view.painter.projector(layout);

    expect(
      planOfficeStaticChunks({
        world: { width: bounds.width, height: bounds.height },
        view: { x: 0, y: 0, width: bounds.width, height: bounds.height },
        lod: 0,
        budget: OFFICE_STATIC_CHUNK_BUDGET,
      }),
    ).toEqual([]);
  });

  it("asks for fewer distinct sprites in one office-zoom frame than the cache holds", () => {
    // All canvases in a tab share the least-recently-drawn cache. A large
    // working set risks evicting sprites needed again in the same frame.
    const scene = new OfficeScene(view, null);
    scene.sync(
      sceneInputFor({ agents: EPIC.agents, statusById: EPIC.statusById }),
    );
    const world = scene.worldSize();
    let busiest = 0;

    for (const rect of viewRectsOver(world)) {
      busiest = Math.max(busiest, distinctSpritesIn(scene.frame(1, rect)));
    }

    expect(busiest).toBeLessThan(OFFICE_SPRITE_CACHE_LIMIT);
    expect(busiest).toBeGreaterThan(0);
  });

  it("builds a frame from what the viewport holds, not from what the epic holds", () => {
    // Bound per-frame work by visible seats. Static floors have a separate
    // chunk budget.
    const scene = new OfficeScene(view, null);
    scene.sync(
      sceneInputFor({ agents: EPIC.agents, statusById: EPIC.statusById }),
    );
    const layout = layoutOf(scene);
    const projector = view.painter.projector(layout);
    let worst = 0;

    for (const rect of viewRectsOver(scene.worldSize())) {
      const seats = paintedSeatsIn({ layout, projector, rect });
      const frame = scene.frame(1, rect);
      const body =
        frame.props.length +
        frame.actors.length +
        (frame.world === null ? 0 : frame.world.length) +
        frame.overlay.length;
      expect(body).toBeLessThanOrEqual(
        FRAME_DRAWABLES_PER_SEAT[viewId] * seats + FRAME_DRAWABLE_SLACK,
      );
      worst = Math.max(worst, body);
    }

    expect(worst).toBeGreaterThan(0);
  });

  it("holds the same frame budget with two vehicles on the road", () => {
    // Each vehicle adds a drawable without a hit region. Keep the original
    // slack even with two cars. Visible lobby kerbs sit near seats.
    // Same-tick requests for the same room and kind share a trip,
    // so use two hosts for distinct help desks.
    const epic = makeTestEpic("two-hosts", SCALE, 1);
    const scene = new OfficeScene(view, null);
    const idle = new Map<string, OfficeAgentStatus>();
    // Override sceneInputFor's reduced motion or no vehicle can dispatch.
    const live = (
      statusById: ReadonlyMap<string, OfficeAgentStatus>,
    ): OfficeSceneInput => ({
      ...sceneInputFor({ agents: epic.agents, statusById }),
      reducedMotion: false,
    });
    scene.sync(live(idle));
    const layout = layoutOf(scene);
    const projector = view.painter.projector(layout);
    const world = scene.worldSize();
    // The whole world as the rect, so every kerb is inside it at dispatch.
    scene.frame(1, { x: 0, y: 0, width: world.width, height: world.height });
    // One agent per host entering `attention`, which is the police car's
    // trigger. A FRESH map, never a mutation of `idle`: the scene diffs against
    // the previous sync's map by reference.
    const perHost = new Map<string, string>();
    for (const agent of epic.agents) {
      if (agent.hostId === null) continue;
      if (perHost.has(agent.hostId)) continue;
      perHost.set(agent.hostId, agent.id);
    }
    const flagged = new Map<string, OfficeAgentStatus>(idle);
    for (const agentId of perHost.values()) flagged.set(agentId, "attention");
    scene.sync(live(flagged));

    // Target kerbs directly. A five-row sweep can miss a one-tile lobby.
    const kerbs: OfficeRect[] = [];
    for (const floor of layout.floors) {
      if (floor.road === null) continue;
      for (const room of floor.civic) {
        if (room.kerbTile === null) continue;
        const at = projector.project(room.kerbTile.col, room.kerbTile.row);
        kerbs.push({
          x: Math.max(0, at.x - VIEWPORT.width / 2),
          y: Math.max(0, at.y - VIEWPORT.height / 2),
          width: VIEWPORT.width,
          height: VIEWPORT.height,
        });
      }
    }

    let worst = 0;
    let seenVehicles = 0;
    const vehiclesIn = (frame: OfficeFrame): number =>
      frame.world === null
        ? frame.actors.filter((drawable) => drawable.kind === "vehicle").length
        : frame.world.filter((entry) => entry.drawable.kind === "vehicle")
            .length;
    // Budget the combined frame too, but keep `worst` viewport-only.
    const budgeted = (
      rect: OfficeRect,
    ): { readonly body: number; readonly vehicles: number } => {
      const seats = paintedSeatsIn({ layout, projector, rect });
      const frame = scene.frame(1, rect);
      const body =
        frame.props.length +
        frame.actors.length +
        (frame.world === null ? 0 : frame.world.length) +
        frame.overlay.length;
      expect(body).toBeLessThanOrEqual(
        FRAME_DRAWABLES_PER_SEAT[viewId] * seats + FRAME_DRAWABLE_SLACK,
      );
      return { body, vehicles: vehiclesIn(frame) };
    };
    const measure = (rect: OfficeRect): number => {
      const { body, vehicles } = budgeted(rect);
      worst = Math.max(worst, body);
      return vehicles;
    };

    // Allow the longest road at six tiles/s (twice walking speed), sampled
    // at ten ticks/s, plus six seconds of slack.
    for (const rect of viewRectsOver(world)) measure(rect);
    const longest = layout.floors.reduce(
      (far, floor) =>
        Math.max(far, floor.road === null ? 0 : floor.road.tiles.length),
      0,
    );
    const steps = Math.ceil((longest / 6) * 10) + 60;
    // Count simultaneous vehicles across the world. Kerb sightings can
    // count one vehicle twice and miss vehicles between stops.
    let mostAtOnce = 0;
    const wholeWorld: OfficeRect = {
      x: 0,
      y: 0,
      width: world.width,
      height: world.height,
    };
    const extant = (): number => vehiclesIn(scene.frame(1, wholeWorld));
    // The frame checked against the budget must itself contain both cars.
    let combinedVehicles: number | null = null;
    for (let step = 0; step < steps; step += 1) {
      for (const rect of kerbs) seenVehicles += measure(rect);
      mostAtOnce = Math.max(mostAtOnce, extant());
      // Dispatch can precede arrival. Require both the pair and a kerb
      // sighting before ending the sweep.
      if (mostAtOnce >= 2 && seenVehicles > 0 && step > 0) {
        combinedVehicles = budgeted(wholeWorld).vehicles;
        break;
      }
      scene.tick(100);
    }

    // Require actual sightings on road views. Roadless views cannot drive.
    const drives = layout.floors.some((floor) => floor.road !== null);
    if (drives) {
      expect(seenVehicles).toBeGreaterThan(0);
      expect(mostAtOnce).toBe(2);
      expect(combinedVehicles).toBe(2);
    } else {
      expect(seenVehicles).toBe(0);
      expect(mostAtOnce).toBe(0);
      expect(combinedVehicles).toBeNull();
    }
    expect(worst).toBeGreaterThan(0);
  });

  it("counts exactly the seats the painter emitted this frame, not merely bounds them", () => {
    // An upper bound can pass with a wrong seat count. Track drawable
    // identity because cached props bypass subsequent seatProps calls.
    const { view: trackedView, seatIdByDrawable } = seatIdTrackedView(view);
    const scene = new OfficeScene(trackedView, null);
    scene.sync(
      sceneInputFor({ agents: EPIC.agents, statusById: EPIC.statusById }),
    );
    const layout = layoutOf(scene);
    const projector = trackedView.painter.projector(layout);
    let sawSeats = false;

    for (const rect of viewRectsOver(scene.worldSize())) {
      const denominator = paintedSeatsIn({ layout, projector, rect });
      const frame = scene.frame(1, rect);
      const seatDrawables: OfficeDrawable[] = [
        ...frame.props,
        ...(frame.world === null
          ? []
          : frame.world.map((entry) => entry.drawable)),
      ];
      const seatIds = new Set<string>();
      for (const drawable of seatDrawables) {
        const seatId = seatIdByDrawable.get(drawable);
        if (seatId === undefined) continue;
        seatIds.add(seatId);
      }
      expect(denominator).toBe(seatIds.size);
      if (seatIds.size > 0) sawSeats = true;
    }

    expect(sawSeats).toBe(true);
  });

  it("is one pip per character and a block map at overview, and nothing else", () => {
    // Four-pixel overview characters need neither sprites nor seat props.
    const scene = new OfficeScene(view, null);
    scene.sync(
      sceneInputFor({ agents: EPIC.agents, statusById: EPIC.statusById }),
    );
    const layout = layoutOf(scene);
    const world = scene.worldSize();

    const frame = scene.frame(0, {
      x: 0,
      y: 0,
      width: world.width,
      height: world.height,
    });

    expect(frame.props).toEqual([]);
    expect(frame.world).toBeNull();
    expect(frame.actors.length).toBeLessThanOrEqual(SCALE);
    for (const actor of frame.actors) expect(actor.kind).toBe("pip");
    // Identity projection uses blocks. Isometric projection uses quads
    // through the four projected tile corners. Reject sprites and labels.
    for (const drawable of frame.floor) {
      expect(overviewShapeOf(drawable)).not.toBeNull();
    }
    // Count storeys, amenities and pods as well as rooms. Only character
    // pips should scale with population.
    expect(frame.floor.length + frame.actors.length).toBeLessThanOrEqual(
      SCALE + blockRegionsOf(layout),
    );
    expect(frame.actors.length).toBeGreaterThan(0);
  });

  it("never has more than the motion cap away from their desks at once", () => {
    // Offscreen walkers still incur path, movement and sorting costs each
    // tick. Frame the whole world so culling cannot mask the cap.
    const scene = new OfficeScene(view, null);
    scene.sync(idleSceneInput());
    const world = scene.worldSize();
    const whole: OfficeRect = {
      x: 0,
      y: 0,
      width: world.width,
      height: world.height,
    };
    let busiest = 0;

    for (let step = 0; step < MOTION_TICKS; step += 1) {
      scene.tick(MOTION_TICK_MS);
      // Every tick, not only at the end: the cap is a claim about what is in
      // flight at any instant, and a sample at the end would miss a burst
      // that had already walked itself home.
      busiest = Math.max(busiest, scene.frame(1, whole).awayAgentIds.size);
    }

    expect(busiest).toBeLessThanOrEqual(MAX_CONCURRENT_ERRANDS);
    expect(busiest).toBeGreaterThan(0);
  });

  it("sends nobody walking outside the rect the last frame drew", () => {
    // The global cap still permits waste if unseen agents start errands.
    // Keep the frame fixed to isolate offscreen starts.
    const scene = new OfficeScene(view, null);
    scene.sync(idleSceneInput());
    const layout = layoutOf(scene);
    const projector = view.painter.projector(layout);
    const world = scene.worldSize();
    // Centred on a real desk rather than on the world's corner, which in the
    // stacked and isometric plans is sky.
    const framed = viewportAround({ layout, projector, world });
    const farAway = agentsSeatedOutside({ layout, projector, rect: framed });

    for (let step = 0; step < MOTION_TICKS; step += 1) {
      scene.frame(1, framed);
      scene.tick(MOTION_TICK_MS);
    }
    // Read over the whole world ONCE, at the end: a frame culls the away set
    // to its own rect, so asking the corner would answer with the corner.
    const away = scene.frame(1, {
      x: 0,
      y: 0,
      width: world.width,
      height: world.height,
    }).awayAgentIds;

    const strayed = [...away].filter((agentId) => farAway.has(agentId));
    expect(strayed).toEqual([]);
    expect(farAway.size).toBeGreaterThan(0);
    expect(away.size).toBeGreaterThan(0);
  });

  it("grows the path scratch once for its layout, not once per walk", () => {
    const layout = view.plan(input);
    const seats = [...layout.seats.values()].slice(0, 24);
    const door = layout.floors[0].doorTile;
    // Let the first search size the grids. Watch typed-array allocations
    // directly because fresh buffers could bypass the scratch counters.
    findOfficePath(layout, door, seats[0].chairTile);
    const first = officePathScratch();

    const intCtor = Int32Array;
    const byteCtor = Uint8Array;
    let ints = 0;
    let bytes = 0;
    vi.stubGlobal(
      "Int32Array",
      countingArrayCtor(intCtor, () => {
        ints += 1;
      }),
    );
    vi.stubGlobal(
      "Uint8Array",
      countingArrayCtor(byteCtor, () => {
        bytes += 1;
      }),
    );
    try {
      for (const seat of seats) {
        findOfficePath(layout, door, seat.chairTile);
        findOfficePath(layout, seat.chairTile, door);
      }
    } finally {
      // A stub left in place breaks every later suite's typed arrays, so this
      // has to come off even if an assertion above throws.
      vi.unstubAllGlobals();
    }

    expect(officePathScratch().growths).toBe(first.growths);
    expect(officePathScratch().capacity).toBeGreaterThanOrEqual(
      layout.cols * layout.rows,
    );
    expect({ ints, bytes }).toEqual({ ints: 0, bytes: 0 });
  });

  it("finds the same topmost block locally that the whole-world map has at every sample point", () => {
    // Whole-world counts miss corners clipped by a tight inverse query.
    // Compare one-pixel frames at nine points along projected region axes.
    // An isometric parallelogram leaves bounding-box corners unpainted.
    const scene = new OfficeScene(view, null);
    scene.sync(
      sceneInputFor({ agents: EPIC.agents, statusById: EPIC.statusById }),
    );
    const layout = layoutOf(scene);
    const all = view.painter.floor(
      layout,
      { col: 0, row: 0, cols: layout.cols, rows: layout.rows },
      0,
    );
    const topmostAt = (
      floor: ReadonlyArray<OfficeDrawable>,
      point: OfficePoint,
    ): OfficeDrawable | undefined =>
      overviewShapesOf(floor).findLast((region) =>
        overviewShapeContains(region.shape, point),
      )?.drawable;
    let samples = 0;
    let misses = 0;
    for (const region of overviewShapesOf(all)) {
      for (const point of overviewSamplePoints(
        region.shape,
        OVERVIEW_FRACTIONS,
      )) {
        // A sample is a point the whole map RESOLVES: counting the grid
        // before the lookup would let a sweep that skipped every comparison
        // still pass the anti-vacuity bar below.
        const expected = topmostAt(all, point);
        if (expected === undefined) continue;
        samples += 1;
        const rect: OfficeRect = {
          x: point.x,
          y: point.y,
          width: 1,
          height: 1,
        };
        const actual = topmostAt(scene.frame(0, rect).floor, point);
        if (
          actual === undefined ||
          overviewFillOf(actual) !== overviewFillOf(expected)
        ) {
          misses += 1;
        }
      }
    }
    expect(samples).toBeGreaterThan(0);
    expect(misses).toBe(0);
  });
});

describe.each(["campus", "city"] as const)(
  "%s keeps the corner block visible during a real-sized overview pan",
  (viewId) => {
    it("covers a storey block pinned near the lower-right corner of a partial frame", () => {
      // Both isometric views share a painter and query. Use a partial frame
      // at 1280×700 CSS pixels and zoom 0.5 to expose corner clipping.
      const view = OFFICE_VIEWS[viewId];
      const scene = new OfficeScene(view, null);
      scene.sync(
        sceneInputFor({ agents: EPIC.agents, statusById: EPIC.statusById }),
      );
      const layout = layoutOf(scene);
      const all = view.painter.floor(
        layout,
        { col: 0, row: 0, cols: layout.cols, rows: layout.rows },
        0,
      );
      const storey = overviewShapesOf(all).find(
        (region) => overviewFillOf(region.drawable) === "storey",
      );
      if (storey === undefined) throw new Error("expected a storey region");
      // A point just inside the district's own near corner, and a 2560x1400
      // camera - a real viewport's world rect at zoom 0.5 - positioned so
      // that point sits 10px inside the camera's own far corner.
      // Use one size for origin and extent so the point stays inside the
      // camera if its dimensions change.
      const CAMERA = { width: 2560, height: 1400 };
      const [point] = overviewSamplePoints(storey.shape, [0.001]);
      const camera: OfficeRect = {
        x: point.x + 10 - CAMERA.width,
        y: point.y + 10 - CAMERA.height,
        width: CAMERA.width,
        height: CAMERA.height,
      };
      const visible = scene.frame(0, camera).floor;
      const topmostAt = (
        floor: ReadonlyArray<OfficeDrawable>,
      ): OfficeDrawable | undefined =>
        overviewShapesOf(floor).findLast((region) =>
          overviewShapeContains(region.shape, point),
        )?.drawable;
      // Anti-vacuity: the pan has to see SOMETHING, or the equality below
      // would pass on two empty lists.
      expect(visible.length).toBeGreaterThan(0);
      expect(topmostAt(visible)).toEqual(topmostAt(all));
    });
  },
);

/**
 * Keep the reported Campus camera independent of the plan-derived pan,
 * which shifts with packing. The district's projected parallelogram misses
 * (540, 304) even though an equal-area rectangle would cover it. Check
 * both the district's true corner and the reported empty ground.
 */
describe("the Campus pan the cold review actually found", () => {
  const campusFloor = (): {
    readonly scene: OfficeScene;
    readonly all: ReadonlyArray<OfficeDrawable>;
  } => {
    const view = OFFICE_VIEWS.campus;
    const scene = new OfficeScene(view, null);
    scene.sync(
      sceneInputFor({ agents: EPIC.agents, statusById: EPIC.statusById }),
    );
    const layout = layoutOf(scene);
    return {
      scene,
      all: view.painter.floor(
        layout,
        { col: 0, row: 0, cols: layout.cols, rows: layout.rows },
        0,
      ),
    };
  };

  /** The pan reported, in the world rect a 1280x700 canvas asks for at zoom 0.5. */
  const REPORTED_CAMERA: OfficeRect = {
    x: -2009.8216433873085,
    y: -1085.9108216936543,
    width: 2560,
    height: 1400,
  };
  /** The corner it reported empty, which the equal-area rectangle painted over. */
  const REPORTED_CORNER: OfficePoint = { x: 540.178, y: 304.089 };

  it("draws the district over its own lower-right shoulder at that pan", () => {
    const { all, scene } = campusFloor();
    const storey = overviewShapesOf(all).find(
      (region) => overviewFillOf(region.drawable) === "storey",
    );
    if (storey === undefined) throw new Error("expected a storey region");
    // The district's own far corner - the shoulder the report was about -
    // with the reported camera size around it.
    const [corner] = overviewSamplePoints(storey.shape, [0.999]);
    const camera: OfficeRect = {
      x: corner.x + 10 - REPORTED_CAMERA.width,
      y: corner.y + 10 - REPORTED_CAMERA.height,
      width: REPORTED_CAMERA.width,
      height: REPORTED_CAMERA.height,
    };
    const covering = overviewShapesOf(scene.frame(0, camera).floor).filter(
      (region) => overviewShapeContains(region.shape, corner),
    );
    expect(covering.length).toBeGreaterThan(0);
  });

  it("paints nothing over the corner the report named, which no district stands on", () => {
    // Check the whole map too so an empty frame cannot mask overpainting.
    const { all, scene } = campusFloor();
    const paintedWhole = overviewShapesOf(all).filter((region) =>
      overviewShapeContains(region.shape, REPORTED_CORNER),
    );
    expect(paintedWhole).toEqual([]);
    const paintedFrame = overviewShapesOf(
      scene.frame(0, REPORTED_CAMERA).floor,
    ).filter((region) => overviewShapeContains(region.shape, REPORTED_CORNER));
    expect(paintedFrame).toEqual([]);
    expect(overviewShapesOf(all).length).toBeGreaterThan(30);
  });
});

/**
 * Related Rule 8 budgets in comm-graph/__tests__:
 * - office-static-layer.test.ts checks released pixels.
 * - comm-graph-office-canvas.test.tsx checks zero syncs for 20 suspended
 *   updates and one sync on resume.
 * - comm-graph-tile.test.tsx exercises view switching on the keyed tile.
 * office/__tests__/office-scene.test.ts checks walkers finishing outside
 * the rect, summons bypassing slot limits and canonical ordering for the
 * last slot.
 */
