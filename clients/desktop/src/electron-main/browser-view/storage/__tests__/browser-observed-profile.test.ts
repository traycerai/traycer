import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Cookie, CookiesSetDetails } from "electron";
import {
  BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_BURST,
  BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_COOKIES,
  type BrowserCookieKey,
  type BrowserPrimaryProfileDelta,
  type BrowserStorageCookie,
} from "@traycer/protocol/host/browser/contracts";
import {
  applyBrowserObservedProfile,
  BrowserObservedConnectionGovernor,
  traceBrowserObservedProfile,
  type BrowserObservedProfileDependencies,
  type BrowserObservedProfileResult,
} from "../browser-observed-profile";
import { BrowserJarSerializer } from "../browser-jar-serializer";
import { cookieKeyId } from "../browser-storage-state";
import {
  BROWSER_COOKIE_DELTA_WINDOW_MS,
  BrowserCookieChangeObserver,
} from "../browser-cookie-change-observer";
import { isDebugEnabled, log, sanitizeLogFields } from "../../../app/logger";
import { FakeCookieJar } from "./cookie-jar-fixture";

/**
 * The desktop's enforcement of `primaryProfileObserved` (universal-sign-in
 * ticket 03), driven through the real apply path: the real cookie schema, the
 * real `cookies.set` conversion, and - for the echo round - the real cookie
 * change observer.
 *
 * The jar is the one piece that has to be a stand-in, and it lives in
 * `cookie-jar-fixture.ts` so ticket 07's cross-plane suite answers to the same
 * one: it models the two Chromium behaviours the enforcement is written
 * against - a `set` whose expiration is in the past DELETES the matching
 * cookie, and a `set` may refuse one cookie without the batch around it
 * failing.
 */

vi.mock("../../../app/logger", () => ({
  // Defaults to enabled: the existing decision-log assertions in this file
  // depend on the diagnostic actually running. The S2 gate tests below flip
  // it off with `mockReturnValueOnce`.
  isDebugEnabled: vi.fn(() => true),
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  // The real one, near enough for these assertions: what matters is that the
  // trace passes its fields through a truncating redactor at all. Wrapped in
  // `vi.fn` (identical behaviour) so the S2 gate tests can prove the decision
  // batch's OWN sanitize calls are skipped, not merely that the final log line
  // never lands.
  sanitizeLogFields: vi.fn((fields: Record<string, unknown>) => fields),
  describeLogError: (error: unknown) => String(error),
}));

function seededCookie(input: {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
}): Cookie {
  return {
    name: input.name,
    value: input.value,
    domain: input.domain,
    hostOnly: true,
    path: "/",
    secure: true,
    httpOnly: false,
    session: false,
    sameSite: "lax",
    expirationDate: futureSeconds(),
  };
}

function observedCookie(input: {
  readonly name: string;
  readonly domain: string;
  readonly expires: number;
}): BrowserStorageCookie {
  return {
    name: input.name,
    value: `${input.name}-value`,
    domain: input.domain,
    path: "/",
    expires: input.expires,
    httpOnly: false,
    secure: true,
    sameSite: "Lax",
    partitionKey: null,
  };
}

function futureSeconds(): number {
  return Date.now() / 1_000 + 3_600;
}

function pastSeconds(): number {
  return Date.now() / 1_000 - 60;
}

/** One entry of the ticket-04 per-cookie decision batch. */
interface ObservedCookieDecision {
  readonly domain: string;
  readonly name: string;
  readonly path: string;
  readonly outcome: string;
  readonly valueChanged: boolean | null;
  readonly expiryChanged: boolean | null;
  readonly attributesChanged: boolean | null;
}

interface ObservedCookieDecisionsLog {
  readonly source: string;
  readonly hostId: string;
  readonly domain: string;
  readonly decisions: readonly ObservedCookieDecision[];
  readonly omitted: number;
}

/**
 * The most recent `[browser-view] observed cookie decisions` batch this test
 * logged, decoded from the JSON string `applyBrowserObservedProfile` writes
 * exactly once per call, in its `finally` block, on every path through it.
 */
function lastDecisionsLog(): ObservedCookieDecisionsLog {
  const calls = vi
    .mocked(log.debug)
    .mock.calls.filter(
      ([message]) => message === "[browser-view] observed cookie decisions",
    );
  const body = calls.at(-1)?.[1];
  if (typeof body !== "string") {
    throw new Error("expected a decisions log with a JSON string body");
  }
  return JSON.parse(body) as ObservedCookieDecisionsLog;
}

/**
 * One desktop's worth of the apply path: the jar, the per-connection governor,
 * and the serial queue every jar write goes through. `apply` mirrors the IPC
 * handler exactly - validate, merge, then trace the result - so the trace runs
 * on every case these tests cover.
 */
class ObservedApplyHarness {
  readonly jar = new FakeCookieJar();
  readonly serializer = new BrowserJarSerializer();
  readonly governor = new BrowserObservedConnectionGovernor(() => Date.now());
  /**
   * The revision each site was forgotten at, and what each connection has
   * acked: the real gate's inputs (`browser-forget-ledger.ts` keeps both; the
   * end-to-end wiring is pinned in that module's own suite). A write reads its
   * connection's ack as it arrives, as the stream owner hands it over.
   */
  readonly forgottenAt = new Map<string, number>();
  readonly ackedByConnection = new Map<string, number>();
  /**
   * The durable headless-origin key set of `browser-forget-ledger.ts`, as ids.
   * The applier reads it to decide who owns a key the jar already holds, and
   * claims into it as it applies; the file-backed wiring is pinned in that
   * module's own suite.
   */
  readonly headlessOriginKeyIds = new Set<string>();
  /** Sites with a sign-out from this jar its homes have not answered. */
  readonly unansweredRemovalSites = new Set<string>();
  /** Keys the applier armed an observer insert mark for, before writing them. */
  readonly announcedKeys: BrowserCookieKey[] = [];
  /** Keys the applier handed back after the jar refused the write. */
  readonly releasedKeys: BrowserCookieKey[] = [];
  /** Set to false to run the apply path with the ownership rule disabled. */
  ownershipRuleEnabled = true;
  /**
   * False models a machine with saved logins OFF: `partitionForProfile` sends
   * `primary` guests to the ephemeral jar, and nothing durable may be recorded
   * about a write that lands there.
   */
  durableJar = true;
  /**
   * Parks the jar read of the next apply until it resolves, for the cases
   * about WHERE that read happens rather than what it returns.
   */
  readGate: Promise<void> | null = null;
  /** The jar as the applier sees it: the real fixture behind the read gate. */
  private readonly gatedJar = {
    set: (details: CookiesSetDetails): Promise<void> => this.jar.set(details),
    get: async (filter: { readonly domain?: string }): Promise<Cookie[]> => {
      const gate = this.readGate;
      this.readGate = null;
      if (gate !== null) await gate;
      return await this.jar.get(filter);
    },
    flushStore: (): Promise<void> => this.jar.flushStore(),
  };

