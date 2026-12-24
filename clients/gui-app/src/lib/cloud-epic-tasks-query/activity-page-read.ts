import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { isListTasksResponse } from "@/lib/cloud-epic-tasks-query/query";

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

const CHANNEL_NAME = "traycer-gui-app:task-list-page-reads:v1";
const LOCK_PREFIX = "traycer-gui-app:task-list-page-read:";
const SHARED_READ_MAX_AGE_MS = 5_000;
/** A paused read must not keep the other windows from theirs. */
const TURN_MAX_MS = 5_000;
/** The turn and the page it follows travel apart; the page can be later. */
const PAGE_AFTER_TURN_MAX_MS = 250;
const MAX_REMEMBERED_READS = 4;

interface SharedPageRead {
  readonly identity: string;
  /** When the read began, on this computer's clock. */
  readonly beganAt: number;
  readonly page: ListTasksResponse;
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
  /** This window's own read, or `undefined` where it may not be sent. */
  readonly read: () => Promise<PageReadOutcome | undefined>;
}

const recentReads = new Map<string, SharedPageRead>();
/** Pages taken from another window, to be read here once the window shows. */
const takenIdentities = new Set<string>();
const arrivals = new Set<() => void>();
let channel: BroadcastChannel | null = null;

/** Hears the other windows' reads from now on. */
export function listenForSharedPageReads(): void {
  if (channel !== null || typeof BroadcastChannel === "undefined") return;
  channel = new BroadcastChannel(CHANNEL_NAME);
  channel.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (!isSharedPageRead(event.data)) return;
    remember(event.data);
    for (const arrived of [...arrivals]) arrived();
  });
}

/** Answers once, in a window that can be seen, for a page it took hidden. */
export function claimPageReadOnShow(identity: string): boolean {
  return isDocumentVisible() && takenIdentities.delete(identity);
}

export function readPageForActivity(
  input: ActivityPageRead,
): Promise<PageReadOutcome | undefined> {
  listenForSharedPageReads();
  if (isDocumentVisible()) {
    const reading = readAndShare(input);
    holdTurnDuring(input.identity, reading);
    return reading;
  }
  return inTurn(input.identity, async (followsAnother) => {
    if (followsAnother && takeable(input) === null) await nextArrival();
    const recent = takeable(input);
    if (recent === null) return readAndShare(input);
    takenIdentities.add(input.identity);
    // Dated by its read, so a change made here since then is never undone by
    // an answer that began before it.
    input.queryClient.setQueryData<ListTasksResponse>(
      input.queryKey,
      recent.page,
      { updatedAt: recent.beganAt },
    );
    return { status: "success" };
  });
}

function takeable(input: ActivityPageRead): SharedPageRead | null {
  const recent = recentReads.get(input.identity);
  if (recent === undefined) return null;
  const held = input.queryClient.getQueryState(input.queryKey);
  const mayTake =
    !isDocumentVisible() &&
    held?.status === "success" &&
    held.fetchStatus === "idle" &&
    !held.isInvalidated &&
    recent.beganAt > held.dataUpdatedAt &&
    recent.beganAt >= input.notBefore &&
    Math.abs(Date.now() - recent.beganAt) <= SHARED_READ_MAX_AGE_MS &&
    input.mayTakeShared();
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

async function readAndShare(
  input: ActivityPageRead,
): Promise<PageReadOutcome | undefined> {
  const beganAt = Date.now();
  takenIdentities.delete(input.identity);
  const outcome = await input.read();
  if (outcome?.status !== "success") return outcome;
  const page = input.queryClient.getQueryData<ListTasksResponse>(
    input.queryKey,
  );
  if (page !== undefined && isSettledPage(page)) {
    const read: SharedPageRead = { identity: input.identity, beganAt, page };
    remember(read);
    channel?.postMessage(read);
  }
  return outcome;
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
  recentReads.set(read.identity, read);
  if (recentReads.size <= MAX_REMEMBERED_READS) return;
  const oldest = recentReads.keys().next().value;
  if (oldest !== undefined) recentReads.delete(oldest);
}

function isSharedPageRead(value: unknown): value is SharedPageRead {
  return (
    typeof value === "object" &&
    value !== null &&
    "identity" in value &&
    typeof value.identity === "string" &&
    "beganAt" in value &&
    typeof value.beganAt === "number" &&
    "page" in value &&
    isListTasksResponse(value.page)
  );
}
