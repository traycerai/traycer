import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
let workHome: string;

beforeEach(() => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-interrupted-update-"));
  process.env.HOME = workHome;
  process.env.USERPROFILE = workHome;
  vi.resetModules();
});

afterEach(() => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = originalUserProfile;
  rmSync(workHome, { recursive: true, force: true });
});

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""]);
  const pid = child.pid;
  if (pid === undefined) throw new Error("child did not start");
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => resolve());
  });
  return pid;
}

async function fixture(options: {
  readonly pid: number;
  readonly writerId?: string | null;
  readonly reason?: "restart" | "stop";
  readonly phase?: "applying" | "waiting-for-work";
  readonly execution?: "active" | "parked";
  readonly targetVersion?: string;
}): Promise<void> {
  const { hostHomeDir, hostStopIntentPath } = await import("../../store/paths");
  const { updateAttemptRecordPath } =
    await import("@traycer-clients/shared/host-update");
  const { writeUpdateProgressMarker } =
    await import("../update-progress-marker");
  const now = Date.now();
  const home = hostHomeDir("production");
  await mkdir(home, { recursive: true });
  await writeFile(
    updateAttemptRecordPath(home),
    JSON.stringify({
      schemaVersion: 2,
      attemptId: "interrupted-attempt",
      generation: 7,
      sequence: 13,
      trigger: "manual",
      targetVersion: "1.8.0",
      phase: options.phase ?? "applying",
      execution: options.execution ?? "active",
      continuation: options.execution === "parked" ? "resume-apply" : null,
      progress: null,
      startedAt: new Date(now - 1_000).toISOString(),
      updatedAt: new Date(now - 500).toISOString(),
      completedAt: null,
      error: null,
    }),
  );
  const stopPath = hostStopIntentPath("production");
  await mkdir(dirname(stopPath), { recursive: true });
  await writeFile(
    stopPath,
    JSON.stringify({
      v: 1,
      requestedAt: new Date(now).toISOString(),
      requestedByPid: options.pid,
      reason: options.reason ?? "restart",
    }),
  );
  await writeUpdateProgressMarker("production", {
    state: "updating",
    error: null,
    targetVersion: options.targetVersion ?? "1.8.0",
    updatedAt: new Date(now).toISOString(),
    writerId:
      options.writerId === undefined
        ? `${options.pid}-abcdef`
        : options.writerId,
    writerStartIdentity: null,
  });
}

async function readFixtureAttempt() {
  const { hostHomeDir } = await import("../../store/paths");
  const { readUpdateAttemptRecord } =
    await import("@traycer-clients/shared/host-update");
  const result = await readUpdateAttemptRecord(hostHomeDir("production"));
  if (result.kind !== "valid") throw new Error("invalid attempt fixture");
  return result.value;
}

describe("interruptedMacUpdateCommand", () => {
  it("resumes the exact interrupted attempt without force when its restart writer is dead", async () => {
    const pid = await deadPid();
    await fixture({ pid });
    const { interruptedMacUpdateCommand } =
      await import("../resume-interrupted-mac-update");
    const { serviceLabelFor, smAppServiceAgentLabelId } =
      await import("../../service/label");
    const record = await readFixtureAttempt();

    await expect(
      interruptedMacUpdateCommand(
        "production",
        smAppServiceAgentLabelId(serviceLabelFor("production")),
        record,
      ),
    ).resolves.toEqual([
      "host",
      "update",
      "--release",
      "1.8.0",
      "--intent",
      "continue",
      "--expect-attempt",
      "interrupted-attempt",
      "--expect-generation",
      "7",
      "--expect-sequence",
      "13",
    ]);
  });

  it.each([
    "parked",
    "live",
    "unknown",
    "unrelated-stop",
    "other-writer",
    "other-target",
    "other-label",
  ] as const)("does not resume for %s", async (scenario) => {
    const pid = scenario === "live" ? process.pid : await deadPid();
    await fixture({
      pid,
      ...(scenario === "parked"
        ? { phase: "waiting-for-work", execution: "parked" }
        : {}),
      ...(scenario === "unknown" ? { writerId: null } : {}),
      ...(scenario === "unrelated-stop" ? { reason: "stop" } : {}),
      ...(scenario === "other-writer"
        ? { writerId: `${process.pid}-abcdef` }
        : {}),
      ...(scenario === "other-target" ? { targetVersion: "1.9.0" } : {}),
    });
    const { interruptedMacUpdateCommand } =
      await import("../resume-interrupted-mac-update");
    const { serviceLabelFor, smAppServiceAgentLabelId } =
      await import("../../service/label");
    const label =
      scenario === "other-label"
        ? "unrelated.label"
        : smAppServiceAgentLabelId(serviceLabelFor("production"));
    const record = await readFixtureAttempt();

    await expect(
      interruptedMacUpdateCommand("production", label, record),
    ).resolves.toBeNull();
  });
});

