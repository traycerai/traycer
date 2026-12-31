import {
  parseWebSessionRecord,
  WEB_SESSION_KEY,
  type SlotTooNewError,
  type WebSessionRecord,
} from "./record";
import { removeWebAppHint } from "./web-app-hint";

/** An older dashboard build takes the same name, so the two wait for each other. */
const WEB_SESSION_LOCK = "traycer-web-refresh";
const RELOADED_FOR_KEY = "traycer-web-session-reloaded-for";

/**
 * How long a writer keeps the lock after its write while another waits for it.
 * A browser carries a tab's storage writes to the other tabs on another road
 * than its Web Locks, so the next holder could be granted the lock before it has
 * the write, and would then empty or spend what was just replaced. Measured in
 * Chromium: reads trailed by up to 11 ms with every core busy.
 * ponytail: a margin, not a proof, and nothing covers a tab that asks just after
 * the release; fence the slot in IndexedDB if either is hit.
 */
const WRITE_ARRIVES_MS = 50;

/** Give a queued tab time to see the storage change before taking the lock. */
export async function waitForStorageWrite(
  locks: LockManager,
  lockName: string,
): Promise<void> {
  const { pending = [] } = await locks.query();
  if (pending.some(({ name }) => name === lockName)) {
    await new Promise((settle) => setTimeout(settle, WRITE_ARRIVES_MS));
  }
}

const ownWriteListeners = new Set<() => void>();

const PERSON_CHANNEL = "traycer-web-session-person";
let personChannel: BroadcastChannel | null = null;

/**
 * Chrome and Firefox throw away a page they kept for the Back button once a
 * message reaches a channel it holds, so it loads afresh instead of showing its
 * last picture. A page holds this one from its start, and the write that signs
 * a person out, or changes who is signed in, sends on it. A renewal does not:
 * every other tab would lose its Back page each time. Safari keeps the page, so
 * pages still check for themselves when they come back.
 */
export function openPersonChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  if (personChannel === null) {
    personChannel = new BroadcastChannel(PERSON_CHANNEL);
    // Nothing to do on arrival: being sent to is what matters.
    personChannel.addEventListener("message", () => undefined);
  }
  return personChannel;
}

/**
 * What the slot holds now. An empty slot and a broken value both read as signed
 * out. Throws `SlotTooNewError` for a newer build's record. Never cache it:
 * another tab can change it.
 */
export function readWebSessionRecord(): WebSessionRecord {
  const raw = localStorage.getItem(WEB_SESSION_KEY);
  const record = raw === null ? null : parseWebSessionRecord(raw);
  return record ?? { v: 1, session: null };
}

/**
 * Runs `action` as the only writer across every tab. Only it can publish, and
 * it starts from what the slot holds once the lock is granted. Rejects, with
 * nothing written, for a newer build's record and in a browser with no Web
 * Locks.
 */
export async function withWebSessionRecord<T>(
  action: (
    record: WebSessionRecord,
    publish: (record: WebSessionRecord) => void,
  ) => Promise<T>,
): Promise<T> {
  const { locks }: { readonly locks?: LockManager } = navigator;
  if (locks === undefined) {
    throw new Error("This browser cannot safely refresh the session.");
  }
  let wrote = false;
  try {
    return await locks.request(WEB_SESSION_LOCK, async () => {
      try {
        return await action(readWebSessionRecord(), (record) => {
          const before = readWebSessionRecord().session?.user.id ?? null;
          localStorage.setItem(WEB_SESSION_KEY, JSON.stringify(record));
          wrote = true;
          if (record.session === null) removeWebAppHint();
          if ((record.session?.user.id ?? null) !== before) {
            openPersonChannel()?.postMessage(null);
          }
        });
      } finally {
        if (wrote) await waitForStorageWrite(locks, WEB_SESSION_LOCK);
      }
    });
  } finally {
    // The `storage` event does not fire in the tab that wrote. On a microtask,
    // so the writer's own apply path is not run from inside its write.
    if (wrote) {
      queueMicrotask(() => {
        for (const listener of ownWriteListeners) listener();
      });
    }
  }
}

/**
 * Hears every change to the slot, from this tab or another. A hint that can
 * arrive late: re-read the slot, and never judge an answer's validity by it.
 */
export function subscribeWebSession(listener: () => void): () => void {
  const onStorage = (event: StorageEvent): void => {
    // A `null` key is a `localStorage.clear()`.
    if (event.key === null || event.key === WEB_SESSION_KEY) listener();
  };
  // A page the browser kept for its Back button heard nothing while it was away.
  const onPageShow = (event: PageTransitionEvent): void => {
    if (event.persisted) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener("pageshow", onPageShow);
  ownWriteListeners.add(listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pageshow", onPageShow);
    ownWriteListeners.delete(listener);
  };
}

/**
 * Reloads the page to pick up the build that wrote the newer record, once per
 * record version in this tab. `false` when that reload already happened, or
 * when the tab cannot remember it: a second one could loop.
 */
export function reloadForNewerSlot(error: SlotTooNewError): boolean {
  const version = String(error.version);
  try {
    if (sessionStorage.getItem(RELOADED_FOR_KEY) === version) return false;
    sessionStorage.setItem(RELOADED_FOR_KEY, version);
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}
