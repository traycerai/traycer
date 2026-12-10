import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Cookie } from "electron";
import type {
  BrowserCookieKey,
  BrowserPrimaryProfileDelta,
  BrowserPrimaryProfileRemovedCookieKey,
} from "@traycer/protocol/host/browser/contracts";
import { browserCookieValueDigest } from "@traycer/protocol/host/browser/cookie-value-digest";
import {
  BROWSER_COOKIE_DELTA_MAX_WAIT_MS,
  BROWSER_COOKIE_DELTA_WINDOW_MS,
  BROWSER_COOKIE_REMOVAL_GRACE_MS,
  BrowserCookieChangeObserver,
  type BrowserCookieChangeSource,
} from "../browser-cookie-change-observer";
import { isDebugEnabled, log, sanitizeLogFields } from "../../../app/logger";
import { browserStorageCookies } from "../browser-storage-state";
import {
  makeCookie,
  makeSessionCookie,
  matchesDomainFilter,
  type CookieChangeListener,
} from "./cookie-jar-fixture";

vi.mock("../../../app/logger", () => ({
  // Defaults to enabled: the existing witnessed-removal log assertions in
  // this file depend on the diagnostic actually running.
  isDebugEnabled: vi.fn(() => true),
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  // The real one, near enough for these assertions: what matters is that the
  // trace passes its fields through a truncating redactor at all. Wrapped in
  // `vi.fn` (identical behaviour) so the S2 gate test can prove the witnessed-
  // removal call's OWN sanitize is skipped, not merely that the log line
  // never lands.
  sanitizeLogFields: vi.fn((fields: Record<string, unknown>) => fields),
  describeLogError: (error: unknown) => String(error),
}));

/**
 * Minimal stand-in for Electron's `Session["cookies"]`: a jar array plus the
 * single listener slot the observer actually uses, and Electron's own `get`
 * filter.
 */
class FakeCookieChangeSource implements BrowserCookieChangeSource {
  private readonly jar: Cookie[] = [];
  private listener: CookieChangeListener | null = null;

  get(filter: { readonly domain?: string }): Promise<Cookie[]> {
    const domain = filter.domain;
    return Promise.resolve(
      domain === undefined
        ? [...this.jar]
        : this.jar.filter((cookie) =>
            matchesDomainFilter(cookie.domain ?? "", domain),
          ),
    );
  }

  on(_event: "changed", listener: CookieChangeListener): void {
    this.listener = listener;
  }

  off(_event: "changed", listener: CookieChangeListener): void {
    if (this.listener === listener) this.listener = null;
  }

  /** Adds a cookie to the jar without firing a `changed` event - pre-existing state the observer never saw appear. */
  seed(cookie: Cookie): void {
    this.jar.push(cookie);
  }

  /** Upserts a cookie and fires the matching `changed` event - jar first, then event, exactly as Chromium does it. */
  set(cookie: Cookie): void {
    this.upsert(cookie);
    this.emit(cookie, "explicit", false);
  }

  /** Removes a cookie from the jar and fires the matching removal event. */
  remove(cookie: Cookie): void {
    this.removeWithCause(cookie, "explicit");
  }

  /**
   * The same, under one of Chromium's other removal causes: `expired` for the
   * expiry sweep, `evicted` for capacity garbage collection, and
   * `expired-overwrite` for a `Set-Cookie` carrying a past date - which is a
   * server-side sign-out and stays witnessable.
   */
  removeWithCause(cookie: Cookie, cause: string): void {
    const index = this.indexOf(cookie);
    if (index !== -1) this.jar.splice(index, 1);
    this.emit(cookie, cause, true);
  }

  private upsert(cookie: Cookie): void {
    const index = this.indexOf(cookie);
    if (index === -1) this.jar.push(cookie);
    else this.jar[index] = cookie;
  }

  private indexOf(cookie: Cookie): number {
    return this.jar.findIndex(
      (existing) =>
        existing.name === cookie.name &&
        existing.domain === cookie.domain &&
        existing.path === cookie.path,
    );
  }

  private emit(cookie: Cookie, cause: string, removed: boolean): void {
    if (this.listener === null) {
      throw new Error("FakeCookieChangeSource fired before attach()");
    }
    this.listener({}, cookie, cause, removed);
  }
}

/**
 * The same jar with every `get()` parked until the test releases it. The flush
 * path reads its slice through `cookies.get()`, so holding that promise open is
 * the only way to place a WHOLE suppression - entry and exit both - inside the
 * flush's await, which is the interval neither point-in-time check can see.
 */
class GatedCookieChangeSource extends FakeCookieChangeSource {
  private pendingRead: {
    readonly release: () => void;
    readonly fail: () => void;
  } | null = null;

  override get(filter: { readonly domain?: string }): Promise<Cookie[]> {
    // Read the jar now, resolve later: what the flush ends up holding is the
    // slice as it was when the read started, exactly as a real in-flight read
    // would be.
    const slice = super.get(filter);
    return new Promise<Cookie[]>((resolve, reject) => {
      this.pendingRead = {
        release: () => {
          this.pendingRead = null;
          resolve(slice);
        },
        fail: () => {
          this.pendingRead = null;
          reject(new Error("cookie store read failed"));
        },
      };
    });
  }

  readIsParked(): boolean {
    return this.pendingRead !== null;
  }

  releaseRead(): void {
    this.parkedRead().release();
  }

  failRead(): void {
    this.parkedRead().fail();
  }

  private parkedRead(): {
    readonly release: () => void;
    readonly fail: () => void;
  } {
    const pendingRead = this.pendingRead;
    if (pendingRead === null) throw new Error("no cookie read is parked");
    return pendingRead;
  }
}

/** The same jar, whose next `failures` slice reads reject. */
class FailingReadCookieChangeSource extends FakeCookieChangeSource {
  failures = 0;
  reads = 0;

  override get(filter: { readonly domain?: string }): Promise<Cookie[]> {
    this.reads += 1;
    if (this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(new Error("cookie store read failed"));
    }
    return super.get(filter);
  }
}

/**
 * Every key the observer attributed to this machine's own browsing, in order.
 *
 * It is the ownership rule's one input (universal-sign-in ticket 08): a key
 * that lands here is one a host may no longer overwrite.
 */
const localWrites: BrowserCookieKey[] = [];

/** Every site the observer reported a removal of, as the jar performed it. */
const siteRemovals: string[] = [];

