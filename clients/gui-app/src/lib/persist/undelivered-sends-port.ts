import {
  undeliveredSendStoreOf,
  type UndeliveredSendWrite,
  type UndeliveredSendWriteOutcome,
  type UndeliveredSendsRequest,
  type UndeliveredSendsResponse,
} from "@traycer-clients/shared/undelivered-sends-operations";

/**
 * The desktop main process's store of messages sent before they were
 * delivered (`window.runnerHost.undeliveredSends`). Every call is
 * synchronous and is answered once the change is on disk, so a claim read
 * back from it is durable.
 */
export interface UndeliveredSendsBridge {
  call(request: UndeliveredSendsRequest): UndeliveredSendsResponse;
  onChange(handler: (keys: readonly string[]) => void): {
    dispose(): void;
  };
}

/** Main cannot serve the store, or did not save the change. */
export class UndeliveredSendsUnavailableError extends Error {
  constructor(reason: string) {
    super(`undelivered sends unavailable: ${reason}`);
    this.name = "UndeliveredSendsUnavailableError";
  }
}

/**
 * Main could neither prove the change saved nor put it back. As with any
 * unavailable answer, nothing is built on it; unlike one, it may still be
 * on disk after a restart, and the store is reloaded from main then.
 */
export class UndeliveredSendsUndecidedError extends UndeliveredSendsUnavailableError {
  constructor(reason: string) {
    super(reason);
    this.name = "UndeliveredSendsUndecidedError";
  }
}

let bridge: UndeliveredSendsBridge | null = null;
let imported = false;
const loadedStores = new Set<string>();
const changeListeners = new Set<(keys: readonly string[]) => void>();
const reloadListeners = new Set<(name: string) => void>();
/** Record keys minted from a fresh id whose first write has not gone yet. */
const mintedKeys = new Set<string>();
/** Keys this window's latest write was refused for as `stale`. */
let staleKeys = new Set<string>();

/**
 * Serve the three stores from main in this window. The desktop entry calls
 * it before the app loads, so the import from Local Storage runs before any
 * of them hydrates.
 */
export function installDesktopUndeliveredSends(
  next: UndeliveredSendsBridge,
): void {
  bridge = next;
  next.onChange((keys) => {
    for (const listener of changeListeners) listener(keys);
  });
  try {
    ensureImported(next);
  } catch {
    // Held in main: the first read retries, and nothing is served meanwhile.
  }
}

/** Whether this window keeps the undelivered sends in main (the desktop). */
export function desktopUndeliveredSends(): boolean {
  return bridge !== null;
}

/**
 * Move this origin's Local Storage copies into main once per install. Main
 * takes them only while its file has no import mark, and sets the mark in
 * the same rename, so a second window, or a copy left behind, is never
 * imported. Only after main answers are the copies removed.
 */
function ensureImported(target: UndeliveredSendsBridge): void {
  if (imported) return;
  const entries: Record<string, string> = {};
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key === null || undeliveredSendStoreOf(key) === null) continue;
    const value = localStorage.getItem(key);
    if (value !== null) entries[key] = value;
  }
  const answer = target.call({ kind: "import", entries });
  if (answer.kind !== "imported") throw unavailable(answer);
  imported = true;
  for (const key of Object.keys(entries)) localStorage.removeItem(key);
}

function requireBridge(): UndeliveredSendsBridge {
  if (bridge === null) {
    throw new Error("undelivered sends are kept in Local Storage here");
  }
  ensureImported(bridge);
  return bridge;
}

function unavailable(
  answer: UndeliveredSendsResponse,
): UndeliveredSendsUnavailableError {
  if (answer.kind === "undecided")
    return new UndeliveredSendsUndecidedError(answer.reason);
  return new UndeliveredSendsUnavailableError(
    answer.kind === "unavailable" ? answer.reason : `answered ${answer.kind}`,
  );
}

export interface UndeliveredSendsListing {
  /** The clear revision these entries were read under. */
  readonly revision: number;
  readonly entries: Readonly<Record<string, string>>;
}

