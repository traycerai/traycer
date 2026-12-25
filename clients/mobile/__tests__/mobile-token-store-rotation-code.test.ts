import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TokenRotateResult } from "@traycer-clients/shared/platform/runner-host";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { MobileRunnerHost } from "../src/mobile-runner-host";

const storage = vi.hoisted(() => ({
  values: new Map<string, string>(),
  /** Operations that throw, as `"<get|set|remove> <key>"`. */
  failing: new Set<string>(),
}));

vi.mock("capacitor-secure-storage-plugin", () => {
  const assertWorking = (operation: string, key: string): void => {
    if (storage.failing.has(`${operation} ${key}`)) {
      throw new Error("native store unavailable");
    }
  };
  return {
    SecureStoragePlugin: {
      keys: async () => ({ value: [...storage.values.keys()] }),
      get: async ({ key }: { readonly key: string }) => {
        assertWorking("get", key);
        return { value: storage.values.get(key) ?? "" };
      },
      set: async ({
        key,
        value,
      }: {
        readonly key: string;
        readonly value: string;
      }) => {
        assertWorking("set", key);
        storage.values.set(key, value);
      },
      remove: async ({ key }: { readonly key: string }) => {
        assertWorking("remove", key);
        storage.values.delete(key);
      },
    },
  };
});

const AUTHN_BASE_URL = "http://localhost:32350";
const CREDENTIALS_KEY = "traycer.credentials";
const ROTATION_CODE_KEY = "traycer.rotation-code";
const ROTATION_CODE_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const REPLAY_GRACE_MS = 5_000;
const PAST_GRACE_MS = 8_000;

interface TokenPair {
  readonly token: string;
  readonly refreshToken: string;
}

interface SentRefresh {
  readonly refreshToken: string;
  readonly rotationCode: string | null;
  /** The code in secure storage at the moment the request left. */
  readonly savedCode: string | null;
}

/**
 * What happens to the next refresh request: it never arrives, it commits and
 * the reply is lost, or it is refused.
 */
type Fault = "unreachable" | "drop-reply" | "refuse";

interface SpentToken {
  readonly at: number;
  readonly rotationCode: string | null;
  readonly pair: TokenPair;
}

function accessToken(familyId: string, serial: number): string {
  const payload = btoa(JSON.stringify({ familyId, serial, exp: 4_102_444_800 }))
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return `header.${payload}.signature`;
}

const LEGACY: TokenPair = {
  token: accessToken("family-legacy", 0),
  refreshToken: "refresh-legacy",
};

function savedRotationCode(): string | null {
  const raw = storage.values.get(ROTATION_CODE_KEY);
  if (raw === undefined) return null;
  const record: unknown = JSON.parse(raw);
  if (
    typeof record !== "object" ||
    record === null ||
    !("rotationCode" in record) ||
    typeof record.rotationCode !== "string"
  ) {
    throw new Error("the saved rotation record has no code");
  }
  return record.rotationCode;
}

function storedCredentials(): unknown {
  const raw = storage.values.get(CREDENTIALS_KEY);
  return raw === undefined ? null : JSON.parse(raw);
}

