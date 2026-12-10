import type { Cookie } from "electron";
import type {
  BrowserCookieKey,
  BrowserPrimaryProfileDelta,
  BrowserPrimaryProfileRemovedCookieKey,
  BrowserStorageCookie,
} from "@traycer/protocol/host/browser/contracts";
import { browserCookieValueDigest } from "@traycer/protocol/host/browser/cookie-value-digest";
import {
  cookieDomainInScope,
  cookieJarHost,
  registrableDomain,
} from "@traycer/protocol/host/browser/registrable-domain";
import {
  describeLogError,
  isDebugEnabled,
  log,
  sanitizeLogFields,
} from "../../app/logger";
import { browserStorageCookies, cookieKeyId } from "./browser-storage-state";

/**
 * Watches one persistent browser partition for cookie changes and turns them
 * into domain-scoped deltas (spec §6.3, decision #10).
 *
 * Chromium fires `changed` per cookie, several times for a single sign-in and
 * again for every silent refresh. Sending one frame each would be a flood, so
 * changes coalesce per registrable domain for a short window, and the window
 * closes with the **whole** slice: every cookie the scope holds right now,
 * plus the keys observed disappearing during the window.
 *
 * Only *persistent* partitions (`primary` and persisted personal remote
 * partitions) are ever observed. Isolated or ephemeral jars have nothing to
 * share, and the caller enforces that by attaching only to durable jars.
 *
 * What counts as WITNESSED is narrower than what counts as changed
 * (universal-sign-in decision 7). A removal reaches `removedKeys` only when it
 * has a non-housekeeping cause and - when `includeSessionCookieRemovals` is
 * `false` (the shared `primary` jar) - it is not a session cookie. The shared
 * `primary` jar also marks a removal from its first minute
 * (`withinRemovalGrace`), for homes on a line that expects it held back.
 */

/** The slice of Electron's `Session["cookies"]` this observer needs. */
export interface BrowserCookieChangeSource {
  get(filter: { readonly domain: string }): Promise<Cookie[]>;
  on(
    event: "changed",
    listener: (
      event: unknown,
      cookie: Cookie,
      cause: string,
      removed: boolean,
    ) => void,
  ): void;
  off(
    event: "changed",
    listener: (
      event: unknown,
      cookie: Cookie,
      cause: string,
      removed: boolean,
    ) => void,
  ): void;
}

export interface BrowserCookieChangeObserverOptions {
  readonly cookies: BrowserCookieChangeSource;
  readonly emit: (delta: BrowserPrimaryProfileDelta) => void;
  /**
   * This jar's OWN browsing wrote `key` - the desktop owns it from here on,
   * whatever an earlier observed frame contributed (universal-sign-in ticket
   * 08's ownership rule). Fires only for a write that is not one the applier
   * announced through {@link BrowserCookieChangeObserver.noteAppliedKeys}.
   */
  readonly onLocalCookieWrite: (key: BrowserCookieKey) => void;
  /**
   * This jar removed a cookie of `site`, its registrable domain: reported as
   * the jar performs the removal, not when its window closes, so a host's
   * write that is older than it and lands meanwhile is seen as older.
   * Chromium's housekeeping and a refresh, whose insert sets the key again,
   * are not reported.
   */
  readonly onSiteRemoval: (site: string) => void;
  /** Wall clock. It stamps `issuedAt`, which the host orders captures by. */
  readonly now: () => number;
  /**
   * A monotonic millisecond clock that times
   * {@link BROWSER_COOKIE_REMOVAL_GRACE_MS} from attach, so a removal inside
   * it is marked; `null` for a jar whose removals are never marked (a remote
   * partition, whose homes never held them back). Wall clock cannot time it:
   * a step backward would keep marking removals indefinitely.
   */
  readonly removalGraceClock: (() => number) | null;
  readonly coalesceWindowMs: number;
  /**
   * Whether removals of session cookies (`expires < 0`) are named in
   * `removedKeys`. `false` for the shared `primary` jar (where restarts drop
   * session cookies and absence reconciliation covers them); `true` for a
   * persisted personal remote partition (where add-and-replace merge only drops
   * explicitly removed keys).
   */
  readonly includeSessionCookieRemovals: boolean;
}

// ponytail: quiet time trades login latency for fewer deltas; tune from live traffic.
export const BROWSER_COOKIE_DELTA_WINDOW_MS = 2_000;
// ponytail: cap continuous writers at one delta per 10 s; lower if churn delays logins.
export const BROWSER_COOKIE_DELTA_MAX_WAIT_MS = 10_000;

