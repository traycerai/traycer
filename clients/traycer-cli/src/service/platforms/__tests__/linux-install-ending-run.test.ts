import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, sep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const testHome = await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  return usePrivateHome();
});

/** Time passes only where the controller sleeps. */
const time = vi.hoisted(() => ({
  nowMs: 0,
  events: [] as { atMs: number; happen: () => Promise<void> }[],
}));

async function passTime(ms: number): Promise<void> {
  const untilMs = time.nowMs + ms;
  for (;;) {
    const next = time.events
      .filter((event) => event.atMs <= untilMs)
      .toSorted((a, b) => a.atMs - b.atMs)[0];
    if (next === undefined) break;
    time.events.splice(time.events.indexOf(next), 1);
    time.nowMs = Math.max(time.nowMs, next.atMs);
    await next.happen();
  }
  time.nowMs = untilMs;
}
vi.mock("node:timers/promises", () => ({ setTimeout: passTime }));

const cooperativeShutdown = vi.hoisted(() => vi.fn());
vi.mock("../desktop-agent-shutdown", () => ({
  requestCooperativeShutdownReporting: cooperativeShutdown,
}));

import { createLinuxController } from "../linux";
import { serviceLabelFor, serviceManifestPath } from "../../label";
import { runWithLeaseAtServiceSpawnEdge } from "../../spawn-edge";
import { removeSupervisorRecords } from "../../../host/lifecycle-files";
import { writeSupervisorRecordsFixture } from "../../../host/__tests__/fixtures/parked-attempt-and-supervisor";
import { readProcessStartIdentity } from "../../../store/process-identity";
import { hostHomeDir, hostPidMetadataPath } from "../../../store/paths";

const LABEL = serviceLabelFor("dev");
const OLD_RUN_ENDS_MS = 2_000;
// Windows has no unit file: its manifest path is empty.
const describePosix = describe.skipIf(process.platform === "win32");

/**
 * A user unit that is running its old run. As in systemd, a start of a unit
 * that is active starts nothing.
 */
function runningUnit() {
  const unit = { active: true, invocationId: "old-run" };
  let runsStarted = 0;
  /** The `systemctl` verbs that change the unit, in order. */
  const changes: string[] = [];
  const controller = createLinuxController(async (command, args) => {
    const verb = args[1] ?? "";
    let stdout = "";
    if (command === "systemctl" && verb !== "show") changes.push(verb);
    if (verb === "enable" && args.includes("--now") && !unit.active) {
      runsStarted += 1;
      unit.active = true;
      unit.invocationId = `new-run-${runsStarted}`;
    }
    if (args.includes("--property=ActiveState,SubState,InvocationID")) {
      stdout = unit.active
        ? `ActiveState=active\nSubState=running\nInvocationID=${unit.invocationId}\n`
        : "ActiveState=inactive\nSubState=dead\nInvocationID=\n";
    }
    return { stdout, stderr: "", exitCode: 0 };
  });
  const endOldRunAt = (atMs: number): void => {
    time.events.push({
      atMs,
      happen: async () => {
        if (unit.invocationId === "old-run") unit.active = false;
      },
    });
  };
  const install = (): Promise<void> =>
    controller.install({
      windowsBootRunLevel: null,
      label: LABEL,
      cli: { command: "/usr/local/bin/traycer", args: [] },
      enableLinger: false,
    });
  return { unit, changes, controller, endOldRunAt, install };
}

function ownIdentity(): string {
  const identity = readProcessStartIdentity(process.pid);
  if (identity === null) throw new Error("this process has no start identity");
  return identity;
}

function recordLiveSupervisor(): Promise<void> {
  return writeSupervisorRecordsFixture(
    "dev",
    process.pid,
    "unattended",
    ownIdentity(),
  );
}

async function publishHost(processStartIdentity: string): Promise<void> {
  const path = hostPidMetadataPath("dev");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({
      pid: process.pid,
      hostId: "fixture-host",
      version: "1.0.0",
      websocketUrl: "ws://127.0.0.1:1/rpc",
      startedAt: "2026-01-01T00:00:00.000Z",
      processStartIdentity,
    }),
    "utf8",
  );
}

