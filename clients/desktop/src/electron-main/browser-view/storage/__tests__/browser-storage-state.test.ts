import type { Cookie, CookiesSetDetails } from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  BrowserPrimaryProfileSnapshotCoordinator,
  browserJarCookies,
  cookieKeyId,
  captureBrowserPrimaryProfile,
  clearBrowserSite,
  mergeObservedProfileCookies,
  type BrowserPrimaryProfileCaptureDependencies,
  type BrowserPrimaryProfileOriginSnapshot,
  type BrowserStorageCaptureWebContents,
  type BrowserStorageSession,
} from "../browser-storage-state";
import { FakeCookieJar, makeCookie } from "./cookie-jar-fixture";

/**
 * `[::1]` is how Chromium spells an IPv6 host, in a URL and in its jar, and a
 * real tab on a home's loopback lands on exactly such a site. The canonical
 * cookie host drops the brackets; a URL will not take it that way, and the jar
 * does not file it that way.
 */
describe("an IPv6-literal cookie host", () => {
  it("applies a host cookie on an IPv6 literal through a URL that keeps the brackets", async () => {
    const written: CookiesSetDetails[] = [];

    const result = await mergeObservedProfileCookies(
      [
        {
          name: "dev-sid",
          value: "v",
          domain: "[::1]",
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: false,
          sameSite: "Lax",
          partitionKey: null,
        },
      ],
      {
        cookies: {
          get: () => Promise.resolve([]),
          set: (details: CookiesSetDetails) => {
            written.push(details);
            return Promise.resolve();
          },
          flushStore: () => Promise.resolve(),
        },
      },
      [],
      (_key) => undefined,
    );

    expect(result).toEqual({ applied: 1, refused: [] });
    expect(written.map((details) => details.url)).toEqual(["http://[::1]/"]);
  });

  it("reads the jar's cookies of an IPv6-literal scope", async () => {
    const jar = new FakeCookieJar();
    jar.seed(makeCookie({ name: "dev-sid", domain: "[::1]" }));
    jar.seed(makeCookie({ name: "other", domain: "example.com" }));

    const cookies = await browserJarCookies("::1", jar);

    expect(cookies.map((cookie) => cookie.name)).toEqual(["dev-sid"]);
  });
});

/**
 * `mergeObservedProfileCookies` is what every host->jar write goes through,
 * and its `cookies.set` conversion is the normalisation the whole ownership
 * model rests on: the shell decides the `url`, the scope and the expiry, so
 * the sender's attributes are re-derived rather than trusted. It is the one
 * caller of that conversion since H05 collapsed the seed onto it, so the case
 * lives here.
 */
