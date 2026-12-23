import { app } from "electron";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import {
  BROWSER_FORGET_LEDGER_MAX_DOMAINS,
  type BrowserCookieKey,
  type BrowserForgetLedger,
} from "@traycer/protocol/host/browser/contracts";
import {
  registrableDomain,
  registrableDomainForUrl,
} from "@traycer/protocol/host/browser/registrable-domain";
import { describeLogError, log } from "../../app/logger";
import {
  createJsonFileStore,
  type StrictJsonFileStore,
} from "../../app/json-file-store";
import {
  cookieKeyId,
  type BrowserPrimaryProfileCaptureResult,
} from "./browser-storage-state";

/**
 * The durable forget ledger: this machine's record of every login the user
 * asked to be gone, and of how far each host has confirmed it pruned.
 *
 * It exists because a forget must reach a host that was not connected when the
 * user performed it. The one-shot `primaryProfileForgotten` fan-out it replaced
 * could only reach the desktops attached at that instant, so a host that came
 * back later re-offered - through the attach replay - exactly the logins the
 * user had deleted.
 *
 * WHAT MAKES IT SAFE TO RE-SEND. The ledger is monotonic and never shrinks, so
 * asserting all of it on every push would re-clear a site the user has since
 * signed back into, on every later forget action, forever. Each entry therefore
 * carries the REVISION that created it, this file records what each host has
 * acked, and a digest carries only the entries above that host's watermark. The
 * host stays stateless and idempotent: it clears what it is given.
 *
 * WHAT THE REVISION IS FOR ON THIS SIDE. It is also the desktop's
 * no-resurrection gate. A host that has acked revision N pruned everything
 * through N before it said so, so anything it observes afterwards is a
 * post-prune capture; an observation for a ledger-covered domain from a
 * connection that has NOT acked the covering revision is exactly the frame that
 * was captured before the prune, and it is dropped on that fact rather than on
 * an estimate of flight time. That is why the acked map has two halves with
 * different lifetimes - see {@link recordForgetLedgerAck}.
 *
 * Timestamps here are this machine's clock and are never sent anywhere to be
 * compared: a host reads the digest as instructions, not as times.
 *
 * WHAT ELSE THIS FILE CARRIES. The ownership rule needs one more durable fact
 * about the same jar - which cookie keys got there
 * because a host observed them, and are therefore the only ones a host may
 * overwrite. It lives here rather than in a file of its own because it has the
 * same custody question, the same lifetime, and the same erasure events: a
 * forget of a site drops its keys, and a forget-all drops every one of them.
 * Two files would be two answers to "what does this machine remember about the
 * user's logins".
 *
 * ONE LEDGER PER ACCOUNT. Each account browses on its own durable jar, so
 * each has its own ledger, kept in one file under a hash of the account id.
 * Only the verified account's ledger is read or written; with no such account
 * the ledger is an empty one held in memory, for the throwaway jar.
 *
 * KNOWN LIMITATION, accepted (single primary desktop is the supported model):
 * this ledger is per machine, and a forget performed here
 * is never pushed to another desktop of the same user. A second desktop keeps
 * the login in its own jar, re-teaches it to the shared host on ITS next
 * attach, and the host's replay can then hand it back to this one. Two
 * desktops converge on the union of what they hold, not on the forget.
 */
const FORGET_LEDGERS_FILE_NAME = "browser-forget-ledgers.json";

/**
 * Accounts whose ledger this file keeps, the least recently signed in dropped
 * first. A dropped account's next sign-in starts from an empty ledger, which
 * under-tells its homes rather than over-telling them.
 */
const MAX_LEDGER_ACCOUNTS = 16;

/**
 * Hosts whose acked revision this file remembers. Far above the number of
 * machines a person runs, and bounded so a file that only ever grows cannot.
 *
 * Eviction is not free, which is why the bound is generous rather than tight:
 * an evicted host is sent the whole ledger again and re-prunes it, which
 * re-clears any of those sites the user has since signed back into. The safe
 * direction (a re-login, never a resurrection), but not one to court.
 */
const MAX_ACKED_HOSTS = 128;

/**
 * How many host-contributed cookie keys this machine remembers.
 *
 * Generous against a real jar - a person's saved logins are dozens of sites of
 * a handful of cookies each - and a hard ceiling on a file a remote party can
 * grow: every applied observation adds an entry. Eviction is oldest-first and
 * an evicted key becomes desktop-owned, so the bound can only ever REMOVE a
 * right, never grant one.
 *
 * It does have a cost, and it is a feature-level one rather than a security
 * one: the set is global across hosts, so a host that floods it strips the
 * refresh rights of every OTHER host of this user. Their contributed sessions
 * stay in the jar and keep working; what they lose is the ability to update
 * them, until the user signs in again on this machine or forgets the site.
 */
const MAX_HEADLESS_ORIGIN_KEYS = 4_096;

const domainEntrySchema = z.strictObject({
  domain: z.string(),
  forgottenAt: z.number(),
  revision: z.number(),
});

