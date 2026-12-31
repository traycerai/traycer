/**
 * Browser-safe authority for the on-disk artifact path shape
 * (`…/epics/<epicId>/artifacts/<chain>/index.md`). Pure string operations,
 * NO `node:path` / filesystem access, so the same scanner runs in the host
 * (Node), the RPC resolver, and the gui-app renderer (browser).
 *
 * The host checks its own root prefix for local paths, then shares
 * {@link artifactLayoutFromChain} with the root-agnostic link scanner.
 */

export const EPICS_DIRNAME = "epics";
export const EPIC_ARTIFACTS_DIRNAME = "artifacts";
export const EPIC_ARTIFACT_INDEX_FILENAME = "index.md";

/**
 * The two projection directories that live INSIDE an artifact folder, as
 * siblings of its `index.md`. Neither is a chain segment: both are written
 * (and regenerated) by file-sync from an authority elsewhere - `images/` from
 * the durable local attachment store, `.comments/` from the artifact room's
 * thread state. Both are exempt from the unmanaged-folder sweep. Share
 * these names with the writers so the sweep and ingest rules agree.
 * Only `.comments` and its filesystem aliases are reserved by the layout
 * parser. See {@link artifactLayoutFromChain}.
 */
export const EPIC_ARTIFACT_IMAGES_DIRNAME = "images";
export const EPIC_ARTIFACT_COMMENTS_DIRNAME = ".comments";

/**
 * The structural shape recovered from an artifact `index.md` path: the chain
 * folder that directly contains the `index.md` (`folderName`) plus the chain of
 * ancestor folders above it (`parentSegments`, empty for a top-level artifact),
 * and the `epicId` lifted from the `epics/<epicId>/artifacts` marker.
 */
export type ArtifactPathLayout = {
  epicId: string;
  folderName: string;
  parentSegments: string[];
};

/**
 * Split a path on BOTH separators (so a Windows-authored path resolves on a
 * POSIX viewer and vice-versa), drop empty segments, and normalize `.` / `..`
 * segments (CL-15): `.` is dropped and `..` pops the preceding segment. Without
 * this, a dot segment sitting between `epics/<epicId>` and `artifacts` would
 * break the marker match and a dot inside the chain would leak into the layout.
 */
function normalizeArtifactPathSegments(filePath: string): string[] {
  const raw = filePath.split(/[\\/]+/u).filter((s) => s.length > 0);
  const normalized: string[] = [];
  for (const segment of raw) {
    if (segment === ".") continue;
    if (segment === "..") {
      normalized.pop();
      continue;
    }
    normalized.push(segment);
  }
  return normalized;
}

/**
 * Case FOLD, not lowercase, for the reserved-name comparison below.
 *
 * On case-insensitive APFS, `.commentſ` addresses `.comments`. Long s
 * (U+017F) is already lowercase, so ASCII folding and `toLowerCase` alone
 * both miss it. JavaScript has no native case fold. Uppercasing first maps
 * `ſ` to `S` without depending on the locale.
 *
 * Over-reserving a dotted name is cheap because `slugify` cannot produce
 * a leading dot.
 */
function caseFold(value: string): string {
  return value.toUpperCase().toLowerCase();
}

/**
 * Strip the trailing dots and spaces Win32 drops from a path component.
 *
 * `CreateFile(".comments.")` and `CreateFile(".comments ")` both open
 * `.comments` - the trailing padding never reaches the filesystem. Such a name
 * cannot easily be CREATED on Windows for the same reason, but it can be
 * created on a case- and dot-sensitive host and then travel: the epic tree is
 * synced, and on Windows that folder resolves onto the projection directory.
 *
 * Only trailing padding is stripped, never interior or leading, so `.comments`
 * itself is untouched and `.comment.s` stays a distinct name.
 */
function stripWin32TrailingPadding(value: string): string {
  return value.replace(/[. ]+$/u, "");
}

/**
 * Whether a single directory name ADDRESSES the reserved comment-projection
 * directory on any supported platform - not whether it is spelled that way.
 * Normalizes Win32 trailing dot/space padding, then case-folds.
 *
 * Exported because "is this our projection directory?" is asked in two places
 * that must agree, here and in the host's sidecar classifier. A path such as
 * `.COMMENTS` may name the live projection, so treating it as an artifact could
 * overwrite comments that local files alone cannot restore.
 */
