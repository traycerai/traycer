import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  deleteCredentialsFile,
  readCredentialsFile,
  writeCredentialsFile,
  type StoredCredentials,
} from "@traycer/protocol/config/credentials";
import {
  readSidecar,
  writeSidecarState,
} from "@traycer/protocol/config/credentials-wal";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { withCredentialsLock } from "@traycer/protocol/config/credentials-lock";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type IdentifyingHostTokenSource,
  type HostTokenMintAuthority,
  type HostTokenPersistence,
  type HostTokenMintOutcome,
} from "../host-token-source";
import type { HostTokenTable } from "../host-token-store";
import {
  createHostTokenFilePersistence,
  hostTokensPath,
} from "../host-token-file";
import {
  forgetHostTokensOnSignOut,
  type SignedInWatch,
} from "../host-token-sign-out";
import { hostTokenBearer, trackHostTokenMints } from "../host-token-lease";
import { createReleasedHostMemory } from "../../host-transport/released-sign-on";

const USER_A = "user-a";

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve = (_value: T): void => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function inspectablePersistence(load: Promise<HostTokenTable>): {
  readonly persistence: HostTokenPersistence;
  readonly table: () => HostTokenTable;
} {
  let table: HostTokenTable = new Map();
  return {
    persistence: {
      load: () => load,
      update: (change) => {
        table = change(table);
        return Promise.resolve(table);
      },
    },
    table: () => table,
  };
}

function deferredSignedInWatch(): {
  readonly watch: SignedInWatch;
  readonly settleCurrent: (userId: string | null) => void;
  readonly rejectCurrent: (error: Error) => void;
  readonly emit: (userId: string | null) => void;
  readonly settled: Promise<string | null>;
} {
  let resolveCurrent = (_userId: string | null): void => undefined;
  let rejectCurrent = (_error: Error): void => undefined;
  let listener: ((userId: string | null) => void) | null = null;
  const settled = new Promise<string | null>((resolve, reject) => {
    resolveCurrent = resolve;
    rejectCurrent = reject;
  });
  return {
    watch: {
      current: () => settled,
      onChange: (next) => {
        listener = next;
        return () => {
          listener = null;
        };
      },
    },
    settleCurrent: (userId) => resolveCurrent(userId),
    rejectCurrent: (error) => rejectCurrent(error),
    emit: (userId) => {
      if (listener === null) throw new Error("sign-in listener is not ready");
      listener(userId);
    },
    settled,
  };
}

function trackSignOutOperations(tokens: IdentifyingHostTokenSource): {
  readonly sweeps: Promise<void>[];
  readonly retirements: Promise<void>[];
} {
  const sweeps: Promise<void>[] = [];
  const forgetOtherUsers = tokens.forgetOtherUsers.bind(tokens);
  vi.spyOn(tokens, "forgetOtherUsers").mockImplementation(
    (readCurrentUserId) => {
      const sweep = forgetOtherUsers(readCurrentUserId);
      sweeps.push(sweep);
      return sweep;
    },
  );
  const retirements: Promise<void>[] = [];
  const forgetUser = tokens.forgetUser.bind(tokens);
  vi.spyOn(tokens, "forgetUser").mockImplementation((userId) => {
    const retirement = forgetUser(userId);
    retirements.push(retirement);
    return retirement;
  });
  return { sweeps, retirements };
}

function filePersistence(environment: string) {
  return createHostTokenFilePersistence({
    environment,
    lockWaitMs: 1_000,
    lockPollIntervalMs: 25,
  });
}

async function writeCredentialsEpoch(
  environment: string,
  epoch: number,
  lastMutation: "signIn" | "signOut",
): Promise<void> {
  const credentialsPath = cliCredentialsPath(environment);
  const result = await withCredentialsLock(
    {
      lockPath: `${credentialsPath}.lock`,
      reason: "host-tokens",
      waitMs: 1_000,
      pollIntervalMs: 25,
      signal: null,
    },
    () =>
      writeSidecarState(`${credentialsPath}.meta.json`, {
        epoch,
        lastMutation,
        mtimeFloorMs: 0,
        pending: null,
      }),
  );
  if (!result.acquired) throw new Error("credentials sidecar lock was busy");
}

async function commitCredentialFixture(
  environment: string,
  epoch: number,
  lastMutation: "signIn" | "signOut" | "rotate",
  credentials: StoredCredentials | null,
): Promise<void> {
  const credentialsPath = cliCredentialsPath(environment);
  const metaPath = `${credentialsPath}.meta.json`;
  const result = await withCredentialsLock(
    {
      lockPath: `${credentialsPath}.lock`,
      reason: "host-tokens",
      waitMs: 1_000,
      pollIntervalMs: 25,
      signal: null,
    },
    async () => {
      const sidecar = await readSidecar(metaPath);
      if (sidecar.kind === "malformed")
        throw new Error("credentials sidecar fixture is malformed");
      const mtimeFloorMs =
        sidecar.kind === "present" ? sidecar.state.mtimeFloorMs : 0;
      let nextFloorMs = mtimeFloorMs;
      if (credentials === null) {
        if (!(await deleteCredentialsFile(credentialsPath)))
          throw new Error("credentials fixture was already absent");
      } else {
        nextFloorMs = (
          await writeCredentialsFile(credentialsPath, credentials, mtimeFloorMs)
        ).mtimeMs;
      }
      await writeSidecarState(metaPath, {
        epoch,
        lastMutation,
        mtimeFloorMs: nextFloorMs,
        pending: null,
      });
    },
  );
  if (!result.acquired) throw new Error("credentials sidecar lock was busy");
}

