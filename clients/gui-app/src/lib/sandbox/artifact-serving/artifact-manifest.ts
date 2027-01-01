import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import { isArtifactPath } from "./artifact-address";

export type ArtifactManifestEntry = Readonly<
  Pick<ArtifactObjectRef, "sha256" | "byteLength" | "mediaType"> & {
    // A chat stamp is a historical manifest snapshot and deliberately omits
    // mutable upload status. Absence means unknown from this source, never a state.
    status?: ArtifactObjectRef["status"];
  }
>;

export interface ArtifactManifest {
  /** Live publication can change without changing the mounted bytes. */
  readonly isPublished?: (path: string) => boolean;
  readonly files: Readonly<Record<string, ArtifactManifestEntry>>;
}

/**
 * The artifact's own pages: what a link inside it can open, and what a
 * comment can go on.
 */
export function artifactPagePaths(manifest: ArtifactManifest): string[] {
  return Object.keys(manifest.files).filter((path) => /\.html?$/i.test(path));
}

export function resolveManifestPath(
  manifest: ArtifactManifest,
  path: string,
): ArtifactManifestEntry | null {
  if (!isArtifactPath(path) || !Object.hasOwn(manifest.files, path))
    return null;
  return manifest.files[path];
}

/** Whether both name the same files with the same bytes, or neither is there. */
export function artifactManifestsEqual(
  left: ArtifactManifest | null,
  right: ArtifactManifest | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  const paths = Object.keys(left.files);
  if (paths.length !== Object.keys(right.files).length) return false;
  return paths.every((path) => {
    if (!Object.hasOwn(right.files, path)) return false;
    const a = left.files[path];
    const b = right.files[path];
    return (
      a.sha256 === b.sha256 &&
      a.byteLength === b.byteLength &&
      a.mediaType === b.mediaType
    );
  });
}