const recordSchema = z.strictObject({
  /** Monotonic; every forget action bumps it. `0` means "nothing ever". */
  revision: z.number(),
  /**
   * The newest revision whose LOCAL jar clear actually finished.
   *
   * It exists because the two are separate steps and a crash fits between
   * them: the ledger is written first, deliberately, so an in-flight
   * observation is refused before a cookie moves - which leaves a window where
   * the ledger claims a site is forgotten while the jar still holds it. That
   * jar is the master, so the next whole-jar capture would teach every host
   * the login all over again, and no host-side prune can undo it.
   *
   * Local-only: a host is never told this, and it takes no part in a digest.
   */
  clearedThrough: z.number(),
  forgetAll: z
    .strictObject({ at: z.number(), revision: z.number() })
    .nullable(),
  domains: z.array(domainEntrySchema),
  /**
   * Oldest ack first, so the bound evicts the least recently confirmed host.
   *
   * KNOWN LIMITATION, accepted: it is keyed by `hostId`, which survives a host
   * being restored from a backup or cloned onto a new machine. Such a host
   * comes back with its pre-forget store and this desktop's watermark still
   * says it is caught up, so forgets below that watermark are never re-sent.
   * The remedy if it ever bites is a per-host store epoch on the ack, not a
   * smarter desktop.
   */
  ackedByHost: z.array(
    z.strictObject({ hostId: z.string(), revision: z.number() }),
  ),
  /**
   * Cookie keys an observed frame put in this jar, newest last - the desktop's
   * account of what it does NOT own.
   *
   * The rule it serves is add-only: a host may create a key this jar does not
   * hold and may update one that is named here, and may never overwrite
   * anything else. So membership is the host's PERMISSION, and every way an
   * entry can be lost - the bound below, a corrupt file read back as empty, a
   * forget - costs the host that permission rather than granting it.
   *
   * `.default([])` reads a ledger written before this field existed. Those
   * files were written by a build whose applier could overwrite anything, so
   * an empty set is also the honest answer for them: nothing in that jar is
   * known to be host-contributed.
   */
  headlessOriginKeys: z
    .array(
      z.strictObject({
        domain: z.string(),
        name: z.string(),
        path: z.string(),
      }),
    )
    .default([]),
});
type ForgetLedgerRecord = z.infer<typeof recordSchema>;

const ledgersFileSchema = z.strictObject({
  /** Each account's ledger, the most recently signed in last. */
  accounts: z.array(
    z.strictObject({
      /** sha256 of the account id, hex. */
      account: z.string(),
      record: recordSchema,
    }),
  ),
});
type ForgetLedgersFile = z.infer<typeof ledgersFileSchema>;

const EMPTY_LEDGERS_FILE: ForgetLedgersFile = { accounts: [] };

const EMPTY_RECORD: ForgetLedgerRecord = {
  revision: 0,
  clearedThrough: 0,
  forgetAll: null,
  domains: [],
  ackedByHost: [],
  headlessOriginKeys: [],
};

/** One connection acking a revision it finished pruning. */
export interface BrowserForgetLedgerAck {
  readonly hostId: string;
  readonly connectionId: string;
  readonly revision: number;
  /**
   * The highest revision this connection was actually sent in a digest. See
   * {@link recordForgetLedgerAck} for why an ack is worth no more than that,
   * and nothing at all before the first digest.
   */
  readonly sentRevision: number;
}

let store: StrictJsonFileStore<ForgetLedgersFile> | null = null;
/** Every account's ledger as last written, the current one included. */
let ledgers: ForgetLedgersFile = EMPTY_LEDGERS_FILE;
/** The hashed id of the account whose ledger `ledger` is, or null for none. */
let ledgerAccount: string | null = null;
let ledger: ForgetLedgerRecord = EMPTY_RECORD;
/**
 * The acked revision of each LIVE stream incarnation, in memory only.
 *
 * Per connection rather than per host, and deliberately narrower than the
 * durable `ackedByHost`: the two answer different questions. The durable one
 * asks "what does this host still owe me?", which must survive a restart or the
 * next digest would re-clear sites the user signed back into. This one asks
 * "has THIS connection confirmed it pruned?", and a fresh connection has not -
 * whatever an earlier one did - so it starts at zero and every observation for
 * a ledger-covered domain drops until its first ack. That costs one attach
 * round trip and buys a gate that never trusts a stream it has not heard from.
 */
const ackedByConnectionId = new Map<string, number>();
/**
 * Clears that finished ahead of an older one that has not - see
 * {@link markBrowserForgetLedgerCleared}. Drains as the gap fills, and holds
 * at most one entry per forget action of this run.
 */
const completedClears = new Set<number>();
/**
 * {@link ForgetLedgerRecord.headlessOriginKeys} as ids, for the per-cookie
 * lookup the applier does on every observed cookie. Rebuilt from the record on
 * every change rather than maintained alongside it, so there is one source of
 * truth and no way for the two to drift.
 */
let headlessOriginKeyIds = new Set<string>();
const changeListeners = new Set<() => void>();
const recordListeners = new Set<() => void>();
/**
 * Open {@link deferBrowserForgetLedgerNotifications} scopes, and whether a
 * bump happened inside one. The ledger itself is never deferred - every
 * record lands in memory and on disk as it is made - only the "tell every
 * stream" edge is, so a caller recording many sites one at a time costs
 * each host one digest rather than one per site.
 */
let deferredNotificationDepth = 0;
let notificationPending = false;

export function browserForgetLedgerFilePath(): string {
  return join(app.getPath("userData"), FORGET_LEDGERS_FILE_NAME);
}

/**
 * What the single ledger every account shared, before each had its own,
 * still owed when it was retired: for each home it named, the forgets above
 * that home's acked revision (null when it was caught up), and for every home
 * it never named, all of it - what such a home would have been sent on its
 * next attach. Under that ledger's revision. `null` when `raw` is not such a
 * ledger.
 */
export function legacyForgetsOwed(raw: unknown): LegacyForgetsOwed | null {
  const parsed = recordSchema.safeParse(raw);
  if (!parsed.success) return null;
  const legacy = clampedLoadedRecord(parsed.data);
  return {
    homes: legacy.ackedByHost.map((acked) => ({
      hostId: acked.hostId,
      digest: nonEmpty(digestAbove(legacy, acked.revision)),
    })),
    unnamed: nonEmpty(digestAbove(legacy, 0)),
  };
}