function jsonResponse(
  status: number,
  body: object,
  headers: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * authn's refresh route: a refresh token is spent once. A repeat gets the
 * committed pair inside the grace window, and after it only with the rotation
 * code the committing request carried.
 */
class FakeAuthn {
  readonly sent: SentRefresh[] = [];
  readonly faults: Fault[] = [];
  ignoresRotationCode = false;
  private now = 0;
  private serial = 0;
  private readonly live = new Map<string, string>();
  private readonly spent = new Map<string, SpentToken>();

  issue(familyId: string, refreshToken: string): void {
    this.live.set(refreshToken, familyId);
  }

  advance(ms: number): void {
    this.now += ms;
  }

  committedPair(refreshToken: string): TokenPair {
    const spent = this.spent.get(refreshToken);
    if (spent === undefined) throw new Error(`${refreshToken} was not spent`);
    return spent.pair;
  }

  async fetch(
    input: RequestInfo | URL,
    init: RequestInit | undefined,
  ): Promise<Response> {
    const url = String(input);
    if (url === `${AUTHN_BASE_URL}/api/v3/user/negotiated`) {
      const bearer = new Headers(init?.headers).get("authorization");
      if (bearer !== `Bearer ${LEGACY.token}`) {
        return jsonResponse(401, {}, {});
      }
      return jsonResponse(200, createAuthenticatedUserFixture(undefined), {
        "x-traycer-user-record-version": "1.0",
      });
    }
    if (url !== `${AUTHN_BASE_URL}/api/v3/auth/refresh`) {
      throw new TypeError(`unreachable: ${url}`);
    }
    return this.refresh(String(init?.body));
  }

  private refresh(rawBody: string): Response {
    const body: unknown = JSON.parse(rawBody);
    if (
      typeof body !== "object" ||
      body === null ||
      !("refreshToken" in body) ||
      typeof body.refreshToken !== "string"
    ) {
      throw new Error("refresh body has no refresh token");
    }
    const rotationCode =
      "rotationCode" in body && typeof body.rotationCode === "string"
        ? body.rotationCode
        : null;
    this.sent.push({
      refreshToken: body.refreshToken,
      rotationCode,
      savedCode: savedRotationCode(),
    });
    const fault = this.faults.shift();
    if (fault === "unreachable") throw new TypeError("network is unreachable");
    if (fault === "refuse") return this.refusal();
    const pair = this.spend(body.refreshToken, rotationCode);
    if (fault === "drop-reply") throw new TypeError("the reply was lost");
    return pair === null ? this.refusal() : jsonResponse(200, pair, {});
  }

  private spend(
    refreshToken: string,
    rotationCode: string | null,
  ): TokenPair | null {
    const code = this.ignoresRotationCode ? null : rotationCode;
    const spent = this.spent.get(refreshToken);
    if (spent !== undefined) {
      const inGrace = this.now - spent.at <= REPLAY_GRACE_MS;
      const keyed = code !== null && code === spent.rotationCode;
      return inGrace || keyed ? spent.pair : null;
    }
    const familyId = this.live.get(refreshToken);
    if (familyId === undefined) return null;
    this.serial += 1;
    const pair: TokenPair = {
      token: accessToken(familyId, this.serial),
      refreshToken: `${refreshToken}-next`,
    };
    this.live.set(pair.refreshToken, familyId);
    this.spent.set(refreshToken, {
      at: this.now,
      rotationCode: code,
      pair,
    });
    return pair;
  }

  private refusal(): Response {
    return jsonResponse(
      401,
      { statusCode: 401, error: "Refresh token is invalid or expired" },
      {},
    );
  }
}

let authn = new FakeAuthn();

/** A new app process over the same secure storage. */
function host(): MobileRunnerHost {
  return new MobileRunnerHost({
    signInUrl: "http://localhost:32352/sign-in",
    authnBaseUrl: AUTHN_BASE_URL,
    hostLabel: "test-slot",
    relayBaseUrl: "ws://localhost:8787/attach",
    poolBaseUrl: "",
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
    connectorReturns: null,
    fileSave: null,
    canCopyImages: true,
    systemBack: null,
    statusBarTap: null,
    haptics: null,
    deviceDictation: null,
    appBadge: null,
    deliveredNotifications: null,
    voiceAudio: null,
    hostPageView: null,
  });
}

interface Login extends TokenPair {
  readonly userId: string;
}

function login(userId: string): Login {
  return {
    userId,
    token: accessToken(`family-${userId}`, 0),
    refreshToken: `refresh-${userId}`,
  };
}

const USER_A = login("user-a");
const USER_B = login("user-b");

async function signIn(app: MobileRunnerHost, user: Login): Promise<void> {
  authn.issue(`family-${user.userId}`, user.refreshToken);
  await app.tokenStore.signIn(
    { token: user.token, refreshToken: user.refreshToken },
    {
      id: user.userId,
      email: `${user.userId}@example.test`,
      name: user.userId,
    },
  );
}

function rotate(
  app: MobileRunnerHost,
  user: Login,
): Promise<TokenRotateResult> {
  return app.tokenStore.rotate({ userId: user.userId, token: user.token });
}

function sentCodes(): (string | null)[] {
  return authn.sent.map((request) => request.rotationCode);
}

beforeEach(() => {
  authn = new FakeAuthn();
  storage.values.clear();
  storage.failing.clear();
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init: RequestInit | undefined) =>
      authn.fetch(input, init),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MobileTokenStore rotation code", () => {
  it.each([
    { when: "in the same process", restarts: false },
    { when: "after an app restart", restarts: true },
  ])(
    "applies the committed pair to a retry past the grace window after a lost reply, $when",
    async ({ restarts }) => {
      const first = host();
      await signIn(first, USER_A);
      authn.faults.push("drop-reply");

      await expect(rotate(first, USER_A)).resolves.toMatchObject({
        outcome: "refresh-network",
      });
      expect(storedCredentials()).toMatchObject({
        token: USER_A.token,
        refreshToken: USER_A.refreshToken,
      });

      authn.advance(PAST_GRACE_MS);
      const retried = await rotate(restarts ? host() : first, USER_A);

      const committed = authn.committedPair(USER_A.refreshToken);
      expect(retried).toMatchObject({ outcome: "applied", pair: committed });
      expect(storedCredentials()).toMatchObject(committed);
      const code = authn.sent[0]?.rotationCode;
      expect(code).toMatch(ROTATION_CODE_SHAPE);
      const request: SentRefresh = {
        refreshToken: USER_A.refreshToken,
        rotationCode: code ?? null,
        savedCode: code ?? null,
      };
      expect(authn.sent).toEqual([request, request]);
      expect(storage.values.has(ROTATION_CODE_KEY)).toBe(false);
    },
  );

  it("sends one code from two refreshes at once, and recovers when both replies are lost", async () => {
    const app = host();
    await signIn(app, USER_A);
    authn.faults.push("drop-reply", "drop-reply");

    const lost = await Promise.all([rotate(app, USER_A), rotate(app, USER_A)]);

    expect(lost.map((result) => result.outcome)).toEqual([
      "refresh-network",
      "refresh-network",
    ]);
    expect(authn.sent).toHaveLength(2);
    expect(new Set(sentCodes()).size).toBe(1);

    authn.advance(PAST_GRACE_MS);
    await expect(rotate(app, USER_A)).resolves.toMatchObject({
      outcome: "applied",
      pair: authn.committedPair(USER_A.refreshToken),
    });
  });

  it("sends the saved code again while requests do not reach the server, across a restart", async () => {
    const first = host();
    await signIn(first, USER_A);
    authn.faults.push("unreachable", "unreachable");

    await rotate(first, USER_A);
    await rotate(first, USER_A);
    await expect(rotate(host(), USER_A)).resolves.toMatchObject({
      outcome: "applied",
    });

    expect(authn.sent).toHaveLength(3);
    expect(new Set(sentCodes()).size).toBe(1);
    expect(authn.sent[0]?.rotationCode).toMatch(ROTATION_CODE_SHAPE);
  });

  it("sends no refresh while the code cannot be saved, and refreshes once storage recovers", async () => {
    const app = host();
    await signIn(app, USER_A);
    storage.failing.add(`set ${ROTATION_CODE_KEY}`);

    await expect(rotate(app, USER_A)).resolves.toEqual({
      outcome: "refresh-network",
      pair: null,
      diskPressure: null,
      rejection: null,
    });
    expect(authn.sent).toEqual([]);
    expect(storedCredentials()).toMatchObject({ token: USER_A.token });

    storage.failing.clear();
    await expect(rotate(app, USER_A)).resolves.toMatchObject({
      outcome: "applied",
    });
  });

  it("sends no refresh while the saved code cannot be read, and then sends that same code", async () => {
    const app = host();
    await signIn(app, USER_A);
    authn.faults.push("unreachable");
    await rotate(app, USER_A);
    storage.failing.add(`get ${ROTATION_CODE_KEY}`);

    await expect(rotate(app, USER_A)).resolves.toMatchObject({
      outcome: "refresh-network",
    });
    expect(authn.sent).toHaveLength(1);
    expect(storedCredentials()).toMatchObject({ token: USER_A.token });

    storage.failing.clear();
    await expect(rotate(app, USER_A)).resolves.toMatchObject({
      outcome: "applied",
    });
    expect(authn.sent).toHaveLength(2);
    expect(new Set(sentCodes()).size).toBe(1);
  });

  it("rejects when the new pair cannot be saved, and applies the replayed pair on a retry past the grace window", async () => {
    const app = host();
    await signIn(app, USER_A);
    storage.failing.add(`set ${CREDENTIALS_KEY}`);

    await expect(rotate(app, USER_A)).rejects.toThrow(
      "native store unavailable",
    );
    expect(storedCredentials()).toMatchObject({ token: USER_A.token });

    storage.failing.clear();
    authn.advance(PAST_GRACE_MS);
    const retried = await rotate(app, USER_A);

    const committed = authn.committedPair(USER_A.refreshToken);
    expect(retried).toMatchObject({ outcome: "applied", pair: committed });
    expect(storedCredentials()).toMatchObject(committed);
    expect(authn.sent).toHaveLength(2);
    expect(new Set(sentCodes()).size).toBe(1);
  });

  it("applies the refresh and completes sign-out when the code cannot be deleted", async () => {
    const app = host();
    await signIn(app, USER_A);
    storage.failing.add(`remove ${ROTATION_CODE_KEY}`);

    await expect(rotate(app, USER_A)).resolves.toMatchObject({
      outcome: "applied",
    });
    await expect(app.tokenStore.delete(undefined)).resolves.toBeUndefined();

    expect(storedCredentials()).toBeNull();
    await expect(app.tokenStore.get()).resolves.toBeNull();
    expect(savedRotationCode()).toBe(authn.sent[0]?.rotationCode);
  });

  it("leaves no saved code after sign-out", async () => {
    const app = host();
    await signIn(app, USER_A);
    authn.faults.push("unreachable");
    await rotate(app, USER_A);
    expect(savedRotationCode()).toMatch(ROTATION_CODE_SHAPE);

    await app.tokenStore.delete(undefined);

    expect(storage.values.has(ROTATION_CODE_KEY)).toBe(false);
  });

  it.each([
    { clearing: "succeeds", clearingFails: false },
    { clearing: "fails", clearingFails: true },
  ])(
    "does not send one account's code with another account's token when clearing it $clearing",
    async ({ clearingFails }) => {
      const app = host();
      await signIn(app, USER_A);
      authn.faults.push("unreachable");
      await rotate(app, USER_A);
      if (clearingFails) {
        storage.failing.add(`remove ${ROTATION_CODE_KEY}`);
      }

      await signIn(app, USER_B);
      expect(savedRotationCode()).toBe(
        clearingFails ? authn.sent[0]?.rotationCode : null,
      );
      await expect(rotate(app, USER_B)).resolves.toMatchObject({
        outcome: "applied",
      });

      expect(authn.sent.map((request) => request.refreshToken)).toEqual([
        USER_A.refreshToken,
        USER_B.refreshToken,
      ]);
      expect(authn.sent[1]?.rotationCode).toMatch(ROTATION_CODE_SHAPE);
      expect(new Set(sentCodes()).size).toBe(2);
    },
  );

  it("applies a refresh from a server that ignores the rotation code", async () => {
    const app = host();
    await signIn(app, USER_A);
    authn.ignoresRotationCode = true;

    const result = await rotate(app, USER_A);

    const committed = authn.committedPair(USER_A.refreshToken);
    expect(result).toMatchObject({ outcome: "applied", pair: committed });
    expect(storedCredentials()).toMatchObject(committed);
  });

  it("reports a refused refresh as a rejected credential and keeps the stored login", async () => {
    const app = host();
    await signIn(app, USER_A);
    authn.faults.push("refuse");

    await expect(rotate(app, USER_A)).resolves.toEqual({
      outcome: "refresh-rejected-credential",
      pair: null,
      diskPressure: null,
      rejection: { kind: "credential", revocation: null },
    });
    expect(storedCredentials()).toMatchObject({ token: USER_A.token });
  });

  it.each([
    {
      change: "removed",
      apply: async (app: MobileRunnerHost) => {
        await app.tokenStore.delete(undefined);
      },
      outcome: "deleted",
    },
    {
      change: "replaced",
      apply: (app: MobileRunnerHost) => signIn(app, USER_B),
      outcome: "user-mismatch",
    },
  ])(
    "does not spend a login $change while its refresh is queued",
    async ({ apply, outcome }) => {
      const app = host();
      await signIn(app, USER_A);

      // Not yet committed, so the refresh still reads the old login and only
      // meets the change once it is queued behind it.
      const changing = apply(app);
      const rotating = rotate(app, USER_A);

      await changing;
      await expect(rotating).resolves.toMatchObject({ outcome });
      expect(authn.sent).toEqual([]);
      expect(storage.values.has(ROTATION_CODE_KEY)).toBe(false);
    },
  );
});

