import type { StateStorage } from "zustand/middleware";
import {
  applyDraftEntryOperation,
  COMPOSER_DRAFTS_KEY,
  INTERVIEW_DRAFTS_KEY,
  NEW_CONVERSATION_DRAFTS_KEY,
  parseStampedDraftKey,
  recordHasUnstampedDrafts,
  recordOwnerlessClaim,
  stampDraftKey,
  type ClaimableDraftRecordKey,
} from "@traycer-clients/shared/draft-entry-operations";
import {
  isFieldRecord,
  type PreferenceFieldRecord,
  type PreferenceFieldValue,
} from "@traycer-clients/shared/preference-field-edits";
import { registerPhoneTaskDraftImageRootSource } from "@/lib/composer/stored-image-hashes";
import { CURRENT_PERSIST_VERSION } from "@/lib/persist/persist-options";
import {
  appliedClearCount,
  preferenceStorage,
  subscribeAppliedClear,
} from "@/lib/persist/preference-storage";
import { useAuthStore } from "@/stores/auth/auth-store";

export interface DraftOwnerParticipant {
  /** Empty in-memory state for an account change without writing to storage. */
  readonly resetMemory: () => void;
  /** Re-read the newly active account's rows from storage. */
  readonly rehydrate: () => void;
}

function readAuthOwner(): string | null {
  return useAuthStore.getState().contextMetadata?.userId ?? null;
}

export interface DraftOwnerLifetime {
  readonly owner: string;
  readonly transitionEpoch: number;
  readonly appliedClears: number;
}

const participants = new Map<ClaimableDraftRecordKey, DraftOwnerParticipant>();
const lifetimeListeners = new Set<() => void>();
let activeOwner: string | null = readAuthOwner();
let ownerTransitionEpoch = 0;
let cachedLifetimeSnapshot: DraftOwnerLifetime | null = null;
let transitioning = false;
let resetting = false;

function notifyLifetimeListeners(): void {
  for (const listener of [...lifetimeListeners]) listener();
}

/**
 * Synchronize the task-draft stores' owner with `useAuthStore`.
 *
 * On any account change (sign-out, sign-in, or direct switch), every
 * registered store resets memory without writing, then swaps the active
 * owner, then rehydrates the incoming account's rows. Safe to call from any
 * store read/write or auth listener: re-entrant calls observe the active
 * owner and a nested switch loops until settled.
 */
export function syncDraftOwnerFromAuth(): string | null {
  if (transitioning) return activeOwner;
  transitioning = true;
  let changed = false;
  try {
    for (
      let next = readAuthOwner();
      next !== activeOwner;
      next = readAuthOwner()
    ) {
      changed = true;
      resetting = true;
      try {
        for (const participant of participants.values()) {
          participant.resetMemory();
        }
      } finally {
        resetting = false;
      }
      activeOwner = next;
      ownerTransitionEpoch += 1;
      if (next !== null) {
        for (const participant of participants.values()) {
          participant.rehydrate();
        }
      }
    }
    return activeOwner;
  } finally {
    transitioning = false;
    if (changed) notifyLifetimeListeners();
  }
}

/** The currently bound draft owner (`contextMetadata.userId`), or `null`. */
export function currentDraftOwner(): string | null {
  return syncDraftOwnerFromAuth();
}

/** Monotonic counter bumped on every task-draft owner transition. */
export function currentDraftOwnerEpoch(): number {
  syncDraftOwnerFromAuth();
  return ownerTransitionEpoch;
}

/**
 * Capture the active draft owner's write lifetime before async work or a
 * deferred callback. Returns `null` while signed out.
 */
export function captureDraftOwnerLifetime(): DraftOwnerLifetime | null {
  const owner = syncDraftOwnerFromAuth();
  if (owner === null) return null;
  return {
    owner,
    transitionEpoch: ownerTransitionEpoch,
    appliedClears: appliedClearCount(),
  };
}

/** True iff `lifetime` is still the active owner with no intervening transition or clear. */
export function draftOwnerLifetimeCurrent(
  lifetime: DraftOwnerLifetime | null,
): boolean {
  if (lifetime === null) return false;
  const owner = syncDraftOwnerFromAuth();
  return (
    owner === lifetime.owner &&
    ownerTransitionEpoch === lifetime.transitionEpoch &&
    appliedClearCount() === lifetime.appliedClears
  );
}

