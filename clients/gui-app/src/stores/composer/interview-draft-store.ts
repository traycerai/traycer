import { create } from "zustand";
import type { DraftDocument } from "@traycer/protocol/host";
import {
  appLogger,
  describeLogError,
  describeLogErrorSummary,
} from "@/lib/logger";
import {
  interviewDraftKey,
  interviewDraftKeyPrefix,
  retiredInterviewDraftKeyPrefix,
} from "@/lib/persist";
import { interviewDraftBindingKey, mintDraftId } from "@/lib/drafts/draft-ids";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  writableChatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import { notifyDraftLocalEdit } from "@/lib/drafts/draft-local-edits";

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
  return {
    mintedDraftId: storedId === null,
    draft: {
      pageIndex: Math.max(0, Math.trunc(value.pageIndex)),
      answers: parsedAnswers.filter(
        (answer): answer is StoredInterviewDraftAnswer => answer !== null,
      ),
      draftId: storedId ?? mintDraftId(),
      hostRevision: nonNegative(value.hostRevision),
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

// ── Per-(task, chat, block) localStorage persistence ───────────────────────
// Each draft is its own key so a write from one window never rewrites the whole
// map and erases another window's unrelated draft. The reactive
// `draftsByAddress` map below mirrors these keys for in-memory reads and
// cross-pane subscription.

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

function safeDecode(value: string): string | null {
  // Boundary: a hand-tampered key segment can be a malformed percent-encoding.
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function storageKeys(): ReadonlyArray<string> {
  const keys: string[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key !== null) keys.push(key);
  }
  return keys;
}

function readAllStoredDrafts(): StoredInterviewDraftsByAddress {
  if (typeof window === "undefined") return {};
  // Boundary: a disabled or inaccessible store (hardened embed, revoked
  // storage permission, private-mode quirks, ...) can throw on enumeration.
  // This runs at store construction (module init) and on every cross-window
  // storage event, so an uncaught throw here would crash the app before the
  // empty-state fallback below is ever reached.
  try {
    return readAllStoredDraftsUnguarded();
  } catch (error) {
    appLogger.warn(
      "[interview-draft] localStorage access failed during hydration",
      { error: describeLogError(error) },
    );
    return {};
  }
}

// The block IDs actually persisted for `address`, read directly from
// localStorage rather than the in-memory mirror: a cross-window write can
// land in storage before its `storage` event reaches this window's map, so a
// prune driven only by the mirror can miss it (see `pruneChatDrafts`).
function persistedBlockIdsForChat(
  address: ChatDraftAddress,
): ReadonlyArray<string> {
  if (typeof window === "undefined") return [];
  try {
    const chatPrefix = `${interviewDraftKeyPrefix()}${chatDraftKey(address)}:`;
    const blockIds: string[] = [];
    for (const key of storageKeys()) {
      if (!key.startsWith(chatPrefix)) continue;
      const blockId = safeDecode(key.slice(chatPrefix.length));
      if (blockId !== null) blockIds.push(blockId);
    }
    return blockIds;
  } catch (error) {
    appLogger.warn(
      "[interview-draft] localStorage access failed while pruning",
      { error: describeLogError(error) },
    );
    return [];
  }
}

/**
 * Moves each retired per-(chat, block) key onto its task's key and removes
 * it. A row moves under the task it names (`targetEpicId`, dropped from the
 * value: the key holds it). A row that names no task, or does not parse, is
 * deleted: the mirror never published it and nothing listed it (Tanveer's
 * ruling, 30 Nov 2026). A row already saved under its task, chat and block
 * stays and the retired row is dropped, so a second run, or a second window
 * doing the same at once, changes nothing that moved, and a row an older build
 * wrote after a downgrade moves on the next upgrade. Retired keys are what an
 * older build reads, so it never sees, and never overwrites, the moved rows.
 */
function adoptRetiredInterviewDrafts(): void {
  const prefix = retiredInterviewDraftKeyPrefix();
  for (const key of storageKeys()) {
    if (key.startsWith(prefix)) adoptRetiredInterviewDraft(key, prefix);
  }
}

/**
 * One retired row, on the rule at `adoptLegacyComposerDrafts`: its key is
 * removed once the row has landed under its task or is deliberately dropped.
 * A write storage refuses leaves the retired key for the next load, and the
 * load goes on to the other rows and to the saved ones. The row is read once,
 * so its task and its answers come from the same value.
 */
function adoptRetiredInterviewDraft(key: string, prefix: string): void {
  const suffix = key.slice(prefix.length);
  const separatorIndex = suffix.indexOf(":");
  const chatId =
    separatorIndex <= 0 ? null : safeDecode(suffix.slice(0, separatorIndex));
  const blockId =
    separatorIndex <= 0 ? null : safeDecode(suffix.slice(separatorIndex + 1));
  try {
    const raw = window.localStorage.getItem(key);
    const epicId = retiredRowTask(raw);
    if (
      raw !== null &&
      chatId !== null &&
      blockId !== null &&
      epicId !== null
    ) {
      const target = interviewDraftKey(epicId, chatId, blockId);
      if (window.localStorage.getItem(target) === null) {
        window.localStorage.setItem(target, withoutTask(raw));
      }
    }
    window.localStorage.removeItem(key);
  } catch (error) {
    appLogger.warn("[interview-draft] retired draft move failed", {
      error: describeLogError(error),
    });
  }
}

function retiredRowTask(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) return null;
    return typeof value.targetEpicId === "string" &&
      value.targetEpicId.length > 0
      ? value.targetEpicId
      : null;
  } catch {
    return null;
  }
}