describe("host-contributed cookie normalisation", () => {
  it("derives the url and scope from the cookie rather than the sender", async () => {
    const written: CookiesSetDetails[] = [];
    const flushStore = vi.fn(() => Promise.resolve());

    const result = await mergeObservedProfileCookies(
      [
        {
          name: "host-only",
          value: "first",
          domain: "example.test",
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: false,
          sameSite: "Lax",
          partitionKey: null,
        },
        {
          name: "domain-cookie",
          value: "second",
          domain: ".secure.test",
          path: "/",
          expires: 4_102_444_800,
          httpOnly: false,
          secure: true,
          sameSite: "Lax",
          partitionKey: null,
        },
      ],
      {
        cookies: {
          get: () => Promise.resolve([]),
          set: (details: CookiesSetDetails) => {
            written.push(details);
            return Promise.resolve();
          },
          flushStore,
        },
      },
      [],
      (_key) => undefined,
    );

    expect(result).toEqual({ applied: 2, refused: [] });
    expect(written).toEqual([
      {
        // `http:` for an insecure cookie, `https:` for a secure one - the URL
        // is built from the cookie, never sent by the host.
        url: "http://example.test/",
        name: "host-only",
        value: "first",
        path: "/",
        expirationDate: undefined,
        httpOnly: false,
        secure: false,
        sameSite: "lax",
      },
      {
        url: "https://secure.test/",
        name: "domain-cookie",
        value: "second",
        // The leading dot survives only as the DOMAIN attribute; a host-only
        // cookie carries none at all, which is what keeps the two forms
        // distinguishable in the jar.
        domain: ".secure.test",
        path: "/",
        expirationDate: 4_102_444_800,
        httpOnly: false,
        secure: true,
        sameSite: "lax",
      },
    ]);
    expect(flushStore).toHaveBeenCalledOnce();
  });

  it.each([
    ["credentials syntax", "example.test@evil.test"],
    ["port syntax", "example.test:443"],
    ["path syntax", "example.test/path"],
    ["whitespace", "example. test"],
    ["control character", "example.test\n"],
  ])(
    "refuses a cookie domain with %s before writing",
    async (_label, domain) => {
      const set = vi.fn();

      const result = await mergeObservedProfileCookies(
        [
          {
            name: "sid",
            value: "sid-value",
            domain,
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: false,
            sameSite: "Lax",
            partitionKey: null,
          },
        ],
        {
          cookies: {
            get: () => Promise.resolve([]),
            set,
            flushStore: () => Promise.resolve(),
          },
        },
        [],
        (_key) => undefined,
      );

      // Counted, not thrown: this is untrusted remote input, and one
      // unrepresentable cookie must not cost the rest of the frame.
      expect(result.applied).toBe(0);
      expect(result.refused).toEqual([{ domain, name: "sid", path: "/" }]);
      expect(set).not.toHaveBeenCalled();
    },
  );

  /**
   * H11: the three spellings a real jar hands out that the old
   * already-canonical check rejected outright. Each has to reach the jar under
   * the host form Chromium itself uses, with the sender's DOMAIN attribute
   * untouched - the wire form is what tells a host-only cookie from a domain
   * cookie, and normalising it would change the cookie's scope.
   */
  it.each([
    ["uppercase", "Example.COM", "https://example.com/", null],
    ["trailing root dot", "example.com.", "https://example.com/", null],
    [
      // The DOMAIN attribute is canonicalised too (H11): Chromium files the
      // row under its own normalisation, so a claim spelled the sender's way
      // would never match the key the jar reads back.
      "uppercase and trailing dot",
      ".Example.COM.",
      "https://example.com/",
      ".example.com",
    ],
    ["unicode IDN", "m\u00fcnchen.de", "https://xn--mnchen-3ya.de/", null],
    ["punycode IDN", "xn--mnchen-3ya.de", "https://xn--mnchen-3ya.de/", null],
  ])(
    "canonicalises a %s cookie domain instead of dropping it",
    async (_label, domain, url, domainAttribute) => {
      const written: CookiesSetDetails[] = [];

      const result = await mergeObservedProfileCookies(
        [
          {
            name: "sid",
            value: "sid-value",
            domain,
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: true,
            sameSite: "Lax",
            partitionKey: null,
          },
        ],
        {
          cookies: {
            get: () => Promise.resolve([]),
            set: (details: CookiesSetDetails) => {
              written.push(details);
              return Promise.resolve();
            },
            flushStore: () => Promise.resolve(),
          },
        },
        [],
        (_key) => undefined,
      );

      expect(result).toEqual({ applied: 1, refused: [] });
      expect(written).toHaveLength(1);
      expect(written[0]?.url).toBe(url);
      expect(written[0]?.domain ?? null).toBe(domainAttribute);
    },
  );

  it("V-18: refuses a partitioned (CHIPS) cookie, never writing it to the unpartitioned jar", async () => {
    // RULE: isUnpartitionedCookie refuses any cookie with a non-null
    // partitionKey before it reaches cookies.set - a host that names a
    // partition must not have that cookie land in the desktop's ordinary,
    // unpartitioned jar. Its unpartitioned sibling in the same batch must
    // still be applied.
    const written: CookiesSetDetails[] = [];

    const result = await mergeObservedProfileCookies(
      [
        {
          name: "partitioned",
          value: "chips-value",
          domain: "example.test",
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: true,
          sameSite: "Lax",
          partitionKey: "https://top.test",
        },
        {
          name: "unpartitioned",
          value: "ordinary-value",
          domain: "example.test",
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: true,
          sameSite: "Lax",
          partitionKey: null,
        },
      ],
      {
        cookies: {
          get: () => Promise.resolve([]),
          set: (details: CookiesSetDetails) => {
            written.push(details);
            return Promise.resolve();
          },
          flushStore: () => Promise.resolve(),
        },
      },
      [],
      (_key) => undefined,
    );

    expect(result.applied).toBe(1);
    expect(result.refused).toEqual([
      { domain: "example.test", name: "partitioned", path: "/" },
    ]);
    expect(written).toHaveLength(1);
    expect(written[0]?.name).toBe("unpartitioned");
  });
});

/**
 * Ticket 03: applying an observed slice identical to what the jar already
 * holds must not fire `cookies.set` at all - every set fires `cookie-changed`,
 * which opens a delta window and echoes the slice straight back to the host.
 * The comparison runs on the survivors AFTER validation and partition
 * rejection, never before.
 */
