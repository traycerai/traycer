import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import { listeningWords } from "@/components/task-bots/bot-channels/listening/listening-words";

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
  provider: string,
): string {
  if (thread === null) return placeName(name, kind);
  return name === "" ? listeningWords(provider).unnamedThread : name;
}

/** What the service lists a place under, as a channel's team. */
export function placeGroup({
  thread,
  group,
}: ConnectorPlaceRow): string | null {
  return thread === null && group ? group : null;
}

/** A row's name with its group's before it, for where no heading has that. */
export function fullRowName(row: ConnectorPlaceRow, provider: string): string {
  const group = placeGroup(row);
  const name = rowName(row, provider);
  return group === null ? name : `${group} › ${name}`;
}

/** "Support › Exports", or the place alone while the thread's name is unknown. */
export function placeAndThread(
  place: string,
  thread: string,
  threadOf: string,
): string {
  return [place, thread].filter((part) => part !== "").join(` ${threadOf} `);
}

/** What a row is called with its place. Null unless it is a thread with a name of its own. */
export function namedThread(
  row: ConnectorPlaceRow,
  provider: string,
): string | null {
  const { threadOf } = listeningWords(provider);
  const inPlace = threadPlace(row);
  return inPlace === null || threadOf === null
    ? null
    : placeAndThread(inPlace, row.name, threadOf);
}

/** A row's own first line. */
export function rowTitle(row: ConnectorPlaceRow, provider: string): string {
  const named = namedThread(row, provider);
  if (named !== null) return named;
  const name = rowName(row, provider);
  if (row.name === "") return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  return row.thread === null || !listeningWords(provider).quotesThreads
    ? name
    : `“${name}”`;
}

/** The place a thread is in. Null on a place. */
export function threadPlace({
  inPlace,
  kind,
}: ConnectorPlaceRow): string | null {
  return inPlace === null ? null : placeName(inPlace, kind);
}