/**
 * The `cause` values Chromium reports for a removal NOBODY asked for.
 *
 * `expired` is the expiry sweep (including the one that runs when the store is
 * loaded at boot) and `evicted` is capacity garbage collection, which is what
 * silently drops a live `user_session` from a jar that has crossed Chromium's
 * per-host cookie cap - minutes or hours into a run. Neither is evidence of
 * anything the user or the site did.
 *
 * This set alone keeps boot-time cleanup out of `removedKeys`, from a jar's
 * first event. Chromium 148's `CookieMonster` (Electron 42) labels every
 * removal it starts by itself `EXPIRED` (the expiry sweeps, the one at first
 * load included) or `EVICTED` (capacity eviction, and the first load's purge
 * of control-character cookies), or does not report it at all (duplicates
 * trimmed at load, aliases); cookies read from disk insert with no event.
 *
 * The witnessable causes are the complement, and they come only from a
 * caller's delete or set: a jar's own pages, or this app. This app's writers
 * add nothing a sign-out could be mistaken for. The observed-sign-in applier
 * only sets, announces each write, and drops an already-expired cookie rather
 * than letting it delete the jar's. The login import, Forget saved logins and
 * its boot reconciliation run with this observer muted, and a site clear is
 * the person's own. `explicit` is a consumer's own deletion (the site's
 * script, or a clear), and `expired-overwrite` is a `Set-Cookie` carrying a
 * past date - the canonical shape of a server-side sign-out, and the single
 * most important removal this observer exists to carry. `overwrite` is left
 * witnessable too because it is neutralised more precisely elsewhere: its
 * insert half re-sets the key inside the same window, and
 * {@link removedKeysNotPresent} drops any claim the flushed slice still holds.
 */
const HOUSEKEEPING_REMOVAL_CAUSES: ReadonlySet<string> = new Set([
  "expired",
  "evicted",
]);

/**
 * How long after the `primary` jar's observer attaches its removals are
 * marked `withinRemovalGrace`.
 *
 * Homes on `browser.sessions` 2.6 or older were built with this window: the
 * desktop withheld every removal for this long after attach, a guard for the
 * 2026-09-01 boot drop (four keys left a jar nobody was browsing 18 s after
 * attach, cause unrecorded). The sender drops marked removals for such a home,
 * so it sees exactly what it was built for. A home on 2.7 or later takes them
 * all: the housekeeping causes alone keep boot-time cleanup out of
 * `removedKeys`.
 */
export const BROWSER_COOKIE_REMOVAL_GRACE_MS = 60_000;

/**
 * How many unanswered applier writes this observer will remember at once.
 *
 * A mark lives from the applier's `cookies.set` to the insert event that set
 * fires, which is immediate, so this is a leak bound rather than a working
 * size: one observed frame carries a bounded number of cookies and a host is
 * paced to roughly a frame a second, so a jar that answers normally never
 * approaches it.
 */
const MAX_AWAITED_APPLIER_WRITES = 1_024;

/** Why a removal the jar really performed was not witnessed as a logout. */
export type BrowserCookieRemovalSuppressionReason =
  /** Chromium's own housekeeping - see {@link HOUSEKEEPING_REMOVAL_CAUSES}. */
  | "housekeeping-cause"
  /**
   * A cookie with no expiry. It dies with the browser process, so its removal
   * is what a restart looks like, not what a sign-out looks like.
   */
  | "session-cookie";

/** One removal that was withheld from `removedKeys`, and what withheld it. */
interface SuppressedRemoval {
  readonly reason: BrowserCookieRemovalSuppressionReason;
  /** Chromium's own `cause` string, traced so the live pass can read it. */
  readonly cause: string;
}

interface CoalescingWindow {
  /** When the window opened - the delta's `issuedAt`. */
  readonly issuedAt: number;
  /**
   * Keys seen removed during the window, each with the digest of the value
   * the removal ended (`browser.sessions@2.7`), one claim per key and value
   * ({@link removalClaimId}): a key rotated and then signed out in one window
   * ended two copies, and the home may hold either.
   */
  readonly removedKeys: Map<string, BrowserPrimaryProfileRemovedCookieKey>;
  /**
   * Removals withheld from `removedKeys`, by cookie key, so a re-set retracts
   * a withheld claim as it retracts a witnessed one. Counting events instead
   * would report every ordinary overwrite of a session cookie as a
   * suppression, which is churn, not a suppression.
   */
  readonly suppressedRemovals: Map<string, SuppressedRemoval>;
  readonly quietTimer: NodeJS.Timeout;
  readonly maxWaitTimer: NodeJS.Timeout;
  /**
   * How many slice reads have already failed for the evidence this window
   * carries. A failed read puts its window back once (see
   * {@link BrowserCookieChangeObserver.retainAfterFailedRead}).
   */
  failedReads: number;
  /**
   * The jar removed a cookie of the window's site (`onSiteRemoval`), and no
   * delta has carried it out yet.
   */
  siteRemoved: boolean;
}

