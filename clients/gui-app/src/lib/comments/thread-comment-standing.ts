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
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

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

/** Whether a pressed thread write must wait for the index to stand again. */
export function threadWriteHeld(target: CommentWriteTarget): boolean {
  if (!pressedWithStanding.has(target)) return false;
  const { epicId } = target;
  const handle = getOpenEpicRegistry().peek(epicId);
  return (
    handle !== null &&
    commentOriginStands(commentOriginOf(target, handle)) &&
    getEpicSessionController().readArtifactIndexSession(epicId) === null
  );
}

/** A pressed write can leave on standing alone unless a current pin refuses it. */
export function threadWriteTargetStands(
  handle: OpenEpicStoreHandle | null,
  target: CommentWriteTarget,
): boolean {
  if (pressedWithStanding.has(target)) {
    const session = getEpicSessionController().readArtifactIndexSession(
      target.epicId,
    );
    if (session !== null && !session.pinAnswerConfirmed(target.artifactId))
      return true;
  }
  return commentTargetStands(handle, target);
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
