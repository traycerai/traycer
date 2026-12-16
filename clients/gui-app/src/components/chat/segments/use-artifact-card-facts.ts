import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import {
  useArtifactById,
  useEpicDeletedArtifact,
  useEpicFileArtifactViewer,
} from "@/lib/epic-selectors";
import type { ArtifactFileViewer } from "@/lib/files/artifact-file-viewer";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  artifactPinView,
  useHeldIndexPin,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  indexArtifactStatus,
  pinnedFileViewer,
} from "@/stores/epics/artifact-index/pinned-artifact";

/** What a chat card or change row shows of the artifact it names. */
export interface ArtifactCardFacts {
  /** The artifact as it is now, `null` when it is not live here. */
  readonly live: {
    readonly id: string;
    readonly kind: EpicArtifactKind;
    readonly title: string;
    readonly status: number | null;
  } | null;
  /** Its deletion as recorded, `null` unless it was deleted. */
  readonly tombstone: {
    readonly kind: EpicArtifactKind;
    readonly title: string;
    readonly status: number | null;
  } | null;
  /** The viewer a file opens in, for its glyph; `null` for another kind. */
  readonly fileViewer: ArtifactFileViewer | null;
  /**
   * Whether `live` and `tombstone` are an answer. `false` only while the
   * artifact's pin waits for its first answer, when neither says it is gone.
   */
  readonly answered: boolean;
}

/**
 * The artifact a card names in the open task: from its pin, held at the row
 * grade while the card is mounted, where the task is read through the index
 * lane; else from the task's projection, which holds every artifact and its
 * deletion. A pin answered `unknownId` reads as neither live nor deleted, so
 * the card falls back to the label it was captured with.
 */
export function useArtifactCardFacts(
  artifactId: string | null,
): ArtifactCardFacts {
  const indexSession = useArtifactIndexSession();
  const pin = useHeldIndexPin(indexSession, artifactId, "row");
  const legacyId = indexSession === null ? artifactId : null;
  const projected = useArtifactById(legacyId);
  const projectedTombstone = useEpicDeletedArtifact(legacyId);
  const projectedViewer = useEpicFileArtifactViewer(legacyId);
  if (indexSession === null) {
    return {
      live: projected,
      tombstone: projectedTombstone,
      fileViewer: projectedViewer,
      answered: true,
    };
  }
  // While the pin waits, the last answer this device heard draws it.
  const view = artifactPinView(pin, "row");
  const answer = view.state === "pending" ? view.previous : view;
  const artifact = answer?.state === "live" ? answer.row.artifact : null;
  const marker = answer?.state === "deleted" ? answer.marker : null;
  return {
    live:
      artifact === null
        ? null
        : {
            id: artifact.id,
            kind: artifact.kind,
            title: artifact.title,
            status: indexArtifactStatus(artifact),
          },
    tombstone:
      marker === null
        ? null
        : {
            kind: marker.kind,
            title: marker.title,
            status:
              marker.kind === "ticket" || marker.kind === "story"
                ? marker.status
                : null,
          },
    fileViewer: pinnedFileViewer(pin),
    answered: answer !== null,
  };
}
