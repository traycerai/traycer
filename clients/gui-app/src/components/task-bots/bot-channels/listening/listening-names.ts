import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import { postsIn24h } from "@/components/chat/external-sender-label";

const UNNAMED: Readonly<Record<ConnectorPlaceRow["kind"], string>> = {
  public: "a channel",
  private: "a private channel",
  group: "a group message",
  direct: "a direct message",
  team: "a team",
  issue: "an issue",
  project: "a project",
};

/**
 * What a sentence calls a place: its name, or its kind when the service gave
 * none. A null `kind` is one the caller was not told.
 */
export function placeName(
  name: string,
  kind: ConnectorPlaceRow["kind"] | null,
): string {
  return name === "" ? UNNAMED[kind ?? "public"] : name;
}

/** What a sentence calls a row, which is a place or a thread of one. */
export function rowName({ thread, name, kind }: ConnectorPlaceRow): string {
  if (thread === null) return placeName(name, kind);
  return name === "" ? "a thread" : name;
}

/** What the service lists a place under, as a channel's team. */
export function placeGroup({
  thread,
  group,
}: ConnectorPlaceRow): string | null {
  return thread === null && group ? group : null;
}

/** A row's name with its group's before it, for where no heading has that. */
export function fullRowName(row: ConnectorPlaceRow): string {
  const group = placeGroup(row);
  return group === null ? rowName(row) : `${group} › ${rowName(row)}`;
}

/** A row's own first line. */
export function rowTitle(row: ConnectorPlaceRow): string {
  const name = rowName(row);
  if (row.name === "") return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  return row.thread === null ? name : `“${name}”`;
}

/** The place a thread is in. Null on a place. */
export function threadPlace({
  inPlace,
  kind,
}: ConnectorPlaceRow): string | null {
  return inPlace === null ? null : placeName(inPlace, kind);
}

/** What `row` shows after its receiver: what came in, or where a thread is. */
function besideReceiver(row: ConnectorPlaceRow): string | null {
  const { posts } = row;
  const inPlace = threadPlace(row);
  if (inPlace !== null) return `in ${inPlace}`;
  return posts === null ? null : postsIn24h(posts);
}

/** What a row is called, which each service words for itself. */
export interface ListeningWords {
  readonly title: (row: ConnectorPlaceRow) => string;
  /** The receiver that is a thread of the bot's. */
  readonly thread: string;
  /** What shows after the receiver. */
  readonly beside: (row: ConnectorPlaceRow) => string | null;
}

export const LISTENING_WORDS: ListeningWords = {
  title: rowTitle,
  thread: "A Traycer thread",
  beside: besideReceiver,
};