/**
 * A removed key as the observer names it: with the digest of the value the
 * jar dropped, which for a fixture cookie is `<name>-value`, and unmarked.
 */
function removedKey(
  domain: string,
  name: string,
): BrowserPrimaryProfileRemovedCookieKey {
  return {
    domain,
    name,
    path: "/",
    valueDigest: browserCookieValueDigest(`${name}-value`),
    withinRemovalGrace: false,
  };
}

/** The `primary` jar's monotonic clock, apart from the faked wall clock. */
let removalGraceClockMs = 0;

/** An observer configured as the shared `primary` jar's is, attached now. */
function attachPrimaryObserver(
  source: BrowserCookieChangeSource,
  deltas: BrowserPrimaryProfileDelta[],
): BrowserCookieChangeObserver {
  const observer = new BrowserCookieChangeObserver({
    cookies: source,
    emit: (delta) => deltas.push(delta),
    now: () => Date.now(),
    removalGraceClock: () => removalGraceClockMs,
    coalesceWindowMs: BROWSER_COOKIE_DELTA_WINDOW_MS,
    includeSessionCookieRemovals: false,
    onLocalCookieWrite: (key) => localWrites.push(key),
    onSiteRemoval: (site) => siteRemovals.push(site),
  });
  observer.attach();
  return observer;
}

/**
 * The same observer past its first minute, so its removals are unmarked; the
 * first minute has its own tests.
 */
function makeObserver(
  source: BrowserCookieChangeSource,
  deltas: BrowserPrimaryProfileDelta[],
): BrowserCookieChangeObserver {
  const observer = attachPrimaryObserver(source, deltas);
  removalGraceClockMs += BROWSER_COOKIE_REMOVAL_GRACE_MS;
  return observer;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  // The trace assertions below are about what THIS test wrote, and one of them
  // is an absence.
  vi.clearAllMocks();
  localWrites.length = 0;
  siteRemovals.length = 0;
  removalGraceClockMs = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("BrowserCookieChangeObserver coalescing", () => {
  it("collapses three changes across two hosts of one registrable domain into a single delta whose issuedAt is the window-open time", async () => {
    const source = new FakeCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    const openedAt = Date.now();
    const cookieA = makeCookie({ name: "a", domain: "a.example.com" });
    const cookieB = makeCookie({ name: "b", domain: "example.com" });
    const cookieC = makeCookie({ name: "c", domain: "www.example.com" });

    source.set(cookieA);
    await vi.advanceTimersByTimeAsync(500);
    source.set(cookieB);
    await vi.advanceTimersByTimeAsync(400);
    source.set(cookieC);

    // Still inside the window: nothing has flushed yet.
    expect(deltas).toHaveLength(0);

    // The quiet timer is re-armed on every change, so the flush lands
    // BROWSER_COOKIE_DELTA_WINDOW_MS after the LAST change (cookieC, at
    // t=900), not BROWSER_COOKIE_DELTA_WINDOW_MS after the window opened.
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    const delta = deltas[0];
    if (delta === undefined) throw new Error("expected a flushed delta");
    expect(delta.domain).toBe("example.com");
    // issuedAt is when the window opened (the first change), not the later
    // flush time - the host uses it to order captures, so a flush-time stamp
    // would misorder a burst that straddled the window boundary.
    expect(delta.issuedAt).toBe(openedAt);
    expect(delta.cookies.map((cookie) => cookie.name).sort()).toEqual([
      "a",
      "b",
      "c",
    ]);
    // A plain set/refresh removed nothing: this is the load-bearing case,
    // since the host signs live sessions out on exactly this field.
    expect(delta.removedKeys).toEqual([]);

    observer.dispose();
  });

  it("reports only the final state of a scope after a remove-then-reset within the same window", async () => {
    const source = new FakeCookieChangeSource();
    const goneCookie = makeCookie({ name: "gone", domain: "example.com" });
    const resetCookie = makeCookie({ name: "reset", domain: "example.com" });
    source.seed(goneCookie);
    source.seed(resetCookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.remove(goneCookie);
    source.remove(resetCookie);
    source.set(resetCookie);

    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    const delta = deltas[0];
    if (delta === undefined) throw new Error("expected a flushed delta");
    expect(delta.cookies.map((cookie) => cookie.name)).toEqual(["reset"]);
    // `goneCookie` really left the jar and stayed gone - a genuine removal.
    // `resetCookie` was removed then re-set within the same window (Chromium's
    // `overwrite` cause) and is present in the flushed slice, so its claim is
    // a coalescing artifact and must not survive.
    expect(delta.removedKeys).toEqual([removedKey("example.com", "gone")]);

    observer.dispose();
  });

  it("suppressAll mutes every domain while the whole jar is cleared", async () => {
    const source = new FakeCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);
    const first = makeCookie({ name: "sid", domain: "example.com" });
    const second = makeCookie({ name: "sid", domain: "other.test" });
    source.seed(first);
    source.seed(second);

    // A window already open on entry describes a jar about to be destroyed.
    source.set(makeCookie({ name: "pending", domain: "example.com" }));

    await observer.suppressAll(async () => {
      // What `clearStorageData()` looks like from here: a removal for every
      // cookie in the jar, across domains the caller could not enumerate.
      source.remove(first);
      source.remove(second);
      await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
      expect(deltas).toHaveLength(0);
    });

    // Nothing was left armed to fire after the forget either - a delta landing
    // now would re-create the entry the host just shredded.
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(deltas).toHaveLength(0);

    // The observer is muted, not broken: the next real change still coalesces.
    source.set(makeCookie({ name: "fresh", domain: "example.com" }));
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(deltas.map((delta) => delta.domain)).toEqual(["example.com"]);

    observer.dispose();
  });

  it("coalesces separately per registrable domain", async () => {
    const source = new FakeCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.set(makeCookie({ name: "sid", domain: "example.com" }));
    source.set(makeCookie({ name: "sid", domain: "other.test" }));

    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(2);
    expect(deltas.map((delta) => delta.domain).sort()).toEqual([
      "example.com",
      "other.test",
    ]);

    observer.dispose();
  });

  it("carries an IPv6-literal site's cookies in its delta, which the jar files under the bracketed host", async () => {
    const source = new FakeCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.set(makeCookie({ name: "dev-sid", domain: "[::1]" }));

    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    // The scope is the canonical `::1`; its picture has to hold the cookie,
    // or the host reads the slice as emptied and drops it.
    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.domain).toBe("::1");
    expect(deltas[0]?.cookies.map((cookie) => cookie.name)).toEqual([
      "dev-sid",
    ]);

    observer.dispose();
  });
});

