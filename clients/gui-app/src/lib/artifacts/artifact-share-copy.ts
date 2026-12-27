import { epicShareRefusalFromErrorCode } from "@traycer/protocol/host/epic/share-refusal";
import type { UpdateArtifactShareResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { shareRefusalMessage } from "@/lib/host-error-toast";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";

type ArtifactShareRefusal = Extract<
  UpdateArtifactShareResponse,
  { audience: "none" }
>["reason"];

/** Why a person has nothing to share, by the reason the server gives. */
export const ARTIFACT_SHARE_REFUSALS: Record<ArtifactShareRefusal, string> = {
  "not-owner": "Only this task's owner can share its artifacts.",
  "artifact-missing": "This artifact was deleted.",
  "kind-unsupported": "This kind of artifact can't be shared.",
  "team-task":
    "This task belongs to a team, so only its members can open the artifact.",
};

/** Why an artifact's sharing could not be read. */
export function artifactShareReadFailure(error: HostRpcError): string {
  const refusal = epicShareRefusalFromErrorCode(error.code);
  if (refusal !== null) return shareRefusalMessage(refusal);
  return lastingHostRefusal(error) === "access-refused"
    ? "You can't share this artifact."
    : "Couldn't load how this artifact is shared.";
}