/** A failed slice read is retried this many times before its window drops. */
const FAILED_READ_RETRIES = 1;

export class BrowserCookieChangeObserver {
  private readonly options: BrowserCookieChangeObserverOptions;
  private readonly windows = new Map<string, CoalescingWindow>();
  private readonly inFlightFlushes = new Set<Promise<void>>();
  /** Each window whose slice is being read, with its site. */
  private readonly flushingWindows = new Map<CoalescingWindow, string>();
  /** Reference-counted whole-jar suppression (`suppressAll`). */
  private suppressedGlobally = 0;
  /** Reference-counted one-site suppression (`suppressSite`), by site. */
  private readonly suppressedSites = new Map<string, number>();
  /**
   * Removals whose slice read failed while their site was muted, kept for
   * the instruction that muted it ({@link suppressSite}) to carry, by site.
   */
  private readonly removalsOwedToSiteInstructions = new Map<
    string,
    Map<string, BrowserPrimaryProfileRemovedCookieKey>
  >();
  /**
   * Insert events this observer is still expecting from the observed-sign-in
   * applier, counted per key id.
   *
   * It is what tells a HOST write apart from a LOCAL one, and it has to be
   * per-key rather than per-window because both arrive as ordinary `changed`
   * events on the same jar: the applier announces the keys it is about to
   * write, and the first insert for each one spends the mark instead of
   * transferring ownership to the desktop.
   *
   * Every way a mark can go wrong lands on the SAME side - the desktop keeps
   * the key. A local write that races the applier spends the mark, and the
   * applier's own insert then finds none and hands ownership over; a mark the
   * jar never answers is spent by the next local write to that key, one write
   * late; and an overflowing map (below) drops marks rather than keys. That
   * asymmetry is why no timer is needed to close the window.
   */
  private readonly awaitedApplierWrites = new Map<string, number>();
  /**
   * Bumped on every suppression state change, entry and exit alike, and on
   * {@link dispose}. A flush awaits its slice, and a suppression whose whole
   * lifetime fits inside that await is seen by neither the check before it nor
   * the one after it - so the pre-clear slice would be emitted, re-creating
   * what the host just shredded. The epoch is what makes that window visible,
   * and disposal is the same hazard with no exit: an observer torn down
   * mid-read must not emit once the read lands.
   *
   * Deliberately one counter for the whole jar rather than one per scope: a
   * suppression of ANOTHER domain overlapping this read drops this delta too,
   * which costs one coalesced frame the next change re-sends, while a
   * per-scope counter would have to be kept for scopes no window is open on.
   */
  private suppressionEpoch = 0;
  /**
   * {@link BrowserCookieChangeObserverOptions.removalGraceClock}'s reading
   * when this observer started listening, or `null` before {@link attach}.
   */
  private attachedAt: number | null = null;
  private listener:
    | ((
        event: unknown,
        cookie: Cookie,
        cause: string,
        removed: boolean,
      ) => void)
    | null = null;

  constructor(options: BrowserCookieChangeObserverOptions) {
    this.options = options;
  }

  /**
   * Idempotent: an observer subscribes once. The `primary` jar has one for the
   * process; a remote partition gets a new one each time its network is built.
   */
  attach(): void {
    if (this.listener !== null) return;
    const listener = (
      _event: unknown,
      cookie: Cookie,
      cause: string,
      removed: boolean,
    ): void => {
      this.recordChange(cookie, cause, removed);
    };
    this.listener = listener;
    this.attachedAt = this.options.removalGraceClock?.() ?? null;
    this.options.cookies.on("changed", listener);
  }