describe("host-token file persistence", () => {
  it("stores only per-user, per-host tokens and ends with private atomic replacement", async () => {
    const environment = "host-token-file-records";
    const persistence = filePersistence(environment);
    const path = hostTokensPath(environment);
    const lockPath = `${cliCredentialsPath(environment)}.lock`;

    const first = await persistence.update((table) => {
      const users = new Map(table);
      users.set(
        USER_A,
        new Map([
          ["computer-a", { token: "host-token-a1", expiresAtMs: 10_000 }],
        ]),
      );
      users.set(
        "user-b",
        new Map([
          ["computer-a", { token: "host-token-b", expiresAtMs: 20_000 }],
        ]),
      );
      return users;
    });
    const firstStat = await stat(path);
    const second = new Map(first);
    second.set(
      USER_A,
      new Map([
        ["computer-a", { token: "host-token-a2", expiresAtMs: 30_000 }],
      ]),
    );
    await persistence.update(() => second);

    expect(hostTokensPath(environment)).toBe(path);
    expect(basename(path)).toBe("host-tokens");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    if (process.platform !== "win32")
      expect((await stat(path)).ino).not.toBe(firstStat.ino);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      version: 1,
      users: {
        [USER_A]: {
          "computer-a": { token: "host-token-a2", expiresAt: 30_000 },
        },
        "user-b": {
          "computer-a": { token: "host-token-b", expiresAt: 20_000 },
        },
      },
    });
    expect(
      (await readdir(dirname(path))).filter((entry) => entry.endsWith(".tmp")),
    ).toEqual([]);
  });

  it("applies a file update while holding the credentials lock", async () => {
    const environment = "host-token-file-lock";
    const lockPath = `${cliCredentialsPath(environment)}.lock`;
    let observedLock = false;
    await filePersistence(environment).update((table) => {
      observedLock = true;
      expect(existsSync(lockPath)).toBe(true);
      const users = new Map(table);
      users.set(
        USER_A,
        new Map([
          ["computer-a", { token: "locked-token", expiresAtMs: 50_000 }],
        ]),
      );
      return users;
    });
    expect(observedLock).toBe(true);
  });

  it("removes the signed-out user's entries through the sign-in change listener", async () => {
    const persistence = filePersistence("host-token-file-signout");
    const tokens = createHostTokenSource({
      persistence,
      mint: (): Promise<HostTokenMintOutcome> =>
        Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 1,
    });
    await tokens.adopt(
      USER_A,
      "computer-a",
      {
        token: "host-token-a",
        expiresAtMs: 10_000,
      },
      tokens.era(USER_A),
      () => true,
    );
    await tokens.adopt(
      USER_A,
      "computer-b",
      {
        token: "host-token-b",
        expiresAtMs: 20_000,
      },
      tokens.era(USER_A),
      () => true,
    );

    const watch: {
      onChange: ((userId: string | null) => void) | null;
      resolveCurrent: ((userId: string | null) => void) | null;
    } = { onChange: null, resolveCurrent: null };
    const currentRead = new Promise<string | null>((resolve) => {
      watch.resolveCurrent = resolve;
    });
    const signedIn: SignedInWatch = {
      current: () => currentRead,
      onChange: (listener) => {
        watch.onChange = listener;
        return () => {
          watch.onChange = null;
        };
      },
    };
    const unsubscribe = forgetHostTokensOnSignOut(signedIn, tokens);
    const finishRead = watch.resolveCurrent;
    if (finishRead === null) throw new Error("sign-in read was not started");
    finishRead(USER_A);
    await currentRead;
    const forgotten = new Promise<void>((resolve) => {
      const stop = tokens.subscribe((change) => {
        if (change.userId === USER_A) {
          stop();
          resolve();
        }
      });
    });
    const notify = watch.onChange;
    if (notify === null) throw new Error("sign-in listener was not registered");
    notify(null);
    await forgotten;

    expect(tokens.current(USER_A, "computer-a")).toBeNull();
    expect(tokens.current(USER_A, "computer-b")).toBeNull();
    expect(tokens.current("user-b", "computer-a")).toBeNull();
    unsubscribe();
  });
});

