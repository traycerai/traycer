// The stored sign-in of a web address, driven through the real slot, refresh and
// token store. Only the network (`fetch`), Web Locks and the browser globals are
// doubled. One "tab" is one fresh module graph over the same storage.
import { IDBFactory } from "fake-indexeddb";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { unsignedJwt } from "../../../test-fixtures/unsigned-jwt";
import type { WebSessionRecord } from "../record";
import {
  installWebLocks,
  installWebPage,
  local,
  reload,
  storageEvent,
  installTabs,
  slowDatabase,
  type BusyDatabase,
  type HeldDatabase,
  type SlowDatabase,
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

/** The stored record without the number of the write that stored it. */
function stored() {
  const record = JSON.parse(local.getItem(KEY) ?? "null");
  if (record !== null) delete record.seq;
  return record;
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
  vi.stubGlobal("indexedDB", new IDBFactory());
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

describe("a sign-out the person asked for", () => {
  const family = (familyId: string, iat: number): string =>
    unsignedJwt({ familyId, iat });
  const FIRST = family("family-a", 1);
  const RENEWED = family("family-a", 2);
  const EXPECTED_FIRST = { userId: "user-1", token: FIRST };
  const ENDED = "traycer-web-ended-family:";
  const signedOut = { v: 1, session: null };

  /** Starts a renewal in another tab. Its answer comes when `answer` is called. */
  async function renewalUnderWay() {
    const reached = Promise.withResolvers<void>();
    const held = Promise.withResolvers<Response>();
    serve(() => {
      reached.resolve();
      return held.promise;
    });
    const { store } = await openTab();
    const renewal = store.rotate(EXPECTED_FIRST);
    await reached.promise;
    return {
      renewal,
      answer: () =>
        held.resolve(json(200, { token: RENEWED, refreshToken: "refresh-2" })),
    };
  }

  it("ends the sign-in though a renewal under way is answered after it", async () => {
    seed(record(FIRST, "user-1"));
    const { store } = await openTab();
    const other = await renewalUnderWay();

    const signOut = store.deleteIfAccount("user-1", FIRST);
    // Before the lock is free: a tab closed here has still signed out.
    expect(await store.get()).toBeNull();
    other.answer();

    expect(await signOut).toMatchObject({
      kind: "deleted",
      accountId: "user-1",
    });
    expect((await other.renewal).outcome).toBe("deleted");
    expect(stored()).toEqual(signedOut);
  });

  it("does not wait for the answer of another tab's renewal", async () => {
    seed(record(FIRST, "user-1"));
    const { store } = await openTab();
    const other = await renewalUnderWay();

    const signOut = store.delete(FIRST);
    storageEvent(`${ENDED}family-a`);

    expect(await signOut).toBeUndefined();
    expect((await other.renewal).outcome).toBe("deleted");
    expect(stored()).toEqual(signedOut);
  });

  it("ends a pair that was renewed after the caller captured it", async () => {
    seed(record(RENEWED, "user-1"));
    const { store } = await openTab();

    expect(await store.deleteIfAccount("user-1", FIRST)).toMatchObject({
      kind: "deleted",
      token: RENEWED,
    });
    expect(stored()).toEqual(signedOut);
  });

  it("sends nothing for a renewal that comes after it", async () => {
    seed(record(FIRST, "user-1"));
    serve(rotatedPair);
    const first = await openTab();
    const second = await openTab();

    const [, renewal] = await Promise.all([
      first.store.delete(FIRST),
      second.store.rotate(EXPECTED_FIRST),
    ]);

    expect(renewal.outcome).toBe("deleted");
    expect(sent).toEqual([]);
  });

  it("holds against a tab that has not seen it and stores the old pair again", async () => {
    seed(record(FIRST, "user-1"));
    const before = local.getItem(KEY);
    const signingOut = await openTab();
    const stale = await openTab();
    await signingOut.store.delete(FIRST);

    const read = local.getItem.bind(local);
    const trailing = vi
      .spyOn(local, "getItem")
      .mockImplementation((key) => (key === KEY ? before : null));
    serve(() => {
      trailing.mockRestore();
      // The retry code went to the slot with the whole old pair.
      expect(read(KEY)).toContain(FIRST);
      return json(200, { token: RENEWED, refreshToken: "refresh-2" });
    });
    const renewal = await stale.store.rotate(EXPECTED_FIRST);

    expect(renewal.outcome).toBe("deleted");
    expect(await signingOut.store.get()).toBeNull();
    expect(stored()).toEqual(signedOut);
  });

  it.each([
    ["another person's", "user-2"],
    ["the same person's", "user-1"],
  ])("keeps %s newer sign-in", async (_whose, userId) => {
    const newer = record(family("family-b", 1), userId);
    seed(newer);
    const { store } = await openTab();

    expect(await store.deleteIfAccount("user-1", FIRST)).toMatchObject({
      kind: "kept",
      credentials: { user: { id: userId } },
    });
    expect(await store.delete(FIRST)).toBe("kept");
    expect(stored()).toEqual(newer);
  });

  it("leaves a sign-in that replaces it while it waits for the lock", async () => {
    seed(record(FIRST, "user-1"));
    const { store } = await openTab();
    const { withWebSessionRecord } = await import("../slot");
    const newer = record(family("family-b", 1), "user-2");
    const signingIn = Promise.withResolvers<void>();
    const signIn = withWebSessionRecord(async (_held, publish) => {
      await signingIn.promise;
      publish(newer);
    });

    const signOut = store.delete(FIRST);
    signingIn.resolve();
    await signIn;
    expect(await signOut).toBe("kept");

    expect(stored()).toEqual(newer);
    expect((await store.get())?.user.id).toBe("user-2");
  });

  it("notes only the family, for the last eight of them", async () => {
    const { store } = await openTab();
    local.setItem(`${ENDED}family-broken`, "not a number");
    for (let n = 1; n <= 10; n += 1) {
      await store.signIn(
        { token: family(`family-${n}`, 1), refreshToken: "refresh" },
        USER,
      );
      await store.delete(undefined);
    }

    const notes = Array.from({ length: local.length }, (_, i) => local.key(i))
      .filter((key) => key !== KEY)
      .map((key) => [key, local.getItem(key ?? "")]);
    expect(notes).toEqual(
      [3, 4, 5, 6, 7, 8, 9, 10].map((n) => [`${ENDED}family-${n}`, `${n}`]),
    );
  });

  it("leaves no note when the server, not the person, ended the sign-in", async () => {
    seed(record(FIRST, "user-1"));
    serve(refused);
    const { store } = await openTab();

    expect((await store.rotate(EXPECTED_FIRST)).outcome).toBe("deleted");

    expect(local.length).toBe(1);
    expect(stored()).toEqual(signedOut);
  });
});

describe("tabs that do not see each other's writes at once", () => {
  const family = (familyId: string, iat: number): string =>
    unsignedJwt({ familyId, iat });
  const OLD = family("family-a", 1);
  const OLD_RENEWED = family("family-a", 2);
  const NEW = family("family-b", 1);
  const signedOut = { v: 1, session: null };
  const renewed = (): Response =>
    json(200, { token: OLD_RENEWED, refreshToken: "refresh-2" });

  async function newTab() {
    const tab = new Tab();
    const { store } = await tab.run(openTab);
    return {
      tab,
      store,
      signIn: (token: string, userId: string) =>
        tab.run(() =>
          store.signIn(
            { token, refreshToken: `refresh-of-${token}` },
            { ...USER, id: userId },
          ),
        ),
      signOut: () => tab.run(() => store.deleteIfAccount("user-1", OLD)),
      signOutOf: (token: string) => tab.run(() => store.delete(token)),
      renew: () =>
        tab.run(() => store.rotate({ userId: "user-1", token: OLD })),
      get: () => tab.run(() => store.get()),
    };
  }

  let database: SlowDatabase;

  beforeEach(() => {
    database = slowDatabase();
    vi.stubGlobal("indexedDB", database.factory);
    installTabs();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Sets the computer's clock. Timers go on. */
  function clockAt(time: string): void {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(`2026-01-01T${time}Z`);
  }

  /** From the next record `tab` stores, the database is slow. */
  function slowAfterNextStore(tab: Tab) {
    const held = Promise.withResolvers<HeldDatabase>();
    tab.refuse = (key) => {
      if (key !== KEY) return;
      tab.refuse = () => undefined;
      held.resolve(database.hold());
    };
    return held.promise;
  }

  async function note() {
    const { readSlotNote } = await import("../browser-key");
    return readSlotNote();
  }

  it("signs out when the storage is full", async () => {
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const other = await newTab();
    const size = (): number =>
      [...local.entries()].flat().reduce((sum, text) => sum + text.length, 0);
    const full = size();
    one.tab.refuse = (key, value) => {
      const before = local.getItem(key);
      const grows =
        value.length - (before === null ? -key.length : before.length);
      if (size() + grows > full) {
        throw new DOMException("full", "QuotaExceededError");
      }
    };

    expect((await one.signOut()).kind).toBe("deleted");

    expect(stored()).toEqual(signedOut);
    expect(await other.get()).toBeNull();
    // Emptying the slot made room for the note against a stale tab.
    expect(local.getItem("traycer-web-ended-family:family-a")).not.toBeNull();
  });

  it("stores nothing old again in a renewal that starts behind a sign-out", async () => {
    serve(offline);
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const behind = await newTab();
    behind.tab.fallBehind();
    await one.signOut();

    expect((await behind.renew()).outcome).toBe("deleted");

    expect(sent).toEqual([]);
    expect(stored()).toEqual(signedOut);
  });

  it.each([
    "the renewing tab, once it sees the sign-out",
    "a tab opened later",
  ])(
    "takes the tokens out in %s when the signing-out tab closed",
    async (which) => {
      const reached = Promise.withResolvers<void>();
      const held = Promise.withResolvers<Response>();
      serve(() => {
        reached.resolve();
        return held.promise;
      });
      const closing = await newTab();
      await closing.signIn(OLD, "user-1");
      const renewing = await newTab();
      const renewal = renewing.renew();
      await reached.promise;
      renewing.tab.fallBehind();
      void closing.signOut();
      closing.tab.isClosed = true;
      held.resolve(renewed());
      await renewal;
      expect(stored().session.token).toBe(OLD_RENEWED);

      if (which === "a tab opened later") {
        renewing.tab.isClosed = true;
        await newTab();
      } else {
        renewing.tab.catchUp();
      }

      await vi.waitFor(() => expect(stored()).toEqual(signedOut));
    },
  );

  it.each([
    ["another person's", "user-2"],
    ["the same person's", "user-1"],
  ])("keeps %s new sign-in that it sees late", async (_whose, userId) => {
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const other = await newTab();
    one.tab.fallBehind();
    await other.signIn(NEW, userId);

    const signOut = one.signOut();
    setTimeout(() => one.tab.catchUp(), 11);

    expect(await signOut).toMatchObject({
      kind: "kept",
      credentials: { token: NEW, user: { id: userId } },
    });
    expect((await other.get())?.token).toBe(NEW);
  });

  it("writes nothing over a new sign-in that it does not come to see", async () => {
    serve(renewed);
    clockAt("12:10:00");
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const renewing = await newTab();
    const other = await newTab();
    one.tab.fallBehind();
    renewing.tab.fallBehind();
    // The clock was fast, and is set right between the sign-ins and while the
    // tabs wait: nothing may go by it.
    clockAt("12:00:00");
    await other.signIn(NEW, "user-2");
    setTimeout(() => clockAt("11:00:00"), 100);

    expect(await one.signOut()).toEqual({ kind: "kept", credentials: null });
    expect((await renewing.renew()).outcome).toBe("deleted");

    expect(sent).toEqual([]);
    expect(stored().session.token).toBe(NEW);
  });

  it("keeps a new sign-in when the note of an earlier sign-out lands late", async () => {
    serve(offline);
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const behind = await newTab();
    const other = await newTab();
    behind.tab.fallBehind();
    const slow = slowAfterNextStore(one.tab);
    // Gives its note up after a second, and lets go of the lock.
    await one.signOut();
    const held = await slow;
    held.resume();
    await other.signIn(NEW, "user-2");
    held.release();
    // Starts after the late write, so that is done by now.
    await other.get();
    await other.tab.run(note);

    await behind.renew();

    expect(stored().session.token).toBe(NEW);
    expect((await other.get())?.token).toBe(NEW);
  });

  it("drops a renewal's late note, whose number is higher than a newer sign-in's", async () => {
    serve(renewed);
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const slow = slowAfterNextStore(one.tab);
    await one.renew();
    const held = await slow;
    held.resume();
    // A build without numbers signs somebody in, and a renewal numbers that.
    seed(record(NEW, "user-1"));
    serve(offline);
    const other = await newTab();
    await other.tab.run(() =>
      other.store.rotate({ userId: "user-1", token: NEW }),
    );
    held.release();
    await other.tab.run(note);

    expect(await other.signOutOf(NEW)).toBeUndefined();
    expect(stored()).toEqual(signedOut);
  });

  it("keeps a sign-in whose number a given-up sign-out had used", async () => {
    serve(offline);
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const other = await newTab();
    const behind = await newTab();
    other.tab.fallBehind();
    behind.tab.fallBehind();
    const slow = slowAfterNextStore(one.tab);
    await one.signOut();
    const held = await slow;
    held.resume();
    // The late note starts before the sign-in's own.
    other.tab.refuse = (key) => {
      if (key === KEY) held.release();
    };
    await other.signIn(NEW, "user-2");

    await behind.renew();

    expect(stored().session.token).toBe(NEW);
  });

  it("undoes a note under way when it is given up", async () => {
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const before = await note();
    const busy = Promise.withResolvers<BusyDatabase>();
    one.tab.refuse = (key) => {
      if (key === KEY) {
        one.tab.refuse = () => undefined;
        void database.keepBusy().then(busy.resolve);
      }
    };
    await one.signOut();
    await (await busy.promise).end();

    expect(await note()).toEqual(before);
  });

  it("keeps a sign-in when a tab that closed had stored another under its number", async () => {
    const THIRD = family("family-c", 1);
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const other = await newTab();
    other.tab.fallBehind();
    // Stored under the next number, and never noted.
    seed({ ...record(NEW, "user-1"), seq: 2 });
    const behind = await newTab();
    behind.tab.fallBehind();
    await other.signIn(THIRD, "user-2");

    expect(await behind.signOutOf(NEW)).toBe("kept");
    expect(stored().session.token).toBe(THIRD);
  });

  it("takes a sign-in out that a crash brought back after its sign-out", async () => {
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const flushed = local.getItem(KEY) ?? "";
    await one.signOut();
    local.clear();
    local.setItem(KEY, flushed);

    const restarted = await newTab();

    await vi.waitFor(() => expect(stored()).toEqual(signedOut));
    expect(await restarted.get()).toBeNull();
  });

  it("signs in, renews and signs out with no answer from the database", async () => {
    serve(renewed);
    const one = await newTab();
    vi.stubGlobal("indexedDB", undefined);
    await one.signIn(OLD, "user-1");
    expect((await one.renew()).outcome).toBe("applied");
    vi.stubGlobal("indexedDB", database.factory);

    expect((await one.signOut()).kind).toBe("deleted");
    expect(stored()).toEqual(signedOut);
  });

  it("goes on with a sign-in whose tab closed before it was noted", async () => {
    serve(renewed);
    const one = await newTab();
    await one.signIn(NEW, "user-2");
    const { withWebSessionRecord } = await one.tab.run(() => import("../slot"));
    await one.tab.run(() =>
      withWebSessionRecord(async (_held, publish) =>
        publish({ v: 1, session: null }),
      ),
    );
    const slow = slowAfterNextStore(one.tab);
    await one.signIn(OLD, "user-1");
    (await slow).resume();
    const other = await newTab();

    expect((await other.renew()).outcome).toBe("applied");
    expect((await other.signOut()).kind).toBe("deleted");
    expect(stored()).toEqual(signedOut);
  });

  it("renews and signs out a sign-in stored by a build without numbers", async () => {
    serve(renewed);
    const one = await newTab();
    await one.signIn(NEW, "user-2");
    // Its time is older than everything here, and must not matter.
    seed(record(OLD, "user-1"));

    expect((await one.renew()).outcome).toBe("applied");
    expect(stored().session.token).toBe(OLD_RENEWED);
    seed(record(OLD, "user-1"));
    expect((await one.signOut()).kind).toBe("deleted");
    expect(stored()).toEqual(signedOut);
  });

  it("goes on with the older pair of a sign-in that a crash brought back", async () => {
    serve(renewed);
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const flushed = local.getItem(KEY) ?? "";
    await one.renew();
    local.setItem(KEY, flushed);
    const restarted = await newTab();

    expect((await restarted.renew()).outcome).toBe("applied");
    local.setItem(KEY, flushed);
    expect((await restarted.signOut()).kind).toBe("deleted");
  });

  it("does not spend a pair that another tab has just renewed", async () => {
    serve(renewed);
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const next = await newTab();
    next.tab.fallBehind();
    // Nobody waits for the lock meanwhile.
    await one.renew();

    const renewal = next.renew();
    setTimeout(() => next.tab.catchUp(), 100);

    expect((await renewal).outcome).toBe("superseded");
    expect(sent).toHaveLength(1);
  });

  it("does not hold the lock while a sign-in waits for the key", async () => {
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const other = await newTab();
    const held = database.hold();
    const signIn = one.signIn(NEW, "user-2");
    held.resume();

    expect((await other.signOut()).kind).toBe("deleted");
    held.release();
    await signIn;
    expect(stored().session.token).toBe(NEW);
  });

  it("stops a renewal of its own tab", async () => {
    const reached = Promise.withResolvers<void>();
    serve(() => {
      reached.resolve();
      return new Promise<Response>(() => undefined);
    });
    const one = await newTab();
    await one.signIn(OLD, "user-1");
    const renewal = one.renew();
    await reached.promise;

    expect((await one.signOut()).kind).toBe("deleted");
    expect((await renewal).outcome).toBe("deleted");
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
    storageEvent(KEY);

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
    storageEvent(KEY);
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