describe("BrowserCookieChangeObserver quiet timer and max-wait cap", () => {
  it("flushes once, 2s after the LAST event of a burst - the quiet timer is re-armed on every change", async () => {
    const source = new FakeCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.set(makeCookie({ name: "a", domain: "example.com" }));
    await vi.advanceTimersByTimeAsync(1_500);
    source.set(makeCookie({ name: "b", domain: "example.com" }));
    // Still within the quiet window re-armed by "b": only 1.5s of the
    // required 2s of silence since it landed have passed.
    await vi.advanceTimersByTimeAsync(1_500);
    expect(deltas).toHaveLength(0);

    // The remaining 0.5s of quiet since "b" closes the window.
    await vi.advanceTimersByTimeAsync(500);
    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.cookies.map((cookie) => cookie.name).sort()).toEqual([
      "a",
      "b",
    ]);

    observer.dispose();
  });

  it("caps a continuous 1 Hz writer at the max-wait timer: it never goes quiet, so it flushes at 10s and again at 20s", async () => {
    const source = new FakeCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    const openedAt = Date.now();

    // A change every second never leaves the quiet timer's 2s of silence, so
    // only the max-wait timer - armed on each window's first event - can ever
    // close a window here.
    for (let second = 0; second < 20; second += 1) {
      source.set(makeCookie({ name: `sid-${second}`, domain: "example.com" }));
      await vi.advanceTimersByTimeAsync(1_000);
    }

    const perWindow = BROWSER_COOKIE_DELTA_MAX_WAIT_MS / 1_000;
    expect(deltas).toHaveLength(2);
    expect(deltas[0]?.issuedAt).toBe(openedAt);
    expect(deltas[0]?.cookies).toHaveLength(perWindow);
    expect(deltas[1]?.issuedAt).toBe(
      openedAt + BROWSER_COOKIE_DELTA_MAX_WAIT_MS,
    );
    expect(deltas[1]?.cookies).toHaveLength(2 * perWindow);

    observer.dispose();
  });

  it("includes a change that lands mid-churn in the window's next flush, within the 10s cap", async () => {
    const source = new FakeCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    for (let second = 0; second < 10; second += 1) {
      // A login arrives mid-churn, amid a steady stream of unrelated writes
      // that alone would keep this window open past its quiet timer.
      source.set(
        second === 5
          ? makeCookie({ name: "sid", domain: "example.com" })
          : makeCookie({ name: `noise-${second}`, domain: "example.com" }),
      );
      await vi.advanceTimersByTimeAsync(1_000);
    }

    // The max-wait timer, armed on the window's first event, closes it at 10s
    // regardless of the continuous churn - the login is not left waiting
    // behind an indefinitely-extended quiet window.
    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.cookies.map((cookie) => cookie.name)).toContain("sid");

    observer.dispose();
  });

  it("removal claims survive the timer change: an unrelated re-arming change does not erase a genuine removal", async () => {
    const source = new FakeCookieChangeSource();
    const goneCookie = makeCookie({ name: "sid", domain: "example.com" });
    source.seed(goneCookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.remove(goneCookie);
    // An unrelated change re-arms the quiet timer before the removal's own
    // quiet window would otherwise have closed.
    await vi.advanceTimersByTimeAsync(1_000);
    source.set(makeCookie({ name: "fresh", domain: "example.com" }));
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    const delta = deltas[0];
    if (delta === undefined) throw new Error("expected a flushed delta");
    expect(delta.removedKeys).toEqual([removedKey("example.com", "sid")]);
    expect(delta.cookies.map((cookie) => cookie.name)).toEqual(["fresh"]);

    observer.dispose();
  });
});

describe("BrowserCookieChangeObserver unrepresentable cookies", () => {
  it("still emits the scope's delta when the jar holds a cookie it cannot normalise", async () => {
    const source = new FakeCookieChangeSource();
    // A domain the URL parser cannot place at all. It used to be enough for
    // the domain merely to need normalising (an IDN, a trailing root dot, a
    // capital); H11 made `readCookieDomain` normalise those the way Chromium's
    // own jar does, so only a genuinely malformed one refuses now.
    source.seed(
      makeCookie({ name: "malformed", domain: "ex ample.example.com" }),
    );
    const gone = makeCookie({ name: "gone", domain: "example.com" });
    source.seed(gone);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.remove(gone);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    // One unrepresentable cookie used to throw inside the read and take the
    // whole delta with it - including the removedKeys that are this path's
    // only logout evidence, so a sign-out went unreported.
    expect(deltas).toHaveLength(1);
    const delta = deltas[0];
    if (delta === undefined) throw new Error("expected a flushed delta");
    expect(delta.cookies).toEqual([]);
    expect(delta.removedKeys).toEqual([removedKey("example.com", "gone")]);

    observer.dispose();
  });
});

describe("BrowserCookieChangeObserver removals not yet sent", () => {
  it("names a site whose removal it reported until a delta has carried it, through its slice read and a failed read's retry", async () => {
    const source = new GatedCookieChangeSource();
    const cookie = makeCookie({ name: "sid", domain: "example.com" });
    source.seed(cookie);
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.remove(cookie);
    expect(siteRemovals).toEqual(["example.com"]);
    expect(observer.sitesWithUnsentRemovals()).toEqual(["example.com"]);

    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(source.readIsParked()).toBe(true);
    expect(observer.sitesWithUnsentRemovals()).toEqual(["example.com"]);
    source.failRead();
    await vi.advanceTimersByTimeAsync(0);
    expect(observer.sitesWithUnsentRemovals()).toEqual(["example.com"]);

    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    source.releaseRead();
    await vi.advanceTimersByTimeAsync(0);
    expect(deltas.map((delta) => delta.removedKeys.length)).toEqual([1]);
    expect(observer.sitesWithUnsentRemovals()).toEqual([]);

    // A sign-in opens a window too, and is no removal.
    source.set(makeCookie({ name: "sid", domain: "other.test" }));
    expect(observer.sitesWithUnsentRemovals()).toEqual([]);
    observer.dispose();
  });
});

