import type { ArtifactIndexSession } from "./artifact-index-session";
import { readArtifactPin, type ArtifactPinView } from "./artifact-index-pin";
import {
  currentIndexPinAnswer,
  indexPinOf,
  type ArtifactIndexState,
  type IndexPinContentWithRefs,
} from "./artifact-index-store";

type PinState = ArtifactPinView["state"];

/** An index read can still be catching up even after an ID was unrecognized. */
export function artifactIndexPinConfirmsAbsence(
  session: ArtifactIndexSession | null,
  state: PinState | undefined,
): boolean {
  return (
    state === "deleted" ||
    (state === "unknownId" && session?.pages === undefined)
  );
}

export function readIndexArtifactPresence(
  session: ArtifactIndexSession,
  artifactId: string,
): "live" | "deleted" | "unknown" | "pending" {
  if (session.pages !== undefined && !session.pinAnswerConfirmed(artifactId))
    return "pending";

  const { state } = readArtifactPin(session, artifactId, "row");
  if (state !== "unknownId") return state;
  return artifactIndexPinConfirmsAbsence(session, state)
    ? "unknown"
    : "pending";
}

/** References still drawable during an inconclusive pin answer. */
export function retainedIndexReferences(
  session: ArtifactIndexSession,
  artifactId: string,
  view: ArtifactPinView,
): IndexPinContentWithRefs | null {
  if (artifactIndexPinConfirmsAbsence(session, view.state)) return null;
  if (view.state === "unknownId")
    return (
      indexPinOf(session.store.getState(), artifactId)?.retainedContent ?? null
    );

  return view.state === "live" || view.state === "pending"
    ? view.retained
    : null;
}

/** An opaque identity used only to fence a reader to its attachment. */
export function artifactIndexReadAttachment(
  session: ArtifactIndexSession | null,
): object | null {
  return session?.pages?.store.getState().scope ?? null;
}

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

export function artifactIndexAttachmentSubscription(
  session: ArtifactIndexSession | null,
): (listener: () => void) => () => void {
  return session?.pages?.store.subscribe ?? NO_SUBSCRIPTION;
}

export function artifactIndexReadAttachmentCurrent(
  session: ArtifactIndexSession,
  identity: object | null,
): boolean {
  return (
    session.pages === undefined ||
    (identity !== null && artifactIndexReadAttachment(session) === identity)
  );
}

/** Keep a tab's preceding answer within the scope that gave it. */
export function artifactIndexRetentionKey(
  session: ArtifactIndexSession | null,
  authorityEpoch: string | null,
): string | null {
  const pages = session?.pages;
  if (pages === undefined) return authorityEpoch;
  const serial = pages.store.getState().scope?.serial;
  return serial === undefined ? null : String(serial);
}

function advanced(
  current: number | undefined,
  previous: number | undefined,
): boolean {
  return (
    current !== undefined && (previous === undefined || current > previous)
  );
}

/** A current live row can have returned after a deletion during this press. */
export function indexArtifactRestoredAfter(
  current: ArtifactIndexState,
  before: ArtifactIndexState,
  artifactId: string,
): boolean {
  const pin = indexPinOf(current, artifactId);
  if (currentIndexPinAnswer(current, pin)?.state !== "live") return false;
  const previous = indexPinOf(before, artifactId);
  return (
    advanced(pin?.lastDeletedAt, previous?.lastDeletedAt) ||
    advanced(pin?.lastDeletionPublication, previous?.lastDeletionPublication)
  );
}
