import { isIndexedArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
import type { ArtifactRecordMode } from "./runtime/epic-runtime-projection";
import type {
  EpicIndexArtifact,
  EpicIndexPinnedRow,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { OpenEpicState } from "./store";
import type { ArtifactsSlice } from "./types";

/**
 * What a session says of one artifact's record: it holds it, of a kind
 * (`live`), holds its deletion (`deleted`), holds neither (`unknown`), or has
 * not said yet (`pending`). `pending` decides nothing: a check that needs the
 * record waits, and one that would revoke on it changes nothing.
 */
export type ArtifactRecord =
  | { readonly state: "live"; readonly kind: string }
  | { readonly state: "deleted" }
  | { readonly state: "unknown" }
  | { readonly state: "pending" };

/** A present answer for a creation, or null while the index has said nothing. */
export type ArtifactIdentityAnswer = EpicIndexArtifact | "refuted" | null;

export const PENDING_ARTIFACT_RECORD: ArtifactRecord = { state: "pending" };
const DELETED_RECORD: ArtifactRecord = { state: "deleted" };
const UNKNOWN_RECORD: ArtifactRecord = { state: "unknown" };

/** The negotiated task selection keeps artifact records outside the projection. */
export function taskArtifactModeUsesIndex(
  mode: ArtifactRecordMode | null | undefined,
): mode is ArtifactRecordMode & {
  readonly pair: "state2Index1" | "state2Read1";
} {
  return isIndexedArtifactPair(mode?.pair);
}

/**
 * The records of a handle whose server sends no artifact rows, read from its
 * index lane's row pins. Built per handle by the session controller.
 */
export interface ArtifactRecordPort {
  /**
   * The artifact's record from its row pin, or `null` where the handle's
   * server sends artifact rows and its projection holds the record.
   */
  readonly read: (artifactId: string) => ArtifactRecord | null;
  /**
   * The artifact's row as its pin answers it live now, `null` while it has
   * no live answer or the handle reads its projection.
   */
  readonly pinnedRow: (artifactId: string) => EpicIndexPinnedRow | null;
  /**
   * The artifact as a current range of a held level lists it, `null` where
   * none does or the handle reads its projection.
   */
  readonly listedArtifact: (artifactId: string) => EpicIndexArtifact | null;
  /** Unconfirmed copies still eligible to draw under this attachment. */
  readonly laggingCopies?: (
    artifactId: string,
  ) => readonly EpicIndexArtifact[] | null;
  /** Known artifact ancestry in the held index. */
  readonly knownParents?: () => ReadonlyMap<string, string | null>;
  /** Placement from the copies the display can still draw. */
  readonly drawableParents?: () => ReadonlyMap<string, string | null>;
  /** A cached folder row's count, or zero for proven absence at this cut. */
  readonly folderCountAt?: (
    parentId: string,
    path: string,
    publication: number,
  ) => number | null;
  /** A held pin row that can supply the drawing of a pending move. */
  readonly drawnPin?: (artifactId: string) => EpicIndexPinnedRow | null;
  /** The present pin, else a present level, compared with the pressed creation. */
  readonly identityAnswer: (
    artifactId: string,
    identity: LaneArtifactIdentity | null,
  ) => ArtifactIdentityAnswer;
  /**
   * Whether a current range of a held level lists the artifact `identity`
   * names, not another under its id, under this parent; `false` where the
   * handle reads its projection.
   */
  readonly listedUnder: (
    artifactId: string,
    parentId: string | null,
    identity: LaneArtifactIdentity,
  ) => boolean;
  /** The authority the handle's index lane answers for, `null` before it states one. */
  readonly authorityEpoch: () => string | null;
  /**
   * Whether the lane holds the task's index as confirmed now; `false` before
   * it opens, or where the handle reads its projection.
   */
  readonly indexConfirmed: () => boolean;
  /**
   * Whether the artifact's pin answer arrived under the index confirmation
   * that holds now (`ArtifactIndexSession.pinAnswerConfirmed`); `false` with
   * no answer, before the lane opens, or where the handle reads its
   * projection.
   */
  readonly answerConfirmed: (artifactId: string) => boolean;
  /**
   * Asks the lane once to answer the artifact's pin again when its answer is
   * a `deleted` or `unknownId` that came under no confirmation holding now,
   * and the index is confirmed now: an answer the lane will not send again on
   * its own. Nothing otherwise.
   */
  readonly refreshNegative: (artifactId: string) => void;
  /** Keeps the artifact's record answered until the release. */
  readonly hold: (artifactId: string) => () => void;
  /** Calls `listener` whenever any of the reads above may answer differently. */
  readonly subscribe: (listener: () => void) => () => void;
}

/** An artifact's record as a projection that holds every record says it. */
export function projectedArtifactRecord(
  state: Pick<OpenEpicState, "artifacts" | "deletedArtifacts">,
  artifactId: string,
): ArtifactRecord {
  if (Object.hasOwn(state.deletedArtifacts.byId, artifactId)) {
    return DELETED_RECORD;
  }
  if (Object.hasOwn(state.artifacts.byId, artifactId)) {
    return { state: "live", kind: state.artifacts.byId[artifactId].kind };
  }
  return UNKNOWN_RECORD;
}

export function sameArtifactRecord(
  a: ArtifactRecord,
  b: ArtifactRecord,
): boolean {
  if (a.state === "live" && b.state === "live") return a.kind === b.kind;
  return a.state === b.state;
}

/** Whether two records both stand live, of different kinds. */
export function liveKindsDiffer(a: ArtifactRecord, b: ArtifactRecord): boolean {
  return a.state === "live" && b.state === "live" && a.kind !== b.kind;
}

/**
 * `rootId` together with every live descendant artifact beneath it in `artifacts`.
 *
 * Used to mark the entire deleted subtree as self-deleted before dispatching
 * `epic.deleteArtifact` so nested open tabs do not trigger false removal notices.
 */
export function artifactSubtreeIds(
  artifacts: ArtifactsSlice | null | undefined,
  rootId: string,
): readonly string[] {
  if (artifacts === null || artifacts === undefined) return [rootId];
  const childrenByParent = new Map<string, string[]>();
  for (const id of artifacts.allIds) {
    if (!Object.hasOwn(artifacts.byId, id)) continue;
    const row = artifacts.byId[id];
    if (row.parentId === null) continue;
    const list = childrenByParent.get(row.parentId);
    if (list === undefined) {
      childrenByParent.set(row.parentId, [id]);
    } else {
      list.push(id);
    }
  }
  const visited = new Set<string>([rootId]);
  const ordered = [rootId];
  for (let index = 0; index < ordered.length; index += 1) {
    const children = childrenByParent.get(ordered[index]);
    if (children === undefined) continue;
    for (const childId of children) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      ordered.push(childId);
    }
  }
  return ordered;
}
