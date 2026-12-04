import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readCredentialsFile,
  writeCredentialsFile,
  type StoredCredentials,
} from "../credentials";
import {
  createCredentialsMutationStore,
  CredentialsStoreUnavailableError,
  type MutationResult,
  quarantinePath,
  spentBaseMarkerPath,
  type CredentialsMutationStore,
  type RefreshFn,
  type RefreshResult,
} from "../credentials-mutation";
import {
  acquireCredentialsLock,
  queryPidStartFingerprint,
} from "../credentials-lock";
import { credentialsSignOutGenerationPath } from "../credentials-sign-out";
import { readSidecar, writeSidecarState } from "../credentials-wal";
import { createCaseWorkDir, endCaseWorkDir } from "./credentials-run-root";

// Reload shared-worker modules so the lock path binds this file’s fs/promises mock.
vi.hoisted(() => {
  vi.resetModules();
});

const lockContention = vi.hoisted(() => ({
  lockPath: "",
  onLockBusy: null as (() => void) | null,
}));
const markerRenameFault = vi.hoisted(() => ({
  path: "",
  active: false,
  hold: false,
  failTemporaryCleanup: false,
  entered: null as (() => void) | null,
  release: null as (() => void) | null,
}));
const markerPublishFault = vi.hoisted(() => ({
  path: "",
  errorCode: null as string | null,
  attempts: 0,
  failuresRemaining: 0,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    renameSync: vi.fn((...args: Parameters<typeof actual.renameSync>) => {
      if (
        markerPublishFault.errorCode !== null &&
        String(args[1]) === markerPublishFault.path
      ) {
        markerPublishFault.attempts += 1;
        if (
          markerPublishFault.failuresRemaining === -1 ||
          markerPublishFault.failuresRemaining > 0
        ) {
          if (markerPublishFault.failuresRemaining > 0)
            markerPublishFault.failuresRemaining -= 1;
          throw Object.assign(new Error("simulated marker publish failure"), {
            code: markerPublishFault.errorCode,
          });
        }
      }
      return actual.renameSync(...args);
    }),
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    link: vi.fn((...args: Parameters<typeof actual.link>) =>
      actual.link(...args).catch((error: unknown) => {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "EEXIST" &&
          String(args[1]) === lockContention.lockPath
        ) {
          lockContention.onLockBusy?.();
        }
        throw error;
      }),
    ),
    writeFile: vi.fn(async (...args: Parameters<typeof actual.writeFile>) => {
      const target = String(args[0]);
      if (
        markerRenameFault.hold &&
        target.startsWith(`${markerRenameFault.path}.`) &&
        target.endsWith(".tmp")
      ) {
        markerRenameFault.entered?.();
        await new Promise<void>((resolve) => {
          markerRenameFault.release = resolve;
        });
        markerRenameFault.hold = false;
      }
      return actual.writeFile(...args);
    }),
    rename: vi.fn(async (...args: Parameters<typeof actual.rename>) => {
      if (
        markerRenameFault.active &&
        String(args[1]) === markerRenameFault.path
      ) {
        throw Object.assign(new Error("simulated marker replacement denial"), {
          code: "EACCES",
        });
      }
      return actual.rename(...args);
    }),
    rm: vi.fn(async (...args: Parameters<typeof actual.rm>) => {
      if (
        markerRenameFault.failTemporaryCleanup &&
        String(args[0]).startsWith(`${markerRenameFault.path}.`)
      ) {
        markerRenameFault.failTemporaryCleanup = false;
        throw Object.assign(new Error("simulated temporary cleanup denial"), {
          code: "EACCES",
        });
      }
      return actual.rm(...args);
    }),
  };
});

const CREDS: StoredCredentials = {
  token: "tok-0",
  refreshToken: "rt-0",
  savedAt: "2026-01-01T00:00:00.000Z",
  user: { id: "u1", email: "ada@traycer.ai", name: "Ada" },
};

const isWindows = process.platform === "win32";
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

// A read-only parent dir blocks temp creation, forcing every WAL write to fail
// -> commit-failed, while reads still succeed. Root and Windows ignore the bits.
const canForceCommitFailure = !isWindows && !isRoot;

// The lock wait the desktop and CLI stores pass in production.
const PRODUCTION_LOCK_WAIT_MS = 12_000;

// The continuation retry interval the desktop and CLI stores pass in production.
const PRODUCTION_CONTINUATION_RETRY_MS = 1_000;

