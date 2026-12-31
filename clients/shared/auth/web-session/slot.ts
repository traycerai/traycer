import { readAccessTokenFamilyId } from "../jwt-exp";
import { readSlotOwner, writeSlotOwner, type SlotOwner } from "./browser-key";
import {
  parseWebSessionRecord,
  WEB_SESSION_KEY,
  type SlotTooNewError,
  type WebSession,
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
 * the release. For the slot that leaves a renewal right after another tab's
 * renewal; one sign-in after another does not rest on it (`isBehind`). Note the
 * pair in the slot's owner too if that is hit.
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

const ENDED_FAMILY_PREFIX = "traycer-web-ended-family:";
const ENDED_FAMILIES_KEPT = 8;
/** How long a tab waits to see the sign-in that its storage does not show yet. */
const CATCH_UP_MS = 1_000;

/** A renewal under way in this tab hears of a sign-out made in this tab. */
const familyEndListeners = new Set<() => void>();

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

function storedRecord(): WebSessionRecord {
  const raw = localStorage.getItem(WEB_SESSION_KEY);
  const record = raw === null ? null : parseWebSessionRecord(raw);
  return record ?? { v: 1, session: null };
}

/**
 * What the slot holds now. An empty slot, a broken value and a session the
 * person signed out of all read as signed out. Throws `SlotTooNewError` for a
 * newer build's record. Never cache it: another tab can change it.
 */
export function readWebSessionRecord(): WebSessionRecord {
  const record = storedRecord();
  return isEndedByPerson(record.session) ? { v: 1, session: null } : record;
}

/** Whether the person signed out of the family of this session. */
export function isEndedByPerson(session: WebSession | null): boolean {
  if (session === null) return false;
  const familyId = readAccessTokenFamilyId(session.token);
  return (
    familyId !== null &&
    localStorage.getItem(ENDED_FAMILY_PREFIX + familyId) !== null
  );
}

/**
 * Ends the session family of `token` in every tab, before any lock: only for a
 * sign-out the person asked for. `false` when the token names no family, or the
 * browser refuses the note because its storage is full: the caller empties the
 * slot in any case.
 *
 * Each family has a key of its own, which no tab writes back or removes in
 * passing. So a tab that still sees the old slot, or whose renewal is answered
 * late, can store the old session again but cannot make it count. A new sign-in
 * is a new family. The value only orders the notes, to drop the oldest.
 */
export function endWebSessionFamily(token: string): boolean {
  const familyId = readAccessTokenFamilyId(token);
  if (familyId === null) return false;
  const ended = ENDED_FAMILY_PREFIX + familyId;
  const others = Array.from({ length: localStorage.length }, (_, i) =>
    localStorage.key(i),
  )
    .filter((key) => key !== null)
    .filter((key) => key.startsWith(ENDED_FAMILY_PREFIX) && key !== ended)
    .sort((a, b) => noteNumber(b) - noteNumber(a));
  const newest = others.length === 0 ? 0 : noteNumber(others[0]);
  for (const key of others.slice(ENDED_FAMILIES_KEPT - 1)) {
    localStorage.removeItem(key);
  }
  try {
    localStorage.setItem(ended, String(newest + 1));
  } catch {
    return false;
  }
  for (const listener of familyEndListeners) listener();
  return true;
}

function noteNumber(key: string): number {
  const number = Number(localStorage.getItem(key));
  return Number.isFinite(number) ? number : 0;
}

/** Hears a family being ended, in this tab or another. Ask `isEndedByPerson`. */
export function subscribeFamilyEnd(listener: () => void): () => void {
  const stop = subscribeWebSession(listener);
  familyEndListeners.add(listener);
  return () => {
    stop();
    familyEndListeners.delete(listener);
  };
}

/**
 * Takes the tokens of a sign-in the person ended out of the slot, where a tab
 * that closed or lagged can have left them. Any tab that sees one does it.
 */
export async function emptyEndedSlot(): Promise<void> {
  if (!isEndedByPerson(storedRecord().session)) return;
  await withWebSessionRecord(() => Promise.resolve());
}

/** `""` for a session whose token names no family. */
function familyOf(session: WebSession | null): string | null {
  return session === null
    ? null
    : (readAccessTokenFamilyId(session.token) ?? "");
}

/**
 * Whether this tab's storage does not show the slot as its last writer left it.
 * A session stored after the note is a build's that keeps no note.
 */
function isBehind(owner: SlotOwner | null): boolean {
  if (owner === null) return false;
  const { session } = storedRecord();
  return (
    familyOf(session) !== owner.family &&
    !(session !== null && Date.parse(session.savedAt) > owner.at)
  );
}

/** Whether the slot belongs to a sign-in that a tab which is behind must keep. */
function isLive(owner: SlotOwner | null): boolean {
  return (
    owner !== null &&
    owner.family !== null &&
    localStorage.getItem(ENDED_FAMILY_PREFIX + owner.family) === null
  );
}

/**
 * Runs `action` as the only writer across every tab. Only it can publish, and
 * it starts from what the slot holds once the lock is granted. The lock does not
 * bring this tab the other tabs' writes, so the slot's owner says whether it
 * sees them all. While it does not, `action` gets a signed-out record, so it has
 * nothing old to act on; `isReplaced` says that another sign-in is stored.
 *
 * The holder also takes an ended session out of the slot, unless the slot
 * belongs to a live sign-in it does not see. Rejects, with nothing written, for
 * a newer build's record and in a browser with no Web Locks.
 */
export async function withWebSessionRecord<T>(
  action: (
    record: WebSessionRecord,
    publish: (record: WebSessionRecord) => void,
    isReplaced: boolean,
  ) => Promise<T>,
): Promise<T> {
  const { locks }: { readonly locks?: LockManager } = navigator;
  if (locks === undefined) {
    throw new Error("This browser cannot safely refresh the session.");
  }
  let wrote = false;
  try {
    return await locks.request(WEB_SESSION_LOCK, async () => {
      const owner = await readSlotOwner();
      const deadline = Date.now() + CATCH_UP_MS;
      while (isBehind(owner) && isLive(owner) && Date.now() < deadline) {
        await new Promise((settle) => setTimeout(settle, 10));
      }
      const behind = isBehind(owner);
      const isReplaced = behind && isLive(owner);
      let family = owner?.family;
      try {
        const publish = (record: WebSessionRecord): void => {
          const before = storedRecord().session?.user.id ?? null;
          localStorage.setItem(WEB_SESSION_KEY, JSON.stringify(record));
          wrote = true;
          family = familyOf(record.session);
          if (record.session === null) removeWebAppHint();
          if ((record.session?.user.id ?? null) !== before) {
            openPersonChannel()?.postMessage(null);
          }
        };
        const result = await action(
          behind ? { v: 1, session: null } : readWebSessionRecord(),
          publish,
          isReplaced,
        );
        const left = storedRecord().session;
        const isLeftover = isEndedByPerson(left) || (behind && !wrote);
        if (left !== null && isLeftover && !isReplaced) {
          publish({ v: 1, session: null });
        }
        return result;
      } finally {
        if (family !== undefined && family !== owner?.family) {
          await writeSlotOwner({ family, at: Date.now() });
        }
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
    if (
      event.key === null ||
      event.key === WEB_SESSION_KEY ||
      event.key.startsWith(ENDED_FAMILY_PREFIX)
    ) {
      listener();
    }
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