  /**
   * The observed-sign-in applier is about to write these keys into this jar.
   *
   * Their insert events are the applier's own, so they must not be read as the
   * desktop's browsing taking ownership of the key back (universal-sign-in
   * ticket 08). Announced BEFORE the write, and one mark per key per write:
   * Chromium fires one insert per `cookies.set`, and a set that lands on an
   * existing key fires a removal beside it, which this observer already
   * retracts when the insert arrives.
   *
   * The marks are bounded, and overflow drops the OLDEST rather than refusing
   * the newest: a dropped mark costs the sending host its right to update that
   * key later, which is the direction a bound is allowed to fail in.
   */
  noteAppliedKeys(keys: readonly BrowserCookieKey[]): void {
    for (const key of keys) {
      const id = cookieKeyId(key);
      this.awaitedApplierWrites.set(
        id,
        (this.awaitedApplierWrites.get(id) ?? 0) + 1,
      );
    }
    // Insertion-ordered, so the first key is the oldest outstanding mark.
    for (const id of this.awaitedApplierWrites.keys()) {
      if (this.awaitedApplierWrites.size <= MAX_AWAITED_APPLIER_WRITES) break;
      this.awaitedApplierWrites.delete(id);
    }
  }

  /**
   * The jar refused those writes, so the marks announced for them will never
   * be answered by an insert.
   *
   * Left standing they are worse than useless: the next LOCAL write to the
   * same key spends one, and the desktop's own browsing then fails to take the
   * key back. Dropping the whole count for a key rather than one of it is
   * deliberate - a refused write is the applier's last word on that key in
   * this frame, and over-releasing only ever hands ownership to the desktop.
   */
  forgetAppliedKeys(keys: readonly BrowserCookieKey[]): void {
    for (const key of keys) this.awaitedApplierWrites.delete(cookieKeyId(key));
  }

  /**
   * The whole-jar suppression: every domain is muted for the duration
   * of `action`, and every open window is dropped on the way in and on the way
   * out. Ticket 08's "forget all browser logins" is the caller - a
   * `clearStorageData()` fires a removal event for every cookie in the jar at
   * once, and those deltas would reach the host *after* it shredded the slice,
   * re-creating an entry for the identity the user just forgot.
   *
   * Per-domain suppression cannot express this: the domains are exactly the
   * ones being destroyed, so there is no list to take.
   */
  async suppressAll<T>(action: () => Promise<T>): Promise<T> {
    this.suppressedGlobally += 1;
    this.suppressionEpoch += 1;
    this.dropAllWindows();
    try {
      return await action();
    } finally {
      this.suppressedGlobally = Math.max(0, this.suppressedGlobally - 1);
      this.suppressionEpoch += 1;
      this.dropAllWindows();
    }
  }

  /**
   * One site's suppression, for an instruction that carries its own removals
   * (a remote partition's site clear): changes to `domain`'s registrable
   * domain are not observed for the duration of `action`, so they are not
   * reported a second time as witnessed sign-outs.
   *
   * The site's open window is dropped rather than flushed: flushed, it would
   * send the home a cookie the instruction is about to remove, one frame
   * ahead of the removal. The keys it watched leave are handed to `action`
   * to carry with its own, so a sign-out just before the instruction still
   * reaches the home, and so are those of a read of the site that was
   * already in flight and failed. Every other open window is flushed and
   * every read in flight awaited, so no other site's evidence is dropped and
   * no read of this site's jar from before the instruction lands after it.
   */
  async suppressSite<T>(
    domain: string,
    action: (witnessedRemovals: readonly BrowserCookieKey[]) => Promise<T>,
  ): Promise<T> {
    const site = registrableDomain(domain) ?? domain;
    this.suppressedSites.set(site, (this.suppressedSites.get(site) ?? 0) + 1);
    try {
      const witnessed = new Map(this.windows.get(site)?.removedKeys ?? []);
      this.dropWindow(site);
      await this.flush();
      for (const [keyId, key] of this.removalsOwedToSiteInstructions.get(
        site,
      ) ?? []) {
        witnessed.set(keyId, key);
      }
      this.removalsOwedToSiteInstructions.delete(site);
      const keys = new Map<string, BrowserCookieKey>();
      for (const { domain: keyDomain, name, path } of witnessed.values()) {
        const key = { domain: keyDomain, name, path };
        keys.set(cookieKeyId(key), key);
      }
      return await action([...keys.values()]);
    } finally {
      const remaining = (this.suppressedSites.get(site) ?? 1) - 1;
      if (remaining > 0) this.suppressedSites.set(site, remaining);
      else this.suppressedSites.delete(site);
    }
  }