export function isEpicArtifactCommentsDirName(name: string): boolean {
  // Padding first: it is positional, and folding can change length (`ß` to
  // `ss`), so stripping a tail afterwards would be reasoning about the wrong
  // string. The constant is already folded and unpadded.
  return (
    caseFold(stripWin32TrailingPadding(name)) === EPIC_ARTIFACT_COMMENTS_DIRNAME
  );
}

/**
 * Build the `{ folderName, parentSegments }` layout from the chain of folders
 * between `artifacts/` and the trailing `index.md`. Returns `null` when the
 * chain is empty (a bare `…/artifacts/index.md` is not an artifact) or when any
 * segment addresses the reserved `.comments` directory. Both the host's
 * root-checked parser and the root-agnostic scanner must reject those
 * paths so an artifact and the comment projection cannot write to the
 * same directory on case-insensitive macOS or Windows volumes.
 *
 * Reserve just that name and its aliases. Disk imports can have names
 * that `slugify` cannot mint, such as `.draft`. Rejecting all dotted names
 * would break links and let the next projection overwrite ignored edits.
 * Keep `images` valid here because `slugify("Images")` can produce it.
 *
 * `.` / `..` need no backstop here - `normalizeArtifactPathSegments` consumes
 * both before a chain is ever built, and every caller routes through it.
 */
export function artifactLayoutFromChain(
  chain: string[],
): { folderName: string; parentSegments: string[] } | null {
  if (chain.length === 0) return null;
  if (chain.some(isEpicArtifactCommentsDirName)) return null;
  return {
    folderName: chain[chain.length - 1],
    parentSegments: chain.slice(0, -1),
  };
}

/**
 * Locate the `epics/<epicId>/artifacts/<chain>/index.md` SUBSEQUENCE anywhere
 * inside `filePath`, regardless of the leading disk root (C1). An artifact link
 * authored on another machine / by another user carries an absolute path under
 * a different home prefix (`/Users/them/.traycer/...`, `C:\Users\...`); gating
 * on a local prefix would silently fail every cross-machine link, so this
 * matches purely on the structural marker.
 *
 * When `expectedEpicId` is non-null the scan pins the epicId at the marker
 * (the host RPC knows which epic it is resolving for, so a foreign epic's path
 * must NOT match); when `null` the first `epics/<id>/artifacts` marker wins and
 * its id is lifted into the result (the client pre-check has no epicId yet).
 *
 * Returns `null` when the basename is not `index.md`, the marker is absent, the
 * pinned epicId does not match, or no chain folder follows `artifacts/`. Does
 * NOT touch the filesystem or any local root.
 */
export function deriveArtifactPathLayoutRootAgnostic(
  filePath: string,
  expectedEpicId: string | null,
): ArtifactPathLayout | null {
  const segments = normalizeArtifactPathSegments(filePath);
  if (segments.length === 0) return null;
  if (segments[segments.length - 1] !== EPIC_ARTIFACT_INDEX_FILENAME) {
    return null;
  }
  // Scan left-to-right; pinning the epicId (when known) makes the marker
  // unambiguous, so worktree / .codex / .opencode decoys that happen to contain
  // an `artifacts` dir never collide.
  for (let i = 0; i + 2 < segments.length; i += 1) {
    if (
      segments[i] !== EPICS_DIRNAME ||
      segments[i + 2] !== EPIC_ARTIFACTS_DIRNAME
    ) {
      continue;
    }
    if (expectedEpicId !== null && segments[i + 1] !== expectedEpicId) {
      continue;
    }
    const layout = artifactLayoutFromChain(
      segments.slice(i + 3, segments.length - 1),
    );
    if (layout === null) return null;
    return { epicId: segments[i + 1], ...layout };
  }
  return null;
}

/** Locate an artifact folder or file link without assuming its entry format. */
export function artifactLinkPathRootAgnostic(
  filePath: string,
  expectedEpicId: string | null,
): { epicId: string; segments: string[] } | null {
  const layout = deriveArtifactPathLayoutRootAgnostic(
    `${filePath.replace(/[\\/]+$/u, "")}/${EPIC_ARTIFACT_INDEX_FILENAME}`,
    expectedEpicId,
  );
  return layout === null
    ? null
    : {
        epicId: layout.epicId,
        segments: [...layout.parentSegments, layout.folderName],
      };
}
