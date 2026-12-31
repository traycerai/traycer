import { create } from "zustand";
import { retiredInterviewDraftKeyPrefix } from "@/lib/persist/keys";
import type { DraftDocument } from "@traycer/protocol/host";
import {
  INTERVIEW_DRAFTS_KEY as INTERVIEW_RECORD_KEY,
  isStampedDraftKey,
  parseStampedDraftKey,
  recordHasUnstampedDrafts,
  recordOwnerlessClaim,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import {
  appLogger,
  describeLogError,
  describeLogErrorSummary,
} from "@/lib/logger";
import {
  interviewDraftKey,
  interviewDraftKeyPrefix,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import {
  claimOwnerlessDraftsOnDesktop,
  currentDraftOwner,
  ensurePhoneComposerClaim,
  mayMigratePhoneDrafts,
  registerDraftOwnerParticipant,
  syncDraftOwnerFromAuth,
} from "@/lib/persist/draft-owner";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { saveText, setRefusedTexts } from "@/lib/persist/phone-draft-commits";
import { phoneDraftLifetimeKey } from "@/lib/persist/phone-draft-lifetime";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { isWebApp } from "@/lib/mobile-app";
import {
  draftsServedByMainProcess,
  draftRecordKnown,
  hydrateWhenDraftRecordServed,
  sendDraftFieldEdits,
  servedDraftRecord,
} from "@/lib/persist/desktop-drafts";
import {
  adoptRetiredInterviewDrafts,
  safeDecode,
  storageKeys,
} from "@/lib/drafts/interview-draft-legacy";
import { interviewDraftBindingKey, mintDraftId } from "@/lib/drafts/draft-ids";
import {
  continuesDraftNumbering,
  givesWayToDraft,
  heldCloudRevision,
  parseDraftNumbering,
  parseSupersedesRevision,
  renumberedDraftFields,
  sameDraftNumbering,
  unsavedDraftFields,
  type DraftNumbering,
  type DraftRenumbering,
} from "@/lib/drafts/draft-numbering";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  writableChatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  notifyDraftLocalDelete,
  notifyDraftLocalEdit,
} from "@/lib/drafts/draft-local-edits";
import type { LandingDraftDeleteTarget } from "@traycer-clients/shared/landing-send-operations";
import {
  desktopLandingDraftAdmission,
  desktopLandingSends,
  recordDesktopDraftDelivery,
} from "@/lib/persist/landing-sends-port";

export interface StoredInterviewDraftAnswer {
  // Stable identity of the question that owned the interaction-time indices.
  // This full framing snapshot proves whether option indices remain exact.
  // Missing on legacy rows, which may restore labels visibly but cannot prove
  // exact selection.
  readonly questionIdentity?: string;
  // Legacy label snapshot, retained only so pre-index local rows can restore
  // their visible choices. It is never enough to manufacture exact evidence.
  readonly selected: ReadonlyArray<string>;
  // Interaction-time option identity. New rows always write indices; omitted
  // means an old label-only draft whose later settlement must be neutral.
  readonly selectedOptionIndices?: ReadonlyArray<number>;
  readonly otherText: string;
  readonly otherSelected: boolean;
}

export interface InterviewDraftPayload {
  readonly pageIndex: number;
  readonly answers: ReadonlyArray<StoredInterviewDraftAnswer>;
}

export interface StoredInterviewDraft extends InterviewDraftPayload {
  readonly draftId: string;
  readonly hostRevision: number;
  /**
   * The revision whose content is installed here, kept when `hostRevision` is
   * rebased onto an unseen cloud revision for a retry. Omitted when
   * `hostRevision` itself was installed or confirmed.
   */
  readonly installedHostRevision?: number | undefined;
  /** Who counts `hostRevision` ({@link DraftNumbering}). */
  readonly numberedBy?: "cloud" | undefined;
  /** The draft this one is a copy of, until its first save is acknowledged. */
  readonly supersedes?: string | undefined;
  /** The cloud's revision of `supersedes` that was copied, if known. */
  readonly supersedesRevision?: number | undefined;
  readonly lastTouchedAt: number;
  readonly generation: number;
  readonly syncedGeneration: number;
}

type StoredInterviewDrafts = Readonly<
  Partial<Record<string, StoredInterviewDraft>>
>;
/** Keyed by `chatDraftKey`: a chat's interviews in one task. */
type StoredInterviewDraftsByAddress = Readonly<
  Partial<Record<string, StoredInterviewDrafts>>
>;

interface InterviewDraftStore {
  readonly draftsByAddress: StoredInterviewDraftsByAddress;
  readonly saveDraft: (
    address: ChatDraftAddress,
    blockId: string,
    draft: InterviewDraftPayload,
  ) => void;
  readonly clearDraft: (address: ChatDraftAddress, blockId: string) => void;
  // Drop this chat's stored drafts whose block IDs are absent from
  // `keepBlockIds` (an authoritative snapshot's still-pending interviews).
  readonly pruneChatDrafts: (
    address: ChatDraftAddress,
    keepBlockIds: ReadonlySet<string>,
    target: LandingDraftDeleteTarget | null,
  ) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseStoredAnswer(value: unknown): StoredInterviewDraftAnswer | null {
  if (!isRecord(value) || !Array.isArray(value.selected)) return null;
  if (
    typeof value.otherText !== "string" ||
    typeof value.otherSelected !== "boolean"
  ) {
    return null;
  }
  return {
    questionIdentity:
      typeof value.questionIdentity === "string"
        ? value.questionIdentity
        : undefined,
    selected: value.selected.filter(
      (label): label is string => typeof label === "string",
    ),
    selectedOptionIndices: Array.isArray(value.selectedOptionIndices)
      ? value.selectedOptionIndices.filter(
          (index): index is number =>
            typeof index === "number" && Number.isInteger(index) && index >= 0,
        )
      : undefined,
    otherText: value.otherText,
    otherSelected: value.otherSelected,
  };
}

interface ParsedStoredDraft {
  readonly draft: StoredInterviewDraft;
  /**
   * The persisted row carried no id, so `draft.draftId` was minted while
   * reading it. The caller writes the row back so the id becomes the
   * persisted one - see `readAllStoredDraftsUnguarded`.
   */
  readonly mintedDraftId: boolean;
}

function parseStoredDraft(value: unknown): ParsedStoredDraft | null {
  if (
    !isRecord(value) ||
    typeof value.pageIndex !== "number" ||
    !Number.isFinite(value.pageIndex) ||
    !Array.isArray(value.answers)
  ) {
    return null;
  }
  const parsedAnswers = value.answers.map(parseStoredAnswer);
  if (parsedAnswers.some((answer) => answer === null)) return null;
  const storedId =
    typeof value.draftId === "string" && value.draftId.length > 0
      ? value.draftId
      : null;
  const hostRevision = nonNegative(value.hostRevision);
  return {
    mintedDraftId: storedId === null,
    draft: {
      pageIndex: Math.max(0, Math.trunc(value.pageIndex)),
      answers: parsedAnswers.filter(
        (answer): answer is StoredInterviewDraftAnswer => answer !== null,
      ),
      draftId: storedId ?? mintDraftId(),
      hostRevision,
      ...(typeof value.installedHostRevision === "number" &&
      Number.isFinite(value.installedHostRevision) &&
      value.installedHostRevision >= 0 &&
      value.installedHostRevision < hostRevision
        ? { installedHostRevision: value.installedHostRevision }
        : {}),
      ...parseDraftNumbering(value.numberedBy),
      ...(typeof value.supersedes === "string" && value.supersedes.length > 0
        ? { supersedes: value.supersedes }
        : {}),
      ...parseSupersedesRevision(value.supersedesRevision),
      lastTouchedAt: nonNegative(value.lastTouchedAt),
      // The mirror bookkeeping is PERSISTED (`writeStoredDraft` serializes
      // the whole row), so read it back. Resetting to 1/0 here made every
      // synced row dirty again on each storage event, and this window then
      // re-published it. A row that never carried the pair is genuinely
      // legacy and starts dirty exactly once.
      generation: countOrDefault(value.generation, 1),
      syncedGeneration: countOrDefault(value.syncedGeneration, 0),
    },
  };
}

function nonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

function countOrDefault(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : fallback;
}

// ── Prototype-safe map access ──────────────────────────────────────────────
// Address keys and blockIds are arbitrary strings (a malicious or accidental
// `"__proto__"`, `"constructor"`, …). All READS go through own-property checks
// so a special key can never resolve to an inherited value, and all WRITES
// rebuild via object-literal computed keys / `Object.fromEntries`, which create
// OWN properties (never invoke the `__proto__` setter), so no update can
// pollute `Object.prototype`.

function ownValue<T>(
  record: Readonly<Partial<Record<string, T>>>,
  key: string,
): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function selectInterviewDraft(
  draftsByAddress: StoredInterviewDraftsByAddress,
  address: ChatDraftAddress,
  blockId: string,
): StoredInterviewDraft | null {
  const chatDrafts = ownValue(draftsByAddress, chatDraftKey(address));
  if (chatDrafts === undefined) return null;
  return ownValue(chatDrafts, blockId) ?? null;
}

// ── Per-(task, chat, block) persistence ────────────────────────────────────
// Each draft is its own key so a write from one window never rewrites the whole
// map and erases another window's unrelated draft. The reactive
// `draftsByAddress` map below mirrors these keys for in-memory reads and
// cross-pane subscription.
//
// On the desktop the main process keeps them in one routed record, under
// `drafts` by the same `{task}:{chat}:{block}` key that follows the Local
// Storage prefix, each serialized on its own so a draft is kept whatever its
// shape; a write names its one entry. The web and the phone keep a Local
// Storage key per draft.

/** The desktop record's key. */
const INTERVIEW_DRAFTS_KEY = persistKey(STORE_KEYS.interviewDraft);

const draftsOnDesktop = draftsServedByMainProcess();

function claimPhoneInterviewDrafts(storage: Storage, owner: string): void {
  const prefix = interviewDraftKeyPrefix();
  const unstampedKeys = storageKeys(storage).filter(
    (key) =>
      key.startsWith(prefix) && !isStampedDraftKey(key.slice(prefix.length)),
  );
  if (unstampedKeys.length === 0) return;
  if (!ensurePhoneComposerClaim(storage, owner, INTERVIEW_RECORD_KEY)) return;
  for (const key of unstampedKeys) {
    const target = `${prefix}${stampDraftKey(owner, key.slice(prefix.length))}`;
    try {
      const raw = storage.getItem(key);
      if (raw !== null && storage.getItem(target) === null) {
        storage.setItem(target, raw);
      }
      storage.removeItem(key);
    } catch (error) {
      appLogger.warn("[interview-draft] ownerless draft move failed", {
        error: describeLogError(error),
      });
    }
  }
}

/** The draft keys a store holds for `owner`, with owner stamps stripped. */
function storedDraftEntries(
  owner: string,
): ReadonlyArray<readonly [string, string]> {
  const prefix = interviewDraftKeyPrefix();
  if (draftsOnDesktop) {
    const record = servedDraftRecord(INTERVIEW_DRAFTS_KEY);
    if (
      isFieldRecord(record) &&
      recordHasUnstampedDrafts(record, INTERVIEW_RECORD_KEY)
    ) {
      const claim = recordOwnerlessClaim(record);
      if (claim === null || claim === owner) {
        claimOwnerlessDraftsOnDesktop(owner);
      }
    }
    const state = isRecord(record) ? record.state : null;
    const drafts = isRecord(state) ? state.drafts : null;
    if (!isRecord(drafts)) return [];
    return Object.entries(drafts).flatMap(([suffix, raw]) => {
      if (typeof raw !== "string") return [];
      const parsed = parseStampedDraftKey(suffix);
      return parsed !== null && parsed.owner === owner
        ? [[`${prefix}${parsed.key}`, raw] as const]
        : [];
    });
  }
  return storageKeys(window.localStorage).flatMap((key) => {
    if (!key.startsWith(prefix)) return [];
    const parsed = parseStampedDraftKey(key.slice(prefix.length));
    if (parsed === null || parsed.owner !== owner) return [];
    const raw = window.localStorage.getItem(key);
    return raw === null ? [] : [[`${prefix}${parsed.key}`, raw] as const];
  });
}

/** The desktop record's entry for a draft key: what follows the prefix. */
function desktopEntryOf(key: string): string {
  return key.slice(interviewDraftKeyPrefix().length);
}

function parseStoredDraftJson(raw: string): ParsedStoredDraft | null {
  // Boundary: raw storage bytes are untrusted and can be malformed JSON. A
  // JSON.parse SyntaxError can echo a fragment of the offending input, and
  // that input is the user's own persisted interview answer text - use the
  // content-free summary (name + message length only), never the raw error.
  try {
    return parseStoredDraft(JSON.parse(raw));
  } catch (error) {
    appLogger.warn("[interview-draft] persisted draft JSON parse failed", {
      error: describeLogErrorSummary(error),
    });
    return null;
  }
}

function readAllStoredDrafts(): StoredInterviewDraftsByAddress {
  if (typeof window === "undefined") return {};
  const owner = syncDraftOwnerFromAuth();
  if (owner === null) return {};
  // Not known yet on the desktop: read once it is (`hydrateWhenDraftRecordServed`).
  if (draftsOnDesktop && !draftRecordKnown(INTERVIEW_DRAFTS_KEY)) return {};
  // Boundary: a disabled or inaccessible store (hardened embed, revoked
  // storage permission, private-mode quirks, ...) can throw on enumeration.
  // This runs at store construction (module init) and on every cross-window
  // storage event, so an uncaught throw here would crash the app before the
  // empty-state fallback below is ever reached.
  try {
    return readAllStoredDraftsUnguarded(owner);
  } catch (error) {
    appLogger.warn("[interview-draft] storage access failed during hydration", {
      error: describeLogError(error),
    });
    return {};
  }
}

// The block IDs actually persisted for `address`, read directly from storage
// rather than the in-memory mirror: a cross-window write can land in storage
// before its notice reaches this window's map, so a prune driven only by the
// mirror can miss it (see `pruneChatDrafts`).
function persistedBlockIdsForChat(
  address: ChatDraftAddress,
): ReadonlyArray<string> {
  if (typeof window === "undefined") return [];
  const owner = currentDraftOwner();
  if (owner === null) return [];
  try {
    const chatPrefix = `${interviewDraftKeyPrefix()}${chatDraftKey(address)}:`;
    const blockIds: string[] = [];
    for (const [key] of storedDraftEntries(owner)) {
      if (!key.startsWith(chatPrefix)) continue;
      const blockId = safeDecode(key.slice(chatPrefix.length));
      if (blockId !== null) blockIds.push(blockId);
    }
    return blockIds;
  } catch (error) {
    appLogger.warn("[interview-draft] storage access failed while pruning", {
      error: describeLogError(error),
    });
    return [];
  }
}

function readAllStoredDraftsUnguarded(
  owner: string,
): StoredInterviewDraftsByAddress {
  // On the desktop the retired rows move in the import's fold
  // (`importLegacyLocalStorage`).
  if (!draftsOnDesktop) {
    const storage = window.localStorage;
    if (
      storageKeys(storage).some((key) =>
        key.startsWith(retiredInterviewDraftKeyPrefix()),
      ) &&
      mayMigratePhoneDrafts(INTERVIEW_RECORD_KEY)
    )
      adoptRetiredInterviewDrafts(storage);
    claimPhoneInterviewDrafts(window.localStorage, owner);
  }
  const prefix = interviewDraftKeyPrefix();
  // Build in Maps (arbitrary string keys, no prototype chain), then materialize
  // via Object.fromEntries so even a `"__proto__"` id lands as an OWN property.
  const byAddress = new Map<string, Map<string, StoredInterviewDraft>>();
  for (const [key, raw] of storedDraftEntries(owner)) {
    const segments = key.slice(prefix.length).split(":");
    if (segments.length !== 3) continue;
    const [epicSegment, chatSegment, blockSegment] = segments;
    const epicId = safeDecode(epicSegment);
    const chatId = safeDecode(chatSegment);
    const blockId = safeDecode(blockSegment);
    if (epicId === null || chatId === null || blockId === null) continue;
    if (epicId.length === 0 || chatId.length === 0) continue;
    const address = { epicId, chatId };
    const parsed = parseStoredDraftJson(raw);
    if (parsed === null) continue;
    // Migrate a pre-id row in place. Keeping the minted id in memory only
    // let a second window mint a DIFFERENT id for the same row and publish
    // two host rows for one interview; the first window to read it fixes
    // the id in storage, and every later rehydration reads that one.
    if (parsed.mintedDraftId) writeStoredDraft(address, blockId, parsed.draft);
    const addressKey = chatDraftKey(address);
    const chatMap =
      byAddress.get(addressKey) ?? new Map<string, StoredInterviewDraft>();
    chatMap.set(blockId, parsed.draft);
    byAddress.set(addressKey, chatMap);
  }
  return Object.fromEntries(
    [...byAddress].map(([addressKey, chatMap]) => [
      addressKey,
      Object.fromEntries(chatMap),
    ]),
  );
}

function writeStoredDraft(
  address: ChatDraftAddress,
  blockId: string,
  draft: StoredInterviewDraft,
): void {
  if (typeof window === "undefined") return;
  const owner = currentDraftOwner();
  if (owner === null) return;
  const stampedSuffix = stampDraftKey(
    owner,
    desktopEntryOf(interviewDraftKey(address.epicId, address.chatId, blockId)),
  );
  if (draftsOnDesktop) {
    sendDraftFieldEdits(INTERVIEW_DRAFTS_KEY, [
      {
        kind: "set",
        path: ["drafts", stampedSuffix],
        value: JSON.stringify(draft),
      },
    ]);
    return;
  }
  const key = `${interviewDraftKeyPrefix()}${stampedSuffix}`;
  const text = JSON.stringify(draft);
  if (saveText(key, text)) refusedAnswers.delete(key);
  else if (draft.generation > draft.syncedGeneration)
    refusedAnswers.set(key, {
      owner,
      lifetime: window.localStorage.getItem(phoneDraftLifetimeKey),
      address,
      blockId,
      draft,
      text,
    });
  else {
    refusedAnswers.delete(key);
    // Its computer has this answer. An older one saved here would stand against
    // it after a reload as an edit made here.
    if (isWebApp()) window.localStorage.removeItem(key);
  }
  retryRefusedAnswers(owner);
}

interface RefusedAnswer {
  readonly owner: string;
  /** A clear of the local data ends it. */
  readonly lifetime: string | null;
  readonly address: ChatDraftAddress;
  readonly blockId: string;
  readonly draft: StoredInterviewDraft;
  readonly text: string;
}

/** By saved key, the answers that storage refused and no computer has. */
const refusedAnswers = new Map<string, RefusedAnswer>();

function refusedAnswersOf(owner: string): [string, RefusedAnswer][] {
  const lifetime = window.localStorage.getItem(phoneDraftLifetimeKey);
  return [...refusedAnswers].filter(
    ([, answer]) => answer.owner === owner && answer.lifetime === lifetime,
  );
}

function retryRefusedAnswers(owner: string): void {
  for (const [key, { text }] of refusedAnswersOf(owner))
    if (saveText(key, text)) refusedAnswers.delete(key);
  noteRefusedAnswers(owner);
}

function noteRefusedAnswers(owner: string): void {
  if (!isWebApp()) return;
  setRefusedTexts({
    source: "answer",
    owner,
    texts: refusedAnswersOf(owner).map(([key, { draft, text }]) => ({
      key,
      text,
      box: { id: key, content: answersAsText(draft), annotations: 0 },
    })),
    save: () => {
      if (currentDraftOwner() !== owner) return false;
      retryRefusedAnswers(owner);
      return true;
    },
  });
}

function answersAsText({ answers }: StoredInterviewDraft): JsonContent {
  return {
    type: "doc",
    content: answers
      .flatMap(({ selected, otherSelected, otherText }) =>
        otherSelected ? [...selected, otherText] : selected,
      )
      .filter((text) => text !== "")
      .map((text) => ({
        type: "paragraph",
        content: [{ type: "text", text }],
      })),
  };
}

function removeStoredDraft(address: ChatDraftAddress, blockId: string): void {
  if (typeof window === "undefined") return;
  const owner = currentDraftOwner();
  if (owner === null) return;
  const stampedSuffix = stampDraftKey(
    owner,
    desktopEntryOf(interviewDraftKey(address.epicId, address.chatId, blockId)),
  );
  if (draftsOnDesktop) {
    sendDraftFieldEdits(INTERVIEW_DRAFTS_KEY, [
      { kind: "delete", path: ["drafts", stampedSuffix] },
    ]);
    return;
  }
  const key = `${interviewDraftKeyPrefix()}${stampedSuffix}`;
  refusedAnswers.delete(key);
  noteRefusedAnswers(owner);
  try {
    window.localStorage.removeItem(key);
  } catch (error) {
    appLogger.warn("[interview-draft] persist clear failed", {
      error: describeLogError(error),
    });
  }
}

export const useInterviewDraftStore = create<InterviewDraftStore>()((set) => ({
  draftsByAddress: readAllStoredDrafts(),
  saveDraft: (address, blockId, draft) => {
    const addressKey = writableChatDraftKey(address);
    if (addressKey === null) return;
    let draftId = "";
    set((state) => {
      const existingChat = ownValue(state.draftsByAddress, addressKey);
      const current =
        existingChat === undefined
          ? undefined
          : ownValue(existingChat, blockId);
      draftId = current?.draftId ?? mintDraftId();
      const next: StoredInterviewDraft = {
        pageIndex: draft.pageIndex,
        answers: draft.answers,
        draftId,
        hostRevision: current?.hostRevision ?? 0,
        ...(current?.installedHostRevision !== undefined
          ? { installedHostRevision: current.installedHostRevision }
          : {}),
        numberedBy: current?.numberedBy,
        supersedes: current?.supersedes,
        supersedesRevision: current?.supersedesRevision,
        lastTouchedAt: Date.now(),
        generation: (current?.generation ?? 0) + 1,
        syncedGeneration: current?.syncedGeneration ?? 0,
      };
      writeStoredDraft(address, blockId, next);
      return {
        draftsByAddress: {
          ...state.draftsByAddress,
          [addressKey]: { ...existingChat, [blockId]: next },
        },
      };
    });
    notifyDraftLocalEdit(draftId);
  },
  clearDraft: (address, blockId) => {
    const addressKey = chatDraftKey(address);
    removeStoredDraft(address, blockId);
    set((state) => {
      const chatDrafts = ownValue(state.draftsByAddress, addressKey);
      if (chatDrafts === undefined || !Object.hasOwn(chatDrafts, blockId)) {
        return state;
      }
      const nextChatEntries = Object.entries(chatDrafts).filter(
        ([candidateBlockId]) => candidateBlockId !== blockId,
      );
      const otherChatEntries = Object.entries(state.draftsByAddress).filter(
        ([candidateKey]) => candidateKey !== addressKey,
      );
      if (nextChatEntries.length === 0) {
        return { draftsByAddress: Object.fromEntries(otherChatEntries) };
      }
      return {
        draftsByAddress: Object.fromEntries([
          ...otherChatEntries,
          [addressKey, Object.fromEntries(nextChatEntries)],
        ]),
      };
    });
  },
  pruneChatDrafts: (address, keepBlockIds, target) => {
    const addressKey = chatDraftKey(address);
    // Prune every PERSISTED key for this chat, not just the in-memory
    // mirror: a cross-window write can exist in localStorage before its
    // storage event updates `draftsByAddress`, and this authoritative
    // snapshot must still be able to remove it - otherwise the delayed event
    // later rehydrates a draft for an interview that already resolved. This
    // runs even when the chat has no in-memory entry yet.
    const held =
      ownValue(useInterviewDraftStore.getState().draftsByAddress, addressKey) ??
      {};
    [...new Set([...persistedBlockIdsForChat(address), ...Object.keys(held)])]
      .filter((blockId) => !keepBlockIds.has(blockId))
      .forEach((blockId) => settleInterviewDraft(address, blockId, target));
    set((state) => {
      const chatDrafts = ownValue(state.draftsByAddress, addressKey);
      if (chatDrafts === undefined) return state;
      const keptEntries = Object.entries(chatDrafts).filter(([blockId]) =>
        keepBlockIds.has(blockId),
      );
      if (keptEntries.length === Object.keys(chatDrafts).length) return state;
      const otherChatEntries = Object.entries(state.draftsByAddress).filter(
        ([candidateKey]) => candidateKey !== addressKey,
      );
      if (keptEntries.length === 0) {
        return { draftsByAddress: Object.fromEntries(otherChatEntries) };
      }
      return {
        draftsByAddress: Object.fromEntries([
          ...otherChatEntries,
          [addressKey, Object.fromEntries(keptEntries)],
        ]),
      };
    });
  },
}));

// Rebuild the in-memory map from the per-draft keys. Runs at construction (cold
// start) and again whenever another window mutates the shared storage.
export function rehydrateInterviewDraftsFromStorage(): void {
  const owner = currentDraftOwner();
  // What storage refused is only here: it says nothing about these.
  const refused = owner === null ? [] : refusedAnswersOf(owner);
  useInterviewDraftStore.setState({
    draftsByAddress: refused.reduce(
      (drafts, [, { address, blockId, draft }]) =>
        withStoredDraft(drafts, address, blockId, draft),
      readAllStoredDrafts(),
    ),
  });
  if (owner !== null) noteRefusedAnswers(owner);
}

// Cross-window synchronized authority: another window's write/clear (or a
// `localStorage.clear()`, which fires with `key === null`) reconciles this
// window's map so a duplicate live card stays in lockstep and can never
// re-persist a draft the other window just resolved. Same-window writes do not
// fire this event, so there is no self-trigger loop.
function handleInterviewDraftStorageEvent(event: StorageEvent): void {
  if (event.key !== null && !event.key.startsWith(interviewDraftKeyPrefix())) {
    return;
  }
  rehydrateInterviewDraftsFromStorage();
}

registerDraftOwnerParticipant(INTERVIEW_RECORD_KEY, {
  resetMemory: () => {
    useInterviewDraftStore.setState({ draftsByAddress: {} });
  },
  rehydrate: () => {
    rehydrateInterviewDraftsFromStorage();
  },
});

if (draftsOnDesktop) {
  // Another window's write or clear, or a Clear of the app's state, reaches
  // this window through the main process, as a storage event does on the web.
  preferenceStorage.subscribe(INTERVIEW_DRAFTS_KEY, () => {
    rehydrateInterviewDraftsFromStorage();
  });
  hydrateWhenDraftRecordServed(
    INTERVIEW_DRAFTS_KEY,
    rehydrateInterviewDraftsFromStorage,
  );
} else if (typeof window !== "undefined") {
  window.addEventListener("storage", handleInterviewDraftStorageEvent);
}

export function readInterviewDraftSnapshot(
  address: ChatDraftAddress,
  blockId: string,
): StoredInterviewDraft | null {
  return selectInterviewDraft(
    useInterviewDraftStore.getState().draftsByAddress,
    address,
    blockId,
  );
}

/** Drops answers that the person cleared, here and where they are saved. */
export function discardInterviewDraft(
  address: ChatDraftAddress,
  blockId: string,
): void {
  const held = readInterviewDraftSnapshot(address, blockId);
  // Before the draft goes: it is what leads to the computer it is for.
  if (held !== null) notifyDraftLocalDelete(held.draftId, null);
  useInterviewDraftStore.getState().clearDraft(address, blockId);
}

export function interviewDraftIsDirty(draftId: string): boolean {
  const found = findInterviewByDraftId(draftId);
  if (found === null) return false;
  return found.draft.generation > found.draft.syncedGeneration;
}

export function settleInterviewDraft(
  address: ChatDraftAddress,
  blockId: string,
  target: LandingDraftDeleteTarget | null,
): void {
  if (target !== null && desktopLandingSends()) {
    const owner = currentDraftOwner();
    const key = interviewDraftKey(address.epicId, address.chatId, blockId);
    const raw =
      owner === null
        ? undefined
        : storedDraftEntries(owner).find(([entry]) => entry === key)?.[1];
    const draft =
      (raw === undefined ? null : parseStoredDraftJson(raw)?.draft) ??
      readInterviewDraftSnapshot(address, blockId);
    if (draft !== null) {
      recordDesktopDraftDelivery({
        draftId: draft.draftId,
        target,
      });
      return;
    }
  }
  useInterviewDraftStore.getState().clearDraft(address, blockId);
}

function withStoredDraft(
  draftsByAddress: StoredInterviewDraftsByAddress,
  address: ChatDraftAddress,
  blockId: string,
  draft: StoredInterviewDraft,
): StoredInterviewDraftsByAddress {
  const addressKey = chatDraftKey(address);
  return {
    ...draftsByAddress,
    [addressKey]: {
      ...ownValue(draftsByAddress, addressKey),
      [blockId]: draft,
    },
  };
}

export function interviewDraftRememberSynced(
  draftId: string,
  hostRevision: number,
  collectedGeneration: number,
  numberedBy: DraftNumbering["numberedBy"],
): void {
  updateInterviewDraft(draftId, (current) => {
    const sameLine = continuesDraftNumbering(current, { numberedBy });
    const { installedHostRevision: previousInstalled, ...base } = current;
    const keepInstalled =
      sameLine &&
      hostRevision < current.hostRevision &&
      previousInstalled !== undefined;
    return {
      ...base,
      ...(keepInstalled
        ? { installedHostRevision: Math.max(previousInstalled, hostRevision) }
        : {}),
      // Never backward within one numbering: a document older than this is refused.
      hostRevision: sameLine
        ? Math.max(current.hostRevision, hostRevision)
        : hostRevision,
      numberedBy,
      supersedes: hostRevision > 0 ? undefined : current.supersedes,
      syncedGeneration:
        collectedGeneration >= current.generation
          ? current.generation
          : current.syncedGeneration,
    };
  });
}

/** Puts the draft into a place's numbering, with this device's answers kept. */
export function renumberInterviewDraft(
  draftId: string,
  renumbering: DraftRenumbering,
): void {
  updateInterviewDraft(draftId, (current) => {
    const installedHostRevision = sameDraftNumbering(current, renumbering)
      ? (current.installedHostRevision ?? current.hostRevision)
      : 0;
    const { installedHostRevision: _previous, ...base } = current;
    return {
      ...base,
      ...renumberedDraftFields(renumbering),
      ...unsavedDraftFields(current, renumbering),
      ...(renumbering.hostRevision > installedHostRevision
        ? { installedHostRevision }
        : {}),
    };
  });
}

/**
 * Gives the answers a new id, for one that can take no more saves. The first
 * save names the old draft, which it replaces. `null` when none is held.
 */
export function copyInterviewDraft(draftId: string): string | null {
  if (findInterviewByDraftId(draftId) === null) return null;
  const nextId = mintDraftId();
  updateInterviewDraft(draftId, (current) => {
    const { installedHostRevision: _cleared, ...base } = current;
    return {
      ...base,
      draftId: nextId,
      supersedes: draftId,
      supersedesRevision: heldCloudRevision(current),
      hostRevision: 0,
      generation: current.generation + 1,
    };
  });
  return nextId;
}

function updateInterviewDraft(
  draftId: string,
  update: (current: StoredInterviewDraft) => StoredInterviewDraft,
): void {
  const found = findInterviewByDraftId(draftId);
  if (found === null) return;
  useInterviewDraftStore.setState((state) => {
    const current = selectInterviewDraft(
      state.draftsByAddress,
      found.address,
      found.blockId,
    );
    if (current === null) return state;
    const next = update(current);
    writeStoredDraft(found.address, found.blockId, next);
    return {
      draftsByAddress: withStoredDraft(
        state.draftsByAddress,
        found.address,
        found.blockId,
        next,
      ),
    };
  });
}

export function applyInterviewHostDocument(document: DraftDocument): boolean {
  return applyInterviewHostDocumentChecked(document, undefined);
}

export function applyInterviewHostDocumentForOwner(
  document: DraftDocument,
  sessionOwner: string | null,
): boolean {
  return applyInterviewHostDocumentChecked(document, sessionOwner);
}

function applyInterviewHostDocumentChecked(
  document: DraftDocument & DraftNumbering,
  sessionOwner: string | null | undefined,
): boolean {
  if (document.kind !== "interview") return false;
  const owner = syncDraftOwnerFromAuth();
  if (owner === null) return false;
  if (sessionOwner !== undefined && owner !== sessionOwner) return false;
  if (desktopLandingDraftAdmission(document.draftId) !== "allowed")
    return false;
  const { epicId, chatId, blockId } = document.target;
  // A row is its interview in its chat in its task: a document that names no
  // task, or an empty one, has no row to land on. A row saved under an empty
  // task or chat would not survive the next load, which skips such keys.
  if (epicId === null || chatId === null || blockId === null) return false;
  const address = { epicId, chatId };
  if (writableChatDraftKey(address) === null) return false;
  const held = selectInterviewDraft(
    useInterviewDraftStore.getState().draftsByAddress,
    address,
    blockId,
  );
  if (held !== null && !interviewTakesDocument(held, document)) return false;
  useInterviewDraftStore.setState((state) => {
    const current = selectInterviewDraft(
      state.draftsByAddress,
      address,
      blockId,
    );
    if (current !== null && current.generation > current.syncedGeneration) {
      const installedHostRevision = sameDraftNumbering(current, document)
        ? (current.installedHostRevision ?? current.hostRevision)
        : 0;
      const { installedHostRevision: _previous, ...base } = current;
      const keep: StoredInterviewDraft = {
        ...base,
        draftId: document.draftId,
        hostRevision: document.revision,
        numberedBy: document.numberedBy,
        ...(document.revision > installedHostRevision
          ? { installedHostRevision }
          : {}),
      };
      writeStoredDraft(address, blockId, keep);
      return {
        draftsByAddress: withStoredDraft(
          state.draftsByAddress,
          address,
          blockId,
          keep,
        ),
      };
    }
    const next: StoredInterviewDraft = {
      pageIndex: document.portable.pageIndex,
      // Restore the interaction-time evidence, not just the labels: an
      // answer that arrives without indices is a genuinely legacy row, and
      // dropping them here would manufacture one out of an exact selection.
      answers: document.portable.answers.map((answer) => ({
        questionIdentity: answer.questionIdentity,
        selected: [...answer.selected],
        selectedOptionIndices:
          answer.selectedOptionIndices === undefined
            ? undefined
            : [...answer.selectedOptionIndices],
        otherText: answer.otherText,
        otherSelected: answer.otherSelected,
      })),
      draftId: document.draftId,
      hostRevision: document.revision,
      numberedBy: document.numberedBy,
      lastTouchedAt: document.lastTouchedAt,
      generation: current?.generation ?? 0,
      syncedGeneration: current?.generation ?? 0,
    };
    writeStoredDraft(address, blockId, next);
    return {
      draftsByAddress: withStoredDraft(
        state.draftsByAddress,
        address,
        blockId,
        next,
      ),
    };
  });
  return true;
}

/**
 * Two devices can each start a draft for one question, and each keeps its own
 * answers. Of one draft, no revision below the held one is installed.
 */
function interviewTakesDocument(
  held: StoredInterviewDraft,
  document: DraftDocument & DraftNumbering,
): boolean {
  if (!givesWayToDraft(held, document)) return false;
  return !(
    held.draftId === document.draftId &&
    sameDraftNumbering(held, document) &&
    document.revision > 0 &&
    held.hostRevision > document.revision
  );
}

export function applyInterviewHostDelete(draftId: string): void {
  const found = findInterviewByDraftId(draftId);
  if (found === null) return;
  useInterviewDraftStore.getState().clearDraft(found.address, found.blockId);
}

interface FoundInterviewDraft {
  readonly address: ChatDraftAddress;
  readonly blockId: string;
  readonly draft: StoredInterviewDraft;
}

export function heldInterviewDrafts(): ReadonlyArray<FoundInterviewDraft> {
  const out: FoundInterviewDraft[] = [];
  const draftsByAddress = useInterviewDraftStore.getState().draftsByAddress;
  for (const [addressKey, chatDrafts] of Object.entries(draftsByAddress)) {
    if (chatDrafts === undefined) continue;
    const address = chatDraftAddressFromKey(addressKey);
    if (address === null) continue;
    for (const [blockId, draft] of Object.entries(chatDrafts)) {
      if (draft === undefined) continue;
      out.push({ address, blockId, draft });
    }
  }
  return out;
}

export function collectInterviewDirtyWrites(): ReadonlyArray<FoundInterviewDraft> {
  return heldInterviewDrafts().filter(
    (found) => found.draft.generation > found.draft.syncedGeneration,
  );
}

export function dropInterviewAbsentFromList(
  hostId: string,
  listedIds: ReadonlySet<string>,
  boundHostByKey: ReadonlyMap<string, string>,
): void {
  for (const { address, blockId, draft } of heldInterviewDrafts()) {
    const boundHostId = boundHostByKey.get(
      interviewDraftBindingKey(address, blockId),
    );
    if (boundHostId === undefined || boundHostId !== hostId) continue;
    if (draft.generation > draft.syncedGeneration) continue;
    if (listedIds.has(draft.draftId)) continue;
    dropInterviewLocalMirror(draft.draftId);
  }
}

/**
 * List-absence drops host revision bookkeeping only. Answers stay put;
 * `applyInterviewHostDelete` is the authoritative content clear.
 */
function dropInterviewLocalMirror(draftId: string): void {
  const found = findInterviewByDraftId(draftId);
  if (found === null) return;
  if (
    found.draft.hostRevision === 0 &&
    found.draft.installedHostRevision === undefined
  ) {
    return;
  }
  const { installedHostRevision: _cleared, ...base } = found.draft;
  const next: StoredInterviewDraft = {
    ...base,
    hostRevision: 0,
  };
  writeStoredDraft(found.address, found.blockId, next);
  useInterviewDraftStore.setState((state) => ({
    draftsByAddress: withStoredDraft(
      state.draftsByAddress,
      found.address,
      found.blockId,
      next,
    ),
  }));
}

export function findInterviewByDraftId(
  draftId: string,
): FoundInterviewDraft | null {
  const draftsByAddress = useInterviewDraftStore.getState().draftsByAddress;
  for (const [addressKey, chatDrafts] of Object.entries(draftsByAddress)) {
    if (chatDrafts === undefined) continue;
    for (const [blockId, draft] of Object.entries(chatDrafts)) {
      if (draft === undefined || draft.draftId !== draftId) continue;
      const address = chatDraftAddressFromKey(addressKey);
      if (address !== null) return { address, blockId, draft };
    }
  }
  return null;
}