/** See {@link legacyForgetsOwed}. */
export interface LegacyForgetsOwed {
  readonly homes: readonly {
    readonly hostId: string;
    readonly digest: BrowserForgetLedger | null;
  }[];
  readonly unnamed: BrowserForgetLedger | null;
}

function nonEmpty(digest: BrowserForgetLedger): BrowserForgetLedger | null {
  return digest.forgetAllAt === null && digest.domains.length === 0
    ? null
    : digest;
}

/**
 * `on-ready`, beside the saved-logins pref. The account already selected, if
 * any, reads its ledger from the file; otherwise none is current until
 * {@link selectBrowserForgetLedgerAccount} names one. A missing or
 * unparseable file reads back as no ledgers at all - nothing forgotten, nobody
 * acked - rather than wedging: a corrupt ledger must not be able to stop the
 * user signing in, and the worst it costs is that hosts are not re-told about
 * forgets this machine can no longer name.
 */
export async function initBrowserForgetLedger(filePath: string): Promise<void> {
  store = createJsonFileStore<ForgetLedgersFile>(
    filePath,
    EMPTY_LEDGERS_FILE,
    (value) => ledgersFileSchema.safeParse(value).data ?? EMPTY_LEDGERS_FILE,
  );
  const loaded = await store.load();
  ledgers = {
    accounts: loaded.accounts.slice(-MAX_LEDGER_ACCOUNTS).map((entry) => ({
      account: entry.account,
      record: clampedLoadedRecord(entry.record),
    })),
  };
  startLedger(recordOf(ledgerAccount));
  deferredNotificationDepth = 0;
  notificationPending = false;
  log.info("[browser-view] forget ledgers loaded", {
    accounts: ledgers.accounts.length,
  });
}

/**
 * Makes `userId`'s ledger the one every read and write below uses, or an
 * empty in-memory one for `null` (nobody verified, so `primary` is the
 * throwaway jar). True when that changed.
 *
 * Synchronous on purpose: a host stream reads its digest the moment it
 * attaches, and an account's ledger that was still loading would read as
 * "nothing was ever forgotten" - the one wrong answer this file has.
 *
 * What belongs to a connection or a capture goes with the account: every
 * connection that acked the previous ledger was the previous account's. The
 * streams are not told: a digest goes only to a connection of the account
 * it is for, and each new connection reads its own.
 */
export function selectBrowserForgetLedgerAccount(
  userId: string | null,
): boolean {
  const account =
    userId === null ? null : createHash("sha256").update(userId).digest("hex");
  if (account === ledgerAccount) return false;
  keepCurrentLedger();
  ledgerAccount = account;
  startLedger(recordOf(account));
  return true;
}

function recordOf(account: string | null): ForgetLedgerRecord {
  return (
    ledgers.accounts.find((entry) => entry.account === account)?.record ??
    EMPTY_RECORD
  );
}

function startLedger(record: ForgetLedgerRecord): void {
  ledger = record;
  ackedByConnectionId.clear();
  completedClears.clear();
  openBrackets.clear();
  reindexHeadlessOriginKeys();
}

/**
 * Clamped to the SAME bounds the write path applies. The schema puts none on
 * these three lists, and every limit in this file lives on a mutation
 * (`trimDomains`, MAX_ACKED_HOSTS, MAX_HEADLESS_ORIGIN_KEYS) - so a file grown
 * past them, whether by an older build or by hand, is loaded whole and only
 * comes back under the bound the next time that particular list is written.
 * Clamping on load makes the bound a property of the ledger rather than of
 * the last mutation to touch it.
 */
function clampedLoadedRecord(loaded: ForgetLedgerRecord): ForgetLedgerRecord {
  return {
    ...loaded,
    domains: trimDomains(normalizedLoadedDomains(loaded.domains)),
    ackedByHost: loaded.ackedByHost.slice(-MAX_ACKED_HOSTS),
    headlessOriginKeys: loaded.headlessOriginKeys.slice(
      -MAX_HEADLESS_ORIGIN_KEYS,
    ),
  };
}

/**
 * The write path records a site under its REGISTRABLE domain, and every read
 * that matches a site against the ledger - a capture's uncleared-forget
 * filter, an observation's refusal window - derives the same scope from what
 * it holds. The schema does not enforce that on the file, so a row written
 * by hand or by a build that predates the rule (`login.example.com`) would
 * sit in the ledger matching nothing, and a login the user forgot would ride
 * a capture back to every host. Loaded rows are put under the rule here: a
 * row that collapses to a scope another row already holds keeps the newer
 * revision (the same collapse a re-forget performs on the write path), and
 * one that collapses to nothing is dropped, as the write path drops it.
 */
function normalizedLoadedDomains(
  rows: readonly ForgetLedgerRecord["domains"][number][],
): ForgetLedgerRecord["domains"][number][] {
  const byScope = new Map<string, ForgetLedgerRecord["domains"][number]>();
  for (const row of rows) {
    const scope = registrableDomain(row.domain);
    if (scope === null) continue;
    const held = byScope.get(scope);
    if (held !== undefined && held.revision >= row.revision) continue;
    byScope.set(scope, { ...row, domain: scope });
  }
  return [...byScope.values()];
}

/**
 * "Forget all browser logins": one instruction that covers every site, so the
 * per-domain rows are dropped - they can add nothing to a floor that is already
 * under all of them.
 *
 * In memory FIRST and synchronously, before the durable write is awaited,
 * because the bump is what starts refusing in-flight observations and the
 * caller is about to empty the jar. A write that fails leaves this run's ledger
 * ahead of the file; the next launch re-reads the older one, which under-tells
 * hosts rather than over-telling them, and is the direction a failed write must
 * take.
 */
