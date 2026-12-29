/**
 * What a person writes in a chat's message box while the chat's computer still
 * asks whether they may open the chat.
 *
 * It is in no draft until then: every window has a chat's draft, and each of
 * them saves it to that computer. It stays on this device, through a refusal
 * and a restart, until a box of the chat may store it
 * ({@link storeHeldComposerDraft}).
 *
 * Each window keeps its own text under its own key, so two windows waiting for
 * one chat never write over each other's. The next box of the chat to open, in
 * any window, takes what is there.
 */
import { useSyncExternalStore } from "react";
import { v4 as uuid, v5 as uuidv5 } from "uuid";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { registerContentRootSource } from "@/lib/composer/landing-image-budget";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { stripBase64ImageNodesWithSelection } from "@/lib/composer/strip-base64-image-nodes";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import { storageKeys } from "@/lib/drafts/interview-draft-legacy";
import { isJsonContent, isRecord } from "@/lib/editor/prosemirror-json";
import { appLogger, describeLogError } from "@/lib/logger";
import { heldComposerDraftKeyPrefix, persistKey } from "@/lib/persist";
import { afterPhoneDraftSave } from "@/lib/persist/phone-draft-commits";
import { currentDraftOwner } from "@/lib/persist/draft-owner";
import {
  appliedClearCount,
  subscribeAppliedClear,
} from "@/lib/persist/preference-storage";
import {
  composerDraftRowIsForeign,
  readComposerDraftSnapshot,
  recordComposerAuthoredEdit,
  useComposerDraftStore,
  type DraftSelection,
} from "@/stores/composer/composer-draft-store";
import { sameDraftHostContent } from "@/stores/home/landing-draft-content";

export interface HeldComposerDraft {
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
  /** The chat's draft as it was when the writing started. */
  readonly from: JsonContent;
  /** Moves when `content` is not what a box had: the box then shows it. */
  readonly replacements: number;
}

type HeldText = Omit<HeldEntry, "replacements" | "stored" | "incorporated">;

interface HeldEntry extends HeldComposerDraft {
  readonly heldAt: number;
  /** Exact source snapshots already joined, even if cleanup failed. */
  readonly incorporated: readonly string[];
  /** Whether storage took the entry as it is here. */
  readonly stored: boolean;
}

/** This window's texts, by the key prefix of the chat for the account. */
const entries = new Map<string, HeldEntry>();
const listeners = new Set<() => void>();
/** How many boxes of a chat wait for its computer's answer. */
const waitingBoxes = new Map<string, number>();
/** Ends this window's keys. */
const windowToken = uuid();

