import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import type { ListeningWords } from "./listening-words";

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
function rowName(
  { thread, name, kind }: ConnectorPlaceRow,
  words: ListeningWords,
): string {
  if (thread === null) return placeName(name, kind);
  return name === "" ? words.unnamedThread : name;
}

/** What the service lists a place under, as a channel's team. */
export function placeGroup({
  thread,
  group,
}: ConnectorPlaceRow): string | null {
  return thread === null && group ? group : null;
}

/** A row's name with its group's before it, for where no heading has that. */
export function fullRowName(
  row: ConnectorPlaceRow,
  words: ListeningWords,
): string {
  const group = placeGroup(row);
  const name = rowName(row, words);
  return group === null ? name : `${group} › ${name}`;
}

/** A row's own first line. */
export function rowTitle(
  row: ConnectorPlaceRow,
  words: ListeningWords,
): string {
  const name = rowName(row, words);
  if (row.name === "") return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  return row.thread === null || !words.quotesThreads ? name : `“${name}”`;
}

/** The place a thread is in. Null on a place. */
export function threadPlace({
  inPlace,
  kind,
}: ConnectorPlaceRow): string | null {
  return inPlace === null ? null : placeName(inPlace, kind);
}