describe("credentials mutation store", () => {
  let workDir: string;
  let credentialsPath: string;
  let metaPath: string;
  let lockPath: string;
  const stores: CredentialsMutationStore[] = [];

  function makeStore(refresh: RefreshFn): CredentialsMutationStore {
    return makeStoreWaiting(refresh, 500);
  }

  function makeStoreWaiting(
    refresh: RefreshFn,
    lockWaitMs: number,
  ): CredentialsMutationStore {
    return makeStoreTimed(refresh, lockWaitMs, 15);
  }

  function makeStoreTimed(
    refresh: RefreshFn,
    lockWaitMs: number,
    continuationRetryMs: number,
  ): CredentialsMutationStore {
    const store = createCredentialsMutationStore({
      paths: { credentialsPath, metaPath, lockPath },
      onDiskPressure: null,
      refresh,
      lockWaitMs,
      lockPollIntervalMs: 25,
      continuationRetryMs,
    });
    stores.push(store);
    return store;
  }

  const timerSpies: { mockRestore: () => void }[] = [];

  // Parks every timer armed with exactly `intervalMs`, which is the store's
  // continuation retry interval and no other timer on these paths (the lock
  // polls at 25 ms and retries a release at 15 ms, the WAL retries a commit at
  // 20 ms). A parked callback never runs and its handle is already cleared, so
  // the store's own clearTimeout on it is a no-op. Everything else keeps the
  // real clock.
  function holdContinuationRetries(intervalMs: number): {
    heldCount: () => number;
  } {
    const realSetTimeout = globalThis.setTimeout;
    const held: Parameters<typeof setTimeout>[0][] = [];
    const spy = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation((handler, delay) => {
        if (delay !== intervalMs) return realSetTimeout(handler, delay);
        held.push(handler);
        const handle = realSetTimeout(() => undefined, 0);
        clearTimeout(handle);
        return handle;
      });
    timerSpies.push(spy);
    return { heldCount: () => held.length };
  }

  // Refresh stub: records call count, mints a deterministic distinct pair.
  function refreshStub(behavior: (token: string) => RefreshResult): {
    fn: RefreshFn;
    calls: () => number;
  } {
    let count = 0;
    return {
      fn: async ({ token }) => {
        count += 1;
        return behavior(token);
      },
      calls: () => count,
    };
  }

  function singleUseRefreshServer(): {
    readonly fn: RefreshFn;
    readonly requests: () => readonly { token: string; rotationCode: string }[];
  } {
    const results = new Map<string, { code: string; result: RefreshResult }>();
    const seen: { token: string; rotationCode: string }[] = [];
    return {
      fn: async ({ token, rotationCode }) => {
        seen.push({ token, rotationCode });
        const existing = results.get(token);
        if (existing !== undefined) {
          if (existing.code !== rotationCode) {
            throw new Error("single-use refresh code mismatch");
          }
          return existing.result;
        }
        const result: RefreshResult = {
          kind: "refreshed",
          token: `${token}::server-pair`,
          refreshToken: `rt::${token}::server-pair`,
        };
        results.set(token, { code: rotationCode, result });
        return result;
      },
      requests: () => seen,
    };
  }

  const rotateOk = (token: string): RefreshResult => ({
    kind: "refreshed",
    token: `${token}::r`,
    refreshToken: `rt::${token}`,
  });

  beforeEach(() => {
    workDir = createCaseWorkDir("traycer-cred-mut-test-");
    credentialsPath = join(workDir, "credentials");
    metaPath = join(workDir, "credentials.meta.json");
    // The lock lives in its own subdir so the commit-failure tests can freeze
    // only the credentials+meta dir (blocking their writes) while lock
    // acquisition and reads still work (0o500 keeps search+read).
    mkdirSync(join(workDir, "lock"), { recursive: true, mode: 0o700 });
    lockPath = join(workDir, "lock", "credentials.lock");
    lockContention.lockPath = lockPath;
    lockContention.onLockBusy = null;
    markerRenameFault.path = "";
    markerRenameFault.active = false;
    markerRenameFault.failTemporaryCleanup = false;
    markerPublishFault.path = "";
    markerPublishFault.errorCode = null;
    markerPublishFault.attempts = 0;
    markerPublishFault.failuresRemaining = 0;
  });

  afterEach(() => {
    lockContention.onLockBusy = null;
    for (const spy of timerSpies) spy.mockRestore();
    timerSpies.length = 0;
    for (const store of stores) store.dispose();
    stores.length = 0;
    endCaseWorkDir(workDir);
  });

  async function seedSignedIn(store: CredentialsMutationStore): Promise<void> {
    const result = await store.signIn(CREDS, false, null);
    expect(result.outcome).toBe("applied");
  }

  describe("rotate", () => {
    it("does not arm or refresh after demand retires while waiting for the lock", async () => {
      const refresh = vi.fn(async ({ token }: Parameters<RefreshFn>[0]) =>
        rotateOk(token),
      );
      const store = makeStore(refresh);
      await seedSignedIn(store);
      const holder = await acquireCredentialsLock({
        lockPath,
        reason: "test holds credentials lock",
        waitMs: 0,
        pollIntervalMs: 25,
        signal: null,
      });
      if (!holder.acquired) throw new Error("expected to acquire lock");

      let needed = true;
      const stillNeeded = vi.fn(() => needed);
      const rotate = store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
        stillNeeded,
      });
      const waiting = new Promise<void>((resolve) => {
        lockContention.onLockBusy = resolve;
      });
      await waiting;
      needed = false;
      await holder.handle.release();

      const result = await rotate;
      expect(result.outcome).toBe("refresh-network");
      expect(stillNeeded).toHaveBeenCalledTimes(1);
      expect(refresh).not.toHaveBeenCalled();
      expect(existsSync(spentBaseMarkerPath(credentialsPath))).toBe(false);
    });

    it("refreshes when rotate demand is still live after acquiring the lock", async () => {
      const refresh = vi.fn(async ({ token }: Parameters<RefreshFn>[0]) =>
        rotateOk(token),
      );
      const store = makeStore(refresh);
      await seedSignedIn(store);

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
        stillNeeded: () => true,
      });

      expect(result.outcome).toBe("applied");
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(existsSync(spentBaseMarkerPath(credentialsPath))).toBe(false);
    });

    it("does not spend when an abort signal fires while staging the marker", async () => {
      const refresh = vi.fn(async ({ token }: Parameters<RefreshFn>[0]) =>
        rotateOk(token),
      );
      const store = makeStore(refresh);
      await seedSignedIn(store);
      markerRenameFault.path = spentBaseMarkerPath(credentialsPath);
      markerRenameFault.hold = true;
      let entered: () => void = () => undefined;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      markerRenameFault.entered = entered;
      const controller = new AbortController();
      const rotate = store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: controller.signal,
      });
      await enteredPromise;
      controller.abort();
      const releaseMarker = markerRenameFault.release;
      if (releaseMarker === null) throw new Error("marker stage was not held");
      releaseMarker();

      const result = await rotate;
      expect(result.outcome).toBe("refresh-network");
      expect(refresh).not.toHaveBeenCalled();
      expect(existsSync(spentBaseMarkerPath(credentialsPath))).toBe(false);
    });

    it("releases one reserve piece and retries an ENOSPC marker publish", async () => {
      const refresh = vi.fn(async ({ token }: Parameters<RefreshFn>[0]) =>
        rotateOk(token),
      );
      const store = makeStore(refresh);
      await seedSignedIn(store);
      writeFileSync(`${credentialsPath}.reserve.0`, Buffer.alloc(64 * 1024), {
        mode: 0o600,
      });
      markerRenameFault.path = spentBaseMarkerPath(credentialsPath);
      markerRenameFault.hold = true;
      let entered: () => void = () => undefined;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      markerRenameFault.entered = entered;
      const rotate = store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
        stillNeeded: () => true,
      });
      await enteredPromise;
      markerPublishFault.path = spentBaseMarkerPath(credentialsPath);
      markerPublishFault.errorCode = "ENOSPC";
      markerPublishFault.failuresRemaining = 1;
      const releaseMarker = markerRenameFault.release;
      if (releaseMarker === null) throw new Error("marker stage was not held");
      releaseMarker();

      const result = await rotate;
      expect(result.outcome).toBe("applied");
      expect(markerPublishFault.attempts).toBe(2);
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("surfaces persistent ENOSPC marker publish failure without refreshing", async () => {
      const refresh = vi.fn(async ({ token }: Parameters<RefreshFn>[0]) =>
        rotateOk(token),
      );
      const store = makeStore(refresh);
      await seedSignedIn(store);
      markerRenameFault.path = spentBaseMarkerPath(credentialsPath);
      markerRenameFault.hold = true;
      let entered: () => void = () => undefined;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      markerRenameFault.entered = entered;
      const rotate = store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
        stillNeeded: () => true,
      });
      await enteredPromise;
      markerPublishFault.path = spentBaseMarkerPath(credentialsPath);
      markerPublishFault.errorCode = "ENOSPC";
      markerPublishFault.failuresRemaining = -1;
      const releaseMarker = markerRenameFault.release;
      if (releaseMarker === null) throw new Error("marker stage was not held");
      releaseMarker();

      const result = await rotate;
      expect(result.outcome).toBe("disk-full");
      expect(markerPublishFault.attempts).toBe(1);
      expect(refresh).not.toHaveBeenCalled();
      expect(existsSync(spentBaseMarkerPath(credentialsPath))).toBe(false);
    });

    it("does not retry or refresh when the post-stage demand guard throws ENOSPC", async () => {
      const refresh = vi.fn(async ({ token }: Parameters<RefreshFn>[0]) =>
        rotateOk(token),
      );
      const store = makeStore(refresh);
      await seedSignedIn(store);
      markerRenameFault.path = spentBaseMarkerPath(credentialsPath);
      markerRenameFault.hold = true;
      let entered: () => void = () => undefined;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      markerRenameFault.entered = entered;
      const guardError = Object.assign(new Error("demand guard failed"), {
        code: "ENOSPC",
      });
      let guardCalls = 0;
      const stillNeeded = vi.fn(() => {
        guardCalls += 1;
        if (guardCalls === 1) return true;
        throw guardError;
      });
      const rotate = store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
        stillNeeded,
      });
      await enteredPromise;
      const rejection = expect(rotate).rejects.toMatchObject({
        name: "CredentialsStoreUnavailableError",
        cause: { cause: guardError },
      });
      const releaseMarker = markerRenameFault.release;
      if (releaseMarker === null) throw new Error("marker stage was not held");
      releaseMarker();

      await rejection;
      expect(stillNeeded).toHaveBeenCalledTimes(2);
      expect(markerPublishFault.attempts).toBe(0);
      expect(refresh).not.toHaveBeenCalled();
      expect(existsSync(spentBaseMarkerPath(credentialsPath))).toBe(false);
    });

    it("does not spend refresh when demand retires while arming the spent-base marker", async () => {
      const refresh = vi.fn(async ({ token }: Parameters<RefreshFn>[0]) =>
        rotateOk(token),
      );
      const store = makeStore(refresh);
      await seedSignedIn(store);
      markerRenameFault.path = spentBaseMarkerPath(credentialsPath);
      markerRenameFault.hold = true;
      const previousMarker = {
        spentTokenDigest: createHash("sha256")
          .update(CREDS.token, "utf8")
          .digest("hex"),
        rotationCode: "A".repeat(43),
        at: new Date(Date.now() - 61_000).toISOString(),
        ownerPid: process.ppid,
        ownerFingerprint: queryPidStartFingerprint(process.ppid),
      };
      writeFileSync(markerRenameFault.path, JSON.stringify(previousMarker), {
        mode: 0o600,
      });
      let entered: () => void = () => undefined;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      markerRenameFault.entered = entered;
      let release: () => void = () => undefined;
      let needed = true;
      const rotate = store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
        stillNeeded: () => needed,
      });
      await enteredPromise;
      needed = false;
      const releaseMarker = markerRenameFault.release;
      if (releaseMarker === null) throw new Error("marker rename was not held");
      releaseMarker();

      const result = await rotate;
      expect(result.outcome).toBe("refresh-network");
      expect(refresh).not.toHaveBeenCalled();
      expect(JSON.parse(readFileSync(markerRenameFault.path, "utf8"))).toEqual(
        previousMarker,
      );
    });

    it("spends once when a live successor joins while the spent-base marker is being armed", async () => {
      const refresh = vi.fn(async ({ token }: Parameters<RefreshFn>[0]) =>
        rotateOk(token),
      );
      const store = makeStore(refresh);
      await seedSignedIn(store);
      markerRenameFault.path = spentBaseMarkerPath(credentialsPath);
      markerRenameFault.hold = true;
      let entered: () => void = () => undefined;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      markerRenameFault.entered = entered;
      let needed = true;
      const rotate = store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
        stillNeeded: () => needed,
      });
      await enteredPromise;

      needed = false;
      needed = true;
      const releaseMarker = markerRenameFault.release;
      if (releaseMarker === null) throw new Error("marker rename was not held");
      releaseMarker();

      const result = await rotate;
      expect(result.outcome).toBe("applied");
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(existsSync(spentBaseMarkerPath(credentialsPath))).toBe(false);
    });

    it("refreshes once when a live successor replaces demand while arming the marker", async () => {
      const refresh = vi.fn(async ({ token }: Parameters<RefreshFn>[0]) =>
        rotateOk(token),
      );
      const store = makeStore(refresh);
      await seedSignedIn(store);
      markerRenameFault.path = spentBaseMarkerPath(credentialsPath);
      markerRenameFault.hold = true;
      const previousMarker = {
        spentTokenDigest: createHash("sha256")
          .update(CREDS.token, "utf8")
          .digest("hex"),
        rotationCode: "A".repeat(43),
        at: new Date(Date.now() - 61_000).toISOString(),
        ownerPid: process.ppid,
        ownerFingerprint: queryPidStartFingerprint(process.ppid),
      };
      writeFileSync(markerRenameFault.path, JSON.stringify(previousMarker), {
        mode: 0o600,
      });
      let entered: () => void = () => undefined;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      markerRenameFault.entered = entered;
      const demands = new Set(["starter"]);
      const rotate = store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
        stillNeeded: () => demands.size > 0,
      });
      await enteredPromise;
      demands.delete("starter");
      demands.add("successor");
      const releaseMarker = markerRenameFault.release;
      if (releaseMarker === null) throw new Error("marker rename was not held");
      releaseMarker();

      const result = await rotate;
      expect(result.outcome).toBe("applied");
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(existsSync(spentBaseMarkerPath(credentialsPath))).toBe(false);
    });

    it("leaves an empty canonical slot after cancellation despite temp cleanup failure", async () => {
      const refresh = vi.fn(async ({ token }: Parameters<RefreshFn>[0]) =>
        rotateOk(token),
      );
      const store = makeStore(refresh);
      await seedSignedIn(store);
      markerRenameFault.path = spentBaseMarkerPath(credentialsPath);
      markerRenameFault.hold = true;
      markerRenameFault.failTemporaryCleanup = true;
      let entered: () => void = () => undefined;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      markerRenameFault.entered = entered;
      let needed = true;
      const rotate = store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
        stillNeeded: () => needed,
      });
      await enteredPromise;
      needed = false;
      const releaseMarker = markerRenameFault.release;
      if (releaseMarker === null) throw new Error("marker rename was not held");
      releaseMarker();

      const cancelled = await rotate;
      expect(cancelled.outcome).toBe("refresh-network");
      expect(existsSync(spentBaseMarkerPath(credentialsPath))).toBe(false);

      const sibling = makeStore(refresh);
      const retry = await sibling.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(retry.outcome).toBe("applied");
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("preserves the prior spent-base code when cancelled temp cleanup fails", async () => {
      const refreshCodes: string[] = [];
      const refresh = vi.fn(
        async ({ token, rotationCode }: Parameters<RefreshFn>[0]) => {
          refreshCodes.push(rotationCode);
          return rotateOk(token);
        },
      );
      const store = makeStore(refresh);
      await seedSignedIn(store);
      markerRenameFault.path = spentBaseMarkerPath(credentialsPath);
      markerRenameFault.hold = true;
      markerRenameFault.failTemporaryCleanup = true;
      const previousMarker = {
        spentTokenDigest: createHash("sha256")
          .update(CREDS.token, "utf8")
          .digest("hex"),
        rotationCode: "A".repeat(43),
        at: new Date(Date.now() - 61_000).toISOString(),
        ownerPid: process.ppid,
        ownerFingerprint: queryPidStartFingerprint(process.ppid),
      };
      writeFileSync(markerRenameFault.path, JSON.stringify(previousMarker), {
        mode: 0o600,
      });
      let entered: () => void = () => undefined;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      markerRenameFault.entered = entered;
      let needed = true;
      const rotate = store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
        stillNeeded: () => needed,
      });
      await enteredPromise;
      needed = false;
      const releaseMarker = markerRenameFault.release;
      if (releaseMarker === null) throw new Error("marker rename was not held");
      releaseMarker();

      const cancelled = await rotate;
      expect(cancelled.outcome).toBe("refresh-network");
      const survivingMarker = JSON.parse(
        readFileSync(markerRenameFault.path, "utf8"),
      ) as { rotationCode: string };
      expect(survivingMarker.rotationCode).toBe(previousMarker.rotationCode);
      expect(refresh).not.toHaveBeenCalled();

      const sibling = makeStore(refresh);
      const retry = await sibling.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(retry.outcome).toBe("applied");
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(refreshCodes).toEqual([previousMarker.rotationCode]);
    });

    it("sends a 43-character code matching the armed marker", async () => {
      const server = singleUseRefreshServer();
      let markerCode: string | null = null;
      const store = makeStore(async (args) => {
        const marker = JSON.parse(
          readFileSync(spentBaseMarkerPath(credentialsPath), "utf8"),
        ) as {
          rotationCode: string;
        };
        markerCode = marker.rotationCode;
        return server.fn(args);
      });
      await seedSignedIn(store);

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(markerCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(server.requests()).toEqual([
        { token: CREDS.token, rotationCode: markerCode },
      ]);
    });

    it("refreshes and commits when the token matches (applied)", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("applied");
      expect(result.credentials?.token).toBe("tok-0::r");
      expect((await readCredentialsFile(credentialsPath))?.token).toBe(
        "tok-0::r",
      );
      expect(refresh.calls()).toBe(1);
    });

    it("adopts the file pair without spending when a sibling already rotated (superseded)", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      // Simulate a sibling having rotated the file out from under us.
      await writeCredentialsFile(
        credentialsPath,
        { ...CREDS, token: "sibling-tok" },
        0,
      );
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("superseded");
      expect(result.credentials?.token).toBe("sibling-tok");
      expect(refresh.calls()).toBe(0); // no spend
    });

    it("returns deleted without spending when the file is gone", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("deleted");
      expect(refresh.calls()).toBe(0);
    });

    it("returns user-mismatch without spending for a foreign file", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await writeCredentialsFile(
        credentialsPath,
        { ...CREDS, user: { ...CREDS.user, id: "other" } },
        0,
      );
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("user-mismatch");
      expect(result.credentials?.user.id).toBe("other");
      expect(refresh.calls()).toBe(0);
    });

    it("keeps the file on an authn-confirmed rejection (refresh-rejected)", async () => {
      const refresh = refreshStub(() => ({
        kind: "rejected",
        rejection: { kind: "credential", revocation: null },
      }));
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("refresh-rejected-credential");
      // File kept (settled decision: only explicit intent destroys shared state).
      expect((await readCredentialsFile(credentialsPath))?.token).toBe(
        CREDS.token,
      );
    });

    it("writes nothing on a transient refresh failure (refresh-network)", async () => {
      const refresh = refreshStub(() => ({ kind: "network-error" }));
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("refresh-network");
      expect((await readCredentialsFile(credentialsPath))?.token).toBe(
        CREDS.token,
      );
    });

    it("reports lock-busy without spending when a live holder keeps the lock", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.pid, acquisitionNonce: "held" }),
      );
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("lock-busy");
      expect(refresh.calls()).toBe(0);
    });

    it("two racing rotations serialize under the lock: exactly one spend, the other adopts", async () => {
      let spends = 0;
      let spendEntered: () => void = () => {};
      const winnerInsideLock = new Promise<void>((resolve) => {
        spendEntered = resolve;
      });
      let secondSpendEntered: () => void = () => {};
      const loserEnteredSpend = new Promise<void>((resolve) => {
        secondSpendEntered = resolve;
      });
      let releaseSpend: () => void = () => {};
      const spendGate = new Promise<void>((resolve) => {
        releaseSpend = resolve;
      });
      const heldRefresh: RefreshFn = async ({ token }) => {
        spends += 1;
        if (spends === 1) spendEntered();
        else secondSpendEntered();
        await spendGate;
        return rotateOk(token);
      };
      const a = makeStoreWaiting(heldRefresh, PRODUCTION_LOCK_WAIT_MS);
      const b = makeStoreWaiting(heldRefresh, PRODUCTION_LOCK_WAIT_MS);
      await seedSignedIn(a);
      const rotateArgs = {
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      };

      const winning = a.rotate(rotateArgs);
      await winnerInsideLock;
      const loserFoundLockBusy = new Promise<void>((resolve) => {
        lockContention.onLockBusy = resolve;
      });
      const losing = b.rotate(rotateArgs);
      await Promise.race([loserFoundLockBusy, loserEnteredSpend]);
      expect(spends).toBe(1);
      releaseSpend();
      const [ra, rb] = await Promise.all([winning, losing]);

      expect(spends).toBe(1);
      expect(ra.outcome).toBe("applied");
      expect(rb.outcome).toBe("superseded");
    });
  });

  describe("signIn / signOut", () => {
    it.each([
      ["fresh sign-out", "directory"],
      ["fresh sign-out", "stale marker with EACCES"],
      ["pending sign-out recovery", "directory"],
      ["pending sign-out recovery", "stale marker with EACCES"],
    ] as const)(
      "%s remains usable with a %s marker path",
      async (transition, obstruction) => {
        const refresh = refreshStub(rotateOk);
        const store = makeStore(refresh.fn);
        await seedSignedIn(store);
        const markerPath = credentialsSignOutGenerationPath(credentialsPath);
        const staleMarker = "37\n";
        if (obstruction === "directory") {
          mkdirSync(markerPath);
        } else {
          writeFileSync(markerPath, staleMarker);
          markerRenameFault.path = markerPath;
          markerRenameFault.active = true;
        }

        if (transition === "pending sign-out recovery") {
          const read = await readSidecar(metaPath);
          if (read.kind !== "present") {
            throw new Error("the signed-in WAL state was not present");
          }
          if (obstruction === "stale marker with EACCES") {
            rmSync(credentialsPath, { force: true });
          }
          await writeSidecarState(metaPath, {
            ...read.state,
            pending: {
              op: "signOut",
              nextEpoch: read.state.epoch + 1,
              targetDigest: null,
              floorCandidate: read.state.mtimeFloorMs,
            },
          });
        }

        let transitionResult: MutationResult | null = null;
        let transitionError: unknown = null;
        try {
          transitionResult =
            transition === "fresh sign-out"
              ? await store.signOut(null)
              : await store.rotate({
                  expectedUserId: CREDS.user.id,
                  expectedToken: CREDS.token,
                  refreshTokenOverride: null,
                  signal: null,
                });
        } catch (error) {
          transitionError = error;
        }
        if (transition === "pending sign-out recovery") {
          expect(await readCredentialsFile(credentialsPath)).toBeNull();
        }
        let signedIn: MutationResult | null = null;
        let signInError: unknown = null;
        try {
          signedIn = await store.signIn(
            { ...CREDS, token: "tok-after-marker-block" },
            false,
            null,
          );
        } catch (error) {
          signInError = error;
        }
        markerRenameFault.active = false;

        expect(transitionResult).not.toBeNull();
        expect(transitionError).toBeNull();
        expect(signInError).toBeNull();
        if (transition === "fresh sign-out") {
          expect(transitionResult?.outcome).toBe("deleted");
        } else {
          expect(transitionResult?.outcome).toBe("deleted");
          expect(refresh.calls()).toBe(0);
        }
        expect(signedIn?.outcome).toBe("applied");
        expect((await readCredentialsFile(credentialsPath))?.token).toBe(
          "tok-after-marker-block",
        );
        if (obstruction === "stale marker with EACCES") {
          expect(readFileSync(markerPath, "utf8")).toBe(staleMarker);
        }
      },
    );

    it.each([null, "{", "null"])(
      "records sign-out and preserves the marker on sign-in (prior contents %j)",
      async (priorContents) => {
        const store = makeStore(refreshStub(rotateOk).fn);
        await seedSignedIn(store);
        const markerPath = credentialsSignOutGenerationPath(credentialsPath);
        if (priorContents === null) {
          expect(existsSync(markerPath)).toBe(false);
        } else {
          writeFileSync(markerPath, priorContents);
        }

        const out = await store.signOut(null);
        const markerAfterSignOut = readFileSync(markerPath, "utf8");
        const back = await store.signIn(
          { ...CREDS, token: "tok-2" },
          false,
          null,
        );

        expect(back.outcome).toBe("applied");
        expect(out.outcome).toBe("deleted");
        expect((await readCredentialsFile(credentialsPath))?.token).toBe(
          "tok-2",
        );
        expect(markerAfterSignOut).not.toBe(priorContents);
        expect(readFileSync(markerPath, "utf8")).toBe(markerAfterSignOut);
      },
    );

    it("preserveRefreshTokenIfBlank carries over the on-disk refresh token read fresh under the lock", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const result = await store.signIn(
        { ...CREDS, token: "tok-2", refreshToken: "" },
        true,
        null,
      );
      expect(result.outcome).toBe("applied");
      expect(result.credentials?.refreshToken).toBe(CREDS.refreshToken);
      expect((await readCredentialsFile(credentialsPath))?.refreshToken).toBe(
        CREDS.refreshToken,
      );
    });

    it("preserveRefreshTokenIfBlank does not resurrect a refresh token when there is no file yet", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      const result = await store.signIn(
        { ...CREDS, refreshToken: "" },
        true,
        null,
      );
      expect(result.outcome).toBe("applied");
      expect(result.credentials?.refreshToken).toBe("");
    });

    it("a blank refreshToken is written as-is when preserveRefreshTokenIfBlank is false", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const result = await store.signIn(
        { ...CREDS, token: "tok-2", refreshToken: "" },
        false,
        null,
      );
      expect(result.outcome).toBe("applied");
      expect(result.credentials?.refreshToken).toBe("");
    });

    it("preserveRefreshTokenIfBlank never pairs a foreign refresh token with a different account", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const result = await store.signIn(
        {
          ...CREDS,
          token: "tok-2",
          refreshToken: "",
          user: { id: "u2", email: "bo@traycer.ai", name: "Bo" },
        },
        true,
        null,
      );
      expect(result.outcome).toBe("applied");
      expect(result.credentials?.refreshToken).toBe("");
      expect(result.credentials?.user.id).toBe("u2");
      expect((await readCredentialsFile(credentialsPath))?.refreshToken).toBe(
        "",
      );
    });
  });

  describe("signOutIfToken (conditional delete under the file lock)", () => {
    it("deletes only an exact token match; anything else is kept as superseded", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const kept = await store.signOutIfToken("tok-other", null);
      expect(kept.outcome).toBe("superseded");
      expect(kept.credentials?.token).toBe("tok-0");
      expect(await readCredentialsFile(credentialsPath)).toEqual(CREDS);

      const deleted = await store.signOutIfToken("tok-0", null);
      expect(deleted.outcome).toBe("deleted");
      expect(await readCredentialsFile(credentialsPath)).toBeNull();

      // Absent file: nothing to undo, reported as kept, never an error.
      const absent = await store.signOutIfToken("tok-0", null);
      expect(absent.outcome).toBe("superseded");
      expect(absent.credentials).toBeNull();
    });

    it("window A's stale undo vs window B's signIn on the shared file: B survives either order", async () => {
      // Two independent stores on the SAME paths model two windows' main-side
      // mutations serialized only by the real file lock.
      const storeA = makeStoreWaiting(
        refreshStub(rotateOk).fn,
        PRODUCTION_LOCK_WAIT_MS,
      );
      const storeB = makeStoreWaiting(
        refreshStub(rotateOk).fn,
        PRODUCTION_LOCK_WAIT_MS,
      );
      const bPair: StoredCredentials = {
        ...CREDS,
        token: "tok-b",
        refreshToken: "rt-b",
      };

      // Order 1: B's sign-in lands first. A's conditional delete compares
      // INSIDE its own lock acquisition, observes B's pair, and keeps it —
      // the interleave that a composed get()+delete() would have destroyed.
      await storeA.signIn(CREDS, false, null);
      expect((await storeB.signIn(bPair, false, null)).outcome).toBe("applied");
      const staleUndo = await storeA.signOutIfToken("tok-0", null);
      expect(staleUndo.outcome).toBe("superseded");
      expect((await readCredentialsFile(credentialsPath))?.token).toBe("tok-b");

      // Order 2: A's undo lands first (deletes its own stale pair), then B
      // signs in — B's pair is the end state either way.
      rmSync(credentialsPath, { force: true });
      await storeA.signIn(CREDS, false, null);
      expect((await storeA.signOutIfToken("tok-0", null)).outcome).toBe(
        "deleted",
      );
      expect((await storeB.signIn(bPair, false, null)).outcome).toBe("applied");
      expect((await readCredentialsFile(credentialsPath))?.token).toBe("tok-b");

      // And concurrently, for good measure: whichever side wins the lock,
      // the file never ends up without B's pair.
      rmSync(credentialsPath, { force: true });
      await storeA.signIn(CREDS, false, null);
      const [bOut, aOut] = await Promise.all([
        storeB.signIn(bPair, false, null),
        storeA.signOutIfToken("tok-0", null),
      ]);
      expect(bOut.outcome).toBe("applied");
      expect(["deleted", "superseded"]).toContain(aOut.outcome);
      expect((await readCredentialsFile(credentialsPath))?.token).toBe("tok-b");
    });
  });

  describe("quarantine (pending conditional deletes, durable)", () => {
    function digestOf(token: string): string {
      return createHash("sha256").update(token, "utf8").digest("hex");
    }

    it("suppresses a quarantined pair from every read — including a fresh store instance — and the drain completes the delete", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const qPath = quarantinePath(credentialsPath);
      writeFileSync(
        qPath,
        JSON.stringify({ tokenDigests: [digestOf(CREDS.token)] }),
      );
      // The pair is durable on disk, but no reader is served it.
      expect(await readCredentialsFile(credentialsPath)).toEqual(CREDS);
      expect(await store.read()).toBeNull();

      // RELAUNCH: a brand-new store over the same files (the app restarted
      // after a failed delete). Suppression holds from the persisted record,
      // and the startup drain completes the delete before anything adopts.
      const relaunched = makeStore(refreshStub(rotateOk).fn);
      expect(await relaunched.read()).toBeNull();
      expect(await relaunched.drainQuarantine(null)).toBe(true);
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
      expect(existsSync(qPath)).toBe(false);
      expect(await relaunched.read()).toBeNull();
    });

    it.skipIf(!canForceCommitFailure)(
      "a failed conditional delete stays quarantined until a drain lands it",
      async () => {
        // The failed delete arms the store's own retry drain, which takes the
        // same lock as the drains below. It is parked so that only this
        // case's drains run.
        const held = holdContinuationRetries(PRODUCTION_CONTINUATION_RETRY_MS);
        const store = makeStoreTimed(
          refreshStub(rotateOk).fn,
          500,
          PRODUCTION_CONTINUATION_RETRY_MS,
        );
        await seedSignedIn(store);
        const qPath = quarantinePath(credentialsPath);
        // Pre-armed record (exactly as the register-before-attempt leaves
        // it), then the delete's WAL commit is blocked.
        writeFileSync(
          qPath,
          JSON.stringify({ tokenDigests: [digestOf(CREDS.token)] }),
        );
        chmodSync(workDir, 0o500);
        const failed = await store.signOutIfToken(CREDS.token, null);
        expect(failed.outcome).toBe("commit-failed");
        expect(held.heldCount()).toBe(1);
        // Still durable, still suppressed, drain still failing.
        expect(await readCredentialsFile(credentialsPath)).toEqual(CREDS);
        expect(await store.read()).toBeNull();
        expect(await store.drainQuarantine(null)).toBe(false);
        // Heal: the drain deletes the pair; nothing was ever served it.
        chmodSync(workDir, 0o700);
        expect(await store.drainQuarantine(null)).toBe(true);
        expect(await readCredentialsFile(credentialsPath)).toBeNull();
        expect(await store.read()).toBeNull();
      },
    );

    it("drops residue digests whose pair is no longer durable", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const qPath = quarantinePath(credentialsPath);
      writeFileSync(
        qPath,
        JSON.stringify({ tokenDigests: [digestOf("long-gone-token")] }),
      );
      // The durable pair is NOT quarantined: reads serve it untouched.
      expect((await store.read())?.token).toBe(CREDS.token);
      expect(await store.drainQuarantine(null)).toBe(true);
      expect(existsSync(qPath)).toBe(false);
      expect((await store.read())?.token).toBe(CREDS.token);
    });

    it("rotate never serves or spends a quarantined pair — exact and mismatched expected", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      const qPath = quarantinePath(credentialsPath);
      writeFileSync(
        qPath,
        JSON.stringify({ tokenDigests: [digestOf(CREDS.token)] }),
      );
      // (a) exact match: the quarantined pair must not be refresh-spent into
      // a successor the quarantine no longer names.
      const exact = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(exact.outcome).toBe("deleted");
      expect(exact.credentials).toBeNull();
      // (b) mismatched expected: the quarantined pair must not be handed out
      // as `superseded` for the caller to adopt.
      const mismatch = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: "tok-older",
        refreshTokenOverride: null,
        signal: null,
      });
      expect(mismatch.outcome).toBe("deleted");
      expect(mismatch.credentials).toBeNull();
      // The refresh transport was never invoked for either case.
      expect(refresh.calls()).toBe(0);
      // The pair is still durable — the DRAIN heals it, never a rotate.
      expect(await readCredentialsFile(credentialsPath)).toEqual(CREDS);
    });

    it("the quarantine blocks serving and spending, never the delete that heals it", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const qPath = quarantinePath(credentialsPath);
      writeFileSync(
        qPath,
        JSON.stringify({ tokenDigests: [digestOf(CREDS.token)] }),
      );
      expect(await store.read()).toBeNull();
      // signOutIfToken sees the quarantined pair (it is the heal path) and
      // completes the delete that every other mutation is blind to.
      const healed = await store.signOutIfToken(CREDS.token, null);
      expect(healed.outcome).toBe("deleted");
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
      expect(existsSync(qPath)).toBe(false);
    });

    it("signOutIfToken quarantines before attempting and clears on landing", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const qPath = quarantinePath(credentialsPath);
      const deleted = await store.signOutIfToken(CREDS.token, null);
      expect(deleted.outcome).toBe("deleted");
      // Landed cleanly: no quarantine residue.
      expect(existsSync(qPath)).toBe(false);
    });
  });

  describe("updateProfile", () => {
    it("merges the user block when the token matches, leaving tokens untouched", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const result = await store.updateProfile({
        expectedToken: CREDS.token,
        user: { ...CREDS.user, name: "Ada Lovelace" },
        signal: null,
      });
      expect(result.outcome).toBe("applied");
      const file = await readCredentialsFile(credentialsPath);
      expect(file?.token).toBe(CREDS.token); // unchanged
      expect(file?.user.name).toBe("Ada Lovelace");
    });

    it("skips (superseded) when a sibling rotated under it", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const result = await store.updateProfile({
        expectedToken: "stale",
        user: { ...CREDS.user, name: "X" },
        signal: null,
      });
      expect(result.outcome).toBe("superseded");
      expect((await readCredentialsFile(credentialsPath))?.user.name).toBe(
        "Ada",
      );
    });
  });

  describe("guardedSignIn (migration first-write)", () => {
    it("refuses to resurrect a signed-out session (tombstoned)", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      await store.signOut(null);
      const result = await store.guardedSignIn({
        credentials: CREDS,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("tombstoned");
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
    });

    it("writes when the file is absent and no tombstone stands (applied)", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      const result = await store.guardedSignIn({
        credentials: CREDS,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("applied");
      expect((await readCredentialsFile(credentialsPath))?.token).toBe(
        CREDS.token,
      );
    });

    it("supersedes when the file snapshot no longer matches", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store); // file now holds CREDS.token
      const result = await store.guardedSignIn({
        credentials: { ...CREDS, token: "migrated" },
        expectedFile: { ...CREDS, token: "some-old-token" },
        signal: null,
      });
      expect(result.outcome).toBe("superseded");
    });

    it("supersedes a same-token content change instead of clobbering it (full-file guard)", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await writeCredentialsFile(credentialsPath, CREDS, 0);
      const snapshot = await readCredentialsFile(credentialsPath);
      // A sibling rewrites the user block but keeps the token (and epoch).
      await writeCredentialsFile(
        credentialsPath,
        { ...CREDS, user: { ...CREDS.user, name: "Newer" } },
        0,
      );
      const result = await store.guardedSignIn({
        credentials: { ...CREDS, token: "migrated" },
        expectedFile: snapshot,
        signal: null,
      });
      // A token-only guard would have matched and clobbered; the full-file
      // digest rejects the stale snapshot.
      expect(result.outcome).toBe("superseded");
      expect((await readCredentialsFile(credentialsPath))?.user.name).toBe(
        "Newer",
      );
    });
  });

  describe("migrateFirstWrite (spend + guarded first-write)", () => {
    const MIGRATED_IDENTITY = {
      id: "u2",
      email: "grace@traycer.ai",
      name: "Grace",
    };
    const CANDIDATE = {
      token: "cand-tok",
      refreshToken: "cand-rt",
    };

    it("spends the candidate and first-writes the refreshed pair stamped with the probed identity (applied)", async () => {
      const server = singleUseRefreshServer();
      const store = makeStore(server.fn);
      const result = await store.migrateFirstWrite({
        candidate: CANDIDATE,
        identity: MIGRATED_IDENTITY,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("applied");
      expect(server.requests()).toHaveLength(1);
      expect(server.requests()[0].token).toBe(CANDIDATE.token);
      expect(server.requests()[0].rotationCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const onDisk = await readCredentialsFile(credentialsPath);
      expect(onDisk).toEqual({
        token: "cand-tok::server-pair",
        refreshToken: "rt::cand-tok::server-pair",
        savedAt: expect.any(String),
        user: MIGRATED_IDENTITY,
      });
    });

    it("refuses a signed-out tombstone BEFORE spending (tombstoned, no refresh)", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      await store.signOut(null);
      const result = await store.migrateFirstWrite({
        candidate: CANDIDATE,
        identity: MIGRATED_IDENTITY,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("tombstoned");
      expect(stub.calls()).toBe(0);
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
    });

    it("supersedes a changed snapshot BEFORE spending (superseded, no refresh)", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store); // file now holds CREDS
      const result = await store.migrateFirstWrite({
        candidate: CANDIDATE,
        identity: MIGRATED_IDENTITY,
        expectedFile: null, // expected absent, but the file is present
        signal: null,
      });
      expect(result.outcome).toBe("superseded");
      expect(stub.calls()).toBe(0);
    });

    it("returns refresh-rejected without writing when the candidate is dead", async () => {
      const store = makeStore(
        refreshStub(() => ({
          kind: "rejected",
          rejection: { kind: "credential", revocation: null },
        })).fn,
      );
      const result = await store.migrateFirstWrite({
        candidate: CANDIDATE,
        identity: MIGRATED_IDENTITY,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("refresh-rejected-credential");
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
    });

    it("returns refresh-network without writing on a transient refresh failure", async () => {
      const store = makeStore(
        refreshStub(() => ({ kind: "network-error" })).fn,
      );
      const result = await store.migrateFirstWrite({
        candidate: CANDIDATE,
        identity: MIGRATED_IDENTITY,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("refresh-network");
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
    });

    it.skipIf(!canForceCommitFailure)(
      "arms the firstWrite continuation with the minted pair on commit failure (commit-failed)",
      async () => {
        // Freeze INSIDE the refresh stub - after the fail-closed marker arm
        // and the spend - so only the post-spend commit fails.
        const store = makeStore(
          refreshStub((token) => {
            chmodSync(workDir, 0o500);
            return rotateOk(token);
          }).fn,
        );
        const failed = await store.migrateFirstWrite({
          candidate: CANDIDATE,
          identity: MIGRATED_IDENTITY,
          expectedFile: null,
          signal: null,
        });
        expect(failed.outcome).toBe("commit-failed");
        expect(failed.credentials?.token).toBe("cand-tok::r");
        expect(store.hasPendingContinuation()).toBe(true);
        chmodSync(workDir, 0o700); // unfreeze so cleanup + the retry can proceed
      },
    );
  });

  describe("tombstone guards", () => {
    it("rotate refuses to resurrect a signed-out session when F is recreated (tombstoned)", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      await store.signOut(null); // sidecar tombstone stands
      // A raw/legacy writer recreates a matching file out-of-band.
      await writeCredentialsFile(credentialsPath, CREDS, 0);
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("tombstoned");
      expect(refresh.calls()).toBe(0); // never spent
    });

    it("updateProfile refuses to clear a sign-out tombstone (tombstoned)", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      await store.signOut(null);
      await writeCredentialsFile(credentialsPath, CREDS, 0);
      const result = await store.updateProfile({
        expectedToken: CREDS.token,
        user: { ...CREDS.user, name: "X" },
        signal: null,
      });
      expect(result.outcome).toBe("tombstoned");
      expect((await readCredentialsFile(credentialsPath))?.user.name).toBe(
        "Ada",
      );
    });
  });

  describe("firstWrite read overlay (sidecar-gated)", () => {
    it.skipIf(!canForceCommitFailure)(
      "does not ghost a sibling sign-out that landed while a first-write is pending",
      async () => {
        const store = makeStore(refreshStub(rotateOk).fn);
        chmodSync(workDir, 0o500); // freeze so the first-write commit fails
        const failed = await store.guardedSignIn({
          credentials: CREDS,
          expectedFile: null,
          signal: null,
        });
        expect(failed.outcome).toBe("commit-failed");
        expect(store.hasPendingContinuation()).toBe(true);
        store.dispose(); // stop the retry timer so we observe read()'s own gate
        chmodSync(workDir, 0o700);
        // A sibling committed a sign-out tombstone (epoch advanced), F absent.
        await writeSidecarState(metaPath, {
          epoch: 1,
          lastMutation: "signOut",
          mtimeFloorMs: 0,
          pending: null,
        });
        expect(await store.read()).toBeNull(); // gated, not resurrected
      },
    );

    it.skipIf(!canForceCommitFailure)(
      "overlays the minted pair over a matching legacy file until the first-write lands",
      async () => {
        const store = makeStore(refreshStub(rotateOk).fn);
        await writeCredentialsFile(credentialsPath, CREDS, 0); // legacy snapshot
        const migrated = {
          ...CREDS,
          token: "migrated",
          refreshToken: "rt-mig",
        };
        chmodSync(workDir, 0o500);
        const failed = await store.guardedSignIn({
          credentials: migrated,
          expectedFile: CREDS,
          signal: null,
        });
        expect(failed.outcome).toBe("commit-failed");
        store.dispose();
        // Disk still holds the legacy pair, but read() surfaces the minted one.
        expect((await readCredentialsFile(credentialsPath))?.token).toBe(
          CREDS.token,
        );
        expect((await store.read())?.token).toBe("migrated");
      },
    );
  });

  describe("malformed sidecar", () => {
    it("fails closed for an automatic rotate but lets an interactive signIn rebuild", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      writeFileSync(metaPath, "not json at all");
      await expect(
        store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        }),
      ).rejects.toThrow();
      // Interactive signIn rebuilds the sidecar and proceeds.
      const back = await store.signIn(
        { ...CREDS, token: "rebuilt" },
        false,
        null,
      );
      expect(back.outcome).toBe("applied");
    });
  });

  describe("commit-failed continuation (read-only parent dir)", () => {
    it.skipIf(!canForceCommitFailure)(
      "overlays the minted pair on read, then lands it on retry",
      async () => {
        // Freeze INSIDE the refresh (after the fail-closed marker arm and the
        // spend) so only the post-spend WAL write cannot land.
        const refresh = refreshStub((token) => {
          chmodSync(workDir, 0o500);
          return rotateOk(token);
        });
        const held = holdContinuationRetries(PRODUCTION_CONTINUATION_RETRY_MS);
        const store = makeStoreTimed(
          refresh.fn,
          PRODUCTION_LOCK_WAIT_MS,
          PRODUCTION_CONTINUATION_RETRY_MS,
        );
        await seedSignedIn(store);
        const result = await store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(result.outcome).toBe("commit-failed");
        expect(result.credentials?.token).toBe("tok-0::r");
        expect(store.hasPendingContinuation()).toBe(true);
        // Disk still holds the spent base, but read() overlays the minted pair.
        expect((await readCredentialsFile(credentialsPath))?.token).toBe(
          "tok-0",
        );
        expect((await store.read())?.token).toBe("tok-0::r");
        // Unfreeze. The armed background retry is parked, so only signIn's
        // preamble can land the pair.
        chmodSync(workDir, 0o700);
        expect(held.heldCount()).toBeGreaterThanOrEqual(1);
        expect(store.hasPendingContinuation()).toBe(true);
        let lockBusyCount = 0;
        lockContention.onLockBusy = () => {
          lockBusyCount += 1;
        };
        const rerun = await store.signIn(CREDS, false, null);
        expect(rerun.outcome).toBe("applied");
        expect(lockBusyCount).toBe(0);
        // The interactive signIn's preamble drives the continuation first.
        expect(store.hasPendingContinuation()).toBe(false);
      },
    );

    it.skipIf(!canForceCommitFailure)(
      "R9: a rotate entered while a continuation is pending drives it first and never re-adopts the spent base",
      async () => {
        // Freeze once, inside the FIRST refresh only: the arm and spend land,
        // the commit fails, and the later rotate's refresh works unfrozen.
        let frozen = false;
        const refresh = refreshStub((token) => {
          if (!frozen) {
            frozen = true;
            chmodSync(workDir, 0o500);
          }
          return rotateOk(token);
        });
        const held = holdContinuationRetries(PRODUCTION_CONTINUATION_RETRY_MS);
        const store = makeStoreTimed(
          refresh.fn,
          PRODUCTION_LOCK_WAIT_MS,
          PRODUCTION_CONTINUATION_RETRY_MS,
        );
        await seedSignedIn(store);
        const failed = await store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(failed.outcome).toBe("commit-failed");
        const mintedToken = failed.credentials?.token ?? "";
        expect(mintedToken).toBe("tok-0::r");
        chmodSync(workDir, 0o700);
        // The scheduler now holds the minted token in memory and rotates again
        // with it as the expected base. The disk still has the spent base until
        // the continuation lands, so a naive raw CAS would read `superseded` and
        // adopt the spent base back. The first-gate rule must prevent that.
        expect(held.heldCount()).toBeGreaterThanOrEqual(1);
        expect(store.hasPendingContinuation()).toBe(true);
        const next = await store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: mintedToken,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(next.outcome).toBe("applied");
        expect(next.credentials?.token).toBe("tok-0::r::r");
        expect(store.hasPendingContinuation()).toBe(false);
      },
    );

    it.skipIf(!canForceCommitFailure)(
      "R9: a re-entered rotate is refused (commit-failed) while the continuation stays unresolved, never re-spending the base",
      async () => {
        // Freeze inside the refresh: the post-spend commit cannot land, and
        // the dir STAYS frozen so the continuation cannot resolve either.
        const refresh = refreshStub((token) => {
          chmodSync(workDir, 0o500);
          return rotateOk(token);
        });
        const held = holdContinuationRetries(PRODUCTION_CONTINUATION_RETRY_MS);
        const store = makeStoreTimed(
          refresh.fn,
          PRODUCTION_LOCK_WAIT_MS,
          PRODUCTION_CONTINUATION_RETRY_MS,
        );
        await seedSignedIn(store);
        const first = await store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(first.outcome).toBe("commit-failed");
        expect(refresh.calls()).toBe(1);
        // Dir stays frozen -> the continuation cannot resolve. A second rotate
        // must NOT run its body against the spent base on disk (which would
        // return `superseded` with the base, or re-spend it): it is refused as
        // commit-failed carrying the still-pending minted pair.
        expect(held.heldCount()).toBeGreaterThanOrEqual(1);
        expect(store.hasPendingContinuation()).toBe(true);
        const second = await store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: "tok-0::r",
          refreshTokenOverride: null,
          signal: null,
        });
        expect(second.outcome).toBe("commit-failed");
        expect(second.credentials?.token).toBe("tok-0::r");
        expect(refresh.calls()).toBe(1); // no second spend
        expect(store.hasPendingContinuation()).toBe(true);
        chmodSync(workDir, 0o700); // afterEach also restores
      },
    );
  });

  describe("spent-base marker (cross-process double-spend gate)", () => {
    // The production path, not a local rebuild of the suffix: if this drifted,
    // every `existsSync(markerPath())` assertion below would hold against a
    // file nothing writes and the "marker is cleared" cases would go vacuous.
    function markerPath(): string {
      return spentBaseMarkerPath(credentialsPath);
    }

    function sha256(token: string): string {
      return createHash("sha256").update(token, "utf8").digest("hex");
    }

    // A marker as another LIVE process would have armed it: the vitest
    // parent's pid + real fingerprint, so the provably-dead probe sees a
    // living foreign owner.
    function writeForeignMarker(over: {
      readonly token: string;
      readonly ageMs: number;
    }): void {
      // Every deferral case below turns on this owner being a DIFFERENT live
      // process. If the runner ever gives a worker no distinguishable parent,
      // the marker would read as OUR OWN and the `spend-pending` assertions
      // would silently invert into "reclaimed and spent" - fail loudly instead.
      expect(process.ppid).not.toBe(process.pid);
      writeFileSync(
        markerPath(),
        JSON.stringify({
          spentTokenDigest: sha256(over.token),
          at: new Date(Date.now() - over.ageMs).toISOString(),
          ownerPid: process.ppid,
          ownerFingerprint: queryPidStartFingerprint(process.ppid),
        }),
        { mode: 0o600 },
      );
    }

    async function waitUntil(check: () => boolean): Promise<void> {
      const deadline = Date.now() + 3_000;
      while (!check()) {
        if (Date.now() > deadline) throw new Error("waitUntil timed out");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }

    it("defers with spend-pending on a live foreign owner's fresh marker, spending nothing", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      writeForeignMarker({ token: CREDS.token, ageMs: 0 });

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("spend-pending");
      expect(stub.calls()).toBe(0);
      // The marker survives - the owner still needs it.
      expect(existsSync(markerPath())).toBe(true);
    });

    it("reclaims a foreign marker past the TTL and spends", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      writeForeignMarker({ token: CREDS.token, ageMs: 61_000 });

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(stub.calls()).toBe(1);
      expect(existsSync(markerPath())).toBe(false);
    });

    it("reclaims a provably-dead owner's marker immediately", async () => {
      const server = singleUseRefreshServer();
      const store = makeStore(server.fn);
      await seedSignedIn(store);
      const deadOwnerCode = "D".repeat(43);
      // A pid that cannot be a live process paired with a real-shaped record.
      writeFileSync(
        markerPath(),
        JSON.stringify({
          spentTokenDigest: sha256(CREDS.token),
          rotationCode: deadOwnerCode,
          at: new Date().toISOString(),
          ownerPid: 2 ** 22 - 7,
          ownerFingerprint: "long-gone",
        }),
        { mode: 0o600 },
      );

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(server.requests()).toHaveLength(1);
      expect(server.requests()[0].rotationCode).toBe(deadOwnerCode);
    });

    it("reads an older marker without a code and generates one", async () => {
      const server = singleUseRefreshServer();
      const store = makeStore(server.fn);
      await seedSignedIn(store);
      writeFileSync(
        markerPath(),
        JSON.stringify({
          spentTokenDigest: sha256(CREDS.token),
          at: new Date().toISOString(),
          ownerPid: 2 ** 22 - 7,
          ownerFingerprint: "long-gone",
        }),
        { mode: 0o600 },
      );

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(server.requests()).toHaveLength(1);
      expect(server.requests()[0].rotationCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("replaces a malformed marker code", async () => {
      const server = singleUseRefreshServer();
      const store = makeStore(server.fn);
      await seedSignedIn(store);
      writeFileSync(
        markerPath(),
        JSON.stringify({
          spentTokenDigest: sha256(CREDS.token),
          rotationCode: "malformed",
          at: new Date().toISOString(),
          ownerPid: 2 ** 22 - 7,
          ownerFingerprint: "long-gone",
        }),
        { mode: 0o600 },
      );

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(server.requests()[0].rotationCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("reuses an aged same-base marker code", async () => {
      const server = singleUseRefreshServer();
      const store = makeStore(server.fn);
      await seedSignedIn(store);
      const agedCode = "A".repeat(43);
      writeFileSync(
        markerPath(),
        JSON.stringify({
          spentTokenDigest: sha256(CREDS.token),
          rotationCode: agedCode,
          at: new Date(Date.now() - 61_000).toISOString(),
          ownerPid: process.ppid,
          ownerFingerprint: queryPidStartFingerprint(process.ppid),
        }),
        { mode: 0o600 },
      );

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(server.requests()).toEqual([
        { token: CREDS.token, rotationCode: agedCode },
      ]);
    });

    it.runIf(canForceCommitFailure)(
      "restarts after a failed save and adopts the single-use result with the same code",
      async () => {
        const server = singleUseRefreshServer();
        const firstStore = createCredentialsMutationStore({
          paths: { credentialsPath, metaPath, lockPath },
          onDiskPressure: null,
          lockWaitMs: 500,
          lockPollIntervalMs: 25,
          continuationRetryMs: 60_000,
          refresh: async (args) => {
            chmodSync(workDir, 0o500);
            return server.fn(args);
          },
        });
        stores.push(firstStore);
        await seedSignedIn(firstStore);

        const failed = await firstStore.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });

        expect(failed.outcome).toBe("commit-failed");
        expect(existsSync(markerPath())).toBe(true);
        const firstCode = server.requests()[0].rotationCode;
        expect(firstCode).toMatch(/^[A-Za-z0-9_-]{43}$/);

        firstStore.dispose();
        stores.splice(stores.indexOf(firstStore), 1);
        expect(await readCredentialsFile(credentialsPath)).toEqual(CREDS);
        expect(existsSync(markerPath())).toBe(true);

        chmodSync(workDir, 0o700);
        const relaunched = makeStore(server.fn);
        const retried = await relaunched.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });

        expect(retried.outcome).toBe("applied");
        expect(retried.credentials?.token).toBe(`${CREDS.token}::server-pair`);
        expect(server.requests()).toEqual([
          { token: CREDS.token, rotationCode: firstCode },
          { token: CREDS.token, rotationCode: firstCode },
        ]);
        expect(await readCredentialsFile(credentialsPath)).toEqual(
          retried.credentials,
        );
        expect(existsSync(markerPath())).toBe(false);
      },
    );

    it("ignores an orphaned marker for a superseded base", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      writeForeignMarker({ token: "some-older-token", ageMs: 0 });

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(stub.calls()).toBe(1);
      expect(existsSync(markerPath())).toBe(false);
    });

    it("keeps its own marker armed across a network-ambiguous refresh, without self-blocking the retry", async () => {
      const server = singleUseRefreshServer();
      let attempts = 0;
      const store = makeStore(async (args) => {
        attempts += 1;
        const result = await server.fn(args);
        return attempts === 1 ? { kind: "network-error" } : result;
      });
      await seedSignedIn(store);

      const first = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(first.outcome).toBe("refresh-network");
      // The ambiguous spend leaves the marker guarding the base for siblings.
      expect(existsSync(markerPath())).toBe(true);
      const marker = JSON.parse(readFileSync(markerPath(), "utf8")) as {
        spentTokenDigest: string;
        rotationCode: string;
        ownerPid: number;
      };
      expect(marker.spentTokenDigest).toBe(sha256(CREDS.token));
      expect(marker.ownerPid).toBe(process.pid);

      // The owner's own retry is not blocked by its own marker.
      const second = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(second.outcome).toBe("applied");
      expect(server.requests()).toEqual([
        { token: CREDS.token, rotationCode: marker.rotationCode },
        { token: CREDS.token, rotationCode: marker.rotationCode },
      ]);
      expect(existsSync(markerPath())).toBe(false);
    });

    it("clears the marker on an explicit refresh rejection", async () => {
      const stub = refreshStub(() => ({
        kind: "rejected",
        rejection: { kind: "credential", revocation: null },
      }));
      const store = makeStore(stub.fn);
      await seedSignedIn(store);

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("refresh-rejected-credential");
      expect(existsSync(markerPath())).toBe(false);
    });

    it("a landed interactive sign-in clears any marker", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      writeForeignMarker({ token: CREDS.token, ageMs: 0 });

      await seedSignedIn(store);

      expect(existsSync(markerPath())).toBe(false);
    });

    it("a future-dated foreign marker still defers (liveness dominates a clock step)", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      // `at` 30s in the future: a backward clock step between the owner's
      // write and this read. The owner is live, so the spend must still defer.
      writeForeignMarker({ token: CREDS.token, ageMs: -30_000 });

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("spend-pending");
      expect(stub.calls()).toBe(0);
    });

    it("treats a torn marker as no marker (a crash mid-write precedes any spend)", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      writeFileSync(markerPath(), '{"spentTokenDigest": "tru', { mode: 0o600 });

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(stub.calls()).toBe(1);
    });

    it("fails closed when a marker exists but cannot be read", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      // A directory at the marker path: readFile faults (EISDIR), proving
      // nothing about a sibling's in-flight spend - so no spend may proceed.
      mkdirSync(markerPath());

      await expect(
        store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        }),
      ).rejects.toBeInstanceOf(CredentialsStoreUnavailableError);
      expect(stub.calls()).toBe(0);
      expect((await readCredentialsFile(credentialsPath))?.token).toBe(
        CREDS.token,
      );
    });

    it.runIf(canForceCommitFailure)(
      "refuses to spend when the marker cannot be armed (fail-closed canary)",
      async () => {
        const stub = refreshStub(rotateOk);
        const store = makeStore(stub.fn);
        await seedSignedIn(store);
        // Freeze the credentials+meta dir BEFORE the rotate: the arm write is
        // the first mutation to hit it, and must refuse the spend outright -
        // a store that cannot record the spend would also fail the commit.
        chmodSync(workDir, 0o500);

        await expect(
          store.rotate({
            expectedUserId: CREDS.user.id,
            expectedToken: CREDS.token,
            refreshTokenOverride: null,
            signal: null,
          }),
        ).rejects.toBeInstanceOf(CredentialsStoreUnavailableError);
        expect(stub.calls()).toBe(0);

        chmodSync(workDir, 0o700);
        expect((await readCredentialsFile(credentialsPath))?.token).toBe(
          CREDS.token,
        );
      },
    );

    describe("migration spends under the same marker protocol", () => {
      const MIGRATED_IDENTITY = {
        id: "u2",
        email: "grace@traycer.ai",
        name: "Grace",
      };
      const CANDIDATE = {
        token: "cand-tok",
        refreshToken: "cand-rt",
      };

      it("defers with spend-pending on a live foreign migrator's candidate marker, spending nothing", async () => {
        const stub = refreshStub(rotateOk);
        const store = makeStore(stub.fn);
        writeForeignMarker({ token: CANDIDATE.token, ageMs: 0 });

        const result = await store.migrateFirstWrite({
          candidate: CANDIDATE,
          identity: MIGRATED_IDENTITY,
          expectedFile: null,
          signal: null,
        });

        expect(result.outcome).toBe("spend-pending");
        expect(stub.calls()).toBe(0);
        expect(existsSync(markerPath())).toBe(true);
      });

      it("defers on a live foreign marker for the FILE's base pair (an in-flight rotate)", async () => {
        const stub = refreshStub(rotateOk);
        const store = makeStore(stub.fn);
        await seedSignedIn(store);
        writeForeignMarker({ token: CREDS.token, ageMs: 0 });

        const result = await store.migrateFirstWrite({
          candidate: CANDIDATE,
          identity: MIGRATED_IDENTITY,
          expectedFile: CREDS,
          signal: null,
        });

        expect(result.outcome).toBe("spend-pending");
        expect(stub.calls()).toBe(0);
      });

      it("keeps its marker armed across a network-ambiguous spend; a sibling migrator defers", async () => {
        const storeA = makeStore(
          refreshStub(() => ({ kind: "network-error" })).fn,
        );
        const ambiguous = await storeA.migrateFirstWrite({
          candidate: CANDIDATE,
          identity: MIGRATED_IDENTITY,
          expectedFile: null,
          signal: null,
        });
        expect(ambiguous.outcome).toBe("refresh-network");
        // The candidate may have been consumed server-side: the marker stays.
        const marker = JSON.parse(readFileSync(markerPath(), "utf8")) as {
          spentTokenDigest: string;
          ownerPid: number;
        };
        expect(marker.spentTokenDigest).toBe(sha256(CANDIDATE.token));
        expect(marker.ownerPid).toBe(process.pid);

        // Sibling-process view (in-process stores share our pid, so re-stamp
        // the owner as the live parent), then a competing migration.
        writeForeignMarker({ token: CANDIDATE.token, ageMs: 0 });
        const stubB = refreshStub(rotateOk);
        const storeB = makeStore(stubB.fn);
        const deferred = await storeB.migrateFirstWrite({
          candidate: CANDIDATE,
          identity: MIGRATED_IDENTITY,
          expectedFile: null,
          signal: null,
        });
        expect(deferred.outcome).toBe("spend-pending");
        expect(stubB.calls()).toBe(0);
      });

      it.runIf(canForceCommitFailure)(
        "holds the marker through a commit failure and releases it when the continuation lands",
        async () => {
          const store = makeStore(
            refreshStub((token) => {
              chmodSync(workDir, 0o500);
              return rotateOk(token);
            }).fn,
          );
          const failed = await store.migrateFirstWrite({
            candidate: CANDIDATE,
            identity: MIGRATED_IDENTITY,
            expectedFile: null,
            signal: null,
          });
          expect(failed.outcome).toBe("commit-failed");
          expect(store.hasPendingContinuation()).toBe(true);
          // Armed before the freeze; guards the spent candidate for siblings.
          expect(existsSync(markerPath())).toBe(true);

          chmodSync(workDir, 0o700);
          // Wait on the marker too, not just the flag: the continuation clears
          // `pending` BEFORE it awaits the marker unlink (both still under the
          // lock, so no other process can observe the gap - but this in-process
          // reader can, and did, flakily).
          await waitUntil(
            () => !store.hasPendingContinuation() && !existsSync(markerPath()),
          );
          expect((await readCredentialsFile(credentialsPath))?.token).toBe(
            "cand-tok::r",
          );
        },
      );
    });

    it.runIf(canForceCommitFailure)(
      "arms the marker through a post-spend commit failure; a foreign owner defers; the landed continuation releases it",
      async () => {
        const stubA = refreshStub((token) => {
          // Freeze the credentials+meta dir AFTER the marker is armed and the
          // spend has happened, so only the WAL commit fails.
          chmodSync(workDir, 0o500);
          return rotateOk(token);
        });
        // Park the automatic retry. `driveContinuation()` takes the same lock B's
        // observe needs; under parallel load that hold outlives B's 500ms
        // wait and the pin reads `lock-busy` instead of the marker gate.
        // `continuationRetryMs` is the injected test hook; we drive the
        // parked continuation explicitly after the sibling observe.
        const storeA = createCredentialsMutationStore({
          paths: { credentialsPath, metaPath, lockPath },
          onDiskPressure: null,
          refresh: stubA.fn,
          lockWaitMs: 500,
          lockPollIntervalMs: 25,
          continuationRetryMs: 60_000,
        });
        stores.push(storeA);
        await seedSignedIn(storeA);

        const failed = await storeA.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(failed.outcome).toBe("commit-failed");
        expect(storeA.hasPendingContinuation()).toBe(true);
        // The marker landed BEFORE the freeze and guards the spent base.
        expect(existsSync(markerPath())).toBe(true);

        // Simulate the sibling-PROCESS view: in-process, store B shares our
        // pid, so re-stamp the marker's owner as the (live) parent process.
        chmodSync(workDir, 0o700);
        writeForeignMarker({ token: CREDS.token, ageMs: 0 });
        chmodSync(workDir, 0o500);

        const stubB = refreshStub(rotateOk);
        const storeB = makeStore(stubB.fn);
        const deferred = await storeB.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(deferred.outcome).toBe("spend-pending");
        expect(stubB.calls()).toBe(0);

        // Unfreeze and land A's parked continuation under the lock preamble.
        // Rotate against the spent base: land first, then the body sees the
        // successor and returns superseded - no second spend. After this
        // returns, `pending` and the marker are both gone (no timer race).
        chmodSync(workDir, 0o700);
        const landed = await storeA.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(storeA.hasPendingContinuation()).toBe(false);
        expect(existsSync(markerPath())).toBe(false);
        expect(landed.outcome).toBe("superseded");
        expect(landed.credentials?.token).toBe(`${CREDS.token}::r`);
        expect(stubA.calls()).toBe(1);

        const adopted = await storeB.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(adopted.outcome).toBe("superseded");
        expect(stubB.calls()).toBe(0);
        expect(adopted.credentials?.token).toBe(`${CREDS.token}::r`);
      },
    );
  });
});
