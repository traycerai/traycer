import { useEffect } from "react";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  readArtifactPin,
  useArtifactPinOn,
  type ArtifactPinView,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  epicIndexConfirmationOf,
  useEpicIndexConfirmation,
} from "./use-epic-index-question";

/** Hold the row to draw, and refresh its proof after the index stands again. */
export function useConfirmedArtifactRow(
  session: ArtifactIndexSession | null,
  artifactId: string | null,
): {
  readonly pin: ArtifactPinView | null;
  readonly confirmed: boolean;
} {
  const pin = useArtifactPinOn(session, artifactId, "row");
  const confirmation = useEpicIndexConfirmation(session);
  useEffect(() => {
    if (
      session === null ||
      artifactId === null ||
      confirmation === null ||
      epicIndexConfirmationOf(session) !== confirmation ||
      session.pinAnswerConfirmed(artifactId) ||
      readArtifactPin(session, artifactId, "row").state !== "live"
    ) {
      return;
    }
    session.reanswerPin(artifactId);
  }, [artifactId, confirmation, session]);

  return {
    pin,
    confirmed:
      session !== null &&
      artifactId !== null &&
      session.pinAnswerConfirmed(artifactId),
  };
}