describe("BrowserCookieChangeObserver suppression across an in-flight read", () => {
  it("drops a slice whose read spanned a whole suppression - one that opened AND closed inside the await", async () => {
    const source = new GatedCookieChangeSource();
    const cookie = makeCookie({ name: "sid", domain: "example.com" });
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.set(cookie);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    // The flush is parked inside `cookies.get()`, holding a slice that still
    // has the cookie the clear is about to shred.
    expect(source.readIsParked()).toBe(true);
    expect(deltas).toEqual([]);

    // The forget the user asked for, in full: the window this suppression
    // drops is already gone (the flush deleted it), and the suppression both
    // starts and finishes before the read resolves - so the check before the
    // await and the check after it BOTH see an unsuppressed observer.
    await observer.suppressAll(() => {
      source.remove(cookie);
      return Promise.resolve();
    });

    source.releaseRead();
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    // Emitting that slice now would re-create for the host the login it just
    // shredded, from a read that predates the shredding.
    expect(deltas).toEqual([]);

    // Muted for that one read, not broken: the next change still coalesces.
    source.set(makeCookie({ name: "fresh", domain: "example.com" }));
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    source.releaseRead();
    await vi.advanceTimersByTimeAsync(0);
    expect(deltas.map((delta) => delta.domain)).toEqual(["example.com"]);
    expect(deltas[0]?.cookies.map((entry) => entry.name)).toEqual(["fresh"]);

    observer.dispose();
  });

  it("stays silent when the observer is disposed while the read is still parked", async () => {
    const source = new GatedCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.set(makeCookie({ name: "sid", domain: "example.com" }));
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(source.readIsParked()).toBe(true);
    expect(deltas).toEqual([]);

    // Torn down mid-read. Dropping the open windows cannot reach this flush -
    // it took its window out of the map before it awaited - so only the epoch
    // can tell the resumed read that nobody is listening any more.
    observer.dispose();

    source.releaseRead();
    await vi.advanceTimersByTimeAsync(0);

    expect(deltas).toEqual([]);
  });
});

