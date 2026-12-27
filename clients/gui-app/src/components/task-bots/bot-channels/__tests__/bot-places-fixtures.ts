/**
 * What a fake connector server holds for "Listening in <service>", and its
 * answers to `places.list` and `places.update`. The Channels and the Triggers
 * fakes both serve them.
 */
import type {
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  ConnectorPlaceRow,
  ConnectorPlacesResponse,
} from "@traycer/protocol/environment/connector-places";

export const PLACE_STAMP = "2026-12-20T09:00:00.000Z";
const PLACE_SAVED_AT = "2026-12-20T10:00:00.000Z";

/** A channel nobody set, that brought nothing: its name alone. */
export function placeRow(
  fields: Partial<ConnectorPlaceRow> &
    Pick<ConnectorPlaceRow, "place" | "name">,
): ConnectorPlaceRow {
  return {
    thread: null,
    kind: "public",
    inPlace: null,
    level: "mentions",
    receiverChatId: null,
    posts: null,
    setBy: null,
    updatedAt: PLACE_STAMP,
    ...fields,
  };
}

export function placesPage(
  fields: Partial<ConnectorPlacesResponse>,
): ConnectorPlacesResponse {
  return {
    places: [],
    threads: [],
    counts: { places: 0, threads: 0 },
    levels: {
      place: ["everything", "replies", "mentions"],
      thread: ["everything", "replies", "mentions"],
    },
    nextCursor: null,
    ...fields,
  };
}

export interface PlacesState {
  /** The "set" view. Null: a server without the list. */
  places: ConnectorPlacesResponse | null;
  /** The "all" view's pages by cursor; the first is "root". */
  allPlaces: Readonly<Record<string, ConnectorPlacesResponse>>;
  /** Holds the "all" view until it settles. */
  allPlacesGate: Promise<void> | null;
  /** Fails each places.list with this. */
  placesFailure: BotConnectorSettingsFailure | null;
  /** Holds each places.list until it settles. */
  placesGate: Promise<void> | null;
  /** Fails each places.update with this, storing nothing. */
  placeUpdateFailure: BotConnectorSettingsFailure | null;
  /** Holds each places.update until it settles. */
  placeUpdateGate: Promise<void> | null;
  /** Fails each places.pause with this, storing nothing. */
  placePauseFailure: BotConnectorSettingsFailure | null;
  /** Holds each places.pause until it settles. */
  placePauseGate: Promise<void> | null;
}

export const NO_PLACES: PlacesState = {
  places: null,
  allPlaces: {},
  allPlacesGate: null,
  placesFailure: null,
  placesGate: null,
  placeUpdateFailure: null,
  placeUpdateGate: null,
  placePauseFailure: null,
  placePauseGate: null,
};

export type PlacesRequest = Extract<
  BotConnectorSettingsRequest,
  { op: "places.list" | "places.update" | "places.pause" }
>;

export function isPlacesRequest(
  request: BotConnectorSettingsRequest,
): request is PlacesRequest {
  return (
    request.op === "places.list" ||
    request.op === "places.update" ||
    request.op === "places.pause"
  );
}

export function placesGateFor(
  state: PlacesState,
  request: PlacesRequest,
): Promise<void> | null {
  if (request.op === "places.update") return state.placeUpdateGate;
  if (request.op === "places.pause") return state.placePauseGate;
  return (
    state.placesGate ??
    (request.query.view === "all" ? state.allPlacesGate : null)
  );
}

export function answerPlaces(
  state: PlacesState,
  request: PlacesRequest,
): BotConnectorSettingsResult {
  if (request.op === "places.list") {
    if (state.placesFailure !== null) return state.placesFailure;
    const { view, cursor } = request.query;
    const page =
      view === "set" ? state.places : state.allPlaces[cursor ?? "root"];
    return { kind: "ok", answer: { op: request.op, page: page ?? null } };
  }
  if (request.op === "places.pause") {
    if (state.placePauseFailure !== null) return state.placePauseFailure;
    const paused = request.write.paused
      ? { at: "2026-12-20T10:00:00.000Z", byName: "Ana" }
      : null;
    const update = (page: ConnectorPlacesResponse): ConnectorPlacesResponse =>
      page.paused === undefined ? page : { ...page, paused };
    if (state.places !== null) state.places = update(state.places);
    state.allPlaces = Object.fromEntries(
      Object.entries(state.allPlaces).map(([cursor, page]) => [
        cursor,
        update(page),
      ]),
    );
    return { kind: "ok", answer: { op: "places.pause", paused } };
  }
  if (state.placeUpdateFailure !== null) return state.placeUpdateFailure;
  const { place, thread, level } = request.write;
  const pages = [
    ...(state.places === null ? [] : [state.places]),
    ...Object.values(state.allPlaces),
  ];
  const current = pages
    .flatMap((page) => [...page.places, ...page.threads])
    .find((row) => row.place === place && row.thread === thread);
  if (current === undefined) return { kind: "not_found" };
  const saved: ConnectorPlaceRow = {
    ...current,
    level,
    setBy: { how: "set", name: "Ana" },
    updatedAt: PLACE_SAVED_AT,
  };
  const put = (page: ConnectorPlacesResponse): ConnectorPlacesResponse => ({
    ...page,
    places: page.places.map((row) => (row === current ? saved : row)),
    threads: page.threads.map((row) => (row === current ? saved : row)),
  });
  state.places = state.places === null ? null : put(state.places);
  state.allPlaces = Object.fromEntries(
    Object.entries(state.allPlaces).map(([cursor, page]) => [
      cursor,
      put(page),
    ]),
  );
  return { kind: "ok", answer: { op: request.op, place: saved } };
}
