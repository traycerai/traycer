import { movedDraftKey } from "@/lib/persist/phase-draft-key";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  COMPOSER_DRAFTS_KEY,
  isStampedDraftKey,
  parseStampedDraftKey,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import {
  collectAnnotationImageHashes,
  mergeBrowserAnnotationRecords,
  parseBrowserAnnotationRecords,
  type BrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  composerCanvasAnnotationsKey,
  composerCanvasAnnotationsKeyPrefix,
  retiredComposerCanvasAnnotationsKey,
  retiredComposerCanvasAnnotationsKeyPrefix,
} from "@/lib/persist";
import {
  captureDraftOwnerLifetime,
  readDraftOwnerLifetimeSnapshot,
  currentDraftOwner,
  draftOwnerLifetimeCurrent,
  ensurePhoneComposerClaim,
  mayMigratePhoneDrafts,
  isDraftOwnerResetting,
  ownerScopedEntries,
  type DraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import {
  legacyPhoneComposerDraftId,
  storedPhoneComposerDraftId,
} from "@/lib/persist/phone-draft-journal";
import {
  phoneCanvasAnnotationKeys,
  boundCanvasKey,
} from "@/lib/persist/phone-draft-lifetime";
import { deserializedEntries } from "@/lib/persist/serialized-entries";

/** A normal chat address, or a return bound to one draft at that address. */
export type CanvasAnnotationsByDraft = Partial<
  Record<string, ReadonlyArray<CanvasAnnotationRecord>>
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canvasAnnotations(
  records: ReadonlyArray<BrowserAnnotationRecord>,
): ReadonlyArray<CanvasAnnotationRecord> {
  return records.filter(
    (record): record is CanvasAnnotationRecord =>
      record.source.kind === "canvas",
  );
}

/** The native window's id; `null` on the web, where a tab has none. */
export function nativeWindowId(): string | null {
  if (typeof window === "undefined") return null;
  const runnerHost: unknown = Reflect.get(globalThis, "runnerHost");
  const windows: unknown = isRecord(runnerHost) ? runnerHost.windows : null;
  return isRecord(windows) &&
    typeof windows.windowId === "string" &&
    windows.windowId.length > 0
    ? windows.windowId
    : null;
}

/**
 * This window's canvas annotations as the desktop's composer record keeps
 * them, under `canvasByWindow` by window id: only this window's, so a write
 * of them never names another window's.
 */
export function windowCanvasAnnotationsProjection(
  drafts: Partial<
    Record<
      string,
      { readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord> }
    >
  >,
  windowId: string,
  owner: string,
): Record<string, Record<string, string>> {
  const entries = new Map<string, string>();
  for (const [key, draft] of Object.entries(drafts)) {
    const records =
      draft === undefined ? [] : canvasAnnotations(draft.browserAnnotations);
    if (records.length > 0) {
      entries.set(stampDraftKey(owner, key), JSON.stringify(records));
    }
  }
  return { [windowId]: Object.fromEntries(entries) };
}

/** One window's annotations from the desktop composer record's `canvasByWindow`. */
export function windowCanvasAnnotationsOf(
  canvasByWindow: unknown,
  windowId: string,
  owner: string,
): CanvasAnnotationsByDraft {
  if (!isRecord(canvasByWindow)) return {};
  return canvasAnnotationsOf(
    deserializedEntries(ownerScopedEntries(canvasByWindow[windowId], owner)),
  );
}

/**
 * The image hashes every window's canvas annotations in the desktop composer
 * record name, `record` being that record as served.
 */
export function desktopCanvasAnnotationImageHashes(
  record: unknown,
): ReadonlyArray<string> {
  const state = isRecord(record) ? record.state : null;
  const canvasByWindow = isRecord(state) ? state.canvasByWindow : null;
  if (!isRecord(canvasByWindow)) return [];
  return collectAnnotationImageHashes(
    Object.values(canvasByWindow).flatMap((annotations) =>
      Object.values(
        canvasAnnotationsOf(deserializedEntries(annotations)),
      ).flatMap((records) => records ?? []),
    ),
  );
}

function windowStorage(): {
  readonly storage: Storage;
  readonly key: string;
  readonly retiredKey: string;
} | null {
  if (typeof window === "undefined") return null;
  try {
    const windowId = nativeWindowId();
    if (windowId !== null) {
      return {
        storage: window.localStorage,
        key: composerCanvasAnnotationsKey(windowId),
        retiredKey: retiredComposerCanvasAnnotationsKey(windowId),
      };
    }
    return {
      storage: window.sessionStorage,
      ...phoneCanvasAnnotationKeys(window.localStorage),
    };
  } catch {
    return null;
  }
}

function parseCanvasAnnotations(raw: string | null): CanvasAnnotationsByDraft {
  if (raw === null) return {};
  try {
    return canvasAnnotationsOf(JSON.parse(raw));
  } catch {
    return {};
  }
}

function canvasAnnotationsOf(value: unknown): CanvasAnnotationsByDraft {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).map(([key, records]) => {
      if (isRecord(records) && Array.isArray(records.unassigned)) {
        return [
          boundCanvasKey(key, ""),
          canvasAnnotations(parseBrowserAnnotationRecords(records.unassigned)),
        ];
      }
      return [key, canvasAnnotations(parseBrowserAnnotationRecords(records))];
    }),
  );
}