/** A store's header and records. Throws while main cannot serve it. */
export function listUndeliveredSends(name: string): UndeliveredSendsListing {
  const store = undeliveredSendStoreOf(name);
  if (store !== name) throw new Error(`not an undelivered send store: ${name}`);
  const answer = requireBridge().call({ kind: "list", name: store });
  if (answer.kind !== "list") throw unavailable(answer);
  return answer;
}

/** One key's live text. Throws while main cannot serve it. */
export function readUndeliveredSend(key: string): string | null {
  return readUndeliveredSendAt(key).value;
}

/** One key's live text and the clear revision it was read under. */
export function readUndeliveredSendAt(key: string): {
  readonly value: string | null;
  readonly revision: number;
} {
  const answer = requireBridge().call({ kind: "get", key });
  if (answer.kind !== "value") throw unavailable(answer);
  return answer;
}

export type UndeliveredSendsWriteResult =
  | {
      readonly kind: "written";
      readonly revision: number;
      readonly outcomes: readonly UndeliveredSendWriteOutcome[];
    }
  /** Begun under a clear main has since accepted: nothing changed. */
  | { readonly kind: "fenced" };

/** Apply `writes` in main. Throws when main did not save them. */
export function writeUndeliveredSends(
  writes: readonly UndeliveredSendWrite[],
  clearRevision: number,
): UndeliveredSendsWriteResult {
  staleKeys = new Set();
  const answer = requireBridge().call({
    kind: "write",
    clearRevision,
    writes: [...writes],
  });
  if (answer.kind === "written") {
    for (const [index, outcome] of answer.outcomes.entries()) {
      const write = writes[index];
      if (outcome === "stale" && write.kind === "put") staleKeys.add(write.key);
    }
    return answer;
  }
  if (answer.kind === "fenced") return { kind: "fenced" };
  throw unavailable(answer);
}

/** Keys of the sends another window, a clear or a recovery changed. */
export function onUndeliveredSendsChange(
  listener: (keys: readonly string[]) => void,
): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/**
 * A store's memory no longer matches main: a write of its was refused,
 * fenced or not saved. Its listener loads it again from main.
 */
export function requestUndeliveredSendsReload(name: string): void {
  queueMicrotask(() => {
    for (const listener of reloadListeners) listener(name);
  });
}

export function onUndeliveredSendsReload(
  listener: (name: string) => void,
): () => void {
  reloadListeners.add(listener);
  return () => {
    reloadListeners.delete(listener);
  };
}

/** The store has read its records from main this session. */
export function markUndeliveredSendsLoaded(name: string): void {
  loadedStores.add(name);
}

/**
 * Throws while this window's copy of the store has not been read from main:
 * an image root source reports "unknown" then, so cleanup holds.
 */
export function requireUndeliveredSendsLoaded(name: string): void {
  if (bridge !== null && !loadedStores.has(name)) {
    throw new UndeliveredSendsUnavailableError(`${name} is not loaded`);
  }
}

/** Forget the bridge; for tests that model a fresh window. */
/**
 * `key` names a record this gesture minted from a fresh id, so no record
 * ever held it. Its first write goes as a create, which needs no observation
 * of the store. Mark nothing else: main lets a create through a window's
 * floor, which otherwise stops it putting back a record it never saw removed.
 */
export function markMintedUndeliveredSend(key: string): void {
  if (bridge !== null) mintedKeys.add(key);
}

/** Consume `key`'s mark; answers whether it was minted and not yet written. */
export function takeMintedUndeliveredSend(key: string): boolean {
  return mintedKeys.delete(key);
}

/**
 * Consume the note; answers whether this window's latest write was refused
 * for `key` only because main's floor is past this window's last list of
 * its store.
 */
export function takeStaleUndeliveredSendRefusal(key: string): boolean {
  return staleKeys.delete(key);
}

export function resetUndeliveredSendsForTests(): void {
  bridge = null;
  imported = false;
  loadedStores.clear();
  changeListeners.clear();
  reloadListeners.clear();
  mintedKeys.clear();
  staleKeys = new Set();
}
