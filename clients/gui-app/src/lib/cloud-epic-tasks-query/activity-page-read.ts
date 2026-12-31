import {
  deferHeldFirstPage,
  completeFirstPageRefresh,
} from "@/lib/cloud-epic-tasks-query/first-page-refresh";
import { hasCarriedFacets } from "@/lib/cloud-epic-tasks-query/unasked-first-page-read";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { isListTasksResponse } from "@/lib/cloud-epic-tasks-query/query";
import type { HistoryHostContribution } from "@/lib/history-composition/compose-history-page";
import type { SettledHistoryContribution } from "@/lib/history-composition/history-local-contribution";

/**
 * The task list read an own chat's save asks for, made once for all of a
 * computer's hidden windows.
 *
 * Every window follows the same saves, so each would send the same read. A
 * window that can be seen always reads for itself, at once, and tells the
 * others its answer. A hidden one waits its turn and takes an answer that
 * another window has just read, or reads when there is none. Hidden windows
 * still have to stay current between them: the tray menu is built from one.
 */

export const SHARED_PAGE_READS_CHANNEL =
  "traycer-gui-app:task-list-page-reads:v1";
const LOCK_PREFIX = "traycer-gui-app:task-list-page-read:";
const SHARED_READ_MAX_AGE_MS = 5_000;
/** A paused read must not keep the other windows from theirs. */
const TURN_MAX_MS = 5_000;
/** The turn and the page it follows travel apart; the page can be later. */
const PAGE_AFTER_TURN_MAX_MS = 250;
const MAX_REMEMBERED_READS = 4;
/** Whole milliseconds, and the small corrections a clock gets all the time. */
const CLOCK_JITTER_MS = 5;

export interface SharedLocalContribution extends SettledHistoryContribution {
  readonly peerId: string;
}

interface SharedPageRead {
  readonly identity: string;
  /** When the read began, on this computer's clock. */
  readonly beganAt: number;
  readonly page: ListTasksResponse;
  /** Under the pool key, the computer's local-history snapshot from that read. */
  readonly localContribution?: SharedLocalContribution;
}

interface RememberedPageRead extends SharedPageRead {
  /** {@link clockLead} when this window heard of it. */
  readonly clockLead: number;
}

interface PageReadOutcome {
  readonly status: string;
}

export interface ActivityPageRead {
  readonly queryClient: QueryClient;
  readonly queryKey: QueryKey;
  /** `cloudEpicTasksPageIdentity`, the same in every window. */
  readonly identity: string;
  /** An answer whose read began earlier cannot hold what this one is for. */
  readonly notBefore: number;
  /** Whether replacing the first page alone is safe in this window now. */
  readonly mayTakeShared: () => boolean;
  /** Whether this observer still targets the same signed-in host/user/identity. */
  readonly isTargetCurrent?: () => boolean;
  /** Under the pool key, the computer whose local contribution must travel with the page. */
  readonly expectedLocalPeerId?: () => string | null;
  /** Reads the settled local contribution recorded by this window's own fetch. */
  readonly readLocalContribution?: () => SharedLocalContribution | null;
  /**
   * Records the shared local contribution before adopting the shared pool page.
   * False when it was not recorded; the page then stays out too.
   */
  readonly applyLocalContribution?: (local: SharedLocalContribution) => boolean;
  /** This window's own read, or `undefined` where it may not be sent. */
  readonly read: () => Promise<PageReadOutcome | undefined>;
}

const recentReads = new Map<string, RememberedPageRead>();
/** Pages taken from another window, to be read here once the window shows. */
const takenIdentities = new Set<string>();
/** Active activity reads per identity, so show-on-wake does not double-dispatch. */
const activeActivityReads = new Map<string, number>();
const arrivals = new Set<() => void>();
let channel: BroadcastChannel | null = null;

/** Hears the other windows' reads from now on. */
export function listenForSharedPageReads(): void {
  if (channel !== null || typeof BroadcastChannel === "undefined") return;
  channel = new BroadcastChannel(SHARED_PAGE_READS_CHANNEL);
  channel.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (!isSharedPageRead(event.data)) return;
    remember(event.data);
    for (const arrived of [...arrivals]) arrived();
  });
}

/** Test-only: close the channel and forget every read, as in a new window. */
export function __resetSharedPageReadsForTests(): void {
  channel?.close();
  channel = null;
  recentReads.clear();
  takenIdentities.clear();
}

/** Answers once, in a window that can be seen, for a page it took hidden. */
export function claimPageReadOnShow(identity: string): boolean {
  if (!isDocumentVisible() || (activeActivityReads.get(identity) ?? 0) > 0) {
    return false;
  }
  return takenIdentities.delete(identity);
}

