// The stored sign-in of a web address, driven through the real slot, refresh and
// token store. Only the network (`fetch`), Web Locks and the browser globals are
// doubled. One "tab" is one fresh module graph over the same storage.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { unsignedJwt } from "../../../test-fixtures/unsigned-jwt";
import type { WebSessionRecord } from "../record";
import {
  installWebLocks,
  installTabs,
  installWebPage,
  local,
  reload,
  storageEvent,
  Tab,
} from "./web-page";

const KEY = "traycer-web-session";

interface Sent {
  readonly refreshToken: string;
  readonly rotationCode: string;
}
const sent: Sent[] = [];

function serve(answer: () => Response | Promise<Response>): void {
  vi.stubGlobal("fetch", async (_input: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return answer();
  });
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

const rotatedPair = (): Response =>
  json(200, { token: "token-2", refreshToken: "refresh-2" });
const refused = (): Response =>
  json(401, { statusCode: 401, error: "Unauthorized" });
const offline = (): Response => {
  throw new TypeError("offline");
};

const USER = { id: "user-1", email: "", name: "" };
const EXPECTED = { userId: "user-1", token: "token-1" };

function record(token: string, userId: string): WebSessionRecord {
  return {
    v: 1,
    session: {
      token,
      refreshToken: `refresh-of-${token}`,
      savedAt: "2026-01-01T00:00:00.000Z",
      user: { ...USER, id: userId },
      rotationCode: null,
    },
  };
}

function seed(value: unknown): void {
  local.setItem(KEY, JSON.stringify(value));
}

function stored() {
  return JSON.parse(local.getItem(KEY) ?? "null");
}

async function openTab() {
  vi.resetModules();
  const { WebTokenStore } = await import("../web-token-store");
  const { SlotTooNewError } = await import("../record");
  return {
    store: new WebTokenStore("https://authn.test"),
    SlotTooNewError,
  };
}

beforeEach(() => {
  installWebPage();
  sent.length = 0;
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("refresh across tabs", () => {
  it("spends the pair once when two tabs refresh together", async () => {
    seed(record("token-1", "user-1"));
    serve(rotatedPair);
    const first = await openTab();
    const second = await openTab();

    const results = await Promise.all([
      first.store.rotate(EXPECTED),
      second.store.rotate(EXPECTED),
    ]);

    expect(results.map((result) => result.outcome)).toEqual([
      "applied",
      "superseded",
    ]);
    expect(results.map((result) => result.pair?.token)).toEqual([
      "token-2",
      "token-2",
    ]);
    expect(sent).toHaveLength(1);
  });

  it("sends the code of a tab that died mid-refresh again", async () => {
    seed(record("token-1", "user-1"));
    const reached = Promise.withResolvers<void>();
    const stalled = Promise.withResolvers<Response>();
    serve(() => {
      reached.resolve();
      return stalled.promise;
    });
    const first = (await openTab()).store.rotate(EXPECTED);
    await reached.promise;

    // The dead tab's lock goes with it.
    installWebLocks();
    serve(rotatedPair);
    const next = await (await openTab()).store.rotate(EXPECTED);

    stalled.reject(new TypeError("offline"));
    await first;
    expect(next.outcome).toBe("applied");
    expect(sent[1].rotationCode).toBe(sent[0].rotationCode);
    expect(sent[0].rotationCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(stored().session.rotationCode).toBeNull();
  });

  it("lets a sign-out through between two offline attempts", async () => {
    seed(record("token-1", "user-1"));
    serve(offline);
    const { store } = await openTab();

    expect((await store.rotate(EXPECTED)).outcome).toBe("refresh-network");
    await store.delete(undefined);

    expect((await store.rotate(EXPECTED)).outcome).toBe("deleted");
    expect(stored()).toEqual({ v: 1, session: null });
    expect(sent).toHaveLength(1);
  });

  it("copies unknown fields through a rotation", async () => {
    const seeded = record("token-1", "user-1");
    seed({
      ...seeded,
      later: "top",
      session: { ...seeded.session, later: "inner" },
    });
    serve(rotatedPair);

    await (await openTab()).store.rotate(EXPECTED);

    expect(stored()).toMatchObject({
      later: "top",
      session: { later: "inner", token: "token-2" },
    });
  });
});

describe("rotate outcomes", () => {
  it.each([
    ["the sign-in server's own 401", refused],
    [
      "the sign-in server's own 400",
      () => json(400, { statusCode: 400, error: "Bad request" }),
    ],
    [
      "the sign-in server's own 403",
      () => json(403, { statusCode: 403, error: "Forbidden" }),
    ],
  ])("ends the session on %s", async (_name, answer) => {
    seed(record("token-1", "user-1"));
    serve(answer);

    const result = await (await openTab()).store.rotate(EXPECTED);

    expect(result.outcome).toBe("deleted");
    expect(stored()).toEqual({ v: 1, session: null });
  });

  it.each([
    ["an empty 404", () => new Response("", { status: 404 })],
    [
      "a gateway's 400 page",
      () => new Response("<p>Bad request</p>", { status: 400 }),
    ],
    ["a bare 401", () => json(401, {})],
    [
      "a framework 401",
      () =>
        json(401, { statusCode: 401, error: "Unauthorized", message: "Proxy" }),
    ],
    [
      "a mismatched status",
      () => json(400, { statusCode: 401, error: "Unauthorized" }),
    ],
  ])("keeps the pair and retries after %s", async (_label, answer) => {
    seed(record("token-1", "user-1"));
    serve(answer);

    const result = await (await openTab()).store.rotate(EXPECTED);

    expect(result.outcome).toBe("refresh-network");
    expect(stored().session.token).toBe("token-1");
    serve(rotatedPair);
    await (await openTab()).store.rotate(EXPECTED);
    expect(stored().session.token).toBe("token-2");
    expect(sent[1].rotationCode).toBe(sent[0].rotationCode);
  });

  it("keeps the pair and the code when the new pair cannot be read", async () => {
    seed(record("token-1", "user-1"));
    serve(() => new Response("not json", { status: 200 }));
    const { store } = await openTab();

    expect((await store.rotate(EXPECTED)).outcome).toBe("refresh-network");
    await store.rotate(EXPECTED);

    expect(stored().session.token).toBe("token-1");
    expect(sent[1].rotationCode).toBe(sent[0].rotationCode);
  });

  it("leaves another sign-in alone when the old pair is refused", async () => {
    seed(record("token-1", "user-1"));
    serve(() => {
      seed(record("token-other", "user-2"));
      return refused();
    });

    const result = await (await openTab()).store.rotate(EXPECTED);

    expect(result.outcome).toBe("user-mismatch");
    expect(stored()).toEqual(record("token-other", "user-2"));
  });
});

describe("a full storage", () => {
  /** From now on no write may make an entry longer, as a full browser refuses. */
  function fill(errorName: string): void {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => local.getItem(key),
      setItem: (key: string, value: string) => {
        if (value.length > (local.getItem(key) ?? "").length) {
          throw new DOMException("full", errorName);
        }
        local.setItem(key, value);
      },
    });
  }

  it.each([
    ["QuotaExceededError"],
    // Older Firefox.
    ["NS_ERROR_DOM_QUOTA_REACHED"],
  ])(
    "keeps the sign-in it cannot renew, sends nothing, and renews once there is room (%s)",
    async (errorName) => {
      seed(record("token-1", "user-1"));
      serve(rotatedPair);
      const { store } = await openTab();
      fill(errorName);

      expect((await store.rotate(EXPECTED)).outcome).toBe("disk-full");
      expect(sent).toEqual([]);
      expect(stored()).toEqual(record("token-1", "user-1"));

      vi.stubGlobal("localStorage", local);
      expect((await store.rotate(EXPECTED)).outcome).toBe("applied");
    },
  );

  it("does not hide another storage failure", async () => {
    seed(record("token-1", "user-1"));
    const { store } = await openTab();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => local.getItem(key),
      setItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });

    await expect(store.rotate(EXPECTED)).rejects.toThrow("denied");
  });

  it("adopts the person who signed in since", async () => {
    seed(record("token-other", "user-2"));
    const { store } = await openTab();
    fill("QuotaExceededError");

    const result = await store.rotate(EXPECTED);

    expect(result.outcome).toBe("user-mismatch");
    expect(result.pair?.token).toBe("token-other");
  });

  it("still signs out after a renewal it refused", async () => {
    seed(record("token-1", "user-1"));
    const { store } = await openTab();
    fill("QuotaExceededError");
    await store.rotate(EXPECTED);

    expect((await store.deleteIfAccount("user-1", "token-1")).kind).toBe(
      "deleted",
    );
    expect(stored()).toEqual({ v: 1, session: null });
  });
});

