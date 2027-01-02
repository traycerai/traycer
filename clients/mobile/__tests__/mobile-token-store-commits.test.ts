import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectorAttemptRecord,
  ConnectorAttemptScope,
} from "@traycer-clients/shared/platform/connector-return";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import { MobileRunnerHost } from "../src/mobile-runner-host";

const connectorStorage = vi.hoisted(() => ({
  native: false,
  registered: false,
  readAvailable: true,
  values: new Map<string, string>(),
  readPartitions: new Array<string>(),
  read: vi.fn(),
  write: vi.fn(),
  clear: vi.fn(),
}));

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

vi.mock("@capacitor/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@capacitor/core")>();
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      isNativePlatform: () => connectorStorage.native,
      getPlatform: () => (connectorStorage.native ? "ios" : "web"),
      isPluginAvailable: (name: string) =>
        name === "ConnectorReturnStorage"
          ? connectorStorage.registered
          : actual.Capacitor.isPluginAvailable(name),
    },
    registerPlugin: (name: string) =>
      name === "ConnectorReturnStorage"
        ? connectorStorage
        : actual.registerPlugin(name),
  };
});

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
  return hostAt("http://localhost:32350");
}

function hostAt(authnBaseUrl: string): MobileRunnerHost {
  return new MobileRunnerHost({
    signInUrl: "http://localhost:32352/sign-in",
    authnBaseUrl,
    hostLabel: "test-slot",
    relayBaseUrl: "ws://localhost:8787/attach",
    poolBaseUrl: "",
    webAppBaseUrl: null,
    serverBaseUrl: "http://localhost:5010",
    iapKey: null,
    iapAudience: "",
    fleetHostIds: null,
    pushRegistration: null,
    openPushSettings: null,
    returnScheme: null,
    authSheet: null,
    linkCodeScanner: null,
    deviceDescriber: null,
    linkLoginDeepLinks: null,
    webhookLinks: null,
    connectorReturns: null,
    connectorAppLinks: null,
    connectorLinks: null,
    fileSave: null,
    canCopyImages: true,
    systemBack: null,
    statusBarTap: null,
    haptics: null,
    deviceDictation: null,
    appBadge: null,
    appStorefront: null,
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

function connectorScope(
  userId: string,
  familyId: string,
): ConnectorAttemptScope {
  return { userId, familyId };
}

function connectorRecord(
  overrides: Partial<ConnectorAttemptRecord>,
): ConnectorAttemptRecord {
  return {
    attemptId: "11111111-1111-4111-8111-111111111111",
    verifier: "A".repeat(43),
    environmentId: "environment-a",
    provider: "slack",
    selection: {
      catalogueId: "slack",
      part: "events",
      offer: { tools: null, events: "connected" },
      actionSnapshot: { tools: null, install: null },
      serverId: null,
    },
    phaseId: "22222222-2222-4222-8222-222222222222",
    expiresAtMs: Date.now() + 60_000,
    copies: 0,
    ...overrides,
  };
}

function enableNativeConnectorStorage(): void {
  connectorStorage.native = true;
  connectorStorage.registered = true;
}

async function signInWithFamily(
  app: MobileRunnerHost,
  userId: string,
  familyId: string,
  refreshToken: string,
): Promise<void> {
  await app.tokenStore.signIn(
    { token: accessToken(familyId), refreshToken },
    identity(userId),
  );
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
  connectorStorage.native = false;
  connectorStorage.registered = false;
  connectorStorage.readAvailable = true;
  connectorStorage.values.clear();
  connectorStorage.readPartitions.length = 0;
  connectorStorage.read.mockReset();
  connectorStorage.read.mockImplementation(
    async ({ partition }: { readonly partition: string }) => {
      connectorStorage.readPartitions.push(partition);
      return connectorStorage.readAvailable
        ? {
            available: true,
            value: connectorStorage.values.get(partition) ?? null,
          }
        : { available: false };
    },
  );
  connectorStorage.write.mockReset();
  connectorStorage.write.mockImplementation(
    async ({
      partition,
      value,
    }: {
      readonly partition: string;
      readonly value: string;
    }) => {
      connectorStorage.values.set(partition, value);
    },
  );
  connectorStorage.clear.mockReset();
  connectorStorage.clear.mockImplementation(async () => {
    connectorStorage.values.clear();
  });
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("mobile host-token family persistence", () => {
  it.each(["sign-out", "same-user sign-in"])(
    "keeps a pass through refresh but refuses a late save after %s",
    async (change) => {
      const app = host();
      const userId = "user-family-bound";
      let bearer = accessToken("family-a");
      app.hostTokens.bindSignIn((id) => (id === userId ? bearer : null));
      const pass = { token: "host-pass-a", expiresAtMs: Date.now() + 60_000 };
      const save = (computer: string) =>
        app.hostTokens.adopt(
          userId,
          computer,
          pass,
          app.hostTokens.era(userId),
          () => true,
        );
      await signInWithFamily(app, userId, "family-a", "first");
      await expect(save("first")).resolves.toBe(true);
      await signInWithFamily(app, userId, "family-a", "rotated");
      expect(app.hostTokens.current(userId, "first")).toEqual(pass);

      // The renderer still has the old bearer when the storage commit lands.
      if (change === "sign-out") await app.tokenStore.delete(undefined);
      else await signInWithFamily(app, userId, "family-b", "replacement");
      await expect.soft(save("late")).resolves.toBe(false);
      expect.soft(app.hostTokens.heldFor(userId).size).toBe(0);
      const reloaded = host();
      reloaded.hostTokens.bindSignIn(() => accessToken("family-a"));
      await reloaded.hostTokens.whenLoaded();
      expect(reloaded.hostTokens.heldFor(userId).size).toBe(0);

      if (change === "sign-out")
        await signInWithFamily(app, userId, "family-b", "replacement");
      bearer = accessToken("family-b");
      await expect(save("second")).resolves.toBe(true);
      expect(app.hostTokens.heldFor(userId)).toEqual(
        new Map([["second", pass]]),
      );
    },
  );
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

describe("MobileConnectorReturnStore", () => {
  it("restores across host restart, preserves same-family refreshes, updates phase, and removes an attempt", async () => {
    vi.useFakeTimers();
    enableNativeConnectorStorage();
    const firstHost = host();
    await signInWithFamily(firstHost, "user-a", "family-user-a", "refresh-a");
    const scope = connectorScope("user-a", "family-user-a");
    const first = connectorRecord({});
    await firstHost.connectorReturnStore.save(scope, first);

    authMocks.refresh.mockResolvedValue({
      kind: "refreshed",
      token: accessToken("family-user-a"),
      refreshToken: "refresh-a-rotated",
    });
    await firstHost.tokenStore.rotate({
      userId: "user-a",
      token: accessToken("family-user-a"),
    });
    expect(connectorStorage.clear).not.toHaveBeenCalled();

    const updated = connectorRecord({
      phaseId: "33333333-3333-4333-8333-333333333333",
      copies: 1,
    });
    await firstHost.connectorReturnStore.save(scope, updated);

    const restartedHost = host();
    await expect(
      restartedHost.connectorReturnStore.restore(scope),
    ).resolves.toEqual([updated]);
    await restartedHost.connectorReturnStore.remove(scope, first.attemptId);
    await expect(
      restartedHost.connectorReturnStore.restore(scope),
    ).resolves.toEqual([]);
    expect(connectorStorage.clear).toHaveBeenCalledOnce();

    await restartedHost.tokenStore.delete(undefined);
    await firstHost.tokenStore.delete(undefined);
  });

  it("clears attempts on family replacement and logout", async () => {
    vi.useFakeTimers();
    enableNativeConnectorStorage();
    const app = host();
    await signInWithFamily(app, "user-a", "family-user-a", "refresh-a");
    await app.connectorReturnStore.save(
      connectorScope("user-a", "family-user-a"),
      connectorRecord({}),
    );

    await signInWithFamily(app, "user-a", "family-next", "refresh-next");
    expect(connectorStorage.clear).toHaveBeenCalledTimes(1);
    expect(connectorStorage.values.size).toBe(0);

    const nextScope = connectorScope("user-a", "family-next");
    await app.connectorReturnStore.save(nextScope, connectorRecord({}));

    await signInWithFamily(app, "user-b", "family-user-b", "refresh-b");
    expect(connectorStorage.clear).toHaveBeenCalledTimes(2);
    expect(connectorStorage.values.size).toBe(0);

    await app.connectorReturnStore.save(
      connectorScope("user-b", "family-user-b"),
      connectorRecord({}),
    );
    await app.tokenStore.delete(undefined);

    expect(connectorStorage.clear).toHaveBeenCalledTimes(3);
    expect(connectorStorage.values.size).toBe(0);
  });

  it("rejects another user or family and isolates records by authn origin", async () => {
    vi.useFakeTimers();
    enableNativeConnectorStorage();
    const app = host();
    await signInWithFamily(app, "user-a", "family-user-a", "refresh-a");
    const scope = connectorScope("user-a", "family-user-a");
    await app.connectorReturnStore.save(scope, connectorRecord({}));

    await expect(
      app.connectorReturnStore.restore(
        connectorScope("user-b", "family-user-a"),
      ),
    ).rejects.toMatchObject({
      message: "Connector return storage unavailable",
    });
    await expect(
      app.connectorReturnStore.restore(
        connectorScope("user-a", "family-other"),
      ),
    ).rejects.toMatchObject({
      message: "Connector return storage unavailable",
    });
    expect(connectorStorage.read).toHaveBeenCalledTimes(1);

    const otherAuthn = hostAt("https://authn.other.example");
    await expect(
      otherAuthn.connectorReturnStore.restore(scope),
    ).resolves.toEqual([]);
    expect(connectorStorage.readPartitions[0]).not.toBe(
      connectorStorage.readPartitions[1],
    );

    await otherAuthn.tokenStore.delete(undefined);
    await app.tokenStore.delete(undefined);
  });

  it("rejects extra fields and verifier replacement without writing, and sanitizes native errors", async () => {
    vi.useFakeTimers();
    enableNativeConnectorStorage();
    const app = host();
    await signInWithFamily(app, "user-a", "family-user-a", "refresh-a");
    const scope = connectorScope("user-a", "family-user-a");
    const record = connectorRecord({});
    await app.connectorReturnStore.save(scope, record);
    expect(connectorStorage.write).toHaveBeenCalledTimes(1);

    await expect(
      app.connectorReturnStore.save(
        scope,
        connectorRecord({
          verifier: `${"A".repeat(42)}E`,
          phaseId: null,
        }),
      ),
    ).rejects.toMatchObject({
      message: "Connector return storage unavailable",
    });

    const extraField = connectorRecord({});
    Reflect.set(extraField, "launchUrl", "https://vendor.example/return");
    await expect(
      app.connectorReturnStore.save(scope, extraField),
    ).rejects.toMatchObject({
      message: "Connector return storage unavailable",
    });

    const extraSelectionField = connectorRecord({});
    Reflect.set(extraSelectionField.selection, "accountName", "synthetic");
    await expect(
      app.connectorReturnStore.save(scope, extraSelectionField),
    ).rejects.toMatchObject({
      message: "Connector return storage unavailable",
    });
    expect(connectorStorage.write).toHaveBeenCalledTimes(1);

    connectorStorage.read.mockRejectedValueOnce(
      new Error("private native bridge detail"),
    );
    await expect(app.connectorReturnStore.restore(scope)).rejects.toMatchObject(
      {
        message: "Connector return storage unavailable",
      },
    );
    await app.tokenStore.delete(undefined);
  });

  it("enforces the 24 hour readback cutoff without advancing the cleanup timer", async () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 0, 1);
    vi.setSystemTime(now);
    enableNativeConnectorStorage();
    const app = host();
    await signInWithFamily(app, "user-a", "family-user-a", "refresh-a");
    const scope = connectorScope("user-a", "family-user-a");
    const expired = connectorRecord({
      expiresAtMs: now + 1_000,
    });
    const stillRetained = connectorRecord({
      attemptId: "44444444-4444-4444-8444-444444444444",
      expiresAtMs: now + 5_000,
    });
    await app.connectorReturnStore.save(scope, expired);
    await app.connectorReturnStore.save(scope, stillRetained);

    vi.setSystemTime(now + 24 * 60 * 60 * 1000 + 1_000);
    const restarted = host();
    await expect(
      restarted.connectorReturnStore.restore(scope),
    ).resolves.toEqual([stillRetained]);
    expect(connectorStorage.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ value: JSON.stringify([stillRetained]) }),
    );

    await restarted.tokenStore.delete(undefined);
    await app.tokenStore.delete(undefined);
  });

  it("keeps web and unavailable backing in memory without native writes", async () => {
    vi.useFakeTimers();
    const web = host();
    await signInWithFamily(web, "user-a", "family-user-a", "refresh-a");
    const record = connectorRecord({});
    const scope = connectorScope("user-a", "family-user-a");
    await web.connectorReturnStore.save(scope, record);
    await expect(web.connectorReturnStore.restore(scope)).resolves.toEqual([
      record,
    ]);
    expect(connectorStorage.read).not.toHaveBeenCalled();
    expect(connectorStorage.write).not.toHaveBeenCalled();
    expect(connectorStorage.clear).not.toHaveBeenCalled();

    connectorStorage.native = true;
    const unregistered = host();
    await unregistered.tokenStore.get();
    await unregistered.connectorReturnStore.save(scope, record);
    await expect(
      unregistered.connectorReturnStore.restore(scope),
    ).resolves.toEqual([record]);
    expect(connectorStorage.read).not.toHaveBeenCalled();
    expect(connectorStorage.write).not.toHaveBeenCalled();
    expect(connectorStorage.clear).not.toHaveBeenCalled();

    connectorStorage.registered = true;
    connectorStorage.readAvailable = false;
    const memoryOnly = host();
    await memoryOnly.tokenStore.get();
    await memoryOnly.connectorReturnStore.save(scope, record);
    await expect(
      memoryOnly.connectorReturnStore.restore(scope),
    ).resolves.toEqual([record]);
    expect(connectorStorage.read).toHaveBeenCalledTimes(1);
    expect(connectorStorage.write).not.toHaveBeenCalled();
    expect(connectorStorage.clear).not.toHaveBeenCalled();
  });

  it("holds a save ahead of logout on the credential transaction queue", async () => {
    vi.useFakeTimers();
    enableNativeConnectorStorage();
    const app = host();
    await signInWithFamily(app, "user-a", "family-user-a", "refresh-a");
    const writeEntered = deferred<void>();
    const releaseWrite = deferred<void>();
    connectorStorage.write.mockImplementationOnce(
      async ({
        partition,
        value,
      }: {
        readonly partition: string;
        readonly value: string;
      }) => {
        writeEntered.resolve();
        await releaseWrite.promise;
        connectorStorage.values.set(partition, value);
      },
    );

    const save = app.connectorReturnStore.save(
      connectorScope("user-a", "family-user-a"),
      connectorRecord({}),
    );
    await writeEntered.promise;
    const logout = app.tokenStore.delete(undefined);
    expect(connectorStorage.clear).not.toHaveBeenCalled();

    releaseWrite.resolve();
    await Promise.all([save, logout]);

    expect(connectorStorage.clear).toHaveBeenCalledOnce();
    expect(connectorStorage.values.size).toBe(0);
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
