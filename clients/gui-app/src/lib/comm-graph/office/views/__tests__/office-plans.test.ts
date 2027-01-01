/**
 * Every registered view inherits these plan checks through
 * OFFICE_VIEW_IDS.
 */
import { busyAgentIds } from "@/lib/comm-graph/office/__tests__/busy-agent-ids";
import { describe, expect, it } from "vitest";
import { findOfficePath } from "@/lib/comm-graph/office/office-path";
import { officeSpriteSize } from "@/lib/comm-graph/office/office-pixel-art";
import {
  OFFICE_SIGN_FONT_PX,
  OFFICE_SIGN_LETTER_SPACING_EM,
  OFFICE_SIGN_NARROW_PLATE_MAX_CHARS,
  OFFICE_SIGN_PADDING_X,
  OFFICE_SIGN_PADDING_Y,
  OFFICE_SIGN_PLATE_MAX_CHARS,
  officeCivicSignText,
  officeSignCenterX,
  officeSignsToDraw,
} from "@/lib/comm-graph/office/office-signs";
import { OFFICE_LOD_CLOSEUP_ZOOM } from "@/lib/comm-graph/office/office-lod";
import { shownOfficePopulation } from "@/lib/comm-graph/office/__tests__/office-population-fixtures";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import {
  ARCHIVE_SIGN_WIDTH_TILES,
  civicCapacityFor,
} from "@/lib/comm-graph/office/office-layout";
import { makeTestEpic } from "@/lib/comm-graph/office/office-test-epic";
import {
  OFFICE_CHARACTER_HEIGHT,
  OFFICE_CHARACTER_WIDTH,
  OFFICE_TILE,
  type OfficeAgentInput,
  type OfficeAgentStatus,
  type OfficeErrandKind,
  type OfficeFloor,
  type OfficeFrame,
  type OfficeLayout,
  type OfficeCivicKind,
  type OfficeCivicRoom,
  type OfficeCivicTally,
  type OfficeRect,
  type OfficeSceneInput,
  type OfficeSign,
  type OfficeSpriteName,
  type OfficeTilePos,
  type OfficeTileRect,
  type OfficeViewId,
} from "@/lib/comm-graph/office/office-types";
import {
  OFFICE_VIEW_IDS,
  OFFICE_VIEWS,
  type OfficePainter,
  type OfficePlanInput,
  type OfficeProjector,
} from "@/lib/comm-graph/office/views/office-view";

/**
 * WHICH ART A PLATE HANGS OFF, as the renderer's `signSpriteFor` answers it: a
 * two-tile board for the signs that name an area or a room, a one-tile plate for
 * a pod's, and nothing for a team board. It decides how far below the sign's own
 * tile the lettering's baseline drops, so a screen-space comparison needs it.
 */
function plateArtFor(kind: OfficeSign["kind"]): OfficeSpriteName | null {
  if (
    kind === "room" ||
    kind === "area" ||
    kind === "host" ||
    kind === "civic"
  ) {
    return "sign";
  }
  if (kind === "pod" || kind === "plate") return "pod-plate";
  return null;
}

function isWalkable(layout: OfficeLayout, tile: OfficeTilePos): boolean {
  return layout.walkable[tile.row]?.[tile.col];
}

/** A frame wide enough that nothing in the layout is culled by the viewport. */
function frameOverLayout(
  scene: OfficeScene,
  projector: OfficeProjector,
): OfficeFrame {
  const { bounds } = projector;
  const worldRect = {
    x: bounds.x - 4096,
    y: bounds.y - 4096,
    width: bounds.width + 8192,
    height: bounds.height + 8192,
  };
  return scene.frame(2, worldRect);
}

/**
 * Where an agent's own CHARACTER is actually drawn, from the frame's hit
 * regions - a seat region is desk-sized, so a character region is the one
 * with `OFFICE_CHARACTER_HEIGHT`. `null` when nothing drew that agent.
 */
function characterRectOf(
  frame: OfficeFrame,
  agentId: string,
): OfficeRect | null {
  // World painters emit a region per drawable part, including
  // furniture. Blocks can match the character's height, so
  // require both dimensions and reject ambiguity.
  const matches = frame.hitRegions.filter(
    (candidate) =>
      candidate.agentId === agentId &&
      candidate.rect.height === OFFICE_CHARACTER_HEIGHT &&
      candidate.rect.width === OFFICE_CHARACTER_WIDTH,
  );
  if (matches.length > 1) {
    throw new Error(`more than one character-shaped hit region for ${agentId}`);
  }
  return matches.length === 0 ? null : matches[0].rect;
}

function floorBandContains(floor: OfficeFloor, row: number): boolean {
  return row >= floor.bounds.row && row < floor.bounds.row + floor.bounds.rows;
}

function withinRect(bounds: OfficeTileRect, tile: OfficeTilePos): boolean {
  return (
    tile.col >= bounds.col &&
    tile.col < bounds.col + bounds.cols &&
    tile.row >= bounds.row &&
    tile.row < bounds.row + bounds.rows
  );
}

/**
 * Every field a plan is allowed to see, built the way the scene builds it -
 * from `partitionOfficePopulation` rather than a stub, so the partition a
 * plan reads is the real thing every other consumer reads too.
 */
function planInputFor(args: {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  readonly statusById: ReadonlyMap<string, OfficeAgentStatus>;
  readonly overrides: Partial<OfficePlanInput>;
}): OfficePlanInput {
  const { agents, statusById, overrides } = args;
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
    viewport: { width: 1040, height: 700 },
    previous: null,
    draft: null,
    ...overrides,
  };
}

