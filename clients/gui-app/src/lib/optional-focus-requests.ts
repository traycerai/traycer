/**
 * Focus requests whose record may not exist: a terminal notification names
 * either a plain terminal, which has no record, or the chat a former terminal
 * agent became. Route sync waits for such a record only until the epic's chat
 * list has answered, then lands as if nothing had been asked for.
 *
 * A request may name the host the record must live on: a review decision's
 * terminal sender became a chat only if a chat of that id is bound to the
 * sender's host. A same-id record on another host does not answer it.
 *
 * One entry per such notification opened in this window, because going back in
 * history restores an earlier request and it is still optional. A reload
 * forgets them, and a restored request then waits like any other.
 */
interface OptionalFocusRequest {
  readonly epicId: string;
  readonly artifactId: string;
  readonly focusedAt: number | undefined;
}

/** A marked request: the host its record must live on, or `null` for any. */
export interface OptionalFocusMark {
  readonly boundHostId: string | null;
}

const optionalRequests = new Map<string, OptionalFocusMark>();

function requestKey(request: OptionalFocusRequest): string {
  return `${request.epicId}|${request.artifactId}|${request.focusedAt ?? ""}`;
}

export function markOptionalFocusRequest(
  request: OptionalFocusRequest,
  boundHostId: string | null,
): void {
  optionalRequests.set(requestKey(request), { boundHostId });
}

/** The request's mark, or `null` for a request never marked optional. */
export function readOptionalFocusRequest(
  request: OptionalFocusRequest,
): OptionalFocusMark | null {
  return optionalRequests.get(requestKey(request)) ?? null;
}
