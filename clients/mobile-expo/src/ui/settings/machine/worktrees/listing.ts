import { isReopenableHostStreamClose } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  WorktreeChangedStreamClient,
  type WorktreeChangedCursorStore,
} from "@traycer-clients/shared/host-transport/worktree-changed-stream-client";
import {
  persistWorktreeActivitySnapshot,
  persistWorktreeListingSnapshot,
  readWorktreeActivitySnapshot,
  readWorktreeListingSnapshot,
  type WorktreeActivitySnapshot,
} from "@/components/settings/panels/worktrees-enrichment-persistence";
import {
  createWorktreeChangedInvalidationScheduler,
  WORKTREE_CHANGED_INVALIDATION_DEBOUNCE_MS,
  WORKTREE_CHANGED_INVALIDATION_MAX_WAIT_MS,
  type WorktreeChangedAccumulatedScopes,
} from "@/lib/worktree/worktree-changed-invalidation-scheduler";
import {
  rowsByRequestedPath,
  worktreePathMatcher,
} from "@/lib/worktree/worktree-path-match";
import { requestWithin } from "../../../create/creation";
import { toast } from "../../../parts";
import { rpc, type Remote } from "../../controls";
import { isCold, noOverlay, type Entry, type Overlay } from "./model";

const PAGE = 32;
const BATCH = 8;
const MAX_ATTEMPTS = 10;
const FIRST_RETRY_MS = 750;
const LAST_RETRY_MS = 20_000;
const REFRESH_TIMEOUT_MS = 10_000;
/** Scrolling settles before the rows on screen are checked. */
const SHOWN_SETTLE_MS = 80;
const CATCH_UP_MS = 1_000;
const KEEP_MS = 1_500;

export interface Listing {
  /** Null until the first page. */
  readonly entries: readonly Entry[] | null;
  readonly overlays: ReadonlyMap<string, Overlay>;
  /** More of the list is on its way. */
  readonly loading: boolean;
  readonly refreshing: boolean;
  /** Why the list, or the rest of it, did not load. */
  readonly problem: string | null;
  /** When the whole list was last read. */
  readonly at: number | null;
}

export interface ListingSource {
  readonly getSnapshot: () => Listing;
  readonly subscribe: (listener: () => void) => () => void;
  /** The rows on screen, which are checked before the others. */
  readonly show: (paths: readonly string[]) => void;
  /** Checks the rows off screen too, one batch at a time, until released. */
  readonly sweep: () => () => void;
  /** Has the computer look at every worktree again. */
  readonly refresh: () => Promise<void>;
  /** Carries on from the page that failed. */
  readonly retry: () => void;
  /** Reads the list again after a change made here. */
  readonly reread: () => void;
}

interface Probe {
  attempts: number;
  nextAt: number;
  running: boolean;
  /** The newest attempt had no answer, so a full row still needs one. */
  failed: boolean;
  /** One check is due whatever the budget says. */
  owed: boolean;
  /** The listing revision this row was last checked again for. */
  revision: number | null;
}

interface Walk {
  readonly cursor: string | null;
  readonly entries: readonly Entry[];
  /** A list is on screen already, so the new one replaces it once complete. */
  readonly swap: boolean;
}

/**
 * The worktrees Traycer made on one computer. While watched it follows the
 * computer's change stream and fills in the slower facts, the rows on screen
 * first; unwatched it holds its last answer and does nothing.
 */
