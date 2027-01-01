import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireUpdateAttemptLock,
  attemptIdentityOf,
  commitAttemptMutation,
  readUpdateAttemptRecord,
  type HostUpdateAttemptClaimBaseline,
  type HostUpdateAttemptIdentity,
} from "@traycer-clients/shared/host-update";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import type { HostInstallRecord } from "../../manifest/host-install";

const fixture = vi.hoisted(() => ({
  root: "",
  hostHome: "",
}));

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  const path = await import("node:path");
  const fs = await import("node:fs/promises");
  const installDir = (): string => path.join(fixture.hostHome, "install");
  const cliHome = (): string => path.join(fixture.root, "cli");
  return {
    ...actual,
    hostHomeDir: () => fixture.hostHome,
    hostInstallDir: installDir,
    hostInstallRecordPath: () => path.join(installDir(), "install.json"),
    ensureHostInstallDir: async () => {
      await fs.mkdir(installDir(), { recursive: true });
    },
    cliLockPath: () => path.join(cliHome(), ".lock"),
    ensureCliInstallHomeDir: async () => {
      await fs.mkdir(cliHome(), { recursive: true });
    },
  };
});

import { writeHostInstallRecord } from "../../manifest/host-install";
import { buildHostActivationDeferCommand } from "../host-activation-handoff";
import type { CommandContext } from "../../runner/runner";

const ENVIRONMENT = "production";
const INSTALLED_VERSION = "1.7.0";
const TARGET_VERSION = "1.7.0";

function installRecord(): HostInstallRecord {
  return {
    installId: "installed-generation-1",
    version: INSTALLED_VERSION,
    runtimeVersion: null,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: INSTALLED_VERSION },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath: join(fixture.hostHome, "install", "traycer-host"),
    executableSha256: null,
  };
}

