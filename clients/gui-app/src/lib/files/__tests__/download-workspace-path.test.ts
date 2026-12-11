import { describe, expect, it, vi, type Mock } from "vitest";
import type { ILocalPathSaveHost } from "@traycer-clients/shared/platform/runner-host";
import type {
  HostFileCopyManifest,
  HostFileCopyStatusResponse,
} from "@traycer/protocol/host/host-agent-capabilities";
import {
  downloadWorkspacePath,
  type WorkspacePathDownloadDeps,
  type WorkspacePathDownloadInput,
} from "../download-workspace-path";

const FILE_INPUT: WorkspacePathDownloadInput = {
  epicId: "epic-1",
  sourceHostId: "remote-host",
  workspacePath: "/srv/repo",
  absolutePath: "/srv/repo/docs/report.pdf",
  name: "report.pdf",
  kind: "file",
};

const SCRATCH = "/Users/me/.traycer/epics/epic-1/scratch";
const STAGED = `${SCRATCH}/traycer-download-1`;

function manifest(
  overrides: Partial<HostFileCopyManifest>,
): HostFileCopyManifest {
  return {
    summary: {
      filesCopied: 1,
      directoriesCreated: 0,
      symlinksCreated: 0,
      bytesCopied: 10,
      replacements: 0,
      skippedExisting: 0,
    },
    failureCount: 0,
    failures: [],
    failuresOmitted: 0,
    skippedUnsafeSymlinkCount: 0,
    skippedUnsafeSymlinks: [],
    skippedUnsafeSymlinksOmitted: 0,
    ...overrides,
  };
}

const RUNNING: HostFileCopyStatusResponse = {
  state: "running",
  progress: { filesCompleted: 0, bytesTransferred: 0 },
};

const COMPLETED: HostFileCopyStatusResponse = {
  state: "completed",
  progress: { filesCompleted: 1, bytesTransferred: 10 },
  manifest: manifest({}),
};

interface Harness {
  readonly deps: WorkspacePathDownloadDeps;
  readonly localPathSave: {
    readonly chooseTarget: Mock<ILocalPathSaveHost["chooseTarget"]>;
    readonly commit: Mock<ILocalPathSaveHost["commit"]>;
    readonly discard: Mock<ILocalPathSaveHost["discard"]>;
  };
  /** Every host call, in order, as `[method, params]`. */
  readonly calls: Array<readonly [string, unknown]>;
  readonly waits: number[];
  /** The `cancel` the transfer handed to `onStarted`. */
  cancel: (() => void) | null;
  /** Runs between two polls, where a person would press Cancel. */
  betweenPolls: (() => void) | null;
}

/**
 * This machine's host and shell, scripted: `statuses` are the answers
 * `host.fileCopy.status` gives, one per poll.
 */
function harness(statuses: readonly HostFileCopyStatusResponse[]): Harness {
  const calls: Array<readonly [string, unknown]> = [];
  const waits: number[] = [];
  const remaining = [...statuses];
  const localPathSave = {
    chooseTarget: vi.fn<ILocalPathSaveHost["chooseTarget"]>(() =>
      Promise.resolve({
        targetId: "target-1",
        name: "report.pdf",
        stagingName: "traycer-download-1",
      }),
    ),
    commit: vi.fn<ILocalPathSaveHost["commit"]>(() =>
      Promise.resolve({
        name: "report.pdf",
        path: "/Users/me/Downloads/report.pdf",
      }),
    ),
    discard: vi.fn<ILocalPathSaveHost["discard"]>(() => Promise.resolve()),
  };
  const answer = (method: string): unknown => {
    switch (method) {
      case "host.resolveRepoPaths":
        return { paths: [], scratchDirectory: SCRATCH };
      case "host.fileCopy.start":
        return { jobId: "job-1" };
      case "host.fileCopy.cancel":
        return { accepted: true };
      case "host.fileCopy.status": {
        const next = remaining.shift();
        if (next === undefined) throw new Error("no status left to answer");
        return next;
      }
      default:
        throw new Error(`unexpected host call ${method}`);
    }
  };
  const request = vi.fn((method: string, params: unknown) => {
    calls.push([method, params]);
    return Promise.resolve().then(() => answer(method));
  });
  const result: Harness = {
    localPathSave,
    calls,
    waits,
    cancel: null,
    betweenPolls: null,
    deps: {
      localPathSave,
      // The scripted host answers by method name; the port is typed per method.
      localClient: { request } as WorkspacePathDownloadDeps["localClient"],
      wait: (ms) => {
        waits.push(ms);
        result.betweenPolls?.();
        return Promise.resolve();
      },
      onPicked: () => undefined,
      onStarted: (cancel) => {
        result.cancel = cancel;
      },
      onProgress: () => undefined,
    },
  };
  return result;
}