class HostListing implements ListingSource {
  private state: Listing;
  private readonly listeners = new Set<() => void>();
  private readonly probes = new Map<string, Probe>();
  private readonly cursor: WorktreeChangedCursorStore = { current: null };
  /** Overlay revisions an unverified listing row was read again for. */
  private readonly caughtUp = new Map<string, number>();
  private shown: ReadonlySet<string> = new Set();
  private sweeps = 0;
  private stop: (() => void) | null = null;
  private walked = false;
  /** The list has to be read before it can be trusted to be current. */
  private stale = true;
  private busy = false;
  private again = false;
  private run = 0;
  private stalled: Walk | null = null;
  private probingShown = false;
  private probingRest = false;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private catchUpTimer: ReturnType<typeof setTimeout> | null = null;
  private keepTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly remote: Remote) {
    const now = Date.now();
    const listed = readWorktreeListingSnapshot(remote.hostId, now);
    const checked = readWorktreeActivitySnapshot(remote.hostId, now);
    this.state = {
      entries: listed === null ? null : listed.entries.map(kept),
      overlays: rememberedOverlays(checked),
      loading: false,
      refreshing: false,
      problem: null,
      at: null,
    };
  }

  readonly getSnapshot = () => this.state;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    this.stop ??= this.start();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      const stop = this.stop;
      this.stop = null;
      stop?.();
    };
  };

  readonly show = (paths: readonly string[]) => {
    this.shown = new Set(paths);
    this.wakeIn(SHOWN_SETTLE_MS);
  };

  readonly sweep = () => {
    this.sweeps += 1;
    this.wakeIn(0);
    return () => {
      this.sweeps -= 1;
    };
  };

  readonly reread = () => {
    this.stale = true;
    if (this.stop === null) return;
    if (this.busy) this.again = true;
    else void this.walk(this.firstPage());
  };

  readonly retry = () => {
    if (this.busy || this.stop === null) return;
    void this.walk(this.stalled ?? this.firstPage());
  };

  readonly refresh = async () => {
    if (this.state.refreshing || this.stop === null) return;
    const interrupted = this.busy;
    const run = this.begin();
    this.set({ refreshing: true, loading: false });
    try {
      const { worktrees } = await requestWithin(
        this.remote,
        "worktree.listAllForHost",
        {
          includeActivity: false,
          activityPaths: null,
          cursor: null,
          limit: null,
          forceRefresh: true,
        },
        REFRESH_TIMEOUT_MS,
      );
      if (run !== this.run) return;
      this.probes.clear();
      for (const { worktreePath } of worktrees)
        this.probeOf(worktreePath).owed = true;
      this.finish(worktrees);
    } catch {
      if (run !== this.run) return;
      this.again ||= interrupted;
      toast({ message: "Couldn't refresh worktrees.", tone: "error" });
    }
    this.set({ refreshing: false });
    this.end();
  };

  private set(change: Partial<Listing>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  private start(): () => void {
    const { remote } = this;
    const scheduler = createWorktreeChangedInvalidationScheduler({
      onFlush: (scopes) => this.invalidate(scopes),
      debounceMs: WORKTREE_CHANGED_INVALIDATION_DEBOUNCE_MS,
      maxWaitMs: WORKTREE_CHANGED_INVALIDATION_MAX_WAIT_MS,
    });
    let client: WorktreeChangedStreamClient | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let wait = 1_000;
    let current = 0;
    const open = () => {
      const token = ++current;
      client?.close();
      client = new WorktreeChangedStreamClient({
        wsStreamClient: remote.streamClient,
        cursor: this.cursor,
        callbacks: {
          onChanged: (scope) => {
            if (token !== current) return false;
            wait = 1_000;
            scheduler.push(scope);
            return true;
          },
          onConnectionStatus: (status, reason) => {
            if (token !== current || status !== "closed") return;
            if (!isReopenableHostStreamClose(reason) || remote.signal.aborted)
              return;
            retry = setTimeout(open, wait);
            wait = Math.min(wait * 2, 30_000);
          },
        },
      });
    };
    // With a cursor the stream itself says what changed while nobody watched.
    const missed = this.cursor.current === null;
    open();
    queueMicrotask(() => {
      if (missed && this.walked)
        this.invalidate({ root: true, worktreePaths: new Set() });
      else if (this.stale) this.reread();
      else this.wakeIn(0);
    });
    return () => {
      current += 1;
      if (retry !== null) clearTimeout(retry);
      client?.close();
      this.run += 1;
      this.busy = false;
      this.again = false;
      for (const timer of [this.wakeTimer, this.catchUpTimer])
        if (timer !== null) clearTimeout(timer);
      this.wakeTimer = null;
      this.catchUpTimer = null;
      this.state = { ...this.state, loading: false, refreshing: false };
      // Marks what the last burst named, for the next visit to read again.
      scheduler.dispose();
    };
  }

  private invalidate({
    root,
    worktreePaths,
  }: WorktreeChangedAccumulatedScopes) {
    const names = worktreePathMatcher(worktreePaths);
    for (const { worktreePath } of this.state.entries ?? [])
      if (root || names(worktreePath)) this.probeOf(worktreePath).owed = true;
    this.reread();
  }

  private begin(): number {
    this.busy = true;
    this.stale = true;
    this.stalled = null;
    return ++this.run;
  }

  private end() {
    this.busy = false;
    if (this.again) {
      this.again = false;
      this.reread();
      return;
    }
    this.wakeIn(0);
  }

  private firstPage(): Walk {
    return { cursor: null, entries: [], swap: this.state.entries !== null };
  }

  private async walk({ cursor: from, entries: before, swap }: Walk) {
    const run = this.begin();
    this.set({ loading: true, problem: null });
    let entries = before;
    let cursor = from;
    try {
      do {
        const page: ListPage = await rpc(
          this.remote,
          "worktree.listAllForHost",
          {
            includeActivity: false,
            activityPaths: null,
            cursor,
            limit: PAGE,
            forceRefresh: false,
          },
        );
        if (run !== this.run) return;
        entries = joined(entries, page.worktrees);
        cursor = page.nextCursor;
        if (!swap) this.adopt(entries);
      } while (cursor !== null);
      this.finish(entries);
      this.set({ loading: false });
    } catch (error) {
      if (run !== this.run) return;
      this.stalled = { cursor, entries, swap };
      this.set({
        loading: false,
        problem: error instanceof Error ? error.message : "",
      });
    }
    this.end();
  }

  private finish(entries: readonly Entry[]) {
    this.walked = true;
    this.stale = false;
    this.adopt(entries);
    this.set({ problem: null, at: Date.now() });
    this.keep();
  }

  private adopt(entries: readonly Entry[]) {
    const listed = new Set(entries.map((entry) => entry.worktreePath));
    for (const path of this.probes.keys())
      if (!listed.has(path)) this.probes.delete(path);
    const overlays = this.walked
      ? new Map([...this.state.overlays].filter(([path]) => listed.has(path)))
      : this.state.overlays;
    this.set({ entries, overlays });
    this.wakeIn(0);
  }

  private probeOf(path: string): Probe {
    const held = this.probes.get(path);
    if (held !== undefined) return held;
    const probe: Probe = {
      attempts: 0,
      nextAt: 0,
      running: false,
      failed: false,
      owed: false,
      revision: null,
    };
    this.probes.set(path, probe);
    return probe;
  }

  private overlayOf(path: string): Overlay {
    return this.state.overlays.get(path) ?? noOverlay;
  }

  private wakeIn(wait: number) {
    if (this.stop === null) return;
    if (this.wakeTimer !== null) clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      this.pump();
    }, wait);
  }

  /** When a row's next check is due, or null while it needs none. */
  private dueAt(base: Entry): number | null {
    const probe = this.probeOf(base.worktreePath);
    if (probe.running) return null;
    if (probe.owed) return 0;
    const { entry, remembered } = this.overlayOf(base.worktreePath);
    if (entry === null || remembered || probe.failed || isCold(entry))
      return probe.attempts >= MAX_ATTEMPTS ? null : probe.nextAt;
    const outdated =
      base.resolvedAt !== null &&
      entry.resolvedAt !== null &&
      entry.resolvedAt < base.resolvedAt &&
      probe.revision !== base.resolvedAt;
    return outdated ? 0 : null;
  }

  private pump() {
    if (this.stop === null) return;
    const now = Date.now();
    const shown: Entry[] = [];
    const rest: Entry[] = [];
    let next: number | null = null;
    for (const base of this.state.entries ?? []) {
      const at = this.dueAt(base);
      const onScreen = this.shown.has(base.worktreePath);
      if (at === null || (!onScreen && this.sweeps === 0)) continue;
      if (at > now) next = next === null ? at : Math.min(next, at);
      else (onScreen ? shown : rest).push(base);
    }
    if (shown.length > 0 && !this.probingShown) {
      this.probingShown = true;
      void this.probe(shown.slice(0, BATCH)).finally(() => {
        this.probingShown = false;
        this.wakeIn(0);
      });
    }
    if (
      rest.length > 0 &&
      shown.length === 0 &&
      !this.probingRest &&
      !this.state.loading
    ) {
      this.probingRest = true;
      void this.probe(rest.slice(0, BATCH)).finally(() => {
        this.probingRest = false;
        this.wakeIn(0);
      });
    }
    if (next !== null) this.wakeIn(next - now);
  }

  private async probe(bases: readonly Entry[]) {
    const paths = bases.map((base) => base.worktreePath);
    for (const base of bases) {
      const probe = this.probeOf(base.worktreePath);
      if (probe.owed)
        probe.attempts = Math.min(probe.attempts, MAX_ATTEMPTS - 1);
      probe.owed = false;
      probe.running = true;
      probe.revision = base.resolvedAt;
    }
    let answers: ReadonlyMap<string, readonly Entry[]> = new Map();
    try {
      const { worktrees } = await rpc(this.remote, "worktree.listAllForHost", {
        includeActivity: true,
        activityPaths: paths,
        cursor: null,
        limit: null,
        forceRefresh: false,
      });
      answers = rowsByRequestedPath<Entry>(paths, worktrees);
    } catch {
      // Every path of the batch settles below as a failed attempt.
    }
    const overlays = new Map(this.state.overlays);
    for (const path of paths) {
      const probe = this.probes.get(path);
      if (probe === undefined) continue;
      overlays.set(
        path,
        settle(probe, overlays.get(path) ?? noOverlay, answers.get(path)?.[0]),
      );
    }
    this.set({ overlays });
    this.keep();
    this.catchUp();
  }

  /**
   * A row the listing had not verified is read again once its own check has,
   * so the listing and the check agree on which worktree it is.
   */
  private catchUp() {
    if (this.stop === null || this.catchUpTimer !== null) return;
    this.catchUpTimer = setTimeout(() => {
      this.catchUpTimer = null;
      if (this.busy) {
        this.catchUp();
        return;
      }
      let stale = false;
      for (const { resolvedAt, worktreePath } of this.state.entries ?? []) {
        const verified = this.overlayOf(worktreePath).entry?.resolvedAt ?? null;
        if (resolvedAt !== null || verified === null) continue;
        if (this.caughtUp.get(worktreePath) === verified) continue;
        this.caughtUp.set(worktreePath, verified);
        stale = true;
      }
      if (stale) this.reread();
    }, CATCH_UP_MS);
  }

  /** Kept on this phone so the next visit opens on the last known list. */
  private keep() {
    if (this.keepTimer !== null) clearTimeout(this.keepTimer);
    this.keepTimer = setTimeout(() => {
      this.keepTimer = null;
      const { entries, overlays } = this.state;
      if (!this.walked || entries === null) return;
      const { hostId } = this.remote;
      const now = Date.now();
      persistWorktreeListingSnapshot({ hostId, entries, now });
      persistWorktreeActivitySnapshot({
        hostId,
        worktreePaths: entries.map((entry) => entry.worktreePath),
        enrichedByPath: new Map(
          [...overlays].flatMap(([path, { entry }]) =>
            entry === null ? [] : [[path, entry] as const],
          ),
        ),
        now,
      });
    }, KEEP_MS);
  }
}

