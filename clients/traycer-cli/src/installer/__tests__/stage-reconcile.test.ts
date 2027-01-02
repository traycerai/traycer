import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { PathLike, RmOptions } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noopLogger } from "../../logger";

type Environment = "dev" | "production";

let sandboxRoot = "";

function hostHomeFor(environment: Environment): string {
  return join(sandboxRoot, "host", environment);
}
function installDirFor(environment: Environment): string {
  return join(hostHomeFor(environment), "install");
}
function stagingRootFor(environment: Environment): string {
  return join(hostHomeFor(environment), "install-staging");
}
function stagedDirFor(environment: Environment): string {
  return join(hostHomeFor(environment), "staged");
}

// Fail selected paths while forwarding other calls to the real filesystem.
const mocks = vi.hoisted(() => ({
  beforeRename: null as ((path: string) => void) | null,
  beforeUnlink: null as ((path: string) => void) | null,
  forceRenameFailureForPath: null as string | null,
  forceUnlinkFailureForPath: null as string | null,
  forceRmFailureForPath: null as string | null,
  readdirFailurePath: null as string | null,
  readdirFailureSkips: 0,
  accessFailurePath: null as string | null,
  statFailurePath: null as string | null,
  rejectRenameVerifier: false,
  // Faults on the handle the evidence reader opens.
  evidenceReadLimit: null as number | null,
  evidenceCloseFails: false,
  unlinkCalls: 0,
  rmCalls: 0,
}));

// Paths whose bytes the disk refuses to give, as a program holding one does.
const unreadable = vi.hoisted(() => new Set<string>());
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    createReadStream: (path: PathLike) => {
      const stream = actual.createReadStream(path);
      if (unreadable.has(String(path))) {
        stream.destroy(
          Object.assign(new Error("simulated read refusal"), {
            code: "EACCES",
          }),
        );
      }
      return stream;
    },
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      mocks.beforeRename?.(String(args[0]));
      return actual.rename(...args);
    },
    access: async (...args: Parameters<typeof actual.access>) => {
      if (String(args[0]) === mocks.accessFailurePath) {
        throw Object.assign(new Error("simulated stage access I/O error"), {
          code: "EIO",
        });
      }
      return actual.access(...args);
    },
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      if (String(args[0]) === mocks.readdirFailurePath) {
        if (mocks.readdirFailureSkips > 0) {
          mocks.readdirFailureSkips -= 1;
          return actual.readdir(...args);
        }
        mocks.readdirFailurePath = null;
        throw Object.assign(new Error("simulated aside scan I/O error"), {
          code: "EIO",
        });
      }
      return actual.readdir(...args);
    },
    stat: async (...args: Parameters<typeof actual.stat>) => {
      if (String(args[0]) === mocks.statFailurePath) {
        throw Object.assign(new Error("simulated disk I/O error"), {
          code: "EIO",
        });
      }
      return actual.stat(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const limit = mocks.evidenceReadLimit;
      const closeFails = mocks.evidenceCloseFails;
      if (
        !String(args[0]).endsWith("staged.mldsa.json") ||
        (limit === null && !closeFails)
      ) {
        return handle;
      }
      return {
        stat: () => handle.stat(),
        read: (
          buffer: Buffer,
          offset: number,
          length: number,
          position: number,
        ) =>
          handle.read(
            buffer,
            offset,
            Math.min(length, limit ?? length),
            position,
          ),
        close: async () => {
          await handle.close();
          if (closeFails) throw new Error("simulated close failure");
        },
      };
    },
    unlink: async (path: PathLike) => {
      mocks.beforeUnlink?.(String(path));
      mocks.unlinkCalls += 1;
      if (path === mocks.forceUnlinkFailureForPath) {
        throw Object.assign(new Error("simulated unlink failure"), {
          code: "EPERM",
        });
      }
      return actual.unlink(path);
    },
    rm: async (path: PathLike, options: RmOptions) => {
      mocks.rmCalls += 1;
      if (path === mocks.forceRmFailureForPath) {
        throw Object.assign(new Error("simulated rm failure"), {
          code: "EPERM",
        });
      }
      return actual.rm(path, options);
    },
  };
});

vi.mock("../rename-retry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../rename-retry")>();
  return {
    ...actual,
    renameWithRetry: async (
      from: string,
      to: string,
      verifyBeforeAttempt: () => Promise<void>,
    ): Promise<void> => {
      await verifyBeforeAttempt();
      if (mocks.rejectRenameVerifier) {
        throw new Error("mutation authority lost");
      }
      if (from === mocks.forceRenameFailureForPath) {
        throw Object.assign(new Error("simulated rename failure"), {
          code: "EPERM",
        });
      }
      return actual.renameWithRetry(from, to, verifyBeforeAttempt);
    },
  };
});

// `store/paths` computes `TRAYCER_HOME` from `os.homedir()` once at module
// load - any export this mock leaves un-overridden would otherwise resolve
// against the REAL production `~/.traycer`, not this sandbox. Redirect the
// `os` boundary itself so `vi.importActual`'s fresh module evaluation picks
// up the sandbox (falling back to the real tmpdir, never the real home,
// before the first `beforeEach` has set `sandboxRoot`).
// `vi.mock` factories are hoisted above this file's own top-level `let
// sandboxRoot` - a direct reference hits a TDZ `ReferenceError`, so the
// live value has to live in `vi.hoisted` instead.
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
  return {
    ...actual,
    hostHomeDir: (environment: Environment) => hostHomeFor(environment),
    hostInstallDir: (environment: Environment) => installDirFor(environment),
    hostInstallRecordPath: (environment: Environment) =>
      join(installDirFor(environment), "install.json"),
    hostStagingRoot: (environment: Environment) => stagingRootFor(environment),
    hostStagedDir: (environment: Environment) => stagedDirFor(environment),
    ensureHostHomeDir: async (environment: Environment) => {
      mkdirSync(hostHomeFor(environment), { recursive: true });
    },
    ensureHostInstallDir: async (environment: Environment) => {
      mkdirSync(installDirFor(environment), { recursive: true });
    },
    ensureHostStagingRoot: async (environment: Environment) => {
      mkdirSync(stagingRootFor(environment), { recursive: true });
    },
  };
});

