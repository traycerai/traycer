import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ILocalPathSaveHost,
  SavedFileLocation,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostFileCopyProgress } from "@traycer/protocol/host/host-agent-capabilities";
import type { HostRpcRegistry } from "@/lib/host";
import { resolveAbsolutePath } from "@/lib/path/cross-platform-path";

/** How often a running copy job is asked how far it has got. */
const POLL_MS = 500;

export interface WorkspacePathDownloadInput {
  readonly epicId: string;
  /** The host the item lives on, or `null` when that is this machine's own. */
  readonly sourceHostId: string | null;
  readonly workspacePath: string;
  readonly absolutePath: string;
  readonly name: string;
  readonly kind: "file" | "directory";
}

export interface WorkspacePathDownloadResult {
  readonly saved: SavedFileLocation;
  /** Entries of a folder that could not be copied; always 0 for a file. */
  readonly skippedCount: number;
}

export interface WorkspacePathDownloadDeps {
  readonly localPathSave: ILocalPathSaveHost;
  /** THIS machine's host: it pulls the item from the source host. */
  readonly localClient: Pick<HostClient<HostRpcRegistry>, "request">;
  readonly wait: (ms: number) => Promise<void>;
  /** The user picked a location; the transfer is about to be set up. */
  readonly onPicked: () => void;
  /** The transfer began; `cancel` asks the host to stop it. */
  readonly onStarted: (cancel: () => void) => void;
  readonly onProgress: (progress: HostFileCopyProgress) => void;
}

/**
 * Copies a workspace file or folder to a place the user picks on this
 * machine, from whichever host holds it. `null` when the user dismissed the
 * dialog or cancelled the transfer.
 *
 * The bytes never pass through this page. This machine's host copies the item
 * into the Task's scratch folder - the one place a copy job may write that
 * every Task has - pulling it from the source host when that is another
 * machine, and the shell then moves it to the location picked up front, so
 * the dialog is answered before a transfer that can take minutes rather than
 * after it.
 */
export async function downloadWorkspacePath(
  input: WorkspacePathDownloadInput,
  deps: WorkspacePathDownloadDeps,
): Promise<WorkspacePathDownloadResult | null> {
  const target = await deps.localPathSave.chooseTarget({
    name: input.name,
    kind: input.kind,
  });
  if (target === null) return null;
  deps.onPicked();

  let stagedPath: string | null = null;
  try {
    const { scratchDirectory } = await deps.localClient.request(
      "host.resolveRepoPaths",
      {
        epicId: input.epicId,
        identity: { kind: "workspace", workspacePath: input.workspacePath },
      },
    );
    stagedPath = resolveAbsolutePath(scratchDirectory, target.stagingName);
    const { jobId } = await deps.localClient.request("host.fileCopy.start", {
      epicId: input.epicId,
      sourceHostId: input.sourceHostId,
      sourcePath: input.absolutePath,
      destinationPath: stagedPath,
      exclude: [],
      overwrite: "overwrite",
    });
    deps.onStarted(() => {
      // A cancel that does not reach the host changes nothing: the job runs
      // on and the poll below reports however it ends.
      void deps.localClient
        .request("host.fileCopy.cancel", { jobId })
        .catch(() => undefined);
    });

    const skippedCount = await awaitCopyJob(input, jobId, deps);
    if (skippedCount === null) {
      await deps.localPathSave.discard(target.targetId, stagedPath);
      return null;
    }
    const saved = await deps.localPathSave.commit(target.targetId, stagedPath);
    return { saved, skippedCount };
  } catch (error) {
    await deps.localPathSave
      .discard(target.targetId, stagedPath)
      .catch(() => undefined);
    throw error;
  }
}

/**
 * Polls the job to its end. Resolves with how many entries it had to leave
 * out, or `null` when it was cancelled; rejects when nothing usable landed.
 */
async function awaitCopyJob(
  input: WorkspacePathDownloadInput,
  jobId: string,
  deps: WorkspacePathDownloadDeps,
): Promise<number | null> {
  for (;;) {
    const status = await deps.localClient.request("host.fileCopy.status", {
      jobId,
    });
    switch (status.state) {
      case "queued":
      case "running":
        deps.onProgress(status.progress);
        await deps.wait(POLL_MS);
        break;
      case "completed": {
        const skipped =
          status.manifest.failureCount +
          status.manifest.skippedUnsafeSymlinkCount;
        // A folder that arrived with gaps is still worth keeping; a file
        // that did not arrive is nothing.
        if (skipped > 0 && input.kind === "file") {
          throw new Error(
            status.manifest.failures.at(0)?.message ??
              "The file could not be copied.",
          );
        }
        return skipped;
      }
      case "cancelled":
        return null;
      case "failed":
        throw new Error(status.reason.message);
      case "unknown-job":
        // The host restarted mid-transfer and no longer knows the job.
        throw new Error("The download was interrupted. Try again.");
    }
  }
}