describePosix("installing over a run of the unit that may be ending", () => {
  beforeEach(() => {
    const directory = hostHomeDir("dev");
    const manifest = serviceManifestPath(LABEL);
    if (
      !directory.startsWith(testHome + sep) ||
      !manifest.startsWith(testHome + sep)
    ) {
      throw new Error("Service paths are outside the test home");
    }
    time.nowMs = 0;
    time.events.length = 0;
    cooperativeShutdown.mockReset();
    vi.spyOn(performance, "now").mockImplementation(() => time.nowMs);
    return async () => {
      vi.restoreAllMocks();
      await rm(directory, { recursive: true, force: true });
      await rm(manifest, { force: true });
    };
  });

  it.each([
    { label: "published no host", publish: async () => undefined },
    {
      label: "left the record of a host that is gone",
      publish: () => publishHost(`${ownIdentity()}-earlier`),
    },
  ])(
    "starts a new run after an ending one that $label",
    async ({ publish }) => {
      await recordLiveSupervisor();
      await publish();
      const { unit, endOldRunAt, install } = runningUnit();
      endOldRunAt(OLD_RUN_ENDS_MS);

      await install();
      await passTime(OLD_RUN_ENDS_MS);

      expect(unit).toEqual({ active: true, invocationId: "new-run-1" });
    },
  );

  it("a stop and then an install, as in `host install`, leave a new run", async () => {
    await recordLiveSupervisor();
    await publishHost(ownIdentity());
    const { unit, controller, endOldRunAt, install } = runningUnit();
    // The supervisor removes its records before it exits, so from here on only
    // the unit tells that its run is still there.
    cooperativeShutdown.mockImplementation(async () => {
      await rm(hostPidMetadataPath("dev"));
      await removeSupervisorRecords("dev", process.pid, "all");
      endOldRunAt(time.nowMs + OLD_RUN_ENDS_MS);
      return { kind: "stopped" };
    });

    await controller.stop(LABEL, { stagedUpdate: false, force: false });
    await install();
    await passTime(OLD_RUN_ENDS_MS);

    expect(unit).toEqual({ active: true, invocationId: "new-run-1" });
  });

  it("does not wait for the run of a live host", async () => {
    await recordLiveSupervisor();
    await publishHost(ownIdentity());
    const { unit, install } = runningUnit();

    await install();

    expect(time.nowMs).toBe(0);
    expect(unit).toEqual({ active: true, invocationId: "old-run" });
  });

  it("does not wait for a unit without a supervisor's record", async () => {
    const { unit, install } = runningUnit();

    await install();

    expect(time.nowMs).toBe(0);
    expect(unit).toEqual({ active: true, invocationId: "old-run" });
  });

  it("leaves a run alone that outlasts the wait", async () => {
    await recordLiveSupervisor();
    const { unit, changes, install } = runningUnit();

    await install();

    expect(time.nowMs).toBe(5_000);
    expect(changes).toEqual(["daemon-reload", "enable"]);
    expect(unit).toEqual({ active: true, invocationId: "old-run" });
  });

  it("stops waiting once the run publishes its host", async () => {
    await recordLiveSupervisor();
    const { unit, install } = runningUnit();
    time.events.push({
      atMs: 1_000,
      happen: () => publishHost(ownIdentity()),
    });

    await install();

    expect(time.nowMs).toBe(1_000);
    expect(unit).toEqual({ active: true, invocationId: "old-run" });
  });

  it("waits in front of the point where the grant is published, and of the unit's write", async () => {
    await recordLiveSupervisor();
    const { unit, endOldRunAt, install } = runningUnit();
    endOldRunAt(OLD_RUN_ENDS_MS);
    const published: { atMs: number; unitActive: boolean }[] = [];

    await runWithLeaseAtServiceSpawnEdge(async () => {
      await expect(
        readFile(serviceManifestPath(LABEL), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
      published.push({ atMs: time.nowMs, unitActive: unit.active });
      return null;
    }, install);

    expect(published).toEqual([{ atMs: OLD_RUN_ENDS_MS, unitActive: false }]);
    expect(time.nowMs).toBe(OLD_RUN_ENDS_MS);
  });
});
