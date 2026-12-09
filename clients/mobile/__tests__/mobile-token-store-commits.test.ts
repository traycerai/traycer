import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import { MobileRunnerHost } from "../src/mobile-runner-host";

const storage = vi.hoisted(() => ({
  values: new Map<string, string>(),
  keys: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
}));
const authMocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  probe: vi.fn(),
  validate: vi.fn(),
  identity: vi.fn(),
}));

vi.mock("capacitor-secure-storage-plugin", () => ({
  SecureStoragePlugin: {
    keys: storage.keys,
    get: storage.get,
    set: storage.set,
    remove: storage.remove,
  },
}));

vi.mock("@traycer-clients/shared/auth/auth-validation", () => ({
  refreshOnceAbortable: authMocks.refresh,
  validateAuthTokenIdentityAccessOnceAbortable: authMocks.probe,
  validateAuthTokenIdentityAccessOnly: authMocks.validate,
  credentialsIdentityFromAuthenticatedUser: authMocks.identity,
}));

interface CommitValue {
  readonly seq: number;
  readonly credentials: StoredCredentials | null;
}

function host(): MobileRunnerHost {
  return new MobileRunnerHost({
    canvasesBeforePageEnded: [],
    signInUrl: "http://localhost:32352/sign-in",
    authnBaseUrl: "http://localhost:32350",
    hostLabel: "test-slot",
    relayBaseUrl: "ws://localhost:8787/attach",
    poolBaseUrl: "",
    serverBaseUrl: "http://localhost:5010",
    sandboxControlUnavailableReason: null,
    fleetHostIds: null,
    pushRegistration: null,
    openPushSettings: null,
    returnScheme: null,
    authSheet: null,
    linkCodeScanner: null,
    deviceDescriber: null,
    linkLoginDeepLinks: null,
    fileSave: null,
    canCopyImages: true,
    systemBack: null,
    statusBarTap: null,
    deviceDictation: null,
    appBadge: null,
    deliveredNotifications: null,
    voiceAudio: null,
    hostPageView: null,
  });
}

function accessToken(familyId: string): string {
  const payload = btoa(JSON.stringify({ familyId, exp: 4_102_444_800 }))
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return `header.${payload}.signature`;
}

function identity(id: string): { id: string; email: string; name: string } {
  return { id, email: `${id}@example.test`, name: id };
}

function subscribeCommits(
  target: object,
  listener: (commit: CommitValue) => void,
): void {
  const method: unknown = Reflect.get(target, "subscribeCommits");
  if (typeof method !== "function")
    throw new Error("commit subscription is missing");
  Reflect.apply(method, target, [listener]);
}

function announceCurrent(target: object): Promise<void> {
  const method: unknown = Reflect.get(target, "announceCurrent");
  if (typeof method !== "function")
    throw new Error("current-state announcement is missing");
  const result: unknown = Reflect.apply(method, target, []);
  if (!(result instanceof Promise)) {
    throw new Error("current-state announcement did not return a promise");
  }
  return result;
}

function setBeforeDestructiveChange(
  target: object,
  hook: (current: StoredCredentials) => Promise<void>,
): void {
  const method: unknown = Reflect.get(target, "setBeforeDestructiveChange");
  if (typeof method !== "function")
    throw new Error("destructive-change hook is missing");
  Reflect.apply(method, target, [hook]);
}

const CREDENTIALS_KEY = "traycer.credentials";

/** `SecureStoragePlugin.get` calls for the credentials item: each one a decrypt. */
function credentialReads(): number {
  return storage.get.mock.calls.filter(
    ([input]) => input.key === CREDENTIALS_KEY,
  ).length;
}

function storedCredentials(userId: string): StoredCredentials {
  return {
    token: accessToken(`family-${userId}`),
    refreshToken: `refresh-${userId}`,
    savedAt: "2026-08-05T00:00:00.000Z",
    user: identity(userId),
  };
}

