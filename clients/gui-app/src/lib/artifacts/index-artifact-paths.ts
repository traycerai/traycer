import type { EpicIndexPinnedRow } from "@traycer/protocol/host/epic/index-subscribe";
import { artifactManifestPathSchema } from "@traycer/protocol/persistence/epic/artifacts";

/**
 * The folder a pinned Markdown artifact's relative links are read from, as
 * root-to-leaf names under the task's artifacts root: its own folder, or,
 * for a file-layout artifact, the folder its file sits in (`[]` at the
 * root). It is read off the artifact's tree path as `epic.index.resolvePaths`
 * spells one: each ancestor artifact's folder name and each plain folder's
 * name, outermost first, then the artifact's own `relativePath` leaf, or its
 * `folderName` where it has none. `null` when that path is not one the index
 * can name.
 */
export function indexArtifactLinkFolderChain(
  row: EpicIndexPinnedRow,
): readonly string[] | null {
  const { artifact } = row;
  const segments = row.ancestors.map((step) =>
    step.step === "artifact" ? step.folderName : step.name,
  );
  segments.push(
    artifact.relativePath === null
      ? artifact.folderName
      : artifact.relativePath.slice(artifact.relativePath.lastIndexOf("/") + 1),
  );
  if (!artifactManifestPathSchema.safeParse(segments.join("/")).success)
    return null;
  return artifact.layout === "file" ? segments.slice(0, -1) : segments;
}
