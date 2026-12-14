import { useEffect, useId, useMemo } from "react";
import {
  SNAPSHOT_SIDE_BYTES,
  WORKSPACE_FILE_READ_BYTES,
  machineReadManifest,
} from "@traycer/protocol/host/open-view-machine";
import type {
  OpenViewMaterial,
  OpenViewRead,
  OpenViewResource,
} from "@traycer/protocol/host/open-view";
import type { WorkspaceReadFileResponse } from "@traycer/protocol/host/workspace/unary-schemas";
import type { SelectedPaneProps } from "@/components/epic-canvas/opening/selected-pane";
import type { PaneDispatch } from "@/components/epic-canvas/opening/selected-pane";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { fileContentRevision } from "@/lib/workspace/file-content-revision";
import { useHostQuery } from "@/hooks/host/use-host-query";

export class WorkspaceOpeningRead {
  constructor(
    readonly read: OpenViewRead,
    readonly data: WorkspaceReadFileResponse,
  ) {}
}

export class SnapshotOpeningRead {
  constructor(
    readonly read: OpenViewRead,
    readonly data: {
      readonly filePath: string;
      readonly beforeContent: string | null;
      readonly afterContent: string | null;
    },
  ) {}
}

export interface WorkspaceFileOpening {
  readonly read: OpenViewRead | null;
  readonly data: WorkspaceReadFileResponse | undefined;
  readonly live: boolean;
  readonly canAct: () => boolean;
  readonly permits: () => boolean;
  readonly dispatch: PaneDispatch;
  readonly signal: AbortSignal;
  readonly onPaint: () => void;
  readonly onUnavailable?: (() => void) | undefined;
  readonly retry: () => void;
}

export function useWorkspaceReadFile(
  client: HostClient<HostRpcRegistry> | null,
  workspacePath: string | null,
  filePath: string | null,
  source: ReadonlyArray<unknown> | WorkspaceFileOpening | undefined,
) {
  const mount = useId();
  const { opening, cacheKeyIdentity } = workspaceQueryIdentity(source, mount);
  const read = opening?.read;
  const params = useMemo(
    () => ({
      workspacePath: workspacePath ?? "",
      filePath: filePath ?? "",
      maxBytes: WORKSPACE_FILE_READ_BYTES,
    }),
    [workspacePath, filePath],
  );

  // An unversioned mount must never show a previous read during refetch.
  // An installed read is the initial response for this observer alone. Keep
  // ordinary invalidation, conflict resolution and reactivation after paint.
  return useHostQuery({
    cacheKeyIdentity,
    client,
    method: "workspace.readFile",
    params,
    preflight: () => {
      opening?.signal.throwIfAborted();
      if (opening && !opening.permits())
        throw new Error("File access expired.");
    },
    options: {
      enabled:
        (opening === null || opening.live) &&
        workspacePath !== null &&
        filePath !== null &&
        workspacePath.length > 0 &&
        filePath.length > 0,
      staleTime: read ? Infinity : 5_000,
      ...(opening ? { initialData: opening.data } : {}),
      ...(opening || !source ? { gcTime: 0 } : {}),
      refetchOnMount: opening ? false : "always",
    },
  });
}

function workspaceQueryIdentity(
  source: ReadonlyArray<unknown> | WorkspaceFileOpening | undefined,
  mount: string,
) {
  if (!source || !("read" in source))
    return { opening: null, cacheKeyIdentity: source ?? [mount] };
  const { read } = source;
  return {
    opening: source,
    cacheKeyIdentity: read ? [read.readId, read.manifestId] : [mount],
  };
}

async function sameSide(hash: string | null, content: string | null) {
  if (content === null || hash === null) return hash === content;
  return (
    content.length <= SNAPSHOT_SIDE_BYTES &&
    new TextEncoder().encode(content).length <= SNAPSHOT_SIDE_BYTES &&
    (await fileContentRevision(content)) === hash
  );
}

type FileResource = Extract<OpenViewResource, { kind: "file" }>;
type SnapshotResource = Extract<OpenViewResource, { kind: "diff" }>;
type FileMaterial = Extract<OpenViewMaterial, { kind: "file" }>;
type SnapshotMaterial = Extract<OpenViewMaterial, { kind: "diff" }>;

