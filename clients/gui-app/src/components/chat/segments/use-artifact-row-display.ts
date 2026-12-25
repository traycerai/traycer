import { v4 as uuidv4 } from "uuid";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { CheckpointFileOperation } from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import type { ArtifactDragIdentity } from "@/components/epic-canvas/dnd/use-artifact-drag-source";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { EPIC_NODE_LABELS } from "@/lib/artifacts/node-display";
import { useOpenEpicId } from "@/lib/epic-selectors";
import { useArtifactCardFacts } from "./use-artifact-card-facts";
import type { ArtifactFileViewer } from "@/lib/files/artifact-file-viewer";
import { tileIntent } from "@/lib/canvas/tile-open/intent";

function nonEmpty(value: string | null | undefined): string | null {
  return value !== null && value !== undefined && value.length > 0
    ? value
    : null;
}

export interface ArtifactRowDisplay {
  readonly displayKind: EpicArtifactKind;
  /** The viewer a file artifact opens in, for its glyph; null otherwise. */
  readonly fileViewer: ArtifactFileViewer | null;
  readonly title: string;
  readonly isDeleted: boolean;
  readonly canOpen: boolean;
  /** What a click opens and a drag carries; `null` with nothing live behind the row. */
  readonly artifact: ArtifactDragIdentity | null;
  readonly openArtifact: () => void;
}

/**
 * Shared resolution for an artifact change row (per-turn group + accumulated
 * panel): live title/kind by id (`useArtifactCardFacts`), with the captured
 * tag as fallback, plus an opener that adds the artifact tile to the
 * canvas. Only an artifact live now is openable: not a deleted one, one whose
 * id has not resolved, or one drawn from the last answer while its pin waits.
 */
export function useArtifactRowDisplay(input: {
  readonly artifactId: string | null;
  readonly artifactKind: EpicArtifactKind | null;
  readonly fallbackTitle: string | null;
  readonly operation: CheckpointFileOperation;
}): ArtifactRowDisplay {
  const { live, shown, fileViewer } = useArtifactCardFacts(input.artifactId);
  const epicId = useOpenEpicId();
  const activeHostId = useTabHostId();
  const { openTile } = useEpicTileNavigation();

  const { displayKind, title, isDeleted } = rowDisplayFields(shown, input);
  const canOpen = live !== null && !isDeleted;

  const artifact: ArtifactDragIdentity | null =
    live === null || input.artifactId === null
      ? null
      : {
          id: input.artifactId,
          type: displayKind,
          name: title,
          hostId: activeHostId,
        };
  const openArtifact = (): void => {
    if (artifact === null) return;
    openTile(
      tileIntent(
        { ...artifact, instanceId: uuidv4() },
        { epicId },
        "explicit",
        "direct_ui",
      ),
      "user",
    );
  };

  return {
    displayKind,
    fileViewer,
    title,
    isDeleted,
    canOpen,
    artifact,
    openArtifact,
  };
}

/**
 * The same row with no open epic behind it (the layout editor's sample
 * workspace): the captured tag's kind and title, and nothing to open.
 */
export function sessionlessArtifactRowDisplay(input: {
  readonly artifactKind: EpicArtifactKind | null;
  readonly fallbackTitle: string | null;
  readonly operation: CheckpointFileOperation;
}): ArtifactRowDisplay {
  return {
    ...rowDisplayFields(null, input),
    canOpen: false,
    fileViewer: null,
    artifact: null,
    openArtifact: () => undefined,
  };
}

/** What a row shows of the artifact it names, `shown` as the task has it now. */
export function rowDisplayFields(
  shown: { readonly kind: EpicArtifactKind; readonly title: string } | null,
  input: {
    readonly artifactKind: EpicArtifactKind | null;
    readonly fallbackTitle: string | null;
    readonly operation: CheckpointFileOperation;
  },
): Pick<ArtifactRowDisplay, "displayKind" | "title" | "isDeleted"> {
  const displayKind: EpicArtifactKind =
    shown?.kind ?? input.artifactKind ?? "spec";
  const title =
    nonEmpty(shown?.title) ??
    nonEmpty(input.fallbackTitle) ??
    EPIC_NODE_LABELS[displayKind];
  return { displayKind, title, isDeleted: input.operation === "delete" };
}
