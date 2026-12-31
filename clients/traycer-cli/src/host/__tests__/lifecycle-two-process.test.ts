import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { hostHomeDir } from "../../store/paths";
import { readLockHolder } from "@traycer-clients/shared/host-lock/cross-process-lock";
import { createJsonlLineFramer } from "../../util/jsonl-line-framer";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// HOME is redirected to a private temp dir BEFORE anything reads it:
// `store/paths` binds `homedir()` at module load, so without this the suite
// would resolve this machine's REAL `~/.traycer`.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync: makeTempDir } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = makeTempDir(
      joinPath(actual.tmpdir(), "traycer-lifecycle-two-process-test-home-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

beforeAll(() => {
  expect(osHome.current).not.toBe("");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});
import {
  parseDesktopPresenceText,
  serializeDesktopPresence,
  type DesktopPresence,
  type DesktopPresenceOnExit,
} from "@traycer/protocol/config/desktop-presence";
import type { ILogger } from "../../logger";
import { readProcessStartIdentity } from "../../store/process-identity";
import {
  probeDesktopPresenceLiveness,
  type LifecycleRecordRead,
} from "../lifecycle-files";
import {
  startLifecycleObserver,
  LIFECYCLE_OBSERVER_POLL_MS,
  LIFECYCLE_PRESENCE_CRASH_GRACE_MS,
  type LifecycleObserverHandle,
  type LifecycleObserverRuntime,
} from "../lifecycle-observer";
import {
  createLifecycleTeardown,
  type LifecycleTeardownPlatform,
  type OwnedHostChild,
} from "../lifecycle-teardown";
import type { HostPidMetadata } from "../pid-metadata";

// The observer and actuator against a REAL second process standing in for the
// desktop: presence liveness is the real pid + start-identity probe, read from
// a real `desktop-presence.json`. Only the host itself is faked.

const GRACE = LIFECYCLE_PRESENCE_CRASH_GRACE_MS;
const silent: ILogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function spawnFakeDesktop(): Promise<ChildProcess> {
  const desktop = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    {
      stdio: "ignore",
    },
  );
  cleanups.push(async () => {
    desktop.kill("SIGKILL");
  });
  await new Promise<void>((resolve, reject) => {
    desktop.once("spawn", () => resolve());
    desktop.once("error", reject);
  });
  return desktop;
}

function killAndWait(desktop: ChildProcess): Promise<void> {
  return new Promise<void>((resolve) => {
    desktop.once("exit", () => resolve());
    desktop.kill("SIGKILL");
  });
}

interface Rig {
  readonly handle: LifecycleObserverHandle;
  readonly tick: () => void;
  readonly clock: { now: number };
  readonly seen: {
    cooperative: number;
    purged: number[];
    completes: number;
    ticks: number;
  };
  readonly adopted: { value: boolean };
  readonly settle: () => Promise<void>;
}