/** Stable snapshot for `useSyncExternalStore` callers binding callbacks to the active owner. */
export function readDraftOwnerLifetimeSnapshot(): DraftOwnerLifetime | null {
  const owner = syncDraftOwnerFromAuth();
  if (owner === null) {
    cachedLifetimeSnapshot = null;
    return null;
  }
  const appliedClears = appliedClearCount();
  if (
    cachedLifetimeSnapshot !== null &&
    cachedLifetimeSnapshot.owner === owner &&
    cachedLifetimeSnapshot.transitionEpoch === ownerTransitionEpoch &&
    cachedLifetimeSnapshot.appliedClears === appliedClears
  ) {
    return cachedLifetimeSnapshot;
  }
  cachedLifetimeSnapshot = {
    owner,
    transitionEpoch: ownerTransitionEpoch,
    appliedClears,
  };
  return cachedLifetimeSnapshot;
}

/** Subscribe to task-draft owner transitions and applied clears. */
export function subscribeDraftOwnerLifetime(listener: () => void): () => void {
  lifetimeListeners.add(listener);
  const unsubClear = subscribeAppliedClear(listener);
  return () => {
    lifetimeListeners.delete(listener);
    unsubClear();
  };
}

/** True while an account-switch reset is clearing in-memory store state. */
export function isDraftOwnerResetting(): boolean {
  return resetting;
}

export function registerDraftOwnerParticipant(
  recordKey: ClaimableDraftRecordKey,
  participant: DraftOwnerParticipant,
): void {
  participants.set(recordKey, participant);
}

registerPhoneTaskDraftImageRootSource();

useAuthStore.subscribe(() => {
  syncDraftOwnerFromAuth();
});

/**
 * Narrow a persisted map to entries stamped with `owner` and strip the stamp.
 * Entries belonging to other accounts or without a stamp are skipped unread
 * and never decoded.
 */
export function ownerScopedEntries(
  map: unknown,
  owner: string,
): Record<string, unknown> {
  if (typeof map !== "object" || map === null || Array.isArray(map)) return {};
  const entries = new Map<string, unknown>();
  for (const [rawKey, value] of Object.entries(map)) {
    const parsed = parseStampedDraftKey(rawKey);
    if (parsed !== null && parsed.owner === owner) {
      entries.set(parsed.key, value);
    }
  }
  return Object.fromEntries(entries);
}

/** Stamp every defined entry in `entries` with `owner`. */
export function stampRecordEntries<T>(
  entries: Partial<Record<string, T>>,
  owner: string,
): Record<string, T> {
  const stamped = new Map<string, T>();
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) stamped.set(stampDraftKey(owner, key), value);
  }
  return Object.fromEntries(stamped);
}

/** Wrap a StateStorage so reads return `null` and writes/removes drop without an owner. */
export function ownerGatedStateStorage(inner: StateStorage): StateStorage {
  return {
    getItem: (name) => {
      if (syncDraftOwnerFromAuth() === null) return null;
      return inner.getItem(name);
    },
    setItem: (name, value) => {
      if (syncDraftOwnerFromAuth() === null) return;
      inner.setItem(name, value);
    },
    removeItem: (name) => {
      if (syncDraftOwnerFromAuth() === null) return;
      inner.removeItem(name);
    },
  };
}

let desktopClaimChain: Promise<void> = Promise.resolve();
const pendingDesktopClaimOwners = new Set<string>();

/**
 * Claim pre-update ownerless draft rows on desktop for `owner`.
 *
 * The composer record's `ownerlessClaim` is the single decision: it is saved
 * durably first through `saveOperation`. New-conversation and interview rows
 * are claimed only once that composer claim is durably confirmed for `owner`.
 */
export function claimOwnerlessDraftsOnDesktop(owner: string): void {
  const composerCopy = preferenceStorage.getRecord(COMPOSER_DRAFTS_KEY);
  const existing = isFieldRecord(composerCopy)
    ? recordOwnerlessClaim(composerCopy)
    : null;
  if (existing !== null && existing !== owner) return;
  if (pendingDesktopClaimOwners.has(owner)) return;
  pendingDesktopClaimOwners.add(owner);
  desktopClaimChain = desktopClaimChain
    .then(async () => {
      pendingDesktopClaimOwners.delete(owner);
      await runDesktopOwnerlessClaim(owner);
    })
    .catch(() => {
      pendingDesktopClaimOwners.delete(owner);
    });
}