interface ListPage {
  readonly worktrees: readonly Entry[];
  readonly nextCursor: string | null;
}

function settle(
  probe: Probe,
  held: Overlay,
  answer: Entry | undefined,
): Overlay {
  probe.running = false;
  probe.failed = answer === undefined;
  const settled = answer !== undefined && !isCold(answer);
  probe.attempts = settled ? 0 : probe.attempts + 1;
  probe.nextAt = Date.now() + retryDelay(probe.attempts);
  const errored = probe.attempts >= MAX_ATTEMPTS;
  // An answer the computer could not verify never replaces one it could.
  if (
    answer === undefined ||
    (answer.resolvedAt === null &&
      held.entry !== null &&
      held.entry.resolvedAt !== null)
  )
    return { ...held, errored };
  return { entry: answer, errored, remembered: false };
}

function retryDelay(attempts: number): number {
  return Math.min(FIRST_RETRY_MS * 2 ** (attempts - 1), LAST_RETRY_MS);
}

function joined(
  before: readonly Entry[],
  page: readonly Entry[],
): readonly Entry[] {
  return [
    ...new Map(
      [...before, ...page].map((entry) => [entry.worktreePath, entry]),
    ).values(),
  ];
}

function kept(entry: WorktreeActivitySnapshot["entries"][number]): Entry {
  return {
    ...entry,
    gitUnreadable: "gitUnreadable" in entry && entry.gitUnreadable === true,
  };
}

function rememberedOverlays(
  snapshot: WorktreeActivitySnapshot | null,
): ReadonlyMap<string, Overlay> {
  return new Map(
    (snapshot?.entries ?? []).map((entry) => [
      entry.worktreePath,
      { entry: kept(entry), errored: false, remembered: true },
    ]),
  );
}

const listings = new WeakMap<Remote, ListingSource>();

/** One list per connection, shared by every page that shows it. */
export function listingOf(remote: Remote): ListingSource {
  const held = listings.get(remote);
  if (held !== undefined) return held;
  const listing = new HostListing(remote);
  listings.set(remote, listing);
  return listing;
}