export async function recordForgetAllBrowserLogins(): Promise<number> {
  const revision = ledger.revision + 1;
  mutate({
    revision,
    // Carried to the revision just below this one, because the rows that made
    // the gap are deleted on the next line and nothing can ever mark them
    // cleared again. Left where it was, an older clear-site that failed wedges
    // the CONTIGUOUS drain in `markBrowserForgetLedgerCleared` for good: this
    // forget-all completes, its own revision never becomes contiguous, and the
    // boot reconciler re-forgets every login at every launch forever. Sound
    // rather than optimistic - emptying the whole jar subsumes every clear
    // below it, and this forget-all's own revision stays pending until its
    // clear finishes, so a crash here still re-runs it.
    clearedThrough: revision - 1,
    forgetAll: { at: Date.now(), revision },
    domains: [],
    ackedByHost: ledger.ackedByHost,
    // Every login is going, so every custody mark goes with it: the jar this
    // machine wakes up with holds nothing a host contributed.
    headlessOriginKeys: [],
  });
  noteRecordedForgets([], true);
  await persist();
  return revision;
}

/**
 * One site forgotten: "Clear" in Settings or on a tile, and the host-driven
 * evict that says another machine of the user's cleared it.
 *
 * The evict is recorded too, and that is not redundancy. It makes this ledger
 * the machine's complete record of what is gone, so a host that hears about it
 * only from here still prunes - and it starts the same refusal window for
 * in-flight observations that a local clear gets.
 *
 * A domain that does not collapse to a registrable one is not recorded: the
 * ledger's entries are the blast radius of a clear, and a row nothing can match
 * would be a forget that never fires.
 */
export async function recordForgottenBrowserSite(
  domain: string,
): Promise<number> {
  return (await recordForgottenBrowserSites([domain])) ?? ledger.revision;
}

/**
 * Several sites forgotten under ONE revision - the shape a caller that knows
 * its whole batch up front records with. The login import is NOT such a
 * caller: it records each site on its own, immediately before that site's
 * first removal, so a site the write never reaches is never in the ledger
 * (a host away for the import would otherwise prune a site this machine
 * still holds whole, losing a login only that host had). It wraps those
 * records in {@link deferBrowserForgetLedgerNotifications} so a host is
 * still pushed one digest, and marks every revision cleared together with
 * {@link markBrowserForgetLedgerClearedMany}.
 *
 * A domain that does not collapse to a registrable one is left out, as
 * above; a list with none left records nothing and answers `null`, so a
 * caller cannot mark as cleared a revision that is somebody else's.
 */
export async function recordForgottenBrowserSites(
  domains: readonly string[],
): Promise<number | null> {
  const scopes = new Set<string>();
  for (const domain of domains) {
    const scope = registrableDomain(domain);
    if (scope === null) {
      log.warn("[browser-view] not recording a forget for an underivable site");
      continue;
    }
    scopes.add(scope);
  }
  if (scopes.size === 0) return null;
  const revision = ledger.revision + 1;
  const forgottenAt = Date.now();
  mutate({
    revision,
    clearedThrough: ledger.clearedThrough,
    forgetAll: ledger.forgetAll,
    domains: trimDomains([
      ...ledger.domains.filter((entry) => !scopes.has(entry.domain)),
      ...[...scopes].map((domain) => ({ domain, forgottenAt, revision })),
    ]),
    ackedByHost: ledger.ackedByHost,
    // The custody marks go with the cookies they describe. Leaving them would
    // let a host re-add the key AND keep the right to overwrite it later, on
    // the strength of a contribution the user has since deleted.
    headlessOriginKeys: ledger.headlessOriginKeys.filter(
      (key) => !scopes.has(registrableDomain(key.domain) ?? ""),
    ),
  });
  noteRecordedForgets(scopes, false);
  await persist();
  return revision;
}

/**
 * The local jar clear for `revision` finished. Until this lands, a crash
 * leaves the ledger claiming a site is gone while the jar still serves it -
 * and the jar is the master, so the next whole-jar capture would re-teach
 * every host the login the user deleted.
 *
 * Only ever advances, and never past the ledger's own top: a clear cannot have
 * completed work no forget has recorded.
 */
export async function markBrowserForgetLedgerCleared(
  revision: number,
): Promise<void> {
  await markBrowserForgetLedgerClearedMany([revision]);
}

/**
 * Several revisions' local clears finished at once - the login import's,
 * one per site it replaced. One watermark computation and at most one
 * write, where marking them one at a time in ascending order would advance
 * the watermark - and write the file - once per site.
 */
export async function markBrowserForgetLedgerClearedMany(
  revisions: readonly number[],
): Promise<void> {
  const completed = revisions.filter(
    (revision) =>
      revision > ledger.clearedThrough && revision <= ledger.revision,
  );
  if (completed.length === 0) return;
  // A CONTIGUOUS watermark, not a high-water mark, because two clears of
  // different sites run in parallel through the jar serializer and can
  // complete out of order. Advancing straight to the newest completed
  // revision would step over an older one that crashed, and the boot
  // reconciliation would never re-run it - the exact gap this field exists to
  // close. Held in memory only: a completion the process did not live to
  // record is one the next launch re-runs anyway.
  for (const revision of completed) completedClears.add(revision);
  // A revision the ledger no longer REPRESENTS can never be completed, and the
  // watermark must step over it rather than wedge on it. That happens whenever
  // a row is superseded before its clear finishes - forget a site twice and
  // the second record replaces the first's row - or when `trimDomains` drops
  // one. Nothing is pending for such a revision by definition, so treating it
  // as complete re-runs no clear; leaving it as a hole is what made the boot
  // reconciler re-clear the same site at every launch forever, deleting
  // whatever login the user created in between.
  //
  // So the watermark is computed from the entries the ledger actually HOLDS -
  // exactly one below the OLDEST still-pending revision - rather than scanned
  // one revision at a time toward `ledger.revision`. The run of unrepresented
  // revisions is unbounded (a long-lived profile's revision runs far ahead of
  // the handful of rows it still carries, and a restored file can name any
  // number at all), and walking it would block Electron main for as many
  // iterations as that number happens to be.
  const oldestPending = [
    ledger.forgetAll?.revision,
    ...ledger.domains.map((entry) => entry.revision),
  ].reduce<number | null>((oldest, candidate) => {
    if (
      candidate === undefined ||
      candidate <= ledger.clearedThrough ||
      completedClears.has(candidate)
    ) {
      return oldest;
    }
    return oldest === null || candidate < oldest ? candidate : oldest;
  }, null);
  const clearedThrough =
    oldestPending === null
      ? ledger.revision
      : Math.min(ledger.revision, oldestPending - 1);
  // Only the drained ones: a completion above the watermark is still the thing
  // that lets a later drain step past its revision.
  for (const done of [...completedClears]) {
    if (done <= clearedThrough) completedClears.delete(done);
  }
  if (clearedThrough <= ledger.clearedThrough) return;
  mutate({ ...ledger, clearedThrough });
  await persist();
}