function fileRead(
  node: SelectedPaneProps["node"],
  resource: FileResource,
  material: FileMaterial,
  read: OpenViewRead,
): WorkspaceOpeningRead | null {
  if (
    node.type !== "workspace-file" ||
    resource.path !== node.filePath ||
    resource.workspaceId !== node.workspacePath ||
    (material.error !== undefined && material.error !== material.text)
  )
    return null;
  // Decoding a truncated UTF-8 prefix can add a replacement character.
  const budget = WORKSPACE_FILE_READ_BYTES + (material.truncated ? 2 : 0);
  if (
    material.text.length > budget ||
    new TextEncoder().encode(material.text).length > budget
  )
    return null;
  return new WorkspaceOpeningRead(read, {
    workspacePath: resource.workspaceId,
    filePath: resource.path,
    content: material.error === undefined ? material.text : null,
    truncated: material.truncated === true,
    error: material.error ?? null,
  });
}

async function snapshotRead(
  node: SelectedPaneProps["node"],
  resource: SnapshotResource,
  material: SnapshotMaterial,
  read: OpenViewRead,
): Promise<SnapshotOpeningRead | null> {
  if (
    node.type !== "snapshot-diff" ||
    node.diff.kind !== "snapshot-hash" ||
    resource.target !== "snapshot" ||
    resource.workspaceId !== node.diff.chatId ||
    resource.path !== node.diff.filePath ||
    !material.snapshot
  )
    return null;
  const expectedText =
    node.diff.beforeHash === node.diff.afterHash ? "" : resource.path;
  if (material.text !== expectedText) return null;
  const { beforeContent, afterContent } = material.snapshot;
  if (
    !(await sameSide(node.diff.beforeHash, beforeContent)) ||
    !(await sameSide(node.diff.afterHash, afterContent))
  )
    return null;
  return new SnapshotOpeningRead(read, {
    filePath: resource.path,
    beforeContent,
    afterContent,
  });
}

async function verifiedRead(
  {
    request,
    binding,
    node,
    readId,
  }: Pick<SelectedPaneProps, "request" | "binding" | "node" | "readId">,
  { material, read }: NonNullable<SelectedPaneProps["pendingRead"]>,
) {
  const { resource } = request;
  const { cut } = read;
  if (resource.kind !== "file" && resource.kind !== "diff") return null;
  if (read.readId !== readId || !validMachineCut(resource, read)) return null;
  if (material.kind !== "file" && material.kind !== "diff") return null;
  if (cut.empty !== (material.text.length === 0)) return null;
  const result = await decodeRead(node, resource, material, read);
  return result &&
    (await machineReadManifest(
      request,
      binding,
      read.readId,
      cut,
      material,
    )) === read.manifestId
    ? result
    : null;
}

function validMachineCut(
  resource: FileResource | SnapshotResource,
  read: OpenViewRead,
) {
  const { cut } = read;
  return (
    read.manifestId !== null &&
    cut.window === 0 &&
    cut.anchorOrdinal === undefined &&
    cut.anchor === (resource.target ?? "start") &&
    cut.revision !== "current" &&
    (resource.revision === "current" || resource.revision === cut.revision)
  );
}

function decodeRead(
  node: SelectedPaneProps["node"],
  resource: FileResource | SnapshotResource,
  material: FileMaterial | SnapshotMaterial,
  read: OpenViewRead,
) {
  if (resource.kind === "file" && material.kind === "file")
    return fileRead(node, resource, material, read);
  if (resource.kind === "diff" && material.kind === "diff")
    return snapshotRead(node, resource, material, read);
  return null;
}

/** Keep pending bytes out of observers until the source confirms this read. */
export function useStageMachineRead(props: SelectedPaneProps): void {
  const {
    request,
    binding,
    pendingRead,
    readId,
    node,
    stage,
    fail,
    signal,
    opening,
  } = props;
  useEffect(() => {
    if (!pendingRead || signal.aborted || !opening.permits()) return;
    let current = true;
    void verifiedRead({ request, binding, node, readId }, pendingRead).then(
      (result) => {
        if (!current || signal.aborted || !opening.permits()) return;
        if (!result) fail();
        else stage(pendingRead.read, result);
      },
      () => {
        if (current && !signal.aborted) fail();
      },
    );
    return () => {
      current = false;
    };
  }, [
    request,
    binding,
    pendingRead,
    readId,
    node,
    stage,
    fail,
    signal,
    opening,
  ]);
}
