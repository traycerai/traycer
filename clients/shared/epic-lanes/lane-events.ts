/**
 * ## Why there is no plane-tagged union here
 *
 * Each subscription routes its own events. Only the shared legacy socket
 * needs an explicit plane tag.
 *
 * ## Lane ids, and why `lane` never reaches the wire
 *
 * The wire method determines the cursor domain. The runtime stores several
 * cursors together, so the state adapter stamps lane on receipt and strips
 * it on resume. At 1.0 only the state lane has a positional cursor.
 */
import type { ArtifactPlacing } from "@traycer/protocol/host/epic/artifact-subscribe";
import type {
  LaneId,
  RecordReplicaEvent,
} from "@traycer-clients/shared/replica-runtime";
import type { EpicStateRow } from "./epic-state-rows";

/**
 * The records lane's id. The wire method name verbatim, including its major:
 * a client that ever spoke two majors of this method would be holding two
 * cursor domains, and the id is what keeps them apart in one structure.
 */
export const EPIC_STATE_LANE_ID: LaneId = "epic.state.subscribe@1";
export const EPIC_STATE_V2_LANE_ID: LaneId = "epic.state.subscribe@2";

/** The control lane's id. Cursor-less at `@1.0`; the id still addresses it. */
export const EPIC_STATUS_LANE_ID: LaneId = "epic.status.subscribe@1";

/**
 * A body lane's id - one per ATTACHED ARTIFACT, not one per method.
 *
 * `artifact.subscribe` is opened per open tile, so a single session holds as
 * many of these as it has tiles open, and a lane id shared across them would
 * make two bodies' events indistinguishable in a log or a replay capture.
 */
export function artifactLaneId(artifactId: string): LaneId {
  return `artifact.subscribe@1:${artifactId}`;
}

/**
 * The shared replica accepts revisioned rows for artifacts and tombstones,
 * threads, role claims and metadata. Its union also includes poll answers
 * from the epic.listCommentThreads unary, which the lane never emits.
 */
export type EpicStateLaneEvent = RecordReplicaEvent<EpicStateRow>;

/**
 * Keep send separate from decoding so read-only lanes need no send stub.
 * Their mutations use unaries with command ids. Before sending on a body
 * lane, the caller must queue unsent edits but may drop awareness.
 */
export type ArtifactLaneRequest =
  | {
      readonly kind: "apply-update";
      /**
       * The generation guard on the WRITE path. A host that has reseeded this
       * body drops an update naming the old guid rather than merging it, so a
       * stale replica cannot resurrect content the reseed replaced.
       */
      readonly docGuid: string;
      readonly update: Uint8Array;
      /** What `update` places again of earlier documents, or null. */
      readonly placed: ArtifactPlacing | null;
      readonly placingExpires?: number;
    }
  | { readonly kind: "awareness"; readonly frame: Uint8Array };