  /**
   * Flush every open coalescing window immediately and wait for any
   * already-running slice reads/emits to complete.
   */
  async flush(): Promise<void> {
    await this.flushOpenWindows();
    // A read that failed above put its window back for one retry. Reading it
    // again now, rather than on its timer, is what lets a caller that answers
    // after this flush (a release, a last-tab close) say what was owed has
    // gone when the failure was a transient one. A second failure drops it.
    const retried = [...this.windows]
      .filter(([, window]) => window.failedReads > 0)
      .map(([domain]) => domain);
    if (retried.length > 0) {
      await Promise.all(retried.map((domain) => this.flushWindow(domain)));
    }
  }

  /**
   * The sites this jar removed a cookie of whose delta has not gone out: its
   * window is open, or its slice is still being read. A host's write arriving
   * meanwhile was built from a copy that cannot have heard the removal.
   */
  sitesWithUnsentRemovals(): readonly string[] {
    const sites = new Set<string>();
    for (const [site, window] of this.windows) {
      if (window.siteRemoved) sites.add(site);
    }
    for (const [window, site] of this.flushingWindows) {
      if (window.siteRemoved) sites.add(site);
    }
    return [...sites];
  }

  private async flushOpenWindows(): Promise<void> {
    const triggered = [...this.windows.keys()].map((domain) =>
      this.flushWindow(domain),
    );
    await Promise.all([...triggered, ...this.inFlightFlushes]);
  }

  /**
   * Detaches for good. The epoch moves here too: dropping the open windows
   * cannot reach a flush that is already awaiting its slice, and that slice
   * landing after disposal would emit a delta from an observer the caller has
   * every reason to believe is silent.
   */
  dispose(): void {
    this.detach();
    this.suppressionEpoch += 1;
    this.dropAllWindows();
  }

  /**
   * Detaches for good, and emits what it had not emitted rather than dropping
   * it: each open window is read now, as a flush reads it, and a read already
   * in flight lands. Nothing the jar does after this is heard.
   */
  async retire(): Promise<void> {
    this.detach();
    await this.flush();
  }

  private detach(): void {
    if (this.listener === null) return;
    this.options.cookies.off("changed", this.listener);
    this.listener = null;
  }

  private recordChange(cookie: Cookie, cause: string, removed: boolean): void {
    const scope = registrableDomain(cookie.domain ?? "");
    if (scope === null || this.isSuppressed(scope)) return;
    const normalized = normalizedCookieOf(cookie);
    if (!removed && normalized !== null) {
      const keyId = cookieKeyId(normalized);
      if (this.spendApplierWrite(keyId)) {
        const existingWindow = this.windows.get(scope);
        if (existingWindow !== undefined) {
          dropClaimsOfKey(existingWindow.removedKeys, keyId);
          existingWindow.suppressedRemovals.delete(keyId);
        }
        // For the shared primary jar (`includeSessionCookieRemovals === false`),
        // an applier write still opens a window so other personal hosts
        // converge on the jar. For a single-home remote partition (`true`), an
        // announced seed must not echo back to the home that sent it.
        if (this.options.includeSessionCookieRemovals) return;
        const window = existingWindow ?? this.openWindow(scope);
        window.quietTimer.refresh();
        return;
      }
    }
    if (
      this.options.includeSessionCookieRemovals &&
      removed &&
      cause === "overwrite" &&
      normalized !== null &&
      this.awaitedApplierWrites.has(cookieKeyId(normalized))
    ) {
      // Overwriting an existing key in a remote partition via an announced
      // seed emits `overwrite` removal right before the insert; avoid opening a
      // phantom echo window for that seed write.
      return;
    }
    // The window opens even for a cookie whose key cannot be normalised, and
    // for a removal that will not be witnessed: the jar did change either way,
    // so the slice is re-read and the desktop's own view stays current. Only
    // the logout CLAIM is withheld.
    const window = this.windows.get(scope) ?? this.openWindow(scope);
    window.quietTimer.refresh();
    if (
      removed &&
      !HOUSEKEEPING_REMOVAL_CAUSES.has(cause) &&
      cause !== "overwrite"
    ) {
      window.siteRemoved = true;
      this.options.onSiteRemoval(scope);
    }
    if (normalized === null) return;
    const keyId = cookieKeyId(normalized);
    if (!removed) {
      // A removal followed by a re-set of the same value (Chromium's
      // `overwrite` cause) is not a removal, so its claim goes, witnessed or
      // withheld. A claim on another value stays: that copy did end, and if
      // the key is gone again when the window closes, the home may hold it.
      window.removedKeys.delete(
        removalClaimId(keyId, browserCookieValueDigest(normalized.value)),
      );
      window.suppressedRemovals.delete(keyId);
      // Whatever the applier did not announce, this jar's own browsing wrote.
      this.options.onLocalCookieWrite({
        domain: normalized.domain,
        name: normalized.name,
        path: normalized.path,
      });
      return;
    }
    const suppression = this.removalSuppression(normalized, cause);
    if (suppression !== null) {
      window.suppressedRemovals.set(keyId, { reason: suppression, cause });
      return;
    }
    // The maps stay disjoint: Chromium can fire several removal events for one
    // key inside a burst, and the witnessed one wins rather than being counted
    // in both places.
    if (isDebugEnabled()) {
      log.debug(
        "[browser-view] witnessed cookie removal",
        sanitizeLogFields(
          this.options.includeSessionCookieRemovals
            ? { domain: normalized.domain, cause }
            : {
                domain: normalized.domain,
                name: normalized.name,
                path: normalized.path,
                cause,
              },
        ),
      );
    }
    window.suppressedRemovals.delete(keyId);
    // The event's cookie is the copy the jar dropped, so its value says which
    // sign-in ended: a tab restored with a stale copy, signed out by the site,
    // ends only that copy at the home.
    const valueDigest = browserCookieValueDigest(normalized.value);
    window.removedKeys.set(removalClaimId(keyId, valueDigest), {
      domain: normalized.domain,
      name: normalized.name,
      path: normalized.path,
      valueDigest,
      withinRemovalGrace: this.withinRemovalGrace(),
    });
  }