  /**
   * Both doors below merge through the same dependencies; `source` on the
   * frame is the only thing that differs. Kept in one place so a change to
   * one door cannot silently leave the other on the old behaviour.
   */
  private dependencies(): BrowserObservedProfileDependencies {
    return {
      now: () => Date.now(),
      isForgottenPendingAck: (gate) =>
        (this.forgottenAt.get(gate.domain) ?? 0) > gate.acked,
      isRemovalUnanswered: (domain) => this.unansweredRemovalSites.has(domain),
      isHeadlessOriginKey: (keyId) =>
        !this.ownershipRuleEnabled || this.headlessOriginKeyIds.has(keyId),
      claimHeadlessOriginKeys: (keys) => {
        for (const key of keys) {
          this.headlessOriginKeyIds.add(cookieKeyId(key));
        }
        return Promise.resolve();
      },
      noteAppliedKeys: (keys) => {
        this.announcedKeys.push(...keys);
      },
      releaseHeadlessOriginKeys: (keys) => {
        for (const key of keys) {
          this.releasedKeys.push(key);
          this.headlessOriginKeyIds.delete(cookieKeyId(key));
        }
        return Promise.resolve();
      },
      getTargetJar: () => ({
        session: { cookies: this.gatedJar },
        durableJar: this.durableJar,
      }),
      serializeOnDomain: (domain, action) =>
        this.serializer.runOnDomain(domain, action),
      governor: this.governor,
    };
  }

  apply(input: {
    readonly domain: string;
    readonly cookies: readonly BrowserStorageCookie[];
    readonly connectionId: string;
  }): Promise<BrowserObservedProfileResult> {
    const observed = {
      source: "observed" as const,
      connectionId: input.connectionId,
      forgetLedgerAcked: this.ackedByConnection.get(input.connectionId) ?? 0,
      hostId: "host-1",
      domain: input.domain,
      cookies: input.cookies,
    };
    return applyBrowserObservedProfile(observed, this.dependencies()).then(
      (result) => {
        traceBrowserObservedProfile(result, {
          source: observed.source,
          hostId: observed.hostId,
          connectionId: observed.connectionId,
          governor: this.governor,
        });
        return result;
      },
    );
  }

  /** One frame for `example.com` on this harness's default connection. */
  applyFrame(
    cookies: readonly BrowserStorageCookie[],
  ): Promise<BrowserObservedProfileResult> {
    return this.apply({
      domain: "example.com",
      cookies,
      connectionId: "connection-1",
    });
  }