function seedStored(credentials: StoredCredentials): void {
  storage.values.set(CREDENTIALS_KEY, JSON.stringify(credentials));
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => {
    throw new Error("deferred was not created");
  };
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  storage.values.clear();
  storage.keys.mockReset();
  storage.get.mockReset();
  storage.set.mockReset();
  storage.remove.mockReset();
  storage.keys.mockImplementation(async () => ({
    value: [...storage.values.keys()],
  }));
  storage.get.mockImplementation(async ({ key }: { readonly key: string }) => ({
    value: storage.values.get(key) ?? "",
  }));
  storage.set.mockImplementation(
    async ({
      key,
      value,
    }: {
      readonly key: string;
      readonly value: string;
    }) => {
      storage.values.set(key, value);
    },
  );
  storage.remove.mockImplementation(
    async ({ key }: { readonly key: string }) => {
      storage.values.delete(key);
    },
  );
  authMocks.refresh.mockReset();
  authMocks.probe.mockReset();
  authMocks.validate.mockReset();
  authMocks.identity.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MobileTokenStore stored credential reads", () => {
  it("serves a read after a write from the written value without reading storage", async () => {
    seedStored(storedCredentials("user-a"));
    const tokenStore = host().tokenStore;
    await tokenStore.get();

    await tokenStore.signIn(
      { token: accessToken("family-b"), refreshToken: "refresh-b" },
      identity("user-b"),
    );

    await expect(tokenStore.get()).resolves.toMatchObject({
      token: accessToken("family-b"),
      user: { id: "user-b" },
    });
    expect(credentialReads()).toBe(1);
  });

  it("serves a read after sign-out as signed out without reading storage, and removes the item", async () => {
    seedStored(storedCredentials("user-a"));
    const tokenStore = host().tokenStore;
    await tokenStore.get();

    await tokenStore.delete(undefined);

    await expect(tokenStore.get()).resolves.toBeNull();
    expect(credentialReads()).toBe(1);
    expect(storage.remove).toHaveBeenCalledWith({ key: CREDENTIALS_KEY });
  });

  it.each([
    "read released, then write released",
    "write free, read released last",
  ])(
    "ends with the written value when a write lands while the first read is in flight (%s)",
    async (order) => {
      const holdsWrite = order === "read released, then write released";
      seedStored(storedCredentials("user-a"));
      const heldRead = deferred<{ readonly value: string }>();
      const heldWrite = deferred<void>();
      const before = storage.values.get(CREDENTIALS_KEY) ?? "";
      storage.get.mockImplementationOnce(() => heldRead.promise);
      storage.set.mockImplementationOnce(
        async ({
          key,
          value,
        }: {
          readonly key: string;
          readonly value: string;
        }) => {
          if (holdsWrite) await heldWrite.promise;
          storage.values.set(key, value);
        },
      );
      const tokenStore = host().tokenStore;

      const read = tokenStore.get();
      await vi.waitFor(() => expect(credentialReads()).toBe(1));
      const write = tokenStore.signIn(
        { token: accessToken("family-b"), refreshToken: "refresh-b" },
        identity("user-b"),
      );

      if (holdsWrite) {
        heldRead.resolve({ value: before });
        await vi.waitFor(() => expect(storage.set).toHaveBeenCalledOnce());
        heldWrite.resolve();
      } else {
        heldRead.resolve({ value: before });
      }

      await expect(read).resolves.toMatchObject({ user: { id: "user-a" } });
      await write;
      await expect(tokenStore.get()).resolves.toMatchObject({
        token: accessToken("family-b"),
        user: { id: "user-b" },
      });
      expect(credentialReads()).toBe(1);
    },
  );

  it("reads storage again after a read throws, and returns the stored credential", async () => {
    seedStored(storedCredentials("user-a"));
    storage.get.mockRejectedValueOnce(new Error("native store unavailable"));
    const tokenStore = host().tokenStore;

    await expect(tokenStore.get()).rejects.toThrow("native store unavailable");
    await expect(tokenStore.get()).resolves.toMatchObject({
      user: { id: "user-a" },
    });
    expect(credentialReads()).toBe(2);
  });

  it("drops the remembered value when a write rejects, and reads storage on the next get", async () => {
    seedStored(storedCredentials("user-a"));
    const tokenStore = host().tokenStore;
    await tokenStore.get();
    storage.set.mockRejectedValueOnce(new Error("native store unavailable"));

    await expect(
      tokenStore.signIn(
        { token: accessToken("family-b"), refreshToken: "refresh-b" },
        identity("user-b"),
      ),
    ).rejects.toThrow("native store unavailable");

    await expect(tokenStore.get()).resolves.toMatchObject({
      token: accessToken("family-user-a"),
      user: { id: "user-a" },
    });
    expect(credentialReads()).toBe(2);
  });
});