function publish(): void {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** `null` while nobody is signed in: nothing is held then. */
function prefixOf(address: ChatDraftAddress): string | null {
  const accountId = currentDraftOwner();
  return accountId === null
    ? null
    : heldComposerDraftKeyPrefix(accountId, address);
}

const ownKey = (prefix: string): string => `${prefix}${windowToken}`;

/** `fallback` where storage is disabled or refuses. */
function withStorage<T>(
  action: "read" | "write",
  fallback: T,
  run: (storage: Storage) => T,
): T {
  // Boundary: storage can be disabled in a hardened shell, or full.
  try {
    return run(window.localStorage);
  } catch (error) {
    appLogger.warn(`[held-composer-draft] persisted ${action} failed`, {
      error: describeLogError(error),
    });
    return fallback;
  }
}

function isSelection(value: unknown): value is DraftSelection {
  return (
    isRecord(value) &&
    typeof value.from === "number" &&
    typeof value.to === "number"
  );
}

function parseJson(raw: string): unknown {
  // Boundary: the stored bytes are untrusted.
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseEntry(raw: string | null): HeldEntry | null {
  const value = raw === null ? null : parseJson(raw);
  if (!isRecord(value) || typeof value.heldAt !== "number") return null;
  if (!isJsonContent(value.content, 0) || !isJsonContent(value.from, 0))
    return null;
  return {
    content: value.content,
    selection: isSelection(value.selection) ? value.selection : null,
    from: value.from,
    heldAt: value.heldAt,
    incorporated: Array.isArray(value.incorporated)
      ? value.incorporated.filter((id): id is string => typeof id === "string")
      : [],
    replacements: 0,
    stored: true,
  };
}

/** Keeps `entry` for this window, here and in storage. */
function keep(prefix: string, entry: Omit<HeldEntry, "stored">): boolean {
  const stored = withStorage("write", false, (storage) => {
    storage.setItem(
      ownKey(prefix),
      JSON.stringify({
        // A pasted image still being saved has no bytes a restart could find.
        ...stripBase64ImageNodesWithSelection(entry.content, entry.selection),
        from: entry.from,
        heldAt: entry.heldAt,
        incorporated: entry.incorporated,
      }),
    );
    return true;
  });
  entries.set(prefix, { ...entry, stored });
  return stored;
}

function forget(prefix: string): void {
  entries.delete(prefix);
  withStorage("write", undefined, (storage) => {
    storage.removeItem(ownKey(prefix));
  });
}

// A window can reuse its key, even at the same heldAt. A receipt covers
// only the bytes that actually made it to their replacement.
function snapshotId(key: string, raw: string): string {
  return uuidv5(key + "\0" + raw, uuidv5.URL);
}

function liveText(storage: Storage, key: string): string | null {
  const raw = storage.getItem(key);
  const retired = storage.getItem(key + ":retired");
  return raw && retired && retired === snapshotId(key, raw) ? null : raw;
}

function retire(key: string, raw: string): void {
  withStorage("write", undefined, (storage) => {
    if (storage.getItem(key) !== raw) return;
    try {
      storage.removeItem(key);
    } catch {
      // Removal can fail independently of saving the replacement. Leave
      // evidence even after the merged held record itself is handed off.
      storage.setItem(key + ":retired", snapshotId(key, raw));
    }
  });
}

/** Whether a box in another window has taken this window's text over. */
function takenOver(prefix: string, entry: HeldEntry): boolean {
  return withStorage(
    "read",
    false,
    (storage) => entry.stored && liveText(storage, ownKey(prefix)) === null,
  );
}

/**
 * What more writing after `entry` starts from. Text that another window took
 * over is in the chat's draft by now, or in that window's text.
 */
function startOfWriting(prefix: string, entry: HeldEntry): JsonContent {
  return takenOver(prefix, entry) ? entry.content : entry.from;
}

/** `below` after `above`, as one document. */
function joined(above: JsonContent, below: JsonContent): JsonContent {
  if (isEmptyLandingDraftContent(below)) return above;
  if (isEmptyLandingDraftContent(above)) return below;
  return {
    ...above,
    content: [...(above.content ?? []), ...(below.content ?? [])],
  };
}

/**
 * `earlier` and `later` as one text. One that was written on from the other,
 * after a window took that over, has it in it already.
 */
function merged(earlier: HeldText, later: HeldText): HeldText {
  if (sameDraftHostContent(later.from, earlier.content))
    return { ...later, from: earlier.from };
  if (sameDraftHostContent(earlier.from, later.content))
    return { ...earlier, from: later.from };
  return {
    content: joined(earlier.content, later.content),
    selection: null,
    from: earlier.from,
    heldAt: later.heldAt,
  };
}

/** A passive tab close must not claim (or erase) another window's writing. */
export function hasHeldComposerWriting(address: ChatDraftAddress): boolean {
  const prefix = prefixOf(address);
  if (prefix === null) return false;
  const own = entries.get(prefix);
  if (
    own &&
    !takenOver(prefix, own) &&
    !isEmptyLandingDraftContent(own.content)
  )
    return true;
  return withStorage("read", true, (storage) =>
    storageKeys(storage).some((key) => {
      if (!key.startsWith(prefix)) return false;
      const entry = parseEntry(liveText(storage, key));
      return entry !== null && !isEmptyLandingDraftContent(entry.content);
    }),
  );
}

/** A storage event from a sibling window only prompts a reread. Its
 * payload is never treated as a draft or as evidence of a deletion. */
export function subscribeHeldComposerDrafts(listener: () => void) {
  const stop = subscribe(listener);
  const prefix = persistKey("held-composer-drafts") + ":";
  const changed = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(prefix)) listener();
  };
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener("storage", changed);
    stop();
  };
}