import { currentInstallArch, currentInstallPlatform } from "../install";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
  type HostInstallRecord,
} from "../../manifest/host-install";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  readHostStagedRecord,
  writeHostStagedRecordAt,
  writeStageCountersignatureEvidence,
  type HostStagedRecord,
} from "../../manifest/host-staged";
import { config } from "../../config";
import { makeMldsaKey } from "../../registry/__tests__/mldsa-test-helpers";
import { restoreInstallFromAside } from "../restore-install";
import { invalidateAsideDir } from "../aside-dirs";
import { cliLogPath } from "../../store/paths";
import {
  purgeHostStage,
  reconcileHostStage,
  requireSafeStageMutation,
} from "../stage-reconcile";

const ENV: Environment = "production";
const testMutationVerifier = async (): Promise<void> => undefined;

describe("aside invalidation authority", () => {
  it("rethrows verifier loss from rename retry without falling through to unlink or rm", async () => {
    const localRoot = mkdtempSync(
      join(tmpdir(), "traycer-aside-authority-test-"),
    );
    const target = join(localRoot, "install");
    const aside = `${target}.old-123`;
    mkdirSync(aside, { recursive: true });
    writeFileSync(join(aside, "install.json"), "{}\n");
    let verifyCalls = 0;
    const verify = async (): Promise<void> => {
      verifyCalls += 1;
      if (verifyCalls === 2) throw new Error("mutation authority lost");
    };

    // This `describe` has no `beforeEach`/`afterEach` of its own - the
    // existing resets live in `reconcileHostStage`'s hooks below, which
    // never run for this suite. Reset explicitly immediately before the
    // call under test so this assertion is not merely riding the module's
    // zero-valued initial state.
    mocks.unlinkCalls = 0;
    mocks.rmCalls = 0;
    await expect(
      invalidateAsideDir(target, aside, "install.json", noopLogger, verify),
    ).rejects.toThrow("mutation authority lost");
    expect(verifyCalls).toBe(2);
    expect(mocks.unlinkCalls).toBe(0);
    expect(mocks.rmCalls).toBe(0);
    expect(existsSync(join(aside, "install.json"))).toBe(true);
    rmSync(localRoot, { recursive: true, force: true });
  });
});

async function writeInstall(
  version: string,
  overrides: Partial<HostInstallRecord>,
): Promise<HostInstallRecord> {
  const installDir = installDirFor(ENV);
  mkdirSync(installDir, { recursive: true });
  const executablePath = join(installDir, "traycer-host");
  writeFileSync(executablePath, "binary");
  const record: HostInstallRecord = {
    installId: null,
    version,
    runtimeVersion: null,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    installedAt: new Date().toISOString(),
    source: { kind: "registry", value: version },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: new Date().toISOString(),
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath,
    executableSha256: null,
    ...overrides,
  };
  await writeHostInstallRecord(ENV, record);
  return record;
}

// An install whose record attests to its executable's real bytes.
function writeAttestedInstall(version: string): Promise<HostInstallRecord> {
  return writeInstall(version, {
    executableSha256: createHash("sha256").update("binary").digest("hex"),
  });
}

/** The same, moved aside as a swap would have left it at `stamp`. */
async function writeAttestedAside(
  version: string,
  stamp: number,
): Promise<string> {
  await writeAttestedInstall(version);
  const aside = `${installDirFor(ENV)}.old-${stamp}`;
  renameSync(installDirFor(ENV), aside);
  return aside;
}

// What a machine going down can leave: the name, without all the bytes.
function truncateExecutable(installDir: string): void {
  writeFileSync(join(installDir, "traycer-host"), "bin");
}

async function writeStagedAt(
  stagedDir: string,
  version: string,
  overrides: Partial<HostStagedRecord>,
): Promise<HostStagedRecord> {
  mkdirSync(stagedDir, { recursive: true });
  const executableRelPath = "traycer-host";
  writeFileSync(join(stagedDir, executableRelPath), "binary");
  const record: HostStagedRecord = {
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: overrides.stageId ?? "test-stage-id",
    version,
    runtimeVersion: null,
    archiveSha256: "b".repeat(64),
    sizeBytes: 1,
    source: { kind: "registry", value: version },
    signatureKeyId: "test-key",
    signatureVerifiedAt: new Date().toISOString(),
    executablePath: executableRelPath,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    executableSha256: null,
    ...overrides,
  };
  await writeHostStagedRecordAt(stagedDir, record);
  return record;
}

