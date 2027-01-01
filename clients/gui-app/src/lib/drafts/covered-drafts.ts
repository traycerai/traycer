import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import { queueEditDraftFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { appLogger, describeLogError } from "@/lib/logger";
import { landingDraftKey, recordMapStorageKey } from "@/lib/persist/keys";
import { currentDraftBlobOwnerId } from "./draft-blob-transport";

/**
 * What became of a start-page draft of this browser whose text the cloud's
 * covered. The cloud can answer first, with an older text, so the draft's
 * computer can hold one that nobody here has seen.
 *
 * - `covered`: the cloud's text is shown. Nothing done with it here ends the
 *   draft: an edit makes one that does not say it replaces this one.
 * - `left`: that was done. The draft is out of this browser until its computer
 *   answers, or the cloud has another text of it.
 * - `answered`: the computer's own version arrived. A tab that has not heard of
 *   it can still show the old text.
 *
 * Kept beside the drafts, so that every tab reads the same and an empty text
 * has one too. Never removed on its own: it goes with this person's drafts when
 * the browser's data is cleared, and holds only for the computer it names.
 * Without a note, or with one that cannot be read, a draft is treated as any
 * other.
 */
export type CoveredDraftState = "covered" | "left" | "answered";

interface CoveredDraftNote {
  readonly state: CoveredDraftState;
  /** The cloud's text that covers the draft, as a fingerprint. */
  readonly text: string;
  /** The same of all that text came with: another agent makes another head. */
  readonly head: string;
}

function noteKey(draftId: string): string | null {
  const owner = currentDraftBlobOwnerId();
  return owner === null
    ? null
    : recordMapStorageKey(`${landingDraftKey(owner)}:covered`, draftId);
}

/** The note of `draftId` of computer `hostId`; `null` for any other computer's. */
function readNote(
  draftId: string,
  hostId: string | null,
): CoveredDraftNote | null {
  const key = noteKey(draftId);
  if (key === null || hostId === null) return null;
  const [state, text, head, ...host] = (
    window.localStorage.getItem(key) ?? ""
  ).split(":");
  return (state === "covered" || state === "left" || state === "answered") &&
    host.join(":") === hostId
    ? { state, text, head }
    : null;
}

function writeNote(
  draftId: string,
  hostId: string,
  { state, text, head }: CoveredDraftNote,
): void {
  const key = noteKey(draftId);
  if (key === null) return;
  try {
    window.localStorage.setItem(key, `${state}:${text}:${head}:${hostId}`);
  } catch (error) {
    appLogger.warn("[landing-draft] a covered draft was not noted", {
      error: describeLogError(error),
    });
  }
}

type LandingDocument = Extract<DraftDocument, { kind: "landing" }>;

const fingerprint = (content: JsonContent): string =>
  queueEditDraftFingerprint(JSON.stringify(content));

const headFingerprint = ({ portable }: LandingDocument): string =>
  queueEditDraftFingerprint(
    JSON.stringify([
      portable.content,
      portable.runSettings,
      portable.composerMode,
    ]),
  );

export function coveredDraftState(
  draftId: string,
  hostId: string | null,
): CoveredDraftState | null {
  return readNote(draftId, hostId)?.state ?? null;
}

/** The cloud's `document` is shown in place of the draft's own text. */
export function noteDraftCovered(document: LandingDocument): void {
  writeNote(document.draftId, document.ownerHostId, {
    state: "covered",
    text: fingerprint(document.portable.content),
    head: headFingerprint(document),
  });
}

/** Moves the note of a covered draft on; does nothing for any other draft. */
export function moveCoveredDraft(
  draftId: string,
  hostId: string,
  state: "left" | "answered",
): void {
  const note = readNote(draftId, hostId);
  if (note !== null) writeNote(draftId, hostId, { ...note, state });
}

/** `document` is a draft that left this browser, as the cloud had it then. */
export function isLeftDraftCopy(document: DraftDocument): boolean {
  if (document.kind !== "landing") return false;
  const note = readNote(document.draftId, document.ownerHostId);
  return note?.state === "left" && note.head === headFingerprint(document);
}

/** `content` is only the cloud's text that covers the draft, or was that. */
export function isCoveringText(
  draftId: string,
  hostId: string | null,
  content: JsonContent,
): boolean {
  return readNote(draftId, hostId)?.text === fingerprint(content);
}

/** The cloud's text of the draft is not this browser's to save or delete. */
export function cloudTextIsLocked(
  draftId: string,
  hostId: string | null,
): boolean {
  const state = coveredDraftState(draftId, hostId);
  return state === "covered" || state === "left";
}
