import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import {
  artifactLinkPathRootAgnostic,
  deriveArtifactPathLayoutRootAgnostic,
} from "@traycer/protocol/common/artifact-path";
import { artifactTreePath } from "@/lib/artifacts/artifact-object-paths";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";

/**
 * Match an artifact link against the legacy task's retained projection.
 * A null result means there was no matching record in that projection.
 */
export function projectedArtifactForLinkPath(
  artifacts: ArtifactsSlice,
  linkPath: string,
  epicId: string,
): ResolveArtifactByPathResult | null {
  const layout = deriveArtifactPathLayoutRootAgnostic(linkPath, epicId);
  const segments =
    layout === null
      ? (artifactLinkPathRootAgnostic(linkPath, epicId)?.segments ?? null)
      : [...layout.parentSegments, layout.folderName];
  if (segments === null) return null;
  const chain = segments.join("/");
  for (const artifactId of artifacts.allIds) {
    if (artifactTreePath(artifacts, artifactId) === chain) {
      return { artifactId, kind: artifacts.byId[artifactId].kind };
    }
  }
  return null;
}