  /**
   * The `createElectronTab` storage-seed door: same merge path as `apply`,
   * but declared `source: "seed"` - the one thing that door and the observed
   * replay door differ on.
   */
  applySeed(input: {
    readonly domain: string;
    readonly cookies: readonly BrowserStorageCookie[];
    readonly connectionId: string;
  }): Promise<BrowserObservedProfileResult> {
    const observed = {
      source: "seed" as const,
      connectionId: input.connectionId,
      forgetLedgerAcked: this.ackedByConnection.get(input.connectionId) ?? 0,
      hostId: "host-1",
      domain: input.domain,
      cookies: input.cookies,
    };
    return applyBrowserObservedProfile(observed, this.dependencies());
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("observed sign-in apply", () => {
  it("merges the frame's cookies into the jar and traces the apply", async () => {
    const harness = new ObservedApplyHarness();
    harness.jar.seed(
      seededCookie({ name: "kept", value: "keep-me", domain: "other.test" }),
    );

    const result = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
      // A subdomain cookie collapses to the same registrable domain, so it
      // belongs to this frame's scope and applies with the rest.
      observedCookie({
        name: "sub",
        domain: "app.example.com",
        expires: futureSeconds(),
      }),
    ]);

    expect(result.outcome).toBe("applied");
    expect(result.appliedCookies).toBe(2);
    // Merge-only: an unrelated site's cookie is not touched by a frame that
    // does not name it.
    expect(harness.jar.names()).toEqual(["kept", "sid", "sub"]);
    expect(log.info).toHaveBeenCalledWith(
      "[browser-view] merged a host-contributed sign-in",
      expect.objectContaining({ domain: "example.com", reason: "applied" }),
    );
  });

  it("drops the cookies of another site and still applies the rest of the frame", async () => {
    const harness = new ObservedApplyHarness();

    const result = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
      observedCookie({ name: "stolen", domain: "evil.test", expires: -1 }),
      // A near-miss that RFC 6265 domain-matching alone would let through.
      observedCookie({
        name: "lookalike",
        domain: "notexample.com",
        expires: -1,
      }),
    ]);

    expect(result.outcome).toBe("applied");
    expect(result.domainMismatchCookies).toBe(2);
    expect(harness.jar.names()).toEqual(["sid"]);
    expect(log.warn).toHaveBeenCalledWith(
      "[browser-view] refused a host-contributed sign-in",
      expect.objectContaining({ reason: "domain-mismatch", cookies: 2 }),
    );
  });

  /**
   * H11: the claimed scope and each cookie's own domain are collapsed by the
   * same derivation, so the two only have to name the same site - not spell it
   * the same way. A jar hands out A-labels; a wire frame may carry either
   * form, and either casing.
   */
  it("matches a claimed scope against a cookie spelled in another IDN or case form", async () => {
    const harness = new ObservedApplyHarness();

    const result = await harness.apply({
      domain: "m\u00fcnchen.de",
      cookies: [
        observedCookie({
          name: "punycode",
          domain: "xn--mnchen-3ya.de",
          expires: -1,
        }),
        observedCookie({
          name: "unicode",
          domain: ".M\u00dcNCHEN.de",
          expires: -1,
        }),
        observedCookie({ name: "stolen", domain: "evil.test", expires: -1 }),
      ],
      connectionId: "connection-1",
    });

    expect(result.outcome).toBe("applied");
    expect(result.domainMismatchCookies).toBe(1);
    expect([...harness.jar.names()].sort()).toEqual(["punycode", "unicode"]);
  });

  it("claims a sender-spelled domain under the canonical id the jar reads back", async () => {
    // H11: the claim is recorded from the WIRE spelling and released from the
    // jar's own, so an id that carried the sender's spelling left the claim
    // standing forever - and with it, the name desktop-owned and every later
    // sign-in for it refused.
    const harness = new ObservedApplyHarness();

    await harness.apply({
      domain: "example.com",
      cookies: [
        observedCookie({ name: "sid", domain: ".Example.COM.", expires: -1 }),
      ],
      connectionId: "connection-1",
    });

    // Claimed under the canonical spelling, which is the one the jar - and so
    // the observer's release - will use.
    expect(
      harness.headlessOriginKeyIds.has(
        cookieKeyId({ domain: ".example.com", name: "sid", path: "/" }),
      ),
    ).toBe(true);

    // And the ownership rule reads the jar's own key as host-contributed, so a
    // second observation of the same cookie is still allowed through.
    const second = await harness.apply({
      domain: "example.com",
      cookies: [
        observedCookie({ name: "sid", domain: ".example.com", expires: -1 }),
      ],
      connectionId: "connection-1",
    });
    expect(second.ownedByDesktopCookies).toBe(0);
    expect(second.appliedCookies).toBe(1);
  });

  it("leaves the cookie an expired one names in the jar, and applies the live cookie beside it", async () => {
    // The acceptance test for the implicit sign-out channel: the frame cannot
    // express a removal, so a compromised host's only remaining move is to
    // re-set the live cookie with a past expiry, which Chromium would treat as
    // a delete. The pre-existing cookie must be there afterwards, untouched.
    const harness = new ObservedApplyHarness();
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "live-session",
        domain: "example.com",
      }),
    );

    const result = await harness.applyFrame([
      observedCookie({ name: "csrf", domain: "example.com", expires: -1 }),
      observedCookie({
        name: "sid",
        domain: "example.com",
        expires: pastSeconds(),
      }),
    ]);

    expect(result.outcome).toBe("applied");
    expect(result.appliedCookies).toBe(1);
    expect(result.expiredCookies).toBe(1);
    expect(harness.jar.find("sid")?.value).toBe("live-session");
    expect(harness.jar.names()).toEqual(["csrf", "sid"]);
    expect(log.warn).toHaveBeenCalledWith(
      "[browser-view] refused a host-contributed sign-in",
      expect.objectContaining({ reason: "expired-cookie", cookies: 1 }),
    );
  });

  it("passes a session cookie through: a negative expires is the sentinel, not a past time", async () => {
    const harness = new ObservedApplyHarness();

    const result = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);

    expect(result.expiredCookies).toBe(0);
    expect(harness.jar.find("sid")?.session).toBe(true);
  });

  it("counts a cookie the jar itself refuses instead of failing the frame", async () => {
    const harness = new ObservedApplyHarness();
    harness.jar.refuse("refused");

    const result = await harness.applyFrame([
      observedCookie({ name: "refused", domain: "example.com", expires: -1 }),
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);

    expect(result.outcome).toBe("applied");
    expect(result.appliedCookies).toBe(1);
    expect(result.rejectedCookies).toBe(1);
    expect(harness.jar.names()).toEqual(["sid"]);
  });

  it("keeps going past a malformed cookie in the MIDDLE of a frame, and still flushes", async () => {
    // These three are wire-legal - the protocol schema takes any string - but
    // the desktop's own cookie schema THROWS on each of them rather than
    // answering with a failed parse. A throw that escapes the per-cookie guard
    // would abort the loop where it happened, applying an attacker-chosen
    // PREFIX of the frame and skipping the flush, with nothing counted or
    // traced. The jar fake cannot catch this: it only models jar-level
    // refusals, and these never reach the jar.
    const harness = new ObservedApplyHarness();
    const malformed: Record<number, BrowserStorageCookie> = {
      5: {
        ...observedCookie({
          name: "bad-path",
          domain: "example.com",
          expires: -1,
        }),
        path: "",
      },
      9: {
        ...observedCookie({ name: "", domain: "example.com", expires: -1 }),
      },
      14: {
        ...observedCookie({
          name: "no-slash",
          domain: "example.com",
          expires: -1,
        }),
        path: "relative",
      },
    };
    const cookies = Array.from({ length: 20 }, (_unused, index) => {
      return (
        malformed[index] ??
        observedCookie({
          name: `sid-${index}`,
          domain: "example.com",
          expires: -1,
        })
      );
    });

    const result = await harness.applyFrame(cookies);

    expect(result.outcome).toBe("applied");
    expect(result.appliedCookies).toBe(17);
    expect(result.rejectedCookies).toBe(3);
    // Every good cookie AFTER the first malformed one is in the jar - that is
    // the assertion the abort would break.
    expect(harness.jar.names()).toHaveLength(17);
    expect(harness.jar.find("sid-19")).toBeDefined();
    // And the batch was made durable, which an escaped throw would have skipped.
    expect(harness.jar.flushes).toBe(1);
    expect(log.info).toHaveBeenCalledWith(
      "[browser-view] merged a host-contributed sign-in",
      expect.objectContaining({ reason: "applied", cookies: 17, rejected: 3 }),
    );
  });

  it("drops a whole frame that is over the shared per-frame cookie bound", async () => {
    const harness = new ObservedApplyHarness();
    const cookies = Array.from(
      { length: BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_COOKIES + 1 },
      (_unused, index) =>
        observedCookie({
          name: `sid-${index}`,
          domain: "example.com",
          expires: -1,
        }),
    );

    const result = await harness.applyFrame(cookies);

    // Whole-frame, never a prefix: applying an attacker-chosen slice of an
    // over-bound frame is the one direction that fails open.
    expect(result.outcome).toBe("over-bound");
    expect(harness.jar.names()).toEqual([]);
    expect(harness.jar.flushes).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(
      "[browser-view] refused a host-contributed sign-in",
      expect.objectContaining({ reason: "over-bound" }),
    );
  });

  it("refuses a frame for a site the sending connection has not acked forgetting", async () => {
    const harness = new ObservedApplyHarness();
    harness.forgottenAt.set("example.com", 1);

    const result = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);

    expect(result.outcome).toBe("ledger-unacked");
    expect(harness.jar.names()).toEqual([]);
    expect(harness.jar.flushes).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(
      "[browser-view] refused a host-contributed sign-in",
      expect.objectContaining({ reason: "ledger-unacked" }),
    );
  });

  it("refuses per connection, so one host's ack does not vouch for another's frames", async () => {
    // The gate is a happens-before, and a happens-before belongs to the stream
    // that established it: a host that acked the revision pruned before it
    // observed anything, which says nothing about what a DIFFERENT host was
    // holding when it captured.
    const harness = new ObservedApplyHarness();
    harness.forgottenAt.set("example.com", 1);
    harness.ackedByConnection.set("connection-1", 1);
    const cookies = [
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ];

    const acked = await harness.apply({
      domain: "example.com",
      cookies,
      connectionId: "connection-1",
    });
    const unacked = await harness.apply({
      domain: "example.com",
      cookies,
      connectionId: "connection-2",
    });

    expect(acked.outcome).toBe("applied");
    expect(unacked.outcome).toBe("ledger-unacked");
  });

  it("drops a frame whose claimed domain does not derive at all", async () => {
    const harness = new ObservedApplyHarness();
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "live-session",
        domain: "example.com",
      }),
    );

    // Nothing to check the cookies against, so there is nothing the frame can
    // be trusted about - it is refused whole rather than per cookie. The raw
    // claim is what the trace carries, which is why the trace sanitises it.
    const dropped = await harness.apply({
      domain: ".",
      cookies: [observedCookie({ name: "sid", domain: ".", expires: -1 })],
      connectionId: "connection-1",
    });

    expect(dropped.outcome).toBe("domain-mismatch");
    expect(dropped.domain).toBe(".");
    expect(harness.jar.names()).toEqual(["sid"]);
    expect(harness.jar.flushes).toBe(0);
  });

  it("drops the connector-return binding from a frame and applies the rest", async () => {
    const harness = new ObservedApplyHarness();

    const result = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
      observedCookie({
        name: "__Host-connector-return-binding",
        domain: "example.com",
        expires: -1,
      }),
    ]);

    expect(result.outcome).toBe("applied");
    expect(result.appliedCookies).toBe(1);
    expect(harness.jar.names()).toEqual(["sid"]);
  });

  it("never removes: a frame whose every cookie is dropped leaves the jar exactly as it was", async () => {
    const harness = new ObservedApplyHarness();
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "live-session",
        domain: "example.com",
      }),
    );

    const result = await harness.applyFrame([
      observedCookie({ name: "stolen", domain: "evil.test", expires: -1 }),
      observedCookie({
        name: "sid",
        domain: "example.com",
        expires: pastSeconds(),
      }),
    ]);

    expect(result.appliedCookies).toBe(0);
    expect(harness.jar.names()).toEqual(["sid"]);
    expect(harness.jar.find("sid")?.value).toBe("live-session");
    // Nothing reached the jar at all, so it was not even flushed.
    expect(harness.jar.flushes).toBe(0);
  });
});