function commandContext(): CommandContext {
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

async function seedPark(
  continuation: "activate" | "resume-apply",
  trigger: "manual" | "automatic",
): Promise<{
  readonly identity: HostUpdateAttemptIdentity;
  readonly installGeneration: string;
  readonly claim: HostUpdateAttemptClaimBaseline;
}> {
  const installed = installRecord();
  await writeHostInstallRecord(ENVIRONMENT, installed);
  const installGeneration = encodeInstallGeneration(installed);
  const claim: HostUpdateAttemptClaimBaseline = {
    installedVersion: INSTALLED_VERSION,
    installGeneration,
    stageFingerprint: continuation === "activate" ? null : "stage-1.8.0",
    allowDowngrade: false,
    acceptStoreFormatLoss: false,
  };
  const acquired = await acquireUpdateAttemptLock({
    hostHomeDir: fixture.hostHome,
    reason: "seed-activation-park",
    waitMs: 0,
    pollIntervalMs: 10,
  });
  if (acquired.kind !== "acquired") {
    throw new Error(`could not acquire fixture attempt lock: ${acquired.kind}`);
  }
  try {
    const created = await commitAttemptMutation({
      handle: acquired.handle,
      intent: {
        kind: "create",
        request: {
          targetVersion: continuation === "activate" ? TARGET_VERSION : "1.8.0",
          trigger,
          action: "start",
          expected: null,
          newAttemptId: "activation-debt-attempt",
          initialPhase: continuation === "activate" ? "applying" : "preparing",
          initialContinuation: null,
          claim,
          nowIso: "2026-01-01T00:00:00.000Z",
        },
      },
    });
    if (created.kind !== "committed") {
      const cause =
        created.kind === "rejected" ? created.reason : created.cause;
      throw new Error(
        `could not create activation attempt: ${created.kind} (${cause})`,
      );
    }
    const parked = await commitAttemptMutation({
      handle: acquired.handle,
      intent: {
        kind: "advance",
        held: created.identity,
        advance: {
          phase:
            continuation === "activate"
              ? "waiting-to-activate"
              : "waiting-for-work",
          continuation,
          progress: null,
          error: null,
          claimRefresh: null,
          verification: null,
          nowIso: "2026-01-01T00:00:01.000Z",
        },
      },
    });
    if (parked.kind !== "committed") {
      throw new Error(`could not park activation attempt: ${parked.kind}`);
    }
    return { identity: parked.identity, installGeneration, claim };
  } finally {
    await acquired.handle.release();
  }
}

async function claimPark(
  identity: HostUpdateAttemptIdentity,
  claim: HostUpdateAttemptClaimBaseline,
): Promise<HostUpdateAttemptIdentity> {
  const acquired = await acquireUpdateAttemptLock({
    hostHomeDir: fixture.hostHome,
    reason: "claim-activation-park",
    waitMs: 0,
    pollIntervalMs: 10,
  });
  if (acquired.kind !== "acquired") {
    throw new Error(`could not claim fixture attempt lock: ${acquired.kind}`);
  }
  try {
    const resumed = await commitAttemptMutation({
      handle: acquired.handle,
      intent: {
        kind: "resume",
        request: {
          targetVersion: TARGET_VERSION,
          trigger: "manual",
          action: "activate",
          expected: identity,
          newAttemptId: "unused-new-attempt-id",
          initialPhase: "preparing",
          initialContinuation: "activate",
          claim,
          nowIso: "2026-01-01T00:00:02.000Z",
        },
      },
    });
    if (resumed.kind !== "committed") {
      throw new Error(`could not claim activation attempt: ${resumed.kind}`);
    }
    return resumed.identity;
  } finally {
    await acquired.handle.release();
  }
}

beforeEach(async () => {
  fixture.root = await mkdtemp(join(tmpdir(), "traycer-activation-defer-"));
  fixture.hostHome = join(fixture.root, "host");
  await mkdir(fixture.hostHome, { recursive: true });
});

afterEach(async () => {
  const root = fixture.root;
  fixture.root = "";
  fixture.hostHome = "";
  await rm(root, { recursive: true, force: true });
});

describe("host activation-defer command", () => {
  it.each([
    ["resume-apply", "automatic", "superseded"],
    ["resume-apply", "manual", "waiting-for-work"],
    ["activate", "automatic", "waiting-to-activate"],
  ] as const)(
    "switching off automatic updates leaves %s / %s in %s",
    async (continuation, trigger, phase) => {
      const parked = await seedPark(continuation, trigger);
      await buildHostActivationDeferCommand(
        parked.identity,
        parked.installGeneration,
        "automatic-apply",
      )(commandContext());
      expect(await readUpdateAttemptRecord(fixture.hostHome)).toMatchObject({
        kind: "valid",
        value: { phase },
      });
    },
  );

  it("cancels the exact still-parked activation identity", async () => {
    const parked = await seedPark("activate", "manual");

    await expect(
      buildHostActivationDeferCommand(
        parked.identity,
        parked.installGeneration,
        "activate",
      )(commandContext()),
    ).resolves.toMatchObject({ data: { outcome: "cancelled" } });

    const result = await readUpdateAttemptRecord(fixture.hostHome);
    expect(result.kind).toBe("valid");
    if (result.kind === "valid") {
      expect(result.value.phase).toBe("superseded");
      expect(attemptIdentityOf(result.value)).not.toEqual(parked.identity);
    }
  });

  it("returns moved and preserves a park claimed after Desktop's snapshot", async () => {
    const parked = await seedPark("activate", "manual");
    const claimedIdentity = await claimPark(parked.identity, parked.claim);

    await expect(
      buildHostActivationDeferCommand(
        parked.identity,
        parked.installGeneration,
        "activate",
      )(commandContext()),
    ).resolves.toMatchObject({ data: { outcome: "moved" } });

    const result = await readUpdateAttemptRecord(fixture.hostHome);
    expect(result.kind).toBe("valid");
    if (result.kind === "valid") {
      expect(attemptIdentityOf(result.value)).toEqual(claimedIdentity);
      expect(result.value.phase).toBe("preparing");
      expect(result.value.execution).toBe("active");
      expect(result.value.continuation).toBe("activate");
    }
  });
});
