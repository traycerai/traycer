import { useLayoutEffect } from "react";
import { useIndexAuthorityEpoch } from "@/hooks/epic/use-drawn-index-answer";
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
import { useArtifactPinOn } from "@/stores/epics/artifact-index/use-artifact-pin";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  readDrawnTabPin,
  rememberDrawnTabPin,
  type AnsweredPinState,
} from "@/stores/epics/canvas/artifact-tab-pin-cache";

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
}

/**
 * Use the pin for an indexed task or wait until an index or whole-list
 * projection can answer. A deletion marker ends a held body's protection.
 */
export function useArtifactTabAnswer(
  tab: Pick<EpicCanvasTileRef, "id" | "instanceId" | "type">,
  protection: ArtifactTabProtection,
): ArtifactTabAnswer | null {
  const isArtifact = isEpicArtifactKind(tab.type);
  const { pin, hasSource, confirmed } = useArtifactTabPin(
    tab.instanceId,
    isArtifact ? tab.id : null,
  );
  const projected = useMaybeEpicStore(
    projectionDisplaysArtifactRecords,
    projectionDisplaysArtifactRecords(null),
  );
  const whileLoading =
    protection.isPendingCreate || protection.bodyHeld ? "present" : "pending";
  if (pin !== null) return answeredArtifactTab(pin, protection);
  if (!hasSource) return isArtifact && !projected ? whileLoading : null;
  return projected && confirmed ? "present" : whileLoading;
}

function useArtifactTabPin(
  instanceId: string,
  id: string | null,
): {
  readonly pin: AnsweredPinState | null;
  readonly hasSource: boolean;
  readonly confirmed: boolean;
} {
  const active = useArtifactIndexSession();
  const display = useArtifactIndexDisplaySession();
  const view = useArtifactPinOn(display, id, "row");
  const confirmed =
    id !== null &&
    active !== null &&
    active === display &&
    (projectionHasArtifactRecords(null) || active.pinAnswerConfirmed(id));
  const state = view?.state;
  const pin = useDrawnTabPin(
    display,
    instanceId,
    id,
    confirmed && state !== undefined && state !== "pending" ? state : null,
  );
  return { pin, hasSource: view !== null, confirmed };
}

/** Keeps the same tab's answer while its display session is held. */
function useDrawnTabPin(
  session: ArtifactIndexSession | null,
  instanceId: string,
  id: string | null,
  state: AnsweredPinState | null,
): AnsweredPinState | null {
  const epoch = useIndexAuthorityEpoch(session);
  useLayoutEffect(() => {
    if (session !== null && id !== null && state !== null) {
      rememberDrawnTabPin(instanceId, session, { epoch, id, state });
    }
  }, [session, instanceId, epoch, id, state]);

  if (session === null || id === null) return null;
  return state ?? readDrawnTabPin(instanceId, session, epoch, id);
}

function answeredArtifactTab(
  state: AnsweredPinState,
  protection: ArtifactTabProtection,
): ArtifactTabAnswer {
  switch (state) {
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