/** What this window holds for the chat, or `null`. */
export function heldComposerDraft(
  address: ChatDraftAddress,
): HeldComposerDraft | null {
  if (entries.size === 0) return null;
  const prefix = prefixOf(address);
  return prefix === null ? null : (entries.get(prefix) ?? null);
}

/**
 * What a box of the chat that opens now starts from: this window's text and
 * any that another window, or an earlier run, left on this device.
 */
export function openHeldComposerDraft(
  address: ChatDraftAddress,
): HeldComposerDraft | null {
  const prefix = prefixOf(address);
  if (prefix === null) return null;
  const left = withStorage("read", [], (storage) =>
    storageKeys(storage)
      .filter((key) => key.startsWith(prefix) && key !== ownKey(prefix))
      .flatMap((key) => {
        const raw = liveText(storage, key);
        const entry = parseEntry(raw);
        if (raw === null || entry === null) return [];
        return [{ key, raw, entry, id: snapshotId(key, raw) }];
      }),
  );
  const own = entries.get(prefix);
  const current = own && !takenOver(prefix, own) ? own : null;
  if (left.length > 0) {
    // Removal is best-effort. A fresh window may see both the merged
    // replacement and some of the exact records that contributed to it.
    const included = new Set([
      ...(current?.incorporated ?? []),
      ...left.flatMap(({ entry }) => entry.incorporated),
    ]);
    const texts: HeldText[] = current ? [current] : [];
    for (const { id, entry } of left) {
      if (!included.has(id)) texts.push(entry);
    }
    if (!texts.length) return current;
    const { content, selection, from, heldAt } = texts
      .toSorted((a, b) => a.heldAt - b.heldAt)
      .reduce(merged);
    const stored = keep(prefix, {
      content,
      selection,
      from,
      heldAt,
      incorporated: left.map(({ id }) => id),
      replacements: (own?.replacements ?? 0) + 1,
    });
    if (stored) {
      for (const { key, raw } of left) retire(key, raw);
    }
    publish();
    return entries.get(prefix) ?? null;
  }
  return current;
}

/**
 * Holds the text of a box of the chat. `shown` is the chat's draft as that box
 * shows it, which a first edit starts from.
 */
export function holdComposerDraft(
  address: ChatDraftAddress,
  text: Pick<HeldComposerDraft, "content" | "selection">,
  shown: JsonContent,
): void {
  hold(address, text, shown, 0);
}

function hold(
  address: ChatDraftAddress,
  text: Pick<HeldComposerDraft, "content" | "selection">,
  shown: JsonContent,
  replacements: 0 | 1,
): void {
  const prefix = prefixOf(address);
  if (prefix === null) return;
  const before = entries.get(prefix);
  keep(prefix, {
    content: text.content,
    selection: text.selection,
    from: before === undefined ? shown : startOfWriting(prefix, before),
    replacements: (before?.replacements ?? 0) + replacements,
    heldAt: Date.now(),
    incorporated: before?.incorporated ?? [],
  });
  publish();
}

/** Keeps where the caret is in the text held for the chat, if any is. */
export function holdComposerSelection(
  address: ChatDraftAddress,
  selection: DraftSelection,
): void {
  const held = heldComposerDraft(address);
  if (held === null) return;
  holdComposerDraft(address, { content: held.content, selection }, held.from);
}

/** Counts a box of the chat that waits for its computer's answer. */
export function awaitComposerAccess(address: ChatDraftAddress): () => void {
  const key = chatDraftKey(address);
  waitingBoxes.set(key, (waitingBoxes.get(key) ?? 0) + 1);
  return () => {
    const remaining = (waitingBoxes.get(key) ?? 0) - 1;
    if (remaining > 0) waitingBoxes.set(key, remaining);
    else waitingBoxes.delete(key);
  };
}

/**
 * Changes the text of the chat's box from outside it, while that box waits for
 * its computer's answer. Answers `false` where none does: the text is the
 * chat's draft then.
 */