describe("BrowserCookieChangeObserver removedKeys (ticket 14)", () => {
  it("names a cookie the jar genuinely dropped in removedKeys", async () => {
    const source = new FakeCookieChangeSource();
    const goneCookie = makeCookie({ name: "sid", domain: "example.com" });
    source.seed(goneCookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.remove(goneCookie);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    const delta = deltas[0];
    if (delta === undefined) throw new Error("expected a flushed delta");
    // The cookie is genuinely absent from the re-read slice, so its key
    // survives as logout evidence.
    expect(delta.cookies).toEqual([]);
    expect(delta.removedKeys).toEqual([removedKey("example.com", "sid")]);

    observer.dispose();
  });

  it("carries an empty removedKeys for a plain set/refresh - the host signs live sessions out on exactly this field", async () => {
    const source = new FakeCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.set(makeCookie({ name: "sid", domain: "example.com" }));
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    // Pin a positive count too: if the set had not coalesced into a delta at
    // all, an empty removedKeys would prove nothing about this behaviour.
    expect(deltas).toHaveLength(1);
    const delta = deltas[0];
    if (delta === undefined) throw new Error("expected a flushed delta");
    expect(delta.cookies.map((cookie) => cookie.name)).toEqual(["sid"]);
    expect(delta.removedKeys).toEqual([]);

    observer.dispose();
  });

  it("drops a remove-then-re-set of the same key within one window (Chromium's overwrite cause)", async () => {
    const source = new FakeCookieChangeSource();
    const cookie = makeCookie({ name: "sid", domain: "example.com" });
    source.seed(cookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.remove(cookie);
    source.set(cookie);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    const delta = deltas[0];
    if (delta === undefined) throw new Error("expected a flushed delta");
    // The key is present in the flushed slice, so a `removed=true` event
    // having fired during the window must not survive as a removal claim.
    expect(delta.cookies.map((cookie) => cookie.name)).toEqual(["sid"]);
    expect(delta.removedKeys).toEqual([]);

    observer.dispose();
  });

  it("drops a remove-then-re-set of a key on a host under the site, which the slice holds too", async () => {
    const source = new FakeCookieChangeSource();
    const cookie = makeCookie({ name: "sid", domain: "accounts.example.com" });
    source.seed(cookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.remove(cookie);
    source.set(cookie);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toMatchObject([
      {
        domain: "example.com",
        cookies: [{ name: "sid", domain: "accounts.example.com" }],
        removedKeys: [],
      },
    ]);

    observer.dispose();
  });

  it("dedupes repeated removals of the same key within one window to a single entry", async () => {
    const source = new FakeCookieChangeSource();
    const cookie = makeCookie({ name: "sid", domain: "example.com" });
    source.seed(cookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.remove(cookie);
    // Chromium can fire `changed` more than once for the same removal within
    // a burst; the key must still land as one entry, not one per event.
    source.remove(cookie);
    source.remove(cookie);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    const delta = deltas[0];
    if (delta === undefined) throw new Error("expected a flushed delta");
    expect(delta.removedKeys).toEqual([removedKey("example.com", "sid")]);

    observer.dispose();
  });

  it("keys removedKeys entries through the same normalisation as the capture path, byte-identical to what the host stores", async () => {
    const source = new FakeCookieChangeSource();
    // A leading-dot domain cookie (a non-host-only cookie set on the parent
    // domain) exercises the normalisation path `cookieKeyOf` shares with
    // `browserStorageCookies` - the capture routine the host's own store
    // reads. If the two ever diverged, a removal could never match a stored
    // key.
    const cookie = makeCookie({ name: "sid", domain: ".example.com" });
    const [expectedCapturedCookie] = browserStorageCookies([cookie]);
    if (expectedCapturedCookie === undefined) {
      throw new Error("expected the fixture cookie to normalise");
    }
    source.seed(cookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.remove(cookie);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    const delta = deltas[0];
    if (delta === undefined) throw new Error("expected a flushed delta");
    expect(delta.removedKeys).toEqual([
      {
        domain: expectedCapturedCookie.domain,
        name: expectedCapturedCookie.name,
        path: expectedCapturedCookie.path,
        valueDigest: browserCookieValueDigest(expectedCapturedCookie.value),
        withinRemovalGrace: false,
      },
    ]);
    expect(Object.keys(delta.removedKeys[0] ?? {}).sort()).toEqual([
      "domain",
      "name",
      "path",
      "valueDigest",
      "withinRemovalGrace",
    ]);

    observer.dispose();
  });
});

/**
 * Universal-sign-in decision 7. `removedKeys` is the only field on this frame
 * that can sign a live remote session out, so what is allowed onto it is
 * narrower than what the jar actually did.
 *
 * The host end of that is a single chokepoint, which is what makes an empty
 * `removedKeys` sufficient here: `handlePrimaryProfileDelta` is the only delta
 * path that reaches `evictPrimaryProfileDomains`, it passes it exactly
 * `loggedOutDomains(frame.removedKeys, ...)`, and that returns `[]` for an
 * empty `removedKeys` before it looks at anything else. The merge still
 * reconciles the host's cache from `cookies`; it evicts nothing.
 */
describe("BrowserCookieChangeObserver witnessed-removal hardening", () => {
  it("never witnesses a session cookie's removal", async () => {
    const source = new FakeCookieChangeSource();
    const sessionCookie = makeSessionCookie({
      name: "sid",
      domain: "example.com",
    });
    source.seed(sessionCookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    // A session cookie dies with the process, so its removal is what a
    // restart looks like.
    source.remove(sessionCookie);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.removedKeys).toEqual([]);
    // The desktop's own view still tracked the change: the slice was re-read
    // and the cookie is gone from it. Only the logout claim was withheld.
    expect(deltas[0]?.cookies).toEqual([]);
    // Suppression is traceable, which is how the next forensic pass tells
    // "nothing was removed" apart from "a removal was not believed". At DEBUG,
    // because a session cookie dying is ordinary traffic and INFO would write
    // a line per domain per window for the life of the process.
    expect(log.debug).toHaveBeenCalledWith(
      "[browser-view] withheld cookie removals from a delta",
      {
        domain: "example.com",
        reason: "session-cookie",
        cause: "explicit",
        removals: 1,
      },
    );

    observer.dispose();
  });

  it("witnesses a persistent cookie's sign-out from the jar's first event", async () => {
    const source = new FakeCookieChangeSource();
    const signedOut = makeCookie({
      name: "user_session",
      domain: "github.com",
    });
    const kept = makeCookie({ name: "prefs", domain: "github.com" });
    source.seed(signedOut);
    source.seed(kept);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    // A restored tab comes back signed in and the person signs out at once:
    // the site's `Set-Cookie` with a past date, seconds after attach.
    await vi.advanceTimersByTimeAsync(1_000);
    source.removeWithCause(signedOut, "expired-overwrite");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.cookies.map((cookie) => cookie.name)).toEqual(["prefs"]);
    expect(deltas[0]?.removedKeys).toEqual([
      removedKey("github.com", "user_session"),
    ]);

    observer.dispose();
  });

  it("reports zero removedKeys for a boot drop Chromium labels as its own: four keys expire 18 s after attach", async () => {
    const source = new FakeCookieChangeSource();
    const dropped = [
      makeCookie({ name: "sid", domain: "github.com" }),
      makeCookie({ name: "user_session", domain: "github.com" }),
      makeCookie({ name: "device", domain: "www.github.com" }),
      makeCookie({ name: "prefs", domain: "github.com" }),
    ];
    dropped.forEach((cookie) => {
      source.seed(cookie);
    });

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    // The 2026-09-01 shape: no user touched the browser, and four persistent
    // keys left the jar at once. Any removal Chromium starts by itself
    // reaches the observer as `expired` or `evicted`.
    await vi.advanceTimersByTimeAsync(18_000);
    dropped.forEach((cookie) => {
      source.removeWithCause(cookie, "expired");
    });
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    // The delta still goes out - the jar really did change, and the host's
    // cache converges on it - but it carries no logout evidence, and the empty
    // list is what makes `loggedOutDomains` return `[]` and the evict fan-out
    // never run.
    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.domain).toBe("github.com");
    expect(deltas[0]?.cookies).toEqual([]);
    expect(deltas[0]?.removedKeys).toEqual([]);
    // Counted, not one line per cookie, and carrying the CAUSE string. The
    // DOMAIN is browsing history and this log lands in the support bundle, so
    // it stays on the debug line; the INFO line carries the counted reason and
    // nothing that names a site.
    expect(log.info).toHaveBeenCalledWith(
      "[browser-view] withheld cookie removals from a delta",
      { reason: "housekeeping-cause", cause: "expired", removals: 4 },
    );
    expect(log.debug).toHaveBeenCalledWith(
      "[browser-view] withheld cookie removals from a delta",
      {
        domain: "github.com",
        reason: "housekeeping-cause",
        cause: "expired",
        removals: 4,
      },
    );

    observer.dispose();
  });

  it("never witnesses a capacity eviction, hours into a run", async () => {
    const source = new FakeCookieChangeSource();
    const evicted = makeCookie({ name: "user_session", domain: "github.com" });
    const kept = makeCookie({ name: "prefs", domain: "github.com" });
    source.seed(evicted);
    source.seed(kept);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);
    // Ten minutes in, and the cookie is persistent, so the CAUSE is the only thing standing between Chromium's
    // per-host capacity GC and a witnessed logout - which is the 2026-08-31
    // bug verbatim. (It broadcast a `primaryProfileEvict` back then; ticket 08
    // retired that frame, and what a witnessed removal now reaches is this
    // host's own live headless contexts.)
    await vi.advanceTimersByTimeAsync(600_000);

    source.removeWithCause(evicted, "evicted");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.removedKeys).toEqual([]);
    expect(deltas[0]?.cookies.map((cookie) => cookie.name)).toEqual(["prefs"]);
    expect(log.info).toHaveBeenCalledWith(
      "[browser-view] withheld cookie removals from a delta",
      { reason: "housekeeping-cause", cause: "evicted", removals: 1 },
    );
    expect(log.debug).toHaveBeenCalledWith(
      "[browser-view] withheld cookie removals from a delta",
      {
        domain: "github.com",
        reason: "housekeeping-cause",
        cause: "evicted",
        removals: 1,
      },
    );

    observer.dispose();
  });

  it("never witnesses the expiry sweep, and still witnesses a server-side sign-out", async () => {
    const source = new FakeCookieChangeSource();
    const swept = makeCookie({ name: "stale", domain: "example.com" });
    const signedOut = makeCookie({ name: "sid", domain: "example.com" });
    source.seed(swept);
    source.seed(signedOut);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.removeWithCause(swept, "expired");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.removedKeys).toEqual([]);

    // `expired-overwrite` is a `Set-Cookie` with a date in the past: the
    // canonical server-side logout, and the removal this whole path exists to
    // carry. The cause filter must not be so broad that it eats this one.
    source.removeWithCause(signedOut, "expired-overwrite");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(2);
    expect(deltas[1]?.removedKeys).toEqual([removedKey("example.com", "sid")]);

    observer.dispose();
  });

  it("reports a removal's site as the jar performs it, before its window closes, and no housekeeping or refresh", () => {
    const source = new FakeCookieChangeSource();
    const swept = makeCookie({ name: "stale", domain: "example.com" });
    const evicted = makeCookie({ name: "old", domain: "example.com" });
    const refreshed = makeCookie({ name: "pref", domain: "example.com" });
    const signedOut = makeCookie({ name: "sid", domain: "www.example.com" });
    const session = makeSessionCookie({ name: "tab", domain: "example.com" });
    for (const cookie of [swept, evicted, refreshed, signedOut, session]) {
      source.seed(cookie);
    }
    const observer = makeObserver(source, []);

    source.removeWithCause(swept, "expired");
    source.removeWithCause(evicted, "evicted");
    source.removeWithCause(refreshed, "overwrite");
    expect(siteRemovals).toEqual([]);

    // A session cookie's removal is no sign-out a home is told of, but it is
    // still one a home's older write must not undo.
    source.removeWithCause(signedOut, "expired-overwrite");
    source.remove(session);
    expect(siteRemovals).toEqual(["example.com", "example.com"]);

    observer.dispose();
  });

  it("names the copy a sign-out ended, so a restored tab's stale session is not the home's newer one", async () => {
    const source = new FakeCookieChangeSource();
    // A tab restored with an older copy of the session; the home has since
    // moved on to "session-v2" under the same key.
    const stale = {
      ...makeCookie({ name: "sid", domain: "example.com" }),
      value: "session-v1",
    };
    source.seed(stale);
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.removeWithCause(stale, "expired-overwrite");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas[0]?.removedKeys).toEqual([
      {
        domain: "example.com",
        name: "sid",
        path: "/",
        valueDigest: browserCookieValueDigest("session-v1"),
        withinRemovalGrace: false,
      },
    ]);

    observer.dispose();
  });

  it("names both copies a rotation and then a sign-out ended in one window, so the home's older copy goes too", async () => {
    const source = new FakeCookieChangeSource();
    // The home was given "session-a" and never "session-b".
    const before = {
      ...makeCookie({ name: "sid", domain: "example.com" }),
      value: "session-a",
    };
    const rotated = { ...before, value: "session-b" };
    source.seed(before);
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.removeWithCause(before, "overwrite");
    source.set(rotated);
    source.remove(rotated);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas[0]?.removedKeys).toEqual(
      ["session-a", "session-b"].map((value) => ({
        domain: "example.com",
        name: "sid",
        path: "/",
        valueDigest: browserCookieValueDigest(value),
        withinRemovalGrace: false,
      })),
    );

    observer.dispose();
  });

  it("counts no suppression for a session cookie the server merely re-set", async () => {
    const source = new FakeCookieChangeSource();
    const cookie = makeSessionCookie({ name: "sid", domain: "example.com" });
    source.seed(cookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    // Chromium's overwrite pair, which is what a silent refresh looks like -
    // the single most common thing that happens to a session cookie. Counting
    // the removal half as a suppression would trace ordinary churn forever.
    source.remove(cookie);
    source.set(cookie);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.cookies.map((entry) => entry.name)).toEqual(["sid"]);
    expect(deltas[0]?.removedKeys).toEqual([]);
    expect(log.debug).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();

    observer.dispose();
  });
});