describe("host-token source per-person eras", () => {
  it("drops an ok mint that answers after forgetUser", async () => {
    const answer = deferred<HostTokenMintOutcome>();
    const started = deferred<void>();
    const persistence = inspectablePersistence(Promise.resolve(new Map()));
    const tokens = createHostTokenSource({
      persistence: persistence.persistence,
      mint: () => {
        started.resolve();
        return answer.promise;
      },
      signIn: () => "sign-in-a",
      now: () => 0,
    });
    const announced: string[] = [];
    tokens.subscribe(({ userId, hostId }) => {
      announced.push(`${userId}:${hostId}`);
    });

    const pending = tokens.obtain(USER_A, "computer-a", false, {
      signal: null,
      owner: null,
    });
    await started.promise;
    await tokens.forgetUser(USER_A);
    announced.length = 0;
    answer.resolve({
      kind: "ok",
      token: { token: "late-token", expiresAtMs: 10_000 },
    });

    await expect(pending).resolves.toEqual({ kind: "superseded" });
    expect(tokens.current(USER_A, "computer-a")).toBeNull();
    expect(persistence.table().has(USER_A)).toBe(false);
    expect(announced).toEqual([]);
  });

  it("supersedes a not-a-member mint that answers after forgetUser", async () => {
    const answer = deferred<HostTokenMintOutcome>();
    const started = deferred<void>();
    const persistence = inspectablePersistence(Promise.resolve(new Map()));
    const tokens = createHostTokenSource({
      persistence: persistence.persistence,
      mint: () => {
        started.resolve();
        return answer.promise;
      },
      signIn: () => "sign-in-a",
      now: () => 0,
    });
    const announced: string[] = [];
    tokens.subscribe(({ userId, hostId }) => {
      announced.push(`${userId}:${hostId}`);
    });

    const pending = tokens.obtain(USER_A, "computer-a", false, {
      signal: null,
      owner: null,
    });
    await started.promise;
    await tokens.forgetUser(USER_A);
    announced.length = 0;
    answer.resolve({ kind: "not-a-member" });

    await expect(pending).resolves.toEqual({ kind: "superseded" });
    expect(tokens.current(USER_A, "computer-a")).toBeNull();
    expect(persistence.table().has(USER_A)).toBe(false);
    expect(announced).toEqual([]);
  });

  it("drops an adoption that was waiting on persistence when forgetUser ran", async () => {
    const load = deferred<HostTokenTable>();
    const persistence = inspectablePersistence(load.promise);
    const tokens = createHostTokenSource({
      persistence: persistence.persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    const announced: string[] = [];
    tokens.subscribe(({ userId, hostId }) => {
      announced.push(`${userId}:${hostId}`);
    });

    const adoption = tokens.adopt(
      USER_A,
      "computer-a",
      {
        token: "late-adopted-token",
        expiresAtMs: 10_000,
      },
      tokens.era(USER_A),
      () => true,
    );
    const forgetting = tokens.forgetUser(USER_A);
    expect(tokens.era(USER_A)).toBe(1);
    load.resolve(new Map());
    await Promise.all([adoption, forgetting]);

    expect(tokens.current(USER_A, "computer-a")).toBeNull();
    expect(persistence.table().has(USER_A)).toBe(false);
    expect(announced).toEqual([]);
  });

  it("does not join an earlier era's mint after forgetUser", async () => {
    const firstAnswer = deferred<HostTokenMintOutcome>();
    const secondAnswer = deferred<HostTokenMintOutcome>();
    const firstStarted = deferred<void>();
    const secondStarted = deferred<void>();
    let mintCalls = 0;
    const tokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => {
        mintCalls += 1;
        if (mintCalls === 1) {
          firstStarted.resolve();
          return firstAnswer.promise;
        }
        if (mintCalls === 2) {
          secondStarted.resolve();
          return secondAnswer.promise;
        }
        throw new Error("unexpected third mint");
      },
      signIn: () => "sign-in-a",
      now: () => 0,
    });

    const first = tokens.obtain(USER_A, "computer-a", false, {
      signal: null,
      owner: null,
    });
    await firstStarted.promise;
    await tokens.forgetUser(USER_A);
    const second = tokens.obtain(USER_A, "computer-a", false, {
      signal: null,
      owner: null,
    });
    await secondStarted.promise;
    secondAnswer.resolve({
      kind: "ok",
      token: { token: "second-era-token", expiresAtMs: 10_000 },
    });
    await expect(second).resolves.toEqual({
      kind: "ok",
      token: { token: "second-era-token", expiresAtMs: 10_000 },
    });
    firstAnswer.resolve({
      kind: "ok",
      token: { token: "first-era-token", expiresAtMs: 10_000 },
    });

    await expect(first).resolves.toEqual({ kind: "superseded" });
    expect(mintCalls).toBe(2);
    expect(tokens.current(USER_A, "computer-a")?.token).toBe(
      "second-era-token",
    );
  });

  it("supersedes a renewal that answers after forgetUser", async () => {
    const answer = deferred<HostTokenMintOutcome>();
    const started = deferred<void>();
    const tokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => {
        started.resolve();
        return answer.promise;
      },
      signIn: () => "sign-in-a",
      now: () => 0,
    });

    const renewal = tokens.renew(USER_A, ["computer-a"]);
    await started.promise;
    await tokens.forgetUser(USER_A);
    answer.resolve({
      kind: "ok",
      token: { token: "late-renewal-token", expiresAtMs: 10_000 },
    });

    await expect(renewal).resolves.toEqual({ kind: "superseded" });
    expect(tokens.current(USER_A, "computer-a")).toBeNull();
  });

  it("drops a mint store whose persistence callback runs after forgetUser", async () => {
    const answer = deferred<HostTokenMintOutcome>();
    const mintStarted = deferred<void>();
    const storeUpdateStarted = deferred<void>();
    const releaseStoreUpdate = deferred<void>();
    let updateCalls = 0;
    let table: HostTokenTable = new Map();
    const persistence: HostTokenPersistence = {
      load: () => Promise.resolve(new Map()),
      update: async (change) => {
        updateCalls += 1;
        if (updateCalls === 1) {
          storeUpdateStarted.resolve();
          await releaseStoreUpdate.promise;
        }
        table = change(table);
        return table;
      },
    };
    const tokens = createHostTokenSource({
      persistence,
      mint: () => {
        mintStarted.resolve();
        return answer.promise;
      },
      signIn: () => "sign-in-a",
      now: () => 0,
    });
    const announced: string[] = [];
    tokens.subscribe(({ userId, hostId }) => {
      announced.push(`${userId}:${hostId}`);
    });

    const pending = tokens.obtain(USER_A, "computer-a", false, {
      signal: null,
      owner: null,
    });
    await mintStarted.promise;
    answer.resolve({
      kind: "ok",
      token: { token: "racing-token", expiresAtMs: 10_000 },
    });
    await storeUpdateStarted.promise;
    await tokens.forgetUser(USER_A);
    releaseStoreUpdate.resolve();

    await expect(pending).resolves.toEqual({ kind: "superseded" });
    expect(tokens.current(USER_A, "computer-a")).toBeNull();
    expect(table.has(USER_A)).toBe(false);
    expect(announced).toEqual([]);
  });

  it("does not read a prior-era token while forgetUser waits to persist", async () => {
    const initialTable: HostTokenTable = new Map([
      [
        USER_A,
        new Map([
          [
            "computer-a",
            { token: "prior-era-token", expiresAtMs: Date.now() + 60_000 },
          ],
        ]),
      ],
    ]);
    const updateStarted = deferred<void>();
    const releaseUpdate = deferred<void>();
    let table = initialTable;
    const persistence: HostTokenPersistence = {
      load: () => Promise.resolve(initialTable),
      update: async (change) => {
        updateStarted.resolve();
        await releaseUpdate.promise;
        table = change(table);
        return table;
      },
    };
    let mintCalls = 0;
    const tokens = createHostTokenSource({
      persistence,
      mint: () => {
        mintCalls += 1;
        return Promise.resolve({ kind: "no-sign-in" });
      },
      signIn: null,
      now: () => Date.now(),
    });
    const held = await tokens.obtain(USER_A, "computer-a", false, {
      signal: null,
      owner: null,
    });
    expect(held.kind).toBe("ok");
    const bearer = hostTokenBearer(
      trackHostTokenMints(tokens, createReleasedHostMemory()),
      () => ({
        identity: { userId: USER_A },
        getBearerToken: () => "sign-in-token",
      }),
      "computer-a",
      () => undefined,
    );
    expect(bearer("computer-a", () => true)).not.toBeNull();

    const forgetting = tokens.forgetUser(USER_A);
    await updateStarted.promise;

    expect(tokens.current(USER_A, "computer-a")).toBeNull();
    const obtain = tokens.obtain(USER_A, "computer-a", false, {
      signal: null,
      owner: null,
    });
    await expect(obtain).resolves.toEqual({ kind: "no-sign-in" });
    expect(bearer("computer-a", () => true)).toBeNull();
    expect(mintCalls).toBe(0);

    releaseUpdate.resolve();
    await forgetting;
    expect(tokens.current(USER_A, "computer-a")).toBeNull();
    expect(table.has(USER_A)).toBe(false);
  });

  it("supersedes obtain when sign-out lands during the initial persistence load", async () => {
    const initialTable: HostTokenTable = new Map([
      [
        USER_A,
        new Map([["computer-a", { token: "held-token", expiresAtMs: 10_000 }]]),
      ],
    ]);
    const load = deferred<HostTokenTable>();
    let table = initialTable;
    const persistence: HostTokenPersistence = {
      load: () => load.promise,
      update: (change) => {
        table = change(table);
        return Promise.resolve(table);
      },
    };
    let mintCalls = 0;
    const tokens = createHostTokenSource({
      persistence,
      mint: () => {
        mintCalls += 1;
        return Promise.resolve({ kind: "no-sign-in" });
      },
      signIn: () => "sign-in-a",
      now: () => 0,
    });

    const pending = tokens.obtain(USER_A, "computer-a", false, {
      signal: null,
      owner: null,
    });
    const forgetting = tokens.forgetUser(USER_A);
    load.resolve(initialTable);
    const outcome = await pending;
    await forgetting;

    expect(outcome).toEqual({ kind: "superseded" });
    expect(mintCalls).toBe(0);
    expect(table.has(USER_A)).toBe(false);
  });
});

