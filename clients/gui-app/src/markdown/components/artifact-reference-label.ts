import { artifactEpicIdFromLinkPath } from "../links/artifact-link-path";

/**
 * What an artifact path's chip reads: the label its link was written with, or,
 * where that is the path itself, the artifact's folder or file name.
 */
export function artifactReferenceLabel(path: string, written: string): string {
  if (artifactEpicIdFromLinkPath(written) === null) return written;
  const segments = path.split(/[\\/]/u).filter(Boolean);
  const basename = segments.at(-1) ?? path;
  return /^index\.(?:md|html)$/iu.test(basename)
    ? (segments.at(-2) ?? basename)
    : basename;
}