describe("observed sign-in serialization", () => {
  const LIVE_COOKIE = [
    observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
  ];

  it("queues a merge behind a clear of the same site, and holds it to the ack it arrived with", async () => {
    // The TOCTOU this exists to remove: the applier reads the gate, then
    // awaits, then writes. Serialising the two means a forget cannot be
    // recorded AND cleared inside that await - the merge runs after the clear,
    // and its read sees the forget. Here the frame arrives first, the user
    // forgets the site while the frame waits, and the home even acks it before
    // the clear lets go: the frame was still sent before the home pruned.
    const harness = new ObservedApplyHarness();
    let releaseClear = (): void => undefined;
    const clearRunning = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    const clear = harness.serializer.runOnDomain(
      "example.com",
      () => clearRunning,
    );

    const applied = harness.applyFrame(LIVE_COOKIE);
    await vi.advanceTimersByTimeAsync(0);
    // Still queued: the clear holds the site.
    expect(harness.jar.names()).toEqual([]);
    harness.forgottenAt.set("example.com", 1);
    harness.ackedByConnection.set("connection-1", 1);

    releaseClear();
    await clear;
    const result = await applied;

    expect(result.outcome).toBe("ledger-unacked");
    expect(harness.jar.names()).toEqual([]);
  });

  it("lets an unrelated site through while one site is held", async () => {
    const harness = new ObservedApplyHarness();
    let releaseClear = (): void => undefined;
    const clearRunning = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    const clear = harness.serializer.runOnDomain(
      "example.com",
      () => clearRunning,
    );

    const result = await harness.apply({
      domain: "other.test",
      cookies: [
        observedCookie({ name: "sid", domain: "other.test", expires: -1 }),
      ],
      connectionId: "connection-1",
    });

    // A merge for one site must not wait behind a clear of another; only
    // same-site work has an ordering to get wrong.
    expect(result.outcome).toBe("applied");
    releaseClear();
    await clear;
  });

  it("holds every site behind a forget-all barrier", async () => {
    const harness = new ObservedApplyHarness();
    let releaseForget = (): void => undefined;
    const forgetRunning = new Promise<void>((resolve) => {
      releaseForget = resolve;
    });
    const forget = harness.serializer.runOnEveryDomain(
      () => forgetRunning,
      30_000,
    );

    const applied = harness.applyFrame(LIVE_COOKIE);
    await vi.advanceTimersByTimeAsync(0);
    // A forget names no site, so nothing may be written to any of them until
    // the jar is empty.
    expect(harness.jar.names()).toEqual([]);

    releaseForget();
    await forget;
    await applied;
    expect(harness.jar.names()).toEqual(["sid"]);
  });
});

describe("observed frame rate limiting", () => {
  it("admits exactly one replay burst per connection, then refuses, and refills over time", async () => {
    const harness = new ObservedApplyHarness();
    const frame = (
      connectionId: string,
    ): Promise<BrowserObservedProfileResult> =>
      harness.apply({
        domain: "example.com",
        cookies: [
          observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
        ],
        connectionId,
      });

    for (
      let sent = 0;
      sent < BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_BURST;
      sent += 1
    ) {
      const result = await frame("connection-1");
      // The host paces an attach replay to exactly this many frames, so a
      // limiter that refused any of them would truncate a legitimate reconnect
      // and leave the user signed out with nothing reporting why.
      expect(result.outcome).toBe("applied");
    }

    expect((await frame("connection-1")).outcome).toBe("rate-limited");
    // A second stream of the same desktop gets its own replay from the host,
    // paced against the same burst - so it must not be charged the first's.
    expect((await frame("connection-2")).outcome).toBe("applied");

    await vi.advanceTimersByTimeAsync(1_000);
    expect((await frame("connection-1")).outcome).toBe("applied");
    expect((await frame("connection-1")).outcome).toBe("rate-limited");
    expect(log.warn).toHaveBeenCalledWith(
      "[browser-view] refused a host-contributed sign-in",
      expect.objectContaining({ reason: "rate-limited" }),
    );
  });

  it("V-10: a seed is exempt from the rate governor - only the observed replay door is priced", async () => {
    const harness = new ObservedApplyHarness();
    const admit = vi.spyOn(harness.governor, "admit").mockReturnValue(false);
    const cookies = [
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ];

    // An always-refusing governor still drops the observed-source frame.
    const observedResult = await harness.apply({
      domain: "example.com",
      cookies,
      connectionId: "connection-1",
    });
    expect(observedResult.outcome).toBe("rate-limited");

    admit.mockClear();

    // The SAME input, declared as a seed, is applied instead - and the
    // governor is not even consulted for it, because a seed is one tab being
    // born, already bounded by the tab-create rate and the per-frame cookie
    // bound, not the host's unsolicited replay budget.
    const seedResult = await harness.applySeed({
      domain: "example.com",
      cookies,
      connectionId: "connection-1",
    });
    expect(seedResult.outcome).toBe("applied");
    expect(admit).not.toHaveBeenCalled();
  });
});

