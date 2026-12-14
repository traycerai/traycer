import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  documentAssetKindOf,
  isImageAssetPath,
} from "@/lib/assets/image-extension-allowlist";
import { isAbsolutePath } from "@/lib/path/cross-platform-path";
import { WORKSPACE_ASSET_TARGET } from "@traycer/protocol/host/open-view-machine";
import {
  snapshotSelectionSchema,
  type OpenViewResource,
} from "@traycer/protocol/host/open-view";
import {
  firstSnapshotSourceBlockId,
  lastSnapshotSourceBlockId,
} from "@/lib/chat/snapshot-source-block-ids";
import type {
  EpicCanvasTileRef,
  SnapshotDiffTilePayload,
} from "@/stores/epics/canvas/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { readWorkspaceFileRevealTarget } from "@/stores/epics/canvas/workspace-file-reveal-store";

export type MachineTile = Extract<
  EpicCanvasTileRef,
  {
    type:
      | "workspace-file"
      | "git-diff"
      | "snapshot-diff"
      | "pr-detail"
      | "pr-diff"
      | "terminal"
      | "managed-command-output";
  }
>;

export function machineOpeningResource(
  node: EpicCanvasTileRef,
  viewTabId: string,
): OpenViewResource | null {
  switch (node.type) {
    case "terminal":
      return node.authority === "unsupported"
        ? null
        : { kind: "terminal", sessionId: node.id, incarnation: "current" };
    case "managed-command-output":
      return { kind: "managed", commandId: node.id };
    case "workspace-file": {
      return workspaceResource(node, viewTabId);
    }
    case "snapshot-diff":
      return snapshotResource(node);
    // These views are live projections. A saved patch or PR description
    // cannot replace the status, review or per-file data they subscribe to.
    case "git-diff":
    case "pr-detail":
    case "pr-diff":
    default:
      return null;
  }
}

export function isWorkspaceAsset(filePath: string) {
  return isImageAssetPath(filePath) || documentAssetKindOf(filePath) !== null;
}

function workspaceResource(
  node: Extract<MachineTile, { type: "workspace-file" }>,
  viewTabId: string,
): OpenViewResource | null {
  const { hostId, workspacePath, filePath } = node;
  const parts = filePath.split("/");
  if (
    hostId === POOL_HOST_ID ||
    !isAbsolutePath(workspacePath) ||
    isAbsolutePath(filePath) ||
    /^(?:\\\\|\/\/)/u.test(workspacePath) ||
    /[\r\n\0\\]/u.test(filePath) ||
    parts.length > 33 ||
    parts.some((part) => !part || part === "." || part === "..") ||
    filePath.length > 8192 ||
    workspacePath.length > 8192
  )
    return null;
  const reveal = readWorkspaceFileRevealTarget(viewTabId, node.id);
  const line = reveal ? String(reveal.line) : null;
  return {
    kind: "file",
    workspaceId: workspacePath,
    path: filePath,
    revision: "current",
    target: isWorkspaceAsset(filePath) ? WORKSPACE_ASSET_TARGET : line,
  };
}

type LiveSnapshot = Exclude<SnapshotDiffTilePayload, { kind: "snapshot-hash" }>;

function liveSnapshotSelection(diff: LiveSnapshot) {
  if (diff.kind === "snapshot-segment") {
    return {
      kind: "segment",
      firstBlockId: firstSnapshotSourceBlockId(diff.sourceBlockIds),
      lastBlockId: lastSnapshotSourceBlockId(diff.sourceBlockIds),
      filePath: diff.filePath,
      beforeHash: diff.beforeHash,
      afterHash: diff.afterHash,
    };
  }
  return {
    kind: "cumulative",
    filePaths:
      diff.kind === "snapshot-cumulative" ? [diff.filePath] : diff.filePaths,
  };
}

function liveSnapshotResource(diff: LiveSnapshot): OpenViewResource | null {
  const ownerUserId = useAuthStore.getState().profile?.userId;
  const selection = snapshotSelectionSchema.safeParse(
    liveSnapshotSelection(diff),
  );
  if (
    !ownerUserId ||
    !selection.success ||
    JSON.stringify(selection.data).length > 128 * 1024
  )
    return null;
  return {
    kind: "chat",
    chatId: diff.chatId,
    ownerUserId,
    publicId: null,
    target: { kind: "tail" },
    snapshot: selection.data,
  };
}

function snapshotResource(
  node: Extract<MachineTile, { type: "snapshot-diff" }>,
): OpenViewResource | null {
  if (node.chatHostId !== undefined && node.chatHostId !== node.hostId)
    return null;
  const diff = node.diff;
  if (node.hostId === POOL_HOST_ID) return null;
  if (diff.kind !== "snapshot-hash") return liveSnapshotResource(diff);
  if (
    documentAssetKindOf(diff.filePath) !== null ||
    !diff.filePath ||
    /[\r\n\0]/u.test(diff.filePath) ||
    diff.filePath.length > 8192 ||
    [diff.beforeHash, diff.afterHash].some(
      (hash) => hash !== null && !/^[a-f0-9]{64}$/u.test(hash),
    ) ||
    (diff.beforeHash === null && diff.afterHash === null)
  )
    return null;
  return {
    kind: "diff",
    workspaceId: diff.chatId,
    path: diff.filePath,
    revision: [diff.beforeHash ?? "-", diff.afterHash ?? "-"].join(".."),
    target: "snapshot",
  };
}
