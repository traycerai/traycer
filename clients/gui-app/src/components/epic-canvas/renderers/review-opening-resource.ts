import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  gitOpeningTarget,
  prOpeningTarget,
} from "@traycer/protocol/host/open-view-review";
import type { OpenViewResource } from "@traycer/protocol/host/open-view";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { isAbsolutePath } from "@/lib/path/cross-platform-path";

export type ReviewTile = Extract<
  EpicCanvasTileRef,
  { type: "git-diff" | "pr-detail" | "pr-diff" }
>;

export function reviewOpeningResource(
  node: ReviewTile,
): OpenViewResource | null {
  if (node.hostId === POOL_HOST_ID) return null;
  if (node.type === "git-diff") {
    const { diff } = node;
    if (!isAbsolutePath(diff.runningDir) || diff.runningDir.length > 8192)
      return null;
    const resource = {
      kind: "diff",
      workspaceId: diff.runningDir,
      revision: "current",
      path: diff.kind === "file" ? diff.filePath : ".",
      target:
        diff.kind === "file"
          ? `git-file:${diff.stage}`
          : `git-bundle:${diff.bundleGroup}`,
    } satisfies OpenViewResource;
    return resource.path.length <= 8192 && gitOpeningTarget(resource)
      ? resource
      : null;
  }
  const resource = {
    kind: "pr",
    workspaceId: node.githubHost,
    revision: "current",
    path: `${node.owner}/${node.repo}/${node.prNumber}`,
    target: node.type === "pr-detail" ? "detail" : "diff",
  } satisfies OpenViewResource;
  return resource.path.length <= 8192 && prOpeningTarget(resource)
    ? resource
    : null;
}
