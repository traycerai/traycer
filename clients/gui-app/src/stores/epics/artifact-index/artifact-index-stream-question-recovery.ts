export const EPIC_INDEX_ANSWER_STALE_MS = 5_000;

/**
 * The cache entries whose one recovery ask has been sent. Kept beside the
 * entry rather than in its data: the recovery is a fetch of its own, sent
 * once the `loading` answer it follows is in the cache, so a recovery Query
 * cancels reverts to that answer, and this keeps it from being asked again.
 */
const RECOVERY_SENT = new WeakSet<object>();
const PATH_DISPATCHES_ADMITTED = new WeakSet<AbortSignal>();

export function isUnavailableAnswer(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    "kind" in data &&
    data.kind === "unavailable"
  );
}

/**
 * `unavailable` because the index was loading. The contract allows that the
 * lane already says it is confirmed when this arrives; a `notOpen` answer
 * waits for the lane to open and confirm.
 */
export function isLoadingAnswer(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    "kind" in data &&
    data.kind === "unavailable" &&
    "reason" in data &&
    data.reason === "loading"
  );
}

/** An `unavailable` answer stays until the next confirmation moves the key. */
export function answerStaleTime(query: {
  readonly state: { readonly data: unknown };
}): number {
  return isUnavailableAnswer(query.state.data)
    ? Infinity
    : EPIC_INDEX_ANSWER_STALE_MS;
}

/**
 * Whether a request may be sent for an entry whose cached answer is this:
 * any request while it is not `unavailable`, and for a `loading` answer its
 * one recovery ask.
 */
export interface EpicIndexQuestionEntry {
  readonly state: { readonly data: unknown };
}

export function epicIndexQuestionMayAsk(
  entry: EpicIndexQuestionEntry,
): boolean {
  const { data } = entry.state;
  if (!isUnavailableAnswer(data)) return true;
  return isLoadingAnswer(data) && !RECOVERY_SENT.has(entry);
}

/** Mounted and on-demand reads spend the same recovery for this cache entry. */
export function claimEpicIndexQuestionAsk(
  entry: EpicIndexQuestionEntry,
  interactive: boolean,
): boolean {
  const unavailable = isUnavailableAnswer(entry.state.data);
  if (!epicIndexQuestionMayAsk(entry) || (interactive && unavailable)) {
    return false;
  }
  if (unavailable) RECOVERY_SENT.add(entry);
  return true;
}

/** The coordinator and transport can check the same attempt more than once. */
export function claimEpicIndexResolvePathsDispatch(
  entry: EpicIndexQuestionEntry,
  dispatch: AbortSignal,
): boolean {
  if (PATH_DISPATCHES_ADMITTED.has(dispatch)) return true;
  if (!claimEpicIndexQuestionAsk(entry, false)) return false;
  PATH_DISPATCHES_ADMITTED.add(dispatch);
  return true;
}
