import { stubHome } from "../../../../../scripts/test-home";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readHostUpdateLastAttempt } from "@traycer-clients/shared/host-update";

// A Desktop launch apply run again after its stage is gone. The flag still
// names a fingerprint, so the apply stops before any claim, swap, or hand-off.

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const fixture = vi.hoisted(() => ({
  home: "",
  claimed: [] as string[],
  commands: [] as string[],
  handoffs: 0,
}));

vi.mock("../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../internal/host-rpc")>()),
  callHostRpcAtEndpoint: async (method: string) => {
    fixture.claimed.push(method);
    return { denied: "busy" };
  },
}));

vi.mock("../../service/process-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service/process-runner")>()),
  runCommand: async (command: string) => {
    fixture.commands.push(command);
    return { stdout: "", stderr: "", exitCode: 0 };
  },
}));

vi.mock("../../host/pid-metadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/pid-metadata")>()),
  readHostPidMetadata: async () => ({
    pid: process.pid,
    hostId: "host-test",
    websocketUrl: "ws://127.0.0.1:53123/rpc",
    version: "1.8.0",
    startedAt: "2026-01-01T00:00:00.000Z",
    processStartIdentity: null,
    processStartIdentityRead: "absent" as const,
  }),
}));

vi.mock("../../host/desktop-activation-handoff", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../host/desktop-activation-handoff")
  >()),
  submitDesktopActivationHandoff: async () => {
    fixture.handoffs += 1;
    throw new Error("the hand-off must not be submitted");
  },
}));

import { hostHomeDir, hostInstallDir } from "../../store/paths";
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
  type HostInstallRecord,
} from "../../manifest/host-install";
import type { CommandContext } from "../../runner/runner";
import { buildHostApplyCommand } from "../host-apply";

const ENVIRONMENT = "production";
const TARGET_VERSION = "1.8.0";
const INSTALLED_BYTES = "installed host image";
const RETRY_SENTENCE =
  "staged host changed after eligibility; retry against the current stage";
const realPlatform = process.platform;

function installRecord(): HostInstallRecord {
  return {
    installId: "install-1.8.0",
    version: TARGET_VERSION,
    runtimeVersion: null,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: TARGET_VERSION },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: Buffer.byteLength(INSTALLED_BYTES),
    executablePath: join(hostInstallDir(ENVIRONMENT), "traycer-host"),
    executableSha256: null,
  };
}

function context(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: true,
      environment: ENVIRONMENT,
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    },
    output: {
      progress: () => undefined,
      human: () => undefined,
      humanRequired: () => undefined,
      emitResult: () => undefined,
      emitError: () => undefined,
    },
    progress: () => undefined,
  };
}

beforeEach(async () => {
  fixture.home = await mkdtemp(join(tmpdir(), "host-apply-launch-rerun-"));
  stubHome(fixture.home, vi);
  expect(hostHomeDir(ENVIRONMENT)).toBe(join(fixture.home, ".traycer", "host"));
  fixture.claimed = [];
  fixture.commands = [];
  fixture.handoffs = 0;
  const installed = installRecord();
  await mkdir(hostInstallDir(ENVIRONMENT), { recursive: true });
  await writeFile(installed.executablePath, INSTALLED_BYTES);
  await writeHostInstallRecord(ENVIRONMENT, installed);
});

afterEach(async () => {
  Object.defineProperty(process, "platform", { value: realPlatform });
  vi.unstubAllEnvs();
  await rm(fixture.home, { recursive: true, force: true });
  fixture.home = "";
});

describe("host apply --no-service --respect-hold --desktop-staged-target", () => {
  it("a launch apply re-run with nothing staged sends no claim and swaps nothing", async () => {
    // The flag combination is valid only on macOS.
    Object.defineProperty(process, "platform", { value: "darwin" });
    const before = await readHostInstallRecord(ENVIRONMENT);

    const result = await buildHostApplyCommand({
      force: false,
      noService: true,
      expectedStageFingerprint: "selected-stage-1.8.0",
      desktopStagedTarget: TARGET_VERSION,
      acceptStoreFormatLoss: false,
      respectHold: true,
      attemptAdoption: null,
      lifecycleOrigin: "desktop",
    })(context());

    expect(result.exitCode).toBe(0);
    expect(result.human).toBe(RETRY_SENTENCE);
    expect(result.data).toMatchObject({
      outcome: "stage-fingerprint-mismatch",
      installedVersion: TARGET_VERSION,
      activation: null,
    });
    expect(result.data).not.toHaveProperty("desktopActivationHandoff");
    expect(fixture.handoffs).toBe(0);
    expect(fixture.claimed).toEqual([]);
    expect(fixture.commands).toEqual([]);
    await expect(
      readHostUpdateLastAttempt(hostHomeDir(ENVIRONMENT)),
    ).resolves.toMatchObject({
      command: "host apply",
      outcome: "refused",
      code: "stage-fingerprint-mismatch",
      message: RETRY_SENTENCE,
    });
    await expect(readHostInstallRecord(ENVIRONMENT)).resolves.toEqual(before);
    await expect(
      readFile(installRecord().executablePath, "utf8"),
    ).resolves.toBe(INSTALLED_BYTES);
  });
});
