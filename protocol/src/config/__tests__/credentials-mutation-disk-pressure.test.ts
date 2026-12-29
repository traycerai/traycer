import * as fsPromises from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCredentialsMutationStore,
  CredentialsStoreUnavailableError,
  spentBaseMarkerPath,
  type CredentialsMutationStore,
  type RefreshFn,
} from "../credentials-mutation";
import {
  readCredentialsFile,
  writeCredentialsFile,
  type StoredCredentials,
} from "../credentials";
import { writeJsonFileAtomic } from "../credentials-fs";
import {
  acquireCredentialsLock,
  type CredentialsLockHandle,
} from "../credentials-lock";
import { isCredentialsReserveComplete } from "../credentials-reserve";
import { digestCredentials, writeSidecarState } from "../credentials-wal";
import { createCaseWorkDir, endCaseWorkDir } from "./credentials-run-root";

// Reload shared-worker modules so credential writes use this file’s filesystem mock.
vi.hoisted(() => {
  vi.resetModules();
});

const CREDS: StoredCredentials = {
  token: "disk-pressure-token",
  refreshToken: "disk-pressure-refresh",
  savedAt: "2026-01-01T00:00:00.000Z",
  user: { id: "u1", email: "ada@traycer.ai", name: "Ada" },
};

type Fault = {
  operation: "writeFile" | "sync" | "link" | "rename" | "readFile";
  fragment: string;
  code: string;
  remaining: number;
};

type ReserveGateOperation = "open" | "stat";

type ReserveStatGate = {
  path: string;
  operation: ReserveGateOperation;
  entered: () => void;
  skip: number;
  wait: Promise<void>;
};

type WriteRecord = {
  readonly path: string;
  readonly options: Parameters<typeof fsPromises.writeFile>[2];
};

// Everything the filesystem mock records or arms for one case. The mock
// resolves the case from the path of each call and keeps that object for the
// whole operation, so a completion that lands after its case ended reaches
// that case's own, no longer read, object and no later case's.
type CaseMock = {
  readonly directory: string;
  readonly writes: WriteRecord[];
  readonly lockPath: string;
  readonly faults: Fault[];
  onClearPressure: (() => void) | null;
  onReserveWrite: (() => void) | null;
  onReserveReadClose: (() => void) | null;
  onSpaceCheckWrite: (() => void) | null;
  onReserveLockRelease: (() => void) | null;
  onReserveLockBusy: (() => void) | null;
  onMutationLockBusy: (() => void) | null;
  reserveLockLinkAttempts: number;
  reserveLocksInFlight: number;
  reserveStatGate: ReserveStatGate | null;
  reserveAllocationAttempts: number;
  reserveExclusiveOpenAttempts: number;
  reserveHandleStats: number;
  reserveSyncs: number;
  reserveCloses: number;
  reserveReadCloses: number;
  reserveWritesInFlight: number;
  mkdirCalls: number;
  takeFault(operation: Fault["operation"], path: string): Fault | null;
};

function createCaseMock(directory: string): CaseMock {
  const faults: Fault[] = [];
  return {
    directory,
    writes: [],
    lockPath: join(directory, "credentials.lock"),
    faults,
    onClearPressure: null,
    onReserveWrite: null,
    onReserveReadClose: null,
    onSpaceCheckWrite: null,
    onReserveLockRelease: null,
    onReserveLockBusy: null,
    onMutationLockBusy: null,
    reserveLockLinkAttempts: 0,
    reserveLocksInFlight: 0,
    reserveStatGate: null,
    reserveAllocationAttempts: 0,
    reserveExclusiveOpenAttempts: 0,
    reserveHandleStats: 0,
    reserveSyncs: 0,
    reserveCloses: 0,
    reserveReadCloses: 0,
    reserveWritesInFlight: 0,
    mkdirCalls: 0,
    takeFault(operation, path) {
      const fault = faults.find(
        (candidate) =>
          candidate.operation === operation &&
          candidate.remaining > 0 &&
          (candidate.fragment.startsWith("=")
            ? path === candidate.fragment.slice(1)
            : path.includes(candidate.fragment)),
      );
      if (fault === undefined) return null;
      fault.remaining -= 1;
      return fault;
    },
  };
}

// Every case's mock by its work directory. A case stays registered after it
// ends: a late call under its directory then lands in its own object.
const caseMocks = vi.hoisted(() => ({
  byDirectory: new Map<string, CaseMock>(),
}));

