import type {
  OpenViewBinding,
  OpenViewCut,
  OpenViewRequest,
  SnapshotSelection,
} from "./open-view";

export const WORKSPACE_FILE_READ_BYTES = 500_000;
export const SNAPSHOT_SIDE_BYTES = 256 * 1024;
export const WORKSPACE_ASSET_TARGET = "asset";

export type SnapshotPart = readonly [
  path: string,
  summaryDigest: string | null,
  beforeHash: string | null,
  afterHash: string | null,
];

/** Each selected path has a position, including reverted paths. The ordered
 * subscriber confirmation names the same part set the renderer installs. */
export function snapshotManifestInput(
  binding: OpenViewBinding,
  subscriberId: string,
  chatId: string,
  selection: SnapshotSelection,
  parts: readonly SnapshotPart[],
): string {
  return JSON.stringify([
    binding.attemptId,
    binding.viewId,
    subscriberId,
    chatId,
    selection.kind === "segment"
      ? [selection.kind, selection.firstBlockId, selection.lastBlockId]
      : [selection.kind, selection.filePaths],
    parts,
  ]);
}

export function machineFileLineOffset(text: string, target: string | null) {
  if (target === null) return 0;
  if (!/^[1-9]\d{0,6}$/u.test(target)) return -1;
  let offset = 0;
  for (let line = 1; line < Number(target); line++) {
    const next = text.indexOf("\n", offset);
    if (next < 0) return -1;
    offset = next + 1;
  }
  return offset;
}

/** Bind both snapshot sides and a file's editability to the installed bytes. */
export async function machineReadManifest(
  request: OpenViewRequest,
  binding: OpenViewBinding,
  readId: string,
  cut: OpenViewCut,
  result:
    | string
    | {
        readonly text: string;
        readonly truncated?: boolean;
        readonly error?: string;
        readonly snapshot?: {
          readonly beforeContent: string | null;
          readonly afterContent: string | null;
        };
      },
): Promise<string> {
  const resource = request.resource;
  if (
    resource.kind !== "file" &&
    resource.kind !== "diff" &&
    resource.kind !== "pr"
  ) {
    throw new Error("Unsupported machine read");
  }
  const material = typeof result === "string" ? { text: result } : result;
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      binding.attemptId,
      binding.viewId,
      readId,
      request.epicId,
      request.hostId,
      request.environmentId,
      request.home.kind,
      request.home.kind === "local" ? request.home.hostId : null,
      request.home.kind === "local" ? request.home.generation : null,
      request.windowId,
      request.paneId,
      request.generation,
      resource.kind,
      resource.workspaceId,
      resource.path,
      resource.revision,
      resource.target,
      cut.revision,
      cut.anchor,
      cut.window,
      cut.empty,
      material.text,
      material.truncated ?? false,
      material.error ?? null,
      material.snapshot?.beforeContent ?? null,
      material.snapshot?.afterContent ?? null,
    ]),
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