  /**
   * Whether a removal the jar performed now falls inside
   * {@link BROWSER_COOKIE_REMOVAL_GRACE_MS} of attach. Decided at event time,
   * like every other answer about a removal.
   */
  private withinRemovalGrace(): boolean {
    const clock = this.options.removalGraceClock;
    if (clock === null || this.attachedAt === null) return false;
    return clock() - this.attachedAt < BROWSER_COOKIE_REMOVAL_GRACE_MS;
  }

  /** One outstanding applier mark for this key, if there is one to spend. */
  private spendApplierWrite(keyId: string): boolean {
    const awaited = this.awaitedApplierWrites.get(keyId);
    if (awaited === undefined) return false;
    if (awaited <= 1) this.awaitedApplierWrites.delete(keyId);
    else this.awaitedApplierWrites.set(keyId, awaited - 1);
    return true;
  }

  /**
   * Whether this removal is evidence of a sign-out, and if not, why not.
   *
   * The order is deterministic-first: the cause is Chromium's own account of
   * WHY the cookie went, so it outranks the session-cookie heuristic.
   *
   * Every answer is decided at EVENT time rather than at flush time: a
   * removal's meaning belongs to the moment the jar performed it, and the
   * coalescing window would otherwise let an event's fate depend on how long
   * the burst it landed in happened to run.
   */
  private removalSuppression(
    cookie: BrowserStorageCookie,
    cause: string,
  ): BrowserCookieRemovalSuppressionReason | null {
    if (HOUSEKEEPING_REMOVAL_CAUSES.has(cause)) return "housekeeping-cause";
    // Negative `expires` is the session-cookie sentinel the capture path
    // normalises Electron's absent `expirationDate` to.
    if (!this.options.includeSessionCookieRemovals && cookie.expires < 0) {
      return "session-cookie";
    }
    return null;
  }

  private openWindow(domain: string): CoalescingWindow {
    const window: CoalescingWindow = {
      issuedAt: this.options.now(),
      removedKeys: new Map<string, BrowserPrimaryProfileRemovedCookieKey>(),
      suppressedRemovals: new Map<string, SuppressedRemoval>(),
      quietTimer: setTimeout(() => {
        void this.flushWindow(domain);
      }, this.options.coalesceWindowMs),
      maxWaitTimer: setTimeout(() => {
        void this.flushWindow(domain);
      }, BROWSER_COOKIE_DELTA_MAX_WAIT_MS),
      failedReads: 0,
      siteRemoved: false,
    };
    this.windows.set(domain, window);
    return window;
  }

  private isSuppressed(domain: string): boolean {
    return this.suppressedGlobally > 0 || this.suppressedSites.has(domain);
  }

  private dropAllWindows(): void {
    for (const domain of [...this.windows.keys()]) this.dropWindow(domain);
  }

  private dropWindow(domain: string): void {
    const window = this.windows.get(domain);
    if (window === undefined) return;
    clearTimeout(window.quietTimer);
    clearTimeout(window.maxWaitTimer);
    this.windows.delete(domain);
  }

