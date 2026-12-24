import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";

/**
 * What a tab's artifact is to its tile, from the artifact's pin: `present`
 * draws the tile, `deleted` says the artifact was deleted, `missing` says it
 * no longer exists.
 */
export type ArtifactTabAnswer = "present" | "deleted" | "missing";

/** What keeps a tab's tile drawn whatever its pin says. */
export interface ArtifactTabProtection {
  /** This device deleted it, and closes the tab itself. */
  readonly isSelfDeleted: boolean;
  /** This device is creating it, and the index may not know it yet. */
  readonly isPendingCreate: boolean;
  /** Its body is held for this user across a change of session. */
  readonly bodyHeld: boolean;
}

/**
 * An artifact tab's answer where the task is read through the index lane,
 * from the row pin the tab holds while it is shown; `null` where the task is
 * not, or for a tab that names no artifact, whose deletion the projection
 * still decides.
 *
 * A pin not answered yet draws the tile: waiting closes nothing. A deletion
 * marker ends a held body's protection, as a tombstone does; an artifact the
 * serving computer does not know keeps a held body's tile.
 */
export function useArtifactTabAnswer(
  tab: Pick<EpicCanvasTileRef, "id" | "type">,
  protection: ArtifactTabProtection,
): ArtifactTabAnswer | null {
  const view = useArtifactPin(
    isEpicArtifactKind(tab.type) ? tab.id : null,
    "row",
  );
  if (view === null) return null;
  switch (view.state) {
    case "deleted":
      return protection.isSelfDeleted || protection.isPendingCreate
        ? "present"
        : "deleted";
    case "unknownId":
      return protection.isPendingCreate || protection.bodyHeld
        ? "present"
        : "missing";
    case "pending":
    case "live":
      return "present";
  }
}

/**
 * Why a tab's tile says its record is gone, or `null` while it draws: an
 * artifact tab's pin answer where it has one, else the projection's deletion.
 */
export function tabRemoval(
  answer: ArtifactTabAnswer | null,
  projectedDeleted: boolean,
): "deleted" | "missing" | null {
  if (answer === null) return projectedDeleted ? "deleted" : null;
  return answer === "present" ? null : answer;
}
