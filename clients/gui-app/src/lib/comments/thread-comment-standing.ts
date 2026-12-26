import {
  commentTargetStands,
  type CommentWriteTarget,
} from "@/hooks/comments/use-comment-target-stands";
import {
  commentOriginOf,
  commentOriginStands,
} from "@/lib/comments/comment-write-origin";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";

const pressedWithStanding = new WeakSet<CommentWriteTarget>();

/** A pressed write can outlast a hold if its target stood at the press. */
export function rememberThreadWriteStanding(target: CommentWriteTarget): void {
  const handle = getOpenEpicRegistry().peek(target.epicId);
  const session = getEpicSessionController().readArtifactIndexSession(
    target.epicId,
  );
  if (
    handle !== null &&
    commentTargetStands(handle, target) &&
    session?.pinAnswerConfirmed(target.artifactId) === true
  )
    pressedWithStanding.add(target);
}

/** Whether a thread write must wait for the index to answer on its own task. */
export function threadWriteHeld(target: CommentWriteTarget): boolean {
  if (!pressedWithStanding.has(target)) return false;
  const { epicId, artifactId } = target;
  const handle = getOpenEpicRegistry().peek(epicId);
  return (
    handle !== null &&
    commentOriginStands(commentOriginOf(target, handle)) &&
    getEpicSessionController()
      .readArtifactIndexSession(epicId)
      ?.pinAnswerConfirmed(artifactId) !== true
  );
}

// Dispatch can decline during a hold that ends before the mutation settles.
const heldAtDispatch = new WeakSet<CommentWriteTarget>();

export function markThreadWriteHeldAtDispatch(
  target: CommentWriteTarget,
): boolean {
  if (!threadWriteHeld(target)) return false;
  heldAtDispatch.add(target);
  return true;
}

export function threadWriteWasHeldAtDispatch(
  target: CommentWriteTarget,
): boolean {
  return heldAtDispatch.has(target);
}

export function consumeThreadWriteHold(target: CommentWriteTarget): boolean {
  return heldAtDispatch.delete(target);
}
