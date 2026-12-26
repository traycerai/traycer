import type { AttemptPhase } from "./connector-attempt-status";

/** The list's two parts: the connectors there are, and those to add. */
export type ListPart = "yours" | "add";

/**
 * How an attempt stands. "adding" is a service that takes no browser trip,
 * "accounts" GitHub's list of the accounts to connect.
 */
export type ListAttempt = AttemptPhase | "adding" | "accounts";

/** What is in the list, whatever is searched for. */
export interface ListContents {
  /** False while the services are unread, so none can be offered. */
  readonly read: boolean;
  /** The connectors that have a row. */
  readonly rows: ReadonlySet<string>;
  readonly attempts: ReadonlyMap<string, ListAttempt>;
  /** How many connectors the page's own forms have saved. */
  readonly saved: number;
  /** How often GitHub has sent the person back, with whatever answer. */
  readonly returns: number;
}

/** Which part is open, and what that was decided from. */
export interface OpenPart {
  /** Null until the list is first read. */
  readonly part: ListPart | null;
  readonly contents: ListContents;
  /** Attempts that were ending when the person last pressed the switch. */
  readonly passedBy: ReadonlySet<string>;
  /**
   * A connector whose attempt ended before it began to wait, or once it was
   * added. It may have its row already, which only its next read can tell.
   */
  readonly unsettled: string | null;
}

export const UNREAD_LIST: OpenPart = {
  part: null,
  contents: {
    read: false,
    rows: new Set(),
    attempts: new Map(),
    saved: 0,
    returns: 0,
  },
  passedBy: new Set(),
  unsettled: null,
};

/** An attempt that ends from one of these left its connector unconnected. */
const GIVEN_UP: ReadonlySet<ListAttempt | undefined> = new Set<ListAttempt>([
  "failed",
  "cancelling",
  "opening",
  "adding",
  "accounts",
]);

/** These end without another press on the connector's own row. */
const ENDING: ReadonlySet<ListAttempt | undefined> = new Set<ListAttempt>([
  "cancelling",
  "adding",
]);

function sameContents(first: ListContents, second: ListContents): boolean {
  return (
    first.read === second.read &&
    first.saved === second.saved &&
    first.returns === second.returns &&
    first.rows.size === second.rows.size &&
    first.attempts.size === second.attempts.size &&
    [...first.rows].every((key) => second.rows.has(key)) &&
    [...first.attempts].every(([key, at]) => second.attempts.get(key) === at)
  );
}

/** Where an attempt that left `key` with no row puts the person. */
function afterGivingUp(
  key: string,
  before: ListContents,
  rows: ReadonlySet<string>,
  part: ListPart,
): Pick<OpenPart, "part" | "unsettled"> {
  const at = before.attempts.get(key);
  // Between two reads a service added without a sign-in has its row under its
  // server's key, before it has one under its own.
  const told =
    at === "adding" && [...rows].some((row) => !before.rows.has(row));
  return {
    part: told ? part : "add",
    unsettled: at === "opening" || at === "adding" ? key : null,
  };
}

/**
 * The part to show once the list holds `contents`: the open one, unless a
 * connector the person is busy with is in the other.
 */
export function followContents(
  open: OpenPart,
  contents: ListContents,
): OpenPart {
  const { contents: before, part, unsettled } = open;
  if (sameContents(before, contents)) return open;
  const { rows, attempts } = contents;
  const next = {
    ...open,
    contents,
    passedBy: new Set(
      [...open.passedBy].filter((key) => ENDING.has(attempts.get(key))),
    ),
  };
  if (part === null) {
    if (!contents.read) return next;
    return { ...next, part: rows.size > 0 ? "yours" : "add" };
  }
  const began = [...attempts.keys()].some((key) => !before.attempts.has(key));
  const settled = unsettled !== null && rows.has(unsettled);
  const returned = contents.returns > before.returns;
  if (began || settled || returned || contents.saved !== before.saved)
    return { ...next, part: "yours", unsettled: null };
  const ended = [...before.attempts.keys()].filter(
    (key) => !attempts.has(key) && !rows.has(key),
  );
  const givenUp = ended.find(
    (key) => GIVEN_UP.has(before.attempts.get(key)) && !open.passedBy.has(key),
  );
  if (givenUp !== undefined)
    return { ...next, ...afterGivingUp(givenUp, before, rows, part) };
  // An attempt that went through is read as a row only after it has ended.
  const lastRemoved =
    before.rows.size > 0 && rows.size === 0 && ended.length === 0;
  return lastRemoved ? { ...next, part: "add" } : next;
}

/** The person pressed the switch: nothing already ending takes them back. */
export function pressPart(open: OpenPart, part: ListPart): OpenPart {
  const { attempts } = open.contents;
  return {
    ...open,
    part,
    passedBy: new Set(
      [...attempts.keys()].filter((key) => ENDING.has(attempts.get(key))),
    ),
    unsettled: null,
  };
}