describe("deletes", () => {
  it("leaves a sign-in that the caller did not name", async () => {
    seed(record("token-1", "user-1"));
    const { store } = await openTab();

    expect(await store.delete("token-0")).toBe("kept");
    // A page that held nothing when it asked.
    expect(await store.delete(null)).toBe("kept");
    expect(await store.deleteIfToken("token-0")).toBe("kept");
    expect(await store.deleteIfAccount("user-2", "token-1")).toMatchObject({
      kind: "kept",
    });
    expect(stored()).toEqual(record("token-1", "user-1"));
  });
});

describe("a sign-out the person confirmed", () => {
  const family = (familyId: string, iat: number): string =>
    unsignedJwt({ familyId, iat });
  const HELD = family("family-a", 1);
  const RENEWED = family("family-a", 2);
  const NEXT = family("family-b", 1);
  const EXPECTED_HELD = { userId: "user-1", token: HELD };
  const signedOut = { v: 1, session: null };

  async function newTab() {
    const tab = new Tab();
    const { store } = await tab.run(openTab);
    return {
      tab,
      signOut: () => tab.run(() => store.deleteIfAccount("user-1", HELD)),
      renew: () => tab.run(() => store.rotate(EXPECTED_HELD)),
      signIn: (userId: string) =>
        tab.run(() =>
          store.signIn(
            { token: NEXT, refreshToken: "refresh-b" },
            { ...USER, id: userId },
          ),
        ),
    };
  }

  /** A renewal that holds the lock until `answer` is called. */
  async function renewalUnderWay() {
    const reached = Promise.withResolvers<void>();
    const held = Promise.withResolvers<Response>();
    serve(() => {
      reached.resolve();
      return held.promise;
    });
    const renewal = (await newTab()).renew();
    await reached.promise;
    return {
      renewal,
      answer: () =>
        held.resolve(json(200, { token: RENEWED, refreshToken: "refresh-2" })),
    };
  }

  /** `tab` sees nothing from just before the new sign-in is stored. */
  function missesTheNewSignIn(tab: Tab): void {
    const write = local.setItem.bind(local);
    const written = vi.spyOn(local, "setItem");
    written.mockImplementation((key, value) => {
      if (value.includes(NEXT)) {
        tab.fallBehind();
        written.mockRestore();
      }
      write(key, value);
    });
  }

  beforeEach(() => {
    seed(record(HELD, "user-1"));
    installTabs();
  });

  it("ends the pair that a renewal under way stores before it", async () => {
    const one = await newTab();
    const { renewal, answer } = await renewalUnderWay();

    const signOut = one.signOut();
    answer();

    expect((await renewal).outcome).toBe("applied");
    expect(await signOut).toEqual({
      kind: "deleted",
      accountId: "user-1",
      token: RENEWED,
      refreshToken: "refresh-2",
    });
    expect(stored()).toEqual(signedOut);
  });

  it("leaves a renewal that comes after it nothing to send", async () => {
    serve(rotatedPair);
    const one = await newTab();
    const other = await newTab();

    const [signOut, renewal] = await Promise.all([
      one.signOut(),
      other.renew(),
    ]);

    expect(signOut.kind).toBe("deleted");
    expect(renewal.outcome).toBe("deleted");
    expect(sent).toEqual([]);
    expect(stored()).toEqual(signedOut);
  });

  it.each([
    ["another person's", "user-2"],
    ["the same person's", "user-1"],
  ])("keeps %s sign-in that was stored before it", async (_whose, userId) => {
    const one = await newTab();
    const other = await newTab();

    const [, signOut] = await Promise.all([
      other.signIn(userId),
      one.signOut(),
    ]);

    expect(signOut).toMatchObject({
      kind: "kept",
      credentials: { token: NEXT, user: { id: userId } },
    });
    expect(stored().session.token).toBe(NEXT);
  });

  // `localStorage` is not ordered with the lock, so a tab can act on a pair that
  // is no longer stored. These two say what that costs today.
  it("known: loses the new sign-in when it waited through a renewal and that sign-in, and sees only the renewal", async () => {
    const one = await newTab();
    const other = await newTab();
    const { renewal, answer } = await renewalUnderWay();
    missesTheNewSignIn(one.tab);

    const signIn = other.signIn("user-2");
    const signOut = one.signOut();
    answer();
    await Promise.all([renewal, signIn]);

    expect((await signOut).kind).toBe("deleted");
    expect(stored()).toEqual(signedOut);
  });

  it("known: loses the new sign-in when it comes right after it with the token from before a renewal", async () => {
    serve(() => json(200, { token: RENEWED, refreshToken: "refresh-2" }));
    const one = await newTab();
    const other = await newTab();
    await other.renew();
    missesTheNewSignIn(one.tab);
    await other.signIn("user-2");

    expect((await one.signOut()).kind).toBe("deleted");
    expect(stored()).toEqual(signedOut);
  });
});

