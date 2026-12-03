import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { withCredentialsLock } from "@traycer/protocol/config/credentials-lock";
import {
  writeCredentialsFile,
  type StoredCredentials,
} from "@traycer/protocol/config/credentials";
import {
  type MutationKind,
  type WalTarget,
} from "@traycer/protocol/config/credentials-wal";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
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
import { commitFixtureCredentials } from "../../test-fixtures/commit-fixture-credentials";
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

function filePersistence(
  environment: string,
  scopeToCredentialSession: boolean,
) {
  return createHostTokenFilePersistence({
    environment,
    lockWaitMs: 1_000,
    lockPollIntervalMs: 25,
    scopeToCredentialSession,
  });
}

async function commitFixtureSignIn(environment: string, id: string) {
  return commitFixtureCredentials(environment, "signIn", {
    kind: "write",
    credentials: {
      token: `in-${id}`,
      refreshToken: "rt",
      savedAt: "2026-01-01T00:00:00.000Z",
      user: { id, email: "a@example.test", name: "A" },
    },
  });
}

describe("host-token file persistence", () => {
  it("stores only per-user, per-host tokens and ends with private atomic replacement", async () => {
    const environment = "host-token-file-records";
    const persistence = filePersistence(environment, false);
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
    await filePersistence(environment, false).update((table) => {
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
    const persistence = filePersistence("host-token-file-signout", false);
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
    const persistence = filePersistence(environment, false);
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
    const persistence = filePersistence(environment, false);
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
    const rawFile = filePersistence(environment, false);
    const a = await commitFixtureSignIn(environment, USER_A);
    const b = await commitFixtureSignIn(environment, "user-b");
    const forA = new Map([
      [
        "computer-a",
        { token: "row-a", expiresAtMs: 10_000, credentialEpoch: a.epoch },
      ],
    ]);
    const forB = new Map([
      [
        "computer-b",
        { token: "row-b", expiresAtMs: 20_000, credentialEpoch: b.epoch },
      ],
    ]);
    await rawFile.update(
      () =>
        new Map([
          [USER_A, forA],
          ["user-b", forB],
        ]),
    );
    const tokens = createHostTokenSource({
      persistence: filePersistence(environment, true),
      mint: async () => ({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    const signedIn = deferredSignedInWatch();
    const sweep = deferred<Promise<void>>();
    onTestFinished(
      forgetHostTokensOnSignOut(signedIn.watch, {
        ...tokens,
        forgetOtherUsers: (readCurrentUserId) => {
          const work = tokens.forgetOtherUsers(readCurrentUserId);
          sweep.resolve(work);
          return work;
        },
      }),
    );
    signedIn.emit(null);
    signedIn.rejectCurrent(new Error("identity read failed"));
    await sweep.promise;
    expect(await rawFile.load()).toEqual(new Map([["user-b", forB]]));
  });

  it("leaves the file untouched when the authoritative identity read rejects", async () => {
    const environment = "host-token-file-authoritative-read-rejected";
    const { epoch } = await commitFixtureSignIn(environment, "user-b");
    const table = new Map([
      [
        USER_A,
        new Map([["computer-a", { token: "row-a", expiresAtMs: 10_000 }]]),
      ],
      [
        "user-b",
        new Map([
          [
            "computer-b",
            { token: "row-b", expiresAtMs: 20_000, credentialEpoch: epoch },
          ],
        ]),
      ],
    ]);
    const rawFile = filePersistence(environment, false);
    await rawFile.update(() => table);
    const tokens = createHostTokenSource({
      persistence: filePersistence(environment, true),
      mint: async () => ({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    await tokens.whenLoaded();
    const sidecar = `${cliCredentialsPath(environment)}.meta.json`;
    const backup = `${sidecar}.fixture`;
    await rename(sidecar, backup);
    await mkdir(sidecar);
    await expect(tokens.forgetOtherUsers(() => null)).rejects.toMatchObject({
      code: "EISDIR",
    });
    expect(await rawFile.load()).toEqual(table);
  });

  it("retires local grants and pending mints when cleanup cannot read credentials, then reconciles a returned session", async () => {
    const environment = `host-token-file-unreadable-cleanup-${randomUUID()}`;
    const credentialsPath = cliCredentialsPath(environment);
    const originalBackup = `${credentialsPath}.original-fixture`;
    const returnedBackup = `${credentialsPath}.returned-fixture`;
    const originalCredentials: StoredCredentials = {
      token: "signin-before",
      refreshToken: "refresh-before",
      savedAt: "2026-01-01T00:00:00.000Z",
      user: { id: USER_A, email: "a@example.test", name: "A" },
    };
    const initial = await commitFixtureCredentials(environment, "signIn", {
      kind: "write",
      credentials: originalCredentials,
    });
    const rawFile = filePersistence(environment, false);
    const oldGrant = {
      token: "old-grant",
      expiresAtMs: 60_000,
      credentialEpoch: initial.epoch,
    };
    await rawFile.update(
      () => new Map([[USER_A, new Map([["computer", oldGrant]])]]),
    );

    const mintStarted = deferred<void>();
    const mintAnswer = deferred<HostTokenMintOutcome>();
    let bearer: string | null = originalCredentials.token;
    const tokens = createHostTokenSource({
      persistence: filePersistence(environment, true),
      mint: async () => {
        mintStarted.resolve(undefined);
        return mintAnswer.promise;
      },
      signIn: (userId) => (userId === USER_A ? bearer : null),
      now: () => 0,
    });
    await tokens.whenLoaded();
    expect(tokens.current(USER_A, "computer")).toEqual({
      token: oldGrant.token,
      expiresAtMs: oldGrant.expiresAtMs,
    });
    const pendingMint = tokens.obtain(USER_A, "computer", true, {
      signal: null,
      owner: null,
    });
    let movedCredentialsPath: string | null = null;
    const makeUnreadable = async (backup: string): Promise<void> => {
      await rename(credentialsPath, backup);
      movedCredentialsPath = backup;
      await mkdir(credentialsPath);
    };
    const restoreCredentials = async (backup: string): Promise<void> => {
      await rm(credentialsPath, { recursive: true, force: true });
      await rename(backup, credentialsPath);
      movedCredentialsPath = null;
    };

    try {
      await mintStarted.promise;
      await makeUnreadable(originalBackup);

      const unreadableCleanup = tokens.forgetUser(USER_A);
      expect(tokens.current(USER_A, "computer")).toBeNull();
      expect(tokens.heldFor(USER_A)).toEqual(new Map());
      await expect(unreadableCleanup).resolves.toBeUndefined();
      expect(await rawFile.load()).toEqual(
        new Map([[USER_A, new Map([["computer", oldGrant]])]]),
      );

      await restoreCredentials(originalBackup);

      const signedOut = await commitFixtureCredentials(environment, "signOut", {
        kind: "delete",
      });
      expect(signedOut.epoch).toBeGreaterThan(initial.epoch);
      expect(await rawFile.load()).toEqual(
        new Map([[USER_A, new Map([["computer", oldGrant]])]]),
      );
      const signedOutRead = createHostTokenSource({
        persistence: filePersistence(environment, true),
        mint: async () => ({ kind: "no-sign-in" }),
        signIn: null,
        now: () => 0,
      });
      await signedOutRead.whenLoaded();
      expect(signedOutRead.heldFor(USER_A)).toEqual(new Map());
      bearer = null;
      mintAnswer.resolve({
        kind: "ok",
        token: { token: "late-old-grant", expiresAtMs: 60_000 },
      });
      await expect(pendingMint).resolves.toEqual({ kind: "superseded" });
      await expect(
        tokens.obtain(USER_A, "computer", false, {
          signal: null,
          owner: null,
        }),
      ).resolves.toEqual({ kind: "no-sign-in" });
      expect(tokens.current(USER_A, "computer")).toBeNull();

      const returnedCredentials = {
        ...originalCredentials,
        token: "signin-returned",
        refreshToken: "refresh-returned",
        savedAt: "2026-01-02T00:00:00.000Z",
      };
      const returned = await commitFixtureCredentials(environment, "signIn", {
        kind: "write",
        credentials: returnedCredentials,
      });
      expect(returned.epoch).toBeGreaterThan(signedOut.epoch);
      const returnedGrant = {
        token: "returned-grant",
        expiresAtMs: 60_000,
        credentialEpoch: returned.epoch,
      };
      await rawFile.update(
        () => new Map([[USER_A, new Map([["computer", returnedGrant]])]]),
      );
      bearer = returnedCredentials.token;

      await expect(
        tokens.obtain(USER_A, "computer", false, {
          signal: null,
          owner: null,
        }),
      ).resolves.toEqual({
        kind: "ok",
        token: {
          token: returnedGrant.token,
          expiresAtMs: returnedGrant.expiresAtMs,
        },
      });
      expect(tokens.heldFor(USER_A)).toEqual(
        new Map([
          [
            "computer",
            {
              token: returnedGrant.token,
              expiresAtMs: returnedGrant.expiresAtMs,
            },
          ],
        ]),
      );
      expect(await rawFile.load()).toEqual(
        new Map([[USER_A, new Map([["computer", returnedGrant]])]]),
      );

      await makeUnreadable(returnedBackup);
      const returnedCleanup = tokens.forgetUser(USER_A);
      expect(tokens.current(USER_A, "computer")).toBeNull();
      expect(tokens.heldFor(USER_A)).toEqual(new Map());
      await expect(returnedCleanup).resolves.toBeUndefined();
      expect(await rawFile.load()).toEqual(
        new Map([[USER_A, new Map([["computer", returnedGrant]])]]),
      );
      await restoreCredentials(returnedBackup);

      await expect(
        tokens.obtain(USER_A, "computer", false, {
          signal: null,
          owner: null,
        }),
      ).resolves.toEqual({
        kind: "ok",
        token: {
          token: returnedGrant.token,
          expiresAtMs: returnedGrant.expiresAtMs,
        },
      });
      expect(await rawFile.load()).toEqual(
        new Map([[USER_A, new Map([["computer", returnedGrant]])]]),
      );
    } finally {
      mintAnswer.resolve({
        kind: "ok",
        token: { token: "late-old-grant", expiresAtMs: 60_000 },
      });
      await pendingMint.catch(() => undefined);
      if (movedCredentialsPath !== null) {
        await rm(credentialsPath, { recursive: true, force: true });
        await rename(movedCredentialsPath, credentialsPath);
      }
    }
  });

  it("keeps the returned credential epoch's grants after a stale startup read retires the same account", async () => {
    const environment = `host-token-file-returned-epoch-${randomUUID()}`;
    const commitCredentials = (op: MutationKind, target: WalTarget) =>
      commitFixtureCredentials(environment, op, target);
    const oldCredentials: StoredCredentials = {
      token: "signin-a-before",
      refreshToken: "refresh-a-before",
      savedAt: "2026-01-01T00:00:00.000Z",
      user: { id: USER_A, email: "a@example.test", name: "A" },
    };
    const returnedCredentials: StoredCredentials = {
      token: "signin-a-returned",
      refreshToken: "refresh-a-returned",
      savedAt: "2026-01-02T00:00:00.000Z",
      user: { id: USER_A, email: "a@example.test", name: "A" },
    };
    const firstSignIn = await commitCredentials("signIn", {
      kind: "write",
      credentials: oldCredentials,
    });
    expect(firstSignIn.epoch).toBe(1);

    const now = Date.now();
    const oldGrants = new Map([
      ["computer-a", { token: "old-a", expiresAtMs: now + 60_000 }],
      ["computer-b", { token: "old-b", expiresAtMs: now + 60_000 }],
    ]);
    const scopedPersistence = () =>
      createHostTokenFilePersistence({
        environment,
        lockWaitMs: 1_000,
        lockPollIntervalMs: 25,
        scopeToCredentialSession: true,
      });
    let verified = oldCredentials.token;
    const previousSource = createHostTokenSource({
      persistence: scopedPersistence(),
      mint: (hostId) => {
        const token = oldGrants.get(hostId);
        if (token === undefined)
          throw new Error(`unexpected previous mint for ${hostId}`);
        return Promise.resolve({ kind: "ok", token });
      },
      signIn: (userId) => (userId === USER_A ? verified : null),
      now: () => now,
    });
    await previousSource.whenLoaded();
    await expect(
      previousSource.obtain(USER_A, "computer-a", false, {
        signal: null,
        owner: null,
      }),
    ).resolves.toEqual({
      kind: "ok",
      token: oldGrants.get("computer-a"),
    });
    await expect(
      previousSource.obtain(USER_A, "computer-b", false, {
        signal: null,
        owner: null,
      }),
    ).resolves.toEqual({
      kind: "ok",
      token: oldGrants.get("computer-b"),
    });

    const signOut = await commitCredentials("signOut", { kind: "delete" });
    expect(signOut.epoch).toBeGreaterThan(firstSignIn.epoch);
    const returnedSignIn = await commitCredentials("signIn", {
      kind: "write",
      credentials: returnedCredentials,
    });
    expect(returnedSignIn.epoch).toBe(signOut.epoch + 1);
    verified = returnedCredentials.token;

    const returnedGrants = new Map([
      ["computer-a", { token: "returned-a", expiresAtMs: now + 60_000 }],
    ]);
    const returningSource = createHostTokenSource({
      persistence: scopedPersistence(),
      mint: (hostId) => {
        const token = returnedGrants.get(hostId);
        if (token === undefined)
          throw new Error(`unexpected returned mint for ${hostId}`);
        return Promise.resolve({ kind: "ok", token });
      },
      signIn: (userId) =>
        userId === USER_A ? returnedCredentials.token : null,
      now: () => now,
    });
    await returningSource.whenLoaded();
    expect(returningSource.heldFor(USER_A)).toEqual(new Map());
    await expect(
      returningSource.obtain(USER_A, "computer-a", false, {
        signal: null,
        owner: null,
      }),
    ).resolves.toEqual({
      kind: "ok",
      token: returnedGrants.get("computer-a"),
    });

    const watch = deferredSignedInWatch();
    const retirement = deferred<Promise<void>>();
    const sweeps = [
      deferred<Promise<void>>(),
      deferred<Promise<void>>(),
      deferred<Promise<void>>(),
    ] as const;
    let sweepCount = 0;
    onTestFinished(
      forgetHostTokensOnSignOut(watch.watch, {
        ...previousSource,
        forgetUser: (userId) => {
          const operation = previousSource.forgetUser(userId);
          retirement.resolve(operation);
          return operation;
        },
        forgetOtherUsers: (readCurrentUserId) => {
          const operation = previousSource.forgetOtherUsers(readCurrentUserId);
          sweeps[sweepCount]?.resolve(operation);
          sweepCount += 1;
          return operation;
        },
      }),
    );
    watch.emit(null);
    await sweeps[0].promise;
    watch.emit(USER_A);
    await sweeps[1].promise;
    expect(previousSource.heldFor(USER_A)).toEqual(returnedGrants);
    watch.settleCurrent(USER_A);
    await retirement.promise;
    await sweeps[2].promise;
    expect(previousSource.heldFor(USER_A)).toEqual(returnedGrants);

    const coldSource = createHostTokenSource({
      persistence: scopedPersistence(),
      mint: () => Promise.reject(new Error("a cold read must not mint")),
      signIn: (userId) =>
        userId === USER_A ? returnedCredentials.token : null,
      now: () => now,
    });
    await coldSource.whenLoaded();
    expect(coldSource.heldFor(USER_A)).toEqual(returnedGrants);
  });

  it("keeps mint requests separate when the same bearer signs in again", async () => {
    const environment = "host-token-file-same-bearer-return";
    await commitFixtureSignIn(environment, USER_A);
    const beforeReturn = deferred<HostTokenMintOutcome>();
    const previousSent = deferred<void>();
    const previousGrant = { token: "old-row", expiresAtMs: 10_000 };
    const returnedGrant = { token: "new-row", expiresAtMs: 20_000 };
    const persistence = filePersistence(environment, true);
    let first = true;
    const tokens = createHostTokenSource({
      persistence,
      mint: async () => {
        if (!first) return { kind: "ok", token: returnedGrant };
        first = false;
        previousSent.resolve(undefined);
        return beforeReturn.promise;
      },
      signIn: (id) => (id === USER_A ? `in-${USER_A}` : null),
      now: () => 0,
    });
    const ask = { signal: null, owner: null };
    const previous = tokens.obtain(USER_A, "computer", false, ask);
    onTestFinished(() =>
      beforeReturn.resolve({ kind: "ok", token: previousGrant }),
    );
    await previousSent.promise;
    await commitFixtureCredentials(environment, "signOut", { kind: "delete" });
    const returned = await commitFixtureSignIn(environment, USER_A);

    await expect(
      tokens.obtain(USER_A, "computer", false, ask),
    ).resolves.toEqual({ kind: "ok", token: returnedGrant });
    beforeReturn.resolve({ kind: "ok", token: previousGrant });
    await expect(previous).resolves.toEqual({ kind: "superseded" });
    expect(await persistence.load()).toEqual(
      new Map([
        [
          USER_A,
          new Map([
            [
              "computer",
              {
                ...returnedGrant,
                credentialEpoch: returned.epoch,
              },
            ],
          ]),
        ],
      ]),
    );
  });

  it("uses a fresh mint without caching it on disk when a credential replacement was unrecorded", async () => {
    const environment = "host-token-file-unrecorded-replacement";
    const initial: StoredCredentials = {
      token: "old-a",
      refreshToken: "rt-a",
      savedAt: "2026-01-01T00:00:00.000Z",
      user: { id: USER_A, email: "a@example.test", name: "A" },
    };
    const committed = await commitFixtureCredentials(environment, "signIn", {
      kind: "write",
      credentials: initial,
    });
    let bearer = initial.token;
    const oldGrant = { token: "row-a", expiresAtMs: 10_000 };
    const freshGrant = { token: "new-a", expiresAtMs: 10_000 };
    const mints: string[] = [];
    const source = createHostTokenSource({
      persistence: createHostTokenFilePersistence({
        environment,
        lockWaitMs: 1_000,
        lockPollIntervalMs: 25,
        scopeToCredentialSession: true,
      }),
      mint: async (_hostId, signIn) => {
        mints.push(signIn);
        return {
          kind: "ok",
          token: signIn === initial.token ? oldGrant : freshGrant,
        };
      },
      signIn: (id) => (id === USER_A ? bearer : null),
      now: () => 0,
    });
    const ask = { signal: null, owner: null };
    await expect(
      source.obtain(USER_A, "computer", false, ask),
    ).resolves.toEqual({
      kind: "ok",
      token: oldGrant,
    });
    bearer = "return-a";
    await writeCredentialsFile(
      cliCredentialsPath(environment),
      { ...initial, token: bearer },
      committed.mtimeFloorMs,
    );

    await expect(
      source.obtain(USER_A, "computer", false, ask),
    ).resolves.toEqual({
      kind: "ok",
      token: freshGrant,
    });
    expect(source.current(USER_A, "computer")).toEqual(freshGrant);
    await expect(
      source.obtain(USER_A, "computer", false, ask),
    ).resolves.toEqual({ kind: "ok", token: freshGrant });
    expect(mints).toEqual([initial.token, bearer]);
    expect(await filePersistence(environment, false).load()).toEqual(new Map());

    const rotation = await commitFixtureCredentials(environment, "rotate", {
      kind: "write",
      credentials: { ...initial, token: "rotated-a" },
    });
    expect(rotation.epoch).toBeGreaterThan(committed.epoch);
    expect(await filePersistence(environment, true).load()).toEqual(new Map());
  });

  it.each(["directory", "malformed"])(
    "keeps a live mint with a %s credentials path, then prunes deferred rows on a proven write",
    async (fault) => {
      const environment = `host-token-file-unreadable-capture-${randomUUID()}`;
      const credentialsPath = cliCredentialsPath(environment);
      const backup = `${credentialsPath}.fixture`;
      const initialCredentials: StoredCredentials = {
        token: "sign-in-a",
        refreshToken: "refresh-a",
        savedAt: "2026-01-01T00:00:00.000Z",
        user: { id: USER_A, email: "a@example.test", name: "A" },
      };
      const initial = await commitFixtureCredentials(environment, "signIn", {
        kind: "write",
        credentials: initialCredentials,
      });
      const rawFile = filePersistence(environment, false);
      const oldGrant = {
        token: "old-row",
        expiresAtMs: 30_000,
        credentialEpoch: initial.epoch,
      };
      await rawFile.update(
        () => new Map([[USER_A, new Map([["computer-a", oldGrant]])]]),
      );

      const freshGrant = { token: "fresh-a", expiresAtMs: 30_000 };
      const mints: string[] = [];
      const tokens = createHostTokenSource({
        persistence: filePersistence(environment, true),
        mint: async (_hostId, signIn) => {
          mints.push(signIn);
          return { kind: "ok", token: freshGrant };
        },
        signIn: (userId) =>
          userId === USER_A ? initialCredentials.token : null,
        now: () => 0,
      });
      await tokens.whenLoaded();
      expect(tokens.current(USER_A, "computer-a")).toEqual({
        token: oldGrant.token,
        expiresAtMs: oldGrant.expiresAtMs,
      });
      let credentialsMoved = false;

      try {
        await rename(credentialsPath, backup);
        credentialsMoved = true;
        if (fault === "directory") await mkdir(credentialsPath);
        else await writeFile(credentialsPath, "{");

        await expect(
          tokens.obtain(USER_A, "computer-a", false, {
            signal: null,
            owner: null,
          }),
        ).resolves.toEqual({ kind: "ok", token: freshGrant });
        expect(mints).toEqual([initialCredentials.token]);
        expect(tokens.current(USER_A, "computer-a")).toEqual(freshGrant);
        expect(await rawFile.load()).toEqual(
          new Map([[USER_A, new Map([["computer-a", oldGrant]])]]),
        );

        await rm(credentialsPath, { recursive: true, force: true });
        await rename(backup, credentialsPath);
        credentialsMoved = false;

        const returnedCredentials: StoredCredentials = {
          token: "sign-in-b",
          refreshToken: "refresh-b",
          savedAt: "2026-01-02T00:00:00.000Z",
          user: { id: "user-b", email: "b@example.test", name: "B" },
        };
        const returned = await commitFixtureCredentials(environment, "signIn", {
          kind: "write",
          credentials: returnedCredentials,
        });
        expect(returned.epoch).toBeGreaterThan(initial.epoch);
        const bGrant = { token: "fresh-b", expiresAtMs: 30_000 };
        const bTokens = createHostTokenSource({
          persistence: filePersistence(environment, true),
          mint: async () => ({ kind: "ok", token: bGrant }),
          signIn: (userId) =>
            userId === returnedCredentials.user.id
              ? returnedCredentials.token
              : null,
          now: () => 0,
        });
        await bTokens.whenLoaded();
        await expect(
          bTokens.obtain("user-b", "computer-b", false, {
            signal: null,
            owner: null,
          }),
        ).resolves.toEqual({ kind: "ok", token: bGrant });
        expect(await rawFile.load()).toEqual(
          new Map([
            [
              "user-b",
              new Map([
                ["computer-b", { ...bGrant, credentialEpoch: returned.epoch }],
              ]),
            ],
          ]),
        );
      } finally {
        if (credentialsMoved) {
          await rm(credentialsPath, { recursive: true, force: true });
          await rename(backup, credentialsPath);
        }
      }
    },
  );

  it("does not make an old grant current when a managed rotation follows an unobserved credential replacement", async () => {
    const environment = `host-token-file-unobserved-rotate-${randomUUID()}`;
    const initial: StoredCredentials = {
      token: "signin-before",
      refreshToken: "refresh-before",
      savedAt: "2026-01-01T00:00:00.000Z",
      user: { id: USER_A, email: "a@example.test", name: "A" },
    };
    const signedIn = await commitFixtureCredentials(environment, "signIn", {
      kind: "write",
      credentials: initial,
    });
    const disk = filePersistence(environment, false);
    const oldGrant = {
      token: "old-grant",
      expiresAtMs: 30_000,
      credentialEpoch: signedIn.epoch,
    };
    await disk.update(
      () => new Map([[USER_A, new Map([["computer", oldGrant]])]]),
    );

    let bearer = initial.token;
    const freshGrant = { token: "fresh-grant", expiresAtMs: 30_000 };
    const mints: string[] = [];
    const tokens = createHostTokenSource({
      persistence: filePersistence(environment, true),
      mint: async (_hostId, signIn) => {
        mints.push(signIn);
        return { kind: "ok", token: freshGrant };
      },
      signIn: (userId) => (userId === USER_A ? bearer : null),
      now: () => 0,
    });
    await tokens.whenLoaded();
    expect(tokens.current(USER_A, "computer")).toEqual({
      token: oldGrant.token,
      expiresAtMs: oldGrant.expiresAtMs,
    });

    const siblingCredentials = { ...initial, token: "sibling-signin" };
    await writeCredentialsFile(
      cliCredentialsPath(environment),
      siblingCredentials,
      signedIn.mtimeFloorMs,
    );
    // The managed rotation sees the sibling's write before this source next
    // captures a host-token grant.
    const rotatedCredentials = {
      ...siblingCredentials,
      token: "managed-signin",
    };
    const rotated = await commitFixtureCredentials(environment, "rotate", {
      kind: "write",
      credentials: rotatedCredentials,
    });
    expect(rotated.epoch).toBeGreaterThan(signedIn.epoch);
    bearer = rotatedCredentials.token;

    await expect(
      tokens.obtain(USER_A, "computer", false, {
        signal: null,
        owner: null,
      }),
    ).resolves.toEqual({ kind: "ok", token: freshGrant });
    expect(mints).toEqual([rotatedCredentials.token]);
    expect(tokens.current(USER_A, "computer")).toEqual(freshGrant);
    expect(await disk.load()).toEqual(
      new Map([
        [
          USER_A,
          new Map([
            ["computer", { ...freshGrant, credentialEpoch: rotated.epoch }],
          ]),
        ],
      ]),
    );
  });

  it("retries a failed known-owner retirement on the next desktop identity event", async () => {
    const environment = "host-token-file-known-retirement-retry";
    const rawFile = filePersistence(environment, false);
    const a = await commitFixtureSignIn(environment, USER_A);
    const forA = new Map([
      [
        "computer-a",
        { token: "row-a", expiresAtMs: 10_000, credentialEpoch: a.epoch },
      ],
    ]);
    await rawFile.update(() => new Map([[USER_A, forA]]));
    const tokens = createHostTokenSource({
      persistence: filePersistence(environment, true),
      mint: async () => ({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    const watch = deferredSignedInWatch();
    const startup = deferred<Promise<void>>();
    const retirement = deferred<Promise<void>>();
    const failedSweep = deferred<Promise<void>>();
    const retriedSweep = deferred<Promise<void>>();
    const sweeps = [startup, failedSweep, retriedSweep];
    let count = 0;
    onTestFinished(
      forgetHostTokensOnSignOut(watch.watch, {
        ...tokens,
        forgetUser: (id) => {
          const work = tokens.forgetUser(id);
          retirement.resolve(
            work.then(
              () => undefined,
              () => undefined,
            ),
          );
          return work;
        },
        forgetOtherUsers: (readCurrentUserId) => {
          const work = tokens.forgetOtherUsers(readCurrentUserId);
          sweeps[count]?.resolve(
            work.then(
              () => undefined,
              () => undefined,
            ),
          );
          count += 1;
          return work;
        },
      }),
    );
    watch.settleCurrent(USER_A);
    await startup.promise;

    const b = await commitFixtureSignIn(environment, "user-b");
    const forB = new Map([
      [
        "computer-b",
        { token: "row-b", expiresAtMs: 20_000, credentialEpoch: b.epoch },
      ],
    ]);
    const table = new Map([
      [USER_A, forA],
      ["user-b", forB],
    ]);
    await rawFile.update(() => table);
    const sidecar = `${cliCredentialsPath(environment)}.meta.json`;
    const backup = `${sidecar}.fixture`;
    const unreadable = `${sidecar}.directory`;
    await rename(sidecar, backup);
    await mkdir(sidecar);
    watch.emit("user-b");
    await retirement.promise;
    await failedSweep.promise;
    expect(await rawFile.load()).toEqual(table);

    await rename(sidecar, unreadable);
    await rename(backup, sidecar);
    watch.emit("user-b");
    await retriedSweep.promise;
    expect(await rawFile.load()).toEqual(new Map([["user-b", forB]]));
  });

  it("retires tokens from a sign-in that the watcher coalesced into a signed-out notification", async () => {
    const environment = "host-token-file-coalesced-sign-in";
    const tokens = createHostTokenSource({
      persistence: filePersistence(environment, true),
      mint: async () => ({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    const watch = deferredSignedInWatch();
    const startup = deferred<Promise<void>>();
    const signedOut = deferred<Promise<void>>();
    let started = false;
    onTestFinished(
      forgetHostTokensOnSignOut(watch.watch, {
        ...tokens,
        forgetOtherUsers: (readCurrentUserId) => {
          const work = tokens.forgetOtherUsers(readCurrentUserId);
          (started ? signedOut : startup).resolve(work);
          started = true;
          return work;
        },
      }),
    );
    watch.settleCurrent(null);
    await startup.promise;

    const { epoch } = await commitFixtureSignIn(environment, USER_A);
    const rawFile = filePersistence(environment, false);
    const token = {
      token: "row-a",
      expiresAtMs: 10_000,
      credentialEpoch: epoch,
    };
    await rawFile.update(
      () => new Map([[USER_A, new Map([["computer-a", token]])]]),
    );
    await commitFixtureCredentials(environment, "signOut", { kind: "delete" });
    watch.emit(null);
    await signedOut.promise;
    expect(await rawFile.load()).toEqual(new Map());
  });

  it("reconciles persisted token partitions from the authoritative startup identity without a watcher event", async () => {
    const environment = "host-token-file-startup-identity-reconciliation";
    const { epoch } = await commitFixtureSignIn(environment, "user-b");
    const rawFile = filePersistence(environment, false);
    const a = new Map([
      ["computer-a", { token: "row-a", expiresAtMs: 10_000 }],
    ]);
    const oldB = {
      token: "row-b",
      expiresAtMs: 20_000,
      credentialEpoch: epoch,
    };
    await rawFile.update(
      () =>
        new Map([
          [USER_A, a],
          ["user-b", new Map([["computer-b", oldB]])],
        ]),
    );
    const tokens = createHostTokenSource({
      persistence: filePersistence(environment, true),
      mint: async () => ({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    await tokens.whenLoaded();
    const newB = { token: "new-b", expiresAtMs: 30_000 };
    const forB = new Map([["computer-b", { ...newB, credentialEpoch: epoch }]]);
    await rawFile.update(
      () =>
        new Map([
          [USER_A, a],
          ["user-b", forB],
        ]),
    );

    const watch = deferredSignedInWatch();
    const sweep = deferred<Promise<void>>();
    onTestFinished(
      forgetHostTokensOnSignOut(watch.watch, {
        ...tokens,
        forgetOtherUsers: (readCurrentUserId) => {
          const work = tokens.forgetOtherUsers(readCurrentUserId);
          sweep.resolve(work);
          return work;
        },
      }),
    );
    watch.settleCurrent("user-b");
    await sweep.promise;
    expect(await rawFile.load()).toEqual(new Map([["user-b", forB]]));
    expect(tokens.heldFor("user-b")).toEqual(new Map([["computer-b", newB]]));
  });
});