describe("MobileTokenStore rotation code in the legacy migration", () => {
  beforeEach(() => {
    authn.issue("family-legacy", LEGACY.refreshToken);
  });

  it("saves the code before the refresh, and recovers a lost reply on the next call", async () => {
    const tokenStore = host().tokenStore;
    authn.faults.push("drop-reply");

    await expect(tokenStore.migrateLegacyCredentials(LEGACY)).resolves.toBe(
      "retryable",
    );
    expect(storedCredentials()).toBeNull();

    authn.advance(PAST_GRACE_MS);
    await expect(tokenStore.migrateLegacyCredentials(LEGACY)).resolves.toBe(
      "committed",
    );

    expect(storedCredentials()).toMatchObject({
      ...authn.committedPair(LEGACY.refreshToken),
      user: { id: AUTHENTICATED_USER_FIXTURE_ID },
    });
    const code = authn.sent[0]?.rotationCode;
    expect(code).toMatch(ROTATION_CODE_SHAPE);
    const request: SentRefresh = {
      refreshToken: LEGACY.refreshToken,
      rotationCode: code ?? null,
      savedCode: code ?? null,
    };
    expect(authn.sent).toEqual([request, request]);
    expect(storage.values.has(ROTATION_CODE_KEY)).toBe(false);
  });

  it("is retryable and sends no refresh while the code cannot be saved", async () => {
    const tokenStore = host().tokenStore;
    storage.failing.add(`set ${ROTATION_CODE_KEY}`);

    await expect(tokenStore.migrateLegacyCredentials(LEGACY)).resolves.toBe(
      "retryable",
    );
    expect(authn.sent).toEqual([]);

    storage.failing.clear();
    await expect(tokenStore.migrateLegacyCredentials(LEGACY)).resolves.toBe(
      "committed",
    );
  });
});
