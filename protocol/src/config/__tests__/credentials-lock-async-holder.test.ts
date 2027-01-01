import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCredentialsFile, type StoredCredentials } from "../credentials";
import {
  spentBaseMarkerPath,
  type RefreshFn,
  type RefreshResult,
} from "../credentials-mutation";
import { createCaseWorkDir, endCaseWorkDir } from "./credentials-run-root";

// Files in this worker share one module cache: reset it before this file's
// imports so credentials-lock.ts is first evaluated against the
// `node:child_process` spy below, even when another file already loaded it.
vi.hoisted(() => {
  vi.resetModules();
});

// Wrap the real calls so the tests can count synchronous fingerprint probes
// without changing how live holders are identified.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFileSync: vi.fn(actual.execFileSync),
    spawnSync: vi.fn(actual.spawnSync),
  };
});

const isWindows = process.platform === "win32";

const CREDS: StoredCredentials = {
  token: "tok-0",
  refreshToken: "rt-0",
  savedAt: "2026-01-01T00:00:00.000Z",
  user: { id: "u1", email: "ada@traycer.ai", name: "Ada" },
};

function sha256(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

// Linux reads `/proc/<pid>/stat`. Other POSIX systems use `ps -o lstart=`.
// Prewarm our fingerprint for holder checks and test cold acquisition separately.
describe.skipIf(isWindows)("credentials-lock async holder (row 5)", () => {
  let workDir: string;

  beforeEach(() => {
    workDir = createCaseWorkDir("traycer-cred-lock-async-holder-");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    endCaseWorkDir(workDir);
  });

  describe("acquireCredentialsLock - contended against a live holder (5a)", () => {
    let child: ChildProcess;
    let childFingerprint: string | null;

    beforeEach(async () => {
      child = spawn("sleep", ["30"], { stdio: "ignore" });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", () => resolve());
        child.once("error", reject);
      });
      if (child.pid === undefined) {
        throw new Error("real sleep child was spawned without a pid");
      }
      // Real, unmocked-behavior read (the mock above wraps, not replaces,
      // the real implementation) of the child's fingerprint, taken BEFORE
      // the measured operation resets the call count.
      const { queryPidStartFingerprint, ownPidStartFingerprint } =
        await import("../credentials-lock");
      childFingerprint = queryPidStartFingerprint(child.pid);
      // Pre-warm this process's own fingerprint cache too: `acquireCredentialsLock`
      // unconditionally stamps `ownPidStartFingerprint()` before it ever inspects
      // the holder, and that spawn is not the mechanism this test targets.
      ownPidStartFingerprint();
    });

    afterEach(() => {
      child.kill("SIGKILL");
    });

    it("never judges its live holder synchronously on any poll iteration", async () => {
      if (child.pid === undefined) {
        throw new Error("real sleep child was spawned without a pid");
      }
      const { acquireCredentialsLock } = await import("../credentials-lock");
      const lockPath = join(workDir, "credentials.lock");
      writeFileSync(
        lockPath,
        JSON.stringify({
          pid: child.pid,
          pidStartTime: childFingerprint,
          acquisitionNonce: "holder-nonce",
          acquiredAt: Date.now(),
          reason: "holder",
        }),
      );

      // Reset right before the measured operation - the fingerprint reads in
      // `beforeEach` above must not count against this assertion.
      vi.mocked(execFileSync).mockClear();

      const result = await acquireCredentialsLock({
        lockPath,
        reason: "contender",
        waitMs: 250,
        pollIntervalMs: 25,
        signal: null,
      });

      // The holder is genuinely alive (matching fingerprint) for the whole
      // wait, so acquisition never succeeds.
      expect(result.acquired).toBe(false);
      expect(execFileSync).toHaveBeenCalledTimes(0);
    });
  });

  describe("credentials mutation store - stale spent-base marker owned by a live process (5b)", () => {
    let child: ChildProcess;
    let childFingerprint: string | null;
    let credentialsPath: string;
    let metaPath: string;
    let lockPath: string;

    beforeEach(async () => {
      child = spawn("sleep", ["30"], { stdio: "ignore" });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", () => resolve());
        child.once("error", reject);
      });
      if (child.pid === undefined) {
        throw new Error("real sleep child was spawned without a pid");
      }
      const { queryPidStartFingerprint, ownPidStartFingerprint } =
        await import("../credentials-lock");
      // Real, unmocked-behavior fingerprint read, taken before the mock's
      // call count is reset below.
      childFingerprint = queryPidStartFingerprint(child.pid);
      // Pre-warm this process's own fingerprint cache: `rotate`'s own,
      // uncontended lock acquisition stamps `ownPidStartFingerprint()` too,
      // and that spawn is not the mechanism this test targets (5c covers it).
      ownPidStartFingerprint();

      credentialsPath = join(workDir, "credentials");
      metaPath = join(workDir, "credentials.meta.json");
      lockPath = join(workDir, "credentials.lock");
    });

    afterEach(() => {
      child.kill("SIGKILL");
    });

    function refreshStub(): { fn: RefreshFn; calls: () => number } {
      let count = 0;
      const rotateOk = (token: string): RefreshResult => ({
        kind: "refreshed",
        token: `${token}::r`,
        refreshToken: `rt::${token}`,
      });
      return {
        fn: async ({ token }) => {
          count += 1;
          return rotateOk(token);
        },
        calls: () => count,
      };
    }

    it("never judges a live marker owner synchronously when rotate defers to spend-pending", async () => {
      if (child.pid === undefined) {
        throw new Error("real sleep child was spawned without a pid");
      }
      await writeCredentialsFile(credentialsPath, CREDS, 0);
      writeFileSync(
        spentBaseMarkerPath(credentialsPath),
        JSON.stringify({
          spentTokenDigest: sha256(CREDS.token),
          at: new Date().toISOString(),
          ownerPid: child.pid,
          ownerFingerprint: childFingerprint,
        }),
        { mode: 0o600 },
      );

      const { createCredentialsMutationStore } =
        await import("../credentials-mutation");
      const stub = refreshStub();
      const store = createCredentialsMutationStore({
        paths: { credentialsPath, metaPath, lockPath },
        onDiskPressure: null,
        refresh: stub.fn,
        lockWaitMs: 500,
        lockPollIntervalMs: 25,
        continuationRetryMs: 15,
      });

      vi.mocked(execFileSync).mockClear();

      try {
        const result = await store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });

        // The marker owner is genuinely alive with a matching fingerprint,
        // so rotate defers rather than spending.
        expect(result.outcome).toBe("spend-pending");
        expect(stub.calls()).toBe(0);
        expect(execFileSync).toHaveBeenCalledTimes(0);
      } finally {
        store.dispose();
      }
    });
  });

  describe("acquireCredentialsLock - first acquisition's own fingerprint (5c)", () => {
    it("never spawns synchronously for its own uncontended, cold-cache first acquisition", async () => {
      // Fresh module registry so `cachedOwnFingerprint` starts as `undefined`.
      vi.resetModules();
      const freshCredentialsLock = await import("../credentials-lock");

      const lockPath = join(workDir, "credentials-fresh.lock");

      vi.mocked(execFileSync).mockClear();

      const result = await freshCredentialsLock.acquireCredentialsLock({
        lockPath,
        reason: "first",
        waitMs: 0,
        pollIntervalMs: 25,
        signal: null,
      });

      expect(result.acquired).toBe(true);
      if (result.acquired) {
        await result.handle.release();
      }

      expect(execFileSync).toHaveBeenCalledTimes(0);
    });
  });
});
