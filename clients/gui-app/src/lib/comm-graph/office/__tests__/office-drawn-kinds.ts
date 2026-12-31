/**
 * EVERY KIND OF THING AN OFFICE DRAWS, and what holds it to the rules at the top
 * of `office-rules.test.ts`. Each kind has exactly one entry: a sprite or a sign
 * kind added without one does not compile.
 */
import type {
  OfficeBlockFill,
  OfficeSignKind,
  OfficeSpriteName,
  OfficeViewId,
} from "@/lib/comm-graph/office/office-types";

/**
 * What holds a kind of thing.
 *
 * - `equal`: it is what an office opened at the position draws.
 * - `monotone`: there is never less of it than a step before. Capacity is
 *   counted for each computer, whether or not it is drawn.
 * - a place rule: it goes with where people sit, which may depend on the way
 *   there. Each is a check in `office-drawn-checks.ts`. `counts` is worked out
 *   from the picture and the window alone, without an office to compare with.
 * - `moving`: drawn only while something moves, or by the canvas together with
 *   the sign it belongs to. In an office at rest it is a fault.
 */
export type OfficeDrawnRule = "equal" | "monotone" | OfficePlaceRule | "moving";

export type OfficePlaceRule =
  | "plates"
  | "counts"
  | "beds and chairs"
  | "counter"
  | "seats"
  | "rooms"
  | "names";

/** What is counted of an office besides what is painted. */
export type OfficeMeasure =
  | "size"
  | "computers"
  | "floors"
  | "desks there are"
  | "beds there are"
  | "chairs there are"
  | "cubbies there are";

export type OfficeDrawnKind =
  | OfficeSpriteName
  | OfficeMeasure
  | `sign ${OfficeSignKind}`
  | `block ${OfficeBlockFill}`
  | `quad ${OfficeBlockFill}`
  | "clickable people"
  | "pip"
  | "logo"
  | "empty desks"
  | "empty desks that say reserve"
  | "name tag"
  | "width of a name tag"
  | "way somebody faces"
  | "where the hover card says somebody is"
  | "lettering on the floor"
  | "name of a floor"
  | "beacon of a ward"
  | "people in a bed"
  | "people in a chair"
  | "people at the counter"
  | "hands of a clock"
  | "envelope in flight"
  | "vehicle";

export const OFFICE_DRAWN_KINDS: Readonly<
  Record<OfficeDrawnKind, OfficeDrawnRule>
