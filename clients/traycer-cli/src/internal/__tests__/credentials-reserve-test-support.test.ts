import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CredentialsReserve as InitialCredentialsReserve } from "@traycer/protocol/config/credentials-reserve";
import type { Environment } from "../../runner/environment";
import { createCliCredentialsStore } from "../../store/credentials-store";
import { disposeAndRemoveCredentialsDirectory } from "./credentials-reserve-test-support";

const realSetImmediate = globalThis.setImmediate;

vi.hoisted(() => {
  vi.resetModules();
});

interface HeldFsStep {
  readonly directory: string;
  readonly entered: Promise<void>;
  readonly markEntered: () => void;
  readonly gate: Promise<void>;
  readonly release: () => void;
  readonly done: Promise<void>;
  readonly markDone: () => void;
  released: boolean;
}

const fsHooks = vi.hoisted(() => ({
  heldReserveOpen: null as HeldFsStep | null,
  heldMkdir: null as HeldFsStep | null,
  readdirObservers: new Map<string, () => void>(),
  openedReservePaths: [] as string[],
  rmTargets: [] as string[],
}));

const credentialsFile = vi.hoisted(() => ({ path: "" }));

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return {
    ...actual,
    cliCredentialsPath: (_environment: Environment): string => {
      if (credentialsFile.path === "")
        throw new Error("no credentials file under test");
      return credentialsFile.path;
    },
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
      const target = String(args[0]);
      const held = fsHooks.heldMkdir;
      if (held === null || held.released || target !== held.directory) {
        return actual.mkdir(...args);
      }
      held.markEntered();
      await held.gate;
      try {
        return await actual.mkdir(...args);
      } finally {
        held.markDone();
      }
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const [target, flags] = args;
      const path = String(target);
      if (flags === "wx" && path.includes(".reserve.")) {
        fsHooks.openedReservePaths.push(path);
      }
      const held = fsHooks.heldReserveOpen;
      if (
        held === null ||
        held.released ||
        flags !== "wx" ||
        !path.endsWith(".reserve.0") ||
        !path.startsWith(held.directory + sep)
      ) {
        return actual.open(...args);
      }
      held.markEntered();
      await held.gate;
      try {
        return await actual.open(...args);
      } finally {
        held.markDone();
      }
    },
    readdir: new Proxy(actual.readdir, {
      apply: async (target, thisArg, argArray) => {
        const result = await Reflect.apply(target, thisArg, argArray);
        const directory = String(argArray[0]);
        const observer = fsHooks.readdirObservers.get(directory);
        if (observer !== undefined) {
          fsHooks.readdirObservers.delete(directory);
          observer();
        }
        return result;
      },
    }),
    rm: async (...args: Parameters<typeof actual.rm>) => {
      fsHooks.rmTargets.push(String(args[0]));
      return actual.rm(...args);
    },
  };
});

function createHeldStep(directory: string): HeldFsStep {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  const step: HeldFsStep = {
    directory,
    entered: entered.promise,
    markEntered: entered.resolve,
    gate: gate.promise,
    release: () => {
      step.released = true;
      gate.resolve();
    },
    done: done.promise,
    markDone: done.resolve,
    released: false,
  };
  return step;
}

function observeNextReaddir(directory: string): Promise<void> {
  const observed = Promise.withResolvers<void>();
  fsHooks.readdirObservers.set(directory, observed.resolve);
  return observed.promise;
}

function nextImmediateTurn(): Promise<void> {
  return new Promise<void>((resolve) => {
    realSetImmediate(resolve);
  });
}