async function runDesktopOwnerlessClaim(owner: string): Promise<void> {
  if (currentDraftOwner() !== owner) return;
  const anyUnstamped = [
    COMPOSER_DRAFTS_KEY,
    NEW_CONVERSATION_DRAFTS_KEY,
    INTERVIEW_DRAFTS_KEY,
  ].some((key) => {
    const copy = preferenceStorage.getRecord(key);
    return isFieldRecord(copy) && recordHasUnstampedDrafts(copy, key);
  });
  if (!anyUnstamped) return;
  const composerBefore = preferenceStorage.getRecord(COMPOSER_DRAFTS_KEY);
  const composerResult = await preferenceStorage.saveOperation(
    COMPOSER_DRAFTS_KEY,
    CURRENT_PERSIST_VERSION,
    {
      kind: "drafts-claim-ownerless",
      record: COMPOSER_DRAFTS_KEY,
      owner,
    },
  );
  if (!composerResult.saved || currentDraftOwner() !== owner) return;
  const composerAfter = preferenceStorage.getRecord(COMPOSER_DRAFTS_KEY);
  if (
    composerAfter !== composerBefore ||
    (isFieldRecord(composerBefore) &&
      recordHasUnstampedDrafts(composerBefore, COMPOSER_DRAFTS_KEY))
  ) {
    participants.get(COMPOSER_DRAFTS_KEY)?.rehydrate();
  }

  await Promise.all(
    ([NEW_CONVERSATION_DRAFTS_KEY, INTERVIEW_DRAFTS_KEY] as const).map(
      async (key) => {
        if (currentDraftOwner() !== owner) return;
        const before = preferenceStorage.getRecord(key);
        if (!isFieldRecord(before) || !recordHasUnstampedDrafts(before, key)) {
          return;
        }
        const result = await preferenceStorage.saveOperation(
          key,
          CURRENT_PERSIST_VERSION,
          {
            kind: "drafts-claim-ownerless",
            record: key,
            owner,
          },
        );
        if (result.saved && currentDraftOwner() === owner) {
          participants.get(key)?.rehydrate();
        }
      },
    ),
  );
}

function parsePhoneRecord(raw: string | null): PreferenceFieldRecord | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isFieldRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Establish or verify the phone's single ownerless-claim decision on the
 * composer record in `local`. Returns `true` only once the composer record
 * holds `ownerlessClaim === owner` in `local`.
 */
