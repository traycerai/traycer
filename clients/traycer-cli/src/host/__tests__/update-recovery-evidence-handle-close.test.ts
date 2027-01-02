import { createHash } from "node:crypto";
import {
  closeSync,
  openSync,
  utimesSync,
  writeSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

// Evidence alone cannot prove the descriptor closed. Count calls to close
// on the real handle after a completed read, an early non-file return or
// identity drift between stat calls.
let sandboxRoot = "";

const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

vi.mock("../../store/paths", async () => {
  const actual =
    await vi.importActual<typeof import("../../store/paths")>(
      "../../store/paths",
    );
  type Environment = "dev" | "production";
  const hostHomeFor = (environment: Environment | undefined): string => {
    const base = join(sandboxRoot, "host");
    return environment === "dev" ? join(base, "dev") : base;
  };
  const installDirFor = (environment: Environment): string =>
    join(hostHomeFor(environment), "install");
  return {
    ...actual,
    hostHomeDir: (environment: Environment | undefined) =>
      hostHomeFor(environment),
    hostInstallDir: (environment: Environment) => installDirFor(environment),
    hostInstallRecordPath: (environment: Environment) =>
      join(installDirFor(environment), "install.json"),
    hostStagedDir: (environment: Environment) =>
      join(hostHomeFor(environment), "staged"),
    hostStagedRecordPath: (environment: Environment) =>
      join(hostHomeFor(environment), "staged", "staged.json"),
    hostPidMetadataPath: (environment: Environment | undefined) =>
      join(hostHomeFor(environment), "pid.json"),
  };
});

// Tracked outside the mock factory (which is hoisted above this file's own
// top-level bindings, hence `vi.hoisted`) so each test can read how many
// close spies were produced and, for the identity-drift case, install a
// hook that additionally spies on the SAME real handle's `stat`.
const closeTracking = vi.hoisted(() => ({
  spies: [] as MockInstance<FileHandle["close"]>[],
  onHandleOpened: null as ((handle: FileHandle) => void) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const spyingOpen = async (
    path: string,
    flags: number,
  ): Promise<FileHandle> => {
    const handle = await actual.open(path, flags);
    closeTracking.onHandleOpened?.(handle);
    closeTracking.spies.push(vi.spyOn(handle, "close"));
    return handle;
  };
  return { ...actual, open: vi.fn(spyingOpen) };
});

import * as paths from "../../store/paths";
import { writeHostInstallRecord } from "../../manifest/host-install";
import { readAttemptRecoveryEvidence } from "../update-recovery-evidence";

function installRecord(version: string, executablePath: string) {
  return {
    installId: "install-1",
    version,
    runtimeVersion: null,
    platform: "linux" as const,
    arch: "x64" as const,
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry" as const, value: version },
    archiveSha256: "a".repeat(64),
    executableSha256: null,
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1234,
    executablePath,
  };
}

beforeEach(() => {
  sandboxRoot = mkdtempSync(
    join(tmpdir(), "update-recovery-evidence-handle-close-test-"),
  );
  osHome.current = sandboxRoot;
  closeTracking.spies.length = 0;
  closeTracking.onHandleOpened = null;
});

afterEach(() => {
  rmSync(sandboxRoot, { recursive: true, force: true });
  closeTracking.onHandleOpened = null;
});

describe("placedFileFingerprint - the opened descriptor is closed on every path", () => {
  it("closes the handle exactly once when a directory sits at the path (fstat rejects .isFile())", async () => {
    const installDir = paths.hostInstallDir("production");
    mkdirSync(installDir, { recursive: true });
    const executablePath = join(installDir, "traycer-host");
    mkdirSync(executablePath);
    await writeHostInstallRecord(
      "production",
      installRecord("1.2.3", executablePath),
    );

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "unreadable" });

    expect(closeTracking.spies).toHaveLength(1);
    expect(closeTracking.spies[0]).toHaveBeenCalledTimes(1);
  });

  it("checks every chunk and closes the descriptor even when a whole-file allocation would fail", async () => {
    const installDir = paths.hostInstallDir("production");
    mkdirSync(installDir, { recursive: true });
    const executablePath = join(installDir, "traycer-host");
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 7, 42);
    writeFileSync(executablePath, bytes);
    await writeHostInstallRecord("production", {
      ...installRecord("1.2.3", executablePath),
      executableSha256: createHash("sha256").update(bytes).digest("hex"),
    });
    closeTracking.onHandleOpened = (handle) => {
      vi.spyOn(handle, "readFile").mockRejectedValue(
        new RangeError("whole file exceeds buffer limit"),
      );
    };

    const home = paths.hostHomeDir("production");
    expect(
      (await readAttemptRecoveryEvidence("production", home)).installed.kind,
    ).toBe("verified");
    bytes[bytes.length - 1] = 0;
    writeFileSync(executablePath, bytes);
    expect(
      (await readAttemptRecoveryEvidence("production", home)).installed.kind,
    ).toBe("unreadable");
    expect(closeTracking.spies).toHaveLength(2);
    for (const close of closeTracking.spies)
      expect(close).toHaveBeenCalledTimes(1);
  });

  it("rejects an in-place rewrite of a chunk already read during the read", async () => {
    const installDir = paths.hostInstallDir("production");
    mkdirSync(installDir, { recursive: true });
    const executablePath = join(installDir, "traycer-host");
    const bytes = Buffer.alloc(1024 * 1024, 42);
    writeFileSync(executablePath, bytes);
    // Ensure a distinct modification time even on a coarse filesystem.
    utimesSync(executablePath, 1, 1);
    await writeHostInstallRecord("production", {
      ...installRecord("1.2.3", executablePath),
      executableSha256: createHash("sha256").update(bytes).digest("hex"),
    });
    let changed = false;
    closeTracking.onHandleOpened = (handle) => {
      const read = handle.read.bind(handle);
      vi.spyOn(handle, "read").mockImplementationOnce(async (...args) => {
        const first = await read(...args);
        const writer = openSync(executablePath, "r+");
        try {
          changed = writeSync(writer, Buffer.from([0]), 0, 1, 0) === 1;
        } finally {
          closeSync(writer);
        }
        return first;
      });
    };
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(changed).toBe(true);
    expect(evidence.installed).toEqual({ kind: "unreadable" });
  });

  it("closes the handle exactly once when the stat identity changes between the two reads", async () => {
    const installDir = paths.hostInstallDir("production");
    mkdirSync(installDir, { recursive: true });
    const executablePath = join(installDir, "traycer-host");
    writeFileSync(executablePath, "binary-bytes");
    await writeHostInstallRecord(
      "production",
      installRecord("1.2.3", executablePath),
    );

    // A real concurrent replace-mid-read is not reliably reproducible in a
    // test; a mocked second `stat()` reporting a different inode stands in
    // for it, on the SAME real handle `open()` produced.
    closeTracking.onHandleOpened = (handle) => {
      let statCallCount = 0;
      const realStat = handle.stat.bind(handle);
      vi.spyOn(handle, "stat").mockImplementation(async () => {
        statCallCount += 1;
        const stats = await realStat({ bigint: true });
        return statCallCount === 1 ? stats : { ...stats, ino: stats.ino + 1n };
      });
    };

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "unreadable" });

    expect(closeTracking.spies).toHaveLength(1);
    expect(closeTracking.spies[0]).toHaveBeenCalledTimes(1);
  });
});