// The mock of the case under test; test bodies read and arm it.
let filesystemMock: CaseMock;

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const syncFs = await import("node:fs");
  const { sep } = await import("node:path");
  const ownerOf = (path: string): CaseMock | null => {
    for (const [directory, mock] of caseMocks.byDirectory) {
      if (path === directory || path.startsWith(directory + sep)) return mock;
    }
    return null;
  };
  const rejectFault = (code: string): Promise<never> =>
    Promise.reject(Object.assign(new Error(`simulated ${code}`), { code }));
  const readWithReserveGate = <T>(
    mock: CaseMock,
    path: string,
    operation: ReserveGateOperation,
    read: () => Promise<T>,
  ): Promise<T> => {
    const gate = mock.reserveStatGate;
    if (gate === null || path !== gate.path || operation !== gate.operation) {
      return read();
    }
    if (gate.skip > 0) {
      gate.skip -= 1;
      return read();
    }
    mock.reserveStatGate = null;
    return read().then(
      (value) => {
        gate.entered();
        return gate.wait.then(() => value);
      },
      (error: unknown) => {
        gate.entered();
        return gate.wait.then(() => Promise.reject(error));
      },
    );
  };
  return {
    ...actual,
    open: vi.fn((...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      const mock = ownerOf(path);
      if (mock === null) return actual.open(...args);
      const isReserve = path.includes(".reserve.");
      const isReserveRead = isReserve && args[1] !== "wx";
      if (isReserve && args[1] === "wx") {
        mock.reserveExclusiveOpenAttempts += 1;
      }
      const opening = isReserveRead
        ? readWithReserveGate(mock, path, "open", () => actual.open(...args))
        : actual.open(...args);
      return opening.then((handle) => {
        const wrapped = new Proxy(handle, {
          get(target, property) {
            if (property === "stat") {
              return (...statArgs: Parameters<FileHandle["stat"]>) => {
                if (isReserve) mock.reserveHandleStats += 1;
                return readWithReserveGate(mock, path, "stat", () =>
                  target.stat(...statArgs),
                );
              };
            }
            if (property === "writeFile") {
              return (...writeArgs: Parameters<FileHandle["writeFile"]>) => {
                if (!isReserve) return target.writeFile(...writeArgs);
                mock.reserveAllocationAttempts += 1;
                mock.reserveWritesInFlight += 1;
                const fault = mock.takeFault("writeFile", path);
                const writing =
                  fault === null
                    ? target.writeFile(...writeArgs)
                    : rejectFault(fault.code);
                return writing.then(
                  (value) => {
                    mock.reserveWritesInFlight -= 1;
                    mock.onReserveWrite?.();
                    return value;
                  },
                  (error: unknown) => {
                    mock.reserveWritesInFlight -= 1;
                    throw error;
                  },
                );
              };
            }
            if (property === "sync") {
              return () => {
                if (isReserve) mock.reserveSyncs += 1;
                const fault = isReserve ? mock.takeFault("sync", path) : null;
                return fault === null ? target.sync() : rejectFault(fault.code);
              };
            }
            if (property === "close") {
              return () => {
                if (isReserve) mock.reserveCloses += 1;
                const closing = target.close();
                if (!isReserveRead) return closing;
                return closing.then((value) => {
                  mock.reserveReadCloses += 1;
                  mock.onReserveReadClose?.();
                  return value;
                });
              };
            }
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        return wrapped;
      });
    }),
    mkdir: vi.fn((...args: Parameters<typeof actual.mkdir>) => {
      const mock = ownerOf(String(args[0]));
      if (mock !== null) mock.mkdirCalls += 1;
      return actual.mkdir(...args);
    }),
    writeFile: vi.fn((...args: Parameters<typeof actual.writeFile>) => {
      const path = String(args[0]);
      const mock = ownerOf(path);
      if (mock === null) return actual.writeFile(...args);
      mock.writes.push({ path, options: args[2] });
      if (path.includes(".space-check.")) {
        mock.onSpaceCheckWrite?.();
      }
      const fault = mock.takeFault("writeFile", path);
      if (fault !== null) return rejectFault(fault.code);
      return actual.writeFile(...args);
    }),
    link: vi.fn((...args: Parameters<typeof actual.link>) => {
      const destination = String(args[1]);
      const mock = ownerOf(destination);
      if (mock === null) return actual.link(...args);
      const fault = mock.takeFault("link", destination);
      if (fault !== null) return rejectFault(fault.code);
      const source = String(args[0]);
      let isReserveLock = false;
      let isMutationLock = false;
      if (destination === mock.lockPath) {
        try {
          const content = JSON.parse(syncFs.readFileSync(source, "utf8")) as {
            reason?: unknown;
          };
          isReserveLock = content.reason === "credentials-reserve";
          isMutationLock = content.reason === "credentials-mutate";
        } catch {
          isReserveLock = false;
        }
      }
      if (isReserveLock) mock.reserveLockLinkAttempts += 1;
      return actual
        .link(...args)
        .then((value) => {
          if (isReserveLock) mock.reserveLocksInFlight += 1;
          return value;
        })
        .catch((error: unknown) => {
          if (
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === "EEXIST"
          ) {
            if (isReserveLock) mock.onReserveLockBusy?.();
            if (isMutationLock) mock.onMutationLockBusy?.();
          }
          throw error;
        });
    }),
    unlink: vi.fn((...args: Parameters<typeof actual.unlink>) => {
      const path = String(args[0]);
      const mock = ownerOf(path);
      if (mock === null) return actual.unlink(...args);
      let isReserveLock = false;
      if (path === mock.lockPath) {
        try {
          const content = JSON.parse(syncFs.readFileSync(path, "utf8")) as {
            reason?: unknown;
          };
          isReserveLock = content.reason === "credentials-reserve";
        } catch {
          isReserveLock = false;
        }
      }
      return actual.unlink(...args).then((value) => {
        if (isReserveLock) {
          mock.reserveLocksInFlight -= 1;
          mock.onReserveLockRelease?.();
        }
        return value;
      });
    }),
    rename: vi.fn((...args: Parameters<typeof actual.rename>) => {
      const mock = ownerOf(String(args[1]));
      if (mock === null) return actual.rename(...args);
      const fault = mock.takeFault("rename", String(args[1]));
      return fault === null ? actual.rename(...args) : rejectFault(fault.code);
    }),
    readFile: vi.fn((...args: Parameters<typeof actual.readFile>) => {
      const mock = ownerOf(String(args[0]));
      if (mock === null) return actual.readFile(...args);
      const fault = mock.takeFault("readFile", String(args[0]));
      return fault === null
        ? actual.readFile(...args)
        : rejectFault(fault.code);
    }),
  };
});

function fail(
  operation: Fault["operation"],
  fragment: string,
  code: string,
  count: number,
): void {
  filesystemMock.faults.push({ operation, fragment, code, remaining: count });
}

const zeroed = {
  reserveLocksInFlight: 0,
  reserveAllocationAttempts: 0,
  reserveExclusiveOpenAttempts: 0,
  reserveHandleStats: 0,
  reserveSyncs: 0,
  reserveCloses: 0,
  reserveReadCloses: 0,
  reserveWritesInFlight: 0,
  mkdirCalls: 0,
};

function reserveCounters(mock: typeof zeroed): typeof zeroed {
  return {
    reserveLocksInFlight: mock.reserveLocksInFlight,
    reserveAllocationAttempts: mock.reserveAllocationAttempts,
    reserveExclusiveOpenAttempts: mock.reserveExclusiveOpenAttempts,
    reserveHandleStats: mock.reserveHandleStats,
    reserveSyncs: mock.reserveSyncs,
    reserveCloses: mock.reserveCloses,
    reserveReadCloses: mock.reserveReadCloses,
    reserveWritesInFlight: mock.reserveWritesInFlight,
    mkdirCalls: mock.mkdirCalls,
  };
}

function isFlushWrite(options: WriteRecord["options"]): boolean {
  return (
    options != null &&
    typeof options === "object" &&
    "flush" in options &&
    options.flush === true
  );
}

// The lock wait the desktop and CLI stores pass in production.
const PRODUCTION_LOCK_WAIT_MS = 12_000;

describe("credentials store disk pressure", () => {
  let workDir: string;
  let credentialsPath: string;
  let metaPath: string;
  let lockPath: string;
  const stores: CredentialsMutationStore[] = [];
  const extraDirectories: string[] = [];
  let refreshCalls: string[];
  let pressures: string[];
  let refreshOk: RefreshFn;
  let restoreTimerSpies: (() => void) | null = null;
  let testHolder: CredentialsLockHandle | null = null;

  function makeStore(refresh: RefreshFn): CredentialsMutationStore {
    return makeStorePolling(refresh, 10);
  }

  function makeStorePolling(
    refresh: RefreshFn,
    lockPollIntervalMs: number,
  ): CredentialsMutationStore {
    const casePressures = pressures;
    const caseMock = filesystemMock;
    const store = createCredentialsMutationStore({
      paths: { credentialsPath, metaPath, lockPath },
      onDiskPressure: (pressure) => {
        casePressures.push(pressure);
        if (pressure === "clear") caseMock.onClearPressure?.();
      },
      refresh,
      lockWaitMs: PRODUCTION_LOCK_WAIT_MS,
      lockPollIntervalMs,
      continuationRetryMs: 60_000,
    });
    stores.push(store);
    return store;
  }

  async function fillReserve(): Promise<void> {
    const mock = filesystemMock;
    const caseDirectory = workDir;
    const ready = (): boolean =>
      mock.reserveLocksInFlight === 0 &&
      mock.reserveWritesInFlight === 0 &&
      Array.from({ length: 16 }, (_, index) => {
        try {
          return (
            statSync(join(caseDirectory, `credentials.reserve.${index}`))
              .size === 65_536
          );
        } catch {
          return false;
        }
      }).every(Boolean);
    if (ready()) return;
    await new Promise<void>((resolve) => {
      mock.onReserveLockRelease = () => {
        if (ready()) {
          mock.onReserveLockRelease = null;
          resolve();
        }
      };
      mock.onReserveWrite = () => {
        if (ready()) {
          mock.onReserveWrite = null;
          mock.onReserveLockRelease = null;
          resolve();
        }
      };
    });
  }

  function waitForReserveReadCloses(expected: number): Promise<void> {
    const mock = filesystemMock;
    if (mock.reserveReadCloses >= expected) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      mock.onReserveReadClose = () => {
        if (mock.reserveReadCloses >= expected) {
          mock.onReserveReadClose = null;
          resolve();
        }
      };
    });
  }

  // The fill decides after its last scan read with no I/O of its own, so one
  // event-loop turn is enough for any lock or probe it starts to reach mkdir.
  async function settleReserveScan(expectedReadCloses: number): Promise<void> {
    await waitForReserveReadCloses(expectedReadCloses);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }

  async function seed(store: CredentialsMutationStore): Promise<void> {
    expect((await store.signIn(CREDS, false, null)).outcome).toBe("applied");
    await fillReserve();
    refreshCalls.length = 0;
    pressures.length = 0;
  }

  async function rotate(store: CredentialsMutationStore) {
    return store.rotate({
      expectedUserId: CREDS.user.id,
      expectedToken: CREDS.token,
      refreshTokenOverride: null,
      signal: null,
    });
  }

  function beginCase(directory: string): CaseMock {
    const mock = createCaseMock(directory);
    caseMocks.byDirectory.set(directory, mock);
    filesystemMock = mock;
    const calls: string[] = [];
    refreshCalls = calls;
    pressures = [];
    refreshOk = async ({ token }) => {
      calls.push(token);
      return {
        kind: "refreshed",
        token: `${token}-new`,
        refreshToken: `${token}-refresh-new`,
      };
    };
    return mock;
  }

  beforeEach(() => {
    workDir = createCaseWorkDir("traycer-cred-pressure-");
    credentialsPath = join(workDir, "credentials");
    metaPath = join(workDir, "credentials.meta.json");
    lockPath = join(workDir, "credentials.lock");
    beginCase(workDir);
  });

  afterEach(async () => {
    for (const store of stores) store.dispose();
    stores.length = 0;
    restoreTimerSpies?.();
    restoreTimerSpies = null;
    await testHolder?.release();
    testHolder = null;
    vi.useRealTimers();
    vi.clearAllMocks();
    endCaseWorkDir(workDir);
    for (const directory of extraDirectories) endCaseWorkDir(directory);
    extraDirectories.length = 0;
  });

  it("creates private reserve files when the store starts", async () => {
    makeStore(refreshOk);
    await fillReserve();

    const firstPiece = statSync(join(workDir, "credentials.reserve.0"));
    expect(firstPiece.size).toBe(65_536);
    expect(filesystemMock.reserveAllocationAttempts).toBe(16);
    expect(filesystemMock.reserveExclusiveOpenAttempts).toBe(16);
    expect(filesystemMock.reserveHandleStats).toBe(0);
    expect(filesystemMock.reserveSyncs).toBe(16);
    expect(filesystemMock.reserveCloses).toBe(16);
    if (process.platform !== "win32") {
      expect(firstPiece.mode & 0o777).toBe(0o600);
    }
    expect(pressures).toEqual([]);
  });

  it("does not write or probe when every reserve piece already exists at full size", async () => {
    for (let index = 0; index < 16; index += 1) {
      writeFileSync(
        join(workDir, `credentials.reserve.${index}`),
        Buffer.alloc(65_536, 0x5a),
        { mode: 0o600 },
      );
    }
    const scanFinished = settleReserveScan(16);
    filesystemMock.writes.length = 0;

    makeStore(refreshOk);
    await scanFinished;

    expect(filesystemMock.mkdirCalls).toBe(0);
    expect(filesystemMock.writes).toHaveLength(0);
    expect(filesystemMock.reserveAllocationAttempts).toBe(0);
    expect(filesystemMock.reserveExclusiveOpenAttempts).toBe(0);
  });

  it("probes and replaces a short reserve piece while leaving full pieces intact", async () => {
    for (let index = 0; index < 16; index += 1) {
      writeFileSync(
        join(workDir, `credentials.reserve.${index}`),
        Buffer.alloc(65_536, 0x5a),
        { mode: 0o600 },
      );
    }
    writeFileSync(join(workDir, "credentials.reserve.7"), Buffer.alloc(1), {
      mode: 0o600,
    });
    const reserveWrite = new Promise<void>((resolve) => {
      filesystemMock.onReserveWrite = resolve;
    });
    filesystemMock.writes.length = 0;

    makeStore(refreshOk);
    await reserveWrite;
    await fillReserve();

    expect(statSync(join(workDir, "credentials.reserve.7")).size).toBe(65_536);
    expect(
      filesystemMock.writes.filter((write) =>
        write.path.includes(".space-check."),
      ).length,
    ).toBe(1);
    expect(filesystemMock.reserveAllocationAttempts).toBe(1);
    expect(filesystemMock.reserveExclusiveOpenAttempts).toBe(2);
    // Two scans of 16 pieces, plus the read inside the replacement.
    expect(filesystemMock.reserveHandleStats).toBe(33);
  });

  it("cleans up a partial reserve piece when sync fails without failing sign-in", async () => {
    fail("sync", `=${join(workDir, "credentials.reserve.0")}`, "EIO", 1);
    const reserveFillReleased = new Promise<void>((resolve) => {
      filesystemMock.onReserveLockRelease = resolve;
    });
    const store = makeStore(refreshOk);

    await reserveFillReleased;

    expect(existsSync(join(workDir, "credentials.reserve.0"))).toBe(false);
    expect(filesystemMock.reserveAllocationAttempts).toBe(1);
    expect(filesystemMock.reserveSyncs).toBe(1);
    expect(filesystemMock.reserveCloses).toBe(1);
    expect(filesystemMock.reserveWritesInFlight).toBe(0);
    expect((await store.signIn(CREDS, false, null)).outcome).toBe("applied");
    await fillReserve();
  });

  it("does not replace a full file installed after the reserve scan under the lock", async () => {
    for (let index = 0; index < 16; index += 1) {
      writeFileSync(
        join(workDir, `credentials.reserve.${index}`),
        Buffer.alloc(index === 15 ? 1 : 65_536, 0x5a),
        { mode: 0o600 },
      );
    }
    const reservePath = join(workDir, "credentials.reserve.15");
    const statGateControls = { release: () => {} };
    let statEntered: () => void = () => {};
    const statIsHeld = new Promise<void>((resolve) => {
      statEntered = resolve;
    });
    const statGate = new Promise<void>((resolve) => {
      statGateControls.release = resolve;
    });
    filesystemMock.reserveStatGate = {
      path: reservePath,
      operation: "stat",
      entered: statEntered,
      // The first scan runs before the lock; the second decides.
      skip: 1,
      wait: statGate,
    };
    const reserveLockReleased = new Promise<void>((resolve) => {
      filesystemMock.onReserveLockRelease = resolve;
    });

    makeStore(refreshOk);
    await statIsHeld;
    writeFileSync(reservePath, Buffer.alloc(65_536, 0x71), { mode: 0o600 });
    statGateControls.release();
    await reserveLockReleased;

    expect(readFileSync(reservePath)).toEqual(Buffer.alloc(65_536, 0x71));
    expect(filesystemMock.reserveAllocationAttempts).toBe(0);
    expect(filesystemMock.reserveExclusiveOpenAttempts).toBe(1);
    expect(filesystemMock.reserveHandleStats).toBe(33);
  });

  it.skipIf(process.platform === "win32")(
    "does not follow a symlink installed after the reserve scan under the lock",
    async () => {
      for (let index = 0; index < 16; index += 1) {
        writeFileSync(
          join(workDir, `credentials.reserve.${index}`),
          Buffer.alloc(index === 15 ? 1 : 65_536, 0x5a),
          { mode: 0o600 },
        );
      }
      const reservePath = join(workDir, "credentials.reserve.15");
      const targetPath = join(workDir, "symlink-target");
      writeFileSync(targetPath, Buffer.from("keep this target"), {
        mode: 0o600,
      });
      const statGateControls = { release: () => {} };
      let statEntered: () => void = () => {};
      const statIsHeld = new Promise<void>((resolve) => {
        statEntered = resolve;
      });
      const statGate = new Promise<void>((resolve) => {
        statGateControls.release = resolve;
      });
      filesystemMock.reserveStatGate = {
        path: reservePath,
        operation: "stat",
        entered: statEntered,
        // The first scan runs before the lock; the second decides.
        skip: 1,
        wait: statGate,
      };
      const reserveLockReleased = new Promise<void>((resolve) => {
        filesystemMock.onReserveLockRelease = resolve;
      });

      makeStore(refreshOk);
      await statIsHeld;
      rmSync(reservePath);
      symlinkSync(targetPath, reservePath);
      statGateControls.release();
      await reserveLockReleased;

      expect(readFileSync(targetPath, "utf8")).toBe("keep this target");
      expect(lstatSync(reservePath).isSymbolicLink()).toBe(true);
      expect(filesystemMock.reserveAllocationAttempts).toBe(0);
      expect(filesystemMock.reserveExclusiveOpenAttempts).toBe(1);
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not count a symlink to a full-size file as a complete reserve piece",
    async () => {
      for (let index = 0; index < 16; index += 1) {
        writeFileSync(
          join(workDir, `credentials.reserve.${index}`),
          Buffer.alloc(65_536, 0x5a),
          { mode: 0o600 },
        );
      }
      expect(await isCredentialsReserveComplete(credentialsPath)).toBe(true);

      const reservePath = join(workDir, "credentials.reserve.15");
      const targetPath = join(workDir, "symlink-target");
      writeFileSync(targetPath, Buffer.alloc(65_536, 0x5a), { mode: 0o600 });
      rmSync(reservePath);
      symlinkSync(targetPath, reservePath);

      expect(await isCredentialsReserveComplete(credentialsPath)).toBe(false);
    },
  );

  it.each(["ENOSPC", "EDQUOT"] as const)(
    "releases one reserve piece and retries a lock write on %s",
    async (code) => {
      const store = makeStore(refreshOk);
      await seed(store);
      fail("writeFile", ".lock.", code, 1);

      const result = await rotate(store);

      expect(result.outcome).toBe("applied");
      expect(result.diskPressure).toBe("low");
      expect(refreshCalls).toEqual([CREDS.token]);
      expect(pressures).toEqual(["low"]);
      expect((await readCredentialsFile(credentialsPath))?.token).toBe(
        `${CREDS.token}-new`,
      );
      expect(
        readdirSync(workDir).filter((name) =>
          name.startsWith("credentials.reserve."),
        ),
      ).toHaveLength(15);
    },
  );

  it("does not retry a permission failure on the lock write", async () => {
    const store = makeStore(refreshOk);
    await seed(store);
    fail("writeFile", ".lock.", "EACCES", 1);

    await expect(rotate(store)).rejects.toMatchObject({ code: "EACCES" });

    expect(filesystemMock.faults[0].remaining).toBe(0);
    expect(refreshCalls).toEqual([]);
  });

  it("saves after releasing a reserve piece for a commit write", async () => {
    const store = makeStore(refreshOk);
    await seed(store);
    fail("writeFile", "credentials.meta.json", "ENOSPC", 1);

    const result = await rotate(store);

    expect(result.outcome).toBe("applied");
    expect(result.diskPressure).toBe("low");
    expect((await readCredentialsFile(credentialsPath))?.token).toBe(
      `${CREDS.token}-new`,
    );
    expect(pressures).toEqual(["low"]);
  });

  it("keeps an idle store refill out of a save that releases a reserve piece", async () => {
    let refreshStarted: () => void = () => {};
    let finishRefresh: (() => void) | null = null;
    const refreshIsHeld = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    const savingStore = makeStore(async ({ token }) => {
      refreshCalls.push(token);
      refreshStarted();
      await new Promise<void>((resolve) => {
        finishRefresh = resolve;
      });
      return {
        kind: "refreshed",
        token: `${token}-new`,
        refreshToken: `${token}-refresh-new`,
      };
    });
    await seed(savingStore);
    rmSync(join(workDir, "credentials.reserve.15"));

    let releaseScanRead: (() => void) | null = null;
    let scanReadEntered: () => void = () => {};
    const scanReadIsHeld = new Promise<void>((resolve) => {
      scanReadEntered = resolve;
    });
    const scanReadGate = new Promise<void>((resolve) => {
      releaseScanRead = resolve;
    });
    filesystemMock.reserveStatGate = {
      path: join(workDir, "credentials.reserve.15"),
      operation: "open",
      entered: scanReadEntered,
      skip: 0,
      wait: scanReadGate,
    };
    let reserveLockBusy: () => void = () => {};
    const reserveFillContended = new Promise<void>((resolve) => {
      reserveLockBusy = resolve;
    });
    filesystemMock.onReserveLockBusy = reserveLockBusy;
    const idleStore = makeStore(refreshOk);
    await scanReadIsHeld;

    fail("writeFile", "credentials.meta.json", "ENOSPC", 1);
    const saving = rotate(savingStore);
    await refreshIsHeld;
    const allocationsBeforeRelease = filesystemMock.reserveAllocationAttempts;
    (releaseScanRead as (() => void) | null)?.();
    await reserveFillContended;

    expect(filesystemMock.reserveAllocationAttempts).toBe(
      allocationsBeforeRelease,
    );
    (finishRefresh as (() => void) | null)?.();
    const result = await saving;
    savingStore.dispose();
    idleStore.dispose();

    expect(result.outcome).toBe("applied");
    expect(result.diskPressure).toBe("low");
    expect(refreshCalls).toEqual([CREDS.token]);
    expect(
      readdirSync(workDir).filter((name) =>
        name.startsWith("credentials.reserve."),
      ),
    ).toHaveLength(14);
    expect((await readCredentialsFile(credentialsPath))?.token).toBe(
      `${CREDS.token}-new`,
    );
  });

  // Each call polls at an interval no other store uses, so the timer it
  // identifies can only be this refill's. Stays above MIN_POLL_MS (25), which
  // the lock code would otherwise raise it to.
  let nextRefillPollMs = 40;

  // Leaves the store's refill after a clean save with its scan done, the lock
  // held by another holder, and the refill asleep between two lock attempts.
  // `pollTimer` is that sleep's timer: the only waiter at that point is the
  // refill. `clearedTimers` lists every handle passed to clearTimeout.
  async function refillWaitsForHeldLock(): Promise<{
    store: CredentialsMutationStore;
    holder: CredentialsLockHandle;
    pollTimer: unknown;
    clearedTimers: unknown[];
  }> {
    const pollMs = nextRefillPollMs;
    nextRefillPollMs += 1;
    const store = makeStorePolling(refreshOk, pollMs);
    await seed(store);
    rmSync(join(workDir, "credentials.reserve.15"));

    let releaseScanRead: () => void = () => {};
    let scanReadEntered: () => void = () => {};
    const scanReadIsHeld = new Promise<void>((resolve) => {
      scanReadEntered = resolve;
    });
    filesystemMock.reserveStatGate = {
      path: join(workDir, "credentials.reserve.15"),
      operation: "open",
      entered: scanReadEntered,
      skip: 0,
      wait: new Promise<void>((resolve) => {
        releaseScanRead = resolve;
      }),
    };
    let firstBusy: () => void = () => {};
    const reserveFillContended = new Promise<void>((resolve) => {
      firstBusy = resolve;
    });
    filesystemMock.onReserveLockBusy = firstBusy;

    expect(
      (await store.signIn({ ...CREDS, token: "second-token" }, false, null))
        .outcome,
    ).toBe("applied");
    await scanReadIsHeld;
    const held = await acquireCredentialsLock({
      lockPath,
      reason: "test holder",
      waitMs: PRODUCTION_LOCK_WAIT_MS,
      pollIntervalMs: 25,
      signal: null,
    });
    if (!held.acquired) throw new Error("the test holder must get the lock");
    testHolder = held.handle;

    // Watched only from here: the sign-in above may itself have slept on a busy
    // lock with a timer of the same length.
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const clearedTimers: unknown[] = [];
    let pollTimer: unknown = null;
    let pollSleepArmed: () => void = () => {};
    const pollSleepIsArmed = new Promise<void>((resolve) => {
      pollSleepArmed = resolve;
    });
    const setTimeoutSpy = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation((...args: Parameters<typeof setTimeout>) => {
        const handle = realSetTimeout(...args);
        if (args[1] === pollMs && pollTimer === null) {
          pollTimer = handle;
          pollSleepArmed();
        }
        return handle;
      });
    const clearTimeoutSpy = vi
      .spyOn(globalThis, "clearTimeout")
      .mockImplementation((handle: Parameters<typeof clearTimeout>[0]) => {
        clearedTimers.push(handle);
        realClearTimeout(handle);
      });
    restoreTimerSpies = () => {
      setTimeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
    };

    releaseScanRead();
    await reserveFillContended;
    await pollSleepIsArmed;
    expect(clearedTimers).not.toContain(pollTimer);
    return { store, holder: held.handle, pollTimer, clearedTimers };
  }

  it("a refill that waited fills the pieces the holder consumed while it waited", async () => {
    const { holder } = await refillWaitsForHeldLock();
    rmSync(join(workDir, "credentials.reserve.0"));
    rmSync(join(workDir, "credentials.reserve.1"));
    await holder.release();
    await fillReserve();

    expect(await isCredentialsReserveComplete(credentialsPath)).toBe(true);
  });

  it("a refill that waited does no probe write and no allocation when the reserve was filled meanwhile", async () => {
    const { holder } = await refillWaitsForHeldLock();
    writeFileSync(
      join(workDir, "credentials.reserve.15"),
      Buffer.alloc(65_536, 0x5a),
      { mode: 0o600 },
    );
    const isProbeWrite = (record: WriteRecord): boolean =>
      record.path.includes("credentials.space-check.");
    const probesBeforeRelease =
      filesystemMock.writes.filter(isProbeWrite).length;
    const allocationsBeforeRelease = filesystemMock.reserveAllocationAttempts;
    const refillFinished = new Promise<void>((resolve) => {
      filesystemMock.onReserveLockRelease = resolve;
    });
    await holder.release();
    await refillFinished;

    expect(filesystemMock.writes.filter(isProbeWrite)).toHaveLength(
      probesBeforeRelease,
    );
    expect(filesystemMock.reserveAllocationAttempts).toBe(
      allocationsBeforeRelease,
    );
  });

  it("a store's own write ends the wait of its refill, and that write's end refills", async () => {
    const { store, holder, pollTimer, clearedTimers } =
      await refillWaitsForHeldLock();
    const reserveAttemptsAtWriteStart = filesystemMock.reserveLockLinkAttempts;
    let writeFoundLockHeld: () => void = () => {};
    const writeIsWaiting = new Promise<void>((resolve) => {
      writeFoundLockHeld = resolve;
    });
    filesystemMock.onMutationLockBusy = writeFoundLockHeld;
    const saving = store.signIn(
      { ...CREDS, token: "third-token" },
      false,
      null,
    );
    const savingSettlement = saving.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const writeWait = Promise.race([
      writeIsWaiting.then(() => ({ kind: "waiting" as const })),
      savingSettlement.then((settlement) => ({
        kind: "settled" as const,
        settlement,
      })),
    ]);
    // The sleep also clears its own timer when it fires, so only a check made
    // before any turn passes shows that the write ended it.
    expect(clearedTimers).toContain(pollTimer);
    const first = await writeWait;
    if (first.kind === "settled") {
      if (!first.settlement.ok) throw first.settlement.error;
      throw new Error(
        `sign-in settled before waiting for the lock: ${first.settlement.value.outcome}`,
      );
    }

    expect(filesystemMock.reserveLockLinkAttempts).toBe(
      reserveAttemptsAtWriteStart,
    );
    await holder.release();
    expect((await saving).outcome).toBe("applied");
    await fillReserve();
    expect(await isCredentialsReserveComplete(credentialsPath)).toBe(true);
  });

  it("a store disposed while its refill waits for the lock allocates nothing and leaves no poll behind", async () => {
    const { store, holder, pollTimer, clearedTimers } =
      await refillWaitsForHeldLock();
    const reserveAttemptsAtDispose = filesystemMock.reserveLockLinkAttempts;
    const allocationsAtDispose = filesystemMock.reserveAllocationAttempts;
    store.dispose();

    expect(clearedTimers).toContain(pollTimer);
    await holder.release();
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    expect(filesystemMock.reserveLockLinkAttempts).toBe(
      reserveAttemptsAtDispose,
    );
    expect(filesystemMock.reserveAllocationAttempts).toBe(allocationsAtDispose);
    expect(existsSync(join(workDir, "credentials.reserve.15"))).toBe(false);
  });

  it("stops a same-store fill after an allocation stat held across sign-in", async () => {
    for (let index = 0; index < 16; index += 1) {
      writeFileSync(
        join(workDir, `credentials.reserve.${index}`),
        Buffer.alloc(index === 15 ? 1 : 65_536, 0x5a),
        { mode: 0o600 },
      );
    }
    let releaseStat: () => void = () => {};
    let statEntered: () => void = () => {};
    const statIsHeld = new Promise<void>((resolve) => {
      statEntered = resolve;
    });
    const statGate = new Promise<void>((resolve) => {
      releaseStat = resolve;
    });
    filesystemMock.reserveStatGate = {
      path: join(workDir, "credentials.reserve.15"),
      operation: "stat",
      entered: statEntered,
      skip: 1,
      wait: statGate,
    };
    const mutationIsWaiting = new Promise<void>((resolve) => {
      filesystemMock.onMutationLockBusy = resolve;
    });
    const store = makeStore(refreshOk);
    await statIsHeld;
    const signingIn = store.signIn(CREDS, false, null);
    await mutationIsWaiting;
    releaseStat();
    const result = await signingIn;
    store.dispose();
    expect(result.outcome).toBe("applied");
    expect(filesystemMock.reserveAllocationAttempts).toBe(0);
  });

  it("retries a no-space rename after renewal and commits the pair", async () => {
    const store = makeStore(refreshOk);
    await seed(store);
    fail("rename", `=${credentialsPath}`, "ENOSPC", 1);

    const result = await rotate(store);

    expect(result.outcome).toBe("applied");
    expect(result.diskPressure).toBe("low");
    expect((await readCredentialsFile(credentialsPath))?.token).toBe(
      `${CREDS.token}-new`,
    );
  });

  it("returns disk-full without requesting renewal when the probe exhausts the reserve", async () => {
    const store = makeStore(refreshOk);
    await seed(store);
    fail("writeFile", ".space-check.", "ENOSPC", 17);

    const result = await rotate(store);

    expect(result).toMatchObject({
      outcome: "disk-full",
      credentials: null,
      rejection: null,
      diskPressure: "low",
    });
    expect(refreshCalls).toEqual([]);
    expect(pressures).toEqual(["low"]);
  });

  it("returns disk-full when lock linking exhausts the reserve before renewal", async () => {
    const store = makeStore(refreshOk);
    await seed(store);
    fail("link", lockPath, "ENOSPC", 17);

    const result = await rotate(store);

    expect(result.outcome).toBe("disk-full");
    expect(refreshCalls).toEqual([]);
    expect(result.diskPressure).toBe("low");
  });

  it("returns disk-full when the lock temporary write exhausts the reserve before renewal", async () => {
    const store = makeStore(refreshOk);
    await seed(store);
    fail("writeFile", ".lock.", "ENOSPC", 17);

    const result = await rotate(store);

    expect(result.outcome).toBe("disk-full");
    expect(refreshCalls).toEqual([]);
    expect(result.diskPressure).toBe("low");
  });

  it.each(["EACCES", "EIO"] as const)(
    "keeps a persistent %s sign-in commit failure distinct from recovered ENOSPC",
    async (code) => {
      const store = makeStore(refreshOk);
      await seed(store);
      fail("writeFile", ".lock.", "ENOSPC", 1);
      fail("writeFile", "credentials.meta.json", code, 20);

      const suppliedPair: StoredCredentials = {
        ...CREDS,
        token: "supplied-token",
        refreshToken: "supplied-refresh-token",
      };
      const result = await store.signIn(suppliedPair, false, null);

      expect(result.outcome).toBe("commit-failed");
      expect(result.credentials).toEqual(suppliedPair);
      expect(result.diskPressure).toBe("low");
      expect(refreshCalls).toEqual([]);
      expect(pressures).toEqual(["low"]);
      expect(filesystemMock.faults.map((fault) => fault.remaining)).toEqual([
        0, 17,
      ]);
    },
  );

  it("returns disk-full with no refresh when the spent-base marker exhausts the reserve", async () => {
    const store = makeStore(refreshOk);
    await seed(store);
    fail("writeFile", "pending-spend.json", "ENOSPC", 17);

    const result = await rotate(store);

    expect(result.outcome).toBe("disk-full");
    expect(refreshCalls).toEqual([]);
    expect(result.diskPressure).toBe("low");
    expect(existsSync(spentBaseMarkerPath(credentialsPath))).toBe(false);
  });

  it("returns disk-full when recovering an earlier pending save exhausts the reserve", async () => {
    const store = makeStore(refreshOk);
    await writeCredentialsFile(credentialsPath, CREDS, 0);
    await writeSidecarState(metaPath, {
      epoch: 0,
      lastMutation: null,
      mtimeFloorMs: 0,
      pending: {
        op: "rotate",
        nextEpoch: 0,
        targetDigest: digestCredentials(CREDS),
        floorCandidate: 0,
      },
    });
    await fillReserve();
    fail("writeFile", "credentials.meta.json", "ENOSPC", 17);

    const result = await rotate(store);

    expect(result.outcome).toBe("disk-full");
    expect(refreshCalls).toEqual([]);
    expect(result.diskPressure).toBe("low");
  });

  it("keeps the OS error code on an unavailable marker read", async () => {
    const store = makeStore(refreshOk);
    await seed(store);
    fail("readFile", `=${spentBaseMarkerPath(credentialsPath)}`, "EACCES", 1);

    await expect(rotate(store)).rejects.toMatchObject({
      code: "EACCES",
      cause: expect.objectContaining({ code: "EACCES" }),
    } satisfies Partial<CredentialsStoreUnavailableError>);
    expect(refreshCalls).toEqual([]);
    expect(filesystemMock.faults[0].remaining).toBe(0);
  });

  it("reports clear only after a clean credential save", async () => {
    const store = makeStore(refreshOk);

    const result = await store.signIn(CREDS, false, null);

    expect(result.diskPressure).toBe("clear");
    expect(pressures).toEqual(["clear"]);
    await fillReserve();

    pressures.length = 0;
    const deleted = await store.signOut(null, undefined);
    expect(deleted.diskPressure).toBeNull();
    expect(pressures).toEqual([]);
  });

  it("refills a startup reserve after a mutation that saves nothing", async () => {
    let allocationsWhenMutationBegan = -1;
    let markMutationBegan: () => void = () => undefined;
    const mutationBegan = new Promise<void>((resolve) => {
      markMutationBegan = resolve;
    });
    filesystemMock.onSpaceCheckWrite = () => {
      allocationsWhenMutationBegan = filesystemMock.reserveAllocationAttempts;
      filesystemMock.onSpaceCheckWrite = null;
      markMutationBegan();
    };
    const store = makeStore(refreshOk);

    const rotating = rotate(store);
    await mutationBegan;
    expect(allocationsWhenMutationBegan).toBe(0);

    const result = await rotating;
    expect(result.outcome).toBe("deleted");
    expect(result.diskPressure).toBeNull();
    expect(filesystemMock.reserveAllocationAttempts).toBe(0);

    await fillReserve();
    expect(
      Array.from(
        { length: 16 },
        (_, index) =>
          statSync(join(workDir, `credentials.reserve.${index}`)).size,
      ),
    ).toEqual(Array.from({ length: 16 }, () => 65_536));
    expect(filesystemMock.reserveAllocationAttempts).toBe(16);
  });

  it("keeps rotate preflight probing while a full-reserve refill does no extra probe or write", async () => {
    for (let index = 0; index < 16; index += 1) {
      writeFileSync(
        join(workDir, `credentials.reserve.${index}`),
        Buffer.alloc(65_536, 0x5a),
        { mode: 0o600 },
      );
    }
    const startupScan = waitForReserveReadCloses(16);
    const store = makeStore(refreshOk);
    await startupScan;
    expect((await store.signIn(CREDS, false, null)).outcome).toBe("applied");
    await waitForReserveReadCloses(32);
    filesystemMock.writes.length = 0;

    const result = await rotate(store);
    filesystemMock.mkdirCalls = 0;
    await settleReserveScan(48);

    expect(filesystemMock.mkdirCalls).toBe(0);
    expect(result.outcome).toBe("applied");
    expect(
      filesystemMock.writes.filter((write) =>
        write.path.includes(".space-check."),
      ).length,
    ).toBe(1);
    expect(filesystemMock.reserveAllocationAttempts).toBe(0);
  });

  it("lets concurrent stores release reserve pieces without failing either operation", async () => {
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
    const heldRefresh: RefreshFn = async (args) => {
      spends += 1;
      if (spends === 1) spendEntered();
      else secondSpendEntered();
      await spendGate;
      return refreshOk(args);
    };
    const storeA = makeStore(heldRefresh);
    await seed(storeA);
    const storeB = makeStore(heldRefresh);
    fail("writeFile", ".space-check.", "ENOSPC", 2);

    const winning = rotate(storeA);
    await winnerInsideLock;
    const loserFoundLockBusy = new Promise<void>((resolve) => {
      filesystemMock.onMutationLockBusy = resolve;
    });
    const losing = rotate(storeB);
    await Promise.race([loserFoundLockBusy, loserEnteredSpend]);
    expect(spends).toBe(1);
    releaseSpend();
    const results = await Promise.all([winning, losing]);

    expect(results.map((result) => result.outcome)).toEqual([
      "applied",
      "superseded",
    ]);
    expect(results.some((result) => result.diskPressure === "low")).toBe(true);
    expect(refreshCalls).toHaveLength(1);
  });

  it("does not refill after a no-space commit failure and preserves the pending pair", async () => {
    const store = makeStore(refreshOk);
    await seed(store);
    fail("writeFile", "credentials.meta.json", "ENOSPC", 17);

    const result = await rotate(store);

    expect(result.outcome).toBe("commit-failed");
    expect(result.diskPressure).toBe("low");
    expect(result.credentials?.token).toBe(`${CREDS.token}-new`);
    expect(store.hasPendingContinuation()).toBe(true);
    expect(existsSync(spentBaseMarkerPath(credentialsPath))).toBe(true);
    expect(pressures).toEqual(["low"]);
    expect(
      readdirSync(workDir).filter((name) =>
        name.startsWith("credentials.reserve."),
      ),
    ).toHaveLength(0);
  });

  it.each([".space-check.", ".lock."])(
    "preserves a spent continuation when a later pre-request write fails at %s",
    async (fragment) => {
      const store = makeStore(refreshOk);
      await seed(store);
      fail("writeFile", "credentials.meta.json", "ENOSPC", 17);
      const first = await rotate(store);
      expect(first.outcome).toBe("commit-failed");
      const markerPath = spentBaseMarkerPath(credentialsPath);
      const markerBefore = readFileSync(markerPath, "utf8");
      pressures.length = 0;
      fail("writeFile", fragment, "ENOSPC", 1);

      const second = await rotate(store);

      expect(second.outcome).toBe("commit-failed");
      expect(second.credentials?.token).toBe(first.credentials?.token);
      expect(second.diskPressure).toBe("low");
      expect(readFileSync(markerPath, "utf8")).toBe(markerBefore);
      expect(pressures).toEqual(["low"]);
      expect(refreshCalls).toEqual([CREDS.token]);
    },
  );

  it("reports clear from the background continuation after the full save lands", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const store = makeStore(refreshOk);
    await seed(store);
    const clearEvent = new Promise<void>((resolve) => {
      filesystemMock.onClearPressure = resolve;
    });
    fail("writeFile", "credentials.meta.json", "ENOSPC", 17);
    const first = await rotate(store);
    expect(first.outcome).toBe("commit-failed");
    expect(pressures).toEqual(["low"]);

    await vi.advanceTimersByTimeAsync(60_000);
    await clearEvent;

    expect(store.hasPendingContinuation()).toBe(false);
    expect(pressures).toEqual(["low", "clear"]);
  });

  it("completes a finished case's held rotate into its own state, not the next case's", async () => {
    const first = filesystemMock;
    const firstPressures = pressures;
    const refreshHeld = Promise.withResolvers<void>();
    const refreshRelease = Promise.withResolvers<void>();
    const store = makeStore(async ({ token }) => {
      refreshHeld.resolve();
      await refreshRelease.promise;
      return {
        kind: "refreshed",
        token: `${token}-new`,
        refreshToken: `${token}-refresh-new`,
      };
    });
    await seed(store);
    const rotating = rotate(store);
    await refreshHeld.promise;
    store.dispose();
    endCaseWorkDir(workDir);

    const secondDirectory = createCaseWorkDir("traycer-cred-pressure-");
    extraDirectories.push(secondDirectory);
    const second = beginCase(secondDirectory);
    const secondPressures = pressures;
    fail("writeFile", "credentials.meta.json", "ENOSPC", 1);
    let secondCallbacks = 0;
    const secondCallback = (): void => {
      secondCallbacks += 1;
    };
    second.onReserveWrite = secondCallback;
    second.onSpaceCheckWrite = secondCallback;
    second.onReserveLockRelease = secondCallback;
    second.onReserveReadClose = secondCallback;

    refreshRelease.resolve();
    const result = await rotating;

    expect(reserveCounters(second)).toEqual(zeroed);
    expect(second.faults.map((fault) => fault.remaining)).toEqual([1]);
    expect(secondCallbacks).toBe(0);
    expect(secondPressures).toEqual([]);
    expect(result.outcome).toBe("applied");
    expect(result.diskPressure).toBe("clear");
    expect(firstPressures).toEqual(["clear"]);
    expect(first.mkdirCalls).toBeGreaterThan(0);
  });

  it("completes a finished case's held reserve read into its own state, not the next case's", async () => {
    const first = filesystemMock;
    writeFileSync(
      join(workDir, "credentials.reserve.0"),
      Buffer.alloc(65_536, 0x5a),
      { mode: 0o600 },
    );
    const readHeld = Promise.withResolvers<void>();
    const readRelease = Promise.withResolvers<void>();
    first.reserveStatGate = {
      path: join(workDir, "credentials.reserve.0"),
      operation: "open",
      entered: readHeld.resolve,
      skip: 0,
      wait: readRelease.promise,
    };
    const firstClosed = Promise.withResolvers<void>();
    first.onReserveReadClose = firstClosed.resolve;
    const store = makeStore(refreshOk);
    await readHeld.promise;
    store.dispose();
    endCaseWorkDir(workDir);

    const secondDirectory = createCaseWorkDir("traycer-cred-pressure-");
    extraDirectories.push(secondDirectory);
    const second = beginCase(secondDirectory);
    fail("sync", "credentials.reserve.", "EIO", 1);
    let secondCallbacks = 0;
    const secondClosed = Promise.withResolvers<void>();
    second.onReserveReadClose = () => {
      secondCallbacks += 1;
      secondClosed.resolve();
    };

    readRelease.resolve();
    await Promise.race([firstClosed.promise, secondClosed.promise]);

    expect(reserveCounters(second)).toEqual(zeroed);
    expect(second.faults.map((fault) => fault.remaining)).toEqual([1]);
    expect(secondCallbacks).toBe(0);
    expect(reserveCounters(first)).toEqual({
      ...zeroed,
      reserveHandleStats: 1,
      reserveCloses: 1,
      reserveReadCloses: 1,
    });
  });

  it("keeps a finished case's late writes out of the next case's write history", async () => {
    const first = filesystemMock;
    const refreshHeld = Promise.withResolvers<void>();
    const refreshRelease = Promise.withResolvers<void>();
    const store = makeStore(async ({ token }) => {
      refreshHeld.resolve();
      await refreshRelease.promise;
      return {
        kind: "refreshed",
        token: `${token}-new`,
        refreshToken: `${token}-refresh-new`,
      };
    });
    await seed(store);
    const rotating = rotate(store);
    await refreshHeld.promise;
    store.dispose();
    endCaseWorkDir(workDir);
    const writesBeforeRelease = first.writes.length;

    const secondDirectory = createCaseWorkDir("traycer-cred-pressure-");
    extraDirectories.push(secondDirectory);
    const second = beginCase(secondDirectory);
    const writeSpy = vi.mocked(fsPromises.writeFile);
    writeSpy.mockClear();

    const thirdDirectory = createCaseWorkDir("traycer-cred-pressure-");
    extraDirectories.push(thirdDirectory);
    // Stands in for an earlier case's leftover job landing during this case.
    const third = createCaseMock(thirdDirectory);
    caseMocks.byDirectory.set(thirdDirectory, third);
    const thirdPath = join(thirdDirectory, "leftover");
    await fsPromises.writeFile(thirdPath, "leftover");

    refreshRelease.resolve();
    const result = await rotating;

    const lateWrites = first.writes.slice(writesBeforeRelease);
    expect(result.outcome).toBe("applied");
    expect(lateWrites.some((write) => isFlushWrite(write.options))).toBe(true);
    expect(writeSpy.mock.calls.map((call) => String(call[0]))).toEqual(
      expect.arrayContaining([
        thirdPath,
        ...lateWrites.map((write) => write.path),
      ]),
    );
    expect(third.writes.map((write) => write.path)).toEqual([thirdPath]);
    expect(second.writes).toHaveLength(0);
  });

  it("passes flush:true through both atomic writer seams", async () => {
    await writeCredentialsFile(join(workDir, "credentials"), CREDS, 0);
    await writeJsonFileAtomic(join(workDir, "state.json"), { ok: true }, 0o600);

    expect(
      filesystemMock.writes.filter((write) => isFlushWrite(write.options)),
    ).toHaveLength(2);
  });
});
