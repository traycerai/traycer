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
 * A pinned artifact's tree path as `epic.index.resolvePaths` spells one,
 * from the one pin answer: each ancestor artifact's own segment and each
 * plain folder's name, outermost first, then the artifact's own segment.
 * `null` when that path is not one the index can name.
 */
function indexArtifactTreeSegments(
  row: EpicIndexPinnedRow,
): readonly string[] | null {
  const segments = row.ancestors.map((step) =>
    step.step === "artifact" ? indexArtifactOwnSegment(step) : step.name,
  );
  segments.push(indexArtifactOwnSegment(row.artifact));
  return artifactManifestPathSchema.safeParse(segments.join("/")).success
    ? segments
    : null;
}

/**
 * A pinned artifact's own tree path under the task's artifacts root, from
 * the one pin answer: where a canvas's head is mounted.
 */
export function indexArtifactTreePath(row: EpicIndexPinnedRow): string | null {
  return indexArtifactTreeSegments(row)?.join("/") ?? null;
}

/**
 * The folder a pinned Markdown artifact's relative links are read from, as
 * root-to-leaf names under the task's artifacts root: its own folder, or,
 * for a file-layout artifact, the folder its file sits in (`[]` at the
 * root). It is read off the artifact's tree path.
 */
export function indexArtifactLinkFolderChain(
  row: EpicIndexPinnedRow,
): readonly string[] | null {
  const segments = indexArtifactTreeSegments(row);
  if (segments === null) return null;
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

/** Where a saved page of a pinned html artifact mounts. */
export interface IndexPageMount {
  readonly treePath: string;
  readonly entryPath: string;
  /**
   * The artifact's own mount folder on the row, where its links check it
   * still is: a page keyed under an outer folder mounts there, but its
   * artifact stays where the index holds it. `null` for a page whose entry
   * no longer sits in the entry file's folder, whose relative links name
   * no place the artifact is.
   */
  readonly placedAt: string | null;
}

/**
 * The key of a saved page's entry in `files`: the innermost tail of the
 * entry file's path that `files` names, else a file-layout page's one file,
 * named as it was saved (a restore can give the artifact another name).
 */
function savedEntryKey(
  row: EpicIndexPinnedRow,
  files: Readonly<Record<string, unknown>>,
  file: readonly string[],
): string | null {
  for (let cut = file.length - 1; cut >= 0; cut -= 1) {
    const key = file.slice(cut).join("/");
    if (Object.hasOwn(files, key)) return key;
  }
  const keys = Object.keys(files);
  return row.artifact.layout === "file" && keys.length === 1 ? keys[0] : null;
}

/**
 * The folder a page's keys are relative to when they no longer meet the
 * entry file's folders (it moved since the page was saved): the nearest
 * artifact the row sits under, which a file-layout artifact's keys are
 * spelled from, or the root.
 */
function savedPageBase(row: EpicIndexPinnedRow): readonly string[] {
  const segments = indexArtifactTreeSegments(row) ?? [];
  const nearest = row.ancestors.findLastIndex(
    (step) => step.step === "artifact",
  );
  return segments.slice(0, nearest + 1);
}

/**
 * Where a page with `files` mounts on a pinned html artifact. A page saved
 * with its own entry key (a chosen version) opens that key; a page without
 * one (a chat turn's capture) opens the key {@link savedEntryKey} finds. The
 * page mounts under the folder from which its key's folders end where the
 * entry file's folders do, keeping a page keyed under an outer folder, or
 * saved under another file name, in the folder its links were written from;
 * else under {@link savedPageBase}. `null` for a path the index cannot name,
 * or a page whose entry `files` does not tell.
 */
export function indexArtifactMountFor(
  row: EpicIndexPinnedRow,
  files: Readonly<Record<string, unknown>>,
  entryPath: string | null,
): IndexPageMount | null {
  const paths = indexArtifactSourcePaths(row);
  if (paths === null) return null;
  const folder = paths.treePath === "" ? [] : paths.treePath.split("/");
  const file = [...folder, ...paths.entryPath.split("/")];
  const entry = entryPath ?? savedEntryKey(row, files, file);
  if (entry === null) return null;
  const entryFolders = entry.split("/").slice(0, -1);
  const fileFolders = file.slice(0, -1);
  const cut = fileFolders.length - entryFolders.length;
  const meets =
    cut >= 0 &&
    entryFolders.every((name, at) => fileFolders[cut + at] === name);
  const base = meets ? fileFolders.slice(0, cut) : savedPageBase(row);
  return {
    treePath: base.join("/"),
    entryPath: entry,
    placedAt: meets ? paths.treePath : null,
  };
}
