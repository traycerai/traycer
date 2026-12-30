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
  "not-owner": "Only the task's owner can share it.",
  "artifact-missing": "This artifact was deleted.",
  "kind-unsupported": "This can't be shared.",
  "team-task": "Only this task's team can open it.",
};

/** Why an artifact's sharing could not be read. */
export function artifactShareReadFailure(error: HostRpcError): string {
  const refusal = epicShareRefusalFromErrorCode(error.code);
  if (refusal !== null) return shareRefusalMessage(refusal);
  return lastingHostRefusal(error) === "access-refused"
    ? "You can't share this."
    : "Couldn't load sharing.";
}