describe("tabs the browser kept for Back", () => {
  it.each([
    ["a sign-out", { v: 1, session: null } satisfies WebSessionRecord, 1],
    ["another person's sign-in", record("token-2", "user-2"), 1],
    ["a renewal", record("token-2", "user-1"), 0],
  ])("are told of %s: %#", async (_write, next, messages) => {
    const posted = vi.fn();
    vi.stubGlobal(
      "BroadcastChannel",
      class {
        postMessage = posted;
        addEventListener(): void {}
      },
    );
    seed(record("token-1", "user-1"));
    vi.resetModules();
    const { withWebSessionRecord } = await import("../slot");

    await withWebSessionRecord(async (_current, publish) => publish(next));

    expect(posted).toHaveBeenCalledTimes(messages);
  });
});

describe("a newer build's record", () => {
  it("is never written over, and reloads the tab once", async () => {
    const newer = { v: 3, session: null };
    seed(newer);
    const { store, SlotTooNewError } = await openTab();

    await expect(store.get()).rejects.toBeInstanceOf(SlotTooNewError);
    await expect(
      store.signIn({ token: "token-1", refreshToken: "refresh-1" }, USER),
    ).rejects.toBeInstanceOf(SlotTooNewError);
    await expect(store.rotate(EXPECTED)).rejects.toBeInstanceOf(
      SlotTooNewError,
    );
    await expect(store.delete(undefined)).rejects.toBeInstanceOf(
      SlotTooNewError,
    );
    const reloaded = await openTab();
    await expect(reloaded.store.get()).rejects.toBeInstanceOf(
      reloaded.SlotTooNewError,
    );

    expect(stored()).toEqual(newer);
    expect(sent).toHaveLength(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // Listeners drop the person's computer passes on a sign-out.
  it("is not announced as a sign-out when another tab writes it", async () => {
    seed(record("token-1", "user-1"));
    const { store } = await openTab();
    const changes = vi.fn();
    store.subscribe(changes);

    seed({ ...record("token-2", "user-1"), v: 3 });
    storageEvent();

    expect(changes).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("credentialVersion", () => {
  it("is new on the line after this tab's write, and listeners hear it", async () => {
    const { store } = await openTab();
    const changes = vi.fn();
    store.subscribe(changes);
    const before = store.credentialVersion();

    await store.signIn({ token: "token-1", refreshToken: "refresh-1" }, USER);

    expect(store.credentialVersion()).toBe(before + 1);
    expect(changes).toHaveBeenCalledExactlyOnceWith({
      present: true,
      userId: "user-1",
      revision: before + 1,
    });
  });

  it("counts another tab's write before its event arrives", async () => {
    seed(record("token-1", "user-1"));
    const { store } = await openTab();
    const changes = vi.fn();
    store.subscribe(changes);
    const before = store.credentialVersion();

    seed(record("token-2", "user-1"));

    expect(store.credentialVersion()).toBe(before + 1);
    storageEvent();
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["from the Back button's cache", true, 1],
    ["a fresh load", false, 0],
  ])("tells listeners of a page shown %s", async (_from, persisted, times) => {
    seed(record("token-1", "user-1"));
    const { store } = await openTab();
    const changes = vi.fn();
    store.subscribe(changes);

    seed(record("token-2", "user-1"));
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));

    expect(changes).toHaveBeenCalledTimes(times);
  });

  it("does not move when only the retry code is written", async () => {
    seed(record("token-1", "user-1"));
    serve(offline);
    const { store } = await openTab();
    const changes = vi.fn();
    store.subscribe(changes);
    const before = store.credentialVersion();

    await store.rotate(EXPECTED);

    expect(stored().session.rotationCode).not.toBeNull();
    expect(store.credentialVersion()).toBe(before);
    expect(changes).not.toHaveBeenCalled();
  });
});
