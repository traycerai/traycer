import { generateBrowserTabId } from "@/lib/browser-tab-identity";

/**
 * Which page typed the text of a chat's box on the website. Every load of the
 * page is an author of its own: a tab id is copied into a duplicated tab and
 * outlives a reload, so it cannot say who still holds a text. The name is kept
 * in memory only, and the page holds a Web Lock of that name from its first
 * edit until it ends. The browser itself then tells other tabs whether the
 * author is still there, however late it shows them the storage.
 *
 * Two kinds of lock, in this order: a page may ask for an author's lock without
 * waiting while it has a draft's turn to send. It never WAITS for an author's
 * lock then, and never asks for a turn while it runs under an author's lock.
 */
let page = generateBrowserTabId();
let release: (() => void) | null = null;
/** `failed`: the browser refused the lock, or gave no answer in time. */
let holding: "asked" | "held" | "failed" = "failed";
let answered: Promise<void> = Promise.resolve();

/** As long as a send waits for a connection. Nobody else asks for these. */
const ANSWER_WAIT_MS = 10_000;
/** As long as the question and the save of the tab before can take. */
const TURN_WAIT_MS = 80_000;

const authorLock = (author: string): string => `traycer-draft-author:${author}`;

function webLocks(): LockManager | null {
  const browser: { readonly locks?: LockManager } = navigator;
  return browser.locks ?? null;
}

/** A request that throws at once is refused like any other. */
async function request<T>(
  locks: LockManager,
  name: string,
  options: LockOptions,
  run: (lock: Lock | null) => T | Promise<T>,
): Promise<T> {
  return locks.request(name, options, run);
}

function hold(): void {
  release = () => undefined;
  const locks = webLocks();
  if (locks === null) return;
  const author = page;
  holding = "asked";
  answered = new Promise((resolve) => {
    const answer = (next: "held" | "failed"): void => {
      clearTimeout(timer);
      if (author === page) holding = next;
      resolve();
    };
    const timer = setTimeout(() => {
      answer("failed");
    }, ANSWER_WAIT_MS);
    const ended = new Promise<void>((end) => {
      release = end;
    });
    request(locks, authorLock(author), {}, () => {
      answer("held");
      return ended;
    }).catch(() => {
      answer("failed");
    });
  });
}

/** This page's name, which an edit made now carries. */
export function authorOfEditHere(): string {
  if (release === null) hold();
  return page;
}

export function thisPage(): string {
  return page;
}

/**
 * Safari lets go of a page's locks when it puts the page aside, and can bring
 * the page back. What it typed before is then a gone author's, as others see it.
 */
export function renewAuthor(): void {
  if (release === null) return;
  release();
  page = generateBrowserTabId();
  hold();
}

/**
 * Whether this page may send its own text: other tabs can still see that it is
 * there, or the browser gives it no lock at all. A page whose lock was taken
 * while it slept gets a new name.
 */
export async function seenAsAuthor(): Promise<boolean> {
  await answered;
  return stillSeenAsAuthor();
}

/** {@link seenAsAuthor} for a page that has a draft's turn: it waits for no lock. */
export async function stillSeenAsAuthor(): Promise<boolean> {
  const locks = webLocks();
  if (locks === null || holding === "failed") return true;
  if (holding === "asked") return false;
  const author = page;
  const lost = (await isFree(locks, author)) === true;
  if (lost && author === page) renewAuthor();
  return !lost && author === page;
}

/** `null` when the browser does not say. */
function isFree(locks: LockManager, author: string): Promise<boolean | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(null);
    }, ANSWER_WAIT_MS);
    const answer = (free: boolean | null): void => {
      clearTimeout(timer);
      resolve(free);
    };
    request(
      locks,
      authorLock(author),
      { ifAvailable: true },
      (lock) => lock !== null,
    ).then(answer, () => {
      answer(null);
    });
  });
}

const awaited = new Map<string, () => void>();

/**
 * Whether the page that typed draft `draftId` has ended. When it has not,
 * `gone` is called once it has. When the browser cannot tell, it counts as
 * there. A text that names no author has none to wait for.
 */
export async function authorIsGone(
  author: string | undefined,
  draftId: string,
  gone: () => void,
): Promise<boolean> {
  const locks = webLocks();
  if (locks === null) return false;
  if (author === undefined || (await isFree(locks, author)) === true)
    return true;
  const waiting = JSON.stringify([author, draftId]);
  const queued = awaited.has(waiting);
  awaited.set(waiting, gone);
  if (queued) return false;
  request(locks, authorLock(author), {}, () => undefined).then(
    () => {
      const tell = awaited.get(waiting);
      awaited.delete(waiting);
      tell?.();
    },
    () => {
      awaited.delete(waiting);
    },
  );
  return false;
}

/**
 * Runs `run`, which asks the computer for draft `draftId` and saves it there,
 * while no other tab of this browser does. Its requests have time limits of
 * their own, so a tab that waits gets its turn. Answers "no turn", with `run`
 * never called, when the browser gives none.
 */
export function inSendTurn<T>(
  draftId: string,
  run: () => Promise<T>,
): Promise<T | "no turn"> {
  const locks = webLocks();
  if (locks === null) return Promise.resolve("no turn");
  return new Promise((resolve, reject) => {
    let waiting = true;
    const stopWaiting = (): boolean => {
      const waited = waiting;
      waiting = false;
      clearTimeout(timer);
      return waited;
    };
    const giveUp = (): void => {
      if (stopWaiting()) resolve("no turn");
    };
    const timer = setTimeout(giveUp, TURN_WAIT_MS);
    request(locks, `traycer-draft-send:${draftId}`, {}, async () => {
      if (stopWaiting()) await run().then(resolve, reject);
    }).catch(giveUp);
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) renewAuthor();
  });
  document.addEventListener("resume", renewAuthor);
}
