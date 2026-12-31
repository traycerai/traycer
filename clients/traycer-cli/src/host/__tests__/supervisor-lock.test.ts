import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readLockHolder } from "@traycer-clients/shared/host-lock/cross-process-lock";
import { readProcessStartIdentity } from "@traycer-clients/shared/host-lock/process-identity";
import { serializeSupervisorRecord } from "@traycer/protocol/config/supervisor-record";

const homeRef = vi.hoisted(() => ({ current: "" }));
vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return {
    ...actual,
    hostHomeDir: () => homeRef.current,
    hostStopIntentPath: () => join(homeRef.current, "stop-intent.json"),
  };
});

import {
  claimSupervisorHome,
  removeAbandonedSupervisorLock,
  SUPERVISOR_LEAVING_WAIT_MS,
  supervisorLockPath,
  type SupervisorHomeClaim,
} from "../supervisor-lock";

const roots: string[] = [];
const children: ChildProcess[] = [];

async function freshHome(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "supervisor-lock-test-"));
  roots.push(root);
  const home = join(root, "host-home");
  homeRef.current = home;
  return home;
}

async function spawnHolder(): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", reject);
  });
  return child;
}

async function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

async function writeLiveLock(
  home: string,
  holder: ChildProcess,
  servedStopIntent: { requestedAt: string; requestedByPid: number } | null,
): Promise<void> {
  if (holder.pid === undefined) throw new Error("holder has no pid");
  await mkdir(home, { recursive: true });
  await writeFile(
    supervisorLockPath(home),
    JSON.stringify({
      pid: holder.pid,
      reason: "host-supervisor",
      startedAt: new Date().toISOString(),
      hostname: null,
      token: `supervisor-${holder.pid}`,
      processStartedAtMs: null,
      processStartIdentity: readProcessStartIdentity(holder.pid),
      servedStopIntent,
    }),
  );
}

async function writeIntent(
  home: string,
  requestedAt: string,
  requestedByPid: number,
): Promise<void> {
  await mkdir(home, { recursive: true });
  await writeFile(
    join(home, "stop-intent.json"),
    JSON.stringify({
      v: 1,
      requestedAt,
      requestedByPid,
      reason: "stop",
    }),
  );
}

async function writeLiveRecord(
  home: string,
  holder: ChildProcess,
  startedAt: string,
): Promise<void> {
  if (holder.pid === undefined) throw new Error("holder has no pid");
  await mkdir(home, { recursive: true });
  await writeFile(
    join(home, "supervisor.json"),
    serializeSupervisorRecord({
      v: 1,
      pid: holder.pid,
      cliVersion: "1.5.4",
      capabilities: [],
      startedAt,
      startIdentity: readProcessStartIdentity(holder.pid),
      admittedAs: null,
    }),
  );
}

/**
 * The worker's next stdout line. A line written just before the worker exits
 * is still delivered: the reader ends only when stdout does.
 */
function workerLines(child: ChildProcess): () => Promise<string> {
  const stdout = child.stdout;
  if (stdout === null) throw new Error("worker stdout is unavailable");
  const lines = createInterface({ input: stdout })[Symbol.asyncIterator]();
  return async () => {
    const next = await lines.next();
    if (next.done === true) throw new Error("worker ended before its reply");
    return next.value;
  };
}