function parseRawCanvasRecord(raw: string | null): Record<string, unknown> {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// A granted claim can bind a card even when the session write fails.
// Keep that exact migration as the input to hydration and the next edit.
// A change of sign-in, Clear, slot or source bytes invalidates it.
const pendingClaims = new WeakMap<
  DraftOwnerLifetime,
  {
    readonly storage: Storage;
    readonly slot: string;
    readonly before: string;
    readonly after: string;
  }
>();

function canvasInput(storage: Storage, slot: string, raw: string | null) {
  const lifetime = readDraftOwnerLifetimeSnapshot();
  if (lifetime !== null) {
    const pending = pendingClaims.get(lifetime);
    if (pending?.storage === storage && pending.slot === slot) {
      if (pending.before === raw) return parseRawCanvasRecord(pending.after);
      pendingClaims.delete(lifetime);
    }
  }
  return parseRawCanvasRecord(raw);
}

function saveCanvasClaim(
  storage: Storage,
  key: string,
  {
    owner,
    grantedSource,
  }: { readonly owner: string; readonly grantedSource: string | null },
  claimed: Record<string, unknown>,
): void {
  const lifetime = readDraftOwnerLifetimeSnapshot();
  const after = JSON.stringify(claimed);
  try {
    storage.setItem(key, after);
  } catch {
    if (
      grantedSource !== null &&
      lifetime?.owner === owner &&
      storage === window.sessionStorage &&
      draftOwnerLifetimeCurrent(lifetime)
    ) {
      pendingClaims.set(lifetime, {
        storage,
        slot: key,
        before: grantedSource,
        after,
      });
    }
  }
}

function claimWindowCanvasRecord(
  storage: Storage,
  key: string,
  raw: string | null,
  owner: string,
): Record<string, unknown> {
  const record = canvasInput(storage, key, raw);
  const unstamped = Object.keys(record).filter(
    (name) => !isStampedDraftKey(name),
  );
  const canClaim =
    unstamped.length > 0 &&
    ensurePhoneComposerClaim(window.localStorage, owner, COMPOSER_DRAFTS_KEY);
  // A synchronous grant can rehydrate this store inside the request and
  // bind its old cards. Never install or write back the pre-claim map.
  const current =
    unstamped.length > 0 && !canClaim
      ? canvasInput(storage, key, storage.getItem(key))
      : record;
  const next = new Map(Object.entries(current));
  if (canClaim) {
    for (const rawKey of unstamped) {
      const stamped = stampDraftKey(owner, rawKey);
      if (!next.has(stamped)) next.set(stamped, next.get(rawKey));
      next.delete(rawKey);
    }
  }
  // Only a matching legacy row can identify an address-only card.
  // A newer journal entry might be another tab's returned message.
  let changed = canClaim;
  for (const [name, value] of next) {
    const stamp = parseStampedDraftKey(name);
    if (
      stamp?.owner !== owner ||
      stamp.key.startsWith("/") ||
      !Array.isArray(value)
    )
      continue;
    changed = true;
    const id = legacyPhoneComposerDraftId(owner, stamp.key);
    if (id === null) {
      next.set(name, { unassigned: value });
      continue;
    }
    const location = stampDraftKey(owner, boundCanvasKey(stamp.key, id));
    if (!next.has(location)) next.set(location, value);
    next.delete(name);
  }
  if (!changed) return current;
  const claimed = Object.fromEntries(next);
  saveCanvasClaim(
    storage,
    key,
    { owner, grantedSource: canClaim ? raw : null },
    claimed,
  );
  return claimed;
}

type WindowCanvasAnnotationDrafts = Partial<
  Record<
    string,
    {
      readonly draftId?: string | null;
      readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord>;
    }
  >
>;

export function canvasDraftKey(
  location: string,
  drafts: WindowCanvasAnnotationDrafts,
): string | null {
  if (!location.startsWith("/")) return location;
  const key = location.slice(location.indexOf("/", 1) + 1);
  const id = drafts[key]?.draftId;
  if (location.startsWith("//")) return id ? null : key;
  return id && location === boundCanvasKey(key, id) ? key : null;
}

function retireRemovedCards(
  entries: Record<string, unknown>,
  prior: string,
  original: readonly BrowserAnnotationRecord[],
  cards: readonly CanvasAnnotationRecord[],
): void {
  const saved = entries[prior];
  if (isRecord(saved) && Array.isArray(saved.unassigned)) {
    const removed = new Set(original.map((card) => card.annotationId));
    for (const card of cards) removed.delete(card.annotationId);
    const remaining = saved.unassigned.filter(
      (card: unknown) =>
        !isRecord(card) ||
        typeof card.annotationId !== "string" ||
        !removed.has(card.annotationId),
    );
    if (remaining.length) entries[prior] = { ...saved, unassigned: remaining };
    else delete entries[prior];
  }
}

/** The first edit can wait behind a grant or a refused write. Reconcile
 * removals against this editor only. Keep any still-saved ID-less cards
 * until the journal installs the row that owns their bound copy. */
export function prepareCanvasPromotion(
  lifetime: DraftOwnerLifetime,
  key: string,
  draftId: string,
  {
    original,
    current,
  }: {
    original: readonly BrowserAnnotationRecord[];
    current: readonly BrowserAnnotationRecord[];
  },
): void {
  if (!draftOwnerLifetimeCurrent(lifetime))
    throw new Error("Draft owner changed");
  const target = windowStorage();
  if (target === null) throw new Error("Draft storage is unavailable");
  const { storage, key: slot } = target;
  const raw = storage.getItem(slot);
  const entries = canvasInput(storage, slot, raw);
  const bound = stampDraftKey(lifetime.owner, boundCanvasKey(key, draftId));
  const cards = canvasAnnotations(current);
  if (cards.length) entries[bound] = cards;
  else delete entries[bound];

  const prior = stampDraftKey(lifetime.owner, key);
  retireRemovedCards(entries, prior, original, cards);
  const value = Object.keys(entries).length ? JSON.stringify(entries) : null;
  if (value === raw) return;
  if (value === null) storage.removeItem(slot);
  else storage.setItem(slot, value);
  if (storage.getItem(slot) !== value)
    throw new Error("Could not save the draft's canvas cards");
}

/** A return merges its cards only after the shared row has been installed. */
export function saveBoundCanvasAnnotations(
  lifetime: DraftOwnerLifetime,
  address: ChatDraftAddress,
  draftId: string,
  records: readonly BrowserAnnotationRecord[],
): boolean {
  const target = windowStorage();
  if (target === null || !draftOwnerLifetimeCurrent(lifetime)) return false;
  const key = stampDraftKey(
    lifetime.owner,
    boundCanvasKey(chatDraftKey(address), draftId),
  );
  try {
    const existing = canvasInput(
      target.storage,
      target.key,
      target.storage.getItem(target.key),
    );
    const saved = parseBrowserAnnotationRecords(existing[key]);
    const merged = mergeBrowserAnnotationRecords(saved, records);
    if (merged === saved) return true;
    const value = JSON.stringify({ ...existing, [key]: merged });
    target.storage.setItem(target.key, value);
    return target.storage.getItem(target.key) === value;
  } catch {
    return false;
  }
}

/** An annotation-only row has no draft ID yet. The first keystroke
 * assigns one before its storage grant. Preserve the previous cards for
 * a reload of the ID-less row, never for a sibling with its own ID. */
// A slash-prefixed card belongs to exactly one draft ID. Move only
// the address suffix inside this owner's current window.
function movedCard(location: string) {
  const split = location.startsWith("/") ? location.indexOf("/", 1) + 1 : 0;
  const move = movedDraftKey(location.slice(split), false);
  return move ? location.slice(0, split) + move.target : null;
}

function storedWindowCards(
  storage: Storage,
  slot: string,
  owner: string,
  claimed: Record<string, unknown>,
) {
  const current = ownerScopedEntries(claimed, owner);
  if (!Object.keys(current).some((key) => movedCard(key))) return current;
  if (mayMigratePhoneDrafts(COMPOSER_DRAFTS_KEY)) {
    const next = new Map(Object.entries(claimed));
    for (const [source, value] of Object.entries(current)) {
      const target = movedCard(source);
      if (!target) continue;
      const to = stampDraftKey(owner, target);
      if (!next.has(to)) next.set(to, value);
      next.delete(stampDraftKey(owner, source));
    }
    try {
      storage.setItem(slot, JSON.stringify(Object.fromEntries(next)));
    } catch {
      // Keep the original for a later load. Never project a refused move.
    }
  }
  const saved = ownerScopedEntries(
    parseRawCanvasRecord(storage.getItem(slot)),
    owner,
  );
  return Object.fromEntries(
    Object.entries(saved).filter(([key]) => !movedCard(key)),
  );
}

function previousCanvasLocation(
  rawKey: string,
  owner: string,
  drafts: WindowCanvasAnnotationDrafts,
): string | null {
  const stamp = parseStampedDraftKey(rawKey);
  if (stamp?.owner !== owner) return rawKey;
  const { key } = stamp;
  if (movedCard(key)) return rawKey;
  if (key.startsWith("/"))
    return canvasDraftKey(key, drafts) === null ? rawKey : null;
  // A sibling's draft can hide the tab's original card, never discard it.
  // Only a grant that copied the card onto its own new ID can retire it.
  return drafts[key]?.draftId ? rawKey : null;
}

function mergeWindowCanvasRecords(
  owner: string,
  existing: Record<string, unknown>,
  drafts: WindowCanvasAnnotationDrafts,
): Map<string, unknown> {
  const merged = new Map<string, unknown>();
  for (const [rawKey, value] of Object.entries(existing)) {
    const previous = previousCanvasLocation(rawKey, owner, drafts);
    if (previous !== null) merged.set(previous, value);
  }
  for (const [key, draft] of Object.entries(drafts)) {
    const records =
      draft === undefined ? [] : canvasAnnotations(draft.browserAnnotations);
    if (records.length === 0) continue;
    const id =
      draft?.draftId === undefined
        ? storedPhoneComposerDraftId(owner, key)
        : draft.draftId;
    if (id) merged.set(stampDraftKey(owner, boundCanvasKey(key, id)), records);
    else merged.set(stampDraftKey(owner, key), { unassigned: records });
  }
  return merged;
}

function persistWindowCanvasAnnotationsForLifetime(
  drafts: WindowCanvasAnnotationDrafts,
  lifetime: DraftOwnerLifetime | null,
): void {
  const target = windowStorage();
  if (
    target === null ||
    lifetime === null ||
    !draftOwnerLifetimeCurrent(lifetime) ||
    isDraftOwnerResetting()
  )
    return;
  const { owner } = lifetime;
  try {
    const existing = canvasInput(
      target.storage,
      target.key,
      target.storage.getItem(target.key),
    );
    const active = readDraftOwnerLifetimeSnapshot();
    const merged = mergeWindowCanvasRecords(owner, existing, drafts);
    if (merged.size === 0) target.storage.removeItem(target.key);
    else
      target.storage.setItem(
        target.key,
        JSON.stringify(Object.fromEntries(merged)),
      );
    if (active !== null) pendingClaims.delete(active);
  } catch {
    // Storage may be unavailable or full; the in-memory draft remains sendable.
  }
}

/** Complete sidecars stay local to their native window, including across reload. */
export function persistWindowCanvasAnnotations(
  drafts: WindowCanvasAnnotationDrafts,
): void {
  persistWindowCanvasAnnotationsForLifetime(
    drafts,
    captureDraftOwnerLifetime(),
  );
}

/** Raw locations for hydration. A held paste can still be editing a
 * conflict, so the store resolves them against the actual hydrated row. */
export function readWindowCanvasRecords(): CanvasAnnotationsByDraft {
  const owner = currentDraftOwner();
  if (owner === null) return {};
  const target = windowStorage();
  if (target === null) return {};
  try {
    const rawRecord = target.storage.getItem(target.key);
    const claimed = claimWindowCanvasRecord(
      target.storage,
      target.key,
      rawRecord,
      owner,
    );
    return canvasAnnotationsOf(
      storedWindowCards(target.storage, target.key, owner, claimed),
    );
  } catch {
    return {};
  }
}

/** Address view for the committed rows. A saved conflict is never evidence
 * that the main editor at this address owns its annotations. */
export function readWindowCanvasAnnotations(): CanvasAnnotationsByDraft {
  const owner = currentDraftOwner();
  if (owner === null) return {};
  const result: CanvasAnnotationsByDraft = {};
  for (const [location, records] of Object.entries(readWindowCanvasRecords())) {
    if (!location.startsWith("/")) {
      result[location] = records;
      continue;
    }
    const split = location.indexOf("/", 1);
    const key = location.slice(split + 1);
    if (split < 1 || result[key] !== undefined) continue;
    try {
      const draftId = storedPhoneComposerDraftId(owner, key);
      if (location === boundCanvasKey(key, draftId ?? ""))
        result[key] = records;
    } catch {
      // An unreadable draft cannot own a card.
    }
  }
  return result;
}

/**
 * Moves one window's retired annotation record (keyed by chat id alone) onto
 * its record keyed by task and chat, entry by entry, then removes it. Each
 * entry goes to the address `movedByChatId` gives its chat, unless the window
 * already holds annotations for that draft: those stay. An entry whose chat
 * has no address - its draft was dropped - is deleted with the record. Throws
 * when storage refuses, and the retired record stays.
 */
function moveRetiredCanvasAnnotations(
  storage: Storage,
  retiredKey: string,
  key: string,
  movedByChatId: ReadonlyMap<string, ChatDraftAddress>,
): void {
  const retired = storage.getItem(retiredKey);
  if (retired === null) return;
  // Existing entries can be owner-stamped envelopes. The display decoder
  // strips that storage shape and cannot be used to rewrite other chats.
  const moved = parseRawCanvasRecord(storage.getItem(key));
  let changed = false;
  for (const [chatId, records] of Object.entries(
    parseCanvasAnnotations(retired),
  )) {
    if (records === undefined || records.length === 0) continue;
    const address = movedByChatId.get(chatId);
    if (address === undefined) continue;
    const draftKey = chatDraftKey(address);
    if (moved[draftKey] !== undefined) continue;
    moved[draftKey] = records;
    changed = true;
  }
  if (changed) storage.setItem(key, JSON.stringify(moved));
  storage.removeItem(retiredKey);
}

/**
 * The move of the retired chat drafts carries every window's retired canvas
 * annotations it can read with it, by where each draft went (`movedByChatId`:
 * moved, or found already moved; a dropped draft has no address, so its
 * annotations are deleted). Desktop windows keep theirs in `local`, one record
 * per window id, so this one pass places them all. A web tab keeps its own in
 * session storage, out of other tabs' reach; this tab's moves here too.
 * Returns false when storage refused any record: each refused one stays, and
 * the caller keeps the retired drafts for the next load.
 */
export function adoptRetiredCanvasAnnotationsForMove(
  local: Storage,
  movedByChatId: ReadonlyMap<string, ChatDraftAddress>,
): boolean {
  let complete = true;
  const retiredPrefix = retiredComposerCanvasAnnotationsKeyPrefix();
  try {
    const retiredKeys: string[] = [];
    for (let index = 0; index < local.length; index += 1) {
      const key = local.key(index);
      if (key !== null && key.startsWith(retiredPrefix)) retiredKeys.push(key);
    }
    for (const retiredKey of retiredKeys) {
      try {
        moveRetiredCanvasAnnotations(
          local,
          retiredKey,
          `${composerCanvasAnnotationsKeyPrefix()}${retiredKey.slice(retiredPrefix.length)}`,
          movedByChatId,
        );
      } catch {
        complete = false;
      }
    }
  } catch {
    complete = false;
  }
  const target = windowStorage();
  if (target !== null && target.storage !== local) {
    try {
      moveRetiredCanvasAnnotations(
        target.storage,
        target.retiredKey,
        target.key,
        movedByChatId,
      );
    } catch {
      complete = false;
    }
  }
  return complete;
}

/**
 * Deletes this window's retired annotation record once no retired chat drafts
 * are left to place it by. A desktop window's record moved with the drafts; a
 * web tab's lives in its own session storage, out of reach of the tab that
 * moved them, so a web tab that loads afterwards can still hold one. An entry
 * would attach only to the draft it was made for, and the record names no
 * draft, only a chat id that another task can share, so none is placed. The
 * cost: a web tab that reloads after another tab moved the drafts loses its
 * unsent canvas annotations.
 */
export function dropRetiredWindowCanvasAnnotations(): void {
  const target = windowStorage();
  if (target === null) return;
  try {
    target.storage.removeItem(target.retiredKey);
  } catch {
    // Storage blocked: the record stays, and the next read deletes it.
  }
}

/** A second renderer's shared image GC must retain crops saved by other windows. */
export function persistedCanvasAnnotationImageHashes(): ReadonlyArray<string> {
  if (typeof window === "undefined") return [];
  const records: CanvasAnnotationRecord[] = [];
  try {
    const target = windowStorage();
    for (const storage of [window.localStorage, window.sessionStorage]) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        // The retired record too: a window that has not opened since the
        // move still holds its crops there.
        if (
          key === null ||
          (storage === window.sessionStorage &&
            key !== target?.key &&
            key !== target?.retiredKey) ||
          (!key.startsWith(composerCanvasAnnotationsKeyPrefix()) &&
            !key.startsWith(retiredComposerCanvasAnnotationsKeyPrefix()))
        )
          continue;
        records.push(
          ...Object.values(
            parseCanvasAnnotations(storage.getItem(key)),
          ).flatMap((annotations) => annotations ?? []),
        );
      }
    }
  } catch {
    // In-memory roots still protect the current window if storage is blocked.
  }
  return collectAnnotationImageHashes(records);
}