describe("MobileTokenStore commit feed", () => {
  it("emits commits in sequence with the value each write committed", async () => {
    const tokenStore = host().tokenStore;
    const commits: CommitValue[] = [];
    subscribeCommits(tokenStore, (commit) => commits.push(commit));

    await tokenStore.signIn(
      { token: accessToken("family-a"), refreshToken: "refresh-a" },
      identity("user-a"),
    );
    await tokenStore.delete(undefined);

    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({
      seq: 1,
      credentials: { user: { id: "user-a" }, refreshToken: "refresh-a" },
    });
    expect(commits[1]).toEqual({ seq: 2, credentials: null });
  });

  it("announces the current value to commit listeners without firing the change feed", async () => {
    const tokenStore = host().tokenStore;
    const commits: CommitValue[] = [];
    const changes: unknown[] = [];
    subscribeCommits(tokenStore, (commit) => commits.push(commit));
    tokenStore.subscribe((change) => changes.push(change));
    await tokenStore.signIn(
      { token: accessToken("family-a"), refreshToken: "refresh-a" },
      identity("user-a"),
    );
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    changes.length = 0;
    commits.length = 0;

    await announceCurrent(tokenStore);

    expect(commits).toHaveLength(1);
    expect(commits[0]).toMatchObject({
      seq: 2,
      credentials: { token: accessToken("family-a"), user: { id: "user-a" } },
    });
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    expect(changes).toEqual([]);
  });
});

describe("MobileTokenStore destructive-change hook", () => {
  it("receives the outgoing login on deletes and login changes, but not same-login refreshes or kept deletes", async () => {
    const tokenStore = host().tokenStore;
    const outgoing: StoredCredentials[] = [];
    setBeforeDestructiveChange(tokenStore, async (current) => {
      outgoing.push(current);
    });

    await tokenStore.signIn(
      { token: accessToken("family-a"), refreshToken: "refresh-a" },
      identity("user-a"),
    );
    await tokenStore.signIn(
      { token: accessToken("family-a"), refreshToken: "refresh-a2" },
      identity("user-a"),
    );
    expect(outgoing).toHaveLength(0);

    await tokenStore.signIn(
      { token: accessToken("family-b"), refreshToken: "refresh-b" },
      identity("user-a"),
    );
    await tokenStore.signIn(
      { token: accessToken("family-c"), refreshToken: "refresh-c" },
      identity("user-b"),
    );
    await expect(tokenStore.deleteIfToken("stale-token")).resolves.toBe("kept");
    await expect(
      tokenStore.deleteIfToken(accessToken("family-c")),
    ).resolves.toBe("deleted");
    await tokenStore.signIn(
      { token: accessToken("family-d"), refreshToken: "refresh-d" },
      identity("user-c"),
    );
    await tokenStore.delete(undefined);

    expect(
      outgoing.map(({ user, token }) => ({ user: user.id, token })),
    ).toEqual([
      { user: "user-a", token: accessToken("family-a") },
      { user: "user-a", token: accessToken("family-b") },
      { user: "user-b", token: accessToken("family-c") },
      { user: "user-c", token: accessToken("family-d") },
    ]);
  });

  it("does not let a throwing hook block sign-out", async () => {
    const tokenStore = host().tokenStore;
    await tokenStore.signIn(
      { token: accessToken("family-a"), refreshToken: "refresh-a" },
      identity("user-a"),
    );
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    setBeforeDestructiveChange(tokenStore, async () => {
      throw new Error("native store unavailable");
    });

    await tokenStore.delete(undefined);

    await expect(tokenStore.get()).resolves.toBeNull();
    expect(warning).toHaveBeenCalledOnce();
  });
});