describe("observed sign-in ownership rule", () => {
  /**
   * The rule in one place (universal-sign-in ticket 08, security review root
   * cause D): the jar holds `sid` because the user signed in HERE, so no host
   * may write that key - whatever value, expiry or path it dresses the write
   * in - while a key the jar has never held is exactly what carry-over is for.
   */
  it("refuses a key the desktop's own browsing owns and applies the new one beside it", async () => {
    const harness = new ObservedApplyHarness();
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "desktop-session",
        domain: "example.com",
      }),
    );

    const result = await harness.applyFrame([
      observedCookie({
        name: "sid",
        domain: "example.com",
        expires: futureSeconds(),
      }),
      observedCookie({ name: "csrf", domain: "example.com", expires: -1 }),
    ]);

    expect(result.outcome).toBe("applied");
    expect(result.ownedByDesktopCookies).toBe(1);
    expect(result.appliedCookies).toBe(1);
    expect(harness.jar.find("sid")?.value).toBe("desktop-session");
    expect(harness.jar.names()).toEqual(["csrf", "sid"]);
    expect(log.warn).toHaveBeenCalledWith(
      "[browser-view] refused a host-contributed sign-in",
      expect.objectContaining({ reason: "owned-by-desktop", cookies: 1 }),
    );
  });

  it("lets the contributing host update the key its own earlier frame introduced", async () => {
    const harness = new ObservedApplyHarness();

    await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);
    // The applier claims what it writes, so the refresh a live remote session
    // sends a minute later is an UPDATE rather than an overwrite.
    const refreshed = await harness.applyFrame([
      {
        ...observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
        value: "rotated",
      },
    ]);

    expect(refreshed.ownedByDesktopCookies).toBe(0);
    expect(refreshed.appliedCookies).toBe(1);
    expect(harness.jar.find("sid")?.value).toBe("rotated");
    expect(harness.announcedKeys).toEqual([
      { domain: "example.com", name: "sid", path: "/" },
      { domain: "example.com", name: "sid", path: "/" },
    ]);
  });

  it("refuses the two-second expiry against a desktop-owned key: the overwrite IS the delete", async () => {
    // `expires = now + 2` passes the expired-cookie gate by construction - it
    // is in the future - so this is the shape that gate cannot see, and the
    // one the ownership rule exists for.
    const harness = new ObservedApplyHarness();
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "desktop-session",
        domain: "example.com",
      }),
    );

    const result = await harness.applyFrame([
      observedCookie({
        name: "sid",
        domain: "example.com",
        expires: Date.now() / 1_000 + 2,
      }),
    ]);

    expect(result.ownedByDesktopCookies).toBe(1);
    expect(result.expiredCookies).toBe(0);
    expect(harness.jar.find("sid")?.value).toBe("desktop-session");
  });

  it("refuses a path-scoped shadow of a desktop-owned name: the shadow IS the overwrite", async () => {
    const harness = new ObservedApplyHarness();
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "desktop-session",
        domain: "example.com",
      }),
    );

    // `/app` is a different (name, domain, path) triple, so a key-level rule
    // reads it as an add. It is not one. RFC 6265 orders the `Cookie` header
    // longest-path-first and mainstream parsers take the first occurrence of a
    // name, so on every request the user makes under `/app` this IS the
    // session - an overwrite performed under another key. Hence the ownership
    // unit is (name, registrable domain).
    const shadow = await harness.applyFrame([
      {
        ...observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
        path: "/app",
      },
    ]);

    expect(shadow.ownedByDesktopCookies).toBe(1);
    expect(shadow.appliedCookies).toBe(0);
    expect(harness.jar.names()).toEqual(["sid"]);
    expect(harness.jar.find("sid")?.value).toBe("desktop-session");
  });

  it("refuses a domain-form shadow of a desktop-owned name, `.example.com` against `example.com`", async () => {
    // The same trick by domain rather than path: a host-only `example.com`
    // cookie and a `.example.com` one are two keys the browser will send
    // together, and which the server reads is not the sender's to decide.
    const harness = new ObservedApplyHarness();
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "desktop-session",
        domain: "example.com",
      }),
    );

    const shadow = await harness.applyFrame([
      observedCookie({ name: "sid", domain: ".example.com", expires: -1 }),
    ]);

    expect(shadow.ownedByDesktopCookies).toBe(1);
    expect(shadow.appliedCookies).toBe(0);
    expect(harness.jar.find("sid")?.value).toBe("desktop-session");

    // And a subdomain form is refused for the same reason: the scope the rule
    // reasons over is the registrable domain, which is the scope the jar read
    // returns.
    const subdomain = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "app.example.com", expires: -1 }),
    ]);
    expect(subdomain.ownedByDesktopCookies).toBe(1);
    expect(harness.jar.names()).toEqual(["sid"]);
  });

  it("refuses a desktop-owned name the jar holds on a host under the site", async () => {
    const harness = new ObservedApplyHarness();
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "desktop-session",
        domain: "accounts.example.com",
      }),
    );

    const shadow = await harness.applyFrame([
      observedCookie({ name: "sid", domain: ".example.com", expires: -1 }),
    ]);

    expect(shadow.ownedByDesktopCookies).toBe(1);
    expect(shadow.appliedCookies).toBe(0);
    expect(harness.jar.names()).toEqual(["sid"]);
  });

  it("hands back the claim over a key the jar refused, instead of keeping a right to a cookie nobody wrote", async () => {
    // Chromium refuses cookies the applier cannot predict from the wire alone.
    // The claim is taken BEFORE the write (which is what stops the applier's
    // own inserts handing the key straight back), so a refusal leaves a
    // standing update right over a key that does not exist - and the user's
    // own later sign-in would spend it rather than revoke it.
    const harness = new ObservedApplyHarness();
    harness.jar.refuse("sid");

    const result = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
      observedCookie({ name: "csrf", domain: "example.com", expires: -1 }),
    ]);

    expect(result.appliedCookies).toBe(1);
    expect(result.rejectedCookies).toBe(1);
    expect(harness.releasedKeys).toEqual([
      { domain: "example.com", name: "sid", path: "/" },
    ]);
    // The refused key is the desktop's again; the one that landed is not.
    expect(
      harness.headlessOriginKeyIds.has(
        cookieKeyId({ domain: "example.com", name: "sid", path: "/" }),
      ),
    ).toBe(false);
    expect(
      harness.headlessOriginKeyIds.has(
        cookieKeyId({ domain: "example.com", name: "csrf", path: "/" }),
      ),
    ).toBe(true);

    // So the user's own sign-in on this machine owns `sid`, and the host that
    // failed to write it cannot come back and replace it.
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "desktop-session",
        domain: "example.com",
      }),
    );
    harness.jar.refuse("nothing");
    const replay = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);
    expect(replay.ownedByDesktopCookies).toBe(1);
    expect(harness.jar.find("sid")?.value).toBe("desktop-session");
  });

  it("records no durable custody for a write bound for the ephemeral jar", async () => {
    // Saved logins are off, so `partitionForProfile` sends `primary` guests to
    // the in-memory jar. The sign-in still reaches the user's live tiles - but
    // a durable mark would describe a cookie that dies at quit, and would
    // still be standing as an update right over the user's own login the day
    // they turn saving back on.
    const harness = new ObservedApplyHarness();
    harness.durableJar = false;

    const applied = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);

    expect(applied.appliedCookies).toBe(1);
    expect(harness.announcedKeys).toEqual([]);
    expect(harness.headlessOriginKeyIds.size).toBe(0);

    // The stated cost of that, pinned so it is a decision rather than a
    // surprise: nothing recorded the contribution, so the host cannot update
    // it either. The cookie it already placed keeps working.
    const refresh = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);
    expect(refresh.ownedByDesktopCookies).toBe(1);
  });

  it("reads the jar from inside the domain's serialized section", async () => {
    // The ownership test is only an ordering fact if the read it is made from
    // happens where no other jar work for the site can interleave. Pinned by
    // parking the read: while it is parked, other work queued for the same
    // domain must not have started.
    const harness = new ObservedApplyHarness();
    let releaseRead = (): void => undefined;
    harness.readGate = new Promise<void>((resolve) => {
      releaseRead = () => resolve();
    });
    let queuedRan = false;

    const applying = harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);
    const queued = harness.serializer.runOnDomain("example.com", () => {
      queuedRan = true;
      return Promise.resolve();
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(queuedRan).toBe(false);

    releaseRead();
    await applying;
    await queued;
    expect(queuedRan).toBe(true);
  });

  it.each([
    {
      change: "a sign-out of the site",
      outcome: "removal-unanswered",
      land: (harness: ObservedApplyHarness): void => {
        harness.unansweredRemovalSites.add("example.com");
      },
    },
    {
      change: "a forget of the site",
      outcome: "ledger-unacked",
      land: (harness: ObservedApplyHarness): void => {
        harness.forgottenAt.set("example.com", 1);
      },
    },
  ])(
    "writes nothing and keeps no claim when $change lands while it reads the jar",
    async ({ outcome, land }) => {
      const harness = new ObservedApplyHarness();
      let releaseRead = (): void => undefined;
      harness.readGate = new Promise<void>((resolve) => {
        releaseRead = () => resolve();
      });

      const applying = harness.applyFrame([
        observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
      ]);
      await vi.advanceTimersByTimeAsync(0);
      land(harness);
      releaseRead();

      expect((await applying).outcome).toBe(outcome);
      expect(await harness.jar.get({ domain: "example.com" })).toEqual([]);
      expect(harness.headlessOriginKeyIds.size).toBe(0);
    },
  );

  it("refuses a stale slice replayed over a cookie the desktop rotated after contributing it", async () => {
    // The reconnect shape: the host contributed `sid`, the user then signed in
    // again on this machine (which is what hands the key back), and the host
    // comes back from being offline still asserting its old slice.
    const harness = new ObservedApplyHarness();
    await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);
    harness.headlessOriginKeyIds.delete(
      cookieKeyId({ domain: "example.com", name: "sid", path: "/" }),
    );
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "rotated-here",
        domain: "example.com",
      }),
    );

    const replayed = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);

    expect(replayed.ownedByDesktopCookies).toBe(1);
    expect(harness.jar.find("sid")?.value).toBe("rotated-here");
  });

  it("MUTATION GUARD: with the rule disabled the same frame destroys the desktop's session", async () => {
    // The point of this one is to fail if the guard above is ever made
    // vacuous: the assertions elsewhere in this block only mean something
    // because the write they refuse is a write that would otherwise land.
    const harness = new ObservedApplyHarness();
    harness.ownershipRuleEnabled = false;
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "desktop-session",
        domain: "example.com",
      }),
    );

    const result = await harness.applyFrame([
      observedCookie({
        name: "sid",
        domain: "example.com",
        expires: Date.now() / 1_000 + 2,
      }),
    ]);

    expect(result.ownedByDesktopCookies).toBe(0);
    expect(result.appliedCookies).toBe(1);
    expect(harness.jar.find("sid")?.value).not.toBe("desktop-session");
  });
});

