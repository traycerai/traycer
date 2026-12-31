import { existsSync } from "node:fs";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import {
  acquireCredentialsLock,
  withCredentialsLock,
} from "@traycer/protocol/config/credentials-lock";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenPersistence,
  type HostTokenMintOutcome,
} from "../host-token-source";
import { unsignedJwt } from "../../test-fixtures/unsigned-jwt";
import {
  hostTokenSessionKey,
  type HostTokenChange,
  type HostTokenTable,
} from "../host-token-store";
import {
  createHostTokenFilePersistence,
  hostTokensPath,
} from "../host-token-file";
import { hostTokenBearer, trackHostTokenMints } from "../host-token-lease";
import {
  forgetHostTokensOnSignOut,
  type SignedInWatch,
} from "../host-token-sign-out";
import { createReleasedHostMemory } from "../../host-transport/released-sign-on";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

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

function familyBearer(familyId: string | null): string {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString(
    "base64url",
  );
  const claims = familyId === null ? {} : { familyId };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${header}.${payload}.`;
}

async function writeSessionCredentials(
  environment: string,
  token: string,
): Promise<void> {
  await writeCredentialsFile(
    cliCredentialsPath(environment),
    {
      token,
      refreshToken: "rt",
      savedAt: new Date().toISOString(),
      user: { id: USER_A, email: "a@example.test", name: "A" },
    },
    0,
  );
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
    const bearer = familyBearer("ask-write-family");
    await writeSessionCredentials(environment, bearer);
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
      signIn: () => bearer,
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

      await expect(pending).resolves.toEqual({
        kind: "ok",
        token: { token: "synthetic-ask-token", expiresAtMs: 10_000 },
      });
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
        hostTokenSessionKey(USER_A, "family-a"),
        new Map([
          ["computer-a", { token: "host-token-a1", expiresAtMs: 10_000 }],
        ]),
      );
      users.set(
        hostTokenSessionKey("user-b", "family-b"),
        new Map([
          ["computer-a", { token: "host-token-b", expiresAtMs: 20_000 }],
        ]),
      );
      return users;
    });
    const firstStat = await stat(path);
    const second = new Map(first);
    second.set(
      hostTokenSessionKey(USER_A, "family-a"),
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
      version: 2,
      sessions: {
        [hostTokenSessionKey(USER_A, "family-a")]: {
          "computer-a": { token: "host-token-a2", expiresAt: 30_000 },
        },
        [hostTokenSessionKey("user-b", "family-b")]: {
          "computer-a": { token: "host-token-b", expiresAt: 20_000 },
        },
      },
    });
    expect(
      (await readdir(dirname(path))).filter((entry) => entry.endsWith(".tmp")),
    ).toEqual([]);
  });

  it("announces sibling writes only from the current sign-in's partition", async () => {
    const environment = "host-token-file-family-announces-held";
    const persistence = filePersistence(environment);
    const family = "family-a";
    const signIn = familyBearer(family);
    await writeSessionCredentials(environment, signIn);
    const tokens = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: () => signIn,
      now: () => 0,
    });
    const heldToken = { token: "held-a", expiresAtMs: 10_000 };
    const laterToken = { token: "external-a", expiresAtMs: 20_000 };
    const departedToken = { token: "external-b", expiresAtMs: 30_000 };
    await tokens.adopt(
      USER_A,
      "computer-a",
      heldToken,
      tokens.era(USER_A),
      () => true,
    );
    const changes: HostTokenChange[] = [];
    tokens.subscribe((change) => changes.push(change));

    await filePersistence(environment).update((table) => {
      const next = new Map(table);
      next.set(
        hostTokenSessionKey(USER_A, family),
        new Map([["computer-a", laterToken]]),
      );
      next.set(
        hostTokenSessionKey(USER_A, "departed"),
        new Map([["computer-b", departedToken]]),
      );
      return next;
    });
    await tokens.adopt(
      USER_A,
      "computer-c",
      { token: "adopted-c", expiresAtMs: 40_000 },
      tokens.era(USER_A),
      () => true,
    );

    expect(changes).toEqual([
      { userId: USER_A, hostId: "computer-a", replaced: heldToken.token },
      { userId: USER_A, hostId: "computer-c", replaced: null },
    ]);
    expect(tokens.current(USER_A, "computer-a")).toEqual(laterToken);
  });

  it("persists a later-issued recovery token with a higher access revision and a shorter lifetime", async () => {
    const hostId = "computer-a";
    const environment = "host-token-file-access-recovery";
    const persistence = filePersistence(environment);
    const family = "family-a";
    const signIn = familyBearer(family);
    const session = hostTokenSessionKey(USER_A, family);
    await writeSessionCredentials(environment, signIn);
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
      () => new Map([[session, new Map([[hostId, held]])]]),
    );
    const source = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "ok", token: revised }),
      signIn: () => signIn,
      now: () => 1_001_000,
    });

    const recovered = await source.obtain(USER_A, hostId, true, {
      signal: null,
      owner: null,
    });

    expect(recovered).toEqual({ kind: "ok", token: revised });
    expect(source.current(USER_A, hostId)).toEqual(revised);
    expect((await persistence.load()).get(session)?.get(hostId)).toEqual(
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
        hostTokenSessionKey(USER_A, "family-a"),
        new Map([
          ["computer-a", { token: "locked-token", expiresAtMs: 50_000 }],
        ]),
      );
      return users;
    });
    expect(observedLock).toBe(true);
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
});

describe("saved host passes belong to a server session", () => {
  it("keeps a returned family after late cleanup of the departing family and misses the old family", async () => {
    const environment = "host-token-file-session-return";
    const persistence = filePersistence(environment);
    const oldFamily = "family-old";
    const freshFamily = "family-returned";
    const oldBearer = familyBearer(oldFamily);
    const freshBearer = familyBearer(freshFamily);
    const oldPass = { token: "old-pass", expiresAtMs: 10_000 };
    const freshPass = { token: "fresh-pass", expiresAtMs: 20_000 };

    await writeSessionCredentials(environment, oldBearer);
    const departing = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "ok", token: oldPass }),
      signIn: () => oldBearer,
      now: () => 0,
    });
    await expect(
      departing.obtain(USER_A, "computer-a", false, {
        signal: null,
        owner: null,
      }),
    ).resolves.toEqual({ kind: "ok", token: oldPass });

    await writeSessionCredentials(environment, freshBearer);
    const returning = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "ok", token: freshPass }),
      signIn: () => freshBearer,
      now: () => 0,
    });
    await expect(
      returning.obtain(USER_A, "computer-a", false, {
        signal: null,
        owner: null,
      }),
    ).resolves.toEqual({ kind: "ok", token: freshPass });

    await departing.forgetSession(USER_A, oldFamily);

    expect(returning.current(USER_A, "computer-a")).toEqual(freshPass);
    expect(await persistence.load()).toEqual(
      new Map([
        [
          hostTokenSessionKey(USER_A, freshFamily),
          new Map([["computer-a", freshPass]]),
        ],
      ]),
    );

    let oldFamilyMintCalls = 0;
    const oldReimport = createHostTokenSource({
      persistence,
      mint: () => {
        oldFamilyMintCalls += 1;
        return Promise.resolve({
          kind: "unavailable",
          detail: "authn offline",
        });
      },
      signIn: () => oldBearer,
      now: () => 0,
    });
    await oldReimport.whenLoaded();
    expect(oldReimport.current(USER_A, "computer-a")).toBeNull();
    await expect(
      oldReimport.obtain(USER_A, "computer-a", false, {
        signal: null,
        owner: null,
      }),
    ).resolves.toEqual({ kind: "unavailable", detail: "authn offline" });
    expect(oldFamilyMintCalls).toBe(1);
  });

  it("treats old rows as misses and keeps a family-less pass live without saving it", async () => {
    const oldEnvironment = "host-token-file-v1-miss";
    const familyBearerWithOldRows = familyBearer("family-current");
    await writeSessionCredentials(oldEnvironment, familyBearerWithOldRows);
    await writeFile(
      hostTokensPath(oldEnvironment),
      JSON.stringify({
        version: 1,
        users: {
          [USER_A]: {
            "computer-a": { token: "legacy-pass", expiresAt: 10_000 },
          },
        },
      }),
    );
    const oldPersistence = filePersistence(oldEnvironment);
    const oldRows = createHostTokenSource({
      persistence: oldPersistence,
      mint: () =>
        Promise.resolve({ kind: "unavailable", detail: "authn offline" }),
      signIn: () => familyBearerWithOldRows,
      now: () => 0,
    });
    await oldRows.whenLoaded();
    expect(oldRows.current(USER_A, "computer-a")).toBeNull();

    const environment = "host-token-file-familyless";
    const persistence = filePersistence(environment);
    const bearerWithoutFamily = familyBearer(null);
    await writeSessionCredentials(environment, bearerWithoutFamily);
    const livePass = { token: "live-only-pass", expiresAtMs: 10_000 };
    const familyless = createHostTokenSource({
      persistence,
      mint: () => Promise.resolve({ kind: "ok", token: livePass }),
      signIn: () => bearerWithoutFamily,
      now: () => 0,
    });
    await expect(
      familyless.obtain(USER_A, "computer-a", false, {
        signal: null,
        owner: null,
      }),
    ).resolves.toEqual({ kind: "ok", token: livePass });
    expect(familyless.current(USER_A, "computer-a")).toEqual(livePass);
    expect(await persistence.load()).toEqual(new Map());
  });

  it("keeps a newer live pass when a delayed older mint saves after a failed write", async () => {
    const environment = "host-token-file-newer-live-pass";
    const credentialsPath = cliCredentialsPath(environment);
    onTestFinished(async () => {
      await rm(hostTokensPath(environment), { force: true });
      await rm(credentialsPath, { force: true });
      await rm(`${credentialsPath}.meta.json`, { force: true });
    });
    const disk = filePersistence(environment);
    const writeSession = disk.writeSession;
    if (writeSession === undefined)
      throw new Error("file persistence has no session writer");
    let sessionWrites = 0;
    const persistence: HostTokenPersistence = {
      load: () => disk.load(),
      update: (change) => disk.update(change),
      writeSession: async (userId, familyId, change) => {
        sessionWrites += 1;
        if (sessionWrites === 1)
          throw new Error("simulated cache write failure");
        return writeSession(userId, familyId, change);
      },
    };
    const hostId = "computer-a";
    const family = "family-current";
    const partition = hostTokenSessionKey(USER_A, family);
    const firstBearer = unsignedJwt({
      exp: 10_000,
      familyId: family,
      jti: "sign-in-a",
    });
    const nextBearer = unsignedJwt({
      exp: 10_001,
      familyId: family,
      jti: "sign-in-b",
    });
    await writeSessionCredentials(environment, firstBearer);
    const saved = {
      token: unsignedJwt({ exp: 6_000, iat: 1_000, jti: "pass-1" }),
      expiresAtMs: 6_000_000,
    };
    const newer = {
      token: unsignedJwt({ exp: 6_003, iat: 1_003, jti: "pass-3" }),
      expiresAtMs: 6_003_000,
    };
    const delayedOlder = {
      token: unsignedJwt({ exp: 6_002, iat: 1_002, jti: "pass-2" }),
      expiresAtMs: 6_002_000,
    };
    await disk.update(() => new Map([[partition, new Map([[hostId, saved]])]]));

    const olderAnswer = deferred<HostTokenMintOutcome>();
    const newerAnswer = deferred<HostTokenMintOutcome>();
    const olderStarted = deferred<void>();
    const newerStarted = deferred<void>();
    let mintCount = 0;
    let signIn = firstBearer;
    const source = createHostTokenSource({
      persistence,
      mint: () => {
        mintCount += 1;
        if (mintCount === 1) {
          olderStarted.resolve();
          return olderAnswer.promise;
        }
        if (mintCount === 2) {
          newerStarted.resolve();
          return newerAnswer.promise;
        }
        throw new Error("unexpected extra host-token mint");
      },
      signIn: () => signIn,
      now: () => 1_000_000,
    });
    await source.whenLoaded();

    const ask = {
      signal: null,
      owner: { hostId, observed: null },
      observedNow: () => null,
    } as const;
    const older = source.obtainIdentified(USER_A, hostId, true, ask).then(
      (result) => ({ kind: "completed" as const, result }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    expect(
      await Promise.race([
        olderStarted.promise.then(() => "started" as const),
        older.then(() => "completed" as const),
      ]),
    ).toBe("started");
    signIn = nextBearer;
    const later = source.obtainIdentified(USER_A, hostId, true, ask).then(
      (result) => ({ kind: "completed" as const, result }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    expect(
      await Promise.race([
        newerStarted.promise.then(() => "started" as const),
        later.then(() => "completed" as const),
      ]),
    ).toBe("started");
    newerAnswer.resolve({ kind: "ok", token: newer });

    await expect(later).resolves.toMatchObject({
      kind: "completed",
      result: {
        outcome: { kind: "ok", token: newer },
        purchase: expect.any(Object),
      },
    });
    expect(source.current(USER_A, hostId)).toEqual(newer);
    expect((await disk.load()).get(partition)?.get(hostId)).toEqual(saved);

    olderAnswer.resolve({ kind: "ok", token: delayedOlder });

    await expect(older).resolves.toMatchObject({
      kind: "completed",
      result: { outcome: { kind: "ok", token: newer }, purchase: null },
    });
    expect(source.current(USER_A, hostId)).toEqual(newer);
    expect((await disk.load()).get(partition)?.get(hostId)).toEqual(saved);
  });

  async function reloadFixture(environment: string, initial: HostTokenTable) {
    onTestFinished(async () => {
      await rm(hostTokensPath(environment), { force: true });
    });
    const disk = filePersistence(environment);
    await disk.update(() => initial);
    const session = { current: familyBearer("active") };
    const source = createHostTokenSource({
      persistence: disk,
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: (id) => (id === USER_A ? session.current : null),
      now: () => 0,
    });
    await source.whenLoaded();
    return { disk, source, session };
  }

  it("announces a sibling's new entry without repeating one already held", async () => {
    const active = hostTokenSessionKey(USER_A, "active");
    const held = { token: "held", expiresAtMs: 10_000 };
    const added = { token: "new", expiresAtMs: 20_000 };
    const ask = { signal: null, owner: null };
    const { disk, source } = await reloadFixture(
      "host-token-file-reload-once",
      new Map([[active, new Map([["held-host", held]])]]),
    );
    const changes: HostTokenChange[] = [];
    onTestFinished(
      source.subscribe((change) => {
        changes.push(change);
      }),
    );

    await disk.update(
      () =>
        new Map([
          [
            active,
            new Map([
              ["held-host", held],
              ["new-host", added],
            ]),
          ],
          [
            hostTokenSessionKey("user-b", "active"),
            new Map([["other-host", added]]),
          ],
        ]),
    );
    const result = await source.obtain(USER_A, "new-host", false, ask);
    expect(result.kind).toBe("ok");
    expect(changes).toEqual([
      { userId: USER_A, hostId: "new-host", replaced: null },
    ]);
  });

  it("supersedes a read reload when a listener changes the sign-in", async () => {
    const hostId = "computer-a";
    // Without the check after notifying, the read would return the next session's entry.
    const next = { token: "next", expiresAtMs: 30_000 };
    const { disk, source, session } = await reloadFixture(
      "host-token-file-reload-boundary",
      new Map([
        [hostTokenSessionKey(USER_A, "next"), new Map([[hostId, next]])],
      ]),
    );
    const entry = { token: "first", expiresAtMs: 20_000 };
    await disk.update(
      () =>
        new Map([
          [hostTokenSessionKey(USER_A, "active"), new Map([[hostId, entry]])],
        ]),
    );
    let changed = false;
    onTestFinished(
      source.subscribe(() => {
        changed = true;
        session.current = familyBearer("next");
      }),
    );

    const result = await source.obtain(USER_A, hostId, false, {
      signal: null,
      owner: null,
    });
    expect(changed).toBe(true);
    expect(result.kind).toBe("superseded");
  });
});