describe("MobileTokenStore guarded network writes", () => {
  it("does not restore a credential when rotation resolves after sign-out", async () => {
    const tokenStore = host().tokenStore;
    const bearer = accessToken("family-a");
    await tokenStore.signIn(
      { token: bearer, refreshToken: "refresh-a" },
      identity("user-a"),
    );
    const refreshControl: {
      finish: (value: {
        readonly kind: "refreshed";
        readonly token: string;
        readonly refreshToken: string;
      }) => void;
    } = {
      finish: () => {
        throw new Error("refresh was not held");
      },
    };
    const refreshResponse = new Promise<{
      readonly kind: "refreshed";
      readonly token: string;
      readonly refreshToken: string;
    }>((resolve) => {
      refreshControl.finish = resolve;
    });
    authMocks.refresh.mockImplementation(() => refreshResponse);

    const rotation = tokenStore.rotate({ userId: "user-a", token: bearer });
    await vi.waitFor(() => expect(authMocks.refresh).toHaveBeenCalledOnce());
    await tokenStore.delete(undefined);
    refreshControl.finish({
      kind: "refreshed",
      token: accessToken("family-a"),
      refreshToken: "refresh-after-sign-out",
    });

    await expect(rotation).resolves.toMatchObject({
      outcome: "deleted",
      pair: null,
    });
    await expect(tokenStore.get()).resolves.toBeNull();
  });

  it("keeps the file empty when sign-in then sign-out land during migration", async () => {
    const tokenStore = host().tokenStore;
    const probeControl: { finish: () => void } = {
      finish: () => {
        throw new Error("identity probe was not held");
      },
    };
    authMocks.probe.mockImplementation(
      () =>
        new Promise((resolve) => {
          probeControl.finish = () =>
            resolve({
              kind: "valid",
              user: { user: { id: "legacy-user" } },
            });
        }),
    );
    authMocks.identity.mockReturnValue(identity("legacy-user"));
    authMocks.refresh.mockImplementation(async () => ({
      kind: "refreshed",
      token: accessToken("legacy-family"),
      refreshToken: "legacy-refresh-2",
    }));
    const commits: CommitValue[] = [];
    subscribeCommits(tokenStore, (commit) => commits.push(commit));

    const migration = tokenStore.migrateLegacyCredentials({
      token: "legacy-token",
      refreshToken: "legacy-refresh",
    });
    await vi.waitFor(() => expect(authMocks.probe).toHaveBeenCalledOnce());
    await tokenStore.signIn(
      { token: accessToken("new-family"), refreshToken: "new-refresh" },
      identity("new-user"),
    );
    await tokenStore.delete(undefined);
    probeControl.finish();

    await expect(migration).resolves.toBe("file-wins");
    await expect(tokenStore.get()).resolves.toBeNull();
    expect(commits).toHaveLength(2);
    expect(
      commits.map(({ credentials }) => credentials?.user.id ?? null),
    ).toEqual(["new-user", null]);
  });

  it("keeps a plain delete during migration from being overwritten", async () => {
    const tokenStore = host().tokenStore;
    const probeControl: { finish: () => void } = {
      finish: () => {
        throw new Error("identity probe was not held");
      },
    };
    authMocks.probe.mockImplementation(
      () =>
        new Promise((resolve) => {
          probeControl.finish = () =>
            resolve({
              kind: "valid",
              user: { user: { id: "legacy-user" } },
            });
        }),
    );
    authMocks.identity.mockReturnValue(identity("legacy-user"));
    authMocks.refresh.mockImplementation(async () => ({
      kind: "refreshed",
      token: accessToken("legacy-family"),
      refreshToken: "legacy-refresh-2",
    }));
    const commits: CommitValue[] = [];
    subscribeCommits(tokenStore, (commit) => commits.push(commit));

    const migration = tokenStore.migrateLegacyCredentials({
      token: "legacy-token",
      refreshToken: "legacy-refresh",
    });
    await vi.waitFor(() => expect(authMocks.probe).toHaveBeenCalledOnce());
    await tokenStore.delete(undefined);
    probeControl.finish();

    await expect(migration).resolves.toBe("file-wins");
    await expect(tokenStore.get()).resolves.toBeNull();
    expect(commits).toEqual([{ seq: 1, credentials: null }]);
  });

  it("preserves account rejection details from a refresh", async () => {
    const tokenStore = host().tokenStore;
    const token = accessToken("family-a");
    await tokenStore.signIn(
      { token, refreshToken: "refresh-a" },
      identity("user-a"),
    );
    authMocks.refresh.mockImplementation(async () => ({
      kind: "rejected",
      rejection: { kind: "account" },
    }));

    await expect(
      tokenStore.rotate({ userId: "user-a", token }),
    ).resolves.toMatchObject({
      outcome: "refresh-rejected-account",
      rejection: { kind: "account" },
    });
  });

  it("lets a sign-in that lands during legacy migration win", async () => {
    const tokenStore = host().tokenStore;
    const probeControl: { finish: () => void } = {
      finish: () => {
        throw new Error("identity probe was not held");
      },
    };
    authMocks.probe.mockImplementation(
      () =>
        new Promise((resolve) => {
          probeControl.finish = () =>
            resolve({
              kind: "valid",
              user: { user: { id: "legacy-user" } },
            });
        }),
    );
    authMocks.identity.mockReturnValue(identity("legacy-user"));
    authMocks.refresh.mockImplementation(async () => ({
      kind: "refreshed",
      token: accessToken("legacy-family"),
      refreshToken: "legacy-refresh-2",
    }));

    const migration = tokenStore.migrateLegacyCredentials({
      token: "legacy-token",
      refreshToken: "legacy-refresh",
    });
    await vi.waitFor(() => expect(authMocks.probe).toHaveBeenCalledOnce());
    await tokenStore.signIn(
      { token: accessToken("new-family"), refreshToken: "new-refresh" },
      identity("new-user"),
    );
    probeControl.finish();

    await expect(migration).resolves.toBe("file-wins");
    await expect(tokenStore.get()).resolves.toMatchObject({
      token: accessToken("new-family"),
      user: { id: "new-user" },
    });
  });
});
