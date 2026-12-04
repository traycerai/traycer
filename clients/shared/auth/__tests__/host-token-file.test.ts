import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import {
  acquireCredentialsLock,
  withCredentialsLock,
} from "@traycer/protocol/config/credentials-lock";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenPersistence,
  type HostTokenMintOutcome,
} from "../host-token-source";
import { unsignedJwt } from "../../test-fixtures/unsigned-jwt";
import type { HostTokenChange, HostTokenTable } from "../host-token-store";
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

function filePersistence(environment: string) {
  return createHostTokenFilePersistence({
    environment,
    lockWaitMs: 1_000,
    lockPollIntervalMs: 25,
  });
}

describe("host-token file persistence", () => {
  it("abandons a signal-aware update waiting behind a live credentials lock", async () => {
    const environment = "host-token-file-abort-waiting-update";
    const lockPath = `${cliCredentialsPath(environment)}.lock`;
    const holderResult = await acquireCredentialsLock({
      lockPath,
      reason: "synthetic-holder",
      waitMs: 0,
      pollIntervalMs: 25,
      signal: null,
    });
    if (!holderResult.acquired)
      throw new Error("failed to acquire synthetic credentials lock");

    const persistence = filePersistence(environment);
    const updateWithSignal = persistence.updateWithSignal;
    if (updateWithSignal === undefined)
      throw new Error("host-token file persistence is not signal-aware");
    const controller = new AbortController();
    const pollTimer = vi.spyOn(globalThis, "setTimeout");
    let changeCalled = false;
    try {
      const pending = updateWithSignal((table) => {
        changeCalled = true;
        return table;
      }, controller.signal);

      await vi.waitFor(
        () =>
          expect(pollTimer.mock.calls.some((call) => call[1] === 25)).toBe(
            true,
          ),
        { timeout: 2_000 },
      );
      expect(existsSync(lockPath)).toBe(true);
      controller.abort();

      await expect(pending).rejects.toThrow(
        "The credentials lock stayed busy; nothing was saved",
      );
      expect(existsSync(lockPath)).toBe(true);
      expect(changeCalled).toBe(false);
    } finally {
      pollTimer.mockRestore();
      await holderResult.handle.release();
    }
  }, 3_000);

  it("aborts an asker's minted-token write while it waits behind the credentials lock", async () => {
    const environment = "host-token-file-abort-ask-write";
    const lockPath = `${cliCredentialsPath(environment)}.lock`;
    const holderResult = await acquireCredentialsLock({
      lockPath,
      reason: "synthetic-holder",
      waitMs: 0,
      pollIntervalMs: 25,
      signal: null,
    });
    if (!holderResult.acquired)
      throw new Error("failed to acquire synthetic credentials lock");

    const tokens = createHostTokenSource({
      persistence: filePersistence(environment),
      mint: async () => ({
        kind: "ok",
        token: { token: "synthetic-ask-token", expiresAtMs: 10_000 },
      }),
      signIn: () => "synthetic-sign-in",
      now: () => 0,
    });
    const controller = new AbortController();
    const pollTimer = vi.spyOn(globalThis, "setTimeout");
    try {
      const pending = tokens.obtain(USER_A, "computer-a", true, {
        signal: controller.signal,
        owner: null,
      });

      await vi.waitFor(
        () =>
          expect(pollTimer.mock.calls.some((call) => call[1] === 25)).toBe(
            true,
          ),
        { timeout: 2_000 },
      );
      expect(existsSync(lockPath)).toBe(true);
      controller.abort();

      await expect(pending).rejects.toThrow(
        "The credentials lock stayed busy; nothing was saved",
      );
      expect(existsSync(lockPath)).toBe(true);
      expect(tokens.current(USER_A, "computer-a")).toBeNull();
    } finally {
      pollTimer.mockRestore();
      await holderResult.handle.release();
    }
  }, 3_000);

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

  it("announces only the signed-in person's token read during the sweep", async () => {
    const environment = "host-token-file-forget-other-users-announces-held";
    const persistence = createHostTokenFilePersistence({
      environment,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 25,
      readCurrentUserId: async () => USER_A,
    });
    const otherProcess = filePersistence(environment);
    await persistence.update(() => new Map());
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => 0,
    });
    const heldToken = { token: "held-a", expiresAtMs: 10_000 };
    const laterToken = { token: "external-a", expiresAtMs: 20_000 };
    const otherPersonToken = { token: "external-b", expiresAtMs: 30_000 };
    await tokens.adopt(
      USER_A,
      "computer-a",
      heldToken,
      tokens.era(USER_A),
      () => true,
    );
    const changes: HostTokenChange[] = [];
    tokens.subscribe((change) => changes.push(change));

    await otherProcess.update((table) => {
      const next = new Map(table);
      next.set(USER_A, new Map([["computer-a", laterToken]]));
      next.set("user-b", new Map([["computer-b", otherPersonToken]]));
      return next;
    });
    const forgetOtherUsers = tokens.forgetOtherUsers;
    if (forgetOtherUsers === undefined)
      throw new Error("the host-token source supports user sweeps");
    await forgetOtherUsers(() => USER_A);

    expect(changes).toEqual([
      { userId: USER_A, hostId: "computer-a", replaced: heldToken.token },
    ]);
    expect(tokens.current(USER_A, "computer-a")).toEqual(laterToken);
  });

  it("persists a later-issued recovery token with a higher access revision and a shorter lifetime", async () => {
    const hostId = "computer-a";
    const persistence = filePersistence("host-token-file-access-recovery");
    const claims = { tokenVersion: 1, sharingGeneration: 2 };
    const held = {
      token: unsignedJwt({
        ...claims,
        iat: 1_000,
        exp: 4_600,
        team: { accessRevision: 4 },
      }),
      expiresAtMs: 4_600_000,
    };
    const revised = {
      token: unsignedJwt({
        ...claims,
        iat: 1_001,
        exp: 1_600,
        team: { accessRevision: 5 },
      }),
      expiresAtMs: 1_600_000,
    };
    await persistence.update(
      () => new Map([[USER_A, new Map([[hostId, held]])]]),
    );
    const source = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "ok", token: revised }),
      signIn: () => "sign-in",
      now: () => 1_001_000,
    });

    const recovered = await source.obtain(USER_A, hostId, true, {
      signal: null,
      owner: null,
    });

    expect(recovered).toEqual({ kind: "ok", token: revised });
    expect(source.current(USER_A, hostId)).toEqual(revised);
    expect((await persistence.load()).get(USER_A)?.get(hostId)).toEqual(
      revised,
    );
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

  it("keeps a returning account's tokens when its sign-out notification arrives late", async () => {
    const persistence = createHostTokenFilePersistence({
      environment: "host-token-file-returning-owner",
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
    await persistence.update((table) => table);

    // Another process has already signed A back in and saved a fresh token.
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
    await persistence.update(() => newTable);
    const priorEra = tokens.era(USER_A);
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
    signedIn.emit(null);
    expect(tokens.era(USER_A)).toBe(priorEra + 1);
    await retiredA;
    expect(await persistence.update((table) => table)).toEqual(newTable);
    expect(tokens.heldFor(USER_A)).toEqual(
      new Map([["computer-a", freshToken]]),
    );
  }, 2_000);

  it("keeps a returning account's tokens when the sweep takes the lock before the late sign-out's retirement", async () => {
    const file = createHostTokenFilePersistence({
      environment: "host-token-file-returning-owner-sweep-first",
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
    // The first update after the emit is the late sign-out's retirement; it is
    // held until the sweep's own update has finished.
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
    await persistence.update((table) => table);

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
    await persistence.update(() => newTable);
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
    await retiredA;

    expect(finishedUpdates).toEqual(["sweep", "retirement"]);
    expect(await persistence.update((table) => table)).toEqual(newTable);
    expect(tokens.heldFor(USER_A)).toEqual(
      new Map([["computer-a", freshToken]]),
    );
  }, 2_000);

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

    signedIn.settleCurrent("user-b");
    await retiredA;

    expect(await persistence.load()).toEqual(
      new Map([["user-b", new Map([["computer-b", userBToken]])]]),
    );
  }, 2_000);
});