describe("forgetHostTokensOnSignOut with a late initial read", () => {
  function tokenSource() {
    return createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
  }

  it("forgets A once when sign-out arrives before current() settles", async () => {
    const tokens = tokenSource();
    const forget = vi.spyOn(tokens, "forgetUser");
    const signedIn = deferredSignedInWatch();
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);

    signedIn.emit(null);
    signedIn.emit(USER_A);
    signedIn.settleCurrent(USER_A);
    await signedIn.settled;

    expect(forget).toHaveBeenCalledTimes(1);
    expect(forget).toHaveBeenCalledWith(USER_A);
    unsubscribe();
  });

  it("forgets A once when A-to-B switch arrives before current() settles", async () => {
    const tokens = tokenSource();
    const forget = vi.spyOn(tokens, "forgetUser");
    const signedIn = deferredSignedInWatch();
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);

    signedIn.emit("user-b");
    signedIn.settleCurrent(USER_A);
    await signedIn.settled;

    expect(forget).toHaveBeenCalledTimes(1);
    expect(forget).toHaveBeenCalledWith(USER_A);
    unsubscribe();
  });

  it("does not forget a late current user already named by the change", async () => {
    const tokens = tokenSource();
    const forget = vi.spyOn(tokens, "forgetUser");
    const signedIn = deferredSignedInWatch();
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);

    signedIn.emit(USER_A);
    signedIn.emit(USER_A);
    signedIn.settleCurrent(USER_A);
    await signedIn.settled;

    expect(forget).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("removes persisted token partitions on sign-out when the first identity read rejects", async () => {
    const environment = "host-token-file-rejected-signin-read";
    const persistence = filePersistence(environment);
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    await tokens.adopt(
      USER_A,
      "computer-a",
      { token: "user-a-token", expiresAtMs: 10_000 },
      tokens.era(USER_A),
      () => true,
    );
    await tokens.adopt(
      "user-b",
      "computer-b",
      { token: "user-b-token", expiresAtMs: 20_000 },
      tokens.era("user-b"),
      () => true,
    );

    const signedIn = deferredSignedInWatch();
    const forgotten = new Promise<void>((resolve) => {
      const unsubscribe = tokens.subscribe((change) => {
        if (change.replaced === null) {
          unsubscribe();
          resolve();
        }
      });
    });
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);
    signedIn.emit(null);
    signedIn.rejectCurrent(new Error("identity read failed"));
    await signedIn.settled.catch(() => undefined);
    expect(tokens.heldFor(USER_A)).toEqual(new Map());
    expect(tokens.heldFor("user-b")).toEqual(new Map());
    await forgotten;

    expect(await persistence.load()).toEqual(new Map());
    unsubscribe();
  });

  it("keeps B's persisted token when null then B arrive before the first identity read rejects", async () => {
    const environment = "host-token-file-rejected-read-switch";
    const persistence = filePersistence(environment);
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    await tokens.adopt(
      USER_A,
      "computer-a",
      { token: "user-a-token", expiresAtMs: 10_000 },
      tokens.era(USER_A),
      () => true,
    );

    const signedIn = deferredSignedInWatch();
    const retiredA = new Promise<void>((resolve) => {
      const stop = tokens.subscribe((change) => {
        if (change.userId === USER_A && change.replaced === null) {
          stop();
          resolve();
        }
      });
    });
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);
    signedIn.emit(null);
    signedIn.emit("user-b");

    const userBToken = { token: "user-b-token", expiresAtMs: 20_000 };
    expect(
      await tokens.adopt(
        "user-b",
        "computer-b",
        userBToken,
        tokens.era("user-b"),
        () => true,
      ),
    ).toBe(true);
    signedIn.rejectCurrent(new Error("identity read failed"));
    await signedIn.settled.catch(() => undefined);
    await retiredA;

    expect(await persistence.load()).toEqual(
      new Map([["user-b", new Map([["computer-b", userBToken]])]]),
    );
    unsubscribe();
  });

  it("uses the committed file identity when the sign-out watcher has not observed B", async () => {
    const environment = "host-token-file-authoritative-identity-lag";
    const updateWaiting = deferred<void>();
    const releaseUpdate = deferred<void>();
    let holdNextUpdate = false;
    let currentUserId: string | null = null;
    const persistence = createHostTokenFilePersistence({
      environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
      beforeChange: async () => {
        if (!holdNextUpdate) return;
        holdNextUpdate = false;
        updateWaiting.resolve(undefined);
        await releaseUpdate.promise;
      },
      readCurrentUserId: async () => currentUserId,
    });
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    await tokens.adopt(
      USER_A,
      "computer-a",
      { token: "user-a-token", expiresAtMs: 10_000 },
      tokens.era(USER_A),
      () => true,
    );

    const signedIn = deferredSignedInWatch();
    const retiredA = new Promise<void>((resolve) => {
      const stop = tokens.subscribe((change) => {
        if (change.userId === USER_A && change.replaced === null) {
          stop();
          resolve();
        }
      });
    });
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);
    onTestFinished(() => {
      releaseUpdate.resolve(undefined);
      unsubscribe();
    });

    currentUserId = "user-b";
    const userBToken = { token: "user-b-token", expiresAtMs: 20_000 };
    expect(
      await tokens.adopt(
        "user-b",
        "computer-b",
        userBToken,
        tokens.era("user-b"),
        () => true,
      ),
    ).toBe(true);
    holdNextUpdate = true;
    signedIn.emit(null);
    signedIn.rejectCurrent(new Error("identity read failed"));
    await signedIn.settled.catch(() => undefined);
    await updateWaiting.promise;

    expect(await persistence.load()).toEqual(
      new Map([
        [
          USER_A,
          new Map([
            ["computer-a", { token: "user-a-token", expiresAtMs: 10_000 }],
          ]),
        ],
        ["user-b", new Map([["computer-b", userBToken]])],
      ]),
    );
    expect(currentUserId).toBe("user-b");

    releaseUpdate.resolve(undefined);
    await retiredA;

    expect(await persistence.load()).toEqual(
      new Map([["user-b", new Map([["computer-b", userBToken]])]]),
    );
  });

  it("leaves the file untouched when the authoritative identity read rejects", async () => {
    const environment = "host-token-file-authoritative-read-rejected";
    const authoritativeReadStarted = deferred<void>();
    let authoritativeReads = 0;
    let rejectAuthoritativeRead = false;
    const persistence = createHostTokenFilePersistence({
      environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
      readCurrentUserId: async () => {
        authoritativeReads += 1;
        if (!rejectAuthoritativeRead) return "user-b";
        authoritativeReadStarted.resolve(undefined);
        throw new Error("credentials read failed");
      },
    });
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    const userAToken = { token: "user-a-token", expiresAtMs: 10_000 };
    const userBToken = { token: "user-b-token", expiresAtMs: 20_000 };
    await tokens.adopt(
      USER_A,
      "computer-a",
      userAToken,
      tokens.era(USER_A),
      () => true,
    );
    await tokens.adopt(
      "user-b",
      "computer-b",
      userBToken,
      tokens.era("user-b"),
      () => true,
    );

    let stopRetirement = (): void => undefined;
    const retiredA = new Promise<void>((resolve) => {
      stopRetirement = tokens.subscribe((change) => {
        if (change.userId === USER_A && change.replaced === null) {
          stopRetirement();
          resolve();
        }
      });
    });
    const signedIn = deferredSignedInWatch();
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);
    onTestFinished(() => {
      unsubscribe();
      stopRetirement();
    });
    signedIn.emit(null);
    rejectAuthoritativeRead = true;
    signedIn.rejectCurrent(new Error("identity read failed"));
    await signedIn.settled.catch(() => undefined);
    await authoritativeReadStarted.promise;
    await persistence.update((table) => table);

    expect(await persistence.load()).toEqual(
      new Map([
        [USER_A, new Map([["computer-a", userAToken]])],
        ["user-b", new Map([["computer-b", userBToken]])],
      ]),
    );

    rejectAuthoritativeRead = false;
    signedIn.emit("user-b");
    let timeout: NodeJS.Timeout | undefined;
    const retirementTimeout = new Promise<boolean>((resolve) => {
      timeout = setTimeout(() => resolve(false), 1_000);
    });
    const retiredBeforeTimeout = await Promise.race([
      retiredA.then(() => true),
      retirementTimeout,
    ]);
    if (timeout !== undefined) clearTimeout(timeout);
    expect(retiredBeforeTimeout).toBe(true);
    expect(authoritativeReads).toBeGreaterThan(1);
    expect(await persistence.load()).toEqual(
      new Map([["user-b", new Map([["computer-b", userBToken]])]]),
    );
  });

  it.each([
    {
      description: "before sign-out and return",
      environmentSuffix: "before-return",
      transitionOrder: "after-sweep",
      keepsReplacement: false,
    },
    {
      description: "after sign-out and return",
      environmentSuffix: "after-return",
      transitionOrder: "before-sibling-write",
      keepsReplacement: true,
    },
    {
      description: "before sign-out and return but first observed after return",
      environmentSuffix: "first-observed-after-return",
      transitionOrder: "after-sibling-write-before-sweep",
      keepsReplacement: false,
    },
  ])(
    "classifies a sibling replacement observed $description before a late sign-out notification",
    async ({ environmentSuffix, transitionOrder, keepsReplacement }) => {
      const environment = `host-token-file-returning-owner-late-notification-${environmentSuffix}`;
      const persistence = createHostTokenFilePersistence({
        environment,
        lockWaitMs: 1_000,
        lockPollIntervalMs: 25,
        readCurrentUserId: async () => USER_A,
      });
      const oldToken = { token: "old-a", expiresAtMs: 9_000 };
      await persistence.update(
        () =>
          new Map([
            [
              USER_A,
              new Map([
                ["computer-a", oldToken],
                ["computer-old", oldToken],
              ]),
            ],
          ]),
      );
      await writeCredentialsEpoch(environment, 1, "signIn");
      const tokens = createHostTokenSource({
        persistence,
        mint: () => Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => 0,
      });
      await tokens.whenLoaded();

      const { sweeps, retirements } = trackSignOutOperations(tokens);

      const signedIn = deferredSignedInWatch();
      const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);
      onTestFinished(unsubscribe);

      const replacementToken = { token: "fresh-a", expiresAtMs: 10_000 };
      const newTable = new Map([
        [
          USER_A,
          new Map([
            ["computer-a", replacementToken],
            ["computer-old", oldToken],
          ]),
        ],
      ]);
      if (transitionOrder === "before-sibling-write") {
        await writeCredentialsEpoch(environment, 2, "signOut");
        await writeCredentialsEpoch(environment, 3, "signIn");
      }
      await filePersistence(environment).update(() => newTable);
      if (transitionOrder === "after-sibling-write-before-sweep") {
        await writeCredentialsEpoch(environment, 2, "signOut");
        await writeCredentialsEpoch(environment, 3, "signIn");
      }
      signedIn.settleCurrent(USER_A);
      await signedIn.settled;
      const initialSweep = sweeps[0];
      if (initialSweep === undefined)
        throw new Error("initial identity sweep did not start");
      await initialSweep;
      expect(tokens.heldFor(USER_A)).toEqual(
        new Map([
          ["computer-a", replacementToken],
          ["computer-old", oldToken],
        ]),
      );
      const priorEra = tokens.era(USER_A);

      if (transitionOrder === "after-sweep") {
        await writeCredentialsEpoch(environment, 2, "signOut");
        await writeCredentialsEpoch(environment, 3, "signIn");
      }
      signedIn.emit(null);
      expect(tokens.era(USER_A)).toBe(priorEra + 1);
      const lateNotificationRetirement = retirements[0];
      if (lateNotificationRetirement === undefined)
        throw new Error("late sign-out did not retire A");
      await lateNotificationRetirement;
      const lateNotificationSweep = sweeps[1];
      if (lateNotificationSweep === undefined)
        throw new Error("late sign-out sweep did not start");
      await lateNotificationSweep;

      expect(await persistence.load()).toEqual(newTable);
      expect(tokens.heldFor(USER_A)).toEqual(
        keepsReplacement
          ? new Map([["computer-a", replacementToken]])
          : new Map(),
      );
    },
    2_000,
  );

  it("keeps a returning account's tokens when its sign-out notification arrives late", async () => {
    const environment =
      "host-token-file-returning-owner-legacy-late-notification";
    const persistence = createHostTokenFilePersistence({
      environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
      readCurrentUserId: async () => USER_A,
    });
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    const { sweeps, retirements } = trackSignOutOperations(tokens);
    const oldToken = { token: "old-a", expiresAtMs: 9_000 };
    const initialEra = tokens.era(USER_A);
    await tokens.adopt(USER_A, "computer-a", oldToken, initialEra, () => true);
    await tokens.adopt(
      USER_A,
      "computer-old",
      oldToken,
      initialEra,
      () => true,
    );
    const signedIn = deferredSignedInWatch();
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);
    onTestFinished(unsubscribe);
    signedIn.settleCurrent(USER_A);
    await signedIn.settled;
    const startupSweep = sweeps[0];
    if (startupSweep === undefined)
      throw new Error("startup identity sweep did not start");
    await startupSweep;

    const freshToken = { token: "fresh-a", expiresAtMs: 10_000 };
    const newTable = new Map([
      [
        USER_A,
        new Map([
          ["computer-a", freshToken],
          ["computer-old", oldToken],
        ]),
      ],
    ]);
    await filePersistence(environment).update(() => newTable);
    const priorEra = tokens.era(USER_A);
    signedIn.emit(null);
    expect(tokens.era(USER_A)).toBe(priorEra + 1);
    const lateRetirement = retirements[0];
    if (lateRetirement === undefined)
      throw new Error("late sign-out did not retire A");
    await lateRetirement;
    const lateSweep = sweeps[1];
    if (lateSweep === undefined)
      throw new Error("late sign-out sweep did not start");
    await lateSweep;

    expect(await persistence.load()).toEqual(newTable);
    expect(tokens.heldFor(USER_A)).toEqual(
      new Map([["computer-a", freshToken]]),
    );
  }, 2_000);

  it("keeps a returning account's tokens when the sweep takes the lock before the late sign-out's retirement", async () => {
    const environment = "host-token-file-returning-owner-sweep-first";
    const file = createHostTokenFilePersistence({
      environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
      readCurrentUserId: async () => USER_A,
    });
    const fileUpdateForCurrentUser = file.updateForCurrentUser;
    if (fileUpdateForCurrentUser === undefined) {
      throw new Error("the file persistence reads the current user");
    }
    let gating = false;
    let gatedCalls = 0;
    const sweepFinished = deferred<void>();
    const finishedUpdates: string[] = [];
    const persistence: HostTokenPersistence = {
      load: () => file.load(),
      update: (change) => file.update(change),
      updateForCurrentUser: async (change) => {
        if (!gating) return fileUpdateForCurrentUser(change);
        gatedCalls += 1;
        if (gatedCalls === 1) {
          await sweepFinished.promise;
          const table = await fileUpdateForCurrentUser(change);
          finishedUpdates.push("retirement");
          return table;
        }
        const table = await fileUpdateForCurrentUser(change);
        finishedUpdates.push("sweep");
        sweepFinished.resolve(undefined);
        return table;
      },
    };
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    const { sweeps, retirements } = trackSignOutOperations(tokens);
    const oldToken = { token: "old-a", expiresAtMs: 9_000 };
    const initialEra = tokens.era(USER_A);
    await tokens.adopt(USER_A, "computer-a", oldToken, initialEra, () => true);
    await tokens.adopt(
      USER_A,
      "computer-old",
      oldToken,
      initialEra,
      () => true,
    );
    const signedIn = deferredSignedInWatch();
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);
    onTestFinished(unsubscribe);
    signedIn.settleCurrent(USER_A);
    await signedIn.settled;
    const startupSweep = sweeps[0];
    if (startupSweep === undefined)
      throw new Error("startup identity sweep did not start");
    await startupSweep;

    const freshToken = { token: "fresh-a", expiresAtMs: 10_000 };
    const newTable = new Map([
      [
        USER_A,
        new Map([
          ["computer-a", freshToken],
          ["computer-old", oldToken],
        ]),
      ],
    ]);
    await filePersistence(environment).update(() => newTable);
    let stopRetirement = (): void => undefined;
    const retiredA = new Promise<void>((resolve) => {
      stopRetirement = tokens.subscribe((change) => {
        if (change.userId === USER_A && change.replaced === null) {
          stopRetirement();
          resolve();
        }
      });
    });
    onTestFinished(() => stopRetirement());
    gating = true;
    signedIn.emit(null);
    const lateRetirement = retirements[0];
    if (lateRetirement === undefined)
      throw new Error("late sign-out did not retire A");
    await lateRetirement;
    const lateSweep = sweeps[1];
    if (lateSweep === undefined)
      throw new Error("late sign-out sweep did not start");
    await lateSweep;
    await retiredA;

    expect(finishedUpdates).toEqual(["sweep", "retirement"]);
    expect(await file.load()).toEqual(newTable);
    expect(tokens.heldFor(USER_A)).toEqual(
      new Map([["computer-a", freshToken]]),
    );
  }, 2_000);

  it("keeps a returning account's fresh token when a late initial read follows its return sweep", async () => {
    let currentUserId: string | null = USER_A;
    const environment = "host-token-file-returning-owner-late-initial-read";
    const persistence = createHostTokenFilePersistence({
      environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
      readCurrentUserId: async () => currentUserId,
    });
    const oldToken = { token: "old-a", expiresAtMs: 9_000 };
    await persistence.update(
      () => new Map([[USER_A, new Map([["computer-a", oldToken]])]]),
    );
    await writeCredentialsEpoch(environment, 1, "signIn");
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    await tokens.whenLoaded();

    const { sweeps, retirements } = trackSignOutOperations(tokens);

    const signedIn = deferredSignedInWatch();
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);
    onTestFinished(unsubscribe);

    const retiredA = new Promise<void>((resolve) => {
      const stop = tokens.subscribe((change) => {
        if (change.userId === USER_A && change.replaced === null) {
          stop();
          resolve();
        }
      });
    });
    currentUserId = null;
    await writeCredentialsEpoch(environment, 2, "signOut");
    signedIn.emit(null);
    const signOutSweep = sweeps[0];
    if (signOutSweep === undefined)
      throw new Error("sign-out sweep did not start");
    await signOutSweep;
    await retiredA;

    currentUserId = USER_A;
    await writeCredentialsEpoch(environment, 3, "signIn");
    // Another process has signed A back in and saved a fresh token. The return
    // sweep completes before the initial identity read reports A late.
    const freshToken = { token: "fresh-a", expiresAtMs: 10_000 };
    const newTable = new Map([[USER_A, new Map([["computer-a", freshToken]])]]);
    await persistence.update(() => newTable);
    signedIn.emit(USER_A);
    const returnSweep = sweeps[1];
    if (returnSweep === undefined)
      throw new Error("return sweep did not start");
    await returnSweep;

    signedIn.settleCurrent(USER_A);
    await signedIn.settled;
    const lateRetirement = retirements[0];
    if (lateRetirement === undefined)
      throw new Error("late initial read did not retire A");
    await lateRetirement;
    const lateReadSweep = sweeps[2];
    if (lateReadSweep === undefined)
      throw new Error("late initial read sweep did not start");
    await lateReadSweep;

    expect(await persistence.load()).toEqual(newTable);
    expect(tokens.heldFor(USER_A)).toEqual(
      new Map([["computer-a", freshToken]]),
    );
  });

  it.each([
    {
      description: "same-epoch credential rotation",
      environment: "host-token-file-deferred-mint-rotation",
      returnsBeforeMintAnswer: false,
      keepsMint: true,
      expectedRenewal: { kind: "renewed", delayed: [] },
    },
    {
      description: "sign-out and same-account return",
      environment: "host-token-file-deferred-mint-return",
      returnsBeforeMintAnswer: true,
      keepsMint: false,
      expectedRenewal: { kind: "superseded" },
    },
  ])(
    "checks a deferred ownerless mint against its authorization epoch after $description",
    async ({
      environment,
      returnsBeforeMintAnswer,
      keepsMint,
      expectedRenewal,
    }) => {
      const credentialsPath = cliCredentialsPath(environment);
      const initialCredentials: StoredCredentials = {
        token: "sign-in-epoch-1",
        refreshToken: "refresh-epoch-1",
        savedAt: "2026-12-02T00:00:00.000Z",
        user: {
          id: USER_A,
          email: "user-a@example.test",
          name: "User A",
        },
      };
      const returnedCredentials: StoredCredentials = {
        ...initialCredentials,
        token: "sign-in-after-request",
        refreshToken: "refresh-after-request",
      };
      await commitCredentialFixture(
        environment,
        1,
        "signIn",
        initialCredentials,
      );

      const mintAnswer = deferred<HostTokenMintOutcome>();
      const mintStarted = deferred<{
        readonly hostId: string;
        readonly signInToken: string;
        readonly credentialToken: string | null;
        readonly credentialEpoch: number | null;
      }>();
      let currentSignInToken = initialCredentials.token;
      const persistence = createHostTokenFilePersistence({
        environment,
        lockWaitMs: 1_000,
        lockPollIntervalMs: 25,
        readCurrentUserId: async () =>
          (await readCredentialsFile(credentialsPath))?.user.id ?? null,
      });
      const tokens = createHostTokenSource({
        persistence,
        mint: async (hostId, signInToken) => {
          const credentials = await readCredentialsFile(credentialsPath);
          const sidecar = await readSidecar(`${credentialsPath}.meta.json`);
          mintStarted.resolve({
            hostId,
            signInToken,
            credentialToken: credentials?.token ?? null,
            credentialEpoch:
              sidecar.kind === "present" ? sidecar.state.epoch : null,
          });
          return mintAnswer.promise;
        },
        signIn: (userId) => (userId === USER_A ? currentSignInToken : null),
        now: () => 0,
      });
      await tokens.whenLoaded();
      const { sweeps, retirements } = trackSignOutOperations(tokens);
      const signedIn = deferredSignedInWatch();
      const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);
      onTestFinished(() => {
        mintAnswer.resolve({ kind: "no-sign-in" });
        unsubscribe();
      });
      signedIn.settleCurrent(USER_A);
      await signedIn.settled;
      const startupSweep = sweeps[0];
      if (startupSweep === undefined)
        throw new Error("startup identity sweep did not start");
      await startupSweep;

      const renewal = tokens.renew(USER_A, ["computer-a"]);
      const authorization = await mintStarted.promise;
      expect(authorization).toEqual({
        hostId: "computer-a",
        signInToken: initialCredentials.token,
        credentialToken: initialCredentials.token,
        credentialEpoch: 1,
      });

      if (returnsBeforeMintAnswer) {
        await commitCredentialFixture(environment, 2, "signOut", null);
        await commitCredentialFixture(
          environment,
          3,
          "signIn",
          returnedCredentials,
        );
      } else {
        await commitCredentialFixture(
          environment,
          1,
          "rotate",
          returnedCredentials,
        );
      }
      currentSignInToken = returnedCredentials.token;

      const mintedToken = {
        token: "minted-from-epoch-1",
        expiresAtMs: 50_000,
      };
      mintAnswer.resolve({ kind: "ok", token: mintedToken });
      const renewalOutcome = await renewal;
      expect(renewalOutcome).toEqual(expectedRenewal);
      const persistedBeforeNotification = await persistence.load();

      if (returnsBeforeMintAnswer) {
        signedIn.emit(null);
        const retirement = retirements[0];
        if (retirement === undefined)
          throw new Error("sign-out retirement did not start");
        await retirement;
        const followupSweep = sweeps[1];
        if (followupSweep === undefined)
          throw new Error("sign-out follow-up sweep did not start");
        await followupSweep;
      }

      const expectedTable = keepsMint
        ? new Map([[USER_A, new Map([["computer-a", mintedToken]])]])
        : new Map();
      expect(persistedBeforeNotification).toEqual(expectedTable);
      expect(await persistence.load()).toEqual(expectedTable);
      expect(tokens.heldFor(USER_A)).toEqual(
        keepsMint ? new Map([["computer-a", mintedToken]]) : new Map(),
      );
    },
  );

  it("keeps a mixed renewal when only the later host loses same-epoch mint authority", async () => {
    const environment = "host-token-file-mixed-renewal-rotation";
    const credentialsPath = cliCredentialsPath(environment);
    const initialCredentials: StoredCredentials = {
      token: "sign-in-before-rotation",
      refreshToken: "refresh-before-rotation",
      savedAt: "2026-12-02T00:00:00.000Z",
      user: {
        id: USER_A,
        email: "user-a@example.test",
        name: "User A",
      },
    };
    const rotatedCredentials: StoredCredentials = {
      ...initialCredentials,
      token: "sign-in-after-rotation",
      refreshToken: "refresh-after-rotation",
    };
    await commitCredentialFixture(environment, 1, "signIn", initialCredentials);

    const firstMintStarted = deferred<void>();
    const secondMintStarted = deferred<void>();
    const firstMintAnswer = deferred<HostTokenMintOutcome>();
    const secondMintAnswer = deferred<HostTokenMintOutcome>();
    const secondAuthorityCaptureHeld = deferred<void>();
    const releaseSecondAuthorityCapture = deferred<void>();
    const firstAuthorityCaptured = deferred<HostTokenMintAuthority | null>();
    const secondAuthorityCaptured = deferred<HostTokenMintAuthority | null>();
    const filePersistence = createHostTokenFilePersistence({
      environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
      readCurrentUserId: async () =>
        (await readCredentialsFile(credentialsPath))?.user.id ?? null,
    });
    const captureMintAuthority = filePersistence.mintAuthorityFor;
    if (captureMintAuthority === undefined)
      throw new Error("the file persistence captures mint authority");
    let authorityCaptures = 0;
    const persistence: HostTokenPersistence = {
      ...filePersistence,
      mintAuthorityFor: async (signInToken) => {
        authorityCaptures += 1;
        const capture = authorityCaptures;
        if (capture === 2) {
          secondAuthorityCaptureHeld.resolve(undefined);
          await releaseSecondAuthorityCapture.promise;
        }
        const authority = await captureMintAuthority(signInToken);
        if (capture === 1) firstAuthorityCaptured.resolve(authority);
        if (capture === 2) secondAuthorityCaptured.resolve(authority);
        return authority;
      },
    };
    let currentSignInToken = initialCredentials.token;
    const mintStartedHosts: string[] = [];
    const tokens = createHostTokenSource({
      persistence,
      mint: (hostId, signInToken) => {
        expect(signInToken).toBe(initialCredentials.token);
        mintStartedHosts.push(hostId);
        if (hostId === "computer-first") {
          firstMintStarted.resolve(undefined);
          return firstMintAnswer.promise;
        }
        if (hostId === "computer-second") {
          secondMintStarted.resolve(undefined);
          return secondMintAnswer.promise;
        }
        throw new Error(`unexpected host ${hostId}`);
      },
      signIn: (userId) => (userId === USER_A ? currentSignInToken : null),
      now: () => 0,
    });
    await tokens.whenLoaded();

    const renewal = tokens.renew(USER_A, ["computer-first", "computer-second"]);
    const [firstAuthority] = await Promise.all([
      firstAuthorityCaptured.promise,
      secondAuthorityCaptureHeld.promise,
      firstMintStarted.promise,
    ]);
    expect(firstAuthority).toEqual({ credentialEpoch: 1 });
    expect(mintStartedHosts).toEqual(["computer-first"]);

    await commitCredentialFixture(environment, 1, "rotate", rotatedCredentials);
    currentSignInToken = rotatedCredentials.token;
    releaseSecondAuthorityCapture.resolve(undefined);
    await secondMintStarted.promise;
    await expect(secondAuthorityCaptured.promise).resolves.toBeNull();

    const firstToken = {
      token: "first-host-token",
      expiresAtMs: 50_000,
    };
    const secondToken = {
      token: "second-host-token",
      expiresAtMs: 50_000,
    };
    firstMintAnswer.resolve({ kind: "ok", token: firstToken });
    secondMintAnswer.resolve({ kind: "ok", token: secondToken });

    const renewalOutcome = await renewal;
    expect(renewalOutcome).toEqual({
      kind: "renewed",
      delayed: [],
      supersededHosts: ["computer-second"],
    });
    expect(await filePersistence.load()).toEqual(
      new Map([[USER_A, new Map([["computer-first", firstToken]])]]),
    );
    expect(tokens.heldFor(USER_A)).toEqual(
      new Map([["computer-first", firstToken]]),
    );
  });

  it("retries a failed known-owner retirement on the next desktop identity event", async () => {
    const environment = "host-token-file-known-retirement-retry";
    const failedRetirement = deferred<void>();
    let currentUserId: string | null = USER_A;
    let failNextUpdate = false;
    const persistence = createHostTokenFilePersistence({
      environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
      beforeChange: async () => {
        if (!failNextUpdate) return;
        failNextUpdate = false;
        failedRetirement.resolve(undefined);
        throw new Error("known-owner retirement failed");
      },
      readCurrentUserId: async () => currentUserId,
    });
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    const userAToken = { token: "user-a-token", expiresAtMs: 10_000 };
    const userBToken = { token: "user-b-token", expiresAtMs: 20_000 };
    await tokens.adopt(
      USER_A,
      "computer-a",
      userAToken,
      tokens.era(USER_A),
      () => true,
    );

    let stopRetirement = (): void => undefined;
    const retiredA = new Promise<void>((resolve) => {
      stopRetirement = tokens.subscribe((change) => {
        if (change.userId === USER_A && change.replaced === null) {
          stopRetirement();
          resolve();
        }
      });
    });
    const signedIn = deferredSignedInWatch();
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);
    onTestFinished(() => {
      unsubscribe();
      stopRetirement();
    });

    signedIn.settleCurrent(USER_A);
    await signedIn.settled;
    await persistence.update((table) => table);

    currentUserId = "user-b";
    expect(
      await tokens.adopt(
        "user-b",
        "computer-b",
        userBToken,
        tokens.era("user-b"),
        () => true,
      ),
    ).toBe(true);
    failNextUpdate = true;
    signedIn.emit("user-b");
    await failedRetirement.promise;
    await persistence.update((table) => table);

    expect(await persistence.load()).toEqual(
      new Map([
        [USER_A, new Map([["computer-a", userAToken]])],
        ["user-b", new Map([["computer-b", userBToken]])],
      ]),
    );

    signedIn.emit("user-b");
    await retiredA;
    expect(await persistence.load()).toEqual(
      new Map([["user-b", new Map([["computer-b", userBToken]])]]),
    );
  }, 2_000);

  it("retires tokens from a sign-in that the watcher coalesced into a signed-out notification", async () => {
    const environment = "host-token-file-coalesced-sign-in";
    const startupRead = deferred<void>();
    const persistence = createHostTokenFilePersistence({
      environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
      readCurrentUserId: async () => {
        startupRead.resolve(undefined);
        return null;
      },
    });
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    const signedIn = deferredSignedInWatch();
    onTestFinished(forgetHostTokensOnSignOut(signedIn.watch, tokens));
    signedIn.settleCurrent(null);
    await startupRead.promise;
    await persistence.update((table) => table);

    const token = {
      token: "user-a-token",
      expiresAtMs: 10_000,
    };
    await persistence.update(
      () => new Map([[USER_A, new Map([["computer-a", token]])]]),
    );
    signedIn.emit(null);
    await vi.waitFor(
      async () => expect(await persistence.load()).toEqual(new Map()),
      { timeout: 800 },
    );
  }, 2_000);

  it("reconciles persisted token partitions from the authoritative startup identity without a watcher event", async () => {
    const environment = "host-token-file-startup-identity-reconciliation";
    const persistence = createHostTokenFilePersistence({
      environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
      readCurrentUserId: async () => "user-b",
    });
    const userAToken = { token: "user-a-token", expiresAtMs: 10_000 };
    const userBToken = { token: "user-b-token", expiresAtMs: 20_000 };
    await persistence.update(
      () =>
        new Map([
          [USER_A, new Map([["computer-a", userAToken]])],
          ["user-b", new Map([["computer-b", userBToken]])],
        ]),
    );
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    const { sweeps } = trackSignOutOperations(tokens);

    let stopRetirement = (): void => undefined;
    const retiredA = new Promise<void>((resolve) => {
      stopRetirement = tokens.subscribe((change) => {
        if (change.userId === USER_A && change.replaced === null) {
          stopRetirement();
          resolve();
        }
      });
    });
    const signedIn = deferredSignedInWatch();
    const unsubscribe = forgetHostTokensOnSignOut(signedIn.watch, tokens);
    onTestFinished(() => {
      unsubscribe();
      stopRetirement();
    });

    await tokens.whenLoaded();
    const replacementBToken = {
      token: "user-b-sibling-token",
      expiresAtMs: 30_000,
    };
    await persistence.update(
      () =>
        new Map([
          [USER_A, new Map([["computer-a", userAToken]])],
          ["user-b", new Map([["computer-b", replacementBToken]])],
        ]),
    );
    signedIn.settleCurrent("user-b");
    await signedIn.settled;
    const startupSweep = sweeps[0];
    if (startupSweep === undefined)
      throw new Error("startup identity sweep did not start");
    await startupSweep;
    await retiredA;

    expect(await persistence.load()).toEqual(
      new Map([["user-b", new Map([["computer-b", replacementBToken]])]]),
    );
    expect(tokens.heldFor("user-b")).toEqual(
      new Map([["computer-b", replacementBToken]]),
    );
  }, 2_000);
});