describe("compare-before-set (ticket 03)", () => {
  const BASE_COOKIE = {
    name: "sid",
    value: "abc",
    domain: "example.test",
    path: "/",
    expires: 4_102_444_800,
    httpOnly: false,
    secure: false,
    sameSite: "Lax",
    partitionKey: null,
  } as const;

  function harness(): {
    readonly set: (details: CookiesSetDetails) => Promise<void>;
    readonly session: BrowserStorageSession;
  } {
    const set = vi.fn((_details: CookiesSetDetails) => Promise.resolve());
    return {
      set,
      session: {
        cookies: {
          get: () => Promise.resolve([]),
          set,
          flushStore: () => Promise.resolve(),
        },
      },
    };
  }

  it("skips cookies.set for a survivor identical to its jar counterpart, and counts it as applied", async () => {
    const { set, session } = harness();

    const result = await mergeObservedProfileCookies(
      [BASE_COOKIE],
      session,
      [BASE_COOKIE],
      (_key) => undefined,
    );

    expect(result).toEqual({ applied: 1, refused: [] });
    expect(set).not.toHaveBeenCalled();
  });

  it.each([
    ["value", { value: "changed" }],
    ["httpOnly", { httpOnly: true }],
    ["secure", { secure: true }],
    ["sameSite", { sameSite: "Strict" as const }],
    ["path", { path: "/app" }],
    ["expiry (session vs timestamp)", { expires: -1 }],
  ])(
    "sets a survivor differing from its jar counterpart only in %s",
    async (_label, override) => {
      const { set, session } = harness();
      const observed = { ...BASE_COOKIE, ...override };

      const result = await mergeObservedProfileCookies(
        [observed],
        session,
        [BASE_COOKIE],
        (_key) => undefined,
      );

      expect(result).toEqual({ applied: 1, refused: [] });
      expect(set).toHaveBeenCalledOnce();
    },
  );

  it("compares a repeated key's later occurrence against the write its earlier occurrence just made, within one merge call", async () => {
    // A naive comparison built once from the `jarCookies` snapshot and never
    // updated would compare BOTH occurrences against the ORIGINAL value: the
    // first (rotated) correctly writes, but the second - spelled identically
    // to that stale snapshot - would then look "already satisfied" and be
    // skipped, silently leaving the jar on "rotated" instead of the frame's
    // actual last value. The comparison has to track each write it makes as
    // it makes it.
    const { set, session } = harness();
    const rotated = { ...BASE_COOKIE, value: "rotated" };

    const result = await mergeObservedProfileCookies(
      [rotated, BASE_COOKIE],
      session,
      [BASE_COOKIE],
      (_key) => undefined,
    );

    expect(result).toEqual({ applied: 2, refused: [] });
    expect(set).toHaveBeenCalledTimes(2);
    expect(set).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ value: "rotated" }),
    );
    expect(set).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ value: "abc" }),
    );
  });

  it("treats a host-only jar cookie as distinct from a domain-cookie form of the same name", async () => {
    const { set, session } = harness();
    const observed = { ...BASE_COOKIE, domain: ".example.test" };

    const result = await mergeObservedProfileCookies(
      [observed],
      session,
      [BASE_COOKIE],
      (_key) => undefined,
    );

    expect(result).toEqual({ applied: 1, refused: [] });
    expect(set).toHaveBeenCalledOnce();
  });

  it("sets exactly the differing survivor among several, leaving the matching ones untouched", async () => {
    const { set, session } = harness();
    const csrf = { ...BASE_COOKIE, name: "csrf", value: "csrf-value" };
    const prefs = { ...BASE_COOKIE, name: "prefs", value: "prefs-value" };
    const sidChanged = { ...BASE_COOKIE, value: "rotated" };

    const result = await mergeObservedProfileCookies(
      [csrf, sidChanged, prefs],
      session,
      [csrf, BASE_COOKIE, prefs],
      (_key) => undefined,
    );

    expect(result).toEqual({ applied: 3, refused: [] });
    expect(set).toHaveBeenCalledOnce();
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ name: "sid", value: "rotated" }),
    );
  });

  it("still refuses a partitioned cookie even when it matches a jar counterpart exactly", async () => {
    // The jar read never carries a partition key - Electron's cookies API
    // exposes none - so a partitioned observation always meets an
    // otherwise-identical unpartitioned counterpart in the comparison set.
    // The refusal below must still fire; a match is not licence to skip it.
    const { set, session } = harness();
    const partitioned = { ...BASE_COOKIE, partitionKey: "https://top.test" };

    const result = await mergeObservedProfileCookies(
      [partitioned],
      session,
      [BASE_COOKIE],
      (_key) => undefined,
    );

    expect(result.applied).toBe(0);
    expect(result.refused).toEqual([
      { domain: "example.test", name: "sid", path: "/" },
    ]);
    expect(set).not.toHaveBeenCalled();
  });
});