  private flushWindow(domain: string): Promise<void> {
    const window = this.windows.get(domain);
    if (window === undefined) return Promise.resolve();
    this.dropWindow(domain);
    if (this.isSuppressed(domain)) return Promise.resolve();
    traceSuppressedRemovals(domain, window.suppressedRemovals);
    const epoch = this.suppressionEpoch;
    this.flushingWindows.set(window, domain);
    const task = this.runFlushTask(domain, window, epoch);
    this.inFlightFlushes.add(task);
    void task.finally(() => {
      this.inFlightFlushes.delete(task);
      this.flushingWindows.delete(window);
    });
    return task;
  }

  private async runFlushTask(
    domain: string,
    window: CoalescingWindow,
    epoch: number,
  ): Promise<void> {
    let delta: BrowserPrimaryProfileDelta;
    try {
      delta = await this.readSlice(domain, window.removedKeys, window.issuedAt);
    } catch (error) {
      log.warn("[browser-view] cookie delta capture failed", {
        error: describeLogError(error),
      });
      this.retainAfterFailedRead(domain, window, epoch);
      return;
    }
    // Any suppression that opened, closed, or did both while the slice was
    // being read moved the epoch. The slice describes the jar from before
    // it, so it is dropped - which subsumes asking whether a suppression
    // happens to be standing right now.
    if (this.suppressionEpoch !== epoch) return;
    // A clear of this site started while the slice was read. The clear
    // carries what the window watched leave, naming no value, and the slice,
    // from before it, is not sent.
    if (this.suppressedSites.has(domain)) {
      this.oweToSiteInstruction(domain, window.removedKeys);
      return;
    }
    try {
      this.options.emit(delta);
    } catch (error) {
      log.warn("[browser-view] cookie delta capture failed", {
        error: describeLogError(error),
      });
    }
  }

  /**
   * A slice read failed after its window was dropped. Its removals are logout
   * evidence that nothing else carries: a remote partition's whole-partition
   * snapshot never removes by absence, so losing them here leaves the home
   * holding a cookie the person removed. They go back into the domain's
   * window, beside anything that changed since, to be read again on that
   * window's timers or by the next {@link flush}. The retried read drops
   * every key that has come back, as any read does. Once only: evidence
   * whose read already failed and was retried is dropped as before, so a jar
   * that cannot be read is not polled forever. Nothing is kept across a
   * whole-jar suppression or a dispose, which drop a read's slice anyway. A
   * site's suppression keeps them for its instruction to carry instead.
   */
  private retainAfterFailedRead(
    domain: string,
    failed: CoalescingWindow,
    epoch: number,
  ): void {
    if (this.suppressionEpoch !== epoch || this.suppressedGlobally > 0) return;
    if (this.suppressedSites.has(domain)) {
      // An instruction for this site waits on this read and carries what it
      // watched leave, whatever the read's earlier failures.
      this.oweToSiteInstruction(domain, failed.removedKeys);
      return;
    }
    if (failed.failedReads >= FAILED_READ_RETRIES) return;
    const window = this.windows.get(domain) ?? this.openWindow(domain);
    for (const [keyId, key] of failed.removedKeys) {
      if (!window.removedKeys.has(keyId)) window.removedKeys.set(keyId, key);
    }
    window.failedReads = Math.max(window.failedReads, failed.failedReads + 1);
    if (failed.siteRemoved) window.siteRemoved = true;
  }

  /** Removals a site's instruction, waiting on a read, carries instead. */
  private oweToSiteInstruction(
    domain: string,
    removedKeys: ReadonlyMap<string, BrowserPrimaryProfileRemovedCookieKey>,
  ): void {
    const owed =
      this.removalsOwedToSiteInstructions.get(domain) ??
      new Map<string, BrowserPrimaryProfileRemovedCookieKey>();
    for (const [keyId, key] of removedKeys) owed.set(keyId, key);
    this.removalsOwedToSiteInstructions.set(domain, owed);
  }