async function buildRig(input: {
  readonly presenceFile: string;
  readonly initialAdopted: boolean;
}): Promise<Rig> {
  const clock = { now: 0 };
  const seen: Rig["seen"] = {
    cooperative: 0,
    purged: [],
    completes: 0,
    ticks: 0,
  };
  const adopted = { value: input.initialAdopted };
  let tickFn: () => void = () => undefined;
  const runtime: LifecycleObserverRuntime = {
    nowMs: () => clock.now,
    scheduleTicks: (_interval, tick) => {
      tickFn = tick;
      return () => undefined;
    },
    watchHostHome: () => null,
    // Red - `LifecycleObserverRuntime` has no `processExists` seam yet,
    // so this is simply ignored by production code today.
    processExists: () => "gone",
  };
  let ended = false;
  const child: OwnedHostChild = {
    pid: 999_999,
    ended: () => ended,
    waitForEnd: async () => ended,
    signal: () => undefined,
  };
  let pidRecord: HostPidMetadata | null = {
    pid: child.pid,
    hostId: "h",
    version: "1.0.0",
    websocketUrl: "ws://127.0.0.1:1",
    startedAt: "2026-01-01T00:00:00.000Z",
    processStartIdentity: "child-ident",
    processStartIdentityRead: "present",
    layer0: null,
    layer0Slot: null,
  };
  const platform: LifecycleTeardownPlatform = {
    platform: "linux",
    withLock: async (_env, run) =>
      run(
        async () => undefined,
        async (_child, _ended, _onGuardedStop, stopAndFinish) =>
          stopAndFinish(async () => undefined),
      ),
    enclosingStop: async () => false,
    readPidMetadata: async () => pidRecord,
    requestCooperativeShutdown: async () => {
      seen.cooperative += 1;
      ended = true;
      return { kind: "stopped" };
    },
    forceStopPublishedHost: async () => ({ kind: "no-metadata" }),
    killHostTree: async () => undefined,
    verifyPublishedInstance: async () => "dead",
    removePidMetadataIfUnchanged: async (_env, instance) => {
      seen.purged.push(instance.pid);
      pidRecord = null;
      return true;
    },
  };
  const teardown = createLifecycleTeardown({
    environment: "dev",
    logger: silent,
    platform,
    ownChild: () => child,
    commit: () => undefined,
  });
  const readPresence = async (): Promise<
    LifecycleRecordRead<DesktopPresence>
  > => {
    let text: string;
    try {
      text = await readFile(input.presenceFile, "utf8");
    } catch {
      return { kind: "absent" };
    }
    const record = parseDesktopPresenceText(text);
    return record === null ? { kind: "invalid" } : { kind: "valid", record };
  };
  const handle = startLifecycleObserver({
    environment: "dev",
    logger: silent,
    runtime,
    reads: {
      readPolicy: async () => ({
        kind: "valid",
        record: {
          v: 1,
          rev: 1,
          mode: "linked",
          updatedAt: "t",
          updatedBy: "cli",
        },
      }),
      readPresence,
      probePresence: probeDesktopPresenceLiveness,
    },
    nowIso: () => "2026-01-01T00:00:00.000Z",
    pollMs: LIFECYCLE_OBSERVER_POLL_MS,
    graceMs: GRACE,
    // A desktop-started service run: the kind a desktop can own and stop.
    admission: "granted",
    initial: { adopted: input.initialAdopted, lastPresence: null },
    republishOwnRecords: async () => undefined,
    publishRunState: async (facts) => {
      adopted.value = facts.adopted;
    },
    teardown,
    onTeardownComplete: () => {
      seen.completes += 1;
    },
  });
  cleanups.push(async () => handle.stop());
  return {
    handle,
    tick: () => tickFn(),
    clock,
    seen,
    adopted,
    settle: async () => {
      await handle.idle();
      await new Promise<void>((resolve) => setImmediate(resolve));
      await handle.idle();
    },
  };
}

async function writePresence(
  file: string,
  pid: number,
  onExit: DesktopPresenceOnExit,
): Promise<void> {
  const identity = await readProcessStartIdentity(pid);
  if (identity === null)
    throw new Error("could not read the fake desktop's identity");
  const presence: DesktopPresence = {
    v: 1,
    pid,
    processStartIdentity: identity,
    onExit,
    policyRev: 1,
    writtenAt: "2026-01-01T00:00:00.000Z",
  };
  await writeFile(file, serializeDesktopPresence(presence), "utf8");
}

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "lifecycle-two-process-"));
  cleanups.push(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return join(dir, "desktop-presence.json");
}

const describeUnlessWindows =
  process.platform === "win32" ? describe.skip : describe;

