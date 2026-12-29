/**
 * What an office draws, listed by kind. `office-drawn-kinds.ts` has the kinds and
 * what holds each, and `office-drawn-checks.ts` holds an office to it.
 */
import {
  layoutOf,
  sceneDrawing,
  wholeOf,
} from "@/lib/comm-graph/office/__tests__/office-scene-fixtures";
import type {
  OfficeDrawnKind,
  OfficeMeasure,
} from "@/lib/comm-graph/office/__tests__/office-drawn-kinds";
import {
  drawFloorSigns,
  drawSignLabels,
} from "@/components/epic-canvas/comm-graph/office/office-lettering";
import {
  createLabelSpace,
  OFFICE_LABEL_FONT_PX,
} from "@/components/epic-canvas/comm-graph/office/office-label-space";
import { officeLodForZoom } from "@/lib/comm-graph/office/office-lod";
import { officePalette } from "@/lib/comm-graph/office/office-pixel-art";
import type { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import {
  OFFICE_SIGN_FONT_PX,
  OFFICE_SIGN_LETTER_SPACING_EM,
  OFFICE_SIGN_PADDING_X,
  officeFloorSignsToDraw,
  officeSignsToDraw,
  type OfficeFloorSignToDraw,
  type OfficeSignToDraw,
} from "@/lib/comm-graph/office/office-signs";
import type {
  OfficeDrawable,
  OfficeFrame,
  OfficeLayout,
  OfficeLod,
  OfficeSceneInput,
  OfficeSeatKind,
  OfficeViewId,
  OfficeWorldDrawable,
} from "@/lib/comm-graph/office/office-types";
import {
  OFFICE_VIEWS,
  type OfficePlanInput,
} from "@/lib/comm-graph/office/views/office-view";

/** An office as it stands after a sync, or some time later. */
export interface DrawnOffice {
  readonly viewId: OfficeViewId;
  readonly scene: OfficeScene;
  readonly input: OfficeSceneInput;
  readonly layout: OfficeLayout;
  /** Who is drawn at each seat, `null` at an empty one. */
  readonly seated: ReadonlyMap<string, string | null>;
  /** The empty desks that say so. */
  readonly reserved: ReadonlySet<string>;
  /** What the last plan was made from. */
  readonly planned: OfficePlanInput;
  /** The same office this much later, with no sync in between. */
  readonly after: (elapsedMs: number) => DrawnOffice;
}

const LODS: ReadonlyArray<OfficeLod> = [0, 1, 2];

/** The advance of the plate's face, its tracking included. */
const CHAR_PX = OFFICE_SIGN_FONT_PX * (0.6 + OFFICE_SIGN_LETTER_SPACING_EM);
/** The advance of the face that a storey's name is in. */
const LABEL_CHAR_PX = OFFICE_LABEL_FONT_PX * 0.6;
/** As wide as the canvas measures a plate of this text, its padding included. */
export function plateWidthPx(text: string): number {
  return text.length * CHAR_PX + OFFICE_SIGN_PADDING_X * 2;
}

/** Where a one-tile board and a two-tile desk each have room for one more. */
const WIDTH_BOUNDARIES: ReadonlyArray<number> = [1, 2, 3, 4, 5].flatMap(
  (characters) => {
    const px = plateWidthPx("0".repeat(characters));
    return [px / 16, px / 32].flatMap((zoom) => [zoom - 0.01, zoom]);
  },
);
/** From the lowest zoom with any lettering to the closest. */
export const LETTERED_ZOOMS: ReadonlyArray<number> = [
  0.7,
  1,
  1.6,
  2.5,
  4,
  8,
  ...WIDTH_BOUNDARIES.filter((zoom) => zoom > 0.7),
].sort((one, other) => one - other);

export const HOST_NAMES: ReadonlyMap<string, string> = new Map([
  ["h", "Host"],
  ["h1", "Host one"],
  ["h2", "Host two"],
]);

/** Opens an office of `viewId`; each call syncs it once more. */
export function openOffice(
  viewId: OfficeViewId,
): (input: OfficeSceneInput) => DrawnOffice {
  const view = OFFICE_VIEWS[viewId];
  const plans: OfficePlanInput[] = [];
  const { scene, states } = sceneDrawing({
    ...view,
    plan: (input) => {
      plans.push(input);
      return view.plan(input);
    },
  });
  const standing = (input: OfficeSceneInput): DrawnOffice => {
    const planned = plans[plans.length - 1];
    plans.length = 0;
    plans.push(planned);
    const drawn = [...states()];
    return {
      viewId,
      scene,
      input,
      layout: layoutOf(scene),
      seated: new Map(drawn.map(([seatId, { agentId }]) => [seatId, agentId])),
      reserved: new Set(
        drawn.flatMap(([seatId, state]) =>
          state.saysReserve === true ? [seatId] : [],
        ),
      ),
      planned,
      after: (elapsedMs) => {
        scene.tick(elapsedMs);
        return standing(input);
      },
    };
  };
  return (input) => {
    scene.sync(input);
    return standing(input);
  };
}

/** Reads each thing of an office once: it stands still until its next sync. */
function readOnce<Key, Value>(
  read: (office: DrawnOffice, key: Key) => Value,
): (office: DrawnOffice, key: Key) => Value {
  const known = new WeakMap<DrawnOffice, Map<Key, Value>>();
  return (office, key) => {
    const values = known.get(office) ?? new Map<Key, Value>();
    known.set(office, values);
    const value = values.get(key) ?? read(office, key);
    values.set(key, value);
    return value;
  };
}

/** The whole office as it is drawn in one band. */
export const frameOf = readOnce(({ scene }, lod: OfficeLod): OfficeFrame => {
  const frame = scene.frame(lod, wholeOf(scene));
  return {
    ...frame,
    props: [...frame.props],
    actors: [...frame.actors],
    overlay: [...frame.overlay],
    hitRegions: [...frame.hitRegions],
  };
});

export interface OfficeLetters {
  readonly signs: ReadonlyArray<OfficeSignToDraw>;
  readonly floors: ReadonlyArray<OfficeFloorSignToDraw>;
}

export const lettersAt = readOnce((office, zoom: number): OfficeLetters => {
  const { input, layout, scene, viewId } = office;
  const projector = OFFICE_VIEWS[viewId].painter.projector(layout);
  const lod = officeLodForZoom(zoom);
  const shared = {
    floors: layout.floors,
    hostNameById: HOST_NAMES,
    projector,
    lod,
  };
  return {
    signs: officeSignsToDraw({
      ...shared,
      signs: layout.signs,
      visibleAgentIds: input.visibleAgentIds,
      statusById: input.statusById,
      nameById: new Map(input.agents.map((one) => [one.id, one.name])),
      civicTally: scene.civicTally(),
      zoom,
      clock: { nowMs: 0, reducedMotion: true },
      measure: plateWidthPx,
    }),
    floors: officeFloorSignsToDraw(shared),
  };
});

/** A canvas that notes each text it is given, and where, and paints nothing. */
function notingCanvas(note: (text: string, x: number, y: number) => void) {
  const blank = {} as CanvasRenderingContext2D;
  const face = { isBold: false };
  return new Proxy(blank, {
    get: (_target, key): unknown => {
      if (key === "measureText") {
        return (text: string) => ({
          width: text.length * (face.isBold ? CHAR_PX : LABEL_CHAR_PX),
        });
      }
      if (key === "fillText") return note;
      return () => undefined;
    },
    set: (_target, key, value): boolean => {
      if (key === "font") face.isBold = String(value).startsWith("bold");
      return true;
    },
  });
}

/** A text on the canvas: the middle of it, and the line its letters stand on. */
export interface WrittenText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

/**
 * What the canvas really letters of the signs, in a view from the office's own
 * corner: two that want the same pixels do not both get them. The names of the
 * floors come first and take theirs, and are no signs.
 */
export const signsWrittenAt = readOnce(
  (office, zoom: number): ReadonlyArray<WrittenText> => {
    const written: WrittenText[] = [];
    const { floors, signs } = lettersAt(office, zoom);
    const camera = { x: 0, y: 0, zoom };
    const space = createLabelSpace();
    const palette = officePalette("dark");
    drawFloorSigns({
      ctx: notingCanvas(() => undefined),
      camera,
      signs: floors,
      color: palette.text,
      backing: palette.background,
      space,
    });
    drawSignLabels({
      ctx: notingCanvas((text, x, y) => written.push({ text, x, y })),
      camera,
      signs,
      palette,
      lod: officeLodForZoom(zoom),
      theme: "dark",
      space,
    });
    return written;
  },
);

export type Tally = ReadonlyMap<string, number>;
export type OfficeDrawing = ReadonlyMap<OfficeDrawnKind, Tally>;

/** Collects what is drawn, each kind by what it says. */
class Listing {
  readonly kinds = new Map<OfficeDrawnKind, Map<string, number>>();

  add(kind: OfficeDrawnKind, said: unknown): void {
    this.addMany(kind, said, 1);
  }

  addMany(kind: OfficeDrawnKind, said: unknown, count: number): void {
    this.count(kind, JSON.stringify(said), count);
  }

  include(kinds: OfficeDrawing): void {
    for (const [kind, tally] of kinds) {
      for (const [key, count] of tally) this.count(kind, key, count);
    }
  }

  private count(kind: OfficeDrawnKind, key: string, count: number): void {
    const tally = this.kinds.get(kind) ?? new Map<string, number>();
    this.kinds.set(kind, tally);
    tally.set(key, (tally.get(key) ?? 0) + count);
  }
}

/** Notes one thing that is painted, by what it is and not where. */
function listDrawable(
  listing: Listing,
  lod: OfficeLod,
  drawable: OfficeDrawable,
  ownerAgentId: string | null,
): void {
  switch (drawable.kind) {
    case "sprite": {
      const { alpha, sprite } = drawable;
      // The way a body faces goes with its seat, and is noted for itself.
      listing.add(sprite.name, [
        lod,
        { ...sprite, facing: undefined },
        alpha ?? 1,
        ownerAgentId,
      ]);
      return;
    }
    case "label": {
      const { fitTiles, text, tone } = drawable;
      if (drawable.ownerAgentId === null) {
        listing.add("lettering on the floor", [lod, text, tone]);
        return;
      }
      listing.add("name tag", [lod, text, tone, drawable.ownerAgentId]);
      listing.add("width of a name tag", [drawable.ownerAgentId, fitTiles]);
      return;
    }
    case "block":
      listing.add(`block ${drawable.fill}`, [lod, drawable.alpha]);
      return;
    case "quad":
      listing.add(`quad ${drawable.fill}`, [lod, drawable.alpha]);
      return;
    case "pip":
      listing.add("pip", [drawable.agentId, drawable.status, drawable.glyph]);
      return;
    case "logo":
      listing.add("logo", [lod, drawable.harnessId, drawable.alpha]);
      return;
    case "clock":
      listing.add("hands of a clock", [lod]);
      return;
    case "envelope":
      listing.add("envelope in flight", [lod, drawable.edgeId]);
      return;
    case "vehicle":
      listing.add("vehicle", [lod, drawable.vehicleKind]);
      return;
  }
  // A kind of drawable that is not listed above does not compile here.
  drawable satisfies never;
}

type FramePainting = (
  frame: OfficeFrame,
) => ReadonlyArray<OfficeWorldDrawable | OfficeDrawable>;

const NOTHING_PAINTED: FramePainting = () => [];

/** What each part of a frame has to paint. One that is added needs an answer. */
const FRAME_PAINTINGS: Readonly<Record<keyof OfficeFrame, FramePainting>> = {
  floor: ({ floor }) => floor,
  // A view draws its props and actors either as two passes or as one stream.
  props: ({ props, world }) => (world === null ? props : []),
  actors: ({ actors, world }) => (world === null ? actors : []),
  world: ({ world }) => world ?? [],
  overlay: ({ overlay }) => overlay,
  // Listed by whom they are about: `officeDrawing`.
  hitRegions: NOTHING_PAINTED,
  awayAgentIds: NOTHING_PAINTED,
  // Beside an envelope in flight, which is a drawable.
  envelopeHitRegions: NOTHING_PAINTED,
  // The size is a measure, and the others are for the camera and the cache.
  size: NOTHING_PAINTED,
  focus: NOTHING_PAINTED,
  staticVersion: NOTHING_PAINTED,
};

function listFrame(listing: Listing, lod: OfficeLod, frame: OfficeFrame): void {
  for (const painting of Object.values(FRAME_PAINTINGS)) {
    for (const painted of painting(frame)) {
      if ("drawable" in painted) {
        listDrawable(listing, lod, painted.drawable, painted.ownerAgentId);
      } else {
        listDrawable(listing, lod, painted, null);
      }
    }
  }
}

function listLetters(listing: Listing, office: DrawnOffice): void {
  for (const zoom of LETTERED_ZOOMS) {
    const { floors, signs } = lettersAt(office, zoom);
    for (const { sign, sirenFrame, subtext, text } of signs) {
      listing.add(`sign ${sign.kind}`, [
        zoom,
        sign.hostId,
        text,
        subtext,
        sign.ownerAgentId,
      ]);
      if (sirenFrame !== null) listing.add("beacon of a ward", sirenFrame);
    }
    for (const { text } of floors) {
      listing.add("name of a floor", [zoom, text]);
    }
  }
}

/** All that is painted in one band, the lettering of the signs apart. */
export const paintedAt = readOnce((office, lod: OfficeLod): OfficeDrawing => {
  const listing = new Listing();
  listFrame(listing, lod, frameOf(office, lod));
  return listing.kinds;
});

type Place = "bed" | "chair" | "counter" | "desk";
const CIVIC_PLACES: Partial<Record<OfficeSeatKind, Place>> = {
  bed: "bed",
  lounge: "chair",
};

/** Where each person shown is, in an office where nobody is on their way. */
export function placesOf(office: DrawnOffice): ReadonlyMap<string, Place> {
  const { input, layout, seated } = office;
  const places = new Map<string, Place>();
  for (const agentId of input.visibleAgentIds) places.set(agentId, "desk");
  for (const agentId of frameOf(office, 2).awayAgentIds) {
    places.set(agentId, "counter");
  }
  for (const [seatId, agentId] of seated) {
    const kind = layout.seats.get(seatId)?.kind;
    const place = kind === undefined ? undefined : CIVIC_PLACES[kind];
    if (agentId !== null && place !== undefined) places.set(agentId, place);
  }
  return places;
}

const KIND_OF_PLACE: Readonly<Record<Exclude<Place, "desk">, OfficeDrawnKind>> =
  {
    bed: "people in a bed",
    chair: "people in a chair",
    counter: "people at the counter",
  };

/**
 * The desks that stand empty and the ones of them that say so, computer by
 * computer. Mission control is one hall, whatever computer a console is for.
 */
export function emptyDesksOf(office: DrawnOffice): OfficeDrawing {
  const { layout, reserved, seated, viewId } = office;
  const listing = new Listing();
  for (const [seatId, agentId] of seated) {
    const seat = layout.seats.get(seatId);
    const isDesk = seat?.kind === "desk" || seat?.kind === "console";
    if (agentId !== null || !isDesk) continue;
    const building = viewId === "mission-control" ? "the hall" : seat.hostId;
    listing.add("empty desks", building);
    if (reserved.has(seatId)) {
      listing.add("empty desks that say reserve", building);
    }
  }
  return listing.kinds;
}

/** Everything the office draws at every zoom, and what is said when pointed at. */
export function officeDrawing(office: DrawnOffice): OfficeDrawing {
  const { input, layout } = office;
  const listing = new Listing();
  for (const lod of LODS) {
    listing.include(paintedAt(office, lod));
    const { hitRegions } = frameOf(office, lod);
    const clickable = new Set(hitRegions.map((one) => one.agentId));
    for (const agentId of clickable) {
      listing.add("clickable people", [lod, agentId]);
    }
  }
  listLetters(listing, office);
  listing.include(emptyDesksOf(office));
  for (const [agentId, place] of placesOf(office)) {
    listing.add("way somebody faces", agentId);
    listing.add("where the hover card says somebody is", agentId);
    if (place !== "desk") listing.add(KIND_OF_PLACE[place], agentId);
  }
  listing.addMany("size", "tiles", layout.cols * layout.rows);
  for (const { hostId } of layout.floors) listing.add("floors", hostId);
  for (const hostId of peopledHosts(input)) listing.add("computers", hostId);
  for (const [measure, tally] of capacityOf(layout)) {
    for (const [host, count] of tally) listing.addMany(measure, host, count);
  }
  return listing.kinds;
}

export function peopledHosts(
  input: OfficeSceneInput,
): ReadonlySet<string | null> {
  return new Set(input.agents.map((one) => one.hostId));
}

const MEASURE_OF_SEAT: Readonly<Record<OfficeSeatKind, OfficeMeasure>> = {
  desk: "desks there are",
  console: "desks there are",
  bed: "beds there are",
  lounge: "chairs there are",
  cubby: "cubbies there are",
};

/**
 * How many of each seat each computer has, whether or not it is drawn. Mission
 * control is one hall for all of them: a console is for anybody, and says whose
 * computer whoever has it is on.
 */
export function capacityOf(
  layout: OfficeLayout,
): ReadonlyMap<OfficeMeasure, Tally> {
  const listing = new Listing();
  const measures = new Set(Object.values(MEASURE_OF_SEAT));
  for (const { floorIndex, kind } of layout.seats.values()) {
    listing.add(MEASURE_OF_SEAT[kind], layout.floors[floorIndex].hostId);
  }
  return new Map(
    [...measures].map((measure) => [
      measure,
      listing.kinds.get(measure) ?? new Map<string, number>(),
    ]),
  );
}
