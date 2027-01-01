import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { PathLike } from "node:fs";
import { join, sep } from "node:path";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { __setBootIdForTest } from "@traycer/protocol/config/boot-id";
import {
  withUpdateContender,
  type HostUpdateAttemptRecord,
} from "@traycer-clients/shared/host-update";
import { updateAttemptRecordPath } from "@traycer-clients/shared/host-update/paths";
import type { LogFields, ILogger } from "../../logger";
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
} from "../../manifest/host-install";
import { hostHomeDir, hostInstallDir, hostStagedDir } from "../../store/paths";
import {
  dropStageOfCutOffUpdate,
  restoreInstallOfCutOffUpdate,
} from "../cut-off-update";

const testHome = await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  return usePrivateHome();
});

// What happens around the restore: reads of one path refused a number of
// times, as by a program that holds it for a moment, and something done once
// the update lock is won.
const meanwhile = vi.hoisted(() => ({
  refusedPath: "",
  refusals: 0,
  onLockWon: null as (() => Promise<void>) | null,
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    createReadStream: (path: PathLike) => {
      const stream = actual.createReadStream(path);
      if (String(path) === meanwhile.refusedPath && meanwhile.refusals > 0) {
        meanwhile.refusals -= 1;
        stream.destroy(
          Object.assign(new Error("simulated read refusal"), {
            code: "EBUSY",
          }),
        );
      }
      return stream;
    },
  };
});
vi.mock("../update-contender", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../update-contender")>();
  const withCliUpdateContender: typeof actual.withCliUpdateContender = (
    options,
    run,
  ) =>
    actual.withCliUpdateContender(options, async (...held) => {
      await meanwhile.onLockWon?.();
      return run(...held);
    });
  return { ...actual, withCliUpdateContender };
});

const ENV = "production";
const TARGET = "2.0.0";

interface LogLine {
  readonly level: "info" | "warn";
  readonly message: string;
  readonly fields: LogFields;
}

let lines: LogLine[] = [];
const logger: ILogger = {
  debug: () => undefined,
  info: (message, fields) => {
    lines.push({ level: "info", message, fields });
  },
  warn: (message, fields) => {
    lines.push({ level: "warn", message, fields });
  },
  error: () => undefined,
};

beforeAll(() => {
  if (!hostHomeDir(ENV).startsWith(testHome + sep)) {
    throw new Error("these tests move install folders: no temporary home");
  }
});

beforeEach(() => {
  lines = [];
  mkdirSync(hostHomeDir(ENV), { recursive: true });
  __setBootIdForTest("boot-b");
});

afterEach(() => {
  __setBootIdForTest(undefined);
  meanwhile.refusedPath = "";
  meanwhile.refusals = 0;
  meanwhile.onLockWon = null;
  rmSync(hostHomeDir(ENV), { recursive: true, force: true });
});

function writeRecord(overrides: Partial<HostUpdateAttemptRecord>): string {
  const record: HostUpdateAttemptRecord = {
    schemaVersion: 2,
    attemptId: "attempt-1",
    generation: 1,
    sequence: 1,
    trigger: "manual",
    targetVersion: TARGET,
    phase: "applying",
    execution: "active",
    continuation: null,
    progress: null,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    completedAt: null,
    error: null,
    bootId: "boot-a",
    ...overrides,
  };
  const content = `${JSON.stringify(record)}\n`;
  writeFileSync(updateAttemptRecordPath(hostHomeDir(ENV)), content);
  return content;
}

function recordOnDisk(): string {
  return readFileSync(updateAttemptRecordPath(hostHomeDir(ENV)), "utf8");
}

async function writeInstall(version: string): Promise<void> {
  const executablePath = join(hostInstallDir(ENV), "traycer-host");
  mkdirSync(hostInstallDir(ENV), { recursive: true });
  writeFileSync(executablePath, "binary");
  await writeHostInstallRecord(ENV, {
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
    executableSha256: createHash("sha256").update("binary").digest("hex"),
  });
}

