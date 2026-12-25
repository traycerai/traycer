import {
  isWithinDirectory,
  sortDirectoryPathsAncestorsFirst,
  type WorkspaceFileListDirectoryListing,
} from "@/lib/workspace/workspace-file-list-tree";
import type { WorkspaceSubscribeFileListClientFrame } from "@traycer/protocol/host/workspace/subscribe";

type Sender = (frame: WorkspaceSubscribeFileListClientFrame) => void;

/**
 * What the computer covers and what it has answered. A computer covers only the
 * folder itself after a new subscription, so `reopened` asks for the rest again.
 */
export class FileListCoverage {
  private readonly listings = new Map<
    string,
    WorkspaceFileListDirectoryListing
  >();
  private applied = new Set<string>();
  private wanted: ReadonlySet<string> = new Set();

  constructor(private readonly send: Sender) {}

  snapshot(): ReadonlyMap<string, WorkspaceFileListDirectoryListing> {
    return new Map(this.listings);
  }
  request(directoryPaths: readonly string[], open: boolean) {
    this.wanted = new Set(directoryPaths);
    if (open) this.sync();
  }
  reopened(continued: boolean) {
    if (!continued) this.applied = new Set();
    this.sync();
  }
  listed(directoryPath: string, listing: WorkspaceFileListDirectoryListing) {
    this.listings.set(directoryPath, listing);
  }
  pruned(directoryPaths: readonly string[]) {
    for (const gone of directoryPaths) {
      for (const path of this.listings.keys())
        if (isWithinDirectory(path, gone)) this.listings.delete(path);
      for (const path of this.applied)
        if (isWithinDirectory(path, gone)) this.applied.delete(path);
    }
  }
  private sync() {
    const added = [...this.wanted].filter((path) => !this.applied.has(path));
    const dropped = [...this.applied].filter((path) => !this.wanted.has(path));
    if (added.length)
      this.send({
        kind: "watch",
        directoryPaths: [...sortDirectoryPathsAncestorsFirst(added)],
        hasBinaryPayload: false,
      });
    if (dropped.length) {
      this.send({
        kind: "unwatch",
        directoryPaths: dropped,
        hasBinaryPayload: false,
      });
      for (const path of dropped) this.listings.delete(path);
    }
    this.applied = new Set(this.wanted);
  }
}
