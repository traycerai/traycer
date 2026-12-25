import type { WorkspaceFileListDirectoryListing } from "@/lib/workspace/workspace-file-list-tree";
import { workspaceSubscribeFileListServerFrameSchema } from "@traycer/protocol/host/workspace/subscribe";
import type { Live } from "../read";
import { FileListCoverage } from "./file-list-coverage";
import { closeMessage, type Connection } from "./live";

export interface FileList {
  /** By directory token: `""` is the folder itself, others end in "/". */
  readonly listings: ReadonlyMap<string, WorkspaceFileListDirectoryListing>;
  readonly ready: boolean;
  readonly error: string | null;
}
export const noFiles: FileList = {
  listings: new Map(),
  ready: false,
  error: null,
};

export interface FileListConnection extends Connection {
  /** The open folders, each with all of its ancestors. */
  watch(directoryPaths: readonly string[]): void;
}

export function openFileList(
  remote: Live,
  workspacePath: string,
  emit: (value: FileList) => void,
  onPruned: (directoryPaths: readonly string[]) => void,
): FileListConnection {
  const session = remote.streamClient.subscribe("workspace.subscribeFileList", {
    workspacePath,
  });
  let open = false;
  let ready = false;
  const coverage = new FileListCoverage((frame) =>
    session.sendClientFrame(frame, null),
  );
  function publish(error: string | null) {
    emit({ listings: coverage.snapshot(), ready, error });
  }
  session.onServerFrame((envelope) => {
    const parsed =
      workspaceSubscribeFileListServerFrameSchema.safeParse(envelope);
    if (!parsed.success) return;
    const frame = parsed.data;
    switch (frame.kind) {
      case "listing":
        ready = true;
        coverage.listed(frame.directoryPath, {
          entries: frame.entries,
          truncated: frame.truncated,
        });
        publish(null);
        return;
      case "pruned":
        coverage.pruned(frame.directoryPaths);
        onPruned(frame.directoryPaths);
        publish(null);
        return;
      case "pong":
        return;
    }
  });
  session.onStatusChange((status, reason, _cause, continuity) => {
    open = status === "open";
    if (status === "open") coverage.reopened(continuity === "continued");
    if (status !== "closed") return;
    const error = closeMessage(reason, "The live file list");
    if (error !== null) publish(error);
  });
  return {
    watch: (directoryPaths) => coverage.request(directoryPaths, open),
    close: () => session.close(),
  };
}