/**
 * What a forget recorded but never finished clearing - read once at startup,
 * before any host stream is serviced.
 *
 * `forgetAll` and `domains` are the instructions to re-run, and re-running
 * them is free: emptying a site twice is emptying it. An empty answer (the
 * normal case) means every forget this machine recorded also completed.
 */
export function browserForgetLedgerPendingClears(): {
  /** The forget-all still to re-run, with the revision that recorded it. */
  readonly forgetAll: { readonly revision: number } | null;
  readonly domains: readonly {
    readonly domain: string;
    readonly revision: number;
  }[];
} {
  const cleared = ledger.clearedThrough;
  const forgetAll = ledger.forgetAll;
  return {
    // Per ENTRY, never "something is pending, so re-run everything": a
    // forget-all that already completed must not be re-run because a later
    // single-site clear did not, or one crashed clear-site would empty the
    // whole jar on the next launch.
    //
    // Each entry carries its OWN revision, and that is what the reconciler
    // marks as it finishes it. Marking the ledger's top instead - which is
    // whatever the newest forget happened to be - adds a number the drain can
    // never reach past, and one wedge is permanent.
    forgetAll:
      forgetAll !== null && forgetAll.revision > cleared
        ? { revision: forgetAll.revision }
        : null,
    domains: ledger.domains
      .filter((entry) => entry.revision > cleared)
      .map((entry) => ({ domain: entry.domain, revision: entry.revision })),
  };
}

/**
 * What is recorded as forgotten but not yet CLEARED from this machine's jar,
 * right now: the forgets whose local jar operation is still queued or
 * running. Unlike {@link browserForgetLedgerPendingClears} - the boot-time
 * read, which has no memory of completions - this consults the in-memory
 * completions too, so a clear that finished ahead of an older one still
 * waiting is not reported as uncleared.
 */
export interface BrowserForgetLedgerUnclearedForgets {
  /** A forget-all is recorded and its jar clear has not finished. */
  readonly forgetAll: boolean;
  /** Registrable domains whose site clear is recorded and not finished. */
  readonly domains: ReadonlySet<string>;
}

export function browserForgetLedgerUnclearedForgets(): BrowserForgetLedgerUnclearedForgets {
  const uncleared = (revision: number): boolean =>
    revision > ledger.clearedThrough && !completedClears.has(revision);
  const forgetAll = ledger.forgetAll;
  return {
    forgetAll: forgetAll !== null && uncleared(forgetAll.revision),
    domains: new Set(
      ledger.domains
        .filter((entry) => uncleared(entry.revision))
        .map((entry) => entry.domain),
    ),
  };
}

/** The forgets in either answer. */
export function unionUnclearedForgets(
  a: BrowserForgetLedgerUnclearedForgets,
  b: BrowserForgetLedgerUnclearedForgets,
): BrowserForgetLedgerUnclearedForgets {
  return {
    forgetAll: a.forgetAll || b.forgetAll,
    domains: new Set([...a.domains, ...b.domains]),
  };
}

/**
 * Every forget recorded while a bracket is open, kept APART from the
 * ledger's rows: `trimDomains` bounds those for the wire and a forget-all
 * drops them, so a mask read off the rows alone could lose a record made
 * during the read to either. Bounded by what is recorded while a read is
 * in flight, and gone when the bracket closes.
 */
interface OpenUnclearedForgetsBracket {
  forgetAll: boolean;
  readonly domains: Set<string>;
}
const openBrackets = new Set<OpenUnclearedForgetsBracket>();

function noteRecordedForgets(
  scopes: Iterable<string>,
  forgetAll: boolean,
): void {
  for (const bracket of openBrackets) {
    if (forgetAll) bracket.forgetAll = true;
    for (const scope of scopes) bracket.domains.add(scope);
  }
}

export interface UnclearedForgetsBracket {
  /**
   * The mask for a jar read that ran between `bracketUnclearedForgets()` and
   * this call. Idempotent; the first call ends the bracket.
   */
  readonly close: () => BrowserForgetLedgerUnclearedForgets;
}

/**
 * The mask for an ASYNCHRONOUS jar read, which does not queue on the
 * serializer. A site clear can record, clear and mark itself between the
 * cookie read and the mask, and a mask taken only afterwards would let the
 * cookie the read still holds through. So the mask brackets the read: what
 * is uncleared when it opens, what is uncleared when it closes, and every
 * forget recorded in between - the last from its own accumulator rather
 * than the ledger's rows, which are trimmed for the wire and dropped by a
 * forget-all, so no burst of clears during the read can push a record out
 * of the mask.
 */