describe("observed sign-in compare-before-set (ticket 03)", () => {
  /**
   * `mergeObservedProfileCookies` (`browser-storage-state.ts`) now compares a
   * survivor against its live jar counterpart before writing it, so an
   * unchanged echo of a cookie this desktop already contributed produces no
   * `cookies.set` call and no `cookie-changed` event - only the count that
   * gates seeded origins.
   */
  it("skips cookies.set for a survivor identical to its jar counterpart, and still counts it as applied", async () => {
    const harness = new ObservedApplyHarness();
    const original = observedCookie({
      name: "sid",
      domain: "example.com",
      expires: futureSeconds(),
    });
    await harness.applyFrame([original]);
    const setSpy = vi.spyOn(harness.jar, "set");

    const result = await harness.applyFrame([original]);

    expect(result.outcome).toBe("applied");
    expect(result.appliedCookies).toBe(1);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it("sets exactly the survivor whose value differs, leaving an identical sibling untouched", async () => {
    const harness = new ObservedApplyHarness();
    const unchanged = observedCookie({
      name: "csrf",
      domain: "example.com",
      expires: futureSeconds(),
    });
    const original = observedCookie({
      name: "sid",
      domain: "example.com",
      expires: futureSeconds(),
    });
    await harness.applyFrame([unchanged, original]);
    const setSpy = vi.spyOn(harness.jar, "set");
    const rotated = { ...original, value: "rotated" };

    const result = await harness.applyFrame([unchanged, rotated]);

    expect(result.appliedCookies).toBe(2);
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(harness.jar.find("sid")?.value).toBe("rotated");
    expect(harness.jar.find("csrf")?.value).toBe("csrf-value");
  });

  it("re-reads the live jar on every apply, so a value that changes and then reverts is written both times", async () => {
    const harness = new ObservedApplyHarness();
    const original = observedCookie({
      name: "sid",
      domain: "example.com",
      expires: futureSeconds(),
    });
    await harness.applyFrame([original]);
    const setSpy = vi.spyOn(harness.jar, "set");

    const rotated = { ...original, value: "rotated" };
    const changedResult = await harness.applyFrame([rotated]);
    expect(changedResult.appliedCookies).toBe(1);
    expect(setSpy).toHaveBeenCalledTimes(1);

    // A stale, first-seen comparison would keep comparing against the
    // ORIGINAL value forever and never see this as a change either.
    const revertedResult = await harness.applyFrame([original]);
    expect(revertedResult.appliedCookies).toBe(1);
    expect(setSpy).toHaveBeenCalledTimes(2);
    expect(harness.jar.find("sid")?.value).toBe("sid-value");
  });

  it("refuses an identical value for a desktop-owned key rather than treating the match as satisfied", async () => {
    // The comparison only ever runs on what SURVIVES ownership - a desktop-
    // owned name is refused before the applier ever asks whether its value
    // matches, so an attacker cannot use an unchanged-looking echo to slip
    // past `owned-by-desktop`.
    const harness = new ObservedApplyHarness();
    harness.jar.seed(
      seededCookie({
        name: "sid",
        value: "sid-value",
        domain: "example.com",
      }),
    );
    const setSpy = vi.spyOn(harness.jar, "set");

    const result = await harness.applyFrame([
      observedCookie({
        name: "sid",
        domain: "example.com",
        expires: futureSeconds(),
      }),
    ]);

    expect(result.ownedByDesktopCookies).toBe(1);
    expect(result.appliedCookies).toBe(0);
    expect(setSpy).not.toHaveBeenCalled();
  });
});

describe("observed rejection trace sampling", () => {
  const REFUSED: BrowserObservedProfileResult = {
    domain: "example.com",
    outcome: "ledger-unacked",
    appliedCookies: 0,
    domainMismatchCookies: 0,
    expiredCookies: 0,
    ownedByDesktopCookies: 0,
    rejectedCookies: 0,
  };

  it("writes the 1st, 10th and 100th of a repeated rejection, with the running count", () => {
    const governor = new BrowserObservedConnectionGovernor(() => Date.now());
    for (let occurrence = 0; occurrence < 100; occurrence += 1) {
      traceBrowserObservedProfile(REFUSED, {
        source: "observed",
        hostId: "host-1",
        connectionId: "connection-1",
        governor,
      });
    }

    // Rejections arrive at wire rate and carry a sender-chosen domain, so a
    // line each is the flood it describes. Exponential sampling keeps the first
    // occurrence and the magnitude and drops the repetition.
    expect(log.warn).toHaveBeenCalledTimes(3);
    expect(log.warn).toHaveBeenNthCalledWith(
      1,
      "[browser-view] refused a host-contributed sign-in",
      expect.objectContaining({ reason: "ledger-unacked", occurrences: 1 }),
    );
    expect(log.warn).toHaveBeenNthCalledWith(
      3,
      "[browser-view] refused a host-contributed sign-in",
      expect.objectContaining({ reason: "ledger-unacked", occurrences: 100 }),
    );
  });

  it("tallies each reason and each connection on its own", () => {
    const governor = new BrowserObservedConnectionGovernor(() => Date.now());
    traceBrowserObservedProfile(REFUSED, {
      source: "observed",
      hostId: "host-1",
      connectionId: "connection-1",
      governor,
    });
    traceBrowserObservedProfile(
      { ...REFUSED, outcome: "over-bound" },
      {
        source: "observed",
        hostId: "host-1",
        connectionId: "connection-1",
        governor,
      },
    );
    traceBrowserObservedProfile(REFUSED, {
      source: "observed",
      hostId: "host-1",
      connectionId: "connection-2",
      governor,
    });
    // The second `ledger-unacked` on connection-1 is the coalesced one.
    traceBrowserObservedProfile(REFUSED, {
      source: "observed",
      hostId: "host-1",
      connectionId: "connection-1",
      governor,
    });

    expect(log.warn).toHaveBeenCalledTimes(3);
  });
});

describe("observed sign-in echo", () => {
  it("produces exactly one delta round for one applied frame", async () => {
    const harness = new ObservedApplyHarness();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = new BrowserCookieChangeObserver({
      isJustUsed: () => false,
      cookies: harness.jar,
      emit: (delta) => deltas.push(delta),
      now: () => Date.now(),
      removalGraceClock: null,
      // This test is about additions, which no removal guard touches, so one
      // faked clock answers for both.
      coalesceWindowMs: BROWSER_COOKIE_DELTA_WINDOW_MS,
      singleHome: false,
      onSiteRemoval: () => undefined,
      onLocalCookieWrite: () => undefined,
    });
    observer.attach();

    const result = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
      observedCookie({ name: "csrf", domain: "example.com", expires: -1 }),
      observedCookie({
        name: "sub",
        domain: "app.example.com",
        expires: futureSeconds(),
      }),
    ]);
    expect(result.appliedCookies).toBe(3);

    // The echo is deliberately NOT suppressed: it is what converges the user's
    // other hosts on the jar. What must not happen is amplification.
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.cookies.map((cookie) => cookie.name).sort()).toEqual([
      "csrf",
      "sid",
      "sub",
    ]);
    expect(deltas[0]?.removedKeys).toEqual([]);

    // Nothing re-opens a window on its own: the loop terminates here, and the
    // host's own no-op merge is what stops it coming back the other way.
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS * 3);
    expect(deltas).toHaveLength(1);

    observer.dispose();
  });
});