export function changeHeldComposerDraft(
  address: ChatDraftAddress,
  change: (content: JsonContent) => JsonContent,
): boolean {
  if (!waitingBoxes.has(chatDraftKey(address))) return false;
  const shown = readComposerDraftSnapshot(address).content;
  const content = change(heldComposerDraft(address)?.content ?? shown);
  hold(address, { content, selection: null }, shown, 1);
  return true;
}

/**
 * Stores the text held for the chat as its draft, once the chat's computer
 * `hostId` lets the person open it. A draft that is still the one the writing
 * started from takes the text as an edit made now. One that was changed
 * meanwhile stays, with the text below it.
 *
 * Answers whether the draft is now what the box shows.
 */
export function storeHeldComposerDraft(
  address: ChatDraftAddress,
  hostId: string,
): boolean {
  const prefix = prefixOf(address);
  const held = prefix === null ? undefined : entries.get(prefix);
  if (prefix === null || held === undefined) return true;
  const key = ownKey(prefix);
  const raw = withStorage("read", null, (storage) => storage.getItem(key));
  const changed =
    !takenOver(prefix, held) && !sameDraftHostContent(held.content, held.from);
  const stored = changed && storeAsDraft(address, hostId, held);
  // A joined draft returns false because the box must refresh. Both
  // paths still owe the phone write before the durable copy can go.
  entries.delete(prefix);
  const retireSaved = () => {
    if (raw !== null) retire(key, raw);
    if (!held.stored && held.incorporated.length) {
      // If even the held replacement hit quota, its sources are still live.
      const included = new Set(held.incorporated);
      withStorage("read", undefined, (storage) => {
        for (const source of storageKeys(storage)) {
          if (!source.startsWith(prefix)) continue;
          const text = liveText(storage, source);
          if (text && included.has(snapshotId(source, text)))
            retire(source, text);
        }
      });
    }
  };
  const draftId = changed ? readComposerDraftSnapshot(address).draftId : null;
  if (draftId === null) retireSaved();
  else afterPhoneDraftSave(draftId, retireSaved);
  publish();
  return stored;
}

function storeAsDraft(
  address: ChatDraftAddress,
  hostId: string,
  held: HeldEntry,
): boolean {
  const store = useComposerDraftStore.getState();
  const draft = readComposerDraftSnapshot(address);
  const changed =
    !isEmptyLandingDraftContent(draft.content) &&
    !sameDraftHostContent(draft.content, held.from);
  if (changed && isEmptyLandingDraftContent(held.content)) return false;
  // As the first edit of a draft another computer owns does.
  if (composerDraftRowIsForeign(draft, hostId))
    store.detachDraftIdentity(address);
  if (changed) {
    store.replaceDraft(address, joined(draft.content, held.content), null);
    return false;
  }
  store.setSnapshot(address, held.content, held.selection);
  recordComposerAuthoredEdit(address);
  return true;
}

/** `fact` of the text held for the chat, `null` where none is. */
export function useHeldComposerFact<T>(
  address: ChatDraftAddress | undefined,
  fact: (content: JsonContent) => T,
): T | null {
  return useSyncExternalStore(subscribe, () => {
    const held = address === undefined ? null : heldComposerDraft(address);
    return held === null ? null : fact(held.content);
  });
}

/** Moves each time the text held for the chat is changed from outside its box. */
export function useHeldComposerReplacements(
  address: ChatDraftAddress | undefined,
): number {
  return useSyncExternalStore(subscribe, () =>
    address === undefined ? 0 : (heldComposerDraft(address)?.replacements ?? 0),
  );
}

// A clear in any window ends what this one held, in storage as well: this
// window may have written there after that clear swept it.
let clears = appliedClearCount();
subscribeAppliedClear(() => {
  if (appliedClearCount() === clears) return;
  clears = appliedClearCount();
  if (entries.size === 0) return;
  for (const prefix of [...entries.keys()]) forget(prefix);
  publish();
});

registerContentRootSource({
  contents: () => [...entries.values()].map((held) => held.content),
});