export function ensurePhoneComposerClaim(
  local: Storage,
  owner: string,
): boolean {
  try {
    const raw = local.getItem(COMPOSER_DRAFTS_KEY);
    const record = parsePhoneRecord(raw);
    if (raw !== null && record === null) return false;
    const existing = recordOwnerlessClaim(record);
    if (existing !== null && existing !== owner) return false;
    const next = applyDraftEntryOperation(record, {
      kind: "drafts-claim-ownerless",
      record: COMPOSER_DRAFTS_KEY,
      owner,
    });
    if (next !== null) {
      const version =
        typeof record?.version === "number"
          ? record.version
          : CURRENT_PERSIST_VERSION;
      local.setItem(COMPOSER_DRAFTS_KEY, JSON.stringify({ ...next, version }));
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Synchronously claim unstamped rows in a phone localStorage record once the
 * composer record's single decision belongs to `owner`.
 */
export function claimPhoneRecordIfDue(
  local: Storage,
  recordKey: typeof COMPOSER_DRAFTS_KEY | typeof NEW_CONVERSATION_DRAFTS_KEY,
  owner: string,
): void {
  try {
    const record = parsePhoneRecord(local.getItem(recordKey));
    if (record === null || !recordHasUnstampedDrafts(record, recordKey)) return;
    const existing = recordOwnerlessClaim(record);
    if (existing !== null && existing !== owner) return;
    if (!ensurePhoneComposerClaim(local, owner)) return;
    if (recordKey === COMPOSER_DRAFTS_KEY) return;
    const next = applyDraftEntryOperation(record, {
      kind: "drafts-claim-ownerless",
      record: recordKey,
      owner,
    });
    if (next === null) return;
    const version =
      typeof record.version === "number"
        ? record.version
        : CURRENT_PERSIST_VERSION;
    local.setItem(recordKey, JSON.stringify({ ...next, version }));
  } catch {
    // Storage unavailable or refused: leave rows untouched for the next load.
  }
}

/**
 * Merge a phone whole-record write for `owner` over `existingRaw`, keeping
 * every other account's raw undecoded rows, any unclaimed unstamped rows, and
 * non-draft fields such as `ownerlessClaim`.
 */
export function mergePhoneDraftRecordWrite(
  existingRaw: string | null,
  incomingRaw: string,
  owner: string,
  mapFields: readonly string[],
): string | null {
  const incoming = parsePhoneRecord(incomingRaw);
  if (incoming === null) return null;
  const existing = parsePhoneRecord(existingRaw);
  const existingState = isFieldRecord(existing?.state) ? existing.state : {};
  const incomingState = isFieldRecord(incoming.state) ? incoming.state : {};
  const mergedState: Record<string, PreferenceFieldValue> = {
    ...existingState,
    ...incomingState,
  };
  for (const field of mapFields) {
    const mergedMap = new Map<string, PreferenceFieldValue>();
    const prior = existingState[field];
    if (isFieldRecord(prior)) {
      for (const [key, value] of Object.entries(prior)) {
        if (parseStampedDraftKey(key)?.owner !== owner) {
          mergedMap.set(key, value);
        }
      }
    }
    const next = incomingState[field];
    if (isFieldRecord(next)) {
      for (const [key, value] of Object.entries(next)) {
        if (parseStampedDraftKey(key)?.owner === owner) {
          mergedMap.set(key, value);
        }
      }
    }
    mergedState[field] = Object.fromEntries(mergedMap);
  }
  return JSON.stringify({
    ...existing,
    ...incoming,
    state: mergedState,
  });
}

/**
 * Remove only `owner`'s stamped entries from a phone localStorage draft record,
 * removing the key itself only when nothing remains for other accounts or claims.
 */
export function removePhoneDraftRecordOwner(
  local: Storage,
  name: string,
  owner: string,
  mapFields: readonly string[],
): void {
  const existing = parsePhoneRecord(local.getItem(name));
  if (existing === null) return;
  const existingState = isFieldRecord(existing.state) ? existing.state : {};
  const nextState: Record<string, PreferenceFieldValue> = { ...existingState };
  let hasRemaining = recordOwnerlessClaim(existing) !== null;
  for (const field of mapFields) {
    const prior = existingState[field];
    if (!isFieldRecord(prior)) continue;
    const kept = new Map<string, PreferenceFieldValue>();
    for (const [key, value] of Object.entries(prior)) {
      if (parseStampedDraftKey(key)?.owner !== owner) {
        kept.set(key, value);
      }
    }
    if (kept.size > 0) hasRemaining = true;
    nextState[field] = Object.fromEntries(kept);
  }
  if (!hasRemaining) {
    local.removeItem(name);
  } else {
    local.setItem(name, JSON.stringify({ ...existing, state: nextState }));
  }
}

/**
 * Phone `StateStorage` wrapper for `new-conversation-drafts`: gates on an
 * active owner, claims pre-update rows under the composer decision on read,
 * and merges writes without dropping other accounts' raw rows.
 */
export function phoneNewConversationDraftStorage(local: Storage): StateStorage {
  const fields = ["draftPatchesByEpicId"] as const;
  return {
    getItem: (name) => {
      const owner = syncDraftOwnerFromAuth();
      if (owner === null) return null;
      claimPhoneRecordIfDue(local, NEW_CONVERSATION_DRAFTS_KEY, owner);
      return local.getItem(name);
    },
    setItem: (name, value) => {
      const owner = syncDraftOwnerFromAuth();
      if (owner === null) return;
      const merged = mergePhoneDraftRecordWrite(
        local.getItem(name),
        value,
        owner,
        fields,
      );
      if (merged !== null) local.setItem(name, merged);
    },
    removeItem: (name) => {
      const owner = syncDraftOwnerFromAuth();
      if (owner === null) return;
      removePhoneDraftRecordOwner(local, name, owner, fields);
    },
  };
}