export function bracketUnclearedForgets(): UnclearedForgetsBracket {
  const before = browserForgetLedgerUnclearedForgets();
  const recorded: OpenUnclearedForgetsBracket = {
    forgetAll: false,
    domains: new Set(),
  };
  openBrackets.add(recorded);
  let closed: BrowserForgetLedgerUnclearedForgets | null = null;
  return {
    close: () => {
      if (closed !== null) return closed;
      openBrackets.delete(recorded);
      closed = unionUnclearedForgets(
        unionUnclearedForgets(before, browserForgetLedgerUnclearedForgets()),
        recorded,
      );
      return closed;
    },
  };
}

/**
 * A capture with every UNCLEARED forget's site taken out of it - the cookies
 * under the site and the origins under it - and nothing at all under an
 * uncleared forget-all.
 *
 * Every whole-jar capture goes through this, and the reason is ordering. A
 * forget records its ledger revision FIRST and then queues its jar clear on
 * the serializer; a host prunes the site the moment it takes the digest. A
 * capture read between the record and the clear still carries the site,
 * and a host that takes it re-learns what it just pruned - until the clear's
 * own removals reach it, or, if the clear never runs (an expired barrier, a
 * crash), until nothing does. The gap is real whenever a forget lands
 * behind a whole-jar barrier: a login import holds one for as long as a
 * keystore prompt takes, and its own push reads the jar from INSIDE it, so
 * a Clear site or Forget all confirmed meanwhile has been recorded and told
 * to every host while its clear is still queued behind the import. The
 * push must therefore carry the jar as the ledger says it WILL be, not as
 * it momentarily is. Deferring the digest (see
 * {@link deferBrowserForgetLedgerNotifications}) does not change this, nor
 * would sending it at once: the push follows the digest either way.
 *
 * The mask has to bracket the READ, which is asynchronous and does not
 * queue on the serializer: a site clear can record, clear and mark itself
 * between the cookie read and the mask, and a mask taken only afterwards
 * would then let the cookie the read still holds through. The caller
 * opens {@link bracketUnclearedForgets} before the read and masks with
 * what `close()` answers after it.
 *
 * An `unavailable` capture passes through untouched; a capture that has
 * nothing left stays `captured` and empty, since under a pending forget an
 * empty jar is exactly what the host should hold.
 */
export function withoutUnclearedForgets(
  result: BrowserPrimaryProfileCaptureResult,
  uncleared: BrowserForgetLedgerUnclearedForgets,
): BrowserPrimaryProfileCaptureResult {
  if (result.status !== "captured") return result;
  if (uncleared.forgetAll) {
    return {
      status: "captured",
      storageState: { cookies: [], origins: [] },
      reason: null,
    };
  }
  if (uncleared.domains.size === 0) return result;
  const forgotten = (scope: string | null): boolean =>
    scope !== null && uncleared.domains.has(scope);
  return {
    status: "captured",
    storageState: {
      cookies: result.storageState.cookies.filter(
        (cookie) => !forgotten(registrableDomain(cookie.domain)),
      ),
      origins: result.storageState.origins.filter(
        (origin) => !forgotten(registrableDomainForUrl(origin.origin)),
      ),
    },
    reason: null,
  };
}

/**
 * The digest for one host: everything it has not yet acked, plus the ledger's
 * CURRENT top revision.
 *
 * The revision is the top rather than the highest entry included, because the
 * ack means "pruned through here" and not "pruned what was in that frame". An
 * empty digest is therefore not a wasted frame - it is how a caught-up host's
 * fresh connection tells this machine it may start accepting that connection's
 * observations again, which is why one is sent at every attach.
 */
export function browserForgetLedgerDigestForHost(
  hostId: string,
): BrowserForgetLedger {
  return digestAbove(ledger, ackedRevisionForHost(hostId));
}

/** What `record` holds above `acked`, under its current top revision. */
function digestAbove(
  record: ForgetLedgerRecord,
  acked: number,
): BrowserForgetLedger {
  const forgetAll = record.forgetAll;
  return {
    forgetAllAt:
      forgetAll !== null && forgetAll.revision > acked ? forgetAll.at : null,
    domains: record.domains
      .filter((entry) => entry.revision > acked)
      .map((entry) => ({
        domain: entry.domain,
        forgottenAt: entry.forgottenAt,
      })),
    revision: record.revision,
  };
}

/**
 * A host finished pruning through `revision`. Both watermarks advance, and
 * both only ever advance: an ack that arrived out of order, or one replayed on
 * a reconnect, must never lower what a later one established.
 *
 * The gate reopens on the SYNCHRONOUS half - the in-memory maps - so the
 * awaited durable write never delays an observation. What it buys is that the
 * per-host watermark survives a restart, which is what stops the next digest
 * re-asserting a forget this host has already applied.
 */
export async function recordForgetLedgerAck(
  ack: BrowserForgetLedgerAck,
): Promise<void> {
  // CLAMPED twice, and both clamps are load-bearing rather than defensive.
  //
  // To this machine's own top, because the revision is minted here and merely
  // echoed by the host: an ack above the current one is meaningless by
  // construction, but taken at face value it would be recorded as "pruned
  // through here" for a ledger that does not exist yet, which permanently
  // disables the no-resurrection gate (every future entry compares below it)
  // and empties every future digest for that host.
  //
  // And to what this CONNECTION was actually sent, because the ack is
  // otherwise unsolicited: nothing in the frame ties
  // it to a digest, so a host that was told nothing could ack anyway and open
  // the gate on the strength of its own claim. `sentRevision` is 0 until a
  // digest goes out on that connection, so a pre-digest ack clamps to 0 and
  // both watermarks below decline it - no branch of its own, because it is the
  // BINDING between the two frames rather than a filter in front of them.
  //
  // A host is not trusted to bound its own echo, and it is not trusted to say
  // what it was asked.
  const revision = Math.min(ack.revision, ack.sentRevision, ledger.revision);
  const connection = ackedByConnectionId.get(ack.connectionId) ?? 0;
  if (revision > connection) {
    ackedByConnectionId.set(ack.connectionId, revision);
  }
  if (revision <= ackedRevisionForHost(ack.hostId)) return;
  const others = ledger.ackedByHost.filter(
    (entry) => entry.hostId !== ack.hostId,
  );
  // Appended last, so the bound below evicts the least recently confirmed host
  // rather than an arbitrary one.
  mutate({
    ...ledger,
    ackedByHost: [...others, { hostId: ack.hostId, revision }].slice(
      -MAX_ACKED_HOSTS,
    ),
  });
  await persist();
}