describe("reconcileHostStage", () => {
  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-stage-reconcile-test-"));
    osHome.current = sandboxRoot;
  });

  afterEach(() => {
    mocks.beforeRename = null;
    mocks.beforeUnlink = null;
    mocks.forceRenameFailureForPath = null;
    mocks.forceUnlinkFailureForPath = null;
    mocks.forceRmFailureForPath = null;
    mocks.rejectRenameVerifier = false;
    mocks.unlinkCalls = 0;
    mocks.rmCalls = 0;
    unreadable.clear();
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  function refuseExecutable(installDir: string): void {
    unreadable.add(join(installDir, "traycer-host"));
  }

  function warnings(): string[] {
    return readFileSync(cliLogPath(ENV), "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line): { level: string; message: string } => JSON.parse(line))
      .filter((line) => line.level === "warn")
      .map((line) => line.message);
  }

  const LEFT_AS_THEY_ARE = expect.stringContaining("could not be read");

  it("moves and sweeps nothing over an install it cannot read", async () => {
    const aside = await writeAttestedAside("1.0.0", 1000);
    await writeAttestedInstall("2.0.0");
    refuseExecutable(installDirFor(ENV));
    const stageAside = stagedDirFor(ENV) + ".old-2000";
    await writeStagedAt(stageAside, "3.0.0", {});

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBeNull();
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
    expect(existsSync(join(stageAside, "staged.json"))).toBe(true);
    expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
    expect(existsSync(aside)).toBe(true);
    expect(warnings()).toEqual([LEFT_AS_THEY_ARE]);
  });

  it("moves and sweeps nothing over an install record of a shape it does not know", async () => {
    const aside = await writeAttestedAside("1.0.0", 1000);
    await writeAttestedInstall("2.0.0");
    const path = join(installDirFor(ENV), "install.json");
    const newer = JSON.stringify({
      ...JSON.parse(readFileSync(path, "utf8")),
      source: { kind: "a-newer-kind", value: "2.0.0" },
    });
    writeFileSync(path, newer);

    // The read after the restore still refuses the record, as it did before.
    await expect(reconcileHostStage(ENV)).rejects.toMatchObject({
      code: "E_HOST_INSTALL_RECORD_INVALID",
    });

    expect(readFileSync(path, "utf8")).toBe(newer);
    expect(existsSync(aside)).toBe(true);
    expect(warnings()).toEqual([LEFT_AS_THEY_ARE]);
  });

  it("skips a held backup and restores an older compatible copy without sweeping either", async () => {
    const older = await writeAttestedAside("1.0.0", 1000);
    writeFileSync(
      join(older, "version.json"),
      JSON.stringify({ teamCustody: 1 }),
    );
    const newer = await writeAttestedAside("2.0.0", 2000);
    writeFileSync(join(hostHomeFor(ENV), "team-recovery.json"), "{");
    await expect(
      restoreInstallFromAside(ENV, testMutationVerifier, "preserve"),
    ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });
    await reconcileHostStage(ENV);
    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    expect(existsSync(join(newer, "install.json"))).toBe(true);
    await reconcileHostStage(ENV);
    expect(existsSync(join(newer, "install.json"))).toBe(true);
    rmSync(join(hostHomeFor(ENV), "team-recovery.json"));
    await reconcileHostStage(ENV);
    expect(existsSync(newer)).toBe(false);
  });

  it.each(["rename retry", "unlink", "recursive removal"])(
    "leaves a backup in place when recovery begins before cleanup via %s",
    async (edge) => {
      const aside = await writeAttestedAside("1.0.0", 1000);
      await writeAttestedInstall("2.0.0");
      const journal = join(hostHomeFor(ENV), "team-recovery.json");
      const record = join(aside, "install.json");
      const original = readFileSync(record);
      mocks.beforeRename = (path) => {
        if (path !== aside) return;
        mocks.beforeRename = null;
        if (edge !== "recursive removal") writeFileSync(journal, "{");
        throw Object.assign(new Error("rename blocked"), {
          code: edge === "rename retry" ? "EBUSY" : "EIO",
        });
      };
      if (edge === "recursive removal") {
        mocks.beforeUnlink = (path) => {
          if (path !== record) return;
          writeFileSync(journal, "{");
          throw Object.assign(new Error("unlink blocked"), { code: "EIO" });
        };
      }
      await reconcileHostStage(ENV);
      expect(existsSync(journal)).toBe(true);
      expect(readFileSync(record)).toEqual(original);
    },
  );

  it("keeps a backup with an unreadable record while held, then sweeps it on recovery", async () => {
    const aside = await writeAttestedAside("1.0.0", 1000);
    await writeAttestedInstall("2.0.0");
    const journal = join(hostHomeFor(ENV), "team-recovery.json");
    writeFileSync(journal, "{");
    writeFileSync(join(aside, "install.json"), "{");
    await reconcileHostStage(ENV);
    expect(existsSync(join(aside, "install.json"))).toBe(true);
    writeFileSync(journal, JSON.stringify({ state: { kind: "active" } }));
    await reconcileHostStage(ENV);
    expect(existsSync(aside)).toBe(false);
  });

  it("keeps the stage when the only backup is held and the install is missing", async () => {
    const aside = await writeAttestedAside("1.0.0", 1000);
    const stage = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    writeFileSync(join(hostHomeFor(ENV), "team-recovery.json"), "{");
    await expect(
      restoreInstallFromAside(ENV, testMutationVerifier, "preserve"),
    ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });
    const held = await reconcileHostStage(ENV);
    await expect(requireSafeStageMutation(ENV, held)).rejects.toMatchObject({
      code: "E_HOST_STORE_FORMAT_FLOOR",
    });
    expect(existsSync(join(aside, "install.json"))).toBe(true);
    expect(existsSync(join(stagedDirFor(ENV), stage.executablePath))).toBe(
      true,
    );
  });

  it.each(["before restore", "during restore"])(
    "keeps the damaged install, backup and stage when recovery begins %s",
    async (edge) => {
      const aside = await writeAttestedAside("1.0.0", 1000);
      await writeAttestedInstall("2.0.0");
      const install = installDirFor(ENV);
      truncateExecutable(install);
      const stage = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
      const journal = join(hostHomeFor(ENV), "team-recovery.json");
      if (edge === "before restore") writeFileSync(journal, "{");
      else {
        await restoreInstallFromAside(
          ENV,
          async () => {
            if (!existsSync(install)) writeFileSync(journal, "{");
          },
          "newest-whole",
        );
        expect(existsSync(journal)).toBe(true);
      }
      const result = await reconcileHostStage(ENV);
      expect(result.targetMissingRecovered).toBe(false);
      expect(readFileSync(join(install, "traycer-host"), "utf8")).toBe("bin");
      expect(readFileSync(join(aside, "traycer-host"), "utf8")).toBe("binary");
      expect(existsSync(join(stagedDirFor(ENV), stage.executablePath))).toBe(
        true,
      );
    },
  );

  it("restores the earlier install over a record that was cut in half", async () => {
    await writeAttestedAside("1.0.0", 1000);
    await writeAttestedInstall("2.0.0");
    const path = join(installDirFor(ENV), "install.json");
    const whole = readFileSync(path, "utf8");
    writeFileSync(path, whole.slice(0, whole.length / 2));

    const result = await reconcileHostStage(ENV);

    expect(result.targetMissingRecovered).toBe(true);
    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
  });

  it("passes over an unreadable newest aside for a whole one before it", async () => {
    await writeAttestedAside("1.0.0", 1000);
    const unreadAside = await writeAttestedAside("2.0.0", 2000);
    refuseExecutable(unreadAside);
    await writeAttestedInstall("3.0.0");
    truncateExecutable(installDirFor(ENV));

    const result = await reconcileHostStage(ENV);

    expect(result.targetMissingRecovered).toBe(true);
    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    expect(existsSync(unreadAside)).toBe(true);

    unreadable.clear();
    await reconcileHostStage(ENV);

    expect(existsSync(unreadAside)).toBe(false);
  });

  it.each([
    {
      damage: "a folder in place of install.json",
      apply: (installDir: string): void => {
        rmSync(join(installDir, "install.json"));
        mkdirSync(join(installDir, "install.json"));
      },
    },
    {
      damage: "a file in place of install/",
      apply: (installDir: string): void => {
        rmSync(installDir, { recursive: true });
        writeFileSync(installDir, "not a folder");
      },
    },
  ])("restores the whole earlier install over $damage", async ({ apply }) => {
    await writeAttestedAside("1.0.0", 1000);
    await writeAttestedInstall("2.0.0");
    apply(installDirFor(ENV));

    const result = await reconcileHostStage(ENV);

    expect(result.targetMissingRecovered).toBe(true);
    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    expect(readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8")).toBe(
      "binary",
    );
  });

  it("leaves the staged tree and unreadable install aside when install recovery is unresolved", async () => {
    const aside = await writeAttestedAside("1.0.0", 1000);
    refuseExecutable(aside);
    await writeAttestedInstall("2.0.0");
    truncateExecutable(installDirFor(ENV));

    const stage = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    const stageAside = stagedDirFor(ENV) + ".old-2000";
    await writeStagedAt(stageAside, "3.0.0", {});

    const result = await reconcileHostStage(ENV);
    await expect(requireSafeStageMutation(ENV, result)).rejects.toMatchObject({
      code: "E_HOST_INSTALL_RECORD_INVALID",
    });

    expect(result.stageDeletedReason).toBeNull();
    expect(
      readFileSync(join(stagedDirFor(ENV), stage.executablePath), "utf8"),
    ).toBe("binary");
    expect(readFileSync(join(stageAside, "traycer-host"), "utf8")).toBe(
      "binary",
    );
    expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
    expect(readFileSync(join(aside, "traycer-host"), "utf8")).toBe("binary");
    expect(warnings()).toEqual([LEFT_AS_THEY_ARE]);
  });

  it("takes an attested hash that is no hash for none", async () => {
    await writeAttestedAside("1.0.0", 1000);
    const path = join(`${installDirFor(ENV)}.old-1000`, "install.json");
    writeFileSync(
      path,
      JSON.stringify({
        ...JSON.parse(readFileSync(path, "utf8")),
        executableSha256: "not-a-hash",
      }),
    );

    const result = await reconcileHostStage(ENV);

    expect(result.targetMissingRecovered).toBe(true);
  });

  it("restores install/ from install.old-* before the orphan rule runs, keeping a still-newer stage", async () => {
    await writeInstall("1.0.0", {});
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    // Simulate the crash window between rename-aside and commit: install/
    // is moved aside and never renamed back in.
    const asideDir = `${installDirFor(ENV)}.old-${Date.now()}`;
    renameSync(installDirFor(ENV), asideDir);
    expect(existsSync(installDirFor(ENV))).toBe(false);

    const result = await reconcileHostStage(ENV);

    expect(result.targetMissingRecovered).toBe(true);
    expect(existsSync(installDirFor(ENV))).toBe(true);
    // Had the orphan rule run BEFORE recovery, the still-valid 1.5.0 stage
    // would have been wrongly deleted as "no install record".
    expect(result.stageDeletedReason).toBeNull();
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
  });

  it("keeps the staged executable when the only install.old-* executable cannot be read", async () => {
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    const asideDir = await writeAttestedAside("1.0.0", 1000);
    refuseExecutable(asideDir);

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBeNull();
    expect(existsSync(join(stagedDirFor(ENV), "traycer-host"))).toBe(true);
    expect(existsSync(asideDir)).toBe(true);
  });

  it("does not recover install/ from an aside whose platform/arch doesn't match this machine", async () => {
    await writeInstall("1.0.0", {
      platform: currentInstallPlatform() === "win32" ? "linux" : "win32",
    });
    renameSync(installDirFor(ENV), `${installDirFor(ENV)}.old-${Date.now()}`);

    const result = await reconcileHostStage(ENV);
    expect(result.targetMissingRecovered).toBe(false);
    expect(existsSync(installDirFor(ENV))).toBe(false);
  });

  it("puts the good earlier install back over a truncated one", async () => {
    await writeAttestedAside("1.0.0", 1000);
    await writeAttestedInstall("2.0.0");
    truncateExecutable(installDirFor(ENV));

    const result = await reconcileHostStage(ENV);

    expect(result.targetMissingRecovered).toBe(true);
    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    expect(readFileSync(join(installDirFor(ENV), "traycer-host"), "utf8")).toBe(
      "binary",
    );
  });

  it("keeps the damaged install until the earlier one is in its place", async () => {
    const aside = await writeAttestedAside("1.0.0", 1000);
    await writeAttestedInstall("2.0.0");
    truncateExecutable(installDirFor(ENV));
    // The restore fails between its two renames.
    mocks.forceRenameFailureForPath = aside;

    await expect(reconcileHostStage(ENV)).rejects.toThrow(
      "simulated rename failure",
    );

    const dead = readdirSync(hostHomeFor(ENV)).filter((name) =>
      name.startsWith("install.dead-"),
    );
    expect(dead).toHaveLength(1);
    expect(
      readFileSync(join(hostHomeFor(ENV), dead[0], "traycer-host"), "utf8"),
    ).toBe("bin");
    expect(existsSync(join(aside, "traycer-host"))).toBe(true);
  });

  it("passes over a damaged newest aside for the one before it", async () => {
    await writeAttestedAside("1.0.0", 1000);
    truncateExecutable(await writeAttestedAside("2.0.0", 2000));

    const result = await reconcileHostStage(ENV);

    expect(result.targetMissingRecovered).toBe(true);
    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
  });

  it("moves nothing into install/ when every aside is damaged", async () => {
    truncateExecutable(await writeAttestedAside("1.0.0", 1000));
    truncateExecutable(await writeAttestedAside("2.0.0", 2000));

    const result = await reconcileHostStage(ENV);

    expect(result.targetMissingRecovered).toBe(false);
    expect(existsSync(installDirFor(ENV))).toBe(false);
  });

  it("keeps a whole install and sweeps the earlier ones", async () => {
    const aside = await writeAttestedAside("1.0.0", 1000);
    await writeAttestedInstall("2.0.0");

    const result = await reconcileHostStage(ENV);

    expect(result.targetMissingRecovered).toBe(false);
    expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
    expect(existsSync(aside)).toBe(false);
  });

  it("sweeps install.old-* trash once the target exists", async () => {
    await writeInstall("1.0.0", {});
    const staleTrash = `${installDirFor(ENV)}.old-${Date.now() - 1000}`;
    mkdirSync(staleTrash, { recursive: true });

    const result = await reconcileHostStage(ENV);

    expect(result.installTrashSwept).toBe(true);
    expect(existsSync(staleTrash)).toBe(false);
  });

  it("deletes a stage with a malformed sidecar", async () => {
    await writeInstall("1.0.0", {});
    const stagedDir = stagedDirFor(ENV);
    mkdirSync(stagedDir, { recursive: true });
    writeFileSync(join(stagedDir, "staged.json"), "{not valid json");

    const result = await reconcileHostStage(ENV);
    expect(result.stageDeletedReason).toBe("invalid-sidecar");
    expect(existsSync(stagedDir)).toBe(false);
  });

  it("deletes a stage whose platform/arch doesn't match this machine", async () => {
    await writeInstall("1.0.0", {});
    // A structurally VALID platform value that simply isn't this
    // machine's - distinct from "invalid-sidecar", which covers a
    // platform string the schema doesn't even recognize.
    const foreignPlatform =
      currentInstallPlatform() === "win32" ? "linux" : "win32";
    await writeStagedAt(stagedDirFor(ENV), "2.0.0", {
      platform: foreignPlatform,
    });

    const result = await reconcileHostStage(ENV);
    expect(result.stageDeletedReason).toBe("platform-arch-mismatch");
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
  });

  it("finds neither a stage nor its asides beneath a non-directory", async () => {
    const initial = await reconcileHostStage(ENV);
    mkdirSync(join(sandboxRoot, "host"), { recursive: true });
    writeFileSync(hostHomeFor(ENV), "not a directory");
    await expect(
      requireSafeStageMutation(ENV, { ...initial, stageChecked: false }),
    ).resolves.toBeUndefined();
  });

  it("discards a stage when a file blocks the path to the executable", async () => {
    await writeInstall("1.0.0", {});
    const dir = stagedDirFor(ENV);
    await writeStagedAt(dir, "2.0.0", { executablePath: "bin/traycer-host" });
    writeFileSync(join(dir, "bin"), "not a directory");
    const result = await reconcileHostStage(ENV);
    expect(result.stageDeletedReason).toBe("executable-missing");
    expect(existsSync(dir)).toBe(false);
  });

  it("recovers a valid aside when a regular file occupies the stage directory", async () => {
    await writeInstall("1.0.0", {});
    const dir = stagedDirFor(ENV);
    await writeStagedAt(`${dir}.old-123`, "2.0.0", {});
    writeFileSync(dir, "not a directory");
    const result = await reconcileHostStage(ENV);
    expect(result.stagedAsideOutcome).toBe("restored");
    expect(await readHostStagedRecord(ENV)).toMatchObject({ version: "2.0.0" });
  });

  it("deletes a stage whose executable is missing", async () => {
    await writeInstall("1.0.0", {});
    const stagedDir = stagedDirFor(ENV);
    mkdirSync(stagedDir, { recursive: true });
    await writeHostStagedRecordAt(stagedDir, {
      schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
      stageId: "test-stage-id",
      version: "2.0.0",
      runtimeVersion: null,
      archiveSha256: "b".repeat(64),
      sizeBytes: 1,
      source: { kind: "registry", value: "2.0.0" },
      signatureKeyId: "test-key",
      signatureVerifiedAt: new Date().toISOString(),
      executablePath: "traycer-host",
      platform: currentInstallPlatform(),
      arch: currentInstallArch(),
      executableSha256: null,
    });
    // Deliberately never write the executable file itself.

    const result = await reconcileHostStage(ENV);
    expect(result.stageDeletedReason).toBe("executable-missing");
  });

  it("deletes a stage whose version is stale or equal to the installed version", async () => {
    await writeInstall("2.0.0", {});
    await writeStagedAt(stagedDirFor(ENV), "2.0.0", {});
    const result = await reconcileHostStage(ENV);
    expect(result.stageDeletedReason).toBe("stale-or-equal-version");
  });

  it("deletes a stage whose version is not valid SemVer as invalid-sidecar", async () => {
    // The staged (registry) side of the version domain must always be
    // valid SemVer - a non-parseable staged version is corrupt/foreign
    // data, not a legitimate incomparable case (that policy applies only
    // to the installed side - see the incomparable-INSTALLED test above).
    await writeInstall("1.0.0", {});
    await writeStagedAt(stagedDirFor(ENV), "not-a-version", {});
    const result = await reconcileHostStage(ENV);
    expect(result.stageDeletedReason).toBe("invalid-sidecar");
  });

  it("deletes an orphan stage with no install record at all", async () => {
    await writeStagedAt(stagedDirFor(ENV), "2.0.0", {});
    const result = await reconcileHostStage(ENV);
    expect(result.stageDeletedReason).toBe("orphan-no-install-record");
  });

  it("keeps a valid stage strictly newer than the installed version", async () => {
    await writeInstall("1.0.0", {});
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    const result = await reconcileHostStage(ENV);
    expect(result.stageDeletedReason).toBeNull();
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
  });

  it("does not delete a valid stage on the version rule alone when the INSTALLED version is incomparable", async () => {
    // Incomparability is a policy reserved for the installed side only -
    // the staged (registry) side must always be valid SemVer (see the
    // "invalid-sidecar" tests below), so this exercises the legitimate
    // incomparable case: a local-file install with a genuinely
    // SemVer-valid stage sitting alongside it.
    await writeInstall("local-custom-build-2026", {});
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    const result = await reconcileHostStage(ENV);
    expect(result.stageDeletedReason).toBeNull();
  });

  it("deletes staged.old-* asides when staged/ still exists (pure litter)", async () => {
    await writeInstall("1.0.0", {});
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    const asideDir = `${stagedDirFor(ENV)}.old-${Date.now()}`;
    mkdirSync(asideDir, { recursive: true });

    const result = await reconcileHostStage(ENV);
    expect(result.stagedAsideOutcome).toBe("deleted");
    expect(existsSync(asideDir)).toBe(false);
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
  });

  it("restores staged/ from a valid staged.old-* aside when staged/ is missing", async () => {
    await writeInstall("1.0.0", {});
    const asideDir = `${stagedDirFor(ENV)}.old-${Date.now()}`;
    await writeStagedAt(asideDir, "1.5.0", {});

    const result = await reconcileHostStage(ENV);
    expect(result.stagedAsideOutcome).toBe("restored");
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
    expect(existsSync(asideDir)).toBe(false);
  });

  it("sweeps an invalid staged.old-* aside when staged/ is missing and no candidate is valid", async () => {
    await writeInstall("1.0.0", {});
    const asideDir = `${stagedDirFor(ENV)}.old-${Date.now()}`;
    mkdirSync(asideDir, { recursive: true });
    writeFileSync(join(asideDir, "staged.json"), "{not valid json");

    const result = await reconcileHostStage(ENV);
    expect(result.stagedAsideOutcome).toBe("deleted");
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
    expect(existsSync(asideDir)).toBe(false);
  });

  it("re-evaluates a step-4-restored aside against step 3 and deletes it again within the same pass if it fails", async () => {
    // The aside is structurally VALID (step 4's own lighter check would
    // happily restore it: parseable sidecar, matching platform/arch,
    // executable present) but its version is stale against the CURRENT
    // installed version - a rule step 4 doesn't itself apply. One
    // reconcile pass must not end with a restored stage that violates
    // step 3.
    await writeInstall("2.0.0", {});
    const asideDir = `${stagedDirFor(ENV)}.old-${Date.now()}`;
    await writeStagedAt(asideDir, "2.0.0", {});

    const result = await reconcileHostStage(ENV);
    expect(result.stagedAsideOutcome).toBe("restored");
    expect(result.stageDeletedReason).toBe("stale-or-equal-version");
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
  });

  it("never restores an aside whose sidecar was removed but the rest of the directory is intact (partial-delete litter)", async () => {
    // Simulates the exact failure mode the sidecar-first deletion order
    // guards against: the sidecar unlink succeeded, but the subsequent
    // best-effort recursive removal did not (a lock, a transient error),
    // leaving the rest of the aside - including the "executable" -
    // fully intact. Without a sidecar, this candidate must never be
    // mistaken for a valid stage and restored.
    await writeInstall("1.0.0", {});
    const asideDir = `${stagedDirFor(ENV)}.old-${Date.now()}`;
    const record = await writeStagedAt(asideDir, "1.5.0", {});
    rmSync(join(asideDir, "staged.json"));
    expect(existsSync(join(asideDir, record.executablePath))).toBe(true);

    const result = await reconcileHostStage(ENV);
    expect(result.stagedAsideOutcome).not.toBe("restored");
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
  });

  it("invalidates a pure-litter aside even when the sidecar unlink AND the recursive removal both fail", async () => {
    // Leave the rename real. Moving to `.dead-*` first prevents restoration
    // even if an open Windows handle blocks both unlink and rm.
    await writeInstall("1.0.0", {});
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    const asideDir = `${stagedDirFor(ENV)}.old-${Date.now()}`;
    mkdirSync(asideDir, { recursive: true });
    writeFileSync(join(asideDir, "staged.json"), '{"version":"1.0.0"}');
    mocks.forceUnlinkFailureForPath = join(asideDir, "staged.json");
    mocks.forceRmFailureForPath = asideDir;

    const result = await reconcileHostStage(ENV);
    expect(result.stagedAsideOutcome).toBe("deleted");
    expect(existsSync(asideDir)).toBe(false);

    // Not restorable by a SUBSEQUENT reconcile either: the candidate no
    // longer exists under the `.old-*` prefix `reconcileStagedAside`
    // scans for, so even if `staged/` were removed and reconcile ran
    // again, there is nothing left to find.
    rmSync(stagedDirFor(ENV), { recursive: true, force: true });
    const second = await reconcileHostStage(ENV);
    expect(second.stagedAsideOutcome).toBe("none");
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
  });

  it("sweeps a .dead-* aside sibling even when there are no .old-* candidates at all", async () => {
    // `.dead-*` is what `invalidateStagedAsideDir`'s layer-1 rename
    // leaves behind - a structurally different prefix `.old-*` scanning
    // never matches, so it can only be cleaned up by the unconditional
    // sweep in `reconcileHostStage`, never by a call site nested inside
    // `reconcileStagedAside`'s own pure-litter branch. No `.old-*`
    // candidates at all is the ORDINARY case once a prior pass has
    // already invalidated them.
    await writeInstall("1.0.0", {});
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    const deadDir = `${stagedDirFor(ENV)}.dead-${Date.now()}`;
    mkdirSync(deadDir, { recursive: true });
    writeFileSync(join(deadDir, "leftover.txt"), "litter");

    const result = await reconcileHostStage(ENV);
    expect(result.stagedAsideOutcome).toBe("none");
    expect(existsSync(deadDir)).toBe(false);
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
  });

  it("purges canonical staged bytes and every recoverable aside without letting reconcile restore one", async () => {
    await writeInstall("1.0.0", {});
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    const asideDir = `${stagedDirFor(ENV)}.old-${Date.now()}`;
    renameSync(stagedDirFor(ENV), asideDir);
    await writeStagedAt(stagedDirFor(ENV), "1.6.0", {});

    await purgeHostStage(ENV, null, testMutationVerifier);

    expect(existsSync(stagedDirFor(ENV))).toBe(false);
    expect(existsSync(asideDir)).toBe(false);
    const reconciled = await reconcileHostStage(ENV);
    expect(reconciled.stagedAsideOutcome).toBe("none");
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
  });

  it("does not report a yanked stage purged when every invalidation layer leaves a recoverable aside", async () => {
    await writeInstall("1.0.0", {});
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    const asideDir = `${stagedDirFor(ENV)}.old-${Date.now()}`;
    await writeStagedAt(asideDir, "1.5.0", {});
    mocks.forceRenameFailureForPath = asideDir;
    mocks.forceUnlinkFailureForPath = join(asideDir, "staged.json");
    mocks.forceRmFailureForPath = asideDir;

    await expect(
      purgeHostStage(ENV, null, testMutationVerifier),
    ).rejects.toThrow("Could not invalidate every recoverable staged aside");
    expect(existsSync(asideDir)).toBe(true);

    mocks.forceRenameFailureForPath = null;
    mocks.forceUnlinkFailureForPath = null;
    mocks.forceRmFailureForPath = null;
    const reconciled = await reconcileHostStage(ENV);
    expect(reconciled.stagedAsideOutcome).toBe("restored");
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
  });

  it("keeps a replacement stage when the expected yanked-stage fingerprint is stale", async () => {
    await writeInstall("1.0.0", {});
    await writeStagedAt(stagedDirFor(ENV), "1.8.0", { stageId: "stage-b" });

    const outcome = await purgeHostStage(ENV, "stage-a", testMutationVerifier);

    expect(outcome).toEqual({
      outcome: "stage-fingerprint-mismatch",
      purged: false,
      actualStageFingerprint: "stage-b",
    });
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
  });

  it("reports the installed record is still readable after reconcile", async () => {
    const written = await writeInstall("1.0.0", {});
    await reconcileHostStage(ENV);
    const read = await readHostInstallRecord(ENV);
    expect(read?.version).toBe(written.version);
  });
});

