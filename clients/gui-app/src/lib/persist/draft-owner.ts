import {
  PhoneDraftJournal,
  type PhoneDeleteSettlement,
  type UnsavedBox,
  phoneDraftLifetimeKey,
  availablePhoneDraftLifetime,
  phoneDraftChange,
  phoneComposerWriteIntent,
  withPhoneComposerWrite,
  phoneDraftRowKey,
  visibleComposerRow,
  listedReceiptId,
} from "./phone-draft-journal";
import {
  persistKey,
  STORE_KEYS,
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import {
  dropRefusedTexts,
  onUnsavedDraftsChange,
  refusedTextsOf,
  retryUnsavedDrafts,
  tellUnsavedDraftsChange,
} from "@/lib/persist/phone-draft-commits";
import { thisPage } from "@/lib/persist/draft-author";
import { isWebApp } from "@/lib/mobile-app";
import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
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
/** Whose sign-in ended in this page last, `null` while somebody is in. */
let leavingOwner: string | null = null;
let ownerTransitionEpoch = 0;
let cachedLifetimeSnapshot: DraftOwnerLifetime | null = null;
let transitioning = false;
// Undefined until phone persistence is installed. Null closes the store
// without preventing an auth transition or invalidation of a previous owner.
let phoneLifetime: string | null | undefined;
const journals = new Set<PhoneDraftJournal>();

function observePhoneClear(): void {
  if (phoneLifetime !== undefined) return;
  phoneLifetime = availablePhoneDraftLifetime();
  window.addEventListener("storage", (event) => {
    if (event.key === phoneDraftLifetimeKey || event.key === null)
      syncDraftOwnerFromAuth();
  });
}

let resetting = false;

function notifyLifetimeListeners(): void {
  for (const listener of [...lifetimeListeners]) listener();
}

/** Ends every journal, but one with work left when it `finishes` that alone. */
function letJournalsGo(finishes: boolean): void {
  for (const journal of journals) {
    if (finishes && journal.goOnAlone()) continue;
    journal.cancel();
    journals.delete(journal);
  }
}

/** Whose text the page would leave with once `next` is in, or nobody. */
function leavingAfter(next: string | null): string | null {
  return next === null ? (activeOwner ?? leavingOwner) : null;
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
    for (;;) {
      const token =
        phoneLifetime === undefined ? undefined : availablePhoneDraftLifetime();
      const next = token === null ? null : readAuthOwner();
      if (token === phoneLifetime && next === activeOwner) break;
      // Another tab can end the sign-in at any moment, so on the website what
      // was typed until then is still saved, for that account only.
      const finishes = isWebApp() && token !== null && token === phoneLifetime;
      phoneLifetime = token;
      changed = true;
      letJournalsGo(finishes);
      resetting = true;
      try {
        for (const participant of participants.values()) {
          participant.resetMemory();
        }
      } finally {
        resetting = false;
      }
      leavingOwner = leavingAfter(next);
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
    if (changed) {
      notifyLifetimeListeners();
      tellUnsavedDraftsChange();
    }
  }
}

/** What the page a person leaves through says and offers. */
export interface LeavingDrafts {
  /** Of the text of the person whose sign-in ended here last. */
  readonly state: "none" | "saving" | "refused";
  readonly boxes: readonly UnsavedBox[];
  /** Whether something of an earlier person is not saved either. Never what. */
  readonly othersUnsaved: boolean;
}

function leavingJournals(): readonly PhoneDraftJournal[] {
  return [...journals].filter(({ owner }) => owner === leavingOwner);
}

let leavingDrafts: LeavingDrafts = {
  state: "none",
  boxes: [],
  othersUnsaved: false,
};

/** The same object until something in it changes. */
export function readLeavingDrafts(): LeavingDrafts {
  const typed = leavingJournals().filter(
    (journal) => journal.unsavedBoxes().length > 0,
  );
  const texts = refusedTextsOf((owner) => owner === leavingOwner);
  const waits =
    texts.length > 0 || typed.some(({ refused }) => refused)
      ? "refused"
      : "saving";
  const next: LeavingDrafts = {
    state: typed.length + texts.length === 0 ? "none" : waits,
    boxes: [
      ...typed.flatMap((journal) => journal.unsavedBoxes()),
      ...texts.map(({ box }) => box),
    ],
    othersUnsaved:
      leavingOwner !== null &&
      (refusedTextsOf((owner) => owner !== leavingOwner).length > 0 ||
        [...journals].some(
          ({ owner, unsaved }) => unsaved && owner !== leavingOwner,
        )),
  };
  if (JSON.stringify(next) !== JSON.stringify(leavingDrafts))
    leavingDrafts = next;
  return leavingDrafts;
}

/** The person who leaves chose to go on without what they typed. */
export function discardLeavingDrafts(): void {
  for (const journal of leavingJournals()) journal.dropTypedEdits();
  if (leavingOwner !== null) dropRefusedTexts(leavingOwner);
  tellUnsavedDraftsChange();
}

function untilDrafts(done: () => boolean): Promise<void> {
  if (done()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = onUnsavedDraftsChange(() => {
      if (!done()) return;
      stop();
      resolve();
    });
  });
}

