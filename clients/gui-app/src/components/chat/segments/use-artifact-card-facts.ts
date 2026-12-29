import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import {
  useArtifactById,
  useEpicDeletedArtifact,
  useEpicFileArtifactViewer,
} from "@/lib/epic-selectors";
import type { ArtifactFileViewer } from "@/lib/files/artifact-file-viewer";
import { wholeListArtifactAnswer } from "@/lib/registries/artifact-index-seam";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useDrawnIndexArtifact } from "@/stores/epics/artifact-index/use-drawn-index-artifact";
import {
  artifactPinView,
  useHeldIndexPin,
  usePinAnswerConfirmed,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  drawableIndexArtifact,
  indexArtifactStatus,
  liveIndexArtifact,
  pinnedFileViewer,
} from "@/stores/epics/artifact-index/pinned-artifact";

/** An artifact as a card draws it. */
export interface ArtifactCardArtifact {
  readonly id: string;
  readonly kind: EpicArtifactKind;
  readonly title: string;
  readonly status: number | null;
}

/** What a chat card or change row shows of the artifact it names. */
export interface ArtifactCardFacts {
  /**
   * The artifact as it is now, `null` unless it is live here: the only fact
   * that may open or drag it.
   */
  readonly live: ArtifactCardArtifact | null;
  /**
   * What the card draws: `live`, or while the artifact's pin waits for a new
   * answer, or the task's index is held, the last live one this device heard.
   */
  readonly shown: ArtifactCardArtifact | null;
  /**
   * Its deletion as recorded, for drawing: a held index keeps the last one it
   * confirmed. `null` unless it was deleted.
   */
  readonly tombstone: {
    readonly kind: EpicArtifactKind;
    readonly title: string;
    readonly status: number | null;
  } | null;
  /** The viewer a file opens in, for its glyph; `null` for another kind. */
  readonly fileViewer: ArtifactFileViewer | null;
  /**
   * Whether an artifact neither live nor deleted reads as deleted. A current whole
   * list holds every artifact, so there it does. Anywhere else such an
   * artifact is unanswered or unknown, and the card keeps its label.
   */
  readonly absenceIsDeletion: boolean;
}

function cardArtifact(
  artifact: EpicIndexArtifact | null,
): ArtifactCardArtifact | null {
  return artifact === null
    ? null
    : {
        id: artifact.id,
        kind: artifact.kind,
        title: artifact.title,
        status: indexArtifactStatus(artifact),
      };
}

/**
 * The artifact a card names in the open task: from its pin, held at the row
 * grade while the card is mounted, where the task is read through the index
 * lane; else from the task's projection, which holds every artifact and its
 * deletion. A held index still draws the card as last confirmed, live or
 * deleted, and opens nothing.
 */
export function useArtifactCardFacts(
  artifactId: string | null,
): ArtifactCardFacts {
  const active = useArtifactIndexSession();
  const display = useArtifactIndexDisplaySession();
  const pin = useHeldIndexPin(display, artifactId, "row");
  const confirmed = usePinAnswerConfirmed(active, artifactId);
  const legacyId = display === null ? artifactId : null;
  const projected = useArtifactById(legacyId);
  const projectedTombstone = useEpicDeletedArtifact(legacyId);
  const projectedViewer = useEpicFileArtifactViewer(legacyId);
  const wholeListSaysDeleted = useMaybeEpicStore(
    (state) =>
      legacyId !== null &&
      wholeListArtifactAnswer(state, legacyId) === "deleted",
    false,
  );
  const view = artifactPinView(pin, "row");
  const shown = useDrawnIndexArtifact(
    display === null ? null : drawableIndexArtifact(view),
  );
  if (display === null) {
    return {
      live: projected,
      shown: projected,
      tombstone: projectedTombstone,
      fileViewer: projectedViewer,
      absenceIsDeletion: wholeListSaysDeleted,
    };
  }
  // While the pin waits, the last answer this device heard draws it.
  const answer = view.state === "pending" ? view.previous : view;
  const marker = answer?.state === "deleted" ? answer.marker : null;
  return {
    live: confirmed ? cardArtifact(liveIndexArtifact(view)) : null,
    shown: cardArtifact(shown),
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
    absenceIsDeletion: answer?.state === "deleted",
  };
}
