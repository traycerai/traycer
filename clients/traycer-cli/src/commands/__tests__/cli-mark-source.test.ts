import { useHome } from "../../../../../scripts/test-home";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Environment } from "../../runner/environment";
import type { CommandContext } from "../../runner/runner";
import type { CliInstallManifest } from "../../manifest/cli-manifest";
import type { WellKnownCliStageOutcome } from "../../store/well-known-cli";
import { CLI_ERROR_CODES } from "../../runner/errors";

// The host discovers the CLI through its well-known slot. Staging the npm
// script there would rely on Node on the service manager’s PATH and put
// JavaScript behind traycer.exe on Windows. Report staging as not applicable
// so callers can warn that the host cannot discover this install.
// Exercise real manifest writes and slot staging under a temporary home.
// Homebrew is the control. Skipping every stage would pass the npm case.

const osHome = vi.hoisted(() => ({ current: "" }));
const sea = vi.hoisted(() => ({ packaged: false }));
vi.mock("node:sea", () => ({ isSea: () => sea.packaged }));
const manifestWriteFault = vi.hoisted(() => ({
  error: null as Error | null,
  competingSlotBytes: null as Buffer | null,
  slotBytesAtFailure: null as Buffer | null,
}));
vi.mock("../../manifest/cli-manifest", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../manifest/cli-manifest")>();
  return {
    ...actual,
    writeCliManifest: async (
      environment: Parameters<typeof actual.writeCliManifest>[0],
      manifest: Parameters<typeof actual.writeCliManifest>[1],
    ) => {
      if (manifestWriteFault.error !== null) {
        manifestWriteFault.slotBytesAtFailure = readFileSync(
          manifest.binaryPath,
        );
        if (manifestWriteFault.competingSlotBytes !== null) {
          writeFileSync(
            manifest.binaryPath,
            manifestWriteFault.competingSlotBytes,
          );
        }
        throw manifestWriteFault.error;
      }
      return actual.writeCliManifest(environment, manifest);
    },
  };
});
vi.mock("../../registry/cli-versions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../registry/cli-versions")>()),
  fetchCliVersions: async () => {
    throw new Error("offline");
  },
}));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

// Each home has its own lock path, so a pass-through suffices here.
const lockMocks = vi.hoisted(() => ({
  calls: [] as Array<{ reason: string }>,
}));
vi.mock("../../store/cli-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/cli-lock")>();
  return {
    ...actual,
    withCliLock: async <T>(
      opts: { reason: string },
      fn: () => Promise<T>,
    ): Promise<T> => {
      lockMocks.calls.push({ reason: opts.reason });
      return fn();
    },
  };
});

let restoreHome: (() => void) | undefined;
const ENVIRONMENT: Environment = "production";
let workHome: string;

function fakeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: ENVIRONMENT,
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    },
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

// Mirrors the `data` shape `writeMarkSource` returns (cli-mark-source.ts) -
// `CommandResult.data` is `unknown` on the wire, and there is no shared
// exported type for a single command's own payload.
interface WriteMarkSourceData {
  readonly previous: CliInstallManifest | null;
  readonly current: CliInstallManifest;
  readonly wellKnown: WellKnownCliStageOutcome;
}

beforeEach(() => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-cli-mark-source-test-"));
  osHome.current = workHome;
  restoreHome = useHome(workHome);
  lockMocks.calls = [];
  manifestWriteFault.error = null;
  manifestWriteFault.competingSlotBytes = null;
  manifestWriteFault.slotBytesAtFailure = null;
  vi.resetModules();
});

afterEach(() => {
  restoreHome?.();
  rmSync(workHome, { recursive: true, force: true });
});

