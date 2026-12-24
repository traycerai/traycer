// The reasons an element edit is refused for, by what can be done about them.

/**
 * The refusals after which only a new pick helps: the page no longer has the
 * element, or may have an id for it that this app was not told.
 */
export const NEEDS_NEW_PICK: ReadonlySet<string> = new Set([
  "stale",
  "not-found",
  "not-unique",
  "ambiguous",
  "tag-mismatch",
  "superseded",
  "accepted-pending",
  "outcome-unknown",
]);

/** The refusals of an edit that can go through a moment later, as it is. */
export const PASSES_LATER: ReadonlySet<string> = new Set([
  "stale",
  "unavailable",
  "write-failed",
]);

/** The refusals of an edit that can be in the file all the same. */
export const MAY_BE_IN_FILE: ReadonlySet<string> = new Set([
  "outcome-unknown",
  "accepted-pending",
]);
