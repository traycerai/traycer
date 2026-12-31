/**
 * Resolve a text-search result's LOGICAL artifact path back to the authoritative
 * artifact identity for a task that holds its own artifacts.
 *
 * `workspace.searchText` `{ kind: "epic-artifacts" }` returns matches keyed by a
 * logical artifact path (the on-disk `<chain>/index.md` mirror projected to its
 * folder chain, e.g. `tickets/my-ticket`). A result is an eventually-consistent
 * DISK projection and grants no authority to open anything: before opening, the
 * renderer re-resolves that logical path against the live projection so a stale
 * or deleted disk hit fails safe (resolver returns `null`) instead of opening the
 * mirror Markdown as a workspace file. The logical path equals
 * `artifactFolderChain(...).join("/")`, so the index is built the same way the
 * host projects the path - no reverse RPC needed.
 */
import { useCallback, useMemo } from "react";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { EpicIndexResolvedPath } from "@traycer/protocol/host/epic/index-questions";
import { artifactTreePath } from "@/lib/artifacts/artifact-object-paths";
import { useActiveEpicProjection } from "@/lib/commands/sources/open/use-active-epic-projection";
import type { ArtifactsSlice, TreeSlice } from "@/stores/epics/open-epic/types";

export interface ResolvedArtifact {
  readonly id: string;
  readonly kind: EpicArtifactKind;
  readonly title: string;
}

export function resolvedArtifactFromIndex(
  path: EpicIndexResolvedPath | null | undefined,
): ResolvedArtifact | null {
  if (path?.result !== "artifact") return null;
  return { id: path.artifactId, kind: path.artifactKind, title: path.title };
}

/**
 * Build a `logicalPath -> { id, kind, title }` index for every live artifact
 * whose folder chain resolves. Artifacts with an unresolvable chain (unknown
 * ancestor, cycle, empty folder name) are skipped, matching the host, which can
 * only project a mirror path from a well-formed chain.
 *
 * A logical path claimed by TWO OR MORE live artifacts is AMBIGUOUS and fails
 * closed: it is omitted from the index (order-independently), so the resolver
 * returns no identity rather than opening one of them by iteration order. The
 * caller then falls back to the same safe path as a stale/deleted hit (toast, no
 * open). This can only happen from a malformed projection - the host mirror
 * layout is one directory per artifact - but resolution stays deterministic.
 */
export function buildArtifactPathIndex(
  tree: TreeSlice | null,
  artifacts: ArtifactsSlice | null,
): Map<string, ResolvedArtifact> {
  const index = new Map<string, ResolvedArtifact>();
  if (tree === null || artifacts === null) return index;
  const ambiguous = new Set<string>();
  for (const id of artifacts.allIds) {
    const key = artifactTreePath(artifacts, id);
    if (key === null) continue;
    if (ambiguous.has(key)) continue;
    if (index.has(key)) {
      // A second artifact claims this path: drop it entirely and remember it so
      // a later third claimant does not re-add it. `.get()` then misses no
      // matter the iteration order - fail closed, never first/last wins.
      index.delete(key);
      ambiguous.add(key);
      continue;
    }
    const artifact = artifacts.byId[id];
    index.set(key, {
      id,
      kind: artifact.kind,
      title: artifact.title,
    });
  }
  return index;
}

/**
 * Returns a resolver from a logical artifact path to its authoritative identity,
 * or `null` when no live artifact occupies that path (stale/deleted result).
 */
export function useArtifactPathResolver(
  epicId: string | null,
): (logicalPath: string) => ResolvedArtifact | null {
  const projection = useActiveEpicProjection(epicId);
  const index = useMemo(
    () =>
      buildArtifactPathIndex(
        projection?.tree ?? null,
        projection?.artifacts ?? null,
      ),
    [projection],
  );
  return useCallback(
    (logicalPath: string) => index.get(logicalPath) ?? null,
    [index],
  );
}