> = {
  // Who is there, and what is said of them.
  "clickable people": "equal",
  pip: "equal",
  character: "equal",
  silhouette: "equal",
  "name tag": "equal",
  "lettering on the floor": "equal",
  "bubble-awaiting": "equal",
  "bubble-attention": "equal",
  "bubble-notice": "equal",
  "bubble-sleep": "equal",
  "sign hq-board": "equal",
  "sign room": "equal",
  "sign pod": "equal",
  // Desks that are drawn, and what stands on them.
  "empty desks": "equal",
  // Where there are any, one at least says so: `officeMiscounts` sees to it.
  "empty desks that say reserve": "equal",
  desk: "equal",
  "desk-front": "equal",
  "desk-iso": "equal",
  chair: "equal",
  console: "equal",
  cubby: "equal",
  "tier-step": "equal",
  nameplate: "equal",
  logo: "equal",
  lamp: "equal",
  "monitor-on": "equal",
  "monitor-on-b": "equal",
  "monitor-off": "equal",
  "monitor-small-on": "equal",
  "monitor-small-off": "equal",
  "monitor-wide-on": "equal",
  "monitor-wide-on-b": "equal",
  "monitor-wide-off": "equal",
  "monitor-crash": "equal",
  "envelope-stack-1": "equal",
  "envelope-stack-2": "equal",
  "envelope-stack-3": "equal",
  "dust-sheet": "equal",
  box: "equal",
  // City: a building is as tall as its agent's work.
  "block-left": "equal",
  "block-right": "equal",
  "block-top": "equal",
  "window-lit": "equal",
  "window-dark": "equal",
  spire: "equal",

  "sign plate": "plates",
  "sign board": "counts",
  "sign civic": "beds and chairs",
  "beacon of a ward": "beds and chairs",
  "bed-occupied": "beds and chairs",
  "people in a bed": "beds and chairs",
  "people in a chair": "beds and chairs",
  "people at the counter": "counter",
  "width of a name tag": "seats",
  "way somebody faces": "seats",
  "where the hover card says somebody is": "seats",
  "sign host": "names",
  "sign area": "names",
  "name of a floor": "names",
  // What goes with the rooms and pods.
  board: "rooms",
  partition: "rooms",
  "partition-h": "rooms",
  "floor-pod-a": "rooms",
  "floor-pod-b": "rooms",
  "floor-pod-warm-a": "rooms",
  "floor-pod-warm-b": "rooms",
  "block room": "rooms",
  "block pod": "rooms",
  "quad room": "rooms",
  "quad pod": "rooms",
  "quad building": "rooms",

  size: "monotone",
  computers: "monotone",
  floors: "monotone",
  "desks there are": "monotone",
  "beds there are": "monotone",
  "chairs there are": "monotone",
  "cubbies there are": "monotone",
  bed: "monotone",
  "bed-iso": "monotone",
  "medbay-bed": "monotone",
  "lounge-chair": "monotone",
  "lounge-chair-iso": "monotone",
  "gallery-seat": "monotone",
  // The building itself, and what stands in it.
  face: "monotone",
  slab: "monotone",
  skybridge: "monotone",
  "roof-edge": "monotone",
  "stairs-side": "monotone",
  stairs: "monotone",
  window: "monotone",
  clock: "monotone",
  "hands of a clock": "monotone",
  door: "monotone",
  "door-iso": "monotone",
  "warehouse-door-iso": "monotone",
  "records-door": "monotone",
  "floor-a": "monotone",
  "floor-b": "monotone",
  "floor-iso-a": "monotone",
  "floor-iso-b": "monotone",
  "floor-grass-a": "monotone",
  "floor-grass-b": "monotone",
  "floor-grass-iso-a": "monotone",
  "floor-grass-iso-b": "monotone",
  wall: "monotone",
  "wall-top": "monotone",
  "wall-iso-left": "monotone",
  "wall-iso-right": "monotone",
  "glass-partition": "monotone",
  "hospital-roof-cross": "monotone",
  "cross-sign": "monotone",
  "siren-light": "monotone",
  "bus-shelter": "monotone",
  reception: "monotone",
  podium: "monotone",
  "block building": "monotone",
  "block civic": "monotone",
  "block grass": "monotone",
  "block ground": "monotone",
  "block plaza": "monotone",
  "block storey": "monotone",
  "quad civic": "monotone",
  "quad grass": "monotone",
  "quad ground": "monotone",
  "quad plaza": "monotone",
  "quad storey": "monotone",
  arcade: "monotone",
  armchair: "monotone",
  bench: "monotone",
  bin: "monotone",
  bookcase: "monotone",
  "cafe-table": "monotone",
  "chess-table": "monotone",
  "coffee-machine": "monotone",
  dartboard: "monotone",
  foosball: "monotone",
  "low-table": "monotone",
  "menu-board": "monotone",
  "pingpong-table": "monotone",
  plant: "monotone",
  planter: "monotone",
  rug: "monotone",
  shelf: "monotone",
  "shelf-h": "monotone",
  "sleep-bag": "monotone",
  sofa: "monotone",
  treadmill: "monotone",
  tree: "monotone",
  tv: "monotone",
  vending: "monotone",
  "water-cooler": "monotone",
  whiteboard: "monotone",

  sign: "moving",
  "pod-plate": "moving",
  "siren-light-b": "moving",
  "bubble-hello": "moving",
  sparkle: "moving",
  envelope: "moving",
  "envelope in flight": "moving",
  "paper-ball": "moving",
  "watering-can": "moving",
  vehicle: "moving",
  ambulance: "moving",
  "ambulance-b": "moving",
  "ambulance-iso": "moving",
  "ambulance-iso-b": "moving",
  "police-car": "moving",
  "police-car-b": "moving",
  "police-car-iso": "moving",
  "police-car-iso-b": "moving",
  "fire-engine": "moving",
  "fire-engine-b": "moving",
  "fire-engine-iso": "moving",
  "fire-engine-iso-b": "moving",
};

/** The signs with a number on them, which `counts` holds as well. */
export const OFFICE_COUNTING_KINDS: ReadonlySet<OfficeDrawnKind> = new Set([
  "sign board",
  "sign plate",
  "sign hq-board",
]);

/**
 * What stands around the rooms. Floor and Campus lay the whole floor out anew
 * when somebody arrives, so there it goes with the rooms and only the size, the
 * beds and the chairs are held.
 */
const AROUND_THE_ROOMS: ReadonlySet<OfficeDrawnKind> = new Set([
  "desks there are",
  "stairs",
  "stairs-side",
  "floor-a",
  "floor-b",
  "floor-iso-a",
  "floor-iso-b",
  "floor-grass-a",
  "floor-grass-b",
  "floor-grass-iso-a",
  "floor-grass-iso-b",
  "wall",
  "wall-top",
  "wall-iso-left",
  "wall-iso-right",
  "window",
  "door",
  "door-iso",
  "clock",
  "hands of a clock",
  "bin",
  "plant",
  "planter",
  "shelf",
  "shelf-h",
  "low-table",
  "bench",
  "tree",
  "sofa",
  "armchair",
  "cafe-table",
  "vending",
  "coffee-machine",
  "water-cooler",
  "block building",
  "block civic",
  "block grass",
  "block ground",
  "block plaza",
  "block storey",
  "quad civic",
  "quad grass",
  "quad ground",
  "quad plaza",
  "quad storey",
]);

/** A pod in Mission control gives the floor under it another colour. */
const HALL_FLOOR: ReadonlySet<OfficeDrawnKind> = new Set([
  "floor-a",
  "floor-b",
]);

/** Floor and Campus seat everybody anew when somebody arrives. */
export function seatsEverybodyAnew(viewId: OfficeViewId): boolean {
  return viewId === "floor" || viewId === "campus";
}

export function officeDrawnRule(
  viewId: OfficeViewId,
  kind: OfficeDrawnKind,
): OfficeDrawnRule {
  if (seatsEverybodyAnew(viewId) && AROUND_THE_ROOMS.has(kind)) return "rooms";
  if (viewId === "mission-control" && HALL_FLOOR.has(kind)) return "rooms";
  return OFFICE_DRAWN_KINDS[kind];
}