describe("downloadWorkspacePath", () => {
  it("pulls the file into the task's scratch folder, then moves it where the user picked", async () => {
    const h = harness([RUNNING, COMPLETED]);

    const result = await downloadWorkspacePath(FILE_INPUT, h.deps);

    expect(h.localPathSave.chooseTarget).toHaveBeenCalledWith({
      name: "report.pdf",
      kind: "file",
    });
    expect(h.calls[1]).toEqual([
      "host.fileCopy.start",
      {
        epicId: "epic-1",
        sourceHostId: "remote-host",
        sourcePath: "/srv/repo/docs/report.pdf",
        destinationPath: STAGED,
        exclude: [],
        overwrite: "overwrite",
      },
    ]);
    // One wait: between the poll that found it running and the one that
    // found it done.
    expect(h.waits).toHaveLength(1);
    expect(h.localPathSave.commit).toHaveBeenCalledWith("target-1", STAGED);
    expect(h.localPathSave.discard).not.toHaveBeenCalled();
    expect(result).toEqual({
      saved: { name: "report.pdf", path: "/Users/me/Downloads/report.pdf" },
      skippedCount: 0,
    });
  });

  it("asks the host for nothing when the dialog is dismissed", async () => {
    const h = harness([]);
    h.localPathSave.chooseTarget.mockResolvedValueOnce(null);

    expect(await downloadWorkspacePath(FILE_INPUT, h.deps)).toBeNull();

    expect(h.calls).toEqual([]);
    expect(h.localPathSave.discard).not.toHaveBeenCalled();
  });

  it("stops the job on cancel and removes what it staged", async () => {
    const h = harness([
      RUNNING,
      {
        state: "cancelled",
        progress: { filesCompleted: 0, bytesTransferred: 0 },
        manifest: manifest({}),
      },
    ]);
    h.betweenPolls = () => {
      h.cancel?.();
    };

    expect(await downloadWorkspacePath(FILE_INPUT, h.deps)).toBeNull();

    expect(h.calls).toContainEqual([
      "host.fileCopy.cancel",
      { jobId: "job-1" },
    ]);
    expect(h.localPathSave.discard).toHaveBeenCalledWith("target-1", STAGED);
    expect(h.localPathSave.commit).not.toHaveBeenCalled();
  });

  it("rejects with the host's reason when the job fails, and gives the pick up", async () => {
    const h = harness([
      {
        state: "failed",
        progress: { filesCompleted: 0, bytesTransferred: 0 },
        manifest: manifest({}),
        reason: { operation: "enumerate", message: "PATH_POLICY_REFUSED" },
      },
    ]);

    await expect(downloadWorkspacePath(FILE_INPUT, h.deps)).rejects.toThrow(
      "PATH_POLICY_REFUSED",
    );

    expect(h.localPathSave.discard).toHaveBeenCalledWith("target-1", STAGED);
    expect(h.localPathSave.commit).not.toHaveBeenCalled();
  });

  it("gives the pick up with nothing staged when the host refuses before a job starts", async () => {
    const h = harness([]);
    h.deps.localClient.request = vi.fn(() =>
      Promise.reject(new Error("host unreachable")),
    );

    await expect(downloadWorkspacePath(FILE_INPUT, h.deps)).rejects.toThrow(
      "host unreachable",
    );

    expect(h.localPathSave.discard).toHaveBeenCalledWith("target-1", null);
  });

  it("rejects a file that did not arrive, but keeps a folder that arrived with gaps", async () => {
    const withGap: HostFileCopyStatusResponse = {
      state: "completed",
      progress: { filesCompleted: 3, bytesTransferred: 30 },
      manifest: manifest({
        failureCount: 1,
        failures: [
          {
            operation: "read",
            relativePath: "secret.key",
            message: "permission denied",
          },
        ],
      }),
    };

    const file = harness([withGap]);
    await expect(downloadWorkspacePath(FILE_INPUT, file.deps)).rejects.toThrow(
      "permission denied",
    );
    expect(file.localPathSave.commit).not.toHaveBeenCalled();

    const folder = harness([withGap]);
    const result = await downloadWorkspacePath(
      { ...FILE_INPUT, name: "docs", kind: "directory" },
      folder.deps,
    );
    expect(folder.localPathSave.commit).toHaveBeenCalledWith(
      "target-1",
      STAGED,
    );
    expect(result?.skippedCount).toBe(1);
  });

  it("still clears the staged copy when the move to the picked location fails", async () => {
    const h = harness([COMPLETED]);
    h.localPathSave.commit.mockRejectedValueOnce(new Error("EACCES"));

    await expect(downloadWorkspacePath(FILE_INPUT, h.deps)).rejects.toThrow(
      "EACCES",
    );

    expect(h.localPathSave.discard).toHaveBeenCalledWith("target-1", STAGED);
  });

  it("rejects when the host no longer knows the job", async () => {
    const h = harness([{ state: "unknown-job" }]);

    await expect(downloadWorkspacePath(FILE_INPUT, h.deps)).rejects.toThrow(
      "interrupted",
    );
    expect(h.localPathSave.discard).toHaveBeenCalledWith("target-1", STAGED);
  });
});
