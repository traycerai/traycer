import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import type { LandingMirrorSave } from "@traycer-clients/shared/landing-draft-projection";

export function landingSaveScope(
  draftId: string,
  hostId: string,
  owner: string,
  { storeId, revision }: Pick<LandingMirrorSave, "storeId" | "revision">,
) {
  return canonicalJsonSha256([draftId, hostId, storeId, revision, owner]);
}