describe("continueMacUpdateAfterStart", () => {
  it.each(["resume", "missing-evidence", "stopping"] as const)(
    "waits for the child to answer before deciding whether to dispatch: %s",
    async (scenario) => {
      const matchingEvidence = scenario !== "missing-evidence";
      const pid = await deadPid();
      await fixture({ pid, ...(matchingEvidence ? {} : { writerId: null }) });
      const record = await readFixtureAttempt();
      const { ChildProcess } = await import("node:child_process");
      const { EventEmitter } = await import("node:events");
      const child = new ChildProcess();
      Object.defineProperty(child, "pid", { value: 4242 });
      const updater = new EventEmitter();
      const unref = vi.fn();
      Object.assign(updater, { unref });
      const spawnUpdate = vi.fn(() => {
        queueMicrotask(() => updater.emit("spawn"));
        return updater;
      });
      let ready = false;
      const firstProbe = Promise.withResolvers<void>();
      const continueWait = Promise.withResolvers<void>();
      const probe = vi.fn(async () => ready);
      vi.doMock("node:child_process", async (importOriginal) => ({
        ...(await importOriginal<typeof import("node:child_process")>()),
        spawn: spawnUpdate,
      }));
      vi.doMock(
        "@traycer-clients/shared/host-client/host-activity-probe",
        async (importOriginal) => ({
          ...(await importOriginal<
            typeof import("@traycer-clients/shared/host-client/host-activity-probe")
          >()),
          probeHostReady: probe,
        }),
      );
      vi.doMock("../pid-metadata", async (importOriginal) => ({
        ...(await importOriginal<typeof import("../pid-metadata")>()),
        readHostPidMetadata: async () => ({
          pid: 4242,
          websocketUrl: "ws://127.0.0.1:55555/rpc",
        }),
      }));
      vi.doMock("../service-supervisor-relaunch", async (importOriginal) => ({
        ...(await importOriginal<
          typeof import("../service-supervisor-relaunch")
        >()),
        waitForSupervisorRelaunch: async (
          _environment: string,
          deps: { observe: (remainingMs: number) => Promise<string | null> },
        ) => {
          expect(await deps.observe(1_000)).toBeNull();
          firstProbe.resolve();
          await continueWait.promise;
          expect(await deps.observe(1_000)).toBe("host-ready");
          return { kind: "host-ready" };
        },
      }));
      try {
        const { continueMacUpdateAfterStart } =
          await import("../resume-interrupted-mac-update");
        const { serviceLabelFor, smAppServiceAgentLabelId } =
          await import("../../service/label");
        const operation = continueMacUpdateAfterStart(
          "production",
          smAppServiceAgentLabelId(serviceLabelFor("production")),
          record,
          child,
          async () => scenario === "stopping" && ready,
        );
        await firstProbe.promise;
        expect(spawnUpdate).not.toHaveBeenCalled();
        ready = true;
        continueWait.resolve();
        await operation;
        if (scenario === "resume") {
          expect(spawnUpdate).toHaveBeenCalledTimes(1);
          expect(spawnUpdate).toHaveBeenCalledWith(
            process.execPath,
            expect.arrayContaining([
              "--release",
              "1.8.0",
              "--expect-attempt",
              "interrupted-attempt",
            ]),
            { detached: true, stdio: "ignore" },
          );
          expect(unref).toHaveBeenCalledTimes(1);
        } else {
          expect(spawnUpdate).not.toHaveBeenCalled();
        }
      } finally {
        continueWait.resolve();
        vi.doUnmock("node:child_process");
        vi.doUnmock("@traycer-clients/shared/host-client/host-activity-probe");
        vi.doUnmock("../pid-metadata");
        vi.doUnmock("../service-supervisor-relaunch");
        vi.resetModules();
      }
    },
  );
});