export function readPageForActivity(
  input: ActivityPageRead,
): Promise<PageReadOutcome | undefined> {
  listenForSharedPageReads();
  return trackActiveRead(input.identity, () => {
    if (isDocumentVisible()) {
      const reading = readAndShare(input);
      holdTurnDuring(input.identity, reading);
      return reading;
    }
    return inTurn(input.identity, async (followsAnother) => {
      if (followsAnother && mayTakeNow(input) && takeable(input) === null) {
        await nextArrival();
      }
      const query = input.queryClient
        .getQueryCache()
        .find({ queryKey: input.queryKey, exact: true });
      // With a cursor in flight, mayTakeShared requires this window to
      // read and reconcile its own page instead of taking the shared one.
      const recent = takeable(input);
      if (recent === null) return readAndShare(input);
      if (query && deferHeldFirstPage(input.identity, query)) return undefined;
      const local = recent.localContribution;
      // Also with the clock set back while the app runs: this window's own
      // answer then looks newer until the clock has caught up.
      if (
        local !== undefined &&
        input.applyLocalContribution?.(local) === false
      )
        return readAndShare(input);
      if (query && deferHeldFirstPage(input.identity, query)) return undefined;
      takenIdentities.add(input.identity);
      // Dated by its read, so a change made here since then is never undone by
      // an answer that began before it.
      input.queryClient.setQueryData<ListTasksResponse>(
        input.queryKey,
        recent.page,
        { updatedAt: recent.beganAt },
      );
      if (query) completeFirstPageRefresh(query);
      return { status: "success" };
    });
  });
}

async function trackActiveRead<Result>(
  identity: string,
  run: () => Promise<Result>,
): Promise<Result> {
  activeActivityReads.set(
    identity,
    (activeActivityReads.get(identity) ?? 0) + 1,
  );
  try {
    return await run();
  } finally {
    const remaining = (activeActivityReads.get(identity) ?? 1) - 1;
    if (remaining <= 0) activeActivityReads.delete(identity);
    else activeActivityReads.set(identity, remaining);
  }
}

function isTargetCurrent(input: ActivityPageRead): boolean {
  return input.isTargetCurrent === undefined || input.isTargetCurrent();
}

function mayTakeNow(input: ActivityPageRead): boolean {
  const held = input.queryClient.getQueryState(input.queryKey);
  return (
    !isDocumentVisible() &&
    isTargetCurrent(input) &&
    held?.status === "success" &&
    held.fetchStatus === "idle" &&
    !held.isInvalidated &&
    input.mayTakeShared()
  );
}

function takeable(input: ActivityPageRead): SharedPageRead | null {
  if (!mayTakeNow(input)) return null;
  const recent = recentReads.get(input.identity);
  if (recent === undefined) return null;
  const held = input.queryClient.getQueryState(input.queryKey);
  if (held === undefined) return null;
  const localPeerId = input.expectedLocalPeerId?.() ?? null;
  if (
    localPeerId !== null &&
    recent.localContribution?.peerId !== localPeerId
  ) {
    return null;
  }
  const mayTake =
    recent.beganAt > held.dataUpdatedAt &&
    recent.beganAt >= input.notBefore &&
    isRecent(recent.beganAt, recent.clockLead);
  return mayTake ? recent : null;
}

/** Until a page arrives, this window is shown, or none is coming. */
function nextArrival(): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      arrivals.delete(done);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(done, PAGE_AFTER_TURN_MAX_MS);
    const unsubscribe = subscribeDocumentVisibility(done);
    arrivals.add(done);
  });
}

/** A receiving window has no record of which counts were carried. */
function shareablePage(input: ActivityPageRead): ListTasksResponse | undefined {
  const query = input.queryClient.getQueryCache().find<ListTasksResponse>({
    queryKey: input.queryKey,
    exact: true,
  });
  const page = query?.state.data;
  if (!query || !page || !isSettledPage(page) || hasCarriedFacets(query))
    return undefined;
  return page;
}

async function readAndShare(
  input: ActivityPageRead,
): Promise<PageReadOutcome | undefined> {
  if (!isTargetCurrent(input)) return undefined;
  const leadAtStart = clockLead();
  const beganAt = Date.now();
  const outcome = await input.read();
  if (outcome?.status !== "success") return outcome;
  takenIdentities.delete(input.identity);
  if (!isTargetCurrent(input) || !isRecent(beganAt, leadAtStart)) {
    return outcome;
  }
  const page = shareablePage(input);
  if (!page) return outcome;
  const localPeerId = input.expectedLocalPeerId?.() ?? null;
  let read: SharedPageRead;
  if (localPeerId === null) {
    read = { identity: input.identity, beganAt, page };
  } else {
    const localContribution = input.readLocalContribution?.() ?? null;
    if (
      localContribution === null ||
      localContribution.peerId !== localPeerId
    ) {
      return outcome;
    }
    read = { identity: input.identity, beganAt, page, localContribution };
  }
  remember(read);
  channel?.postMessage(read);
  return outcome;
}

