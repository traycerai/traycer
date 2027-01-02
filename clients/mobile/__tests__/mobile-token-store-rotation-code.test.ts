import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TokenRotateResult } from "@traycer-clients/shared/platform/runner-host";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { MobileRunnerHost } from "../src/mobile-runner-host";

const storage = vi.hoisted(() => ({
  values: new Map<string, string>(),
  /** Keys whose `set` rejects. */
  rejectedSets: new Set<string>(),
  /** Keys whose `set` resolves and stores nothing. */
  droppedSets: new Set<string>(),
  /** Keys that are listed but cannot be decrypted. */
  unreadable: new Set<string>(),
  /** Keys that stay unreadable however often they are written. */
  unreadableForGood: new Set<string>(),
  /** A keychain error as iOS can answer it, once: an empty key list. */
  emptyKeyList: false,
  /** The same, for these keys: `get` answers an empty value once. */
  emptyGets: new Set<string>(),
  /** How many more `get`s of a key fail before one succeeds. */
  failingGets: new Map<string, number>(),
}));

// capacitor-secure-storage-plugin 0.13.0, with the ways its Android half hides
// a keystore failure: a `set` can resolve having stored nothing, and an item
// that cannot be decrypted is listed, yet `get` and `remove` answer as if it
// did not exist. A `set` over it makes it readable again.
vi.mock("capacitor-secure-storage-plugin", () => {
  const readItem = (key: string): string => {
    const value = storage.values.get(key);
    if (
      value === undefined ||
      storage.unreadable.has(key) ||
      storage.unreadableForGood.has(key)
    ) {
      throw new Error("Item with given key does not exist");
    }
    return value;
  };
  return {
    SecureStoragePlugin: {
      keys: async () => {
        const empty = storage.emptyKeyList;
        storage.emptyKeyList = false;
        return { value: empty ? [] : [...storage.values.keys()] };
      },
      get: async ({ key }: { readonly key: string }) => {
        const failing = storage.failingGets.get(key) ?? 0;
        if (failing > 0) {
          storage.failingGets.set(key, failing - 1);
          throw new Error("Item with given key does not exist");
        }
        return { value: storage.emptyGets.delete(key) ? "" : readItem(key) };
      },
      set: async ({
        key,
        value,
      }: {
        readonly key: string;
        readonly value: string;
      }) => {
        if (storage.rejectedSets.has(key)) {
          throw new Error("native store unavailable");
        }
        if (!storage.droppedSets.has(key)) {
          storage.values.set(key, value);
          storage.unreadable.delete(key);
        }
        return { value: true };
      },
      remove: async ({ key }: { readonly key: string }) => {
        readItem(key);
        storage.values.delete(key);
        return { value: true };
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
type Fault = "unreachable" | "drop-reply" | "refuse" | "reauth";

interface SpentToken {
  readonly at: number;
  readonly familyId: string;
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
  // Sign-out and a new login overwrite the item with "".
  if (raw === undefined || raw === "") return null;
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
 * authn's refresh route: a refresh token is spent once. A repeat inside the
 * grace window gets the stored pair. After it, only a repeat with the rotation
 * code of the committing request is answered: the same refresh token, with a
 * newly signed access token.
 */
class FakeAuthn {
  readonly sent: SentRefresh[] = [];
  readonly faults: Fault[] = [];
  /** When each request in `sent` arrived. */
  readonly arrivedAt: number[] = [];
  ignoresRotationCode = false;
  private skippedMs = 0;
  private serial = 0;
  private delivered: TokenPair | null = null;
  private readonly live = new Map<string, string>();
  private readonly spent = new Map<string, SpentToken>();

  issue(familyId: string, refreshToken: string): void {
    this.live.set(refreshToken, familyId);
  }

  advance(ms: number): void {
    this.skippedMs += ms;
  }

  /** Includes the time the app spends waiting on its own timers. */
  private now(): number {
    return Date.now() + this.skippedMs;
  }

  /** The pair in the last reply that reached the app. */
  lastReply(): TokenPair {
    if (this.delivered === null) throw new Error("no refresh was answered");
    return this.delivered;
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
    this.arrivedAt.push(Date.now());
    const fault = this.faults.shift();
    if (fault === "unreachable") throw new TypeError("network is unreachable");
    if (fault === "refuse") return this.refusal();
    if (fault === "reauth") {
      return jsonResponse(
        401,
        { statusCode: 401, error: "Session expired", reason: "needs_reauth" },
        {},
      );
    }
    const pair = this.spend(body.refreshToken, rotationCode);
    if (fault === "drop-reply") throw new TypeError("the reply was lost");
    if (pair === null) return this.refusal();
    this.delivered = pair;
    return jsonResponse(200, pair, {});
  }

  private spend(
    refreshToken: string,
    rotationCode: string | null,
  ): TokenPair | null {
    const code = this.ignoresRotationCode ? null : rotationCode;
    const spent = this.spent.get(refreshToken);
    if (spent !== undefined) {
      if (this.now() - spent.at <= REPLAY_GRACE_MS) return spent.pair;
      if (code === null || code !== spent.rotationCode) return null;
      return {
        token: this.signAccessToken(spent.familyId),
        refreshToken: spent.pair.refreshToken,
      };
    }
    const familyId = this.live.get(refreshToken);
    if (familyId === undefined) return null;
    const pair: TokenPair = {
      token: this.signAccessToken(familyId),
      refreshToken: `${refreshToken}-next`,
    };
    this.live.set(pair.refreshToken, familyId);
    this.spent.set(refreshToken, {
      at: this.now(),
      familyId,
      rotationCode: code,
      pair,
    });
    return pair;
  }

  private signAccessToken(familyId: string): string {
    this.serial += 1;
    return accessToken(familyId, this.serial);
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
    webAppBaseUrl: null,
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
    appStorefront: null,
    deliveredNotifications: null,
    voiceAudio: null,
    hostPageView: null,
    webhookLinks: null,
    connectorAppLinks: null,
    connectorLinks: null,
  });
}

interface Login extends TokenPair {
  readonly userId: string;
  readonly familyId: string;
}

function login(userId: string, familyId: string): Login {
  return {
    userId,
    familyId,
    token: accessToken(familyId, 0),
    refreshToken: `refresh-${familyId}`,
  };
}

const USER_A = login("user-a", "family-a");
const USER_A_AGAIN = login("user-a", "family-a-again");
const USER_B = login("user-b", "family-b");

async function signIn(app: MobileRunnerHost, user: Login): Promise<void> {
  authn.issue(user.familyId, user.refreshToken);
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
  storage.rejectedSets.clear();
  storage.droppedSets.clear();
  storage.unreadable.clear();
  storage.unreadableForGood.clear();
  storage.emptyKeyList = false;
  storage.emptyGets.clear();
  storage.failingGets.clear();
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init: RequestInit | undefined) =>
      authn.fetch(input, init),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("MobileTokenStore rotation code", () => {
  it.each([
    {
      when: "in the same process, though the key list comes back empty once",
      restarts: false,
      arm: () => {
        storage.emptyKeyList = true;
      },
    },
    {
      when: "in the same process, though the code reads as empty once",
      restarts: false,
      arm: () => {
        storage.emptyGets.add(ROTATION_CODE_KEY);
      },
    },
    { when: "after an app restart", restarts: true, arm: () => undefined },
    {
      when: "after an app restart, though one read of the code fails",
      restarts: true,
      arm: () => {
        storage.failingGets.set(ROTATION_CODE_KEY, 1);
      },
    },
    {
      when: "after an app restart, though two reads of the code fail",
      restarts: true,
      arm: () => {
        storage.failingGets.set(ROTATION_CODE_KEY, 2);
      },
    },
    {
      when: "after an app restart, though the key list comes back empty once and saving a new code rejects",
      restarts: true,
      arm: () => {
        storage.emptyKeyList = true;
        storage.rejectedSets.add(ROTATION_CODE_KEY);
      },
    },
  ])(
    "applies the replay to a retry past the grace window after a lost reply, $when",
    async ({ restarts, arm }) => {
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
      const app = restarts ? host() : first;
      // The login is read first, so that what is armed meets the code's read.
      await app.tokenStore.get();
      arm();
      const retried = await rotate(app, USER_A);

      const replayed = authn.lastReply();
      expect(retried).toMatchObject({ outcome: "applied", pair: replayed });
      expect(storedCredentials()).toMatchObject(replayed);
      const code = authn.sent[0]?.rotationCode;
      expect(code).toMatch(ROTATION_CODE_SHAPE);
      const request: SentRefresh = {
        refreshToken: USER_A.refreshToken,
        rotationCode: code ?? null,
        savedCode: code ?? null,
      };
      expect(authn.sent).toEqual([request, request]);
    },
  );

  it("applies a retry inside the grace window while the saved code cannot be decrypted", async () => {
    const first = host();
    await signIn(first, USER_A);
    authn.faults.push("drop-reply");
    await rotate(first, USER_A);
    // Late enough that a long wait for the code would miss the window.
    authn.advance(REPLAY_GRACE_MS - 1_500);
    storage.unreadable.add(ROTATION_CODE_KEY);

    const retried = await rotate(host(), USER_A);

    expect(retried).toMatchObject({
      outcome: "applied",
      pair: authn.lastReply(),
    });
  });

  it.each([
    {
      failure: "rejects",
      arm: () => {
        storage.rejectedSets.add(ROTATION_CODE_KEY);
      },
    },
    {
      failure: "stores nothing",
      arm: () => {
        storage.droppedSets.add(ROTATION_CODE_KEY);
      },
    },
  ])(
    "saves the code on a later refresh when its first save $failure, so a restart recovers a lost reply",
    async ({ arm }) => {
      const app = host();
      await signIn(app, USER_A);
      authn.faults.push("unreachable", "drop-reply");
      arm();
      await rotate(app, USER_A);
      storage.rejectedSets.clear();
      storage.droppedSets.clear();
      await rotate(app, USER_A);

      authn.advance(PAST_GRACE_MS);
      const retried = await rotate(host(), USER_A);

      expect(retried).toMatchObject({
        outcome: "applied",
        pair: authn.lastReply(),
      });
      expect(authn.sent[0]?.savedCode).toBeNull();
      expect(authn.sent).toHaveLength(3);
      expect(new Set(sentCodes()).size).toBe(1);
      expect(sentCodes()[0]).toMatch(ROTATION_CODE_SHAPE);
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
    const retried = await rotate(app, USER_A);
    expect(retried).toMatchObject({
      outcome: "applied",
      pair: authn.lastReply(),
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

  it.each([
    {
      failure: "silently drops every write",
      arm: () => {
        storage.droppedSets.add(CREDENTIALS_KEY);
        storage.droppedSets.add(ROTATION_CODE_KEY);
      },
    },
    {
      failure: "rejects every write of the code",
      arm: () => {
        storage.rejectedSets.add(ROTATION_CODE_KEY);
      },
    },
  ])(
    "goes on refreshing, and recovers a lost reply in the same process, while storage $failure",
    async ({ arm }) => {
      const app = host();
      await signIn(app, USER_A);
      await rotate(app, USER_A);
      const stale = savedRotationCode();
      arm();
      const latest = (): Login => ({ ...USER_A, ...authn.lastReply() });

      for (let refresh = 0; refresh < 3; refresh += 1) {
        await expect(rotate(app, latest())).resolves.toMatchObject({
          outcome: "applied",
        });
      }
      const unanswered = latest();
      authn.faults.push("drop-reply");
      await expect(rotate(app, unanswered)).resolves.toMatchObject({
        outcome: "refresh-network",
      });
      authn.advance(PAST_GRACE_MS);
      const retried = await rotate(app, unanswered);

      expect(retried).toMatchObject({
        outcome: "applied",
        pair: authn.lastReply(),
      });
      // One code for each token spent, and the retry repeats the last one.
      expect(authn.sent).toHaveLength(6);
      expect(new Set(sentCodes()).size).toBe(5);
      expect(sentCodes()[5]).toMatch(ROTATION_CODE_SHAPE);
      expect(sentCodes()[5]).toBe(sentCodes()[4]);
      expect(savedRotationCode()).toBe(stale);
    },
  );

  it("applies every refresh, sent within a second, while the code cannot be read however often it is written", async () => {
    const app = host();
    await signIn(app, USER_A);
    storage.values.set(ROTATION_CODE_KEY, "");
    storage.unreadableForGood.add(ROTATION_CODE_KEY);
    let user = USER_A;

    for (let refresh = 0; refresh < 4; refresh += 1) {
      const calledAt = Date.now();
      await expect(rotate(app, user)).resolves.toMatchObject({
        outcome: "applied",
      });
      expect(authn.arrivedAt[refresh]).toBeLessThanOrEqual(calledAt + 1_000);
      user = { ...USER_A, ...authn.lastReply() };
    }
  });

  it("sends a new code with the next token while the spent token's code is still saved", async () => {
    const app = host();
    await signIn(app, USER_A);
    await rotate(app, USER_A);
    expect(savedRotationCode()).toBe(authn.sent[0]?.rotationCode);

    await expect(
      rotate(app, { ...USER_A, ...authn.lastReply() }),
    ).resolves.toMatchObject({ outcome: "applied" });

    expect(authn.sent[1]?.rotationCode).toMatch(ROTATION_CODE_SHAPE);
    expect(new Set(sentCodes()).size).toBe(2);
  });

  it("rejects when the new pair cannot be saved, and applies the replay on a retry past the grace window", async () => {
    const app = host();
    await signIn(app, USER_A);
    storage.rejectedSets.add(CREDENTIALS_KEY);

    await expect(rotate(app, USER_A)).rejects.toThrow(
      "native store unavailable",
    );
    expect(storedCredentials()).toMatchObject({ token: USER_A.token });

    storage.rejectedSets.clear();
    authn.advance(PAST_GRACE_MS);
    const retried = await rotate(app, USER_A);

    const replayed = authn.lastReply();
    expect(retried).toMatchObject({ outcome: "applied", pair: replayed });
    expect(storedCredentials()).toMatchObject(replayed);
    expect(authn.sent).toHaveLength(2);
    expect(new Set(sentCodes()).size).toBe(1);
  });

  it("keeps the code when the new pair is silently not stored, so a restart past the grace window recovers", async () => {
    const first = host();
    await signIn(first, USER_A);
    storage.droppedSets.add(CREDENTIALS_KEY);

    await expect(rotate(first, USER_A)).resolves.toMatchObject({
      outcome: "applied",
    });
    expect(storedCredentials()).toMatchObject({
      token: USER_A.token,
      refreshToken: USER_A.refreshToken,
    });

    storage.droppedSets.clear();
    authn.advance(PAST_GRACE_MS);
    const retried = await rotate(host(), USER_A);

    const replayed = authn.lastReply();
    expect(retried).toMatchObject({ outcome: "applied", pair: replayed });
    expect(storedCredentials()).toMatchObject(replayed);
    expect(authn.sent).toHaveLength(2);
    expect(new Set(sentCodes()).size).toBe(1);
  });

  it("keeps the old login's code when a new sign-in cannot be saved", async () => {
    const app = host();
    await signIn(app, USER_A);
    authn.faults.push("drop-reply");
    await rotate(app, USER_A);
    storage.rejectedSets.add(CREDENTIALS_KEY);
    await expect(signIn(app, USER_B)).rejects.toThrow(
      "native store unavailable",
    );
    storage.rejectedSets.clear();

    authn.advance(PAST_GRACE_MS);

    await expect(rotate(app, USER_A)).resolves.toMatchObject({
      outcome: "applied",
    });
  });

  it("completes sign-out when the code cannot be cleared", async () => {
    const app = host();
    await signIn(app, USER_A);
    authn.faults.push("unreachable");
    await rotate(app, USER_A);
    storage.rejectedSets.add(ROTATION_CODE_KEY);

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

    expect(savedRotationCode()).toBeNull();
  });

  it.each([
    {
      recovery: "the same account signs in after a restart",
      restarts: true,
      signsOut: false,
      next: USER_A_AGAIN,
    },
    {
      recovery: "another account signs in over the login still held",
      restarts: false,
      signsOut: false,
      next: USER_B,
    },
    {
      recovery: "the person signs out and in again",
      restarts: false,
      signsOut: true,
      next: USER_A_AGAIN,
    },
  ])(
    "refreshes again after the keystore key is replaced, once $recovery",
    async ({ restarts, signsOut, next }) => {
      const first = host();
      await signIn(first, USER_A);
      authn.faults.push("unreachable");
      await rotate(first, USER_A);
      // Nothing written under the old key can be decrypted again.
      for (const key of storage.values.keys()) storage.unreadable.add(key);

      const app = restarts ? host() : first;
      if (signsOut) await app.tokenStore.delete(undefined);
      await signIn(app, next);

      await expect(rotate(app, next)).resolves.toMatchObject({
        outcome: "applied",
      });
    },
  );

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
      if (clearingFails) storage.droppedSets.add(ROTATION_CODE_KEY);

      await signIn(app, USER_B);
      storage.droppedSets.clear();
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

    const reply = authn.lastReply();
    expect(result).toMatchObject({ outcome: "applied", pair: reply });
    expect(storedCredentials()).toMatchObject(reply);
  });

  it("remembers explicit reauth across a restart while keeping local access and accepting the next login", async () => {
    const app = host();
    await signIn(app, USER_A);
    authn.faults.push("reauth");
    const refused = await rotate(app, USER_A);
    expect(refused.outcome).toBe("refresh-rejected-credential");
    const restarted = host();
    expect(await rotate(restarted, USER_A)).toEqual(refused);
    expect(authn.sent).toHaveLength(1);
    expect(storedCredentials()).toMatchObject({ token: USER_A.token });
    await signIn(restarted, USER_A_AGAIN);
    expect((await rotate(restarted, USER_A_AGAIN)).outcome).toBe("applied");
    expect(authn.sent).toHaveLength(2);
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
      ...authn.lastReply(),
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
    expect(savedRotationCode()).toBe(code);
  });

  it("commits when the code cannot be saved", async () => {
    const tokenStore = host().tokenStore;
    storage.rejectedSets.add(ROTATION_CODE_KEY);

    await expect(tokenStore.migrateLegacyCredentials(LEGACY)).resolves.toBe(
      "committed",
    );

    expect(authn.sent).toHaveLength(1);
    expect(sentCodes()[0]).toMatch(ROTATION_CODE_SHAPE);
    expect(savedRotationCode()).toBeNull();
  });
});