async function writeAside(version: string): Promise<string> {
  await writeInstall(version);
  const aside = `${hostInstallDir(ENV)}.old-1000`;
  renameSync(hostInstallDir(ENV), aside);
  return aside;
}

function truncateExecutable(installDir: string): void {
  writeFileSync(join(installDir, "traycer-host"), "bin");
}

/** Every file below the host home with its content, the lock files aside. */
function installTrees(): Record<string, string> {
  const home = hostHomeDir(ENV);
  const found: Record<string, string> = {};
  for (const top of readdirSync(home)) {
    if (!/^(install|staged)/.test(top)) continue;
    for (const file of readdirSync(join(home, top))) {
      found[`${top}/${file}`] = readFileSync(join(home, top, file), "utf8");
    }
  }
  return found;
}

describe("restoreInstallOfCutOffUpdate", () => {
  it("puts the previous install back where the swap left none", async () => {
    await writeAside("1.0.0");
    const record = writeRecord({});

    await restoreInstallOfCutOffUpdate(ENV, logger);

    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    expect(lines).toEqual([
      {
        level: "info",
        message: expect.stringContaining("put the previous install back"),
        fields: {
          environment: ENV,
          version: "1.0.0",
          replacedVersion: null,
          targetVersion: TARGET,
        },
      },
    ]);
    expect(recordOnDisk()).toBe(record);
  });

  it("restores after a reboot when the executable matches but modules are missing", async () => {
    await writeAside("1.0.0");
    await writeInstall(TARGET);
    writeFileSync(join(hostInstallDir(ENV), "host-main.cjs"), "");
    writeRecord({});
    await restoreInstallOfCutOffUpdate(ENV, logger);
    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
  });

  it("puts the previous install back over a truncated one", async () => {
    await writeAside("1.0.0");
    await writeInstall(TARGET);
    truncateExecutable(hostInstallDir(ENV));
    const record = writeRecord({});

    await restoreInstallOfCutOffUpdate(ENV, logger);

    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    expect(lines).toEqual([
      {
        level: "info",
        message: expect.stringContaining("put the previous install back"),
        fields: {
          environment: ENV,
          version: "1.0.0",
          replacedVersion: TARGET,
          targetVersion: TARGET,
        },
      },
    ]);
    expect(recordOnDisk()).toBe(record);
  });

  it.each([
    [
      "there is only a staging folder",
      async (): Promise<void> => {
        mkdirSync(hostStagedDir(ENV), { recursive: true });
        writeFileSync(join(hostStagedDir(ENV), "traycer-host"), "binary");
      },
    ],
    [
      "the only earlier install is damaged",
      async (): Promise<void> => {
        truncateExecutable(await writeAside("1.0.0"));
      },
    ],
  ])("moves nothing and warns once when %s", async (_label, arrange) => {
    await arrange();
    writeRecord({});
    const before = installTrees();

    await restoreInstallOfCutOffUpdate(ENV, logger);

    expect(installTrees()).toEqual(before);
    expect(lines).toEqual([
      {
        level: "warn",
        message: expect.stringContaining("no usable install"),
        fields: { environment: ENV, targetVersion: TARGET },
      },
    ]);
  });

  /** An aside, and an install whose executable is refused `times` reads. */
  async function refusedInstall(times: number): Promise<void> {
    await writeAside("1.0.0");
    await writeInstall(TARGET);
    writeRecord({});
    meanwhile.refusedPath = join(hostInstallDir(ENV), "traycer-host");
    meanwhile.refusals = times;
  }

  it("moves nothing and says so where the executable cannot be read", async () => {
    await refusedInstall(Number.POSITIVE_INFINITY);
    const before = installTrees();

    await restoreInstallOfCutOffUpdate(ENV, logger);

    expect(installTrees()).toEqual(before);
    expect(lines).toEqual([
      {
        level: "warn",
        message: expect.stringContaining("could not be read"),
        fields: { environment: ENV, targetVersion: TARGET },
      },
    ]);
  });

  // Refused before the lock and again under it, read by the restore itself.
  it("says nothing where the executable reads whole by the time of the restore", async () => {
    await refusedInstall(2);
    const before = installTrees();

    await restoreInstallOfCutOffUpdate(ENV, logger);

    expect(meanwhile.refusals).toBe(0);
    expect(installTrees()).toEqual(before);
    expect(lines).toEqual([]);
  });

  it.each<[string, () => Promise<void>]>([
    [
      "the record turns out to be of this boot",
      async () => {
        writeRecord({ bootId: "boot-b" });
      },
    ],
    ["the lock's holder finished the install", () => writeInstall(TARGET)],
  ])("does nothing when, once the lock is won, %s", async (_label, change) => {
    await writeAside("1.0.0");
    await writeInstall(TARGET);
    truncateExecutable(hostInstallDir(ENV));
    writeRecord({});
    let changed: Record<string, string> = {};
    meanwhile.onLockWon = async () => {
      await change();
      changed = installTrees();
    };

    await restoreInstallOfCutOffUpdate(ENV, logger);

    expect(Object.keys(changed)).not.toEqual([]);
    expect(installTrees()).toEqual(changed);
    expect(lines).toEqual([]);
  });

  // Whoever started this supervisor may hold the lock and be waiting for it.
  // Asking for it here would refuse, so the call returning is the proof.
  it("leaves a whole install alone without asking for the update lock", async () => {
    await writeAside("1.0.0");
    await writeInstall(TARGET);
    writeRecord({});
    const before = installTrees();

    const held = await withUpdateContender(
      {
        hostHomeDir: hostHomeDir(ENV),
        reason: "test-holder",
        waitMs: 0,
        pollIntervalMs: 10,
        admission: "recovery-maintenance",
      },
      () => restoreInstallOfCutOffUpdate(ENV, logger),
    );

    expect(held.kind).toBe("ran");
    expect(installTrees()).toEqual(before);
    expect(lines).toEqual([]);
  });

  it.each<[string, Partial<HostUpdateAttemptRecord>]>([
    ["an applying record of this boot", { bootId: "boot-b" }],
    ["an applying record without a boot id", { bootId: undefined }],
    ["a preparing record of another boot", { phase: "preparing" }],
  ])("moves nothing over %s", async (_label, overrides) => {
    await writeAside("1.0.0");
    writeRecord(overrides);
    const before = installTrees();

    await restoreInstallOfCutOffUpdate(ENV, logger);

    expect(installTrees()).toEqual(before);
    expect(lines).toEqual([]);
  });
});

describe("dropStageOfCutOffUpdate", () => {
  function writeStage(): void {
    for (const dir of [hostStagedDir(ENV), `${hostStagedDir(ENV)}.old-1000`]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "staged.json"), "{}\n");
    }
  }

  it("drops the stage and its asides after another boot", async () => {
    writeStage();
    writeRecord({ phase: "preparing" });

    await dropStageOfCutOffUpdate(ENV);

    expect(existsSync(hostStagedDir(ENV))).toBe(false);
    expect(installTrees()).toEqual({});
  });

  it.each<[string, Partial<HostUpdateAttemptRecord>]>([
    ["an active record of this boot", { bootId: "boot-b" }],
    [
      "a parked record",
      {
        phase: "waiting-for-work",
        execution: "parked",
        continuation: "resume-apply",
      },
    ],
    [
      "a finished record",
      {
        phase: "complete",
        execution: "terminal",
        completedAt: new Date().toISOString(),
      },
    ],
  ])("keeps the stage over %s", async (_label, overrides) => {
    writeStage();
    writeRecord(overrides);
    const before = installTrees();

    await dropStageOfCutOffUpdate(ENV);

    expect(installTrees()).toEqual(before);
  });
});