describe("BrowserCookieChangeObserver first-minute removals", () => {
  it("marks a primary-jar removal made within a minute of attach, as of when it happened, and none after", async () => {
    const source = new FakeCookieChangeSource();
    const early = makeCookie({ name: "early", domain: "example.com" });
    const late = makeCookie({ name: "late", domain: "example.com" });
    source.seed(early);
    source.seed(late);
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = attachPrimaryObserver(source, deltas);

    removalGraceClockMs = BROWSER_COOKIE_REMOVAL_GRACE_MS - 1;
    source.remove(early);
    // Its window closes after the minute is up: the mark is the removal's own.
    removalGraceClockMs = BROWSER_COOKIE_REMOVAL_GRACE_MS;
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    source.remove(late);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas.map((delta) => delta.removedKeys)).toEqual([
      [{ ...removedKey("example.com", "early"), withinRemovalGrace: true }],
      [removedKey("example.com", "late")],
    ]);
    observer.dispose();
  });
});

describe("BrowserCookieChangeObserver site instruction", () => {
  it("hands the instruction a sign-out whose read was in flight and failed as it began", async () => {
    const source = new GatedCookieChangeSource();
    const signedIn = makeCookie({ name: "sid", domain: "clear.test" });
    source.seed(signedIn);
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeRemoteObserver(source, deltas);

    source.remove(signedIn);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(source.readIsParked()).toBe(true);

    const carried = observer.suppressSite("clear.test", (witnessed) =>
      Promise.resolve(witnessed),
    );
    source.failRead();

    expect(await carried).toEqual([
      { domain: "clear.test", name: "sid", path: "/" },
    ]);
    expect(deltas).toEqual([]);
    observer.dispose();
  });

  it("hands the instruction a sign-out whose read was in flight as it began, and sends none of it naming a value", async () => {
    const source = new GatedCookieChangeSource();
    const signedIn = makeCookie({ name: "sid", domain: "clear.test" });
    source.seed(signedIn);
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeRemoteObserver(source, deltas);

    source.remove(signedIn);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(source.readIsParked()).toBe(true);

    const carried = observer.suppressSite("clear.test", (witnessed) =>
      Promise.resolve(witnessed),
    );
    source.releaseRead();

    expect(await carried).toEqual([
      { domain: "clear.test", name: "sid", path: "/" },
    ]);
    expect(deltas).toEqual([]);
    observer.dispose();
  });
});