describe("observed sign-in debug drop (ticket 04)", () => {
  afterEach(() => {
    delete process.env.TRAYCER_DEBUG_DROP_HOST_OBSERVATIONS;
  });

  it("drops an observed frame for a domain named in TRAYCER_DEBUG_DROP_HOST_OBSERVATIONS", async () => {
    // Comma-separated, trimmed, and case-folded through the same
    // `registrableDomain` the frame's own claim goes through - so a dev
    // pointing the list at "Example.COM" still matches "example.com".
    process.env.TRAYCER_DEBUG_DROP_HOST_OBSERVATIONS =
      "other.test, Example.COM";
    const harness = new ObservedApplyHarness();

    const result = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);

    expect(result.outcome).toBe("debug-dropped");
    expect(harness.jar.names()).toEqual([]);
    expect(harness.jar.flushes).toBe(0);
    // Not a real refusal a support log's aggregate trace should carry.
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
    // The jar was never read, so the decision batch carries no verdict on any
    // of the three change flags - only the refusal.
    expect(lastDecisionsLog().decisions).toEqual([
      {
        domain: "example.com",
        name: "sid",
        path: "/",
        outcome: "refused:debug-dropped",
        valueChanged: null,
        expiryChanged: null,
        attributesChanged: null,
      },
    ]);
  });

  it("still drops the frame when the drop list matches, even with the log level below debug (S2)", async () => {
    process.env.TRAYCER_DEBUG_DROP_HOST_OBSERVATIONS = "example.com";
    const harness = new ObservedApplyHarness();

    vi.mocked(isDebugEnabled).mockReturnValueOnce(false);
    const result = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);

    expect(result.outcome).toBe("debug-dropped");
    expect(harness.jar.names()).toEqual([]);
  });

  it("leaves a frame alone when its domain is not named in the drop list", async () => {
    process.env.TRAYCER_DEBUG_DROP_HOST_OBSERVATIONS = "other.test";
    const harness = new ObservedApplyHarness();

    const result = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);

    expect(result.outcome).toBe("applied");
    expect(harness.jar.names()).toEqual(["sid"]);
  });

  it("does not drop a seed even when its domain is named in the drop list - only the observed door is gated", async () => {
    process.env.TRAYCER_DEBUG_DROP_HOST_OBSERVATIONS = "example.com";
    const harness = new ObservedApplyHarness();

    const result = await harness.applySeed({
      domain: "example.com",
      cookies: [
        observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
      ],
      connectionId: "connection-1",
    });

    expect(result.outcome).toBe("applied");
    expect(harness.jar.names()).toEqual(["sid"]);
  });
});