/** How long the page tries to save the clear of a message that was sent. */
const CLEARS_SAVED_WITHIN_MS = 1_000;

/**
 * Resolves once this page may go. It stays for typed text until that is saved
 * or its writer discards it, and for anything of an earlier person. A clear of
 * a sent message gets a short time: unsaved, the message shows again as a
 * draft, and is not sent again by itself.
 */
export async function leavingDraftsSettled(): Promise<void> {
  retryUnsavedDrafts();
  await untilDrafts(() => readLeavingDrafts().state === "none");
  retryUnsavedDrafts();
  await Promise.race([
    untilDrafts(() => !leavingJournals().some(({ unsaved }) => unsaved)),
    new Promise((resolve) => setTimeout(resolve, CLEARS_SAVED_WITHIN_MS)),
  ]);
  for (const journal of leavingJournals()) {
    if (journal.unsavedBoxes().length > 0) continue;
    journal.cancel();
    journals.delete(journal);
  }
  await untilDrafts(
    () =>
      refusedTextsOf(() => true).length === 0 &&
      ![...journals].some(({ unsaved }) => unsaved),
  );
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

let claimingPhoneDrafts = false;
const queuedPhoneClaims = new Set<number>();

/**
 * A first claim changes shared legacy state. Re-read it under the same
 * exclusive grant as Clear, with the original sign-in still current.
 */
export function mayMigratePhoneDrafts(
  recordKey: ClaimableDraftRecordKey,
): boolean {
  if (claimingPhoneDrafts) return true;
  observePhoneClear();
  const lifetime = captureDraftOwnerLifetime();
  if (lifetime === null) return false;
  const epoch = lifetime.transitionEpoch;
  if (queuedPhoneClaims.has(epoch)) return false;
  queuedPhoneClaims.add(epoch);
  const claim = (): void => {
    if (!draftOwnerLifetimeCurrent(lifetime)) return;
    claimingPhoneDrafts = true;
    try {
      for (const participant of participants.values()) {
        if (!draftOwnerLifetimeCurrent(lifetime)) break;
        participant.rehydrate();
      }
    } finally {
      claimingPhoneDrafts = false;
    }
  };
  const finished = () => {
    queuedPhoneClaims.delete(epoch);
  };
  void requireAccountStorageLock((turn) => {
    // A store's initial read can run before it registers. In that case
    // hold the grant through registration before rehydrating the stores.
    const migrate = () => turn("save", claim);
    if (!participants.has(recordKey)) return Promise.resolve().then(migrate);
    return migrate();
  }).then(finished, finished);
  return false;
}

/**
 * Establish or verify the phone's single ownerless-claim decision on the
 * composer record in `local`. Returns `true` only once the composer record
 * holds `ownerlessClaim === owner` in `local`.
 */
export function ensurePhoneComposerClaim(
  local: Storage,
  owner: string,
  recordKey: ClaimableDraftRecordKey,
): boolean {
  try {
    // A legacy tab can replace the entire by-task map including its
    // ownerless claim. Keep that one decision through the same Clear.
    const decision = recordMapStorageKey(COMPOSER_DRAFTS_KEY, "ownerlessClaim");
    const claimant = local.getItem(decision);
    if (claimant !== null && claimant !== owner) return false;
    const raw = local.getItem(COMPOSER_DRAFTS_KEY);
    const record = parsePhoneRecord(raw);
    if (raw !== null && record === null) return false;
    const existing = recordOwnerlessClaim(record);
    if (existing !== null && existing !== owner) return false;
    // A previous composer claim establishes ownership only. The caller
    // still needs the grant for the dependent record's read and mutation.
    if (!mayMigratePhoneDrafts(recordKey)) return false;
    if (claimant === null) local.setItem(decision, owner);
    if (
      existing === owner &&
      record !== null &&
      !recordHasUnstampedDrafts(record, COMPOSER_DRAFTS_KEY)
    )
      return true;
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
    if (record === null) return;
    const existing = recordOwnerlessClaim(record);
    if (!recordHasUnstampedDrafts(record, recordKey)) {
      // Backfill the decision and promote existing rows on the first
      // granted read of a record stamped by the earlier account writer.
      if (
        recordKey === COMPOSER_DRAFTS_KEY &&
        existing === owner &&
        local.getItem(recordMapStorageKey(recordKey, "ownerlessClaim")) === null
      )
        ensurePhoneComposerClaim(local, owner, recordKey);
      return;
    }
    if (existing !== null && existing !== owner) return;
    if (!ensurePhoneComposerClaim(local, owner, recordKey)) return;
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

function phoneEntries(
  record: PreferenceFieldRecord | null,
  field: string,
  owner: string,
): PreferenceFieldRecord {
  const map = isFieldRecord(record?.state) ? record.state[field] : null;
  if (!isFieldRecord(map)) return {};
  return Object.fromEntries(
    Object.entries(map).filter(
      ([key]) => parseStampedDraftKey(key)?.owner === owner,
    ),
  );
}

export function restoringPhoneDrafts(): boolean {
  return claimingPhoneDrafts;
}

interface ComposerRecovery {
  readonly movedFences: readonly {
    readonly from: string;
    readonly to: string;
  }[];
  readonly detached: readonly string[];
}

export interface PhoneDraftStorage extends StateStorage {
  readonly restore: PhoneDraftJournal["restore"];
  readonly stillObserved: (address: string) => boolean;
  readonly deleteListed: (
    row: { address: string; id: string; current: () => boolean },
    cleared: object,
    receipts: Record<string, object>,
  ) => false | { completion: Promise<boolean> };
  readonly keepUnsaved: () => boolean;
  /**
   * `read` only looks at what another browser tab saved. That tab finishes its
   * own save, and asking for the turn to help would make its next one wait for
   * this tab. What a crash left waits for the next save or the next page.
   */
  readonly onlyLooking: <T>(read: () => T) => T;
  readonly projectionOwner: () => string | null;
  readonly hydrated: (
    state: object,
    recovery: ComposerRecovery | null,
    pending: ReadonlySet<string>,
  ) => void;
  /** The rows whose version of the computer's is not saved yet ({@link holdBack}). */
  readonly heldBack: () => ReadonlySet<string>;
  readonly saveHeldBack: (save: () => void) => void;
  readonly blocked: (id: string) => boolean;
  readonly replacementIfRetired: (id: string) => string | null;
  readonly settle: (
    id: string,
    settlement: PhoneDeleteSettlement,
    done: () => void,
  ) => void;
}

/**
 * Whether saving `entry` would write a text for the sake of a caret, a title
 * or an older version of the computer's, with nothing typed in this browser tab
 * since the row was `saved`. What it holds of the row can be old by then. The
 * person's own acts save: a send, a clear, a new draft. So do the computer's
 * delete, its later version of a row that holds nothing unsent, its word that
 * it has an unsent text, which this tab then sent itself, and the revision it
 * gave an earlier text of this page while the person typed on.
 */
function savesNoEditOfThisTab(
  { field, key, bytes }: SavedEntry,
  saved: string | null,
): boolean {
  const row = savedDraftRow(bytes, field, key);
  if (row === null) return false;
  const before = savedDraftRow(saved, field, key);
  if (editsHere(row) > editsHere(before)) return false;
  const sameDraft = before !== null && before.draftId === row.draftId;
  if (phoneComposerWriteIntent() !== "host")
    return sameDraft && !namesOwnRow(row, before);
  if (isLaterFromComputer(row, before) || countsOwnText(row, before))
    return false;
  if (before === null) return true;
  if (!sameDraft) return row.draftId !== null;
  return !(
    before.generation !== before.syncedGeneration &&
    row.generation === row.syncedGeneration &&
    JSON.stringify(before.content) === JSON.stringify(row.content)
  );
}

/**
 * Whether `row` gives a name to the text this browser tab typed and saved. The
 * box learns its chat's name only once that text made the row.
 */
function namesOwnRow(
  row: PreferenceFieldRecord,
  before: PreferenceFieldRecord,
): boolean {
  return (
    before.editedBy === thisPage() &&
    JSON.stringify(row.content) === JSON.stringify(before.content) &&
    ["chatTitle", "epicTitle"].some(
      (title) => before[title] === null && row[title] !== null,
    )
  );
}

/**
 * Whether `row` only counts on from a later revision of the computer's. Another
 * tab reads there what an unsent text was typed on top of.
 */
function countsOwnText(
  row: PreferenceFieldRecord,
  before: PreferenceFieldRecord | null,
): boolean {
  return (
    before !== null &&
    before.draftId === row.draftId &&
    before.editedBy === thisPage() &&
    row.editedBy === thisPage() &&
    JSON.stringify(before.edits) === JSON.stringify(row.edits) &&
    hostRevisionOf(row) > hostRevisionOf(before)
  );
}

/** Whether `row` is the computer's, and later than all that `before` holds. */
function isLaterFromComputer(
  row: PreferenceFieldRecord,
  before: PreferenceFieldRecord | null,
): boolean {
  if (hostRevisionOf(row) === 0 || row.generation !== row.syncedGeneration)
    return false;
  // A box never used here, or emptied by a send, holds nothing to compare.
  if (before === null || before.draftId === null) return true;
  return (
    before.generation === before.syncedGeneration &&
    JSON.stringify(before.edits) === JSON.stringify(row.edits) &&
    // Another draft is the one the computer made of this one. It has revisions
    // of its own, as the cloud's count has.
    (before.draftId !== row.draftId ||
      before.numberedBy !== row.numberedBy ||
      hostRevisionOf(row) > hostRevisionOf(before))
  );
}

function hostRevisionOf(row: PreferenceFieldRecord): number {
  return typeof row.hostRevision === "number" ? row.hostRevision : 0;
}

function editsHere(row: PreferenceFieldRecord | null): number {
  const edits = row?.edits;
  const count = isFieldRecord(edits) ? edits[thisPage()] : 0;
  return typeof count === "number" ? count : 0;
}

/** A row of the boxes on the website, and null for any other record. */
function savedDraftRow(
  bytes: string | null,
  field: string,
  key: string,
): PreferenceFieldRecord | null {
  if (!isWebApp() || field !== "drafts") return null;
  const map = parsePhoneRecord(bytes)?.state;
  const rows = isFieldRecord(map) ? map[field] : null;
  const row = isFieldRecord(rows) ? rows[key] : null;
  return isFieldRecord(row) ? row : null;
}

interface SavedEntry {
  readonly field: string;
  readonly key: string;
  readonly bytes: string;
}

/** Compare live edits with the decoded projection, but compare deletions with
 * the actual durable bytes. Hydration normalizes rows, including resetEpoch. */
export function phoneDraftStorage(
  local: Storage,
  recordKey: typeof COMPOSER_DRAFTS_KEY | typeof NEW_CONVERSATION_DRAFTS_KEY,
  fields: readonly string[],
  beforeRead: (() => void) | null,
): PhoneDraftStorage {
  observePhoneClear();
  let observed = new Map<string, string>();
  let projected = new Map<string, SavedEntry>();
  let lastRead = new Map<string, string>();
  const aliases = new Map<string, string[]>();
  const detached = new Set<string>();
  let active: DraftOwnerLifetime | null = null;
  let journal: PhoneDraftJournal | null = null;
  // By row, what the storage held when the computer's version came.
  const heldBack = new Map<string, { key: string; before: string | null }>();
  let savingHeldBack = false;
  let heldAtRead = false;
  let looking = false;
  let projectionCount = 0;
  let projectionEpoch = ownerTransitionEpoch;

  function bind(lifetime: DraftOwnerLifetime): PhoneDraftJournal {
    if (active === lifetime && journal !== null) return journal;
    if (journal?.goesOnAlone === false) journal.cancel();
    active = lifetime;
    observed = new Map();
    projected = new Map();
    aliases.clear();
    detached.clear();
    heldBack.clear();
    journal = new PhoneDraftJournal({
      local,
      name: recordKey,
      owner: lifetime.owner,
      fields,
      admitted: () => readDraftOwnerLifetimeSnapshot() === lifetime,
      refresh: () => {
        const now = readDraftOwnerLifetimeSnapshot();
        // Edits that outlived their sign-in are shown if the person is back.
        if (now?.owner !== lifetime.owner) return;
        const prior = claimingPhoneDrafts;
        claimingPhoneDrafts = true;
        try {
          const before = projectionCount;
          participants.get(recordKey)?.rehydrate();
          // The persistence middleware can swallow a synchronous read error.
          // A returned call alone does not prove that it merged the rows.
          if (
            projectionCount === before &&
            readDraftOwnerLifetimeSnapshot() === now
          )
            throw new Error("Draft recovery could not refresh the editor");
        } finally {
          claimingPhoneDrafts = prior;
        }
      },
    });
    journals.add(journal);
    return journal;
  }

  function entries(owner: string, record: PreferenceFieldRecord | null) {
    const rows = new Map<string, SavedEntry>();
    for (const field of fields) {
      for (const [key, value] of Object.entries(
        phoneEntries(record, field, owner),
      )) {
        const id = phoneDraftRowKey(recordKey, owner, field, key);
        rows.set(id, {
          field,
          key,
          bytes: JSON.stringify({ state: { [field]: { [key]: value } } }),
        });
      }
    }
    return rows;
  }

  function readRows(owner: string) {
    const legacy = entries(owner, parsePhoneRecord(local.getItem(recordKey)));
    const rows = new Map<string, string>();
    for (const [key, value] of legacy) {
      rows.set(key, value.bytes);
      // An old tab can still replace the whole legacy record. Preserve
      // every claimed row in its owner slot before releasing the grant.
      if (
        claimingPhoneDrafts &&
        recordKey === COMPOSER_DRAFTS_KEY &&
        local.getItem(persistKey(STORE_KEYS.composerDraft)) === null &&
        local.getItem(key) === null
      )
        local.setItem(key, value.bytes);
    }
    const prefix = recordMapStoragePrefix(
      recordMapStorageKey(recordKey, owner),
    );
    for (let i = 0; i < local.length; i++) {
      const key = local.key(i);
      if (key === null || !key.startsWith(prefix)) continue;
      const value = local.getItem(key);
      if (value === "null") rows.delete(key);
      else if (value !== null) rows.set(key, value);
    }
    return rows;
  }

  function projectRows(rows: Map<string, string>, owner: string) {
    const maps = new Map(
      fields.map((field) => [field, new Map<string, PreferenceFieldValue>()]),
    );
    const listings = new Map<string, PreferenceFieldValue>();
    function collectListing(key: string, value: PreferenceFieldValue): boolean {
      const listed = listedReceiptId(owner, key, value);
      if (listed === null || !isFieldRecord(value)) return false;
      if (value.settled !== true)
        listings.set(stampDraftKey(owner, listed), value);
      return true;
    }
    for (const [id, raw] of rows) {
      const row = parsePhoneRecord(raw);
      for (const [field, map] of maps) {
        for (const [key, value] of Object.entries(
          phoneEntries(row, field, owner),
        )) {
          if (id !== phoneDraftRowKey(recordKey, owner, field, key)) continue;
          const composer =
            recordKey === COMPOSER_DRAFTS_KEY && field === "drafts";
          if (composer && collectListing(key, value)) continue;
          const visible = composer
            ? visibleComposerRow(local, owner, key, raw)
            : raw;
          if (visible === raw) {
            map.set(key, value);
            continue;
          }
          // Future edits and Undo must compare the bytes the editor saw.
          rows.set(id, visible);
          map.set(
            key,
            phoneEntries(parsePhoneRecord(visible), field, owner)[key],
          );
        }
      }
    }
    for (const [key, value] of listings)
      maps.get("pendingSubmittedDraftDeletes")?.set(key, value);
    return maps;
  }

  /**
   * The computer's version of a row that this page did not type is saved only
   * once the box is quiet. It can be what another page types there now, which
   * the browser does not show this page yet, and that page's saves would have
   * to wait for this one.
   */
  function holdBack(id: string, { field, key, bytes }: SavedEntry): boolean {
    if (savingHeldBack) return false;
    if (phoneComposerWriteIntent() !== "host" && !heldBack.has(id))
      return false;
    const saved = observed.get(id) ?? null;
    const row = savedDraftRow(bytes, field, key);
    const before = savedDraftRow(saved, field, key);
    if (
      row === null ||
      editsHere(row) > editsHere(before) ||
      before?.editedBy === thisPage() ||
      !isLaterFromComputer(row, before)
    )
      return false;
    heldBack.set(id, { key, before: saved });
    return true;
  }

  /** The next edit is made on top of what this tab saved or read last. */
  function keepRowsNotTypedHere(current: Map<string, SavedEntry>): void {
    for (const [id, entry] of current) {
      if (
        !holdBack(id, entry) &&
        !savesNoEditOfThisTab(entry, observed.get(id) ?? null)
      )
        continue;
      const prior = projected.get(id);
      if (prior === undefined) current.delete(id);
      else current.set(id, prior);
    }
  }

  function changedEntries(current: Map<string, SavedEntry>) {
    const changes = [];
    for (const [id, entry] of current) {
      const prior = projected.get(id);
      if (prior?.bytes === entry.bytes && !detached.has(id)) continue;
      const previous = observed.get(id) ?? null;
      if (
        detached.has(id) &&
        prior?.bytes === entry.bytes &&
        (local.getItem(id) ?? previous) !== previous
      )
        continue;
      changes.push(
        phoneDraftChange(entry, entry.bytes, previous, prior?.bytes ?? null),
      );
    }
    for (const [id, entry] of projected) {
      if (current.has(id)) continue;
      changes.push(
        phoneDraftChange(entry, null, observed.get(id) ?? null, entry.bytes),
      );
    }
    return changes;
  }

  function save(raw: string | null): void {
    const epoch = projectionEpoch;
    const lifetime = readDraftOwnerLifetimeSnapshot();
    if (
      lifetime === null ||
      epoch !== ownerTransitionEpoch ||
      isDraftOwnerResetting()
    )
      return;
    const incoming = parsePhoneRecord(raw);
    if (raw !== null && incoming === null) return;
    const { owner } = lifetime;
    const storage = bind(lifetime);
    const current = entries(owner, incoming);
    keepRowsNotTypedHere(current);
    const changes = changedEntries(current);
    if (!changes.length) return;
    storage.stage(changes);
    for (const change of changes) {
      const key = phoneDraftRowKey(recordKey, owner, change.field, change.key);
      if (change.value === null) observed.delete(key);
      else observed.set(key, change.value);
      detached.delete(key);
      heldBack.delete(key);
    }
    projected = current;
    storage.flush();
  }

  return {
    stillObserved: (address) => {
      const lifetime = readDraftOwnerLifetimeSnapshot();
      if (!lifetime || lifetime !== active || !journal) return false;
      const { owner } = lifetime;
      const key = stampDraftKey(owner, address);
      const row = phoneDraftRowKey(recordKey, owner, "drafts", key);
      const prior = observed.get(row);
      return prior !== undefined && journal.stillObserved(key, prior);
    },
    deleteListed: ({ address, id, current }, cleared, receipts) => {
      const lifetime = readDraftOwnerLifetimeSnapshot();
      if (!lifetime || lifetime !== active || !journal) return false;
      const key = stampDraftKey(lifetime.owner, address);
      const prior = observed.get(
        phoneDraftRowKey(recordKey, lifetime.owner, "drafts", key),
      );
      return (
        !!prior &&
        journal.deleteListed({ key, id, prior }, cleared, receipts, current)
      );
    },
    restore: (address, scope, build, guards) => {
      const lifetime = readDraftOwnerLifetimeSnapshot();
      if (!lifetime || !guards.current()) return "refused";
      return bind(lifetime).restore(address, scope, build, guards);
    },
    // A storage event can arrive after serialization starts. If the owner
    // read resets the store, the caller still holds the pre-reset snapshot.
    projectionOwner: () => {
      const epoch = ownerTransitionEpoch;
      const owner = currentDraftOwner();
      projectionEpoch = epoch;
      return epoch === ownerTransitionEpoch ? owner : null;
    },
    onlyLooking: (read) => {
      looking = true;
      try {
        return read();
      } finally {
        looking = false;
      }
    },
    // An ungranted read must not replace an in-memory edit with older bytes.
    keepUnsaved: () =>
      heldAtRead && active === readDraftOwnerLifetimeSnapshot(),
    getItem: () => {
      const lifetime = readDraftOwnerLifetimeSnapshot();
      if (lifetime === null) return null;
      const { owner } = lifetime;
      const storage = bind(lifetime);
      beforeRead?.();
      claimPhoneRecordIfDue(local, recordKey, owner);
      let rows = readRows(owner);
      const queued = storage.unsaved;
      heldAtRead = queued && !claimingPhoneDrafts;
      if (
        storage.recover(rows, claimingPhoneDrafts, looking) ||
        (queued && claimingPhoneDrafts)
      )
        rows = readRows(owner);
      lastRead = rows;
      const maps = projectRows(rows, owner);
      const state = Object.fromEntries(
        [...maps].map(([field, rows]) => [field, Object.fromEntries(rows)]),
      );
      return JSON.stringify({ version: CURRENT_PERSIST_VERSION, state });
    },
    heldBack: () => {
      const lifetime = readDraftOwnerLifetimeSnapshot();
      const keys = new Set<string>();
      if (lifetime === null || lifetime !== active) return keys;
      for (const [id, { key, before }] of heldBack) {
        const parsed = parseStampedDraftKey(key);
        if ((lastRead.get(id) ?? null) === before && parsed !== null)
          keys.add(parsed.key);
        else heldBack.delete(id);
      }
      return keys;
    },
    saveHeldBack: (save) => {
      savingHeldBack = true;
      try {
        withPhoneComposerWrite("host", save);
      } finally {
        savingHeldBack = false;
        heldBack.clear();
      }
    },
    hydrated: (state, recovery, pending) => {
      const lifetime = readDraftOwnerLifetimeSnapshot();
      if (lifetime === null) return;
      const owner = lifetime.owner;
      bind(lifetime).projectionInstalled(pending);
      projectionCount++;
      observed = lastRead;
      const prior = projected;
      projected = entries(owner, parsePhoneRecord(JSON.stringify({ state })));
      // The storage does not have what the box shows of these.
      for (const id of heldBack.keys()) {
        const row = prior.get(id);
        if (row === undefined) projected.delete(id);
        else projected.set(id, row);
      }
      // Hash settlement edits the still-visible document, even when the
      // durable row advanced under it while the image was being prepared.
      for (const key of pending) {
        const id = phoneDraftRowKey(
          recordKey,
          owner,
          recovery === null ? "draftPatchesByEpicId" : "drafts",
          stampDraftKey(owner, key),
        );
        const base = projected.get(id);
        if (base !== undefined) observed.set(id, base.bytes);
      }
      aliases.clear();
      detached.clear();
      if (recovery === null) return;
      for (const key of recovery.detached)
        detached.add(
          phoneDraftRowKey(
            recordKey,
            owner,
            "drafts",
            stampDraftKey(owner, key),
          ),
        );
      for (const { from, to } of recovery.movedFences)
        aliases.set(to, [...(aliases.get(to) ?? []), from]);
    },
    blocked: (id) => {
      const lifetime = readDraftOwnerLifetimeSnapshot();
      return lifetime !== null && bind(lifetime).blocked(id);
    },
    replacementIfRetired: (id) => {
      const lifetime = readDraftOwnerLifetimeSnapshot();
      if (lifetime === null) return null;
      const storage = bind(lifetime);
      return storage.blocked(id) ? storage.replacement(id) : null;
    },
    settle: (id, settlement, done) => {
      const lifetime = readDraftOwnerLifetimeSnapshot();
      if (lifetime === null) return;
      bind(lifetime).settle(id, settlement, aliases.get(id) ?? [], () => {
        if (readDraftOwnerLifetimeSnapshot() !== lifetime) return;
        const key = phoneDraftRowKey(
          recordKey,
          lifetime.owner,
          "pendingSubmittedDraftDeletes",
          stampDraftKey(lifetime.owner, id),
        );
        projected.delete(key);
        observed.delete(key);
        aliases.delete(id);
        done();
      });
    },
    setItem: (_, value) => save(value),
    removeItem: () => save(null),
  };
}

export function phoneNewConversationDraftStorage(
  local: Storage,
): PhoneDraftStorage {
  return phoneDraftStorage(
    local,
    NEW_CONVERSATION_DRAFTS_KEY,
    ["draftPatchesByEpicId"],
    null,
  );
}
