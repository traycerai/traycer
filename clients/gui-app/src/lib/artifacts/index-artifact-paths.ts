import type { EpicIndexPinnedRow } from "@traycer/protocol/host/epic/index-subscribe";
import { artifactManifestPathSchema } from "@traycer/protocol/persistence/epic/artifacts";

/**
 * An artifact's own segment of a tree path: the last segment of its
 * `relativePath`, or its `folderName` where it has none. The plain folders
 * before that segment are spelled by the folder steps of a chain. For a
 * file-layout artifact it is its file's name.
 */
export function indexArtifactOwnSegment(artifact: {
  readonly relativePath: string | null;
  readonly folderName: string;
}): string {
  return artifact.relativePath === null
    ? artifact.folderName
    : artifact.relativePath.slice(artifact.relativePath.lastIndexOf("/") + 1);
}

/**
 * The folder a pinned Markdown artifact's relative links are read from, as
 * root-to-leaf names under the task's artifacts root: its own folder, or,
 * for a file-layout artifact, the folder its file sits in (`[]` at the
 * root). It is read off the artifact's tree path as `epic.index.resolvePaths`
 * spells one, from the one pin answer: each ancestor artifact's own segment
 * and each plain folder's name, outermost first, then the artifact's own
 * segment. `null` when that path is not one the index can name.
 */
export function indexArtifactLinkFolderChain(
  row: EpicIndexPinnedRow,
): readonly string[] | null {
  const segments = row.ancestors.map((step) =>
    step.step === "artifact" ? indexArtifactOwnSegment(step) : step.name,
  );
  segments.push(indexArtifactOwnSegment(row.artifact));
  if (!artifactManifestPathSchema.safeParse(segments.join("/")).success)
    return null;
  return row.artifact.layout === "file" ? segments.slice(0, -1) : segments;
}

/**
 * Where a pinned html artifact's head is mounted, and the head key of the
 * page it opens on: a folder-layout artifact's head is keyed under its own
 * folder and opens `index.html`; a file-layout artifact's is keyed under
 * the folder its file sits in (the root for a file at the root) and opens
 * its file. Mount folder and entry key together name the entry file's tree
 * path, each folder once. `null` when that path is not one the index can
 * name.
 */
export function indexArtifactSourcePaths(
  row: EpicIndexPinnedRow,
): { readonly treePath: string; readonly entryPath: string } | null {
  const folder = indexArtifactLinkFolderChain(row);
  if (folder === null) return null;
  return {
    treePath: folder.join("/"),
    entryPath:
      row.artifact.layout === "file"
        ? indexArtifactOwnSegment(row.artifact)
        : "index.html",
  };
}
