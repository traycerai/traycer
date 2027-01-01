/**
 * Dismissal policy for the `@` mention menu. `allowSpaces: true` follows the
 * query through whole sentences, so without these rules the menu shadows the
 * user's prose long after the `@` stopped being a mention. Dismissal here
 * means the same thing Escape does: the suggestion closes for this `@`
 * occurrence and stays closed while the caret remains in its range.
 *
 * Keep single internal spaces and path punctuation searchable in multi-word
 * titles. Leading or double spaces dismiss, as do commas and semicolons outside
 * GitHub sections.
 */
export function isDismissedMentionQuery(
  query: string,
  /**
   * PR and issue titles often contain commas and semicolons. Space rules and
   * Escape still apply there.
   */
  inGithubSection: boolean,
): boolean {
  if (query.startsWith(" ") || query.includes("  ")) return true;
  if (inGithubSection) return false;
  return query.includes(",") || query.includes(";");
}

export interface MentionNoMatchCloseInput {
  /** Current mention flow step kind; only the root search list can dismiss. */
  readonly stepKind: "root" | "provider";
  /** Live picker query. */
  readonly query: string;
  /** The debounced query driving cloud `epic.mention*` requests. */
  readonly debouncedQuery: string;
  /**
   * Rows the client-side fuzzy pass actually matched, or null when the list
   * is not a ranked root search (empty query, provider step).
   */
  readonly matchedCount: number | null;
  readonly loading: boolean;
  readonly fetching: boolean;
  /**
   * True when any requested source's query is in error. A failed source
   * proves nothing empty — its rows were never seen — so an errored search
   * must not read as "settled with zero matches".
   */
  readonly sourcesErrored: boolean;
  /**
   * Keep root open for GitHub references the cache missed so the user can
   * resolve them in a PR or issue section.
   */
  readonly referenceQuery: boolean;
}

/**
 * Use the fuzzy count because the visible list can include unmatched source
 * rows. Wait through the 250ms cloud debounce and refetch because TanStack can
 * show placeholder rows from the previous query.
 */
export function shouldCloseMentionForNoMatches(
  input: MentionNoMatchCloseInput,
): boolean {
  if (input.stepKind !== "root") return false;
  if (input.query.trim().length === 0) return false;
  if (input.referenceQuery) return false;
  // Debounce still pending: the cloud requests for this query have not even
  // been issued, so their loading/fetching flags are meaningless for it.
  if (input.query !== input.debouncedQuery) return false;
  if (input.loading || input.fetching) return false;
  // A failed source leaves the search incomplete. Other dismissal rules still
  // apply.
  if (input.sourcesErrored) return false;
  return input.matchedCount === 0;
}