describe("reconcileHostStage countersignature evidence", () => {
  let originalMldsaPubkeys: readonly string[];

  beforeEach(async () => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-stage-mldsa-test-"));
    osHome.current = sandboxRoot;
    originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
    config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
    await writeInstall("1.0.0", {});
  });

  afterEach(() => {
    mocks.readdirFailurePath = null;
    mocks.readdirFailureSkips = 0;
    mocks.accessFailurePath = null;
    mocks.statFailurePath = null;
    mocks.evidenceReadLimit = null;
    mocks.evidenceCloseFails = false;
    config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  function writeEvidence(stageId: string, archiveSha256: string | null): void {
    writeFileSync(
      join(stagedDirFor(ENV), "staged.mldsa.json"),
      JSON.stringify({ stageId, archiveSha256 }),
    );
  }

  it.each([
    ["there is none", null],
    ["it names another stage", "other-stage-id"],
  ])("deletes a registry stage when %s", async (_name, evidenceStageId) => {
    const record = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    if (evidenceStageId !== null) {
      writeEvidence(evidenceStageId, record.archiveSha256);
    }

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBe("missing-countersignature");
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
  });

  // An archive chooses what its own tree holds, so these stand where the
  // installer's evidence would, over a stage an older CLI recorded.
  async function deletesStageWithLinkedEvidence(
    link: typeof linkSync,
  ): Promise<void> {
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    link(
      join(stagedDirFor(ENV), "staged.json"),
      join(stagedDirFor(ENV), "staged.mldsa.json"),
    );

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBe("missing-countersignature");
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
  }

  it.skipIf(process.platform === "win32")(
    "deletes a stage whose evidence is a symlink to staged.json",
    () => deletesStageWithLinkedEvidence(symlinkSync),
  );

  it("deletes a stage whose evidence is a hard link to staged.json", () =>
    deletesStageWithLinkedEvidence(linkSync));

  it("deletes a stage whose evidence carries an extra key", async () => {
    const record = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    writeFileSync(
      join(stagedDirFor(ENV), "staged.mldsa.json"),
      JSON.stringify({
        stageId: record.stageId,
        archiveSha256: record.archiveSha256,
        extra: true,
      }),
    );

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBe("missing-countersignature");
  });

  it.skipIf(process.platform === "win32")(
    "refuses to write evidence through an entry already at its name",
    async () => {
      const record = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
      const executable = join(stagedDirFor(ENV), record.executablePath);
      symlinkSync(executable, join(stagedDirFor(ENV), "staged.mldsa.json"));

      await expect(
        writeStageCountersignatureEvidence(stagedDirFor(ENV), record),
      ).rejects.toMatchObject({ code: "E_HOST_INSTALL_FAILED" });
      expect(readFileSync(executable, "utf8")).toBe("binary");
    },
  );

  it("restores an older aside with evidence over a newer one without", async () => {
    const stagedDir = stagedDirFor(ENV);
    const older = `${stagedDir}.old-${Date.now() - 1000}`;
    const newer = `${stagedDir}.old-${Date.now()}`;
    const record = await writeStagedAt(older, "1.5.0", { stageId: "older" });
    writeFileSync(
      join(older, "staged.mldsa.json"),
      JSON.stringify({
        stageId: record.stageId,
        archiveSha256: record.archiveSha256,
      }),
    );
    await writeStagedAt(newer, "1.6.0", { stageId: "newer" });

    const result = await reconcileHostStage(ENV);

    expect(result.stagedAsideOutcome).toBe("restored");
    expect(result.stageDeletedReason).toBeNull();
    expect(
      JSON.parse(readFileSync(join(stagedDir, "staged.mldsa.json"), "utf8")),
    ).toMatchObject({ stageId: "older" });
  });

  // chmod cannot make a file unreadable to root, nor on Windows.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "keeps a stage whose evidence cannot be read, and trusts it once it can",
    async () => {
      const record = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
      writeEvidence("test-stage-id", record.archiveSha256);
      const evidencePath = join(stagedDirFor(ENV), "staged.mldsa.json");
      chmodSync(evidencePath, 0o000);

      const result = await reconcileHostStage(ENV);

      expect(result.stageDeletedReason).toBeNull();
      expect(existsSync(join(stagedDirFor(ENV), "staged.json"))).toBe(true);
      expect(existsSync(evidencePath)).toBe(true);
      await expect(readHostStagedRecord(ENV)).rejects.toMatchObject({
        code: "E_HOST_INSTALL_RECORD_INVALID",
      });

      chmodSync(evidencePath, 0o600);
      expect((await reconcileHostStage(ENV)).stageDeletedReason).toBeNull();
      expect((await readHostStagedRecord(ENV))?.stageId).toBe("test-stage-id");
    },
  );

  // An aside left by an interrupted rename, countersigned, one version up.
  async function writeCountersignedAside(
    age: number,
    version: string,
    stageId: string,
  ): Promise<string> {
    const aside = `${stagedDirFor(ENV)}.old-${Date.now() - age}`;
    const record = await writeStagedAt(aside, version, { stageId });
    writeFileSync(
      join(aside, "staged.mldsa.json"),
      JSON.stringify({ stageId, archiveSha256: record.archiveSha256 }),
    );
    return aside;
  }

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "restores a sole aside whose evidence cannot be read, and trusts it once it can",
    async () => {
      const aside = await writeCountersignedAside(0, "1.5.0", "sole");
      chmodSync(join(aside, "staged.mldsa.json"), 0o000);
      const evidencePath = join(stagedDirFor(ENV), "staged.mldsa.json");

      const result = await reconcileHostStage(ENV);

      expect(result.stagedAsideOutcome).toBe("restored");
      expect(result.stageDeletedReason).toBeNull();
      expect(existsSync(join(stagedDirFor(ENV), "staged.json"))).toBe(true);
      expect(existsSync(evidencePath)).toBe(true);
      await expect(readHostStagedRecord(ENV)).rejects.toMatchObject({
        code: "E_HOST_INSTALL_RECORD_INVALID",
      });

      chmodSync(evidencePath, 0o600);
      expect((await reconcileHostStage(ENV)).stageDeletedReason).toBeNull();
      expect((await readHostStagedRecord(ENV))?.stageId).toBe("sole");
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "restores an older eligible aside over a newer unreadable one",
    async () => {
      await writeCountersignedAside(1000, "1.5.0", "older");
      const newer = await writeCountersignedAside(0, "1.6.0", "newer");
      chmodSync(join(newer, "staged.mldsa.json"), 0o000);

      const result = await reconcileHostStage(ENV);

      expect(result.stagedAsideOutcome).toBe("restored");
      expect((await readHostStagedRecord(ENV))?.stageId).toBe("older");
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "restores a newer unreadable aside over an eligible one that is already installed",
    async () => {
      await writeInstall("1.5.0", {});
      await writeCountersignedAside(1000, "1.5.0", "stale");
      const newer = await writeCountersignedAside(0, "1.6.0", "newer");
      chmodSync(join(newer, "staged.mldsa.json"), 0o000);

      const result = await reconcileHostStage(ENV);

      expect(result.stagedAsideOutcome).toBe("restored");
      expect(result.stageDeletedReason).toBeNull();
      chmodSync(join(stagedDirFor(ENV), "staged.mldsa.json"), 0o600);
      expect((await readHostStagedRecord(ENV))?.stageId).toBe("newer");
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "does not restore an unreadable aside that is older than the install",
    async () => {
      await writeInstall("1.5.0", {});
      const aside = await writeCountersignedAside(0, "1.4.0", "old");
      chmodSync(join(aside, "staged.mldsa.json"), 0o000);

      const result = await reconcileHostStage(ENV);

      expect(result.stagedAsideOutcome).not.toBe("restored");
      expect(existsSync(stagedDirFor(ENV))).toBe(false);
    },
  );

  // The stale aside is the newer by timestamp, so the scan meets it first.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "looks past a newer stale aside to an older unreadable one",
    async () => {
      await writeInstall("1.5.0", {});
      const older = await writeCountersignedAside(1000, "1.6.0", "viable");
      await writeCountersignedAside(0, "1.5.0", "stale");
      chmodSync(join(older, "staged.mldsa.json"), 0o000);

      const result = await reconcileHostStage(ENV);

      expect(result.stagedAsideOutcome).toBe("restored");
      expect(result.stageDeletedReason).toBeNull();
      chmodSync(join(stagedDirFor(ENV), "staged.mldsa.json"), 0o600);
      expect((await readHostStagedRecord(ENV))?.stageId).toBe("viable");
    },
  );

  it("preserves a newer staged aside when its scan fails with EIO", async () => {
    const aside = await writeCountersignedAside(1000, "1.6.0", "newer");
    mocks.readdirFailurePath = hostHomeFor(ENV);
    // Recovery scans for install.old-* under this same parent first.
    mocks.readdirFailureSkips = 1;

    await expect(reconcileHostStage(ENV)).rejects.toMatchObject({
      code: "EIO",
    });

    expect(existsSync(aside)).toBe(true);
    expect(existsSync(stagedDirFor(ENV))).toBe(false);
  });

  it("preserves a canonical stage when checking its directory fails with EIO", async () => {
    const record = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    writeEvidence("test-stage-id", record.archiveSha256);
    mocks.accessFailurePath = stagedDirFor(ENV);

    await expect(reconcileHostStage(ENV)).rejects.toMatchObject({
      code: "EIO",
    });

    expect(existsSync(join(stagedDirFor(ENV), record.executablePath))).toBe(
      true,
    );
  });

  it("looks past a newer stale aside to an older eligible one", async () => {
    await writeInstall("1.5.0", {});
    await writeCountersignedAside(1000, "1.6.0", "viable");
    await writeCountersignedAside(0, "1.5.0", "stale");

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBeNull();
    expect((await readHostStagedRecord(ENV))?.stageId).toBe("viable");
  });

  it("restores the newest aside, stale or not, when no key is baked", async () => {
    config.hostTrustedMldsaPubkeys = [];
    await writeInstall("1.5.0", {});
    await writeCountersignedAside(1000, "1.6.0", "viable");
    await writeCountersignedAside(0, "1.5.0", "stale");

    const result = await reconcileHostStage(ENV);

    expect(result.stagedAsideOutcome).toBe("restored");
    expect(result.stageDeletedReason).toBe("stale-or-equal-version");
  });

  it("reads valid evidence across short reads", async () => {
    const record = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    writeEvidence("test-stage-id", record.archiveSha256);
    mocks.evidenceReadLimit = 8;

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBeNull();
    expect((await readHostStagedRecord(ENV))?.stageId).toBe("test-stage-id");
  });

  it("treats evidence whose handle fails to close as unreadable", async () => {
    const record = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    writeEvidence("test-stage-id", record.archiveSha256);
    mocks.evidenceCloseFails = true;

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBeNull();
    await expect(readHostStagedRecord(ENV)).rejects.toMatchObject({
      code: "E_HOST_INSTALL_RECORD_INVALID",
    });
  });

  it("deletes a stage whose evidence file reads 'unreadable'", async () => {
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    writeFileSync(join(stagedDirFor(ENV), "staged.mldsa.json"), "unreadable");

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBe("missing-countersignature");
  });

  it("deletes a stage whose correct evidence is padded past 1024 bytes", async () => {
    const record = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    writeFileSync(
      join(stagedDirFor(ENV), "staged.mldsa.json"),
      `${JSON.stringify({
        stageId: record.stageId,
        archiveSha256: record.archiveSha256,
      })}${" ".repeat(1024)}`,
    );

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBe("missing-countersignature");
  });

  it.skipIf(process.platform === "win32")(
    "deletes a stage with a FIFO at the evidence name without waiting on it",
    async () => {
      await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
      execFileSync("mkfifo", [join(stagedDirFor(ENV), "staged.mldsa.json")]);

      const result = await reconcileHostStage(ENV);

      expect(result.stageDeletedReason).toBe("missing-countersignature");
    },
  );

  it("keeps a stage whose evidence matches its record", async () => {
    const record = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    writeEvidence("test-stage-id", record.archiveSha256);

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBeNull();
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
  });

  it("preserves a valid stage when stat of its executable fails with EIO", async () => {
    const record = await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});
    writeEvidence("test-stage-id", record.archiveSha256);
    const executable = join(stagedDirFor(ENV), record.executablePath);
    mocks.statFailurePath = executable;

    await expect.soft(reconcileHostStage(ENV)).rejects.toMatchObject({
      code: "EIO",
    });
    expect(existsSync(executable)).toBe(true);
  });

  it("keeps a stage without evidence when no key is baked", async () => {
    config.hostTrustedMldsaPubkeys = [];
    await writeStagedAt(stagedDirFor(ENV), "1.5.0", {});

    const result = await reconcileHostStage(ENV);

    expect(result.stageDeletedReason).toBeNull();
    expect(existsSync(stagedDirFor(ENV))).toBe(true);
  });
});
