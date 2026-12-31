import { readAccessTokenFamilyId } from "../jwt-exp";
import { isRecord } from "../refresh-request";
import { readSlotNote, writeSlotNote, type SlotNote } from "./browser-key";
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

const ENDED_FAMILY_PREFIX = "traycer-web-ended-family:";
const ENDED_FAMILIES_KEPT = 8;
/**
 * How long a tab waits to see the last write that its storage does not show yet.
 * Measured in Chromium: reads trailed by up to 11 ms with every core busy.
 */
const CATCH_UP_MS = 1_000;

/** A renewal under way in this tab hears of a sign-out made in this tab. */
const familyEndListeners = new Set<() => void>();

let emptying: Promise<void> | null = null;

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
 * that closed or lagged can have left them, or a browser that crashed right after
 * the sign-out can have brought them back. Any tab that sees one does it.
 */
export async function emptyEndedSlot(): Promise<void> {
  const record = storedRecord();
  if (record.session === null) return;
  if (!isEndedByPerson(record.session)) {
    const note = await readSlotNote();
    const seq = seqOf(record);
    const isLost = note?.family === null && seq !== null && seq < note.seq;
    if (!isLost) return;
  }
  emptying ??= withWebSessionRecord(() => Promise.resolve()).finally(() => {
    emptying = null;
  });
  await emptying;
}

function store(record: WebSessionRecord, seq: number | null): void {
  localStorage.setItem(
    WEB_SESSION_KEY,
    // `undefined` leaves the field out, also one copied from the old record.
    JSON.stringify({ ...record, seq: seq ?? undefined }),
  );
}

/** `""` for a session whose token names no family. */
function familyOf(session: WebSession | null): string | null {
  return session === null
    ? null
    : (readAccessTokenFamilyId(session.token) ?? "");
}

/** The number of the write that stored `record`. `null`: its build has none. */
function seqOf(record: unknown): number | null {
  const seq = isRecord(record) ? record.seq : null;
  return typeof seq === "number" && Number.isSafeInteger(seq) ? seq : null;
}

/**
 * Whether this tab's storage shows the slot as its last writer left it, once it
 * has had time to. Two kinds of record that stay behind are taken as they are,
 * or a person could not renew them:
 *
 * - one with no number, which a build without numbers wrote;
 * - an older pair of the sign-in noted, which a browser that crashed right after
 *   a renewal can come back with.
 */
async function seesLastWrite(
  note: SlotNote | null | undefined,
): Promise<boolean> {
  if (note === null || note === undefined) return true;
  const since = performance.now();
  for (;;) {
    const record = storedRecord();
    const seq = seqOf(record);
    const isNoted = familyOf(record.session) === note.family;
    if (seq !== null && (seq > note.seq || (seq === note.seq && isNoted))) {
      return true;
    }
    if (record.session === null) return false;
    if (performance.now() - since >= CATCH_UP_MS) {
      return seq === null || isNoted;
    }
    await new Promise((settle) => setTimeout(settle, 10));
  }
}

/**
 * Runs `action` as the only writer across every tab. Only it can publish, and
 * it starts from what the slot holds once the lock is granted. The lock does not
 * bring this tab the other tabs' writes, so every write has a number, noted
 * before the lock is released, which says whether this tab sees the last one.
 * While it does not, `action` gets a signed-out record, so it has nothing old to
 * act on; `isReplaced` says that another sign-in is stored.
 *
 * The holder also takes an ended session out of the slot, unless another sign-in
 * is stored. Rejects, with nothing written, for a newer build's record and in a
 * browser with no Web Locks.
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
      const note = await readSlotNote();
      const isCurrent = await seesLastWrite(note);
      const isReplaced = !isCurrent && (note?.family ?? null) !== null;
      // With no answer from the database the write goes without a number.
      let seq =
        note === undefined
          ? null
          : Math.max(note?.seq ?? 0, seqOf(storedRecord()) ?? 0);
      let family: string | null = null;
      try {
        const publish = (record: WebSessionRecord): void => {
          const before = storedRecord().session?.user.id ?? null;
          const next = seq === null ? null : seq + 1;
          store(record, next);
          seq = next;
          wrote = true;
          family = familyOf(record.session);
          if (record.session === null) removeWebAppHint();
          if (!isCurrent || (record.session?.user.id ?? null) !== before) {
            openPersonChannel()?.postMessage(null);
          }
        };
        const result = await action(
          isCurrent ? readWebSessionRecord() : { v: 1, session: null },
          publish,
          isReplaced,
        );
        const left = storedRecord().session;
        const isLeftover = isEndedByPerson(left) || (!isCurrent && !wrote);
        if (left !== null && isLeftover && !isReplaced) {
          publish({ v: 1, session: null });
        }
        return result;
      } finally {
        if (wrote && seq !== null) {
          // A number that is not noted could be given out twice.
          const isNoted = await writeSlotNote({ seq, family });
          if (!isNoted) store(storedRecord(), null);
        }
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