  /**
   * The complete picture of one scope: every cookie it holds, right now, plus
   * the keys that are still missing from it after the window closed.
   */
  private async readSlice(
    domain: string,
    removedKeys: ReadonlyMap<string, BrowserPrimaryProfileRemovedCookieKey>,
    issuedAt: number,
  ): Promise<BrowserPrimaryProfileDelta> {
    // `get({ domain })` already answers with the domain and its subdomains;
    // the domain-match filter is what proves that to the reader, and drops
    // anything Chromium's looser matching might add. A cookie the shell cannot
    // normalise is skipped by `browserStorageCookies` rather than thrown on:
    // this whole delta - the removedKeys that carry the logout evidence
    // included - would otherwise be lost to one unrepresentable cookie.
    const cookies = browserStorageCookies(
      await this.options.cookies.get({ domain: cookieJarHost(domain) }),
    ).filter((cookie) => cookieDomainInScope(cookie.domain, domain));
    return {
      domain,
      cookies: [...cookies],
      removedKeys: [...removedKeysNotPresent(removedKeys, cookies)],
      issuedAt,
    };
  }
}

/**
 * The removals that survived the window. A key the flushed slice still holds
 * was re-set before the window closed - a refresh, not a sign-out - and
 * claiming it would evict a live login on the strength of a coalescing
 * artifact.
 */
function removedKeysNotPresent(
  removed: ReadonlyMap<string, BrowserPrimaryProfileRemovedCookieKey>,
  present: readonly BrowserStorageCookie[],
): readonly BrowserPrimaryProfileRemovedCookieKey[] {
  const presentIds = new Set(present.map((cookie) => cookieKeyId(cookie)));
  return [...removed.values()].filter(
    (key) => !presentIds.has(cookieKeyId(key)),
  );
}

/** One removal claim: a cookie key and the value its removal ended. */
function removalClaimId(keyId: string, valueDigest: string): string {
  return `${keyId}\u0000${valueDigest}`;
}

/** Drops every claim on `keyId`, whatever value each ended. */
function dropClaimsOfKey(
  removedKeys: Map<string, BrowserPrimaryProfileRemovedCookieKey>,
  keyId: string,
): void {
  for (const [claimId, key] of removedKeys) {
    if (cookieKeyId(key) === keyId) removedKeys.delete(claimId);
  }
}

/**
 * One line per (reason, cause) pair per flushed delta - never one per cookie.
 *
 * The `cause` is the point as much as the reason is: it is what a support log
 * reads to tell Chromium's own housekeeping from a removal it was asked for.
 *
 * `session-cookie` goes to DEBUG and `housekeeping-cause` to INFO. A session
 * cookie dying is ordinary traffic on any site that re-sets one, and at INFO it
 * would write a line per domain per window for the life of the process; a
 * housekeeping removal is rare, and is exactly what a support log should
 * carry. No cookie name and no value is ever written; the fields go through
 * the same sanitiser the sibling browser-view traces use.
 */
function traceSuppressedRemovals(
  domain: string,
  suppressed: ReadonlyMap<string, SuppressedRemoval>,
): void {
  const tallies = new Map<string, SuppressedRemoval & { removals: number }>();
  for (const removal of suppressed.values()) {
    const id = `${removal.reason}\0${removal.cause}`;
    const tally = tallies.get(id) ?? { ...removal, removals: 0 };
    tallies.set(id, { ...tally, removals: tally.removals + 1 });
  }
  const message = "[browser-view] withheld cookie removals from a delta";
  for (const { reason, cause, removals } of tallies.values()) {
    // The DOMAIN is browsing history, and this file's log lands in the support
    // bundle: `SENSITIVE_KEY_PATTERN` does not match `domain` and
    // `redactSensitiveText` scrubs credentials rather than host names, so an
    // INFO line naming it persists which sites the user visited. It stays on
    // the debug line, where a forensic pass reads it, and the INFO line
    // carries only the counted reason.
    const fields = sanitizeLogFields({ domain, reason, cause, removals });
    // Called rather than extracted: `log` is electron-log's own object and its
    // methods are not free functions.
    if (reason === "session-cookie") log.debug(message, fields);
    else {
      log.debug(message, fields);
      log.info(message, sanitizeLogFields({ reason, cause, removals }));
    }
  }
}

/**
 * The change event's cookie through the same normalisation the capture path
 * uses, so a removed key is byte-identical to the key the store holds - which
 * is what lets the host match a removal against its own tombstones instead of
 * guessing. It is also what decides session-vs-persistent, from the same
 * `expires` sentinel the store speaks in rather than from Electron's separate
 * `session` flag. `null` when the cookie is not one the capture path could
 * have produced.
 */
function normalizedCookieOf(cookie: Cookie): BrowserStorageCookie | null {
  // `browserStorageCookies` is the guard as well as the normalisation: a
  // cookie it cannot represent comes back as an empty batch, which is the same
  // `null` this used to build its own `try` to produce.
  const [normalized] = browserStorageCookies([cookie]);
  return normalized ?? null;
}