describe("captureBrowserPrimaryProfile", () => {
  it("omits the connector-return binding from a whole-jar capture", async () => {
    const captured = await captureBrowserPrimaryProfile(
      [],
      primaryCaptureDependencies(
        true,
        [],
        [
          makeCookie({
            name: "__Host-connector-return-state",
            domain: "traycer.ai",
          }),
          makeCookie({ name: "__Host-session", domain: "traycer.ai" }),
        ],
      ),
    );

    expect(captured.status).toBe("captured");
    if (captured.storageState === null)
      throw new Error("expected a captured storage state");
    expect(captured.storageState.cookies.map((cookie) => cookie.name)).toEqual([
      "__Host-session",
    ]);
  });

  it("preserves host-only and domain cookie scope", async () => {
    const cookieGetFilters: Array<{ readonly url?: string }> = [];
    const origins = [
      {
        origin: "https://a.example",
        localStorage: [{ name: "a", value: "1" }],
      },
      {
        origin: "https://b.example",
        localStorage: [],
      },
    ];

    const result = await captureBrowserPrimaryProfile(
      origins,
      primaryCaptureDependencies(true, cookieGetFilters, [
        {
          name: "host-only",
          value: "cookie",
          domain: ".example.com",
          hostOnly: true,
          path: "/",
          secure: true,
          httpOnly: true,
          session: true,
          sameSite: "lax",
        },
        {
          name: "domain-cookie",
          value: "cookie-domain",
          domain: ".example.com",
          hostOnly: false,
          path: "/",
          secure: true,
          httpOnly: true,
          session: true,
          sameSite: "lax",
        },
      ]),
    );

    expect(cookieGetFilters).toEqual([{}]);
    expect(result).toEqual({
      status: "captured",
      storageState: {
        cookies: [
          {
            name: "host-only",
            value: "cookie",
            domain: "example.com",
            path: "/",
            expires: -1,
            httpOnly: true,
            secure: true,
            sameSite: "Lax",
            partitionKey: null,
          },
          {
            name: "domain-cookie",
            value: "cookie-domain",
            domain: ".example.com",
            path: "/",
            expires: -1,
            httpOnly: true,
            secure: true,
            sameSite: "Lax",
            partitionKey: null,
          },
        ],
        origins,
      },
      reason: null,
    });
  });

  it("short-circuits when saved logins is turned off", async () => {
    const getSession = vi.fn();
    const result = await captureBrowserPrimaryProfile(
      [
        {
          origin: "https://a.example",
          localStorage: [{ name: "a", value: "1" }],
        },
      ],
      {
        readSaveLogins: () => false,
        getSession,
      },
    );

    expect(result).toEqual({
      status: "unavailable",
      storageState: null,
      reason: "saved-logins-off",
    });
    expect(getSession).not.toHaveBeenCalled();
  });
});

describe("connector-return binding merge filter", () => {
  it("never writes the connector-return binding from a host observation", async () => {
    const written: CookiesSetDetails[] = [];
    const storageCookie = (name: string) => ({
      name,
      value: "synthetic-test",
      domain: "example.test",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax" as const,
      partitionKey: null,
    });
    const result = await mergeObservedProfileCookies(
      [
        storageCookie("__Host-connector-return-state"),
        storageCookie("__Host-session"),
      ],
      {
        cookies: {
          get: () => Promise.resolve([]),
          set: (details) => {
            written.push(details);
            return Promise.resolve();
          },
          flushStore: () => Promise.resolve(),
        },
      },
      [],
      () => undefined,
    );

    expect(result).toEqual({ applied: 1, refused: [] });
    expect(written.map((details) => details.name)).toEqual(["__Host-session"]);
  });
});

/**
 * The five coordinator tests below all wire the same capture callback
 * (record what it was called with, echo it back as a "captured" result) and
 * differ only in the origin-capture callback and the observe/seed calls that
 * follow - so that plumbing is factored into this one local factory.
 */
function createTestCoordinator(
  captureOrigin: (
    origin: string,
    webContents: BrowserStorageCaptureWebContents,
  ) => Promise<BrowserPrimaryProfileOriginSnapshot | null>,
): {
  readonly coordinator: BrowserPrimaryProfileSnapshotCoordinator;
  readonly captured: Array<readonly BrowserPrimaryProfileOriginSnapshot[]>;
} {
  const captured: Array<readonly BrowserPrimaryProfileOriginSnapshot[]> = [];
  const coordinator = new BrowserPrimaryProfileSnapshotCoordinator(
    (origins) => {
      captured.push(origins);
      return Promise.resolve({
        status: "captured",
        storageState: { cookies: [], origins: [...origins] },
        reason: null,
      });
    },
    captureOrigin,
  );
  return { coordinator, captured };
}