async function spawnCompetingClaimWorker(
  homeRoot: string,
  startFile: string,
  releaseFile: string,
): Promise<ChildProcess> {
  const script = `
    import { existsSync } from "node:fs";
    import { claimSupervisorHome } from "./src/host/supervisor-lock.ts";
    process.stdout.write("ready\\n");
    while (!existsSync(${JSON.stringify(startFile)})) await new Promise((resolve) => setTimeout(resolve, 5));
    const result = await claimSupervisorHome("production", null);
    process.stdout.write(JSON.stringify({ kind: result.kind, guarded: result.kind === "ours" && result.lock.guarded(), pid: process.pid }) + "\\n");
    if (result.kind === "ours") {
      while (!existsSync(${JSON.stringify(releaseFile)})) await new Promise((resolve) => setTimeout(resolve, 5));
      await result.lock.release();
    }
  `;
  const worker = spawn("bun", ["-e", script], {
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      HOME: homeRoot, // home-use HOME child supervisor lock contender
      USERPROFILE: homeRoot, // home-use USERPROFILE child supervisor lock contender
      PATH: process.env.PATH,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(worker);
  await new Promise<void>((resolve, reject) => {
    worker.once("spawn", () => resolve());
    worker.once("error", reject);
  });
  return worker;
}

async function claimAndTime(): Promise<{
  readonly claim: SupervisorHomeClaim;
  readonly waitedMs: number;
}> {
  const before = performance.now();
  const claim = await claimSupervisorHome("production", null);
  return { claim, waitedMs: performance.now() - before };
}

afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
    await waitForExit(child);
  }
  homeRef.current = "";
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("claimSupervisorHome", () => {
  it("claims a free home and records this process and its served intent", async () => {
    const home = await freshHome();
    const servedStopIntent = {
      requestedAt: "2026-12-03T00:00:00.000Z",
      requestedByPid: 48123,
    };

    const claim = await claimSupervisorHome("production", servedStopIntent);

    expect(claim.kind).toBe("ours");
    if (claim.kind !== "ours") return;
    expect(claim.lock.guarded()).toBe(true);
    const lock = await readLockHolder(supervisorLockPath(home));
    expect(lock.kind).toBe("held");
    if (lock.kind !== "held") return;
    expect(lock.holder.pid).toBe(process.pid);
    expect(lock.holder.servedStopIntent).toEqual(servedStopIntent);
    await claim.lock.release();
    await claim.lock.release();
    expect((await readLockHolder(supervisorLockPath(home))).kind).toBe(
      "absent",
    );
  });

  it("does not take a live holder's lock when no stop intent is present", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await writeLiveLock(home, holder, null);
    const before = await readFile(supervisorLockPath(home), "utf8");

    const claim = await claimSupervisorHome("production", null);

    expect(claim).toEqual({ kind: "taken", supervisorPid: holder.pid });
    expect(await readFile(supervisorLockPath(home), "utf8")).toBe(before);
  });

  it("waits for an unserved fresh intent holder to leave, then claims guarded", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await writeLiveLock(home, holder, null);
    const requestedAt = new Date().toISOString();
    await writeIntent(home, requestedAt, 48123);

    const pending = claimSupervisorHome("production", null);
    const timer = setTimeout(() => holder.kill("SIGKILL"), 200);
    const claim = await pending;
    clearTimeout(timer);

    expect(claim.kind).toBe("ours");
    if (claim.kind !== "ours") return;
    expect(claim.lock.guarded()).toBe(true);
    await claim.lock.release();
  });

  it("goes ahead unguarded after the bound when a fresh intent holder stays", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await writeLiveLock(home, holder, null);
    await writeIntent(home, new Date().toISOString(), 48123);

    const { claim, waitedMs } = await claimAndTime();

    expect(waitedMs).toBeGreaterThanOrEqual(SUPERVISOR_LEAVING_WAIT_MS);
    expect(claim.kind).toBe("ours");
    if (claim.kind !== "ours") return;
    expect(claim.lock.guarded()).toBe(false);
  }, 15_000);

  it("treats a fresh intent matching the holder's served identity as no request", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    const servedStopIntent = {
      requestedAt: new Date().toISOString(),
      requestedByPid: 48123,
    };
    await writeLiveLock(home, holder, servedStopIntent);
    await writeIntent(
      home,
      servedStopIntent.requestedAt,
      servedStopIntent.requestedByPid,
    );

    const claim = await claimSupervisorHome("production", null);

    expect(claim).toEqual({ kind: "taken", supervisorPid: holder.pid });
  });

  it("does not ask a live holder to stop for an expired intent", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await writeLiveLock(home, holder, null);
    await writeIntent(
      home,
      new Date(Date.now() - 6 * 60_000).toISOString(),
      48123,
    );

    const claim = await claimSupervisorHome("production", null);

    expect(claim).toEqual({ kind: "taken", supervisorPid: holder.pid });
  });

  it("waits to the bound for an unreadable intent beside a live lock, then turns away", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await writeLiveLock(home, holder, null);
    await mkdir(join(home, "stop-intent.json"));

    const { claim, waitedMs } = await claimAndTime();

    expect(waitedMs).toBeGreaterThanOrEqual(SUPERVISOR_LEAVING_WAIT_MS);
    expect(claim).toEqual({ kind: "taken", supervisorPid: holder.pid });
  }, 15_000);

  it("waits to the bound for an unreadable intent beside a record-only supervisor, then claims", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await writeLiveRecord(home, holder, new Date().toISOString());
    await mkdir(join(home, "stop-intent.json"));

    const { claim, waitedMs } = await claimAndTime();

    expect(waitedMs).toBeGreaterThanOrEqual(SUPERVISOR_LEAVING_WAIT_MS);
    expect(claim.kind).toBe("ours");
    if (claim.kind !== "ours") return;
    expect(claim.lock.guarded()).toBe(true);
  }, 15_000);

  it("breaks a killed holder's lock and claims guarded", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await writeLiveLock(home, holder, null);
    holder.kill("SIGKILL");
    await waitForExit(holder);

    const claim = await claimSupervisorHome("production", null);

    expect(claim.kind).toBe("ours");
    if (claim.kind !== "ours") return;
    expect(claim.lock.guarded()).toBe(true);
    await claim.lock.release();
  });

  it("waits for an empty lock file to be filled by a live start", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await mkdir(home, { recursive: true });
    const file = await open(supervisorLockPath(home), "wx");
    const pending = claimSupervisorHome("production", null);
    const undecided = await Promise.race([
      pending.then(() => "decided"),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve("waiting"), 500),
      ),
    ]);
    try {
      expect(undecided).toBe("waiting");
      if (holder.pid === undefined) throw new Error("holder has no pid");
      await file.writeFile(
        JSON.stringify({
          pid: holder.pid,
          reason: "host-supervisor",
          startedAt: new Date().toISOString(),
          hostname: null,
          token: `filling-${holder.pid}`,
          processStartedAtMs: null,
          processStartIdentity: readProcessStartIdentity(holder.pid),
          servedStopIntent: null,
        }),
      );
    } finally {
      await file.close();
    }

    const claim = await pending;

    expect(claim).toEqual({ kind: "taken", supervisorPid: holder.pid });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "continues unguarded when the home cannot create a lock",
    async () => {
      const home = await freshHome();
      await mkdir(home, { recursive: true });
      await chmod(home, 0o500);

      const claim = await claimSupervisorHome("production", null);

      expect(claim.kind).toBe("ours");
      if (claim.kind !== "ours") return;
      expect(claim.lock.guarded()).toBe(false);
      await chmod(home, 0o700);
    },
  );

  it("turns away a live record-only supervisor without creating a lock", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await writeLiveRecord(home, holder, new Date().toISOString());

    const claim = await claimSupervisorHome("production", null);

    expect(claim).toEqual({ kind: "taken", supervisorPid: holder.pid });
    expect((await readLockHolder(supervisorLockPath(home))).kind).toBe(
      "absent",
    );
  });

  it("waits for a stop newer than a record-only supervisor, then claims", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await writeLiveRecord(
      home,
      holder,
      new Date(Date.now() - 5_000).toISOString(),
    );
    await writeIntent(home, new Date(Date.now() - 1_000).toISOString(), 48123);
    const pending = claimSupervisorHome("production", null);
    const timer = setTimeout(() => holder.kill("SIGKILL"), 200);
    const claim = await pending;
    clearTimeout(timer);

    expect(claim.kind).toBe("ours");
    if (claim.kind !== "ours") return;
    expect(claim.lock.guarded()).toBe(true);
    await claim.lock.release();
  });

  it("turns away a record-only supervisor when the intent predates its start", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await writeLiveRecord(home, holder, new Date().toISOString());
    await writeIntent(home, new Date(Date.now() - 5_000).toISOString(), 48123);

    const claim = await claimSupervisorHome("production", null);

    expect(claim).toEqual({ kind: "taken", supervisorPid: holder.pid });
  });

  it("claims over a record whose startedAt cannot be parsed", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    if (holder.pid === undefined) throw new Error("holder has no pid");
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, "supervisor.json"),
      JSON.stringify({
        v: 1,
        pid: holder.pid,
        cliVersion: "1.5.4",
        capabilities: [],
        startedAt: "not-a-date",
        startIdentity: readProcessStartIdentity(holder.pid),
        admittedAs: null,
      }),
    );

    const claim = await claimSupervisorHome("production", null);

    expect(claim.kind).toBe("ours");
    if (claim.kind !== "ours") return;
    expect(claim.lock.guarded()).toBe(true);
    await claim.lock.release();
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "ensure stays unguarded beside a live holder, then takes the released lock",
    async () => {
      const home = await freshHome();
      await mkdir(home, { recursive: true });
      await chmod(home, 0o500);
      const initial = await claimSupervisorHome("production", null);
      await chmod(home, 0o700);
      expect(initial.kind).toBe("ours");
      if (initial.kind !== "ours") return;
      expect(initial.lock.guarded()).toBe(false);

      const holder = await spawnHolder();
      await writeLiveLock(home, holder, null);
      await initial.lock.ensure();
      expect(initial.lock.guarded()).toBe(false);

      holder.kill("SIGKILL");
      await waitForExit(holder);
      await initial.lock.ensure();
      expect(initial.lock.guarded()).toBe(true);
      await initial.lock.release();
    },
  );

  it("one of two simultaneous real process claims wins every fresh home", async () => {
    const homeRoot = await mkdtemp(join(tmpdir(), "supervisor-race-home-"));
    roots.push(homeRoot);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const home = join(homeRoot, `run-${attempt}`);
      await mkdir(home, { recursive: true });
      const roundStart = join(home, "start");
      const roundRelease = join(home, "release");
      const first = await spawnCompetingClaimWorker(
        home,
        roundStart,
        roundRelease,
      );
      const second = await spawnCompetingClaimWorker(
        home,
        roundStart,
        roundRelease,
      );
      const readFirst = workerLines(first);
      const readSecond = workerLines(second);
      // Both have loaded the lock module and wait at the gate, so both claim
      // after it opens.
      expect(await Promise.all([readFirst(), readSecond()])).toEqual([
        "ready",
        "ready",
      ]);
      await writeFile(roundStart, "go");
      const results = (await Promise.all([readFirst(), readSecond()])).map(
        (line) => {
          const { kind, guarded } = JSON.parse(line) as {
            readonly kind: string;
            readonly guarded: boolean;
          };
          return `${kind}${guarded ? " guarded" : ""}`;
        },
      );
      expect(results.sort()).toEqual(["ours guarded", "taken"]);
      await writeFile(roundRelease, "release");
      await Promise.all([waitForExit(first), waitForExit(second)]);
    }
  }, 60_000);
});

describe("removeAbandonedSupervisorLock", () => {
  it("removes a killed holder's lock and leaves no lock when none exists", async () => {
    const home = await freshHome();
    const holder = await spawnHolder();
    await writeLiveLock(home, holder, null);
    holder.kill("SIGKILL");
    await waitForExit(holder);

    await removeAbandonedSupervisorLock(home);

    expect((await readLockHolder(supervisorLockPath(home))).kind).toBe(
      "absent",
    );
    const live = await spawnHolder();
    await writeLiveLock(home, live, null);
    await removeAbandonedSupervisorLock(home);
    expect((await readLockHolder(supervisorLockPath(home))).kind).toBe("held");
    const emptyHome = join(home, "not-created");
    await removeAbandonedSupervisorLock(emptyHome);
    expect(
      await readFile(supervisorLockPath(emptyHome)).catch(() => null),
    ).toBeNull();
  });
});
