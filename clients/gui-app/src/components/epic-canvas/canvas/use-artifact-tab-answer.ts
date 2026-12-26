import { useState } from "react";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  projectionDisplaysArtifactRecords,
  projectionHasArtifactRecords,
} from "@/lib/registries/artifact-index-seam";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  useArtifactPinOn,
  type ArtifactPinView,
} from "@/stores/epics/artifact-index/use-artifact-pin";

/**
 * What the task can confirm about a tab's artifact. A pending record cannot
 * establish that a saved tab's artifact was removed.
 */
export type ArtifactTabAnswer = "present" | "pending" | "deleted" | "missing";

/** What keeps a tab's tile drawn whatever its pin says. */
export interface ArtifactTabProtection {
  /** This device deleted it, and closes the tab itself. */
  readonly isSelfDeleted: boolean;
  /** This device is creating it, and the index may not know it yet. */
  readonly isPendingCreate: boolean;
  /** Its body is held for this user across a change of session. */
  readonly bodyHeld: boolean;
  readonly projectedPresent: boolean;
}

/**
 * Use the pin for an indexed task or wait until an index or whole-list
 * projection can answer. A deletion marker ends a held body's protection.
 */
export function useArtifactTabAnswer(
  tab: Pick<EpicCanvasTileRef, "id" | "type">,
  protection: ArtifactTabProtection,
): ArtifactTabAnswer | null {
  const isArtifact = isEpicArtifactKind(tab.type);
  const active = useArtifactIndexSession();
  const display = useArtifactIndexDisplaySession();
  const view = useArtifactPinOn(display, isArtifact ? tab.id : null, "row");
  const projected = useMaybeEpicStore(
    projectionDisplaysArtifactRecords,
    projectionDisplaysArtifactRecords(null),
  );
  const shown = usePreviouslyShownArtifact(
    tab.id,
    isArtifact && (protection.projectedPresent || view?.state === "live"),
  );
  const whileLoading =
    shown || protection.isPendingCreate || protection.bodyHeld
      ? "present"
      : "pending";
  if (view === null) return isArtifact && !projected ? whileLoading : null;
  // The store keeps old answers for drawing even after they lose standing.
  const confirmed =
    active !== null &&
    (projectionHasArtifactRecords(null) || active.pinAnswerConfirmed(tab.id));
  if (!confirmed) return whileLoading;
  if (view.state === "pending") return projected ? "present" : whileLoading;
  return answeredArtifactTab(view, protection);
}

/** A warm tab keeps its tile across the handoff between record sources. */
function usePreviouslyShownArtifact(id: string, present: boolean): boolean {
  const [lastPresent, setLastPresent] = useState<string | null>(null);
  if (present && lastPresent !== id) setLastPresent(id);
  return present || lastPresent === id;
}

function answeredArtifactTab(
  view: Exclude<ArtifactPinView, { readonly state: "pending" }>,
  protection: ArtifactTabProtection,
): ArtifactTabAnswer {
  switch (view.state) {
    case "deleted":
      return protection.isSelfDeleted || protection.isPendingCreate
        ? "present"
        : "deleted";
    case "unknownId":
      return protection.isPendingCreate || protection.bodyHeld
        ? "present"
        : "missing";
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
  return answer === "deleted" || answer === "missing" ? answer : null;
}
