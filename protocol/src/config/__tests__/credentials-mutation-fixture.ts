import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import type { StoredCredentials } from "../credentials";
import {
  createCredentialsMutationStore,
  type CredentialsMutationStore,
  type ObservableCredentialsMutationStore,
  type RefreshFn,
  type RefreshResult,
} from "../credentials-mutation";
import { createCaseWorkDir, endCaseWorkDir } from "./credentials-run-root";

export const CREDS: StoredCredentials = {
  token: "tok-0",
  refreshToken: "rt-0",
  savedAt: "2026-01-01T00:00:00.000Z",
  user: { id: "u1", email: "ada@traycer.ai", name: "Ada" },
};

export const isWindows = process.platform === "win32";

// The lock wait the desktop and CLI stores pass in production. A case that
// expects to get the lock waits as long as a real caller would: on Windows a
// scanner can keep a just-released lock's name taken for a moment, which a
// real caller's wait absorbs and a sub-second test wait does not.
export const PRODUCTION_LOCK_WAIT_MS = 12_000;

// The desktop's wait for a retirement read (`INIT_GATE_WAIT_MS` in
// `file-token-store.ts`), the shortest a real caller passes.
export const PRODUCTION_RETIREMENT_READ_WAIT_MS = 2_000;

export function credentialsMutationFixture() {
  let workDir: string;
  let credentialsPath: string;
  let metaPath: string;
  let lockPath: string;
  const stores: CredentialsMutationStore[] = [];

  beforeEach(() => {
    workDir = createCaseWorkDir("traycer-cred-mut-test-");
    credentialsPath = join(workDir, "credentials");
    metaPath = join(workDir, "credentials.meta.json");
    // The lock lives in its own subdir so the commit-failure tests can freeze
    // only the credentials+meta dir (blocking their writes) while lock
    // acquisition and reads still work (0o500 keeps search+read).
    mkdirSync(join(workDir, "lock"), { recursive: true, mode: 0o700 });
    lockPath = join(workDir, "lock", "credentials.lock");
  });

  afterEach(() => {
    for (const store of stores) store.dispose();
    stores.length = 0;
    endCaseWorkDir(workDir);
  });

  function makeStore(
    refresh: RefreshFn,
    lockWaitMs: number,
    continuationRetryMs: number,
  ): ObservableCredentialsMutationStore {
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

  async function seedSignedIn(store: CredentialsMutationStore): Promise<void> {
    const result = await store.signIn(CREDS, false, null);
    expect(result.outcome).toBe("applied");
  }

  return {
    get workDir() {
      return workDir;
    },
    get credentialsPath() {
      return credentialsPath;
    },
    get metaPath() {
      return metaPath;
    },
    get lockPath() {
      return lockPath;
    },
    makeStore,
    seedSignedIn,
  };
}

// Refresh stub: records call count, mints a deterministic distinct pair.
export function refreshStub(behavior: (token: string) => RefreshResult): {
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

export const rotateOk = (token: string): RefreshResult => ({
  kind: "refreshed",
  token: `${token}::r`,
  refreshToken: `rt::${token}`,
});

const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

// A read-only parent dir blocks temp creation, forcing every WAL write to fail
// -> commit-failed, while reads still succeed. Root and Windows ignore the bits.
export const canForceCommitFailure = !isWindows && !isRoot;

export function singleUseRefreshServer(): {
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