describe("writeMarkSource", () => {
  it("for an npm (interpreter) source, writes the manifest but leaves the well-known slot empty", async () => {
    const { writeMarkSource } = await import("../cli-mark-source");
    const { wellKnownCliBinaryPath } =
      await import("../../store/well-known-cli");
    const { readCliManifest } = await import("../../manifest/cli-manifest");

    const anchoredBinary = join(workHome, "npm-cli-bundle.js");
    writeFileSync(
      anchoredBinary,
      "#!/usr/bin/env node\nconsole.log('npm-distributed CLI bundle');\n",
      { mode: 0o644 },
    );

    const result = await writeMarkSource({
      ctx: fakeCtx(),
      source: "npm",
      binaryPath: anchoredBinary,
      version: "1.4.0",
      reason: "cli-mark-source",
    });

    expect(result.exitCode).toBe(0);
    expect(lockMocks.calls).toEqual([{ reason: "cli-mark-source" }]);

    const data = result.data as WriteMarkSourceData;
    expect(data.previous).toBeNull();
    expect(data.wellKnown.staged).toBe("not-applicable");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    expect(data.wellKnown.wellKnownPath).toBe(wellKnownPath);

    // The primary contract - the manifest - still gets written even though
    // slot staging is skipped.
    expect(data.current.source).toBe("npm");
    expect(data.current.version).toBe("1.4.0");
    expect(data.current.binaryPath).toBe(anchoredBinary);
    const persisted = await readCliManifest(ENVIRONMENT);
    expect(persisted).toEqual(data.current);

    expect(existsSync(wellKnownPath)).toBe(false);

    if (result.human === null) {
      throw new Error("expected human output for a non-json run");
    }
    expect(result.human).toContain("note:");
    expect(result.human).toContain(wellKnownPath);
  });

  // The daemon and services registered against this slot still launch
  // the prior executable. Keep it in place and tell the user.
  it("for an npm source over an EXISTING slot, warns that the prior executable is still what runs", async () => {
    const { writeMarkSource } = await import("../cli-mark-source");
    const { wellKnownCliBinaryPath } =
      await import("../../store/well-known-cli");

    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "previously anchored homebrew executable");

    const anchoredBinary = join(workHome, "npm-cli-bundle.js");
    writeFileSync(
      anchoredBinary,
      "#!/usr/bin/env node\nconsole.log('npm bundle');\n",
      { mode: 0o644 },
    );

    const result = await writeMarkSource({
      ctx: fakeCtx(),
      source: "npm",
      binaryPath: anchoredBinary,
      version: "1.4.0",
      reason: "cli-mark-source",
    });

    const data = result.data as WriteMarkSourceData;
    expect(data.wellKnown.staged).toBe("not-applicable");
    expect(readFileSync(wellKnownPath, "utf8")).toBe(
      "previously anchored homebrew executable",
    );
    if (result.human === null) {
      throw new Error("expected human output for a non-json run");
    }
    expect(result.human).toContain("warning:");
    expect(result.human).toContain("still holds the previously anchored");
    expect(result.human).not.toContain(
      "the service runs the CLI through its interpreter",
    );
  });

  it("for a non-interpreter source (homebrew), writes the manifest AND stages the slot with the anchored binary's bytes", async () => {
    const { writeMarkSource } = await import("../cli-mark-source");
    const { wellKnownCliBinaryPath } =
      await import("../../store/well-known-cli");
    const { readCliManifest } = await import("../../manifest/cli-manifest");

    const anchoredBinary = join(workHome, "homebrew-traycer-binary");
    writeFileSync(anchoredBinary, "pretend-native-executable-bytes", {
      mode: 0o755,
    });

    const result = await writeMarkSource({
      ctx: fakeCtx(),
      source: "homebrew",
      binaryPath: anchoredBinary,
      version: "2.0.0",
      reason: "cli-mark-source",
    });

    expect(result.exitCode).toBe(0);
    expect(lockMocks.calls).toEqual([{ reason: "cli-mark-source" }]);

    const data = result.data as WriteMarkSourceData;
    expect(data.previous).toBeNull();
    expect(data.wellKnown.staged).toBe("staged");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    expect(data.wellKnown.wellKnownPath).toBe(wellKnownPath);

    expect(data.current.source).toBe("homebrew");
    const persisted = await readCliManifest(ENVIRONMENT);
    expect(persisted).toEqual(data.current);

    // This is what makes the npm case above meaningful: a `writeMarkSource`
    // that never staged anything would also pass an "empty slot" assertion.
    // The slot must be a regular-file COPY (never a symlink - see
    // `stageWellKnownCliBinary`'s doc comment) holding exactly the anchored
    // binary's bytes.
    expect(existsSync(wellKnownPath)).toBe(true);
    const slotStat = await lstat(wellKnownPath);
    expect(slotStat.isSymbolicLink()).toBe(false);
    expect(slotStat.isFile()).toBe(true);
    expect(readFileSync(wellKnownPath, "utf8")).toBe(
      readFileSync(anchoredBinary, "utf8"),
    );

    if (result.human === null) {
      throw new Error("expected human output for a non-json run");
    }
    expect(result.human).not.toContain("note:");
    expect(result.human).toBe(
      `marked CLI as homebrew-owned at ${anchoredBinary} (version 2.0.0)`,
    );
  });
});