describeUnlessWindows(
  "lifecycle observer against a real second process",
  () => {
    it("adopts while the desktop lives; kill it, pass the grace, and the host is stopped and its record purged", async () => {
      const file = await tempFile();
      const desktop = await spawnFakeDesktop();
      const desktopPid = desktop.pid;
      if (desktopPid === undefined) throw new Error("no fake desktop pid");
      await writePresence(file, desktopPid, "stop");
      const rig = await buildRig({ presenceFile: file, initialAdopted: false });

      rig.tick();
      await rig.settle();
      expect(rig.adopted.value).toBe(true);
      expect(rig.seen.cooperative).toBe(0);

      // Alive at any later time: the grace never starts.
      rig.clock.now = GRACE * 10;
      rig.tick();
      await rig.settle();
      expect(rig.seen.cooperative).toBe(0);

      await killAndWait(desktop);
      rig.clock.now = 1_000_000;
      rig.tick();
      await rig.settle();
      // Positively dead, but inside the crash grace.
      expect(rig.seen.cooperative).toBe(0);

      rig.clock.now = 1_000_000 + GRACE;
      rig.tick();
      await rig.settle();
      expect(rig.seen.cooperative).toBe(1);
      expect(rig.seen.purged).toEqual([999_999]);
      expect(rig.seen.completes).toBe(1);
    });

    it.each(["keep", "handoff"] as const)(
      "a %s verdict: the desktop dying triggers nothing",
      async (verdict) => {
        const file = await tempFile();
        const desktop = await spawnFakeDesktop();
        const desktopPid = desktop.pid;
        if (desktopPid === undefined) throw new Error("no fake desktop pid");
        await writePresence(file, desktopPid, verdict);
        const rig = await buildRig({
          presenceFile: file,
          initialAdopted: false,
        });
        rig.tick();
        await rig.settle();
        expect(rig.adopted.value).toBe(true);
        await killAndWait(desktop);
        rig.clock.now = 1_000_000;
        rig.tick();
        await rig.settle();
        rig.clock.now = 1_000_000 + GRACE * 10;
        rig.tick();
        await rig.settle();
        expect(rig.seen.cooperative).toBe(0);
        expect(rig.seen.purged).toEqual([]);
        expect(rig.seen.completes).toBe(0);
      },
    );

    it("a run whose presence was never alive: the desktop already dead triggers nothing", async () => {
      const file = await tempFile();
      const desktop = await spawnFakeDesktop();
      const desktopPid = desktop.pid;
      if (desktopPid === undefined) throw new Error("no fake desktop pid");
      await writePresence(file, desktopPid, "stop");
      await killAndWait(desktop);
      const rig = await buildRig({ presenceFile: file, initialAdopted: false });
      rig.tick();
      await rig.settle();
      rig.clock.now = 1_000_000;
      rig.tick();
      await rig.settle();
      rig.clock.now = 1_000_000 + GRACE * 10;
      rig.tick();
      await rig.settle();
      expect(rig.adopted.value).toBe(false);
      expect(rig.seen.cooperative).toBe(0);
      expect(rig.seen.completes).toBe(0);
    });
  },
);

interface SupervisorWorker {
  readonly pid: number;
  readonly paths: {
    readonly runState: string;
    readonly record: string;
    readonly lock: string;
    readonly claim: string;
    readonly guarded: boolean;
  };
  readonly command: (value: string) => Promise<string>;
  readonly exited: Promise<void>;
  readonly stop: () => Promise<void>;
  readonly kill: () => Promise<void>;
}

const WORKER_LINE_LIMIT = 64 * 1024;

async function* readWorkerReplies(output: AsyncIterable<unknown>) {
  const framer = createJsonlLineFramer({ maxLineBytes: WORKER_LINE_LIMIT });
  try {
    for await (const chunk of output) {
      if (!(chunk instanceof Uint8Array)) {
        throw new TypeError("supervisor worker stdout must yield bytes");
      }
      yield* framer.push(chunk);
    }
  } finally {
    framer.discard();
  }
}

