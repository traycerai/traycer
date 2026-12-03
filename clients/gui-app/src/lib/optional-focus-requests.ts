/**
 * Focus requests whose record may not exist: a terminal notification names
 * either a plain terminal, which has no record, or the chat a former terminal
 * agent became. Route sync waits for such a record only until the epic's chat
 * list has answered, then lands as if nothing had been asked for.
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

const optionalRequestKeys = new Set<string>();

function requestKey(request: OptionalFocusRequest): string {
  return `${request.epicId}|${request.artifactId}|${request.focusedAt ?? ""}`;
}

export function markOptionalFocusRequest(request: OptionalFocusRequest): void {
  optionalRequestKeys.add(requestKey(request));
}

export function isOptionalFocusRequest(request: OptionalFocusRequest): boolean {
  return optionalRequestKeys.has(requestKey(request));
}