describe("Windows publication with an unattended task", () => {
  async function setupBootSlot() {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    const execPath = Object.getOwnPropertyDescriptor(process, "execPath");
    if (platform === undefined || execPath === undefined)
      throw new Error("missing process properties");
    const previousPackaged = sea.packaged;
    let windows: typeof import("../../service/platforms/windows") | null = null;
    let restored = false;
    const restore = (): void => {
      if (restored) return;
      restored = true;
      windows?.setWindowsDefinitionDepsForTests(null);
      windows?.setWindowsTaskUserSidReaderForTests(null);
      Object.defineProperty(process, "execPath", execPath);
      Object.defineProperty(process, "platform", platform);
      sea.packaged = previousPackaged;
    };
    try {
      Object.defineProperty(process, "platform", {
        ...platform,
        value: "win32",
      });
      windows = await import("../../service/platforms/windows");
      const { serviceLabelFor } = await import("../../service/label");
      const { wellKnownCliBinaryPath } =
        await import("../../store/well-known-cli");
      const { writeCliManifest, readCliManifest } =
        await import("../../manifest/cli-manifest");
      const slot = wellKnownCliBinaryPath(ENVIRONMENT);
      mkdirSync(dirname(slot), { recursive: true });
      writeFileSync(slot, "installed CLI image");
      const manifest: CliInstallManifest = {
        version: "recorded-build-without-release-order",
        source: "manual",
        binaryPath: slot,
        installedAt: "2026-01-01T00:00:00.000Z",
        pendingUpgrade: null,
      };
      await writeCliManifest(ENVIRONMENT, manifest);
      const sid = "S-1-5-21-1000-2000-3000-1001";
      const xml = windows.buildScheduledTaskXml(
        {
          cli: { command: slot, args: [] },
          label: serviceLabelFor(ENVIRONMENT),
          windowsBootRunLevel: "LeastPrivilege",
        },
        sid,
        true,
      );
      windows.setWindowsTaskUserSidReaderForTests(() => sid);
      windows.setWindowsDefinitionDepsForTests({
        queryTaskXml: async () => ({ kind: "xml", xml }),
        predictCli: async () => {
          throw new Error("unexpected prediction");
        },
        resolveCli: async () => {
          throw new Error("unexpected resolution");
        },
      });
      return {
        slot,
        manifest,
        readManifest: () => readCliManifest(ENVIRONMENT),
        restore,
      };
    } catch (error) {
      restore();
      throw error;
    }
  }

  it("refuses a real re-anchor with incomparable versions and leaves the boot slot and anchor intact", async () => {
    const boot = await setupBootSlot();
    try {
      const { buildCliReAnchorCommand } = await import("../cli-re-anchor");
      const binaryPath = join(workHome, "manual.exe");
      writeFileSync(binaryPath, "different, unauthenticated image");
      await expect(
        buildCliReAnchorCommand({
          binaryPath,
          version: "local-build-without-release-order",
        })(fakeCtx()),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.CLI_UPGRADE_BOOT_TASK_UNSUPPORTED,
      });
      expect(await boot.readManifest()).toEqual(boot.manifest);
      expect(readFileSync(boot.slot, "utf8")).toBe("installed CLI image");
    } finally {
      boot.restore();
    }
  });

  it.each(["missing", "replaced", "present"] as const)(
    "uses the packaged Desktop entry image with boot capability %s",
    async (capability) => {
      const boot = await setupBootSlot();
      try {
        const { buildPublishDesktopSlotCommand } =
          await import("../cli-mark-source");
        const binaryPath = join(workHome, "bundle", "traycer.exe");
        mkdirSync(dirname(binaryPath), { recursive: true });
        const header = Buffer.alloc(68);
        header.write("MZ");
        header.writeUInt32LE(64, 0x3c);
        header.write("PE\0\0", 64);
        const image = Buffer.concat([
          header,
          readFileSync(
            new URL(
              "../../../scripts/windows-boot-task-capability.txt",
              import.meta.url,
            ),
          ),
        ]);
        writeFileSync(binaryPath, capability === "present" ? image : header);
        sea.packaged = true;
        const { captureWindowsCliFixture } =
          await import("../../__tests__/support/windows-cli-entry-image");
        captureWindowsCliFixture(binaryPath);
        if (capability === "replaced") writeFileSync(binaryPath, image);
        const command = buildPublishDesktopSlotCommand("desktop");
        if (capability !== "present") {
          await expect(command(fakeCtx())).rejects.toMatchObject({
            code: CLI_ERROR_CODES.CLI_UPGRADE_BOOT_TASK_UNSUPPORTED,
          });
          expect(await boot.readManifest()).toEqual(boot.manifest);
          expect(readFileSync(boot.slot, "utf8")).toBe("installed CLI image");
          return;
        }
        await expect(command(fakeCtx())).resolves.toMatchObject({
          exitCode: 0,
        });
        expect(await boot.readManifest()).toMatchObject({
          source: "desktop",
          binaryPath: boot.slot,
        });
        expect(readFileSync(boot.slot)).toEqual(image);
      } finally {
        boot.restore();
      }
    },
  );

  it.each([false, true])(
    "preserves the old slot if the manifest commit fails (competing writer: %s)",
    async (competingWriter) => {
      const boot = await setupBootSlot();
      const previousSlotBytes = readFileSync(boot.slot);
      const previousManifest = await boot.readManifest();
      const competitorBytes = Buffer.from("another publisher's CLI image");
      const failure = new Error("manifest commit failed");
      const binaryPath = join(workHome, "bundle", "traycer.exe");
      mkdirSync(dirname(binaryPath), { recursive: true });
      const header = Buffer.alloc(68);
      header.write("MZ");
      header.writeUInt32LE(64, 0x3c);
      header.write("PE\0\0", 64);
      const candidateBytes = Buffer.concat([
        header,
        readFileSync(
          new URL(
            "../../../scripts/windows-boot-task-capability.txt",
            import.meta.url,
          ),
        ),
      ]);
      writeFileSync(binaryPath, candidateBytes);
      try {
        sea.packaged = true;
        const { captureWindowsCliFixture } =
          await import("../../__tests__/support/windows-cli-entry-image");
        captureWindowsCliFixture(binaryPath);
        manifestWriteFault.error = failure;
        manifestWriteFault.competingSlotBytes = competingWriter
          ? competitorBytes
          : null;

        const { buildPublishDesktopSlotCommand } =
          await import("../cli-mark-source");
        await expect(
          buildPublishDesktopSlotCommand("desktop")(fakeCtx()),
        ).rejects.toBe(failure);

        expect(manifestWriteFault.slotBytesAtFailure).toEqual(candidateBytes);
        expect(await boot.readManifest()).toEqual(previousManifest);
        expect(readFileSync(boot.slot)).toEqual(
          competingWriter ? competitorBytes : previousSlotBytes,
        );
      } finally {
        manifestWriteFault.error = null;
        manifestWriteFault.competingSlotBytes = null;
        boot.restore();
      }
    },
  );
});