describe("disposeAndRemoveCredentialsDirectory", () => {
  const residualDirs: string[] = [];

  afterEach(async () => {
    vi.useRealTimers();
    fsHooks.heldReserveOpen?.release();
    fsHooks.heldReserveOpen = null;
    fsHooks.heldMkdir?.release();
    fsHooks.heldMkdir = null;
    fsHooks.readdirObservers.clear();
    fsHooks.openedReservePaths.length = 0;
    credentialsFile.path = "";
    vi.restoreAllMocks();
    for (const dir of residualDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
    fsHooks.rmTargets.length = 0;
  });

  it("disposes the store synchronously and waits for a pre-lock acquireCredentialsLock mkdir so the directory cannot reappear", async () => {
    const workDir = await mkdtemp(
      join(tmpdir(), "traycer-cred-teardown-mkdir-"),
    );
    residualDirs.push(workDir);
    credentialsFile.path = join(workDir, "credentials");
    const held = createHeldStep(workDir);
    fsHooks.heldMkdir = held;

    const store = createCliCredentialsStore();
    const disposeSpy = vi.spyOn(store, "dispose");
    await held.entered;
    expect(existsSync(join(workDir, "credentials.lock"))).toBe(false);

    const teardownInspectedDir = observeNextReaddir(workDir);
    let settled = false;
    const removing = disposeAndRemoveCredentialsDirectory(workDir, [
      store,
    ]).then(() => {
      settled = true;
    });

    expect(disposeSpy).toHaveBeenCalledTimes(1);
    await teardownInspectedDir;
    await nextImmediateTurn();
    expect(settled).toBe(false);
    expect(fsHooks.rmTargets.filter((path) => path === workDir)).toEqual([]);
    expect(existsSync(workDir)).toBe(true);

    held.release();
    await held.done;
    await removing;

    expect(fsHooks.openedReservePaths).toEqual([]);
    expect(fsHooks.rmTargets.filter((path) => path === workDir)).toEqual([
      workDir,
    ]);
    expect(existsSync(workDir)).toBe(false);
  });

  it("tracks and awaits pre-lock acquireCredentialsLock mkdir on a fresh store created after vi.resetModules()", async () => {
    const workDir = await mkdtemp(
      join(tmpdir(), "traycer-cred-teardown-post-reset-"),
    );
    residualDirs.push(workDir);
    credentialsFile.path = join(workDir, "credentials");
    const held = createHeldStep(workDir);
    fsHooks.heldMkdir = held;

    vi.resetModules();
    const freshReserveModule =
      await import("@traycer/protocol/config/credentials-reserve");
    expect(freshReserveModule.CredentialsReserve).not.toBe(
      InitialCredentialsReserve,
    );
    const { createCliCredentialsStore: createFreshStore } =
      await import("../../store/credentials-store");

    const store = createFreshStore();
    const disposeSpy = vi.spyOn(store, "dispose");
    await held.entered;
    expect(existsSync(join(workDir, "credentials.lock"))).toBe(false);

    const teardownInspectedDir = observeNextReaddir(workDir);
    let settled = false;
    const removing = disposeAndRemoveCredentialsDirectory(workDir, [
      store,
    ]).then(() => {
      settled = true;
    });

    expect(disposeSpy).toHaveBeenCalledTimes(1);
    await teardownInspectedDir;
    await nextImmediateTurn();
    expect(settled).toBe(false);
    expect(fsHooks.rmTargets.filter((path) => path === workDir)).toEqual([]);
    expect(existsSync(workDir)).toBe(true);

    held.release();
    await held.done;
    await removing;

    expect(fsHooks.openedReservePaths).toEqual([]);
    expect(fsHooks.rmTargets.filter((path) => path === workDir)).toEqual([
      workDir,
    ]);
    expect(existsSync(workDir)).toBe(false);
  });

  it("disposes the store synchronously, blocks on an observed barrier while .reserve.0 holds credentials.lock, and skips remaining pieces", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "traycer-cred-teardown-"));
    residualDirs.push(workDir);
    credentialsFile.path = join(workDir, "credentials");
    const held = createHeldStep(workDir);
    fsHooks.heldReserveOpen = held;

    const store = createCliCredentialsStore();
    const disposeSpy = vi.spyOn(store, "dispose");
    await held.entered;
    expect(existsSync(join(workDir, "credentials.lock"))).toBe(true);

    const teardownInspectedDir = observeNextReaddir(workDir);
    let settled = false;
    const removing = disposeAndRemoveCredentialsDirectory(workDir, [
      store,
    ]).then(() => {
      settled = true;
    });

    expect(disposeSpy).toHaveBeenCalledTimes(1);
    await teardownInspectedDir;
    await nextImmediateTurn();
    expect(settled).toBe(false);
    expect(fsHooks.rmTargets.filter((path) => path === workDir)).toEqual([]);
    expect(existsSync(workDir)).toBe(true);

    held.release();
    await held.done;
    await removing;

    expect(fsHooks.openedReservePaths).toEqual([
      join(workDir, "credentials.reserve.0"),
    ]);
    expect(fsHooks.rmTargets.filter((path) => path === workDir)).toEqual([
      workDir,
    ]);
    expect(existsSync(workDir)).toBe(false);
  });

  it("reports the held credentials.lock path before the default 5s test budget even under full vi.useFakeTimers and leaves the directory intact", async () => {
    const workDir = await mkdtemp(
      join(tmpdir(), "traycer-cred-teardown-timeout-"),
    );
    residualDirs.push(workDir);
    const lockPath = join(workDir, "credentials.lock");
    await writeFile(lockPath, '{"pid":1}', "utf8");

    vi.useFakeTimers();
    const frozenPerformanceNow = performance.now();

    await expect(
      disposeAndRemoveCredentialsDirectory(workDir, []),
    ).rejects.toThrow(
      `Timed out after 2000ms waiting for credentials writer to finish in ${workDir} (remaining: ${lockPath})`,
    );

    expect(performance.now()).toBe(frozenPerformanceNow);
    expect(fsHooks.rmTargets.filter((path) => path === workDir)).toEqual([]);
    expect(existsSync(workDir)).toBe(true);
    expect(existsSync(lockPath)).toBe(true);
  });

  it("times out a wedged pre-lock in-flight reserve operation before the runner budget and leaves the directory intact", async () => {
    const workDir = await mkdtemp(
      join(tmpdir(), "traycer-cred-teardown-wedged-op-"),
    );
    residualDirs.push(workDir);
    const targetCredentials = join(workDir, "credentials");
    credentialsFile.path = targetCredentials;
    const held = createHeldStep(workDir);
    fsHooks.heldMkdir = held;

    const store = createCliCredentialsStore();
    await held.entered;

    vi.useFakeTimers();
    try {
      await expect(
        disposeAndRemoveCredentialsDirectory(workDir, [store]),
      ).rejects.toThrow(
        `Timed out after 2000ms waiting for credentials writer to finish in ${workDir} (remaining: in-flight credentials operation on ${targetCredentials})`,
      );
      expect(fsHooks.rmTargets.filter((path) => path === workDir)).toEqual([]);
      expect(existsSync(workDir)).toBe(true);
    } finally {
      vi.useRealTimers();
      held.release();
      await held.done;
    }
  });
});