describe("BrowserCookieChangeObserver write attribution", () => {
  const sid: BrowserCookieKey = {
    domain: "example.com",
    name: "sid",
    path: "/",
  };

  it("reports a write nobody announced as this machine's own", () => {
    const source = new FakeCookieChangeSource();
    const observer = makeObserver(source, []);

    source.set(makeCookie({ name: "sid", domain: "example.com" }));

    expect(localWrites).toEqual([sid]);
    observer.dispose();
  });

  it("spends an announced applier write instead of claiming the key back", () => {
    const source = new FakeCookieChangeSource();
    const observer = makeObserver(source, []);

    observer.noteAppliedKeys([sid]);
    source.set(makeCookie({ name: "sid", domain: "example.com" }));
    expect(localWrites).toEqual([]);

    // One mark, one write. The next write of the same key is the desktop's,
    // which is what makes a host's contribution lose its update right the
    // moment the user signs in here themselves.
    source.set(makeCookie({ name: "sid", domain: "example.com" }));
    expect(localWrites).toEqual([sid]);

    observer.dispose();
  });

  it("attributes a removal to nobody: only a write transfers ownership", async () => {
    const source = new FakeCookieChangeSource();
    const cookie = makeCookie({ name: "sid", domain: "example.com" });
    const observer = makeObserver(source, []);
    source.set(cookie);
    localWrites.length = 0;

    source.remove(cookie);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(localWrites).toEqual([]);
    observer.dispose();
  });
});

