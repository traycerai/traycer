import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import {
  artifactLinkPathRootAgnostic,
  EPIC_ARTIFACT_INDEX_FILENAME,
} from "@traycer/protocol/common/artifact-path";
import { artifactTreePath } from "@/lib/artifacts/artifact-object-paths";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";

/**
 * Match an artifact link against the legacy task's retained projection.
 * A null result means there was no matching record in that projection.
 *
 * Offline, the deepest projected folder owns the link. Only HTML and canvas
 * bundles can answer for arbitrary descendants. An ambiguous path cannot
 * identify a tile, even when an enclosing bundle would otherwise match.
 */
export function projectedArtifactForLinkPath(
  artifacts: ArtifactsSlice,
  linkPath: string,
  epicId: string,
): ResolveArtifactByPathResult | null {
  const link = artifactLinkPathRootAgnostic(linkPath, epicId);
  if (link === null) return null;
  const path = link.segments.join("/");
  let owner: ArtifactProjection | null = null;
  let longest = 0;
  for (const id of artifacts.allIds) {
    const candidate = artifactTreePath(artifacts, id);
    if (candidate === null || candidate.length < longest) continue;
    const artifact = artifacts.byId[id];
    if (
      path !== candidate &&
      (artifact.layout === "file" || !path.startsWith(`${candidate}/`))
    )
      continue;
    owner = candidate.length === longest ? null : artifact;
    longest = candidate.length;
  }
  if (owner === null) return null;
  if (
    longest !== path.length &&
    owner.kind !== "html" &&
    owner.kind !== "canvas" &&
    path.slice(longest + 1) !== EPIC_ARTIFACT_INDEX_FILENAME
  )
    return null;
  return { artifactId: owner.id, kind: owner.kind };
}
