import {
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireCredentialsLock,
  breakStaleLock,
  isHolderProvablyDead,
  queryPidStartFingerprint,
  withCredentialsLock,
  type AcquireCredentialsLockOptions,
  type AcquireCredentialsLockResult,
  type CredentialsLockHandle,
} from "../credentials-lock";

// The private temp name `tryLink` publishes from, and nothing else, can be made
// to refuse its removal.
const tempRemoval = vi.hoisted(() => ({ fault: null as Error | null }));
// The lock's own name can be made to refuse its next `refusals` unlinks.
const lockRemoval = vi.hoisted(() => ({
  refusals: 0,
  observedPath: null as string | null,
  ownerChecks: 0,
  unlinkAttempts: 0,
  heldPath: null as string | null,
  heldEntered: null as (() => void) | null,
  releaseHeld: null as (() => Promise<void>) | null,
}));
const contentionRead = vi.hoisted(() => ({
  lockPath: null as string | null,
  linkError: null as Error | null,
  linkAttempts: 0,
  readError: null as Error | null,
  persistentReadError: false,
  readAttempts: 0,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      if (String(args[0]) === lockRemoval.observedPath)
        lockRemoval.ownerChecks += 1;
      if (String(args[0]) === contentionRead.lockPath) {
        contentionRead.readAttempts += 1;
        if (contentionRead.readError !== null) {
          const error = contentionRead.readError;
          if (!contentionRead.persistentReadError)
            contentionRead.readError = null;
          return Promise.reject(error);
        }
      }
      return actual.readFile(...args);
    },
    link: (...args: Parameters<typeof actual.link>) => {
      if (String(args[1]) === contentionRead.lockPath) {
        contentionRead.linkAttempts += 1;
      }
      if (
        String(args[1]) === contentionRead.lockPath &&
        contentionRead.linkError !== null
      ) {
        const error = contentionRead.linkError;
        contentionRead.linkError = null;
        return Promise.reject(error);
      }
      return actual.link(...args);
    },
    unlink: async (
      ...args: Parameters<typeof actual.unlink>
    ): Promise<void> => {
      const path = String(args[0]);
      if (path === lockRemoval.observedPath) lockRemoval.unlinkAttempts += 1;
      if (lockRemoval.refusals > 0 && path.endsWith(".lock")) {
        lockRemoval.refusals -= 1;
        throw Object.assign(new Error("unlink refused"), { code: "EPERM" });
      }
      await actual.unlink(...args);
      if (path === lockRemoval.heldPath) {
        const entered = lockRemoval.heldEntered;
        const release = lockRemoval.releaseHeld;
        lockRemoval.heldPath = null;
        lockRemoval.heldEntered = null;
        lockRemoval.releaseHeld = null;
        entered?.();
        await release?.();
      }
    },
    rm: (...args: Parameters<typeof actual.rm>): Promise<void> => {
      if (tempRemoval.fault !== null && String(args[0]).endsWith(".tmp"))
        return Promise.reject(tempRemoval.fault);
      return actual.rm(...args);
    },
  };
});

const isWindows = process.platform === "win32";
const ORPHAN_LOCK_GRACE_MS = 60_000;

