import type { ConnectorLine } from "@traycer/protocol/persistence/epic/outside-conversation";

/** Who gets what is written in a place now, on the call that set it. */
export type CourierPlace = Extract<ConnectorLine, { readonly kind: "place" }>;

const places = new WeakMap<object, CourierPlace>();

/** The place a projected segment draws as a line, or `null` for one that is no such line. */
export function courierPlaceOf(item: object): CourierPlace | null {
  return places.get(item) ?? null;
}

export function markCourierPlace<T extends object>(
  item: T,
  place: CourierPlace,
): T {
  places.set(item, place);
  return item;
}

/**
 * The place a call's line draws: one given to a worker or a thread. A place the
 * bot hears itself has no line; its own message says so.
 */
export function drawnPlaceLine(
  line: ConnectorLine | undefined,
): CourierPlace | null {
  return line?.kind === "place" && line.receiver !== null ? line : null;
}
