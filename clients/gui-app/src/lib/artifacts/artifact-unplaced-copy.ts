/** Its parent is deleted, hidden, unreadable or itself has no place. */
const HIDDEN_PARENT_COPY = "Its parent is hidden";
/** A folder on its path is held for another artifact. */
const RESERVED_PREFIX_COPY = "Its folder is in use";
/** Its own fields name no location, or its parent is a file. */
const NO_PATH_COPY = "It has no location yet";
/** It shares a name with another and no shorter form of the name fits. */
const NO_SUFFIX_FITS_COPY = "Its name is too long to make unique";
/** Its parent chain loops. */
const PARENT_CYCLE_COPY = "Its folder path loops";
/** A reason this app does not know: plain "unplaced", no reason of its own. */
const UNPLACED_COPY = "This artifact can't be opened";

const COPY_BY_REASON: Readonly<Record<string, string>> = Object.freeze({
  "hidden-parent": HIDDEN_PARENT_COPY,
  "reserved-prefix": RESERVED_PREFIX_COPY,
  "no-path": NO_PATH_COPY,
  "no-suffix-fits": NO_SUFFIX_FITS_COPY,
  "parent-cycle": PARENT_CYCLE_COPY,
});

/** The location of a page artifact has not been reported yet. */
export const ARTIFACT_PLACEMENT_PENDING_COPY =
  "Its location isn't available yet";

/** What an artifact the host could not place says in place of its page. */
export function artifactUnplacedCopy(reason: string): string {
  return Object.hasOwn(COPY_BY_REASON, reason)
    ? COPY_BY_REASON[reason]
    : UNPLACED_COPY;
}
