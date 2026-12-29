import type {
  EpicIndexArtifact,
  EpicIndexLevelKey,
  EpicIndexLocatedAnswer,
  EpicIndexPinGrade,
  EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { StoreApi } from "zustand/vanilla";
import type { ArtifactIndexState } from "./artifact-index-store";
import type { ArtifactIndexMemory } from "./artifact-index-memory";
import type { ArtifactPageSession } from "./artifact-page-session";
import type { ArtifactPinView } from "./artifact-index-pin";

/** Offsets a reader draws in a level, end exclusive. */
export interface IndexLevelWindow {
  readonly start: number;
  readonly end: number;
}

/** A reader's hold on one level. */
export interface IndexLevelHold {
  readonly canonicalKey: string;
  /**
   * The offsets this reader draws, or `null` when it draws none of the
   * level's rows and needs only its total (an expanded level scrolled out of
   * view).
   */
  setWindow(window: IndexLevelWindow | null): void;
  /**
   * The offsets of the rows this reader places other levels under (an
   * expanded row whose level it splices in there). The store keeps those rows
   * while the level is held, though the lane need not cover them: losing one
   * would take its level out of the reader's layout. It keeps the rows alone,
   * not the pages around them, so a reader's expansions cost a row each,
   * unless a page is mostly anchors: evicting it would not make it smaller,
   * so it is kept whole.
   */
  setAnchors(offsets: readonly number[]): void;
  release(): void;
}

/** How {@link ArtifactIndexSession.awaitPinAnswer} ended. */
export type ArtifactPinOutcome =
  | Exclude<ArtifactPinView, { readonly state: "pending" }>
  | { readonly state: "cancelled" };

export type IndexLocateOutcome =
  | { readonly kind: "answer"; readonly answer: EpicIndexLocatedAnswer }
  | { readonly kind: "cancelled" };

export interface ArtifactIndexSession {
  /** A held task can draw cached rows, but their index proof is withdrawn. */
  setTaskSelectionHeld(held: boolean): void;
  readonly epicId: string;
  readonly pages?: ArtifactPageSession;
  readonly labels?: {
    read(artifactId: string): EpicIndexArtifact | null;
    title(artifactId: string): Pick<EpicIndexArtifact, "title" | "kind"> | null;
    hold(artifactId: string): () => void;
  };
  readonly store: StoreApi<ArtifactIndexState>;
  holdLevel(key: EpicIndexLevelKey): IndexLevelHold;
  /** An explicit action needs its requested window before viewport read-ahead. */
  holdLevelForRead?(key: EpicIndexLevelKey): IndexLevelHold;
  /** Pin `artifactId` at `grade` until the returned release runs. */
  acquirePin(artifactId: string, grade: EpicIndexPinGrade): () => void;
  /**
   * Observe denial of this pin's coverage, including while standing is held.
   * Observation takes no pin hold and ends at denial, close or an epoch change.
   */
  observePinCoverageLoss(
    artifactId: string,
    onUncovered: () => void,
  ): () => void;
  /**
   * Whether the answer `artifactId`'s pin holds arrived while the index was
   * confirmed, and the index has stayed confirmed since. A `standing` that
   * drops confirmation leaves answers in place, and the one that restores it
   * is not ordered before the answers of pins that moved meanwhile. A held
   * answer needs a fresh response after the index confirms again.
   */
  pinAnswerConfirmed(artifactId: string): boolean;
  /**
   * Asks the lane, on the next flush, to answer `artifactId`'s pin again at
   * the grade it holds on the wire then, as re-pinning a pinned id does.
   * Nothing for an id not on the wire.
   */
  reanswerPin(artifactId: string): void;
  /**
   * The first answer a holder at `grade` may act on, pinning `artifactId`
   * until it arrives: for an action on an artifact nothing on screen holds (a
   * click on a search hit, a chip, a reference). Ends only on that answer,
   * on `signal` aborting or on the session closing (`cancelled`); a pin that
   * is only unanswered keeps it waiting.
   */
  awaitPinAnswer(
    artifactId: string,
    grade: EpicIndexPinGrade,
    signal: AbortSignal | null,
  ): Promise<ArtifactPinOutcome>;
  /**
   * Where an artifact is under a sort. A newer `locate` with the same
   * `purpose` cancels the older one. A held session waits to send it.
   */
  locate(
    purpose: string,
    artifactId: string,
    sort: EpicIndexSort,
  ): Promise<IndexLocateOutcome>;
  /** Drops a locate the reader no longer wants, even if it has not been sent. */
  cancelLocate(purpose: string): void;
  /** Send the coverage gathered since the last flush now. */
  flush(): void;
  /**
   * What the store holds in memory, with the released answers kept to draw a
   * re-pinned id at once.
   */
  memory(): ArtifactIndexMemory;
  /**
   * Calls `listener` whenever {@link memory} may answer otherwise: the store
   * moved, or what the cache bound protects did.
   */
  subscribeMemory(listener: () => void): () => void;
  /**
   * Give back about `bytes` of cache for memory pressure, and say how much
   * went: the ranges no covered range and no reader's window overlaps, then
   * released answers. Covered and drawn rows and pins stay, and the lane is
   * asked for nothing.
   */
  shedCache(bytes: number): number;
  dispose(): void;
}
