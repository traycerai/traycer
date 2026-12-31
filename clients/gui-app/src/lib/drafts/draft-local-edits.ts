import type { DraftTarget } from "@traycer/protocol/persistence/draft/schemas";
import type { WritePress } from "@/hooks/use-write-press";

type DraftLocalEditListener = (draftId: string) => void;
type DraftLocalDeleteListener = (
  draftId: string,
  press: WritePress | null,
  newChatEpicId: string | null,
) => void;
type DraftLocalFlushListener = (draftId: string) => void;
type DraftTargetsGoneListener = (gone: DraftTargetsGone) => void;

/** Questions that closed, or a chat or a task that was deleted. */
export interface DraftTargetsGone {
  /** Their computer, `null` when it is not known. */
  readonly hostId: string | null;
  /** `computer` is the one a draft is for, `null` when it is not known. */
  readonly includes: (target: DraftTarget, computer: string | null) => boolean;
  /**
   * True when `includes` names every target absent from one snapshot rather
   * than naming specific gone ids: checked only against drafts already held
   * or listed, never held across an in-flight cloud listing where a question
   * opened since the snapshot could arrive.
   */
  readonly listedOnly?: boolean | undefined;
}

type LandingPlacementHostReader = () => string | null;

let editListener: DraftLocalEditListener | null = null;
let placementHostReader: LandingPlacementHostReader | null = null;
let deleteListener: DraftLocalDeleteListener | null = null;
let flushListener: DraftLocalFlushListener | null = null;
let targetsGoneListener: DraftTargetsGoneListener | null = null;

export function setDraftLocalEditListener(
  next: DraftLocalEditListener | null,
): void {
  editListener = next;
}

export function setDraftLocalDeleteListener(
  next: DraftLocalDeleteListener | null,
): void {
  deleteListener = next;
}

export function setDraftLocalFlushListener(
  next: DraftLocalFlushListener | null,
): void {
  flushListener = next;
}

export function setDraftTargetsGoneListener(
  next: DraftTargetsGoneListener | null,
): void {
  targetsGoneListener = next;
}

/**
 * The coordinator's landing placement host, readable by the landing store
 * so a row can be judged against the host that would write it: an own row
 * adopted on a host the placement has auto-followed away from is handled
 * like a replica - its first edit forks it onto the placement host.
 */
export function setLandingPlacementHostReader(
  next: LandingPlacementHostReader | null,
): void {
  placementHostReader = next;
}

export function landingPlacementHostId(): string | null {
  return placementHostReader?.() ?? null;
}

export function notifyDraftLocalEdit(draftId: string): void {
  editListener?.(draftId);
}

export function notifyDraftLocalDelete(
  removed: string | { draftId: string; epicId: string },
  press: WritePress | null,
): void {
  if (typeof removed === "string") deleteListener?.(removed, press, null);
  else deleteListener?.(removed.draftId, press, removed.epicId);
}

/** Flush the pending upsert on draft close / reopen. */
export function notifyDraftLocalFlush(draftId: string): void {
  flushListener?.(draftId);
}

/**
 * For a positive answer only: the computer's own word that a question closed,
 * this person's delete, or a task's status. A chat that is merely missing may
 * be one that this person can no longer open, and the text is theirs.
 */
export function notifyDraftTargetsGone(gone: DraftTargetsGone): void {
  targetsGoneListener?.(gone);
}