function withoutTask(raw: string): string {
  const value: unknown = JSON.parse(raw);
  return isRecord(value)
    ? JSON.stringify(
        Object.fromEntries(
          Object.entries(value).filter(([field]) => field !== "targetEpicId"),
        ),
      )
    : raw;
}

function readAllStoredDraftsUnguarded(): StoredInterviewDraftsByAddress {
  adoptRetiredInterviewDrafts();
  const prefix = interviewDraftKeyPrefix();
  // Build in Maps (arbitrary string keys, no prototype chain), then materialize
  // via Object.fromEntries so even a `"__proto__"` id lands as an OWN property.
  const byAddress = new Map<string, Map<string, StoredInterviewDraft>>();
  for (const key of storageKeys()) {
    if (!key.startsWith(prefix)) continue;
    const segments = key.slice(prefix.length).split(":");
    if (segments.length !== 3) continue;
    const [epicSegment, chatSegment, blockSegment] = segments;
    const epicId = safeDecode(epicSegment);
    const chatId = safeDecode(chatSegment);
    const blockId = safeDecode(blockSegment);
    if (epicId === null || chatId === null || blockId === null) continue;
    if (epicId.length === 0 || chatId.length === 0) continue;
    const address = { epicId, chatId };
    const raw = window.localStorage.getItem(key);
    if (raw === null) continue;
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
  // Boundary: localStorage can throw when full or disabled in a hardened shell.
  try {
    window.localStorage.setItem(
      interviewDraftKey(address.epicId, address.chatId, blockId),
      JSON.stringify(draft),
    );
  } catch (error) {
    appLogger.warn("[interview-draft] persist write failed", {
      error: describeLogError(error),
    });
  }
}

function removeStoredDraft(address: ChatDraftAddress, blockId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(
      interviewDraftKey(address.epicId, address.chatId, blockId),
    );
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
  pruneChatDrafts: (address, keepBlockIds) => {
    const addressKey = chatDraftKey(address);
    // Prune every PERSISTED key for this chat, not just the in-memory
    // mirror: a cross-window write can exist in localStorage before its
    // storage event updates `draftsByAddress`, and this authoritative
    // snapshot must still be able to remove it - otherwise the delayed event
    // later rehydrates a draft for an interview that already resolved. This
    // runs even when the chat has no in-memory entry yet.
    persistedBlockIdsForChat(address)
      .filter((blockId) => !keepBlockIds.has(blockId))
      .forEach((blockId) => removeStoredDraft(address, blockId));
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
  useInterviewDraftStore.setState({ draftsByAddress: readAllStoredDrafts() });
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

if (typeof window !== "undefined") {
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

export function interviewDraftIsDirty(draftId: string): boolean {
  const found = findInterviewByDraftId(draftId);
  if (found === null) return false;
  return found.draft.generation > found.draft.syncedGeneration;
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
    const next: StoredInterviewDraft = {
      ...current,
      hostRevision,
      syncedGeneration:
        collectedGeneration >= current.generation
          ? current.generation
          : current.syncedGeneration,
    };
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

export function applyInterviewHostDocument(document: DraftDocument): void {
  if (document.kind !== "interview") return;
  const { epicId, chatId, blockId } = document.target;
  // A row is its interview in its chat in its task: a document that names no
  // task, or an empty one, has no row to land on. A row saved under an empty
  // task or chat would not survive the next load, which skips such keys.
  if (epicId === null || chatId === null || blockId === null) return;
  const address = { epicId, chatId };
  if (writableChatDraftKey(address) === null) return;
  useInterviewDraftStore.setState((state) => {
    const current = selectInterviewDraft(
      state.draftsByAddress,
      address,
      blockId,
    );
    if (current !== null && current.generation > current.syncedGeneration) {
      const keep: StoredInterviewDraft = {
        ...current,
        draftId: document.draftId,
        hostRevision: document.revision,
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

function storedInterviewDrafts(): ReadonlyArray<FoundInterviewDraft> {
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
  return storedInterviewDrafts().filter(
    (found) => found.draft.generation > found.draft.syncedGeneration,
  );
}

export function dropInterviewAbsentFromList(
  hostId: string,
  listedIds: ReadonlySet<string>,
  boundHostByKey: ReadonlyMap<string, string>,
): void {
  for (const { address, blockId, draft } of storedInterviewDrafts()) {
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
  if (found.draft.hostRevision === 0) return;
  const next: StoredInterviewDraft = {
    ...found.draft,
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