function writeRawLock(lockPath: string, value: unknown): void {
  writeFileSync(
    lockPath,
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolvePromise = (): void => {};
  const promise = new Promise<void>((resolve) => {
    resolvePromise = () => resolve();
  });
  return { promise, resolve: resolvePromise };
}

function holdNextLockUnlink(lockPath: string): {
  entered: Promise<void>;
  release: () => void;
} {
  const entered = deferred();
  const release = deferred();
  lockRemoval.heldPath = lockPath;
  lockRemoval.heldEntered = entered.resolve;
  lockRemoval.releaseHeld = () => release.promise;
  return { entered: entered.promise, release: release.resolve };
}

function stubPlatform(platform: NodeJS.Platform): void {
  const fakeProcess = Object.create(process) as NodeJS.Process;
  Object.defineProperty(fakeProcess, "platform", {
    configurable: true,
    value: platform,
  });
  vi.stubGlobal("process", fakeProcess);
}

function observeWaitTimer(delayMs: number): {
  armed: Promise<void>;
  fire: () => void;
  clearedBeforeFire: () => boolean;
} {
  const armed = deferred();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let callback: (() => void) | null = null;
  let timer: NodeJS.Timeout | null = null;
  let timerCleared = false;
  let timerFired = false;
  vi.spyOn(globalThis, "setTimeout").mockImplementation((...args) => {
    const [handler, timeout] = args;
    if (timeout === delayMs && typeof handler === "function") {
      callback = () => {
        timerFired = true;
        handler();
      };
      armed.resolve();
    }
    const handle = realSetTimeout(...args);
    if (timeout === delayMs && typeof handler === "function") timer = handle;
    return handle;
  });
  vi.spyOn(globalThis, "clearTimeout").mockImplementation((...args) => {
    if (timer !== null && args[0] === timer) timerCleared = true;
    return realClearTimeout(...args);
  });
  return {
    armed: armed.promise,
    fire: () => {
      if (callback === null) throw new Error("the wait timer was not armed");
      callback();
    },
    clearedBeforeFire: () => timerCleared && !timerFired,
  };
}

describe("isHolderProvablyDead", () => {
  it("is dead when the pid is gone regardless of fingerprints", () => {
    expect(
      isHolderProvablyDead({
        alive: false,
        recordedFingerprint: "a",
        currentFingerprint: "a",
      }),
    ).toBe(true);
  });

  it("is dead when alive but the fingerprint no longer matches (pid recycled)", () => {
    expect(
      isHolderProvablyDead({
        alive: true,
        recordedFingerprint: "old",
        currentFingerprint: "new",
      }),
    ).toBe(true);
  });

  it("is live when alive and the fingerprint matches", () => {
    expect(
      isHolderProvablyDead({
        alive: true,
        recordedFingerprint: "same",
        currentFingerprint: "same",
      }),
    ).toBe(false);
  });

  it("assumes live when the current fingerprint cannot be queried", () => {
    expect(
      isHolderProvablyDead({
        alive: true,
        recordedFingerprint: "old",
        currentFingerprint: null,
      }),
    ).toBe(false);
  });

  it("assumes live when the record predates fingerprints", () => {
    expect(
      isHolderProvablyDead({
        alive: true,
        recordedFingerprint: null,
        currentFingerprint: "new",
      }),
    ).toBe(false);
  });
});

describe("acquireCredentialsLock", () => {
  let workDir: string;
  let lockPath: string;

  const opts = (
    over: Partial<AcquireCredentialsLockOptions>,
  ): AcquireCredentialsLockOptions => ({
    lockPath,
    reason: "test",
    waitMs: 200,
    pollIntervalMs: 25,
    signal: null,
    ...over,
  });

  const acquireWithUnfinishedRelease =
    async (): Promise<CredentialsLockHandle> => {
      const first = await acquireCredentialsLock(opts({ waitMs: 0 }));
      if (!first.acquired) throw new Error("the lock was not acquired");
      lockRemoval.refusals = 3;
      await first.handle.release();
      return first.handle;
    };

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "traycer-cred-lock-test-"));
    lockPath = join(workDir, "credentials.lock");
  });

  afterEach(() => {
    tempRemoval.fault = null;
    lockRemoval.refusals = 0;
    lockRemoval.observedPath = null;
    lockRemoval.ownerChecks = 0;
    lockRemoval.unlinkAttempts = 0;
    lockRemoval.heldPath = null;
    lockRemoval.heldEntered = null;
    lockRemoval.releaseHeld = null;
    contentionRead.lockPath = null;
    contentionRead.linkError = null;
    contentionRead.linkAttempts = 0;
    contentionRead.readError = null;
    contentionRead.persistentReadError = false;
    contentionRead.readAttempts = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    rmSync(workDir, { recursive: true, force: true });
  });

  it("hands over a published lock whose temp name cannot be removed, and releases it", async () => {
    tempRemoval.fault = new Error("temp removal refused");

    const result = await acquireCredentialsLock(opts({ waitMs: 0 }));

    if (!result.acquired) throw new Error("the lock was not acquired");
    expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(process.pid);
    await result.handle.release();
    expect(() => readFileSync(lockPath, "utf8")).toThrow();
  });

  it("still reports a temp removal fault when the lock was not published", async () => {
    writeRawLock(lockPath, { pid: process.pid, acquisitionNonce: "held" });
    const fault = new Error("temp removal refused");
    tempRemoval.fault = fault;

    await expect(acquireCredentialsLock(opts({ waitMs: 0 }))).rejects.toBe(
      fault,
    );
  });

  it("acquires a free lock and writes a fully-populated record", async () => {
    const result = await acquireCredentialsLock(opts({ waitMs: 0 }));
    expect(result.acquired).toBe(true);
    // Populated acquisition: the file always parses (no empty-lock window).
    const parsed = JSON.parse(readFileSync(lockPath, "utf8"));
    expect(typeof parsed.pid).toBe("number");
    expect(typeof parsed.acquisitionNonce).toBe("string");
    if (result.acquired) await result.handle.release();
  });

  it("acquires after a Windows EPERM lock read and the existing wait", async () => {
    stubPlatform("win32");
    contentionRead.lockPath = lockPath;
    contentionRead.linkError = Object.assign(new Error("lock exists"), {
      code: "EEXIST",
    });
    contentionRead.readError = Object.assign(
      new Error("lock is pending deletion"),
      {
        code: "EPERM",
      },
    );
    const pollMs = 500;
    const wait = observeWaitTimer(pollMs);
    const pending = acquireCredentialsLock(
      opts({ waitMs: 5000, pollIntervalMs: pollMs }),
    );
    const waitWasArmed = await Promise.race([
      wait.armed.then(() => true),
      pending.then(() => false),
    ]);
    expect(waitWasArmed).toBe(true);
    await wait.armed;
    wait.fire();

    const result = await pending;

    expect(result.acquired).toBe(true);
    expect(contentionRead.readAttempts).toBe(1);
    expect(contentionRead.linkAttempts).toBe(2);
    if (result.acquired) await result.handle.release();
  });

  it("aborts a Windows EPERM lock-read contention wait", async () => {
    stubPlatform("win32");
    contentionRead.lockPath = lockPath;
    contentionRead.linkError = Object.assign(new Error("lock exists"), {
      code: "EEXIST",
    });
    contentionRead.readError = Object.assign(
      new Error("lock is pending deletion"),
      {
        code: "EPERM",
      },
    );
    const controller = new AbortController();
    const wait = observeWaitTimer(500);
    const pending = acquireCredentialsLock(
      opts({ waitMs: 5000, pollIntervalMs: 500, signal: controller.signal }),
    );
    const waitWasArmed = await Promise.race([
      wait.armed.then(() => true),
      pending.then(() => false),
    ]);
    expect(waitWasArmed).toBe(true);
    await wait.armed;
    controller.abort();
    const clearedBeforeFire = wait.clearedBeforeFire();
    if (!clearedBeforeFire) wait.fire();

    const result = await pending;

    if (result.acquired) await result.handle.release();
    expect(clearedBeforeFire).toBe(true);
    expect(result).toEqual({ acquired: false });
    expect(contentionRead.readAttempts).toBe(1);
  });

  it("returns busy at the positive deadline without taking over", async () => {
    stubPlatform("win32");
    writeRawLock(lockPath, { pid: process.pid, acquisitionNonce: "held" });
    contentionRead.lockPath = lockPath;
    contentionRead.readError = Object.assign(new Error("lock read denied"), {
      code: "EPERM",
    });
    contentionRead.persistentReadError = true;
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const wait = observeWaitTimer(500);
    const pending = acquireCredentialsLock(
      opts({ waitMs: 500, pollIntervalMs: 500 }),
    );
    const waitWasArmed = await Promise.race([
      wait.armed.then(() => true),
      pending.then(() => false),
    ]);
    expect(waitWasArmed).toBe(true);
    now = 500;
    wait.fire();

    const result = await pending;

    expect(result).toEqual({ acquired: false });
    expect(contentionRead.linkAttempts).toBe(2);
    expect(contentionRead.readAttempts).toBe(2);
    expect(JSON.parse(readFileSync(lockPath, "utf8")).acquisitionNonce).toBe(
      "held",
    );
  });

  it("propagates a Windows EACCES reading a contended lock", async () => {
    stubPlatform("win32");
    writeRawLock(lockPath, { pid: process.pid, acquisitionNonce: "held" });
    contentionRead.lockPath = lockPath;
    const permissionError = Object.assign(new Error("lock read denied"), {
      code: "EACCES",
    });
    contentionRead.readError = permissionError;

    await expect(acquireCredentialsLock(opts({ waitMs: 100 }))).rejects.toBe(
      permissionError,
    );
  });

  it("propagates a Windows EPERM publishing the lock", async () => {
    stubPlatform("win32");
    contentionRead.lockPath = lockPath;
    const permissionError = Object.assign(new Error("lock link denied"), {
      code: "EPERM",
    });
    contentionRead.linkError = permissionError;

    await expect(acquireCredentialsLock(opts({ waitMs: 100 }))).rejects.toBe(
      permissionError,
    );
  });

  it("propagates a lock-read EPERM after EEXIST outside Windows", async () => {
    stubPlatform("linux");
    contentionRead.lockPath = lockPath;
    contentionRead.linkError = Object.assign(new Error("lock exists"), {
      code: "EEXIST",
    });
    const permissionError = Object.assign(new Error("lock read denied"), {
      code: "EPERM",
    });
    contentionRead.readError = permissionError;

    await expect(acquireCredentialsLock(opts({ waitMs: 100 }))).rejects.toBe(
      permissionError,
    );
    expect(contentionRead.readAttempts).toBe(1);
  });

  it("non-waiting acquire recovers after release exhaustion", async () => {
    const first = await acquireCredentialsLock(opts({ waitMs: 0 }));
    if (!first.acquired) throw new Error("the lock was not acquired");
    lockRemoval.refusals = 3;
    await first.handle.release();
    expect(JSON.parse(readFileSync(lockPath, "utf8")).acquisitionNonce).toBe(
      first.handle.nonce,
    );

    const second = await acquireCredentialsLock(opts({ waitMs: 0 }));

    expect(second.acquired).toBe(true);
    if (second.acquired) await second.handle.release();
  });

  it("returns an aborted waiter before release recovery settles", async () => {
    await acquireWithUnfinishedRelease();

    const held = holdNextLockUnlink(lockPath);
    const controller = new AbortController();
    const pending = acquireCredentialsLock(
      opts({ waitMs: 5000, signal: controller.signal }),
    );
    await held.entered;
    controller.abort();

    const stillWaiting = Symbol("still waiting");
    let outcome: Awaited<typeof pending> | typeof stillWaiting;
    try {
      outcome = await Promise.race([
        pending,
        new Promise<typeof stillWaiting>((resolve) => {
          setImmediate(() => resolve(stillWaiting));
        }),
      ]);
    } finally {
      held.release();
      await pending;
    }

    expect(outcome).toEqual({ acquired: false });
  });

  it("does not acquire after a positive wait budget expires during release recovery", async () => {
    await acquireWithUnfinishedRelease();
    vi.useFakeTimers();
    const held = holdNextLockUnlink(lockPath);
    let pending: Promise<AcquireCredentialsLockResult> | null = null;
    const stillWaiting = Symbol("still waiting");
    let outcome: AcquireCredentialsLockResult | typeof stillWaiting =
      stillWaiting;
    try {
      pending = acquireCredentialsLock(opts({ waitMs: 25 }));
      await held.entered;
      await vi.advanceTimersByTimeAsync(26);
      outcome = await Promise.race([pending, Promise.resolve(stillWaiting)]);
      expect(outcome).toEqual({ acquired: false });
    } finally {
      held.release();
      try {
        if (pending !== null) {
          const result = await pending;
          if (result.acquired) await result.handle.release();
        }
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it("shares a held recovery unlink with release and preserves a replacement lock", async () => {
    const firstHandle = await acquireWithUnfinishedRelease();

    lockRemoval.observedPath = lockPath;
    const held = holdNextLockUnlink(lockPath);
    const pending = acquireCredentialsLock(opts({ waitMs: 0 }));
    let originalRelease: Promise<void> | null = null;
    let ownerChecksWhileHeld = 0;
    let unlinkAttemptsWhileHeld = 0;
    let result: Awaited<typeof pending> | null = null;
    try {
      await held.entered;
      writeRawLock(lockPath, {
        pid: process.pid,
        pidStartTime: null,
        acquisitionNonce: "replacement",
        acquiredAt: Date.now(),
        reason: "replacement",
      });

      originalRelease = firstHandle.release();
      ownerChecksWhileHeld = lockRemoval.ownerChecks;
      unlinkAttemptsWhileHeld = lockRemoval.unlinkAttempts;
      held.release();

      [result] = await Promise.all([pending, originalRelease]);
    } finally {
      held.release();
      const joined = await Promise.allSettled([
        pending,
        originalRelease ?? Promise.resolve(),
      ]);
      const pendingResult = joined[0];
      const releaseResult = joined[1];
      if (pendingResult.status === "fulfilled" && pendingResult.value.acquired)
        await pendingResult.value.handle.release();
      if (pendingResult.status === "rejected") throw pendingResult.reason;
      if (releaseResult.status === "rejected") throw releaseResult.reason;
    }

    expect(ownerChecksWhileHeld).toBe(1);
    expect(unlinkAttemptsWhileHeld).toBe(1);
    expect(result?.acquired).toBe(false);
    expect(lockRemoval.ownerChecks).toBe(2);
    expect(lockRemoval.unlinkAttempts).toBe(1);
    expect(JSON.parse(readFileSync(lockPath, "utf8")).acquisitionNonce).toBe(
      "replacement",
    );
  });

  it("release() removes the lock file", async () => {
    const result = await acquireCredentialsLock(opts({ waitMs: 0 }));
    expect(result.acquired).toBe(true);
    if (!result.acquired) return;
    await result.handle.release();
    expect(() => readFileSync(lockPath, "utf8")).toThrow();
  });

  it("reports busy for a live holder that never frees it in time", async () => {
    // pid === process.pid is genuinely alive; a null fingerprint means "cannot
    // prove dead" -> assumed live -> never broken.
    writeRawLock(lockPath, { pid: process.pid, acquisitionNonce: "held" });
    const result = await acquireCredentialsLock(opts({ waitMs: 150 }));
    expect(result.acquired).toBe(false);
    // The live holder's lock is left intact.
    expect(JSON.parse(readFileSync(lockPath, "utf8")).acquisitionNonce).toBe(
      "held",
    );
  });

  it.skipIf(isWindows)(
    "takes over a lock whose holder pid is gone",
    async () => {
      vi.spyOn(process, "kill").mockImplementation(() => {
        throw Object.assign(new Error("no such process"), { code: "ESRCH" });
      });
      writeRawLock(lockPath, {
        pid: 999999,
        pidStartTime: "whatever",
        acquisitionNonce: "dead-holder",
      });
      const result = await acquireCredentialsLock(opts({ waitMs: 1000 }));
      expect(result.acquired).toBe(true);
      if (result.acquired) await result.handle.release();
    },
  );

  it.skipIf(isWindows)(
    "takes over a live pid whose start-time fingerprint no longer matches (recycled pid)",
    async () => {
      // process.pid is alive, but the recorded fingerprint is bogus, so the
      // current (real) fingerprint won't match -> provably a recycled pid.
      writeRawLock(lockPath, {
        pid: process.pid,
        pidStartTime: "stale-bogus-fingerprint",
        acquisitionNonce: "recycled",
      });
      const result = await acquireCredentialsLock(opts({ waitMs: 1000 }));
      expect(result.acquired).toBe(true);
      if (result.acquired) await result.handle.release();
    },
  );

  it("takes over an unparseable lock older than the orphan grace window", async () => {
    writeRawLock(lockPath, "this is not valid json");
    const old = new Date(Date.now() - ORPHAN_LOCK_GRACE_MS - 1000);
    utimesSync(lockPath, old, old);
    const result = await acquireCredentialsLock(opts({ waitMs: 1000 }));
    expect(result.acquired).toBe(true);
    if (result.acquired) await result.handle.release();
  });

  it("reports busy for an unparseable lock younger than the orphan grace window", async () => {
    writeRawLock(lockPath, "corrupt");
    const result = await acquireCredentialsLock(opts({ waitMs: 150 }));
    expect(result.acquired).toBe(false);
  });

  it("release() does not delete a lock re-acquired by someone else after a false takeover", async () => {
    const result = await acquireCredentialsLock(opts({ waitMs: 0 }));
    expect(result.acquired).toBe(true);
    if (!result.acquired) return;
    // Simulate a steal: another holder replaced our record while we still
    // believe we hold it. Owner-checked release must not remove theirs.
    const impostor = {
      pid: 424242,
      pidStartTime: null,
      acquisitionNonce: "impostor",
      acquiredAt: 0,
      reason: "impostor",
    };
    writeRawLock(lockPath, impostor);
    await result.handle.release();
    expect(JSON.parse(readFileSync(lockPath, "utf8")).acquisitionNonce).toBe(
      "impostor",
    );
  });

  it("returns busy immediately when the signal is already aborted", async () => {
    writeRawLock(lockPath, { pid: process.pid, acquisitionNonce: "held" });
    const controller = new AbortController();
    controller.abort();
    const result = await acquireCredentialsLock(
      opts({ waitMs: 5000, signal: controller.signal }),
    );
    expect(result.acquired).toBe(false);
  });

  it("aborting mid-wait cuts the wait short instead of blocking for waitMs", async () => {
    writeRawLock(lockPath, { pid: process.pid, acquisitionNonce: "held" });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 40);
    const started = Date.now();
    const result = await acquireCredentialsLock(
      opts({ waitMs: 10_000, signal: controller.signal }),
    );
    expect(result.acquired).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it.skipIf(isWindows)(
    "serializes concurrent contenders racing to break the same dead-holder lock",
    async () => {
      vi.spyOn(process, "kill").mockImplementation((pid: number) => {
        // Only the recorded dead holder is gone; this real test process (which
        // every contender's own lock records) stays alive, so contenders must
        // wait for each other rather than all breaking through at once.
        if (pid === 999999) {
          throw Object.assign(new Error("no such process"), { code: "ESRCH" });
        }
        return true;
      });
      writeRawLock(lockPath, {
        pid: 999999,
        pidStartTime: "x",
        acquisitionNonce: "dead",
      });
      const acquired = await Promise.all(
        Array.from({ length: 4 }, () =>
          (async () => {
            const r = await acquireCredentialsLock(opts({ waitMs: 10_000 }));
            if (r.acquired) await r.handle.release();
            return r.acquired;
          })(),
        ),
      );
      // Every contender eventually acquires (serialized), and no lock is leaked.
      expect(acquired.every(Boolean)).toBe(true);
      expect(() => readFileSync(lockPath, "utf8")).toThrow();
    },
    15_000,
  );
});

describe("withCredentialsLock", () => {
  let workDir: string;
  let lockPath: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "traycer-cred-withlock-test-"));
    lockPath = join(workDir, "credentials.lock");
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("runs the body under the lock and releases afterward", async () => {
    let ranWithLock = false;
    const result = await withCredentialsLock(
      { lockPath, reason: "t", waitMs: 0, pollIntervalMs: 25, signal: null },
      async () => {
        ranWithLock = readFileSync(lockPath, "utf8").length > 0;
        return "value";
      },
    );
    expect(result).toEqual({ acquired: true, value: "value" });
    expect(ranWithLock).toBe(true);
    expect(() => readFileSync(lockPath, "utf8")).toThrow();
  });

  it("skips the body and reports not-acquired when the lock is busy", async () => {
    writeRawLock(lockPath, { pid: process.pid, acquisitionNonce: "held" });
    let ran = false;
    const result = await withCredentialsLock(
      { lockPath, reason: "t", waitMs: 100, pollIntervalMs: 25, signal: null },
      async () => {
        ran = true;
      },
    );
    expect(result).toEqual({ acquired: false });
    expect(ran).toBe(false);
  });
});

describe("breakStaleLock", () => {
  let workDir: string;
  let lockPath: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "traycer-cred-break-test-"));
    lockPath = join(workDir, "credentials.lock");
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("removes the lock when it still holds the exact bytes we inspected", async () => {
    writeFileSync(lockPath, "STALE");
    expect(await breakStaleLock(lockPath, "STALE")).toBe("removed");
    expect(() => readFileSync(lockPath, "utf8")).toThrow();
  });

  it("leaves a lock that changed under us untouched and reports contended (re-read guard)", async () => {
    // A competitor already broke the stale lock and linked its own live one in
    // the gap. The re-read guard sees the bytes no longer match the stale entry
    // and bails without moving it - the live lock is left intact.
    writeFileSync(lockPath, "FRESH");
    expect(await breakStaleLock(lockPath, "STALE")).toBe("contended");
    expect(readFileSync(lockPath, "utf8")).toBe("FRESH");
  });

  it("reports contended without throwing when the lock is already gone", async () => {
    expect(await breakStaleLock(lockPath, "STALE")).toBe("contended");
  });
});

describe("queryPidStartFingerprint", () => {
  it("is timezone-invariant for the same live pid", () => {
    // A desktop holder in local time and a differently-zoned CLI contender must
    // fingerprint a live pid identically, or one steals the other's live lock.
    const saved = process.env.TZ;
    process.env.TZ = "UTC";
    const utc = queryPidStartFingerprint(process.pid);
    process.env.TZ = "Asia/Kolkata";
    const kolkata = queryPidStartFingerprint(process.pid);
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
    expect(utc).toBe(kolkata);
  });
});