describe("BrowserCookieChangeObserver witnessed-removal event log (ticket 04 instrumentation)", () => {
  it("logs a witnessed removal's key and cause at DEBUG, and nowhere else", async () => {
    const source = new FakeCookieChangeSource();
    const cookie = makeCookie({ name: "sid", domain: "example.com" });
    source.seed(cookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    source.remove(cookie);

    // Fired at the moment the removal is WITNESSED, not deferred to the
    // window's flush - so this assertion runs before any flush timer.
    expect(log.debug).toHaveBeenCalledWith(
      "[browser-view] witnessed cookie removal",
      { domain: "example.com", name: "sid", path: "/", cause: "explicit" },
    );
    expect(log.debug).toHaveBeenCalledTimes(1);
    expect(log.info).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    observer.dispose();
  });

  it("never logs a removal event for a suppressed removal (housekeeping cause)", async () => {
    const source = new FakeCookieChangeSource();
    const cookie = makeCookie({ name: "sid", domain: "example.com" });
    source.seed(cookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);

    // `evicted` is Chromium's own housekeeping cause - suppressed before the
    // event ever reaches the witnessed-removal log line.
    source.removeWithCause(cookie, "evicted");

    expect(log.debug).not.toHaveBeenCalledWith(
      "[browser-view] witnessed cookie removal",
      expect.anything(),
    );

    // The flush's own aggregate suppression trace fires under a DIFFERENT
    // message; it must not be mistaken for the removal event this describes.
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(log.debug).not.toHaveBeenCalledWith(
      "[browser-view] witnessed cookie removal",
      expect.anything(),
    );

    observer.dispose();
  });

  it("never logs a witnessed removal, or sanitizes its fields, when the log level is below debug (S2)", async () => {
    const source = new FakeCookieChangeSource();
    const cookie = makeCookie({ name: "sid", domain: "example.com" });
    source.seed(cookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeObserver(source, deltas);
    vi.mocked(sanitizeLogFields).mockClear();
    // The witnessed-removal call's shape (`domain`, `name`, `path`, `cause`)
    // is unique to it - the flush's own aggregate suppression trace sanitizes
    // a `reason`/`removals` shape with no per-cookie `name` or `path`.
    const isWitnessedRemovalSanitizeCall = (call: unknown[]): boolean => {
      const [value] = call;
      return (
        typeof value === "object" &&
        value !== null &&
        "path" in (value as Record<string, unknown>)
      );
    };

    vi.mocked(isDebugEnabled).mockReturnValueOnce(false);
    source.remove(cookie);

    expect(log.debug).not.toHaveBeenCalled();
    expect(
      vi
        .mocked(sanitizeLogFields)
        .mock.calls.filter(isWitnessedRemovalSanitizeCall),
    ).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    observer.dispose();
  });
});

/** An attached observer configured as a persisted remote partition's is. */
function makeRemoteObserver(
  source: BrowserCookieChangeSource,
  deltas: BrowserPrimaryProfileDelta[],
): BrowserCookieChangeObserver {
  const observer = new BrowserCookieChangeObserver({
    cookies: source,
    emit: (delta) => deltas.push(delta),
    now: () => Date.now(),
    removalGraceClock: null,
    coalesceWindowMs: BROWSER_COOKIE_DELTA_WINDOW_MS,
    includeSessionCookieRemovals: true,
    onLocalCookieWrite: (key) => localWrites.push(key),
    onSiteRemoval: (site) => siteRemovals.push(site),
  });
  observer.attach();
  return observer;
}

describe("BrowserCookieChangeObserver remote partition policy (RT-5B)", () => {
  it("witnesses session cookie removals for explicit and expired-overwrite causes when still absent at close", async () => {
    const source = new FakeCookieChangeSource();
    const explicitSession = makeSessionCookie({
      name: "sess-explicit",
      domain: "example.com",
    });
    const overwriteSession = makeSessionCookie({
      name: "sess-expired-overwrite",
      domain: "app.test",
    });
    source.seed(explicitSession);
    source.seed(overwriteSession);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeRemoteObserver(source, deltas);

    source.removeWithCause(explicitSession, "explicit");
    source.removeWithCause(overwriteSession, "expired-overwrite");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(2);
    expect(deltas.find((d) => d.domain === "example.com")).toEqual({
      domain: "example.com",
      cookies: [],
      removedKeys: [removedKey("example.com", "sess-explicit")],
      issuedAt: expect.any(Number),
    });
    expect(deltas.find((d) => d.domain === "app.test")).toEqual({
      domain: "app.test",
      cookies: [],
      removedKeys: [removedKey("app.test", "sess-expired-overwrite")],
      issuedAt: expect.any(Number),
    });
    observer.dispose();
  });

  it("drops a session cookie removal re-set inside the coalescing window, and from the first event withholds only housekeeping removals", async () => {
    const source = new FakeCookieChangeSource();
    const refreshed = makeSessionCookie({
      name: "sess-refresh",
      domain: "refresh-site.test",
    });
    const signedOut = makeSessionCookie({
      name: "sess-signout",
      domain: "signout-site.test",
    });
    const expired = makeCookie({ name: "stale", domain: "expired-site.test" });
    const evicted = makeSessionCookie({
      name: "sess-evicted",
      domain: "evicted-site.test",
    });
    source.seed(refreshed);
    source.seed(signedOut);
    source.seed(expired);
    source.seed(evicted);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeRemoteObserver(source, deltas);
    // Straight after attach is where a store's first load runs its cleanup,
    // and that cleanup is `expired` or `evicted`.
    source.removeWithCause(expired, "expired");
    source.removeWithCause(evicted, "evicted");
    source.removeWithCause(signedOut, "explicit");
    source.removeWithCause(refreshed, "overwrite");
    source.set(refreshed);
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(4);
    expect(
      Object.fromEntries(deltas.map((d) => [d.domain, d.removedKeys])),
    ).toEqual({
      "expired-site.test": [],
      "evicted-site.test": [],
      "signout-site.test": [removedKey("signout-site.test", "sess-signout")],
      "refresh-site.test": [],
    });
    const refreshDelta = deltas.find((d) => d.domain === "refresh-site.test");
    if (refreshDelta === undefined) throw new Error("expected refresh delta");
    expect(refreshDelta.cookies.map((c) => c.name)).toEqual(["sess-refresh"]);
    observer.dispose();
  });
  it("suppresses announced self-seed writes including overwrite removals, and restores observation on forgetAppliedKeys", async () => {
    const source = new FakeCookieChangeSource();
    const existing = makeCookie({ name: "sid", domain: "example.com" });
    source.seed(existing);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeRemoteObserver(source, deltas);

    const key = { domain: "example.com", name: "sid", path: "/" };
    observer.noteAppliedKeys([key]);
    source.removeWithCause(existing, "overwrite");
    source.set(makeCookie({ name: "sid", domain: "example.com" }));
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toEqual([]);
    expect(localWrites).toEqual([]);

    const failedKey = { domain: "other.test", name: "auth", path: "/" };
    observer.noteAppliedKeys([failedKey]);
    observer.forgetAppliedKeys([failedKey]);
    source.set(makeCookie({ name: "auth", domain: "other.test" }));
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas).toHaveLength(1);
    const otherDelta = deltas[0];
    if (otherDelta === undefined) throw new Error("expected other.test delta");
    expect(otherDelta.domain).toBe("other.test");
    expect(otherDelta.cookies.map((c) => c.name)).toEqual(["auth"]);
    observer.dispose();
  });

  it("flushes pending windows and awaits in-flight slice reads before flush() resolves", async () => {
    const source = new GatedCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeRemoteObserver(source, deltas);

    source.set(makeSessionCookie({ name: "sid", domain: "example.com" }));
    expect(deltas).toEqual([]);
    // The quiet timer starts the read, so flush() finds no open window, only
    // a read already in flight, which it must still wait for.
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(source.readIsParked()).toBe(true);

    let flushed = false;
    const flushing = observer.flush().then(() => {
      flushed = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(source.readIsParked()).toBe(true);
    expect(flushed).toBe(false);

    source.releaseRead();
    await flushing;
    expect(flushed).toBe(true);
    expect(deltas).toHaveLength(1);
    const flushedDelta = deltas[0];
    if (flushedDelta === undefined) throw new Error("expected flushed delta");
    expect(flushedDelta.cookies.map((c) => c.name)).toEqual(["sid"]);
    observer.dispose();
  });

  it("keeps a removal whose slice read failed, and sends it on the retried read", async () => {
    const source = new FailingReadCookieChangeSource();
    const signedIn = makeSessionCookie({ name: "sess", domain: "example.com" });
    source.seed(signedIn);
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeRemoteObserver(source, deltas);

    source.failures = 1;
    source.removeWithCause(signedIn, "explicit");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(source.reads).toBe(1);
    expect(deltas).toEqual([]);

    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);
    expect(source.reads).toBe(2);
    expect(deltas).toEqual([
      {
        domain: "example.com",
        cookies: [],
        removedKeys: [removedKey("example.com", "sess")],
        issuedAt: expect.any(Number),
      },
    ]);
    observer.dispose();
  });

  it("reads a window whose read failed again before flush() resolves", async () => {
    const source = new FailingReadCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeRemoteObserver(source, deltas);

    source.set(makeSessionCookie({ name: "sid", domain: "example.com" }));
    source.failures = 1;
    await observer.flush();

    expect(source.reads).toBe(2);
    expect(
      deltas.map((delta) => delta.cookies.map((cookie) => cookie.name)),
    ).toEqual([["sid"]]);
    observer.dispose();
  });

  it("drops a window whose retried read fails too, and reads a failing jar no further", async () => {
    const source = new FailingReadCookieChangeSource();
    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeRemoteObserver(source, deltas);

    source.set(makeSessionCookie({ name: "sid", domain: "example.com" }));
    source.failures = Number.POSITIVE_INFINITY;
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_MAX_WAIT_MS * 3);

    expect(source.reads).toBe(2);
    expect(deltas).toEqual([]);
    observer.dispose();
  });

  it("never includes cookie names or values in emitted logs for remote partition removals", async () => {
    const source = new FakeCookieChangeSource();
    const secretName = "secret_session_cookie_name";
    const cookie = makeSessionCookie({
      name: secretName,
      domain: "example.com",
    });
    source.seed(cookie);

    const deltas: BrowserPrimaryProfileDelta[] = [];
    const observer = makeRemoteObserver(source, deltas);
    vi.clearAllMocks();

    source.removeWithCause(cookie, "explicit");
    await vi.advanceTimersByTimeAsync(BROWSER_COOKIE_DELTA_WINDOW_MS);

    expect(deltas[0]?.removedKeys).toEqual([
      removedKey("example.com", secretName),
    ]);
    const serializedLogs = JSON.stringify([
      ...vi.mocked(log.debug).mock.calls,
      ...vi.mocked(log.info).mock.calls,
      ...vi.mocked(log.warn).mock.calls,
    ]);
    expect(serializedLogs).not.toContain(secretName);
    expect(serializedLogs).not.toContain(`${secretName}-value`);
    expect(serializedLogs).not.toContain(
      browserCookieValueDigest(`${secretName}-value`),
    );
    expect(log.debug).toHaveBeenCalledWith(
      "[browser-view] witnessed cookie removal",
      { domain: "example.com", cause: "explicit" },
    );
    observer.dispose();
  });
});