describe("BrowserPrimaryProfileSnapshotCoordinator", () => {
  it("waits for prior observations, then orders live, demoted, and seeded tiers", async () => {
    // Maximal-break: with a pre-existing seeded origin present, this fails if
    // LRU eviction DROPS instead of demoting (origin-0/1 vanish), if the
    // demoted pair is appended after the seed instead of prepended ahead of
    // it, or if the live tier is not newest-first.
    const captureResolvers: Array<
      (snapshot: BrowserPrimaryProfileOriginSnapshot) => void
    > = [];
    const { coordinator, captured } = createTestCoordinator(
      () =>
        new Promise((resolve) => {
          captureResolvers.push((snapshot) => resolve(snapshot));
        }),
    );
    coordinator.retainSeededOrigins({
      cookies: [],
      origins: [
        {
          origin: "https://seeded.example",
          localStorage: [{ name: "seeded", value: "from-host" }],
        },
      ],
    });
    const webContents = {
      getURL: () => "https://unused.example/",
      executeJavaScript: () => Promise.resolve([]),
    };
    for (let index = 0; index < 10; index += 1) {
      coordinator.observe(`https://origin-${index}.example/path`, webContents);
    }

    const capture = coordinator.capture();
    await Promise.resolve();
    expect(captured).toEqual([]);
    captureResolvers.forEach((resolve, index) => {
      resolve({
        origin: `https://origin-${index}.example`,
        localStorage: [{ name: "index", value: String(index) }],
      });
    });
    await capture;

    // Three tiers in order: the 8 live origins newest-first (the LRU `origins`
    // map is capped at PRIMARY_PROFILE_LOCAL_STORAGE_ORIGIN_LIMIT), then the
    // two DEMOTED into the seeded tier by that eviction (freshest demotion
    // first), then the pre-existing seed the run never navigated.
    expect(
      captured.map((origins) => origins.map((origin) => origin.origin)),
    ).toEqual([
      [
        "https://origin-9.example",
        "https://origin-8.example",
        "https://origin-7.example",
        "https://origin-6.example",
        "https://origin-5.example",
        "https://origin-4.example",
        "https://origin-3.example",
        "https://origin-2.example",
        "https://origin-1.example",
        "https://origin-0.example",
        "https://seeded.example",
      ],
    ]);
  });

  it("keeps a newer observation after eviction even when an older read finishes last", async () => {
    const origin = "https://a.example";
    const newer = { origin, localStorage: [{ name: "view", value: "new" }] };
    const older = Promise.withResolvers<BrowserPrimaryProfileOriginSnapshot>();
    let first = true;
    const { coordinator, captured } = createTestCoordinator((url) => {
      if (first) {
        first = false;
        return older.promise;
      }
      return Promise.resolve(
        url === origin ? newer : { origin: url, localStorage: [] },
      );
    });
    const webContents = {
      getURL: () => "https://unused.example/",
      executeJavaScript: () => Promise.resolve([]),
    };
    coordinator.observe(origin, webContents);
    coordinator.observe(origin, webContents);
    for (let index = 0; index < 8; index += 1) {
      coordinator.observe(`https://other-${index}.example`, webContents);
    }
    older.resolve({ origin, localStorage: [{ name: "view", value: "old" }] });
    await coordinator.capture();

    expect(
      coordinator.rememberedOrigins().filter((row) => row.origin === origin),
    ).toEqual([newer]);
    expect(captured[0].filter((row) => row.origin === origin)).toEqual([newer]);
  });

  it("forgets remembered origins on reset, including an observation still in flight", async () => {
    let resolveInFlight: (
      snapshot: BrowserPrimaryProfileOriginSnapshot,
    ) => void = () => undefined;
    const coordinator = new BrowserPrimaryProfileSnapshotCoordinator(
      (origins) =>
        Promise.resolve({
          status: "captured",
          storageState: {
            cookies: [],
            origins: origins.map((origin) => ({
              origin: origin.origin,
              localStorage: [...origin.localStorage],
            })),
          },
          reason: null,
        }),
      (origin) =>
        origin === "https://settled.example"
          ? Promise.resolve({
              origin,
              localStorage: [{ name: "token", value: "kept" }],
            })
          : new Promise((resolve) => {
              resolveInFlight = resolve;
            }),
    );
    const webContents = {
      getURL: () => "https://unused.example/",
      executeJavaScript: () => Promise.resolve([]),
    };
    coordinator.observe("https://settled.example/inbox", webContents);
    coordinator.observe("https://in-flight.example/inbox", webContents);
    await Promise.resolve();
    expect(coordinator.rememberedOrigins()).toHaveLength(1);

    coordinator.reset();
    // Read from the jar the forget is clearing: landing after the reset would
    // re-seed a recreated tile with the localStorage just forgotten.
    resolveInFlight({
      origin: "https://in-flight.example",
      localStorage: [{ name: "token", value: "stale" }],
    });
    await coordinator.capture();

    expect(coordinator.rememberedOrigins()).toEqual([]);
  });

  it("clearableOrigins names an origin whose read is still in flight", async () => {
    let resolveInFlight: (
      snapshot: BrowserPrimaryProfileOriginSnapshot,
    ) => void = () => undefined;
    const { coordinator } = createTestCoordinator(
      () =>
        new Promise((resolve) => {
          resolveInFlight = resolve;
        }),
    );
    const webContents = {
      getURL: () => "https://unused.example/",
      executeJavaScript: () => Promise.resolve([]),
    };

    coordinator.observe("https://pending.example/inbox", webContents);

    // The read has not settled yet: rememberedOrigins (what a CAPTURE draws
    // on) knows nothing about it, but clearableOrigins (what a site clear can
    // NAME) does - otherwise a clear that only invalidated the read would
    // leave the tile's live localStorage in place to meet the imported
    // cookies on the next reload.
    expect(coordinator.clearableOrigins()).toEqual(["https://pending.example"]);
    expect(coordinator.rememberedOrigins()).toEqual([]);

    resolveInFlight({
      origin: "https://pending.example",
      localStorage: [{ name: "token", value: "kept" }],
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // Once the read settles it moves into the remembered tier, and
    // clearableOrigins still names it (now via rememberedOrigins) rather than
    // double-counting it as still pending.
    expect(coordinator.rememberedOrigins()).toEqual([
      {
        origin: "https://pending.example",
        localStorage: [{ name: "token", value: "kept" }],
      },
    ]);
    expect(coordinator.clearableOrigins()).toEqual(["https://pending.example"]);
  });

  it("keeps a demoted origin's fresh value when a LATER tab re-seeds the same jar", async () => {
    // `retainSeededOrigins` runs once per PROVISIONED TAB, not once per run.
    // A wholesale replace on the second tab's seed drops what LRU eviction
    // demoted, and the capture then ships the STALE seeded copy - which the
    // seed script writes back over the newer data on the next run.
    const { coordinator, captured } = createTestCoordinator((origin) =>
      Promise.resolve({
        origin,
        localStorage: [{ name: "value", value: "fresh" }],
      }),
    );
    const seed = {
      cookies: [],
      origins: [
        {
          origin: "https://origin-0.example",
          localStorage: [{ name: "value", value: "stale" }],
        },
      ],
    };

    coordinator.retainSeededOrigins(seed);
    const webContents = {
      getURL: () => "https://unused.example/",
      executeJavaScript: () => Promise.resolve([]),
    };
    // Nine origins against a limit of eight: `origin-0` is evicted from the
    // live map and demoted into the seeded tier carrying "fresh".
    for (let index = 0; index < 9; index += 1) {
      coordinator.observe(`https://origin-${index}.example/path`, webContents);
    }
    // Let the observations (and the eviction they trigger) settle before the
    // second tab seeds, which is the production order.
    await new Promise((resolve) => setTimeout(resolve, 0));
    coordinator.retainSeededOrigins(seed);

    await coordinator.capture();

    expect(
      captured[0]?.find(
        (origin) => origin.origin === "https://origin-0.example",
      ),
    ).toEqual({
      origin: "https://origin-0.example",
      localStorage: [{ name: "value", value: "fresh" }],
    });
  });

  it("carries the seeded origins this run never navigated", async () => {
    // The host replaces its whole jar with what a capture sends, and the
    // coordinator's own origin map only holds origins navigated in THIS
    // process run. Without the seeded half, quitting after visiting one site
    // erases the localStorage of every other origin the host was holding.
    const { coordinator, captured } = createTestCoordinator((origin) =>
      Promise.resolve({
        origin,
        localStorage: [{ name: "visited", value: "this-run" }],
      }),
    );

    coordinator.retainSeededOrigins({
      cookies: [],
      origins: [
        {
          origin: "https://a.example",
          localStorage: [{ name: "a", value: "1" }],
        },
        {
          origin: "https://b.example",
          localStorage: [{ name: "b", value: "2" }],
        },
      ],
    });
    coordinator.observe("https://c.example/page", {
      getURL: () => "https://c.example/page",
      executeJavaScript: () => Promise.resolve([]),
    });

    await coordinator.capture();

    expect(captured[0]).toEqual([
      {
        origin: "https://c.example",
        localStorage: [{ name: "visited", value: "this-run" }],
      },
      {
        origin: "https://a.example",
        localStorage: [{ name: "a", value: "1" }],
      },
      {
        origin: "https://b.example",
        localStorage: [{ name: "b", value: "2" }],
      },
    ]);
  });

  it("lets a freshly observed origin win over its seeded copy", async () => {
    const { coordinator, captured } = createTestCoordinator((origin) =>
      Promise.resolve({
        origin,
        localStorage: [{ name: "a", value: "fresh" }],
      }),
    );

    coordinator.retainSeededOrigins({
      cookies: [],
      origins: [
        {
          origin: "https://a.example",
          localStorage: [{ name: "a", value: "stale" }],
        },
      ],
    });
    coordinator.observe("https://a.example/page", {
      getURL: () => "https://a.example/page",
      executeJavaScript: () => Promise.resolve([]),
    });

    await coordinator.capture();

    expect(captured[0]).toEqual([
      {
        origin: "https://a.example",
        localStorage: [{ name: "a", value: "fresh" }],
      },
    ]);
  });

  it("bounds the carried jar so it cannot grow with every origin ever visited", async () => {
    // A capture becomes the host's whole jar and that jar is the next run's
    // seed, so an unbounded union would ratchet the localStorage blob upward
    // on every quit forever. Observed origins are kept first; the seed fills
    // the remainder in seed order and the oldest imports age out.
    const { coordinator, captured } = createTestCoordinator((origin) =>
      Promise.resolve({
        origin,
        localStorage: [{ name: "visited", value: "this-run" }],
      }),
    );

    // Mirrored, not imported: importing the production constant would make
    // this pin agree with any value the module happens to hold.
    const snapshotOriginLimit = 32;
    const seededCount = snapshotOriginLimit + 10;
    coordinator.retainSeededOrigins({
      cookies: [],
      origins: Array.from({ length: seededCount }, (_unused, index) => ({
        origin: `https://seeded-${index}.example`,
        localStorage: [{ name: "seeded", value: String(index) }],
      })),
    });
    const webContents = {
      getURL: () => "https://unused.example/",
      executeJavaScript: () => Promise.resolve([]),
    };
    coordinator.observe("https://fresh-a.example/page", webContents);
    coordinator.observe("https://fresh-b.example/page", webContents);

    await coordinator.capture();

    const origins = captured[0] ?? [];
    expect(origins).toHaveLength(snapshotOriginLimit);
    // Both freshly observed origins survive, ahead of every seeded one.
    expect(origins.slice(0, 2).map((entry) => entry.origin)).toEqual([
      "https://fresh-b.example",
      "https://fresh-a.example",
    ]);
    // The remainder is the seed in seed order, truncated at the cap - so the
    // last-seeded origins are the ones that age out.
    expect(origins.slice(2).map((entry) => entry.origin)).toEqual(
      Array.from(
        { length: snapshotOriginLimit - 2 },
        (_unused, index) => `https://seeded-${index}.example`,
      ),
    );
  });

  it("omits an origin whose localStorage read was unavailable instead of emptying it", async () => {
    // An `[]` snapshot is indistinguishable from a genuinely empty origin, and
    // the host replaces its whole jar with what arrives - so reporting one for
    // an origin that merely could not be read ERASES it. Absent means unknown.
    // `captureBrowserOriginLocalStorage` answers null when the guest
    // navigated away mid-read, or the origin is not http(s).
    const { coordinator, captured } = createTestCoordinator(() =>
      Promise.resolve(null),
    );

    coordinator.retainSeededOrigins({
      cookies: [],
      origins: [
        {
          origin: "https://a.example",
          localStorage: [{ name: "a", value: "kept" }],
        },
      ],
    });
    coordinator.observe("https://a.example/page", {
      getURL: () => "https://a.example/page",
      executeJavaScript: () => Promise.resolve([]),
    });

    await coordinator.capture();

    expect(captured[0]).toEqual([
      {
        origin: "https://a.example",
        localStorage: [{ name: "a", value: "kept" }],
      },
    ]);
  });

  it("reports unavailable when the captured jar holds neither a cookie nor an origin", async () => {
    const { coordinator } = createTestCoordinator(() => Promise.resolve(null));

    const result = await coordinator.capture();

    expect(result).toEqual({
      status: "unavailable",
      storageState: null,
      reason: "No browser storage has been seeded or observed yet.",
    });
  });

  it("captures the cookie jar even when nothing was seeded or observed", async () => {
    // Maximal-break: catches a pre-`captureProfile` emptiness short-circuit on
    // the coordinator's OWN origin bookkeeping. The cookie jar lives in the
    // Electron session, so bailing before the capture threw away every cookie
    // on any quit that happened to navigate nothing. Wired to the real
    // `captureBrowserPrimaryProfile` because the coordinator fixture above
    // mocks cookies out entirely.
    const coordinator = new BrowserPrimaryProfileSnapshotCoordinator(
      (origins) =>
        captureBrowserPrimaryProfile(
          origins,
          primaryCaptureDependencies(
            true,
            [],
            [
              {
                name: "sid",
                value: "signed-in",
                domain: "example.test",
                hostOnly: true,
                path: "/",
                secure: true,
                httpOnly: true,
                session: true,
                sameSite: "lax",
              },
            ],
          ),
        ),
      () => Promise.resolve(null),
    );

    const result = await coordinator.capture();

    expect(result).toEqual({
      status: "captured",
      storageState: {
        cookies: [
          {
            name: "sid",
            value: "signed-in",
            domain: "example.test",
            path: "/",
            expires: -1,
            httpOnly: true,
            secure: true,
            sameSite: "Lax",
            partitionKey: null,
          },
        ],
        origins: [],
      },
      reason: null,
    });
  });
});

function primaryCaptureDependencies(
  saveLogins: boolean,
  cookieGetFilters: Array<{ readonly url?: string }>,
  cookies: Cookie[],
): BrowserPrimaryProfileCaptureDependencies {
  return {
    readSaveLogins: () => saveLogins,
    getSession: () => ({
      cookies: {
        get: (filter) => {
          cookieGetFilters.push(filter);
          return Promise.resolve(cookies);
        },
        flushStore: () => Promise.resolve(),
        set: () => Promise.resolve(),
      },
    }),
  };
}

/**
 * H11: the ownership ledger's key is minted from three sources that do not
 * agree on spelling - the jar read, the applier's claim off the wire, and the
 * observer's release - so the id has to canonicalise or a claim outlives every
 * release and the name stays desktop-owned forever.
 */
describe("cookieKeyId canonicalisation", () => {
  it("collapses case, a trailing root dot and IDN spelling onto one id", () => {
    const canonical = cookieKeyId({
      domain: ".example.com",
      name: "sid",
      path: "/",
    });
    for (const domain of [".Example.COM.", ".example.com.", ".EXAMPLE.com"]) {
      expect(cookieKeyId({ domain, name: "sid", path: "/" })).toBe(canonical);
    }
    expect(
      cookieKeyId({ domain: "m\u00fcnchen.de", name: "sid", path: "/" }),
    ).toBe(
      cookieKeyId({ domain: "xn--mnchen-3ya.de", name: "sid", path: "/" }),
    );
  });

  it("keeps a host-only cookie distinct from the domain cookie of the same name", () => {
    // Not a spelling: RFC 6265's leading dot is two different rows in the jar.
    expect(
      cookieKeyId({ domain: "example.com", name: "sid", path: "/" }),
    ).not.toBe(cookieKeyId({ domain: ".example.com", name: "sid", path: "/" }));
  });
});

describe("a site clear and the connector-return binding", () => {
  const RESERVED = "__Host-connector-return-state";
  const jarCookies = [
    makeCookie({ name: RESERVED, domain: "example.test" }),
    makeCookie({ name: "__Host-session", domain: "example.test" }),
    makeCookie({ name: RESERVED, domain: "other.test" }),
  ];

  function jarWith(cookies: readonly Cookie[]) {
    const removed: Array<{ readonly url: string; readonly name: string }> = [];
    const events: string[] = [];
    const cookieApi = {
      get: () => Promise.resolve([...cookies]),
      remove: (url: string, name: string) => {
        removed.push({ url, name });
        events.push(`remove ${name}`);
        return Promise.resolve();
      },
      flushStore: () => {
        events.push("flush");
        return Promise.resolve();
      },
    };
    return {
      removed,
      events,
      cookieApi,
      session: {
        cookies: cookieApi,
        clearStorageData: () => Promise.resolve(),
      },
    };
  }

  it("removes the binding with the site's other cookies, flushes last, and leaves another site's binding alone", async () => {
    const jar = jarWith(jarCookies);

    await clearBrowserSite("example.test", jar.session, () => []);

    expect(jar.removed).toHaveLength(2);
    expect(jar.removed).toEqual(
      expect.arrayContaining([
        { url: "https://example.test/", name: RESERVED },
        { url: "https://example.test/", name: "__Host-session" },
      ]),
    );
    expect(jar.events.at(-1)).toBe("flush");
  });

  it("never lists the binding as a guest cookie of the site", async () => {
    const jar = jarWith(jarCookies);

    const listed = await browserJarCookies("example.test", jar.cookieApi);

    expect(listed.map((cookie) => cookie.name)).toEqual(["__Host-session"]);
  });
});