describe("observed sign-in decision log (ticket 04 instrumentation)", () => {
  it("emits one decision per cookie: identical, value/expiry/attributes-only changes, a brand-new key, and an owned refusal", async () => {
    const harness = new ObservedApplyHarness();
    // Seeded directly into the jar, not through an apply - so no observation
    // ever claimed it, and it is desktop-owned exactly like a real sign-in
    // performed on this machine.
    harness.jar.seed(
      seededCookie({
        name: "owned",
        value: "desktop-owns-it",
        domain: "example.com",
      }),
    );
    const expiresSoon = Math.floor(Date.now() / 1_000) + 3_600;
    const expiresLater = expiresSoon + 3_600;

    // Establishes the baseline every "changed" case in the next frame is
    // compared against.
    await harness.applyFrame([
      observedCookie({
        name: "unchanged",
        domain: "example.com",
        expires: expiresSoon,
      }),
      observedCookie({
        name: "will-change-value",
        domain: "example.com",
        expires: expiresSoon,
      }),
      observedCookie({
        name: "will-change-expiry",
        domain: "example.com",
        expires: expiresSoon,
      }),
      observedCookie({
        name: "will-change-attrs",
        domain: "example.com",
        expires: expiresSoon,
      }),
    ]);

    await harness.applyFrame([
      observedCookie({
        name: "unchanged",
        domain: "example.com",
        expires: expiresSoon,
      }),
      {
        ...observedCookie({
          name: "will-change-value",
          domain: "example.com",
          expires: expiresSoon,
        }),
        value: "rotated",
      },
      observedCookie({
        name: "will-change-expiry",
        domain: "example.com",
        expires: expiresLater,
      }),
      {
        ...observedCookie({
          name: "will-change-attrs",
          domain: "example.com",
          expires: expiresSoon,
        }),
        httpOnly: true,
      },
      observedCookie({
        name: "brand-new",
        domain: "example.com",
        expires: expiresSoon,
      }),
      observedCookie({
        name: "owned",
        domain: "example.com",
        expires: expiresSoon,
      }),
    ]);

    // Exactly one decision batch per apply call - the baseline frame and the
    // mixed frame above - never one per cookie and never skipped.
    expect(
      vi
        .mocked(log.debug)
        .mock.calls.filter(
          ([message]) => message === "[browser-view] observed cookie decisions",
        ),
    ).toHaveLength(2);

    const decisionsLog = lastDecisionsLog();
    expect(decisionsLog.decisions).toHaveLength(6);
    expect(decisionsLog.omitted).toBe(0);
    const byName = new Map(
      decisionsLog.decisions.map((decision) => [decision.name, decision]),
    );

    expect(byName.get("unchanged")).toMatchObject({
      outcome: "identical",
      valueChanged: false,
      expiryChanged: false,
      attributesChanged: false,
    });
    expect(byName.get("will-change-value")).toMatchObject({
      outcome: "applied",
      valueChanged: true,
      expiryChanged: false,
      attributesChanged: false,
    });
    expect(byName.get("will-change-expiry")).toMatchObject({
      outcome: "applied",
      valueChanged: false,
      expiryChanged: true,
      attributesChanged: false,
    });
    expect(byName.get("will-change-attrs")).toMatchObject({
      outcome: "applied",
      valueChanged: false,
      expiryChanged: false,
      attributesChanged: true,
    });
    // Never seen before: absent from the jar snapshot means every flag reads
    // "changed", per contract.
    expect(byName.get("brand-new")).toMatchObject({
      outcome: "applied",
      valueChanged: true,
      expiryChanged: true,
      attributesChanged: true,
    });
    const owned = byName.get("owned");
    expect(owned?.outcome).toBe("refused:owned-by-desktop");
    // The jar WAS read for this cookie (it lost to the ownership rule, not to
    // an early whole-frame refusal), so its flags are real booleans, not null.
    expect(owned?.valueChanged).not.toBeNull();

    // No cookie value ever reaches the log line - only the seven documented
    // keys per decision.
    for (const decision of decisionsLog.decisions) {
      expect(Object.keys(decision).sort()).toEqual([
        "attributesChanged",
        "domain",
        "expiryChanged",
        "name",
        "outcome",
        "path",
        "valueChanged",
      ]);
    }
  });

  it("caps the decision batch at 64 entries and reports the rest as omitted", async () => {
    const harness = new ObservedApplyHarness();
    const cookies = Array.from({ length: 70 }, (_unused, index) =>
      observedCookie({
        name: `sid-${index}`,
        domain: "example.com",
        expires: -1,
      }),
    );

    await harness.applyFrame(cookies);

    const decisionsLog = lastDecisionsLog();
    expect(decisionsLog.decisions).toHaveLength(64);
    expect(decisionsLog.omitted).toBe(6);
    expect(decisionsLog.decisions[63]?.name).toBe("sid-63");
  });

  it("leaves every decision's change flags null when the whole frame is refused before the jar is read", async () => {
    const harness = new ObservedApplyHarness();

    const result = await harness.apply({
      domain: ".",
      cookies: [observedCookie({ name: "sid", domain: ".", expires: -1 })],
      connectionId: "connection-1",
    });

    expect(result.outcome).toBe("domain-mismatch");
    expect(lastDecisionsLog().decisions).toEqual([
      {
        domain: ".",
        name: "sid",
        path: "/",
        outcome: "refused:domain-mismatch",
        valueChanged: null,
        expiryChanged: null,
        attributesChanged: null,
      },
    ]);
  });

  it("leaves flags null for a ledger-unacked refusal too, even though that check runs inside the domain's queue", async () => {
    const harness = new ObservedApplyHarness();
    harness.forgottenAt.set("example.com", 1);

    const result = await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);

    expect(result.outcome).toBe("ledger-unacked");
    expect(lastDecisionsLog().decisions).toEqual([
      {
        domain: "example.com",
        name: "sid",
        path: "/",
        outcome: "refused:ledger-unacked",
        valueChanged: null,
        expiryChanged: null,
        attributesChanged: null,
      },
    ]);
  });
});

describe("observed sign-in decision log gate (S2)", () => {
  // `sanitizeLogFields` also runs for the always-on aggregate INFO/WARN trace
  // (`traceBrowserObservedProfile`), so "not called at all" would be the wrong
  // assertion - these filter to the shape only the gated decision batch
  // produces: a per-cookie decision object carries `valueChanged`, which
  // nothing else this module sanitizes or stringifies does.
  const isDecisionSanitizeCall = (call: unknown[]): boolean => {
    const [value] = call;
    return (
      typeof value === "object" &&
      value !== null &&
      "valueChanged" in (value as Record<string, unknown>)
    );
  };
  const isDecisionStringifyCall = (call: unknown[]): boolean => {
    const [value] = call;
    return (
      typeof value === "object" &&
      value !== null &&
      "decisions" in (value as Record<string, unknown>) &&
      "omitted" in (value as Record<string, unknown>)
    );
  };

  it("skips the decision batch's own formatting (sanitize + JSON.stringify) and its log line when the log level is below debug, without changing the apply outcome", async () => {
    const harness = new ObservedApplyHarness();
    // Baseline through an observed apply (not a direct jar seed, which would
    // make the key desktop-owned and refuse the rotation below).
    await harness.applyFrame([
      observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
    ]);
    vi.mocked(log.debug).mockClear();
    vi.mocked(sanitizeLogFields).mockClear();

    const stringifySpy = vi.spyOn(JSON, "stringify");
    try {
      vi.mocked(isDebugEnabled).mockReturnValueOnce(false);
      const result = await harness.applyFrame([
        {
          ...observedCookie({
            name: "sid",
            domain: "example.com",
            expires: -1,
          }),
          value: "rotated",
        },
      ]);

      expect(result.outcome).toBe("applied");
      expect(result.appliedCookies).toBe(1);
      expect(harness.jar.names()).toEqual(["sid"]);
      expect(
        vi
          .mocked(log.debug)
          .mock.calls.filter(
            ([message]) =>
              message === "[browser-view] observed cookie decisions",
          ),
      ).toHaveLength(0);
      expect(
        vi.mocked(sanitizeLogFields).mock.calls.filter(isDecisionSanitizeCall),
      ).toHaveLength(0);
      expect(
        stringifySpy.mock.calls.filter(isDecisionStringifyCall),
      ).toHaveLength(0);

      // The gate reads the level fresh on every call rather than latching
      // off: the very next apply, with debug back on, still formats and logs
      // a decision batch.
      stringifySpy.mockClear();
      await harness.applyFrame([
        observedCookie({ name: "sid", domain: "example.com", expires: -1 }),
      ]);
      expect(lastDecisionsLog().decisions).toHaveLength(1);
      expect(
        vi.mocked(sanitizeLogFields).mock.calls.filter(isDecisionSanitizeCall),
      ).toHaveLength(1);
      expect(
        stringifySpy.mock.calls.filter(isDecisionStringifyCall),
      ).toHaveLength(1);
    } finally {
      stringifySpy.mockRestore();
    }
  });
});