/**
 * Settles once every write started so far has reached the file, and never
 * rejects. The quit waits on it, so a per-host watermark an ack moved just
 * before is the one the next launch reads.
 */
export function flushBrowserForgetLedger(): Promise<void> {
  return store?.flush() ?? Promise.resolve();
}

/** A closed stream can ack nothing more; its gate state goes with it. */
export function releaseBrowserForgetLedgerConnection(
  connectionId: string,
): void {
  ackedByConnectionId.delete(connectionId);
}

/**
 * The revision this connection has acked pruning through, 0 before its first
 * ack. A write from a home reads it as the write ARRIVES, because a stream is
 * ordered: what the home sent before this ack, it built before it pruned.
 */
export function browserForgetLedgerConnectionAck(connectionId: string): number {
  return ackedByConnectionId.get(connectionId) ?? 0;
}

/**
 * Is this write from a home for a site the user forgot at a revision above
 * `acked`, what its connection had acked when the write arrived?
 *
 * This is the whole no-resurrection gate, and it answers on facts only: the
 * ledger says the site was forgotten at revision R, the write's connection had
 * acked through A, and the write is refused exactly when R > A. Before a
 * connection's first ack, A is 0 and everything the ledger covers is refused -
 * which is right, because a host that has told this machine nothing has told it
 * nothing about the forget either.
 *
 * A forget-all covers every domain, so its revision is checked first and needs
 * no per-domain row to stand on.
 */
export function isBrowserForgetLedgerPendingAck(input: {
  readonly acked: number;
  readonly domain: string;
}): boolean {
  const { acked } = input;
  const forgetAll = ledger.forgetAll;
  if (forgetAll !== null && forgetAll.revision > acked) return true;
  // Collapsed the same way every other jar path collapses a domain, so a
  // forget of `example.com` refuses an observation naming `www.example.com`.
  const scope = registrableDomain(input.domain) ?? input.domain;
  const entry = ledger.domains.find((row) => row.domain === scope);
  return entry !== undefined && entry.revision > acked;
}

/**
 * Is this cookie key one an observed frame put in the jar?
 *
 * The whole ownership rule reads out of here. `false` means the desktop owns
 * the key - either its own browsing wrote it,
 * or this machine has no record of anyone else having done so - and a host may
 * not overwrite it. It never means "absent from the jar": whether the jar
 * holds the key at all is the applier's question, asked of the jar.
 */
export function isHeadlessOriginCookieKey(keyId: string): boolean {
  return headlessOriginKeyIds.has(keyId);
}

/**
 * These keys are the contributing host's to update from now on.
 *
 * Recorded BEFORE the cookies are written, not after, and the ordering is the
 * argument: the desktop's own cookie observer hands ownership back on any
 * local write it sees, so recording afterwards would let a page's concurrent
 * write to the same key be overtaken by this record and leave a
 * desktop-written key marked as the host's. Recording first means the worst a
 * race produces is a key that goes straight back to the desktop.
 *
 * A key the jar then refuses is marked all the same, which costs nothing: it
 * names a cookie that does not exist, and the desktop's first local write of
 * it takes the mark back.
 */
