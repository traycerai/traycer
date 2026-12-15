import type {
  LandingSendsRequest,
  LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";

/**
 * The isolated preload generates first-edit UUIDs. The page cannot supply
 * this extra IPC argument. Only main registers the ID as fresh/unpublished.
 * Keep the ID here through sendSync so a dropped reply still lets an
 * immediate Send name the very edit main may already have installed.
 */
export function callLandingSends(
  request: LandingSendsRequest,
  send: (allocationId: string | null) => unknown,
): LandingSendsResponse {
  const allocationId =
    request.kind === "author-composer-draft" && request.edit.draftId === null
      ? crypto.randomUUID()
      : null;
  let answer: unknown;
  try {
    answer = send(allocationId);
  } catch (error) {
    if (allocationId === null) throw error;
  }
  if (typeof answer === "object" && answer !== null && "kind" in answer)
    return answer as LandingSendsResponse;
  if (allocationId !== null)
    return {
      kind: "composer-draft-authored",
      draftId: allocationId,
      heldRevision: null,
      admittedId: null,
      maySchedule: null,
    };
  return { kind: "unavailable", reason: "main did not answer" };
}