async function startSupervisorWorker(
  home: string,
  admission: "unattended" | "foreground",
  /** `null` for a supervisor that takes no lock, as 1.5.4 does not. */
  lock: {
    readonly servedStopIntent: {
      readonly requestedAt: string;
      readonly requestedByPid: number;
    } | null;
  } | null,
): Promise<SupervisorWorker> {
  const lifecyclePath = fileURLToPath(
    new URL("../lifecycle-files.ts", import.meta.url),
  );
  const liveRunPath = fileURLToPath(
    new URL("../live-supervisor-run.ts", import.meta.url),
  );
  const pathsModule = fileURLToPath(
    new URL("../../store/paths.ts", import.meta.url),
  );
  const supervisorLockModule = fileURLToPath(
    new URL("../supervisor-lock.ts", import.meta.url),
  );
  const requestsModule = fileURLToPath(
    new URL("../../util/jsonl-request-stream.ts", import.meta.url),
  );
  const source = `
    const { readJsonlRequestLines } = await import(${JSON.stringify(requestsModule)});
    const { hostHomeDir } = await import(${JSON.stringify(pathsModule)});
    const lifecycle = await import(${JSON.stringify(lifecyclePath)});
    const supervisorLocks = await import(${JSON.stringify(supervisorLockModule)});
    const { readLiveSupervisorRun } = await import(${JSON.stringify(liveRunPath)});
    const { readProcessStartIdentity } = await import(${JSON.stringify(fileURLToPath(new URL("../../store/process-identity.ts", import.meta.url)))});
    const root = hostHomeDir("production");
    if (!root.startsWith(${JSON.stringify(home)})) throw new Error(JSON.stringify({ escapedHostHome: root, privateHome: ${JSON.stringify(home)} }));
    let writes = 0;
    const lock = ${JSON.stringify(lock)};
    // Written before the claim, so a test can tell that this start is in it.
    if (lock !== null) (await import("node:fs")).writeFileSync(${JSON.stringify(home)} + "/claiming." + process.pid, "");
    const lockClaim = lock === null
      ? null
      : await supervisorLocks.claimSupervisorHome("production", lock.servedStopIntent);
    await readJsonlRequestLines(process.stdin, ${WORKER_LINE_LIMIT}, async (line) => {
      if (line === "paths") {
        console.log(JSON.stringify({ runState: lifecycle.supervisorRunStatePath("production"), record: root + "/supervisor.json", lock: supervisorLocks.supervisorLockPath(root), claim: lockClaim === null ? "none" : lockClaim.kind, guarded: lockClaim?.kind === "ours" && lockClaim.lock.guarded() }));
      } else if (line === "write") {
        if (lockClaim?.kind === "taken") { console.log("taken"); return "continue"; }
        writes += 1;
        const identity = await readProcessStartIdentity(process.pid);
        if (identity === null) throw new Error("worker identity unavailable");
        const at = "2026-12-03T00:00:" + String(writes).padStart(2, "0") + ".000Z";
        await lifecycle.writeSupervisorRecords("production", {
          record: { v: 1, pid: process.pid, cliVersion: "0.0.0-test", capabilities: ["lifecycle-policy-v1"], startedAt: at },
          runState: { v: 1, supervisorPid: process.pid, supervisorStartIdentity: identity, admission: ${JSON.stringify(admission)}, origin: null, adopted: writes > 1, lastPresence: writes > 1 ? { pid: process.pid, onExit: "keep", liveness: "alive", observedAt: at } : null, updatedAt: at },
        });
        console.log("ok");
      } else if (line === "tick") {
        if (lockClaim?.kind === "ours") await lockClaim.lock.ensure();
        await lifecycle.republishSupervisorRecords("production");
        console.log(JSON.stringify({ kind: "ok", guarded: lockClaim?.kind === "ours" && lockClaim.lock.guarded() }));
      } else if (line === "read") {
        console.log(JSON.stringify(await readLiveSupervisorRun("production")));
      } else if (line === "exit") {
        if (lockClaim?.kind !== "taken") await lifecycle.removeSupervisorRecords("production", process.pid, "all");
        if (lockClaim?.kind === "ours") await lockClaim.lock.release();
        process.stdout.write("ok\\n", () => process.exit(0));
      } else if (line === "mark-owed") {
        await lifecycle.markSupervisorRunOwed("production", process.pid);
        console.log("ok");
      } else if (line === "remove-owed") {
        await lifecycle.removeSupervisorRecords("production", process.pid, "keep-run-state");
        console.log("ok");
      } else if (line === "exit-owed") {
        if (lockClaim?.kind !== "taken") {
          await lifecycle.markSupervisorRunOwed("production", process.pid);
          await lifecycle.removeSupervisorRecords("production", process.pid, "keep-run-state");
        }
        process.stdout.write("ok\\n", () => process.exit(0));
      } else if (line === "inherit") {
        console.log(JSON.stringify(await lifecycle.readInheritableRunOwnership("production")));
      } else {
        throw new Error("unknown worker command");
      }
      return "continue";
    });
  `;
  const child = spawn("bun", ["-e", source], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOME: home, // home-use HOME child host lifecycle subprocess
      USERPROFILE: home, // home-use USERPROFILE child host lifecycle subprocess
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = readWorkerReplies(child.stdout);
  const exited = new Promise<void>((resolve) =>
    child.once("exit", () => resolve()),
  );
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", reject);
  });
  if (child.pid === undefined) throw new Error("supervisor worker has no pid");
  const kill = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGKILL");
    await exited;
  };
  cleanups.push(kill);
  // A write to a worker that exited: its closed stdout fails the command.
  child.stdin.on("error", () => undefined);
  const command = async (value: string): Promise<string> => {
    child.stdin.write(`${value}\n`);
    const next = await lines.next();
    if (next.done) throw new Error(`supervisor worker exited during ${value}`);
    return next.value;
  };
  const paths = JSON.parse(await command("paths")) as {
    readonly runState: string;
    readonly record: string;
    readonly lock: string;
    readonly claim: string;
    readonly guarded: boolean;
  };
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await command("exit");
    await exited;
  };
  return { pid: child.pid, paths, command, exited, stop, kill };
}