/** How far the clock is ahead of one that is never set back. */
function clockLead(): number {
  return Date.now() - performance.now();
}

/**
 * `lead` is the {@link clockLead} from when `beganAt` was made or heard of. If
 * it has shrunk, the clock was set back since, and `beganAt` can look newer
 * than a date made after that.
 */
function isRecent(beganAt: number, lead: number): boolean {
  return (
    clockLead() >= lead - CLOCK_JITTER_MS &&
    Math.abs(Date.now() - beganAt) <= SHARED_READ_MAX_AGE_MS
  );
}

/** A page still waiting for its cloud half has that follow-up in one window. */
function isSettledPage(page: ListTasksResponse): boolean {
  const cloudPage = page.completeness?.cloudPage;
  return cloudPage !== "pending" && cloudPage !== "unavailable";
}

/** `run` is told whether another window's turn came just before. */
async function inTurn<Result>(
  identity: string,
  run: (followsAnother: boolean) => Promise<Result>,
): Promise<Result> {
  const locks = webLocks();
  if (locks === null) return run(false);
  const name = `${LOCK_PREFIX}${identity}`;
  const started: { result: Promise<Result> | null } = { result: null };
  const start = (followsAnother: boolean): Promise<void> => {
    started.result = run(followsAnother);
    return settledOrTurnOver(started.result);
  };
  const waiting = new AbortController();
  const stopWaiting = (): void => waiting.abort();
  const timer = setTimeout(stopWaiting, TURN_MAX_MS);
  const unsubscribe = subscribeDocumentVisibility(stopWaiting);
  try {
    await locks.request(name, { ifAvailable: true }, (lock) =>
      lock === null ? undefined : start(false),
    );
    if (started.result === null) {
      await locks.request(name, { signal: waiting.signal }, () => start(true));
    }
  } catch {
    // Shown, or waited long enough: read without a turn.
  } finally {
    clearTimeout(timer);
    unsubscribe();
  }
  return started.result ?? run(false);
}

/** Lets hidden windows wait for a read that itself never waits for them. */
function holdTurnDuring(identity: string, reading: Promise<unknown>): void {
  void webLocks()
    ?.request(`${LOCK_PREFIX}${identity}`, { ifAvailable: true }, (lock) =>
      lock === null ? undefined : settledOrTurnOver(reading),
    )
    .catch(() => undefined);
}

function settledOrTurnOver(reading: Promise<unknown>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, TURN_MAX_MS);
    const settle = (): void => {
      clearTimeout(timer);
      resolve();
    };
    reading.then(settle, settle);
  });
}

function webLocks(): LockManager | null {
  const browser: { readonly locks?: LockManager } = navigator;
  return browser.locks ?? null;
}

function remember(read: SharedPageRead): void {
  const held = recentReads.get(read.identity);
  if (held !== undefined && held.beganAt > read.beganAt) return;
  recentReads.delete(read.identity);
  recentReads.set(read.identity, { ...read, clockLead: clockLead() });
  if (recentReads.size <= MAX_REMEMBERED_READS) return;
  const oldest = recentReads.keys().next().value;
  if (oldest !== undefined) recentReads.delete(oldest);
}

function isHistoryHostContribution(
  value: unknown,
): value is HistoryHostContribution {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return false;
  }
  if (value.kind === "absent") return true;
  if (value.kind !== "contributed" || !("read" in value)) return false;
  const read = value.read;
  return (
    typeof read === "object" &&
    read !== null &&
    "complete" in read &&
    read.complete === true &&
    "localHomeRows" in read &&
    Array.isArray(read.localHomeRows) &&
    "preservedRows" in read &&
    Array.isArray(read.preservedRows) &&
    "tombstonedEpicIds" in read &&
    Array.isArray(read.tombstonedEpicIds)
  );
}

function isSharedLocalContribution(
  value: unknown,
): value is SharedLocalContribution {
  return (
    typeof value === "object" &&
    value !== null &&
    "peerId" in value &&
    typeof value.peerId === "string" &&
    "readStartedAt" in value &&
    typeof value.readStartedAt === "number" &&
    "contribution" in value &&
    isHistoryHostContribution(value.contribution)
  );
}

function isSharedPageRead(value: unknown): value is SharedPageRead {
  if (
    typeof value !== "object" ||
    value === null ||
    !("identity" in value) ||
    typeof value.identity !== "string" ||
    !("beganAt" in value) ||
    typeof value.beganAt !== "number" ||
    !("page" in value) ||
    !isListTasksResponse(value.page)
  ) {
    return false;
  }
  if (
    "localContribution" in value &&
    value.localContribution !== undefined &&
    !isSharedLocalContribution(value.localContribution)
  ) {
    return false;
  }
  return true;
}