export async function recordHeadlessOriginCookieKeys(
  keys: readonly BrowserCookieKey[],
): Promise<void> {
  // Deduplicated WITHIN the batch as well as against the index: the index is
  // not updated during the filter, so two identical keys in one call both
  // passed and both were appended. `reindexHeadlessOriginKeys` collapses them
  // in the lookup set, which makes the duplicate rows invisible while they go
  // on consuming a slot of MAX_HEADLESS_ORIGIN_KEYS and evicting a real
  // contribution off the front.
  const seen = new Set<string>();
  const added = keys.filter((key) => {
    const id = cookieKeyId(key);
    if (headlessOriginKeyIds.has(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  if (added.length === 0) return;
  mutate({
    ...ledger,
    // Appended last and trimmed from the front, so the bound evicts the
    // oldest contribution rather than the newest.
    headlessOriginKeys: [
      ...ledger.headlessOriginKeys,
      ...added.map((key) => ({
        domain: key.domain,
        name: key.name,
        path: key.path,
      })),
    ].slice(-MAX_HEADLESS_ORIGIN_KEYS),
  });
  await persist();
}

/**
 * These keys are the desktop's again - either its own browsing wrote them, or
 * the jar refused the write the claim was taken for.
 *
 * Called for every local cookie insert the observer sees, which is ordinary
 * traffic on every site - so the common answer is "not a key anyone
 * contributed" and nothing is written. Only the rare transfer touches the file.
 *
 * The persist is a DURABILITY OBLIGATION, not best effort, and it is the one
 * direction in this file where a lost write grants a right instead of removing
 * one: the in-memory index drops synchronously, but a crash before the file
 * lands re-reads the key on the next boot as the host's, over a cookie the
 * user's own browsing now owns. So it goes on the ledger's write queue with
 * every other mutation and a failure is surfaced at WARN rather than dropped -
 * there is nothing to retry against a jar that has moved on, but a lost mark
 * has to be explainable.
 */
export async function releaseHeadlessOriginCookieKeys(
  keys: readonly BrowserCookieKey[],
): Promise<void> {
  const released = new Set(
    keys.map(cookieKeyId).filter((id) => headlessOriginKeyIds.has(id)),
  );
  if (released.size === 0) return;
  mutate({
    ...ledger,
    headlessOriginKeys: ledger.headlessOriginKeys.filter(
      (entry) => !released.has(cookieKeyId(entry)),
    ),
  });
  try {
    // `saveStrict` rather than `save`: same queue, but the failure reaches
    // here instead of being swallowed as a generic store warning.
    await saveLedger((file) => store?.saveStrict(file));
  } catch (error) {
    // No cookie name or domain: a warn line is the user's browsing history if
    // it carries one.
    log.warn(
      "[browser-view] forget ledger: a headless-origin key release did not reach disk",
      { keys: released.size, err: describeLogError(error) },
    );
  }
}

/**
 * Every forget mutation. Each live stream answers by pushing its own host's
 * digest, which it reads for itself - so the edge carries no payload. Ack
 * bookkeeping deliberately does NOT notify: it changes what a host is owed, not
 * what any host must be told.
 */
export function onBrowserForgetLedgerChanged(listener: () => void): {
  dispose: () => void;
} {
  changeListeners.add(listener);
  return {
    dispose: () => {
      changeListeners.delete(listener);
    },
  };
}

/**
 * Calls `listener` as each forget is recorded, until the returned stop: a
 * Remove all or a site's, one inside a
 * {@link deferBrowserForgetLedgerNotifications} scope included.
 */
export function onBrowserForgetRecorded(listener: () => void): () => void {
  recordListeners.add(listener);
  return () => {
    recordListeners.delete(listener);
  };
}

/**
 * Holds the "tell every stream" edge until `end()`, for a caller that records
 * sites one at a time (the login import, one revision per site as each
 * reaches its removals): the records themselves land in memory and on disk
 * as they are made - the gate on in-flight observations closes with each,
 * and a crash between them loses nothing recorded - and the streams push ONE
 * digest per host when the scope ends, which carries every revision above
 * that host's watermark anyway. Scopes nest; the outermost `end()` releases.
 * `end()` is idempotent, so a scope can be ended from a `finally` that may
 * run twice.
 */
export function deferBrowserForgetLedgerNotifications(): {
  readonly end: () => void;
} {
  deferredNotificationDepth += 1;
  let ended = false;
  return {
    end: () => {
      if (ended) return;
      ended = true;
      deferredNotificationDepth -= 1;
      if (deferredNotificationDepth > 0 || !notificationPending) return;
      notificationPending = false;
      notifyChanged();
    },
  };
}

function notifyChanged(): void {
  for (const listener of [...changeListeners]) listener();
}

function ackedRevisionForHost(hostId: string): number {
  return (
    ledger.ackedByHost.find((entry) => entry.hostId === hostId)?.revision ?? 0
  );
}

function reindexHeadlessOriginKeys(): void {
  headlessOriginKeyIds = new Set(ledger.headlessOriginKeys.map(cookieKeyId));
}

function mutate(next: ForgetLedgerRecord): void {
  const bumped = next.revision > ledger.revision;
  ledger = next;
  reindexHeadlessOriginKeys();
  if (!bumped) return;
  for (const listener of [...recordListeners]) listener();
  if (deferredNotificationDepth > 0) {
    notificationPending = true;
    return;
  }
  notifyChanged();
}

/**
 * `save`, not `saveStrict`: a failed write is reported by the store itself and
 * must not reach the caller, who is in the middle of emptying the jar on the
 * user's instruction. A ledger that did not reach disk is not a reason to
 * leave the logins in place - the in-memory bump has already closed the gate
 * for this run, and the next launch under-tells hosts rather than over-telling
 * them.
 */
function persist(): Promise<void> {
  return saveLedger((file) => store?.save(file));
}

/**
 * Writes the current account's ledger back to the file. The account-less
 * ledger is never written: it belongs to the throwaway jar, which nothing
 * outlives.
 */
function saveLedger(
  write: (file: ForgetLedgersFile) => Promise<void> | undefined,
): Promise<void> {
  if (!keepCurrentLedger()) return Promise.resolve();
  return write(ledgers) ?? Promise.resolve();
}

/**
 * Puts the current account's ledger in `ledgers`, as its most recently
 * signed-in account. False for the account-less ledger, which is kept nowhere.
 */
function keepCurrentLedger(): boolean {
  const account = ledgerAccount;
  if (account === null) return false;
  ledgers = {
    accounts: [
      ...ledgers.accounts.filter((entry) => entry.account !== account),
      { account, record: ledger },
    ].slice(-MAX_LEDGER_ACCOUNTS),
  };
  return true;
}

/**
 * The wire bound, applied here because the desktop is the only end that can
 * choose what to drop.
 *
 * Oldest revision first, which IS the contract's "oldest timestamps" rule
 * without a second ordering to keep in step with it - the revision is
 * monotonic in the same order the clock is. The contract's other trim step,
 * dropping entries a forget-all already covers, is vacuous here: a forget-all
 * clears the map, so no surviving row can predate one.
 */
function trimDomains(
  domains: readonly ForgetLedgerRecord["domains"][number][],
): ForgetLedgerRecord["domains"] {
  if (domains.length <= BROWSER_FORGET_LEDGER_MAX_DOMAINS) return [...domains];
  return [...domains]
    .sort((left, right) => left.revision - right.revision)
    .slice(-BROWSER_FORGET_LEDGER_MAX_DOMAINS);
}