async function expectLiveWorker(
  worker: SupervisorWorker,
  admission: "unattended" | "foreground",
): Promise<void> {
  expect(JSON.parse(await worker.command("read"))).toEqual({
    supervisorPid: worker.pid,
    admission,
  });
}

async function readWorkerRecords(
  worker: SupervisorWorker,
): Promise<[string, string]> {
  return Promise.all([
    readFile(worker.paths.runState, "utf8"),
    readFile(worker.paths.record, "utf8"),
  ]);
}

async function expectWorkerRecordsAbsent(
  worker: SupervisorWorker,
): Promise<void> {
  await expect(access(worker.paths.runState)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(access(worker.paths.record)).rejects.toMatchObject({
    code: "ENOENT",
  });
}

const realProcessScenarios =
  process.platform === "win32" ? describe.skip : describe;
realProcessScenarios(
  "supervisor record republishing between live processes",
  () => {
    async function testHome(): Promise<string> {
      const home = await mkdtemp(
        join(tmpdir(), "traycer-two\u2028supervisors\u2029-"),
      );
      cleanups.push(async () => rm(home, { recursive: true, force: true }));
      return home;
    }

    it.each([
      ["service survivor after terminal loses", "unattended", "foreground"],
      ["service survivor after service loses", "unattended", "unattended"],
      ["terminal survivor after service loses", "foreground", "unattended"],
    ] as const)(
      "restores the first supervisor after the second exits: %s",
      async (_label, firstAdmission, secondAdmission) => {
        const home = await testHome();
        const first = await startSupervisorWorker(home, firstAdmission, null);
        const second = await startSupervisorWorker(home, secondAdmission, null);
        try {
          await first.command("write");
          await second.command("write");
          await second.stop();
          await first.command("tick");
          await expectLiveWorker(first, firstAdmission);
        } finally {
          await first.stop();
          await second.kill();
        }
      },
    );

    it("leaves the second supervisor's records untouched when the first exits without rewriting", async () => {
      const home = await testHome();
      const first = await startSupervisorWorker(home, "unattended", null);
      const second = await startSupervisorWorker(home, "foreground", null);
      try {
        await first.command("write");
        await second.command("write");
        const before = await readWorkerRecords(second);
        await first.stop();
        await second.command("tick");
        expect(await readWorkerRecords(second)).toEqual(before);
        await expectLiveWorker(second, "foreground");
      } finally {
        await first.kill();
        await second.stop();
      }
    });

    it("restores the second after the first rewrites on a presence change and exits", async () => {
      const home = await testHome();
      const first = await startSupervisorWorker(home, "unattended", null);
      const second = await startSupervisorWorker(home, "foreground", null);
      try {
        await first.command("write");
        await second.command("write");
        await first.command("write");
        await expectLiveWorker(first, "unattended");
        await first.stop();
        await second.command("tick");
        await expectLiveWorker(second, "foreground");
      } finally {
        await first.kill();
        await second.stop();
      }
    });

    it("restores the first after the second is killed with its records at the names", async () => {
      const home = await testHome();
      const first = await startSupervisorWorker(home, "unattended", null);
      const second = await startSupervisorWorker(home, "foreground", null);
      try {
        await first.command("write");
        await second.command("write");
        await second.kill();
        await first.command("tick");
        await expectLiveWorker(first, "unattended");
      } finally {
        await first.stop();
        await second.kill();
      }
    });

    it("does not replace another live supervisor's records on a tick", async () => {
      const home = await testHome();
      const first = await startSupervisorWorker(home, "unattended", null);
      const second = await startSupervisorWorker(home, "foreground", null);
      try {
        await first.command("write");
        await second.command("write");
        const before = await readWorkerRecords(second);
        await first.command("tick");
        expect(await readWorkerRecords(second)).toEqual(before);
        await expectLiveWorker(second, "foreground");
      } finally {
        await first.stop();
        await second.stop();
      }
    });

    it("brings back a supervisor a Windows stop left behind once its replacement exits, and its own exit leaves both names vacant", async () => {
      const home = await testHome();
      const first = await startSupervisorWorker(home, "unattended", null);
      const replacement = await startSupervisorWorker(home, "unattended", null);
      try {
        await first.command("write");
        await replacement.command("write");
        await replacement.stop();
        await first.command("tick");
        await expectLiveWorker(first, "unattended");
        await first.stop();
        await expectWorkerRecordsAbsent(first);
      } finally {
        await first.kill();
        await replacement.kill();
      }
    });

    it("never replaces a run state another supervisor's exit marked for its successor, which still inherits it", async () => {
      const home = await testHome();
      const first = await startSupervisorWorker(home, "unattended", null);
      const second = await startSupervisorWorker(home, "unattended", null);
      const successor = await startSupervisorWorker(home, "unattended", null);
      try {
        await first.command("write");
        await second.command("write");
        // A later write of the fixture's is desktop-owned, which is what a
        // successor can inherit.
        await second.command("write");
        await second.command("exit-owed");
        await second.exited;
        const marked = await readFile(first.paths.runState, "utf8");

        await first.command("tick");

        expect(await readFile(first.paths.runState, "utf8")).toBe(marked);
        await expect(access(first.paths.record)).rejects.toMatchObject({
          code: "ENOENT",
        });
        expect(JSON.parse(await successor.command("inherit"))).toMatchObject({
          adopted: true,
        });
      } finally {
        await first.kill();
        await second.kill();
        await successor.kill();
      }
    });

    it("converges after an unguarded second start publishes while the guarded first is still leaving", async () => {
      const home = await testHome();
      const firstServedIntent = {
        requestedAt: new Date().toISOString(),
        requestedByPid: 48123,
      };
      const hostHome = join(home, ".traycer", "host");
      await mkdir(hostHome, { recursive: true });
      await writeFile(
        join(hostHome, "stop-intent.json"),
        JSON.stringify({ v: 1, ...firstServedIntent, reason: "stop" }),
      );
      const first = await startSupervisorWorker(home, "unattended", {
        servedStopIntent: firstServedIntent,
      });
      try {
        await first.command("write");
        await writeFile(
          join(hostHome, "stop-intent.json"),
          JSON.stringify({
            v: 1,
            requestedAt: new Date().toISOString(),
            requestedByPid: 48124,
            reason: "restart",
          }),
        );
        const second = await startSupervisorWorker(home, "foreground", {
          servedStopIntent: null,
        });
        try {
          expect(second.paths.claim).toBe("ours");
          expect(second.paths.guarded).toBe(false);
          await second.command("write");
          await first.stop();
          expect((await readLockHolder(second.paths.lock)).kind).toBe("absent");
          expect(JSON.parse(await second.command("tick"))).toEqual({
            kind: "ok",
            guarded: true,
          });
          const [runState, record] = await readWorkerRecords(second);
          expect(JSON.parse(runState).supervisorPid).toBe(second.pid);
          expect(JSON.parse(record).pid).toBe(second.pid);
          const lock = await readLockHolder(second.paths.lock);
          expect(lock.kind).toBe("held");
          if (lock.kind === "held") expect(lock.holder.pid).toBe(second.pid);
        } finally {
          await second.stop();
        }
      } finally {
        await first.kill();
      }
    }, 20_000);

    it("gives the lock to one of two that ran without it, and its records are back once the other exits", async () => {
      const home = await testHome();
      const hostHome = join(home, ".traycer", "host");
      // A directory at the lock's name: it can be neither created nor read.
      const obstruction = join(hostHome, "supervisor.lock");
      await mkdir(obstruction, { recursive: true });
      const [first, second] = await Promise.all([
        startSupervisorWorker(home, "unattended", { servedStopIntent: null }),
        startSupervisorWorker(home, "foreground", { servedStopIntent: null }),
      ]);
      try {
        for (const worker of [first, second]) {
          expect(worker.paths.claim).toBe("ours");
          expect(worker.paths.guarded).toBe(false);
        }
        await first.command("write");
        await second.command("write");
        await rm(obstruction, { recursive: true });

        expect(JSON.parse(await first.command("tick")).guarded).toBe(true);
        expect(JSON.parse(await second.command("tick")).guarded).toBe(false);
        await expectLiveWorker(second, "foreground");

        await second.stop();
        expect(JSON.parse(await first.command("tick")).guarded).toBe(true);
        await expectLiveWorker(first, "unattended");
        const lock = await readLockHolder(first.paths.lock);
        expect(lock.kind === "held" ? lock.holder.pid : null).toBe(first.pid);
      } finally {
        await first.kill();
        await second.kill();
      }
    }, 30_000);

    it("turns away the second start so an owed exit leaves no survivor and its successor inherits", async () => {
      const home = await testHome();
      const first = await startSupervisorWorker(home, "unattended", {
        servedStopIntent: null,
      });
      const second = await startSupervisorWorker(home, "unattended", {
        servedStopIntent: null,
      });
      try {
        await first.command("write");
        await first.command("write");
        const before = await readWorkerRecords(first);
        expect(second.paths.claim).toBe("taken");
        expect(await second.command("write")).toBe("taken");
        expect(await readWorkerRecords(first)).toEqual(before);
        await second.stop();
        await first.command("exit-owed");
        await first.exited;
        await expect(access(first.paths.record)).rejects.toMatchObject({
          code: "ENOENT",
        });
        expect(
          JSON.parse(await readFile(first.paths.runState, "utf8")),
        ).toMatchObject({
          supervisorPid: first.pid,
          adopted: true,
          owesSuccessor: true,
        });
        const successor = await startSupervisorWorker(home, "unattended", {
          servedStopIntent: null,
        });
        try {
          expect(JSON.parse(await successor.command("inherit"))).toMatchObject({
            adopted: true,
          });
        } finally {
          await successor.stop();
        }
      } finally {
        await first.kill();
        await second.kill();
      }
    });

    it("a successor that waits for an owed exit gets the home once the process is gone, and inherits its run", async () => {
      const home = await testHome();
      const first = await startSupervisorWorker(home, "unattended", {
        servedStopIntent: null,
      });
      try {
        await first.command("write");
        await first.command("write");
        await first.command("mark-owed");
        await first.command("remove-owed");
        await writeFile(
          join(dirname(first.paths.lock), "stop-intent.json"),
          JSON.stringify({
            v: 1,
            requestedAt: new Date().toISOString(),
            requestedByPid: 48125,
            reason: "restart",
          }),
        );
        let claimed = false;
        const waiting = startSupervisorWorker(home, "unattended", {
          servedStopIntent: null,
        }).then((worker) => {
          claimed = true;
          return worker;
        });
        // Its records are gone and it is still alive, as while it reports a
        // last crash. A start that got in now could not inherit. The second
        // one is past its own marker and inside the claim, which polls every
        // 100 ms; two seconds there is twenty looks at the lock.
        await vi.waitFor(
          async () =>
            expect(
              (await readdir(home)).some(
                (entry) =>
                  entry.startsWith("claiming.") &&
                  entry !== `claiming.${first.pid}`,
              ),
            ).toBe(true),
          { timeout: 15_000 },
        );
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        expect(claimed).toBe(false);

        await first.command("exit-owed");
        const successor = await waiting;
        expect(successor.paths.claim).toBe("ours");
        expect(successor.paths.guarded).toBe(true);
        expect(JSON.parse(await successor.command("inherit"))).toMatchObject({
          adopted: true,
        });
        await successor.stop();
      } finally {
        await first.kill();
      }
    }, 20_000);

    it("turns away a start that finds the owed mark and its supervisor still leaving", async () => {
      const home = await testHome();
      const first = await startSupervisorWorker(home, "unattended", {
        servedStopIntent: null,
      });
      try {
        await first.command("write");
        await first.command("write");
        await first.command("mark-owed");
        await first.command("remove-owed");
        const marked = await readFile(first.paths.runState, "utf8");
        expect(JSON.parse(marked).owesSuccessor).toBe(true);
        // Only the lock says the first is still there.
        await expect(access(first.paths.record)).rejects.toMatchObject({
          code: "ENOENT",
        });
        const held = await readLockHolder(first.paths.lock);
        expect(held.kind === "held" ? held.holder.pid : null).toBe(first.pid);

        const beside = await startSupervisorWorker(home, "unattended", {
          servedStopIntent: null,
        });
        expect(beside.paths.claim).toBe("taken");
        await beside.stop();
        expect(await readFile(first.paths.runState, "utf8")).toBe(marked);

        await first.command("exit-owed");
        await first.exited;
        const successor = await startSupervisorWorker(home, "unattended", {
          servedStopIntent: null,
        });
        expect(successor.paths.claim).toBe("ours");
        expect(JSON.parse(await successor.command("inherit"))).toMatchObject({
          adopted: true,
        });
        await successor.stop();
      } finally {
        await first.kill();
      }
    });
  },
);