function sceneInputFor(args: {
  readonly agents: ReadonlyArray<OfficeAgentInput>;
  readonly statusById: ReadonlyMap<string, OfficeAgentStatus>;
  readonly partition: OfficePlanInput["partition"];
}): OfficeSceneInput {
  const { agents, statusById, partition } = args;
  return {
    agents,
    visibleAgentIds: new Set(agents.map((agent) => agent.id)),
    statusById,
    partition,
    activityById: new Map<string, number>(),
    viewport: { width: 1040, height: 700 },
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

import {
  CIVIC_KINDS_EXPECTED,
  CIVIC_ROADS_EXPECTED,
  CIVIC_ROOMS_EXPECTED,
} from "@/lib/comm-graph/office/__tests__/civic-rooms-expected";

/**
 * At 15 agents, reducing City's two-row civic clearance to one
 * overlaps the lowest lot plate and the hospital plate by 2.8
 * px at office zoom. This is the smallest measured witness and
 * cheapest to plan. The 12, 309 and 1,000 fixtures all miss it.
 */
const TRIAGE_SCALES: ReadonlyArray<number> = [12, 15, 309, 1000];

/**
 * A flat CSS-pixel allowance for rounding at exact tangency at
 * the two sampled zooms. It is independent of plate size.
 */
const TOUCH_TOLERANCE_PX = 0.01;

describe.each(OFFICE_VIEW_IDS)("%s view", (viewId) => {
  const view = OFFICE_VIEWS[viewId];

  describe.each(TRIAGE_SCALES)("triage at %i agents", (n) => {
    const epic = makeTestEpic("triage", n, 1);
    const layout = view.plan(
      planInputFor({
        agents: epic.agents,
        statusById: epic.statusById,
        overrides: {},
      }),
    );
    const agentIds = new Set(epic.agents.map((agent) => agent.id));

    /**
     * Floor and isometric painters use enclosure to draw walls.
     * Signs use it for mounting. Walled rooms block their first row. The
     * converse fails for open rooms with blocking furniture such as
     * the Campus reception counter. Counts catch plans declaring
     * everything open, including Floor's infirmary and waiting room
     * and Campus's sick bay and records hut.
     */
    it("walls exactly the civic rooms that say they are walled", () => {
      const civic = layout.floors.flatMap((floor) => floor.civic);
      if (!CIVIC_ROOMS_EXPECTED[viewId]) {
        expect(civic.length).toBe(0);
        return;
      }
      expect(civic.length).toBeGreaterThan(0);

      const walledPerStorey: Readonly<Record<OfficeViewId, number>> = {
        floor: 2,
        towers: 0,
        building: 0,
        "mission-control": 0,
        campus: 2,
        // Its hospital and its warehouse. The bus stop is a shelter on a
        // pavement, and the police station is the park's own counter.
        city: 2,
      };
      const storeys = layout.floors.filter((floor) => floor.civic.length > 0);
      const walled = civic.filter((room) => room.enclosure === "walled");
      expect(walled.length).toBe(walledPerStorey[viewId] * storeys.length);

      for (const room of walled) {
        for (
          let col = room.bounds.col;
          col < room.bounds.col + room.bounds.cols;
          col += 1
        ) {
          expect(
            layout.walkable[room.bounds.row]?.[col],
            `${viewId} ${room.kind} back wall open at col ${String(col)}`,
          ).not.toBe(true);
        }
      }
    });

    it("plans civic rooms exactly where the table says it should", () => {
      const enrolled = CIVIC_ROOMS_EXPECTED[viewId];
      const withRooms = layout.floors.filter((floor) => floor.civic.length > 0);

      if (!enrolled) {
        // The table controls enrollment in the whole civic layer.
        expect(withRooms).toEqual([]);
        for (const floor of layout.floors) expect(floor.road).toBeNull();
        return;
      }

      // Require civic coverage per host. Oblique views may share one
      // plaza across the host's storeys.
      expect(withRooms.length).toBeGreaterThan(0);
      const hostsWithRooms = new Set<string | null>();
      const wantsRoad = CIVIC_ROADS_EXPECTED[viewId];
      for (const floor of withRooms) {
        expect([...floor.civic].map((room) => room.kind).sort()).toEqual(
          [...CIVIC_KINDS_EXPECTED[viewId]].sort(),
        );
        hostsWithRooms.add(floor.hostId);
        // Mission control has no road into its hall. Check road
        // presence independently so missing roads cannot hide bad
        // kerbs.
        if (wantsRoad) expect(floor.road).not.toBeNull();
        else {
          expect(floor.road).toBeNull();
          for (const room of floor.civic) expect(room.kerbTile).toBeNull();
        }
      }
      for (const floor of layout.floors) {
        expect(hostsWithRooms.has(floor.hostId)).toBe(true);
      }

      // Capacity is the contract's, from the one exported formula, so a view
      // that sized its own ward differently is a view that disagrees with the
      // seat book about how many people fit.
      for (const floor of withRooms) {
        const here = epic.agents.filter(
          (agent) => agent.hostId === floor.hostId,
        ).length;
        const bounds = civicCapacityFor(here);
        const seatsOf = (kind: OfficeCivicKind): number => {
          const room = floor.civic.find((entry) => entry.kind === kind);
          return room === undefined ? 0 : room.seatIds.length;
        };
        expect(seatsOf("infirmary")).toBe(bounds.beds);
        // Awaiting agents keep their desks in Towers and Building, so
        // the plaza owes no waiting-room chairs there.
        expect(seatsOf("waiting-room")).toBe(
          CIVIC_KINDS_EXPECTED[viewId].includes("waiting-room")
            ? bounds.chairs
            : 0,
        );
        // A door and a queueing counter need no seats.
        expect(seatsOf("archive")).toBe(0);
        expect(seatsOf("help-desk")).toBe(0);
      }

      for (const floor of withRooms) {
        for (const room of floor.civic) {
          for (const seatId of room.seatIds) {
            const seat = layout.seats.get(seatId);
            expect(seat).toBeDefined();
            if (seat === undefined) continue;
            expect(seat.civicRoomId).toBe(room.civicRoomId);
            expect(seat.kind).toBe(
              room.kind === "infirmary" ? "bed" : "lounge",
            );
          }
        }
      }
    });

    /**
     * Frontage depends on the anchor and room width, with a special
     * rule for archive doors. In City, centring a full-width sign on
     * a 17-column ward would move the label eight tiles into the
     * district and overlap lot plates. Campus widens its shelf with
     * its bench row and avoids this collision. Use an independent
     * six-tile expectation for City. At 16 px per tile and close-up
     * zoom, that gives about 154 px for a maximum reading of 137
     * px.
     */
    const CIVIC_PLATE_RULE: Readonly<
      Record<OfficeViewId, "frontage" | "fixed">
    > = {
      floor: "frontage",
      towers: "frontage",
      building: "frontage",
      "mission-control": "frontage",
      campus: "frontage",
      city: "fixed",
    };
    const CITY_PLATE_TILES = 6;

    /** A tally with something in every room, so no counter reads empty. */
    const FULL_TALLY: OfficeCivicTally = {
      occupiedByRoom: new Map(
        layout.floors
          .flatMap((floor) => floor.civic)
          .map((room) => [room.civicRoomId, 1]),
      ),
    };
    /** Wider than any plate a view hangs: the reading with room to spare. */
    const GENEROUS_TILES = 64;
    const plateMeasure = (text: string): number =>
      text.length *
        OFFICE_SIGN_FONT_PX *
        (0.6 + OFFICE_SIGN_LETTER_SPACING_EM) +
      OFFICE_SIGN_PADDING_X * 2;

    it("hangs one readable plate on each civic room, overprinting nothing", () => {
      if (!CIVIC_ROOMS_EXPECTED[viewId]) return;
      const civicSigns = layout.signs.filter((sign) => sign.kind === "civic");
      const rooms = layout.floors.flatMap((floor) => floor.civic);
      expect(rooms.length).toBeGreaterThan(0);
      expect(civicSigns.length).toBe(rooms.length);

      for (const room of rooms) {
        const plate = civicSigns.find(
          (sign) => sign.civicRoomId === room.civicRoomId,
        );
        // The renderer needs the room ID for a live counter.
        if (plate === undefined) {
          throw new Error(`${room.kind} has no plate`);
        }
        expect(plate.tile).toEqual(room.signTile);
        expect(plate.text).toBe(room.name);
        if (CIVIC_PLATE_RULE[viewId] === "fixed") {
          expect(plate.widthTiles).toBe(CITY_PLATE_TILES);
          expect(plate.tile.col).toBeGreaterThanOrEqual(0);
          expect(plate.tile.col + plate.widthTiles).toBeLessThanOrEqual(
            layout.cols,
          );
          // City must retain the full close-up reading, including the
          // count even on wide wards. Frontage views may legitimately
          // drop counts on narrow plates to keep the name readable.
          const readingAt = (widthTiles: number): string =>
            officeCivicSignText({
              room,
              tally: FULL_TALLY,
              lod: 2,
              widthTiles,
              zoom: OFFICE_LOD_CLOSEUP_ZOOM,
              measure: plateMeasure,
            }).text;
          expect(readingAt(plate.widthTiles)).toBe(readingAt(GENEROUS_TILES));
        } else if (room.kind === "archive") {
          // The archive door spans one tile, too narrow for a word.
          // Frontage views share a wider plate.
          expect(plate.widthTiles).toBe(ARCHIVE_SIGN_WIDTH_TILES);
          // Keep both rightward plates and the hall's leftward plate on
          // the plan. Its door is three columns from the back wall.
          expect(plate.tile.col).toBeGreaterThanOrEqual(0);
          expect(plate.tile.col + plate.widthTiles).toBeLessThanOrEqual(
            layout.cols,
          );
        } else {
          // The resolver fits text and counts to the plate's pixels. An
          // inset anchor gets the span to the right wall. An external
          // one, like Campus's gate, gets the room width. Counting the
          // intervening courtyard would overstate the frontage.
          const anchorInside =
            plate.tile.col >= room.bounds.col &&
            plate.tile.col < room.bounds.col + room.bounds.cols;
          expect(plate.widthTiles).toBe(
            anchorInside
              ? room.bounds.col + room.bounds.cols - plate.tile.col
              : room.bounds.cols,
          );
          if (anchorInside) {
            expect(plate.tile.col + plate.widthTiles).toBe(
              room.bounds.col + room.bounds.cols,
            );
          }
          expect(plate.widthTiles).toBeGreaterThan(0);
        }
      }

      // Wide plates can obscure any neighbouring sign on their row,
      // including host and room labels.
      for (const plate of civicSigns) {
        for (const other of layout.signs) {
          if (other === plate) continue;
          if (other.tile.row !== plate.tile.row) continue;
          const clear =
            other.tile.col >= plate.tile.col + plate.widthTiles ||
            plate.tile.col >= other.tile.col + other.widthTiles;
          expect(
            clear,
            `${plate.kind} "${plate.text}" at ${plate.tile.col},${plate.tile.row} (${String(plate.widthTiles)} wide) overprints ${other.kind} "${other.text}" at ${other.tile.col}`,
          ).toBe(true);
        }
      }
    });

    /**
     * At office zoom one 16 px row projects to 11.2 px, so fixed 14
     * px backings can overlap by 2.8 px even on separate rows.
     * Civic names must remain whole even when wider than the plate
     * (76 px for Front desk on three Floor tiles). Adjust placement
     * to keep every pair clear, including pods and team boards.
     */
    it("keeps every plate's backing clear of every other plate's, at office zoom and at close-up", () => {
      if (!CIVIC_ROOMS_EXPECTED[viewId]) return;
      // Include tracking in the painted and measured widths. Omitting
      // 0.08 em can hide a collision.
      const charPx =
        OFFICE_SIGN_FONT_PX * (0.6 + OFFICE_SIGN_LETTER_SPACING_EM);
      const measure = (text: string): number =>
        text.length * charPx + OFFICE_SIGN_PADDING_X * 2;
      // Mirror the private baseline offset below the sign art in
      // office-lettering.ts.
      const SIGN_LABEL_BASELINE = 11;
      const projector = view.painter.projector(layout);
      const visibleAgentIds = new Set(epic.agents.map((agent) => agent.id));

      for (const [zoom, lod] of [
        [0.7, 1],
        [1.6, 2],
      ] as ReadonlyArray<readonly [number, 1 | 2]>) {
        const drawn = officeSignsToDraw({
          signs: layout.signs,
          floors: layout.floors,
          visibleAgentIds,
          statusById: epic.statusById,
          nameById: new Map(epic.agents.map((agent) => [agent.id, agent.name])),
          hostNameById: new Map(),
          civicTally: {
            occupiedByRoom: new Map<string, number>(),
          },
          projector,
          lod,
          zoom,
          clock: { nowMs: 0, reducedMotion: false },
          measure,
        });
        const boxes = drawn.map((entry) => {
          const kind = entry.sign.kind;
          // Which art the plate hangs off, and how far the lettering drops below
          // the sign's own tile: the renderer's `signSpriteFor`, the two sprites
          // it can answer, and nothing for a board.
          const sprite = plateArtFor(kind);
          const overhang =
            sprite === null
              ? 0
              : OFFICE_TILE - officeSpriteSize({ name: sprite }).height;
          // A SUMMARY is drawn as the resolver chose it and a NAME is cut to the
          // renderer's character budget first, so the two are measured
          // differently - the drawn string is what has a backing round it.
          const summary =
            kind === "board" || kind === "hq-board" || kind === "civic";
          const budget =
            entry.sign.widthTiles >= 2
              ? OFFICE_SIGN_PLATE_MAX_CHARS
              : OFFICE_SIGN_NARROW_PLATE_MAX_CHARS;
          const text = (
            summary || entry.text.length <= budget
              ? entry.text
              : `${entry.text.slice(0, budget - 1)}…`
          ).toUpperCase();
          const width = measure(text);
          const centreX = officeSignCenterX(entry) * zoom;
          const baseline =
            (entry.anchor.y + overhang + SIGN_LABEL_BASELINE) * zoom;
          return {
            civic: kind === "civic",
            label: `${kind} "${text}" at ${entry.sign.tile.col},${entry.sign.tile.row}`,
            left: centreX - width / 2,
            right: centreX + width / 2,
            top: baseline - OFFICE_SIGN_FONT_PX - OFFICE_SIGN_PADDING_Y,
            bottom: baseline + OFFICE_SIGN_PADDING_Y,
          };
        });
        // Office zoom can omit all civic labels if no counter fits and
        // no beacon shows. Close-up letters every room, so require
        // civic coverage there.
        if (lod === 2) {
          expect(boxes.some((box) => box.civic)).toBe(true);
        }

        for (let i = 0; i < boxes.length; i += 1) {
          for (let j = i + 1; j < boxes.length; j += 1) {
            const a = boxes[i];
            const b = boxes[j];
            // Exact tangency is valid. Do not move a packer to compensate
            // for rounding in text widths and projected positions. A sample
            // of six views, three populations and both zooms found seven
            // contacts within 1.2e-13 px of zero on either side, then a gap
            // to 2.8 px. The 0.01 px tolerance is 120 times smaller than
            // the smallest observed real overlap (1.2 px), but this sample
            // cannot exclude smaller collisions in other layouts.
            const separation = Math.max(
              b.left - a.right,
              a.left - b.right,
              b.top - a.bottom,
              a.top - b.bottom,
            );
            expect(
              separation > -TOUCH_TOLERANCE_PX,
              `zoom ${String(zoom)}: ${a.label} overlaps ${b.label} by ${String(-separation)} px`,
            ).toBe(true);
          }
        }
      }
    });

    const tileKeysIn = (bounds: OfficeTileRect): ReadonlyArray<string> => {
      const keys: string[] = [];
      for (let row = bounds.row; row < bounds.row + bounds.rows; row += 1) {
        for (let col = bounds.col; col < bounds.col + bounds.cols; col += 1) {
          keys.push(`${col},${row}`);
        }
      }
      return keys;
    };

    /**
     * Only wards and counters receive vehicles. On a street they
     * need a kerb one road step from their own door so vehicles
     * unload at the right room.
     */
    const expectKerbPromise = (
      room: OfficeCivicRoom,
      roadTiles: ReadonlySet<string>,
    ): void => {
      const kerb = room.kerbTile;
      if (room.kind === "waiting-room" || room.kind === "archive") {
        expect(kerb).toBeNull();
        return;
      }
      // Check the road requirement independently so a missing road
      // cannot hide a missing kerb.
      if (!CIVIC_ROADS_EXPECTED[viewId]) {
        expect(kerb).toBeNull();
        return;
      }
      if (kerb === null) throw new Error(`${room.kind} owes a kerb`);
      expect(roadTiles.has(`${kerb.col},${kerb.row}`)).toBe(true);
      expect(
        Math.abs(kerb.col - room.doorTile.col) +
          Math.abs(kerb.row - room.doorTile.row),
      ).toBe(1);
    };

    it("walks to every civic seat, its archive door and its kerbs", () => {
      if (!CIVIC_ROOMS_EXPECTED[viewId]) return;
      for (const floor of layout.floors) {
        if (floor.civic.length === 0) continue;
        const road = floor.road;
        if (road === null && CIVIC_ROADS_EXPECTED[viewId])
          throw new Error("an enrolled storey owes a road");
        const roadTiles = new Set(
          (road?.tiles ?? []).map((tile) => `${tile.col},${tile.row}`),
        );
        const corridorTiles = new Set(
          floor.corridorTiles.map((tile) => `${tile.col},${tile.row}`),
        );
        for (const room of floor.civic) {
          // Vehicles unload outside the doorway.
          expect(
            roadTiles.has(`${room.doorTile.col},${room.doorTile.row}`),
          ).toBe(false);
          // Keep roads out of seated rooms. The Floor help desk and its
          // queue can share the lobby pavement with traffic.
          const seated = room.seatIds.length > 0;
          for (const key of tileKeysIn(room.bounds)) {
            if (seated) expect(roadTiles.has(key)).toBe(false);
            // The stroll half holds for all four, and stands in for the
            // exclusion each view does in its own plan: put a bay on an aisle
            // and this fails rather than a walker strolling through the ward.
            expect(corridorTiles.has(key)).toBe(false);
          }
          // A missing path would force the scene to teleport an agent.
          expect(
            findOfficePath(layout, floor.lobbyTile, room.doorTile),
          ).not.toBeNull();
          for (const seatId of room.seatIds) {
            const seat = layout.seats.get(seatId);
            if (seat === undefined) continue;
            expect(
              findOfficePath(layout, floor.lobbyTile, seat.chairTile),
            ).not.toBeNull();
          }
          expectKerbPromise(room, roadTiles);
        }
      }
    });

    it("seats every agent exactly once, with every seat id unique and stable", () => {
      expect(layout.desks.size).toBe(n);
      for (const agentId of agentIds) {
        expect(layout.desks.has(agentId)).toBe(true);
      }

      const seatIds = new Set<string>();
      for (const seat of layout.seats.values()) {
        expect(seatIds.has(seat.seatId)).toBe(false);
        seatIds.add(seat.seatId);
      }
      for (const desk of layout.desks.values()) {
        expect(layout.seats.get(desk.seatId)).toEqual(desk);
      }
    });

    it("agrees each desk's floorIndex and hostId with the storey it physically sits in", () => {
      for (const desk of layout.desks.values()) {
        const floor = layout.floors[desk.floorIndex];
        expect(floor).toBeDefined();
        expect(floorBandContains(floor, desk.deskTile.row)).toBe(true);
        // Mission control is one mixed hall: seats keep their host, the floor
        // does not. Floor (and every per-host-storey view) still match.
        if (view.id === "mission-control") continue;
        expect(desk.hostId).toBe(floor.hostId);
      }
    });

    it("resolves every desk's roomId to a cabin whose bounds hold its tile, or null", () => {
      for (const desk of layout.desks.values()) {
        if (desk.roomId === null) continue;
        const room = layout.rooms.find(
          (candidate) => candidate.rootAgentId === desk.roomId,
        );
        expect(room).toBeDefined();
        if (room === undefined) continue;
        expect(withinRect(room.bounds, desk.deskTile)).toBe(true);
      }
    });

    // Catch unreachable seats before walkTo falls back to
    // teleporting.
    it("lets every chair reach its own floor's door", () => {
      for (const desk of layout.desks.values()) {
        const floor = layout.floors[desk.floorIndex];
        const path = findOfficePath(layout, desk.chairTile, floor.doorTile);
        expect(path).not.toBeNull();
      }
    });

    it("keeps every spot's approach tile, corridor tile and visit tile walkable", () => {
      for (const floor of layout.floors) {
        for (const spot of floor.errandSpots) {
          expect(isWalkable(layout, spot.approachTile)).toBe(true);
        }
        for (const corridorTile of floor.corridorTiles) {
          expect(isWalkable(layout, corridorTile)).toBe(true);
        }
      }
      for (const room of layout.rooms) {
        if (room.visitTile === null) continue;
        expect(isWalkable(layout, room.visitTile)).toBe(true);
      }
    });

    it("keeps every corridor tile inside its own storey and outside every room and amenity", (context) => {
      // Mission control's one hall room IS the amphitheatre; aisle corridors
      // sit inside it. Floor-shaped "outside every cabin" does not apply.
      if (view.id === "mission-control") {
        context.skip(
          "Mission control is one hall; aisle corridors sit inside that room",
        );
        return;
      }
      for (const floor of layout.floors) {
        for (const corridorTile of floor.corridorTiles) {
          expect(floorBandContains(floor, corridorTile.row)).toBe(true);
          for (const room of layout.rooms) {
            expect(withinRect(room.bounds, corridorTile)).toBe(false);
          }
          for (const amenity of floor.amenities) {
            expect(withinRect(amenity.bounds, corridorTile)).toBe(false);
          }
        }
      }
    });

    it("names an agent that exists for every sign with an owner", () => {
      for (const sign of layout.signs) {
        if (sign.ownerAgentId === null) continue;
        expect(agentIds.has(sign.ownerAgentId)).toBe(true);
      }
    });

    // An empty set would pass every per-item check at that scale.
    it("carries a non-empty signs list and a non-empty corridorTiles list per floor", () => {
      expect(layout.signs.length).toBeGreaterThan(0);
      for (const floor of layout.floors) {
        expect(floor.corridorTiles.length).toBeGreaterThan(0);
      }
    });

    it("gives at least one room a non-null visitTile", () => {
      const withVisit = layout.rooms.filter((room) => room.visitTile !== null);
      expect(withVisit.length).toBeGreaterThan(0);
    });
  });

  /**
   * Each non-garden action maps to one sprite. Every view must
   * anchor it directly above the spot in the same column for the
   * scene.
   */
  describe("action anchors", () => {
    const epic = makeTestEpic("triage", 309, 1);
    const layout = view.plan(
      planInputFor({
        agents: epic.agents,
        statusById: epic.statusById,
        overrides: {},
      }),
    );

    const ACTION_ANCHORS: ReadonlyArray<{
      readonly kind: OfficeErrandKind;
      readonly sprite: OfficeSpriteName;
    }> = [
      { kind: "bin", sprite: "bin" },
      { kind: "darts", sprite: "dartboard" },
      { kind: "water-plant", sprite: "plant" },
      { kind: "arcade", sprite: "arcade" },
      { kind: "console", sprite: "tv" },
    ];

    it.for(ACTION_ANCHORS)(
      "anchors every $kind spot with a non-null actionTile on the exact $sprite prop above it",
      ({ kind, sprite }, context) => {
        const spots = layout.floors.flatMap((floor) =>
          floor.errandSpots.filter((spot) => spot.kind === kind),
        );
        if (spots.length === 0 && viewId !== "floor") {
          context.skip(`${viewId} intentionally has no ${kind} spots`);
          return;
        }
        expect(spots.length).toBeGreaterThan(0);
        // An all-null set would bypass the anchor loop.
        const anchored = spots.filter((spot) => spot.actionTile !== null);
        expect(anchored.length).toBeGreaterThan(0);
        for (const spot of anchored) {
          const tile = spot.actionTile;
          if (tile === null) continue;
          expect(tile.col).toBe(spot.tile.col);
          expect(tile.row).toBeLessThan(spot.tile.row);
          const propStandsThere = layout.props.some(
            (prop) =>
              prop.sprite.name === sprite &&
              prop.tile.col === tile.col &&
              prop.tile.row === tile.row,
          );
          expect(propStandsThere).toBe(true);
        }
      },
    );

    it("gives the garden BOTH outcomes: spots with a bench anchor and spots without one", (context) => {
      const garden = layout.floors.flatMap((floor) =>
        floor.errandSpots.filter((spot) => spot.kind === "garden"),
      );
      // Views without gardens intentionally skip this shared-plan case;
      // Floor remains the reference view and must keep both outcomes.
      if (garden.length === 0 && viewId !== "floor") {
        context.skip(`${viewId} intentionally has no garden spots`);
        return;
      }
      expect(garden.length).toBeGreaterThan(0);

      const withBench = garden.filter((spot) => spot.actionTile !== null);
      const withoutBench = garden.filter((spot) => spot.actionTile === null);
      // The scene uses the anchor to distinguish sitting on a bench
      // from strolling on a bare garden tile.
      expect(withBench.length).toBeGreaterThan(0);
      expect(withoutBench.length).toBeGreaterThan(0);

      for (const spot of withBench) {
        const tile = spot.actionTile;
        if (tile === null) continue;
        expect(tile.col).toBe(spot.tile.col);
        expect(tile.row).toBeLessThan(spot.tile.row);
        const benchStandsThere = layout.props.some(
          (prop) =>
            prop.sprite.name === "bench" &&
            prop.tile.col === tile.col &&
            prop.tile.row === tile.row,
        );
        expect(benchStandsThere).toBe(true);
      }
    });

    it("still requires Floor to emit every action-anchor kind", (context) => {
      if (viewId !== "floor") {
        context.skip("Floor is the reference view for non-empty errand kinds");
        return;
      }
      for (const { kind } of ACTION_ANCHORS) {
        const spots = layout.floors.flatMap((floor) =>
          floor.errandSpots.filter((spot) => spot.kind === kind),
        );
        expect(spots.length).toBeGreaterThan(0);
      }
    });
  });

  describe("the two-host shape", () => {
    const epic = makeTestEpic("two-hosts", 60, 1);
    const layout = view.plan(
      planInputFor({
        agents: epic.agents,
        statusById: epic.statusById,
        overrides: {},
      }),
    );

    it("carries each floor's own hostId on every seat that floor owns", (context) => {
      if (view.id === "mission-control") {
        context.skip(
          "Mission control is one mixed hall; seats keep hostId, the floor does not",
        );
        return;
      }
      expect(layout.floors.length).toBeGreaterThanOrEqual(2);
      for (const seat of layout.seats.values()) {
        const floor = layout.floors[seat.floorIndex];
        expect(floor).toBeDefined();
        expect(seat.hostId).toBe(floor.hostId);
      }
    });

    it("keeps every desk's tile inside its own floor's physical band", () => {
      for (const desk of layout.desks.values()) {
        const floor = layout.floors[desk.floorIndex];
        expect(floor).toBeDefined();
        expect(withinRect(floor.bounds, desk.deskTile)).toBe(true);
      }
    });

    it("seats the fixture's original root agent on the host the fixture gave it", (context) => {
      if (view.id === "mission-control") {
        context.skip(
          "Mission control is one mixed hall; the root's floor is hostless",
        );
        return;
      }
      const rootAgent = epic.agents.find((agent) => agent.id === "agent-root");
      expect(rootAgent).toBeDefined();
      expect(rootAgent?.hostId).toBe("host-a");

      const rootDesk = layout.desks.get("agent-root");
      expect(rootDesk).toBeDefined();
      if (rootDesk === undefined) return;
      expect(rootDesk.hostId).toBe("host-a");
      const floor = layout.floors[rootDesk.floorIndex];
      expect(floor.hostId).toBe("host-a");
      expect(floorBandContains(floor, rootDesk.deskTile.row)).toBe(true);
    });

    /**
     * Floor names hosts by cabins. Check any view that emits host
     * signs, including views that add them later.
     */
    it("gives each host its own host sign, wherever the view marks hosts that way", (context) => {
      const hostSigns = layout.signs.filter((sign) => sign.kind === "host");
      if (hostSigns.length === 0) {
        context.skip(
          `${view.id} emits no host sign - Floor names a host by its cabins instead`,
        );
        return;
      }
      const hostIds = new Set(hostSigns.map((sign) => sign.hostId));
      expect(hostIds.size).toBe(2);
    });

    /**
     * Keep this exhaustive so each new view declares its crossing
     * rule. Floor separates storeys, Towers separates buildings and
     * Campus and City leave impassable columns between districts.
     * Building links its wings by skybridge. Mission control shares
     * one hall.
     */
    const HOST_PLAZA_LINK: Readonly<
      Record<OfficeViewId, "isolated" | "skybridge" | "one-hall">
    > = {
      floor: "isolated",
      towers: "isolated",
      building: "skybridge",
      "mission-control": "one-hall",
      campus: "isolated",
      city: "isolated",
    };

    it("links host plazas only where the view builds a skybridge", (context) => {
      const link = HOST_PLAZA_LINK[viewId];
      if (link === "one-hall") {
        context.skip(`${viewId} seats both hosts in one hall`);
        return;
      }

      // Every storey of a host shares the host's plaza door, so the
      // first floor of the host is the right door on every view.
      const doorFor = (hostId: string): OfficeTilePos => {
        const floor = layout.floors.find(
          (candidate) => candidate.hostId === hostId,
        );
        if (floor === undefined) {
          throw new Error(`missing a floor for ${hostId}`);
        }
        return floor.doorTile;
      };
      const doorA = doorFor("host-a");
      const doorB = doorFor("host-b");
      const plazaPath = findOfficePath(layout, doorA, doorB);

      if (link === "isolated") {
        expect(plazaPath).toBeNull();
        return;
      }

      expect(plazaPath).not.toBeNull();
      const walkable = layout.walkable.map((row) => [...row]);
      for (const prop of layout.props) {
        if (prop.sprite.name !== "skybridge") continue;
        walkable[prop.tile.row][prop.tile.col] = false;
      }
      const withoutBridge: OfficeLayout = { ...layout, walkable };
      expect(findOfficePath(withoutBridge, doorA, doorB)).toBeNull();
    });
  });

  it("preserves seats when one status flip is planned with the previous layout", () => {
    const epic = makeTestEpic("triage", 40, 2);
    const cold = new Map<string, OfficeAgentStatus>();
    const target = epic.agents.at(1);
    if (target === undefined) throw new Error("expected a second agent");
    const hot = new Map(cold).set(target.id, "working");

    const firstPartition = shownOfficePopulation({
      agents: epic.agents,
      namedAgentIds: busyAgentIds(cold),
    });
    const layoutCold = view.plan(
      planInputFor({
        agents: epic.agents,
        statusById: cold,
        overrides: { partition: firstPartition },
      }),
    );
    const layoutHot = view.plan(
      planInputFor({
        agents: epic.agents,
        statusById: hot,
        overrides: { partition: firstPartition, previous: layoutCold },
      }),
    );

    expect(layoutHot.seats).toEqual(layoutCold.seats);
  });

  it("does not call a plan again for a status-only flip while reserves remain", () => {
    const epic = makeTestEpic("one-team", 12, 7);
    const cold = new Map<string, OfficeAgentStatus>(
      epic.agents.map((agent) => [agent.id, "idle"]),
    );
    const target = epic.agents.find((agent) => agent.parentId !== null);
    if (target === undefined) throw new Error("expected a team member");
    const hot = new Map(cold).set(target.id, "working");
    let planCalls = 0;
    const countingView = {
      ...view,
      plan: (input: OfficePlanInput) => {
        planCalls += 1;
        return view.plan(input);
      },
    };
    const scene = new OfficeScene(countingView, null);
    const coldPartition = shownOfficePopulation({
      agents: epic.agents,
      namedAgentIds: busyAgentIds(cold),
    });
    scene.sync(
      sceneInputFor({
        agents: epic.agents,
        statusById: cold,
        partition: coldPartition,
      }),
    );
    expect(planCalls).toBe(1);
    scene.sync(
      sceneInputFor({
        agents: epic.agents,
        statusById: hot,
        partition: coldPartition,
      }),
    );
    expect(planCalls).toBe(1);
  });

  it("leaves every existing seat's tile unchanged (or uniformly shifted) on a stable layout when an agent is appended", (context) => {
    const epic = makeTestEpic("triage", 30, 3);
    const before = view.plan(
      planInputFor({
        agents: epic.agents,
        statusById: epic.statusById,
        overrides: {},
      }),
    );
    if (!before.stable) {
      context.skip(
        `${view.id}'s triage-30 layout is not stable at this scale - nothing to prove an unchanged seat set against`,
      );
      return;
    }
    const grown = [
      ...epic.agents,
      {
        ...epic.agents[0],
        id: "office-plans-append-probe",
        parentId: null,
        createdAt: Number.MAX_SAFE_INTEGER,
      },
    ];
    const after = view.plan(
      planInputFor({
        agents: grown,
        statusById: epic.statusById,
        overrides: { previous: before },
      }),
    );
    const shift = after.shiftFromPrevious ?? { col: 0, row: 0 };
    for (const [seatId, seat] of before.seats) {
      const stillThere = after.seats.get(seatId);
      expect(stillThere).toBeDefined();
      if (stillThere === undefined) continue;
      expect(stillThere.chairTile).toEqual({
        col: seat.chairTile.col + shift.col,
        row: seat.chairTile.row + shift.row,
      });
    }
  });

  it("walks every character whose chair actually moved to its new seat, and leaves the rest exactly where they were, when growth reshapes an unstable layout", (context) => {
    const epic = makeTestEpic("triage", 30, 4);
    const partition = shownOfficePopulation({
      agents: epic.agents,
      namedAgentIds: busyAgentIds(epic.statusById),
    });
    const scene = new OfficeScene(view, null);
    scene.sync(
      sceneInputFor({
        agents: epic.agents,
        statusById: epic.statusById,
        partition,
      }),
    );
    const before = scene.layout();
    if (before === null) throw new Error("expected a layout");
    if (before.stable) {
      context.skip(
        `${view.id}'s triage-30 layout is stable at this scale - nothing to prove a moved set against`,
      );
      return;
    }
    const beforeProjector = view.painter.projector(before);
    // locate() can report the new seat even if rehoming never moved
    // the character. Hit regions use the character's actual tile.
    const beforeFrame = frameOverLayout(scene, beforeProjector);
    const beforeRects = new Map(
      epic.agents.map((person) => [
        person.id,
        characterRectOf(beforeFrame, person.id),
      ]),
    );

    // Appending a solo just extends Floor and Campus tiling. Grow
    // an existing team enough to displace later rooms and move some
    // existing chairs.
    const leadAgent = epic.agents.find((agent) => agent.id.includes("lead"));
    if (leadAgent === undefined) {
      throw new Error("expected a team lead in the triage fixture");
    }
    const grown = [
      ...epic.agents,
      ...Array.from({ length: 7 }, (_unused, index) => ({
        ...epic.agents[0],
        id: `office-plans-grow-probe-${index}`,
        parentId: leadAgent.id,
        createdAt: Number.MAX_SAFE_INTEGER - index,
      })),
    ];
    const grownPartition = shownOfficePopulation({
      agents: grown,
      namedAgentIds: busyAgentIds(epic.statusById),
    });
    scene.sync(
      sceneInputFor({
        agents: grown,
        statusById: epic.statusById,
        partition: grownPartition,
      }),
    );
    const after = scene.layout();
    if (after === null) throw new Error("expected a layout");
    const newSeatId = after.desks.get("office-plans-grow-probe-0")?.seatId;
    expect(newSeatId).toBeDefined();

    // Isometric growth can shift the origin without moving a tile.
    // Apply that shift to the old position before comparing.
    const afterProjector = view.painter.projector(after);
    const originBefore = beforeProjector.project(0, 0);
    const originAfter = afterProjector.project(0, 0);
    const originDelta = {
      x: originAfter.x - originBefore.x,
      y: originAfter.y - originBefore.y,
    };
    const afterFrame = frameOverLayout(scene, afterProjector);

    // A fresh scene seats characters directly, bypassing
    // rehomeCharacters. Floor and Campus plan from the final
    // population independently of the previous layout, so the drawn
    // positions should match.
    const freshScene = new OfficeScene(view, null);
    freshScene.sync(
      sceneInputFor({
        agents: grown,
        statusById: epic.statusById,
        partition: grownPartition,
      }),
    );
    const freshFrame = frameOverLayout(freshScene, afterProjector);

    let movedCount = 0;
    let unmovedCount = 0;
    for (const seatAgent of epic.agents) {
      // Archived agents get a dust-sheeted desk, not a live character - there
      // is nothing drawn to check them against, on EITHER side of growth.
      if (seatAgent.archivedAt !== null) continue;
      // A failed or awaiting agent may occupy a civic seat while
      // keeping its desk. Exclude status-driven moves from this
      // growth check.
      const status = epic.statusById.get(seatAgent.id);
      if (status === "failure" || status === "awaiting") continue;
      const beforeRect = beforeRects.get(seatAgent.id);
      if (beforeRect === undefined) continue;
      if (beforeRect === null) {
        throw new Error(`no drawn character for ${seatAgent.id} before growth`);
      }
      const afterRect = characterRectOf(afterFrame, seatAgent.id);
      const expectedIfUnmoved = {
        ...beforeRect,
        x: beforeRect.x + originDelta.x,
        y: beforeRect.y + originDelta.y,
      };
      const beforeSeat = before.desks.get(seatAgent.id);
      const afterSeat = after.desks.get(seatAgent.id);
      const seatUnchanged =
        beforeSeat !== undefined &&
        afterSeat !== undefined &&
        beforeSeat.chairTile.col === afterSeat.chairTile.col &&
        beforeSeat.chairTile.row === afterSeat.chairTile.row;
      if (seatUnchanged) {
        unmovedCount += 1;
        expect(afterRect).toEqual(expectedIfUnmoved);
        continue;
      }
      movedCount += 1;
      expect(afterRect).toEqual(characterRectOf(freshFrame, seatAgent.id));
      expect(afterRect).not.toEqual(expectedIfUnmoved);
    }
    expect(movedCount).toBeGreaterThan(0);
    expect(unmovedCount).toBeGreaterThan(0);
  });

  it("measures exactly the size its own plan projects to", () => {
    const epic = makeTestEpic("triage", 60, 5);
    const input = planInputFor({
      agents: epic.agents,
      statusById: epic.statusById,
      overrides: {},
    });
    const layout = view.plan(input);
    const scene = new OfficeScene(view, layout);

    expect(view.measure(input)).toEqual(scene.worldSize());
  });

  it("keeps every sprite the real painter draws CONTAINED in the projector's bounds", () => {
    const epic = makeTestEpic("triage", 60, 6);
    const partition = shownOfficePopulation({
      agents: epic.agents,
      namedAgentIds: busyAgentIds(epic.statusById),
    });
    const scene = new OfficeScene(view, null);
    scene.sync(
      sceneInputFor({
        agents: epic.agents,
        statusById: epic.statusById,
        partition,
      }),
    );
    const layout = scene.layout();
    if (layout === null) throw new Error("expected a layout");
    const projector = view.painter.projector(layout);
    const { bounds } = projector;
    const worldRect = {
      x: bounds.x - 4096,
      y: bounds.y - 4096,
      width: bounds.width + 8192,
      height: bounds.height + 8192,
    };
    const frame = scene.frame(2, worldRect);
    // Include actual floor sprites and painter output. Declared hit
    // boxes miss sprites that overhang their tiles, such as towers.
    const drawables = [
      ...frame.floor,
      ...(frame.world !== null
        ? frame.world.map((entry) => entry.drawable)
        : [...frame.props, ...frame.actors]),
    ];
    let sprites = 0;
    for (const drawable of drawables) {
      if (drawable.kind !== "sprite") continue;
      sprites += 1;
      const size = officeSpriteSize(drawable.sprite);
      expect(drawable.x).toBeGreaterThanOrEqual(bounds.x);
      expect(drawable.y).toBeGreaterThanOrEqual(bounds.y);
      expect(drawable.x + size.width).toBeLessThanOrEqual(
        bounds.x + bounds.width,
      );
      expect(drawable.y + size.height).toBeLessThanOrEqual(
        bounds.y + bounds.height,
      );
    }
    expect(sprites).toBeGreaterThan(0);
  });

  /**
   * Inject a real sprite one pixel inside the lower-right corner.
   * It must reach the frame and fail containment despite
   * intersecting the bounds.
   */
  it("(g) rejects a real sprite the painter draws mostly outside the bounds, proving the containment check above is not just intersection", () => {
    const epic = makeTestEpic("triage", 60, 6);
    const partition = shownOfficePopulation({
      agents: epic.agents,
      namedAgentIds: busyAgentIds(epic.statusById),
    });
    let injected = false;
    const decoratedPainter: OfficePainter = {
      ...view.painter,
      seatProps: (seatLayout, seat, state, lod) => {
        const real = view.painter.seatProps(seatLayout, seat, state, lod);
        if (injected) return real;
        const realSprite = real.find(
          (entry) => entry.drawable.kind === "sprite",
        );
        if (realSprite === undefined) return real;
        injected = true;
        const overflowBounds = view.painter.projector(seatLayout).bounds;
        return [
          ...real,
          {
            ...realSprite,
            drawable: {
              ...realSprite.drawable,
              x: overflowBounds.x + overflowBounds.width - 1,
              y: overflowBounds.y + overflowBounds.height - 1,
            },
          },
        ];
      },
    };
    const scene = new OfficeScene({ ...view, painter: decoratedPainter }, null);
    scene.sync(
      sceneInputFor({
        agents: epic.agents,
        statusById: epic.statusById,
        partition,
      }),
    );
    const layout = scene.layout();
    if (layout === null) throw new Error("expected a layout");
    const { bounds } = view.painter.projector(layout);
    const worldRect = {
      x: bounds.x - 4096,
      y: bounds.y - 4096,
      width: bounds.width + 8192,
      height: bounds.height + 8192,
    };
    const frame = scene.frame(2, worldRect);
    const drawables = [
      ...frame.floor,
      ...(frame.world !== null
        ? frame.world.map((entry) => entry.drawable)
        : [...frame.props, ...frame.actors]),
    ];
    const overflow = drawables.find(
      (drawable) =>
        drawable.kind === "sprite" &&
        drawable.x === bounds.x + bounds.width - 1 &&
        drawable.y === bounds.y + bounds.height - 1,
    );
    expect(overflow).toBeDefined();
    if (overflow === undefined || overflow.kind !== "sprite") return;
    const size = officeSpriteSize(overflow.sprite);
    expect(overflow.x + size.width).toBeGreaterThanOrEqual(bounds.x);
    expect(overflow.y + size.height).toBeGreaterThanOrEqual(bounds.y);
    expect(overflow.x).toBeLessThanOrEqual(bounds.x + bounds.width);
    expect(overflow.y).toBeLessThanOrEqual(bounds.y + bounds.height);
    // It intersects the bounds (the four checks above, an intersection
    // predicate, all pass) - and containment must still reject it, because
    // almost its whole box lies past the bounds' right and bottom edges.
    const contained =
      overflow.x >= bounds.x &&
      overflow.y >= bounds.y &&
      overflow.x + size.width <= bounds.x + bounds.width &&
      overflow.y + size.height <= bounds.y + bounds.height;
    expect(contained).toBe(false);
  });
});

describe("floor civic sign width", () => {
  it("equals the room's span from its sign tile to its right wall, and the archive's is 4", () => {
    // Only the archive gets a literal width because its bounds
    // cover just the one-tile door.
    const epic = makeTestEpic("two-hosts", 80, 1);
    const layout = OFFICE_VIEWS.floor.plan(
      planInputFor({
        agents: epic.agents,
        statusById: epic.statusById,
        overrides: {},
      }),
    );
    const civicSigns = layout.signs.filter((sign) => sign.kind === "civic");
    expect(civicSigns.length).toBeGreaterThan(0);
    let archives = 0;
    let rooms = 0;
    let widerThanTwo = 0;
    for (const floor of layout.floors) {
      for (const room of floor.civic) {
        const sign = civicSigns.find(
          (entry) => entry.civicRoomId === room.civicRoomId,
        );
        if (sign === undefined) {
          throw new Error(`missing civic sign for ${room.civicRoomId}`);
        }
        rooms += 1;
        if (room.kind === "archive") {
          expect(sign.widthTiles).toBe(4);
          archives += 1;
          continue;
        }
        const span = room.bounds.col + room.bounds.cols - room.signTile.col;
        expect(sign.widthTiles).toBe(span);
        if (span > 2) widerThanTwo += 1;
      }
    }
    expect(rooms).toBeGreaterThan(0);
    expect(archives).toBeGreaterThan(0);
    // A suite that only ever saw the two-tile help desk would not be
    // testing the span rule at all.
    expect(widerThanTwo).toBeGreaterThan(0);
  });
});

/**
 * Civic seats on the same storey are eligible even when host IDs differ
 * in Mission control's shared hall. Here each storey belongs to one host.
 * Other storeys must match the host, even for a null ID. When that host's
 * ward fills, overflow stays at desks despite spare beds next door.
 */
describe.each(["floor", "towers", "building"] as const)(
  "%s: a civic claim never crosses to another host's storey",
  (viewId) => {
    it("leaves an agent at its desk when its own ward is full, beds free next door", () => {
      const epic = makeTestEpic("two-hosts", 120, 7);
      const partition = shownOfficePopulation({
        agents: epic.agents,
        namedAgentIds: busyAgentIds(epic.statusById),
      });
      const view = OFFICE_VIEWS[viewId];
      const layout = view.plan({
        agents: epic.agents,
        partition,
        occupancy: new Map<string, string>(),
        needsCapacity: [],
        placesHad: new Map(),
        atWork: new Set(),
        activityById: new Map<string, number>(),
        viewport: { width: 1040, height: 700 },
        previous: null,
        draft: null,
      });

      const wards = layout.floors.flatMap((floor) =>
        floor.civic
          .filter((room) => room.kind === "infirmary")
          .map((room) => ({ hostId: floor.hostId, room })),
      );
      // Two hosts, two wards, and each ward's seats attributed to its own
      // storey's host - which is the premise the isolation rests on.
      expect(wards.length).toBeGreaterThan(1);
      const mine = wards[0].room;
      const theirs = wards[1].room;
      expect(wards[0].hostId).not.toBe(wards[1].hostId);
      expect(theirs.seatIds.length).toBeGreaterThan(0);

      const mineHost = wards[0].hostId;
      // Crash all desk agents because views pack differently and a
      // subset may not overflow the ward. Exclude cubbies because
      // cold agents have no character to claim a bed.
      const patients = epic.agents
        .filter((agent) => agent.hostId === mineHost)
        .filter((agent) => {
          const desk = layout.desks.get(agent.id);
          return desk !== undefined && desk.kind !== "cubby";
        });
      expect(patients.length).toBeGreaterThan(mine.seatIds.length);

      const scene = new OfficeScene(view, null);
      const base = sceneInputFor({
        agents: epic.agents,
        statusById: new Map(
          epic.agents.map((agent) => [agent.id, "working" as const]),
        ),
        partition,
      });
      scene.sync(base);
      const statusById = new Map(base.statusById);
      for (const patient of patients) statusById.set(patient.id, "failure");
      scene.sync({ ...base, statusById });

      // Both wards have the same name. Use the tally keyed by room ID
      // to detect a patient crossing to the other host.
      const tally = scene.civicTally();
      expect(tally.occupiedByRoom.get(mine.civicRoomId)).toBe(
        mine.seatIds.length,
      );
      expect(theirs.seatIds.length).toBeGreaterThan(0);
      expect(tally.occupiedByRoom.get(theirs.civicRoomId) ?? 0).toBe(0);

      // Check that overflow stays outside the full ward.
      const inWard = patients.filter(
        (patient) => scene.whereabouts(patient.id) === mine.name,
      );
      expect(inWard.length).toBe(mine.seatIds.length);
      expect(patients.length - inWard.length).toBeGreaterThan(0);
    });
  },
);

/** The views whose offices keep everybody where they are as they grow. */
describe.each(["towers", "building", "mission-control", "city"] as const)(
  "%s: how large an office is",
  (viewId) => {
    const view = OFFICE_VIEWS[viewId];
    function epicOf(count: number) {
      const { agents, statusById } = makeTestEpic("triage", count, 1);
      return { agents, statusById };
    }
    function desksOf(layout: OfficeLayout): number {
      return [...layout.seats.values()].filter(
        (seat) => seat.kind === "desk" || seat.kind === "console",
      ).length;
    }
    function opened(count: number): OfficeLayout {
      return view.plan(planInputFor({ ...epicOf(count), overrides: {} }));
    }

    it.each([1, 8, 40, 225])(
      "has moved nothing and is as large as measured when opened at once with %i",
      (count) => {
        const input = planInputFor({ ...epicOf(count), overrides: {} });

        const layout = view.plan(input);

        expect(layout.shiftFromPrevious).toBeNull();
        const { width, height } = view.painter.projector(layout).bounds;
        expect(view.measure(input)).toEqual({ width, height });
      },
    );

    it("grows one by one, with at least the desks of an office opened at that size and every seat it had", () => {
      const scene = new OfficeScene(view, null);
      let seatIds: ReadonlyArray<string> = [];
      for (let count = 1; count <= 45; count += 1) {
        const epic = epicOf(count);
        const partition = shownOfficePopulation({
          agents: epic.agents,
          namedAgentIds: busyAgentIds(epic.statusById),
        });
        scene.sync(sceneInputFor({ ...epic, partition }));
        const layout = scene.layout();
        if (layout === null) throw new Error("expected a layout");

        expect(desksOf(layout), `desks at ${count}`).toBeGreaterThanOrEqual(
          desksOf(opened(count)),
        );
        expect(
          seatIds.filter((seatId) => !layout.seats.has(seatId)),
          `seats gone at ${count}`,
        ).toEqual([]);
        seatIds = [...layout.seats.keys()];
      }
    });
  },
);
