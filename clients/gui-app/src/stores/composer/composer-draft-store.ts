import { z } from "zod";
import { appendBlocks } from "@/lib/composer/composer-blocks";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { draftsDeleteCheckedRequestSchema } from "@traycer/protocol/host/drafts/schemas";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import {
  canCheckDraftDelete,
  checkedDeleteBusy,
  deliverChecked,
  type CheckedDraftCommand,
  type ReplacedDraftStore,
  type DraftDeleteWitness,
  type DraftDeleteSelection,
} from "@/lib/drafts/checked-draft-delete";
import {
  requireAccountStorageLock,
  supportsExclusiveDraftWrites,
} from "@/lib/persist/account-storage-lock";
import { pendingPhoneDraftWrite } from "@/lib/persist/phone-draft-commits";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import {
  COMPOSER_DRAFTS_KEY as COMPOSER_RECORD_KEY,
  stampDraftKey,
  stateHasUnstampedDrafts,
  stateOwnerlessClaim,
} from "@traycer-clients/shared/draft-entry-operations";
import {
  authoredDesktopDraft,
  desktopDraftTakeSource,
  releaseDeletedDraftSlot,
  restoredDesktopDraft,
  staleOwnDraftProjection,
} from "@/lib/persist/draft-take-source";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
  claimOwnerlessDraftsOnDesktop,
  currentDraftOwner,
  isDraftOwnerResetting,
  type DraftOwnerLifetime,
  type PhoneDraftStorage,
  restoringPhoneDrafts,
  ownerScopedEntries,
  registerDraftOwnerParticipant,
  stampRecordEntries,
  syncDraftOwnerFromAuth,
} from "@/lib/persist/draft-owner";
import {
  desktopDraftDeliverySchema,
  UNSENT_EDIT_PREFIX,
  parseMirroredDraftRow,
  serializeUnstampedMirroredDraft,
  type PendingComposerSave,
  type ChatDraftRestoreClaim,
  type DraftRestoreExpectation,
} from "@traycer-clients/shared/landing-send-operations";
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import {
  isProjectingRoutedStore,
  persistRouted,
  projectRoutedStore,
  routedRecordStorage,
} from "@/lib/persist/routed-persist";
import {
  pendingDesktopComposerSaves,
  readClaimedDesktopDraft,
  desktopLandingDraftAdmission,
  desktopAllowedDraftIds,
  desktopLandingSends,
  type DesktopDraftDelivery,
  type MainDraftHandBack,
} from "@/lib/persist/landing-sends-port";
import { deserializedEntries } from "@/lib/persist/serialized-entries";
import {
  draftsServedByMainProcess,
  hydrateWhenDraftRecordServed,
  mirrorNewlyProjectedDrafts,
  sendDraftEdit,
  sendDraftFieldEdits,
  servedDraftRecord,
} from "@/lib/persist/desktop-drafts";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  DraftDeleteOutcome,
  DraftDeleteDelivery,
  PendingHostDelete,
} from "@/lib/drafts/draft-mirror-session";
import type { DraftDocument, DraftPublication } from "@traycer/protocol/host";
import { isJsonContent } from "@/lib/editor/prosemirror-json";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import {
  persistedComposerDraftId,
  migratedLegacyComposerDraftId,
  mintDraftId,
  mintSendableComposerDraftId,
} from "@/lib/drafts/draft-ids";
import { joinComposerEdits } from "@/lib/drafts/join-composer-edits";
import { notifyDraftLocalEdit } from "@/lib/drafts/draft-local-edits";
import { sameDraftHostContent } from "@/stores/home/landing-draft-content";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  writableChatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  collectDraftAnnotationImageHashes,
  mergeBrowserAnnotationRecords,
  parseBrowserAnnotationRecords,
  type BrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { startsOrEndsWithBlocks } from "@/lib/drafts/joined-draft-texts";
import { authorOfEditHere, thisPage } from "@/lib/persist/draft-author";
import { registerExtraImageRootSource } from "@/lib/composer/landing-image-budget";
import { containsPendingInlineImageNode } from "@/lib/composer/image-atoms";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import { DraftIdIndex } from "@/lib/drafts/draft-id-index";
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
  type DraftNumberingLine,
  type DraftRenumbering,
} from "@/lib/drafts/draft-numbering";
import {
  stripBase64ImageNodes,
  stripBase64ImageNodesWithSelection,
} from "@/lib/composer/strip-base64-image-nodes";
import {
  hasPendingBase64Images,
  preservePendingBase64Images,
} from "@/lib/composer/preserve-pending-base64-images";
import {
  type CanvasAnnotationsByDraft,
  canvasDraftKey,
  desktopCanvasAnnotationImageHashes,
  nativeWindowId,
  persistWindowCanvasAnnotations,
  readWindowCanvasRecords,
  prepareCanvasPromotion,
  persistedCanvasAnnotationImageHashes,
  windowCanvasAnnotationsOf,
  windowCanvasAnnotationsProjection,
} from "./composer-canvas-persistence";
import {
  claimPhoneDraftDelete,
  sameCheckedDraftDelete,
  priorDeleteAttempt,
  conditionalComposerSuccessor,
  phoneDeleteStatus,
  phoneReplicaHidden,
  phoneReplacedSelection,
  confirmPhoneReplacement,
  promotePhoneDraft,
  withPhoneComposerWrite,
} from "@/lib/persist/phone-draft-journal";
import { composerDraftStorage } from "./composer-draft-legacy-migration";

export interface DraftSelection {
  readonly from: number;
  readonly to: number;
}

// Only this window needs to distinguish a mirror refresh from an explicit
// restore. A symbol keeps that distinction out of persisted and mirrored rows.
export const COMPOSER_HOST_REFRESH_EPOCH = Symbol("composerHostRefreshEpoch");

// Keep a reference to the document the first unsaved edit started on.
// Desktop windows share the base while an edit is outstanding. The host
// and the phone only ever receive the current document.
const EDIT_BASE = Symbol("composerEditBase");
// Only the window that authored an edit can follow its provisional id to
// the successor main assigned. Never persist this link or infer it from text.
const ADMITTED_EDIT = Symbol("composerAdmittedEdit");
// An edit to a retired id joined its replacement without changing the
// document. Do not let the old editor follow it until main projects it.
const AWAITING_REPLACEMENT = Symbol("composerAwaitingReplacement");
// What the box had when this window began to type. That can be text of another
// window, newer than the base. A save of exactly it is in the box already.
const TYPED_ON = Symbol("composerBefore");
const EDIT_START = Symbol("composerEditStart");
// A sibling can receive the save first. It needs the writer's starting
// text to join that echo, but its own next edit starts on the visible box.
const PROJECTED_START = Symbol("projectedComposerEditStart");

const editFrom = (content: JsonContent | undefined) => ({
  [EDIT_BASE]: content,
  [EDIT_START]: content,
  [PROJECTED_START]: undefined,
});

// Every keystroke in an unsaved edit has the same immutable base. Strip
// pending images once, independent of how often a window saves the row.
const savedBases = new WeakMap<JsonContent, JsonContent>();

function savedEditBase(content: JsonContent): JsonContent {
  const saved = savedBases.get(content);
  if (saved) return saved;
  const base = stripBase64ImageNodes(content);
  savedBases.set(content, base);
  return base;
}

interface RecoveredPrompt {
  readonly messageId: string;
  readonly actionId: string;
  readonly start: number;
  readonly blocks: JsonContent;
  readonly annotationIds: readonly string[];
}

function recoveredPrompts(value: unknown): RecoveredPrompt[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const parsed: RecoveredPrompt[] = [];
  for (const item of value) {
    if (
      !isFieldRecord(item) ||
      typeof item.messageId !== "string" ||
      typeof item.actionId !== "string" ||
      typeof item.start !== "number" ||
      !Number.isSafeInteger(item.start) ||
      item.start < 0 ||
      !isJsonContent(item.blocks, 0) ||
      !Array.isArray(item.annotationIds) ||
      !item.annotationIds.every((id: unknown) => typeof id === "string")
    )
      continue;
    parsed.push({
      messageId: item.messageId,
      actionId: item.actionId,
      start: item.start,
      blocks: item.blocks,
      annotationIds: item.annotationIds,
    });
  }
  return parsed.length ? parsed : undefined;
}

function stillInDraft(part: RecoveredPrompt, content: JsonContent): boolean {
  const blocks = part.blocks.content ?? [];
  return sameDraftHostContent(part.blocks, {
    type: "doc",
    content: (content.content ?? []).slice(
      part.start,
      part.start + blocks.length,
    ),
  });
}

export interface DraftState {
  readonly [AWAITING_REPLACEMENT]?: string | undefined;
  /** Exact blocks put back by Edit, saved with the row for a late host answer. */
  readonly recoveredPrompts?: readonly RecoveredPrompt[] | undefined;
  readonly [ADMITTED_EDIT]?: { readonly from: string; readonly to: string };
  readonly [EDIT_BASE]?: JsonContent | undefined;
  readonly [TYPED_ON]?:
    | { readonly content: JsonContent; readonly draftId: string | null }
    | undefined;
  readonly [EDIT_START]?: JsonContent | undefined;
  readonly [PROJECTED_START]?: JsonContent | undefined;
  readonly [COMPOSER_HOST_REFRESH_EPOCH]?: number | undefined;
  readonly draftEditId?: string | undefined;
  readonly returnedDraftDeliveries?:
    | readonly DesktopDraftDelivery[]
    | undefined;
  /**
   * The website's only: the page whose edit the document is
   * (`lib/persist/draft-author.ts`), absent for the computer's, and how many
   * edits of each page it was made on top of. Only an edit moves them, so they
   * alone say which of two tabs has the newer text.
   */
  readonly editedBy?: string | undefined;
  readonly edits?: Readonly<Record<string, number>> | undefined;
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
  readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord>;
  /**
   * Bumped only when the draft is replaced from outside the editor
   * (queue-edit restore, failed-send handoff, submit-clear). The composer
   * watches this counter to push the new content into Tiptap; routine
   * keystroke snapshots from the editor never bump it.
   *
   * The sidecar array (`browserAnnotations`) deliberately does NOT bump it:
   * it is not the DOCUMENT, so a bump there would replay a stale
   * content+selection into a live editor for a change the document does not
   * contain. The attachment strip subscribes to `browserAnnotations`
   * directly.
   */
  readonly resetEpoch: number;
  /**
   * Bumped on every real content change - typed/pasted edits via
   * `setSnapshot` AND external replacements (`replaceDraft`: queue-edit
   * restore, failed-send handoff; `clearDraft`). A compare-and-swap token for
   * an asynchronous reader that captures it alongside the address and only
   * acts on this draft while the revision it captured still matches, so an
   * edit made while that read was in flight is kept.
   *
   * The sidecar mutation bumps it too, unlike `resetEpoch`: such a token
   * covers only the DOCUMENT, while a `clearDraft` performed on a match wipes
   * `browserAnnotations` as well. An annotation attached while the read was
   * in flight would otherwise be destroyed with nothing holding it.
   */
  readonly revision: number;
  /** Client-minted host row id; null until the first local edit. */
  readonly draftId: string | null;
  /** Last host revision we applied or upserted; 0 if never synced. */
  readonly hostRevision: number;
  /** Who counts `hostRevision` ({@link DraftNumbering}). */
  readonly numberedBy?: "cloud" | undefined;
  readonly lastTouchedAt: number;
  readonly generation: number;
  readonly syncedGeneration: number;
  /** Host that currently owns the row; null until a host document applies. */
  readonly ownerHostId: string | null;
  readonly origin: "own" | "replica" | null;
  /**
   * Ancestor draft id this row was re-keyed from (`detachDraftIdentity`),
   * carried until the fresh id's first host write is acknowledged. Sent
   * once as `DraftWrite.supersedes`; the host retracts the ancestor's cloud
   * row. Cleared on that ACK so no later write repeats it.
   */
  readonly supersedes: string | null;
  /** The cloud's revision of `supersedes` that was copied, if known. */
  readonly supersedesRevision?: number | undefined;
  readonly publication: DraftPublication | null;
  /**
   * Display snapshots for the drafts list, recorded by the mounted composer
   * (`setComposerDraftTitles`) and persisted with the row. They are NOT on
   * the wire: the chat/epic titles come from the open-epic projector, which
   * exists only for open epics, and the list must name a draft whose chat is
   * closed. `null` until some composer for this chat has mounted - a row a
   * host published before that reads as `Chat` / `Epic`.
   */
  readonly chatTitle: string | null;
  readonly epicTitle: string | null;
}

export interface PendingSubmittedDraftDelete {
  /** Distinguishes replacement browser intents using the same ID-only RPC. */
  readonly receiptId?: string;
  readonly checked?: CheckedDraftCommand;
  readonly hostId: string;
  /**
   * The pending request is a `drafts.retract` of a cloud row `hostId` does
   * not own (a foreign chat row submitted unedited, or the ancestor of a
   * fork submitted before its first ack), not a `drafts.delete`. Entries
   * persisted before the field existed are deletes.
   */
  readonly retract: boolean;
}

type RetirementTarget = string | null | PendingSubmittedDraftDelete;

export interface ComposerDraftFork {
  readonly previousId: string;
  readonly draftId: string;
}

interface ComposerDraftStore {
  /**
   * Keyed by `chatDraftKey`: a row belongs to one chat in one task, and its
   * key is the only place its task is recorded.
   */
  readonly drafts: Partial<Record<string, DraftState>>;
  readonly pendingSubmittedDraftDeletes: Partial<
    Record<string, PendingSubmittedDraftDelete>
  >;
  /**
   * Records a real document mutation - callers must only invoke this from the
   * editor boundary's document-change signal (never a selection-only echo),
   * so every call unconditionally bumps `revision` without comparing content.
   */
  readonly setSnapshot: (
    address: ChatDraftAddress,
    content: JsonContent,
    selection: DraftSelection | null,
  ) => void;
  /**
   * Persists a caret move on this device without dirtying the row. The caret
   * reaches the host with the next content edit. A chat with no row has an
   * empty document, so a caret move there writes nothing and leaves no row.
   * `tabHostId` is the host the composer's tab is bound to: on a row that host
   * owns, the move also counts as a touch.
   */
  readonly setSelection: (
    address: ChatDraftAddress,
    selection: DraftSelection | null,
    tabHostId: string,
  ) => void;
  readonly replaceDraft: (
    address: ChatDraftAddress,
    content: JsonContent,
    selection: DraftSelection | null,
  ) => void;
  readonly addBrowserAnnotation: (
    address: ChatDraftAddress,
    record: BrowserAnnotationRecord,
  ) => void;
  readonly removeBrowserAnnotation: (
    address: ChatDraftAddress,
    annotationId: string,
  ) => void;
  /**
   * Rejected-send restore: put records back without duplicating an id that
   * is already on the draft (the user may have re-attached while the send
   * was in flight).
   */
  readonly restoreBrowserAnnotations: (
    address: ChatDraftAddress,
    records: ReadonlyArray<BrowserAnnotationRecord>,
  ) => void;
  /**
   * Resets a chat's draft to empty in place - empty annotations, then the
   * broadcast `replaceDraft` makes - instead of deleting the map entry. A
   * delete can't reliably notify every mounted composer for this address
   * (split panes, keep-alive tabs): a sibling's `resetEpoch` selector falls back to the same `?? 0`
   * whether the entry never existed or was just removed, so a delete after
   * routine (non-bumping) keystrokes produces no observable change and the
   * sibling's stale Tiptap document never clears. Bumping `resetEpoch` in
   * place is the only way every mounted `useChatComposerDraft` for this
   * address reliably observes the clear. The explicit empty-document caret
   * applies the reset without invoking `setContent(..., null)`'s focus-at-end
   * behavior in sibling composers. The broadcast is also what routes the
   * clear to the host mirror. It is not announced to the desktop's main
   * process as `replaceDraft` is: an announced empty box would replace text
   * another window has typed since.
   */
  readonly clearDraft: (address: ChatDraftAddress) => void;
  /**
   * The fork rule for a chat draft another host owns (its row here is a
   * replica): re-mint the draft id and drop ownership while KEEPING the
   * content, with `supersedes` naming the old id, marked dirty and routed,
   * so the next flush upserts it under the fresh id as this host's own row.
   * Nothing is deleted from here: the host that takes the upsert retracts
   * the ancestor's cloud row, and the ancestor's owner tombstones (or
   * re-mints) its local row from there.
   */
  readonly detachDraftIdentity: (
    address: ChatDraftAddress,
  ) => ComposerDraftFork | null;
  /**
   * Retiring a host identity alone keeps the document and selection.
   * An accepted send or list deletion also clears the observed document,
   * in the same write as its delete and any ancestor retraction.
   */
  readonly fenceAndDetachSubmittedDraft: (
    address: ChatDraftAddress,
    draftId: string,
    target: RetirementTarget | { readonly clearAndRetire: RetirementTarget },
  ) => void;
  readonly completeSubmittedDraftDelete: (
    result: string | { readonly unsupported: string },
  ) => void;
  /**
   * Record the drafts-list display snapshots for an EXISTING row. Non-
   * dirtying by construction: it compares first, writes only those two
   * fields, and touches neither `generation`, `revision`, `lastTouchedAt`
   * nor `draftId` - a title write through `touchLocalComposerDraft` would
   * re-order the list and publish an untouched row on every tile mount.
   * No-op when this chat has no row yet; there is nothing to label.
   *
   * A `null` means "the projector has not answered", never "this draft has no
   * title", so it PRESERVES whatever is recorded instead of blanking it. Both
   * producers emit null while unresolved, and one of them emits null forever:
   * the chat composer also mounts outside an `<EpicSessionProvider>` (the
   * mobile standalone chat view), where the tolerant read has no store to ask.
   * A recorded label is only ever replaced by a better one.
   */
  readonly setComposerDraftTitles: (
    address: ChatDraftAddress,
    chatTitle: string | null,
    epicTitle: string | null,
  ) => void;
}
const EMPTY_COMPOSER_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};
export const EMPTY_COMPOSER_SELECTION: DraftSelection = { from: 1, to: 1 };

export const EMPTY_COMPOSER_DRAFT: DraftState = {
  content: EMPTY_COMPOSER_CONTENT,
  selection: null,
  browserAnnotations: [],
  resetEpoch: 0,
  revision: 0,
  draftId: null,
  hostRevision: 0,
  lastTouchedAt: 0,
  generation: 0,
  syncedGeneration: 0,
  ownerHostId: null,
  origin: null,
  supersedes: null,
  publication: null,
  chatTitle: null,
  epicTitle: null,
};

function ensureDraft(
  drafts: Partial<Record<string, DraftState>>,
  key: string,
): DraftState {
  return drafts[key] ?? EMPTY_COMPOSER_DRAFT;
}

/** The row saved for `address`, or `undefined` when it has none. */
export function selectComposerDraft(
  drafts: Partial<Record<string, DraftState>>,
  address: ChatDraftAddress,
): DraftState | undefined {
  return drafts[chatDraftKey(address)];
}

/**
 * A chat row the tab's host does not own: a replica, or an own row adopted
 * on another host. The one predicate behind every chat-side decision that
 * must not act under the row's current identity - the fork rule on the
 * first edit and submit's retract-not-delete - and behind whether a caret
 * move counts as a touch.
 */
export function composerDraftRowIsForeign(
  row: DraftState,
  tabHostId: string,
): boolean {
  return (
    row.origin === "replica" ||
    (row.ownerHostId !== null && row.ownerHostId !== tabHostId)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasDraftMap(value: unknown): value is Record<string, unknown> & {
  readonly drafts: Record<string, unknown>;
} {
  return isRecord(value) && isRecord(value.drafts);
}

/** The composer record's key, in Local Storage and, on the desktop, routed. */
const COMPOSER_DRAFTS_KEY = persistKey(STORE_KEYS.composerDraftByTask);

/**
 * Where this window keeps its drafts, decided once before any store loads.
 * On the desktop the main process keeps them in its routed composer record,
 * every window's canvas annotations included (under `canvasByWindow`, by
 * window id); `windowId` is this window's. The web and the phone keep Local
 * Storage, the canvas annotations in their own window-keyed records.
 */
const draftHome:
  | { readonly kind: "desktop"; readonly windowId: string | null }
  | { readonly kind: "local" } = draftsServedByMainProcess()
  ? { kind: "desktop", windowId: nativeWindowId() }
  : { kind: "local" };

/**
 * What the composer persists. On the desktop each row is serialized on its
 * own (`deserializedEntries` reads it back), so the main process keeps a
 * draft whatever its document's depth, and this window's canvas annotations
 * ride along under `canvasByWindow`, serialized the same way.
 */
interface PersistedComposerDrafts {
  readonly drafts: Partial<Record<string, DraftState | string>>;
  readonly pendingSubmittedDraftDeletes: ComposerDraftStore["pendingSubmittedDraftDeletes"];
  readonly canvasByWindow?: Record<string, Record<string, string>>;
}

/**
 * Sends a named removal of fences from the desktop's record. A persist
 * write's diff never removes a fence or a row (they are kept whole and
 * set-only), so a fence leaves the saved record only by name.
 */
/** A fence moved from a retired draft id to the id the host holds the row under. */
interface FenceMove {
  readonly from: string;
  readonly to: string;
  readonly fence: PendingSubmittedDraftDelete;
}

/**
 * This window's canvas annotations as saved: its own Local Storage on the
 * web, its entry in the record's `canvasByWindow` on the desktop.
 */
function savedWindowAnnotations(
  persistedState: unknown,
  owner: string,
): CanvasAnnotationsByDraft {
  if (draftHome.kind === "local") return readWindowCanvasRecords();
  if (draftHome.windowId === null || !isRecord(persistedState)) return {};
  return windowCanvasAnnotationsOf(
    persistedState.canvasByWindow,
    draftHome.windowId,
    owner,
  );
}

/**
 * The saved draft rows, each read back from its own string on the desktop,
 * except the rows in `held`, which the read keeps as this window holds them.
 */
function savedDraftRows(
  persistedState: unknown,
  held: Partial<Record<string, DraftState>>,
): Record<string, unknown> {
  if (!hasDraftMap(persistedState)) return {};
  if (draftHome.kind !== "desktop") return persistedState.drafts;
  const rows: Record<string, unknown> = {};
  for (const [key, row] of Object.entries(persistedState.drafts)) {
    if (held[key] === undefined) rows[key] = row;
  }
  return deserializedEntries(rows);
}

/**
 * Moves fences in the desktop record by name, in one operation the main
 * process applies to the record as it stands: a fence another window's
 * completion removed meanwhile is not put back.
 */
function sendFenceMoves(moves: ReadonlyArray<FenceMove>, owner: string): void {
  if (draftHome.kind !== "desktop" || moves.length === 0) return;
  sendDraftEdit(COMPOSER_DRAFTS_KEY, {
    fields: [],
    operation: {
      kind: "draft-fences-move",
      moves: moves.map(({ from, to, fence }) => ({
        from: stampDraftKey(owner, from),
        to: stampDraftKey(owner, to),
        fence: { hostId: fence.hostId, retract: fence.retract },
      })),
    },
  });
}

function isDraftSelection(value: unknown): value is DraftSelection {
  return (
    isRecord(value) &&
    typeof value.from === "number" &&
    Number.isFinite(value.from) &&
    typeof value.to === "number" &&
    Number.isFinite(value.to)
  );
}

/**
 * The saved form of each row, kept per row value: `partialize` prepares only
 * the rows a write changed (strip, serialize). Rows are never mutated, so a
 * value's saved form never changes.
 */
const savedRows = new WeakMap<DraftState, DraftState | string>();

interface ReadRow {
  readonly raw: unknown;
  readonly draft: DraftState;
}

/**
 * On the desktop, each saved row the last read decoded or kept as held, by
 * key, with the draft it was read as. Reading a row depends on nothing but
 * its saved string, its key and the draft this window holds, so a row still
 * saved as the same string, which this window still holds as that draft, is
 * the draft a new read would give, and tells nothing new.
 */
let readRows = new Map<string, ReadRow>();
const observedResetEpochs = new Map<string, number>();

function rememberResetEpochs(
  drafts: Partial<Record<string, DraftState>>,
): void {
  for (const [key, draft] of Object.entries(drafts)) {
    if (draft === undefined) continue;
    const prev = observedResetEpochs.get(key) ?? -1;
    if (draft.resetEpoch > prev) {
      observedResetEpochs.set(key, draft.resetEpoch);
    }
  }
}

function advanceProjectedResetEpochs(
  decoded: Partial<Record<string, DraftState>>,
  held: Partial<Record<string, DraftState>>,
): Partial<Record<string, DraftState>> {
  if (draftHome.kind !== "desktop") return decoded;
  const rows = { ...decoded };
  for (const [key, next] of Object.entries(decoded)) {
    if (next === undefined) continue;
    const current = held[key];
    const priorEpoch = current?.resetEpoch ?? observedResetEpochs.get(key);
    if (
      priorEpoch === undefined ||
      next.resetEpoch > priorEpoch ||
      (current !== undefined &&
        next.draftId === current.draftId &&
        jsonValuesEqual(next.content, current.content))
    ) {
      observedResetEpochs.set(key, next.resetEpoch);
      continue;
    }
    const bumped = priorEpoch + 1;
    observedResetEpochs.set(key, bumped);
    rows[key] = { ...next, resetEpoch: bumped };
  }
  return rows;
}

/** Keeps `readRows` to the rows of the record just read. */
function rememberReadRows(
  persistedState: unknown,
  held: Partial<Record<string, DraftState>>,
  decoded: Partial<Record<string, DraftState>>,
): void {
  if (draftHome.kind !== "desktop" || !hasDraftMap(persistedState)) return;
  const next = new Map<string, ReadRow>();
  for (const [key, raw] of Object.entries(persistedState.drafts)) {
    const draft = decoded[key] ?? held[key];
    if (draft !== undefined) next.set(key, { raw, draft });
  }
  readRows = next;
}

/**
 * Counts main's projections of the drafts record this window applied: never
 * a local write or its rollback, nor, while no restore main refused is
 * outstanding, a projection that holds nothing this window did not already
 * hold (its own edit coming back). A restore main refused is asked again when
 * this moves.
 */
export const useComposerDraftProjection = create<{ readonly revision: number }>(
  () => ({ revision: 0 }),
);

/**
 * The state a read of the record left exactly as it was, until that read
 * finishes hydrating: it is not counted as a projection.
 */
let unchangedByRead: ComposerDraftStore | null = null;

/**
 * A restore main refused since the count last moved. Until the count moves
 * again every read is counted, one that changes nothing included: the refusal
 * can have waited on a write of this window's that main has applied since.
 */
let refusedRestoreOutstanding = false;

/** `draft` as the record keeps it: a string on the desktop, a row elsewhere. */
function savedRow(draft: DraftState): DraftState | string {
  const saved = savedRows.get(draft);
  if (saved !== undefined) return saved;
  const row = persistedDraftRow(draft);
  const next = draftHome.kind === "desktop" ? JSON.stringify(row) : row;
  savedRows.set(draft, next);
  return next;
}

function maybeClaimDesktopComposerDrafts(
  persistedState: unknown,
  owner: string,
): void {
  if (
    draftHome.kind !== "desktop" ||
    !stateHasUnstampedDrafts(persistedState, COMPOSER_RECORD_KEY)
  ) {
    return;
  }
  const claim = stateOwnerlessClaim(persistedState);
  if (claim === null || claim === owner) {
    claimOwnerlessDraftsOnDesktop(owner);
  }
}

function scopePersistedComposerState(
  persistedState: unknown,
  owner: string,
): Record<string, unknown> {
  const scopedDrafts = hasDraftMap(persistedState)
    ? ownerScopedEntries(persistedState.drafts, owner)
    : null;
  const scopedFences =
    isRecord(persistedState) &&
    isRecord(persistedState.pendingSubmittedDraftDeletes)
      ? ownerScopedEntries(persistedState.pendingSubmittedDraftDeletes, owner)
      : {};
  return scopedDrafts === null
    ? { pendingSubmittedDraftDeletes: scopedFences }
    : {
        drafts: scopedDrafts,
        pendingSubmittedDraftDeletes: scopedFences,
      };
}

function mergeWindowAnnotationsIntoDrafts(
  drafts: Partial<Record<string, DraftState>>,
  windowAnnotations: Partial<
    Record<string, readonly BrowserAnnotationRecord[]>
  >,
  held: Partial<Record<string, DraftState>>,
): void {
  for (const [location, annotations] of Object.entries(windowAnnotations)) {
    if (annotations === undefined || annotations.length === 0) continue;
    const key = canvasDraftKey(location, drafts);
    if (key === null || held[key] !== undefined) continue;
    if (chatDraftAddressFromKey(key) === null) continue;
    const draft = drafts[key] ?? EMPTY_COMPOSER_DRAFT;
    drafts[key] = {
      ...draft,
      browserAnnotations: [...draft.browserAnnotations, ...annotations],
    };
  }
}

function submittedReceipts(
  row: DraftState,
  target: RetirementTarget,
): Record<string, PendingSubmittedDraftDelete> {
  if (target === null || row.draftId === null) return {};
  const receipt =
    typeof target === "string" ? { hostId: target, retract: false } : target;
  const result: Record<string, PendingSubmittedDraftDelete> = {
    [row.draftId]: receipt,
  };
  if (row.supersedes)
    result[row.supersedes] ??= { hostId: receipt.hostId, retract: true };
  if (phoneStorage && !isMobileApp()) {
    for (const [id, entry] of Object.entries(result))
      result[id] = { ...entry, receiptId: mintDraftId() };
  }
  return result;
}

function eligibleListedDelete(
  observed: DraftState,
  id: string,
  target: string,
  witness: DraftDeleteWitness | null,
): witness is DraftDeleteWitness {
  if (
    !witness ||
    !draftOwnerLifetimeCurrent(witness.lifetime) ||
    witness.draftId !== id ||
    witness.hostId !== target ||
    !canCheckDraftDelete(target, id) ||
    observed.ownerHostId !== target ||
    observed.origin !== "own" ||
    observed.hostRevision !== witness.expectedRevision ||
    observed.generation !== observed.syncedGeneration ||
    typeof BroadcastChannel === "undefined"
  )
    return false;
  return true;
}
/** A list action has no submission authority over a sibling's later text. */
export function deleteListedComposerDraft(
  address: ChatDraftAddress,
  observed: DraftState,
  target: RetirementTarget,
  witness: DraftDeleteSelection | null,
): boolean | Promise<boolean> {
  const key = writableChatDraftKey(address);
  const lifetime = captureDraftOwnerLifetime();
  const id = observed.draftId;
  if (
    !key ||
    !id ||
    !lifetime ||
    readComposerDraftSnapshot(address) !== observed
  )
    return false;
  const storage = phoneStorage;
  saveHeldBackNow();
  if (!storage) {
    const store = useComposerDraftStore.getState();
    store.fenceAndDetachSubmittedDraft(address, id, { clearAndRetire: target });
    return true;
  }
  const receipts: Record<string, object> = submittedReceipts(observed, target);
  // Only the owning browser's listed delete uses this command. A row
  // opened from Pool or typed since the listing is not delete authority.
  const checkOwner = !isMobileApp() && typeof target === "string";
  if (checkOwner) {
    if (witness && "verify" in witness) {
      return witness
        .verify()
        .then(
          (proof) =>
            proof !== null &&
            deleteListedComposerDraft(address, observed, target, proof),
        );
    }
    if (!eligibleListedDelete(observed, id, target, witness)) return false;
    const command: CheckedDraftCommand = {
      storeId: witness.storeId,
      hostId: target,
      draftId: id,
      expectedRevision: witness.expectedRevision,
      operationId: mintDraftId(),
    };
    receipts[id] = { hostId: target, retract: false, checked: command };
  }
  const current = () =>
    draftOwnerLifetimeCurrent(lifetime) &&
    readComposerDraftSnapshot(address) === observed &&
    (!checkOwner ||
      (!!witness &&
        !("verify" in witness) &&
        witness.current?.() !== false &&
        canCheckDraftDelete(witness.hostId, witness.draftId)));
  const admit = () => {
    if (!current()) return null;
    return storage.deleteListed(
      { address: key, id, current },
      persistedDraftRow(clearedSubmittedRow(observed)),
      receipts,
    );
  };
  const admission = requireAccountStorageLock((turn) => turn("delete", admit));
  // Waiting inside the grant would lock out Retry and Clear.
  return admission.then(
    async (accepted) => {
      if (
        !accepted ||
        !(await accepted.completion) ||
        !draftOwnerLifetimeCurrent(lifetime)
      )
        return false;
      scheduleLandingImageReconcile();
      return true;
    },
    () => false,
  );
}

// Reject a sibling's intervening edit both at the press and again at the
// journal turn. The latter also covers a sibling already queued at the press.
export function undoListedComposerDraft(
  address: ChatDraftAddress,
  cleared: DraftState,
  restore: () => void,
): boolean | Promise<boolean> {
  if (readComposerDraftSnapshot(address) !== cleared) return false;
  const storage = phoneStorage;
  if (!storage || isMobileApp()) {
    restore();
    return true;
  }
  const lifetime = captureDraftOwnerLifetime();
  if (!lifetime) return false;
  try {
    if (!storage.stillObserved(chatDraftKey(address))) return false;
  } catch {
    return false;
  }
  withPhoneComposerWrite("undo", restore);
  const id = readComposerDraftSnapshot(address).draftId;
  if (!id) return false;
  // An earlier queued sibling can still win. Publication waits on this
  // same save and rechecks the restored identity before sending.
  const saved = pendingPhoneDraftWrite(id);
  if (!saved) return true;
  return saved.then(
    (ok) =>
      ok &&
      draftOwnerLifetimeCurrent(lifetime) &&
      readComposerDraftSnapshot(address).draftId === id,
  );
}

function clearedSubmittedRow(current: DraftState): DraftState {
  return {
    ...detachedSubmittedRow(current),
    content: EMPTY_COMPOSER_CONTENT,
    selection: EMPTY_COMPOSER_SELECTION,
    browserAnnotations: [],
    revision: current.revision + 1,
    resetEpoch: current.resetEpoch + 1,
  };
}

function detachedSubmittedRow(current: DraftState): DraftState {
  return {
    ...current,
    draftId: null,
    returnedDraftDeliveries: undefined,
    recoveredPrompts: undefined,
    hostRevision: 0,
    ownerHostId: null,
    origin: null,
    // The one-shot pointer belonged to the id being retired;
    // the next minted id owes the ancestor nothing (the caller
    // retracts it alongside this fence).
    supersedes: null,
    publication: null,
    syncedGeneration: current.generation,
  };
}

function recoverInterruptedDetaches(
  drafts: Partial<Record<string, DraftState>>,
  pendingSubmittedDraftDeletes: ComposerDraftStore["pendingSubmittedDraftDeletes"],
): string[] {
  // The delete receipt is persisted first. A crash or quota refusal
  // can leave the submitted ID on disk beside that receipt.
  const detached: string[] = [];
  for (const [key, draft] of Object.entries(drafts)) {
    if (
      draft?.draftId &&
      (pendingSubmittedDraftDeletes[draft.draftId]?.retract === false ||
        phoneStorage?.blocked(draft.draftId))
    ) {
      drafts[key] = detachedSubmittedRow(draft);
      detached.push(key);
    }
  }
  return detached;
}

function keepPendingPastes(
  drafts: Partial<Record<string, DraftState>>,
  current: ComposerDraftStore["drafts"],
  scopedState: unknown,
): void {
  // A delayed legacy claim can finish after a paste. Only memory has
  // the pending image and the selection around it.
  if (
    draftHome.kind === "local" &&
    restoringPhoneDrafts() &&
    hasDraftMap(scopedState)
  ) {
    for (const [key, heldDraft] of Object.entries(current)) {
      if (!heldDraft) continue;
      if (containsPendingInlineImageNode(heldDraft.content)) {
        drafts[key] = heldDraft;
        continue;
      }
      const next = drafts[key];
      if (!next) continue;
      // A read normalizes generations and bumps the stored epoch. Neither
      // an echo of our write nor another read of that projection is an edit.
      const sameCards =
        JSON.stringify(next.browserAnnotations) ===
        JSON.stringify(heldDraft.browserAnnotations);
      if (
        (sameCards &&
          JSON.stringify(scopedState.drafts[key]) ===
            JSON.stringify(savedRow(heldDraft))) ||
        JSON.stringify({ ...next, resetEpoch: heldDraft.resetEpoch }) ===
          JSON.stringify(heldDraft)
      ) {
        drafts[key] = heldDraft;
      } else if (next.resetEpoch <= heldDraft.resetEpoch) {
        // A rejected host projection can have the same epoch as the winner.
        drafts[key] = { ...next, resetEpoch: heldDraft.resetEpoch + 1 };
      }
    }
  }
}

let phoneStorage: PhoneDraftStorage | null = null;

function savedComposerRows(
  drafts: ComposerDraftStore["drafts"],
  owner: string,
) {
  const rows: Record<string, DraftState | string> = {};
  for (const key in drafts) {
    if (!Object.hasOwn(drafts, key)) continue;
    const draft = drafts[key];
    if (draft !== undefined) rows[stampDraftKey(owner, key)] = savedRow(draft);
  }
  return rows;
}

export const useComposerDraftStore = create<ComposerDraftStore>()(
  persistRouted(
    (set, get) => ({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
      setSnapshot: (address, content, selection) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        const draftId = touchLocalComposerDraft(key, {
          content,
          selection,
          bumpRevision: true,
          bumpResetEpoch: false,
        });
        notifyDraftLocalEdit(draftId);
      },
      setSelection: (address, selection, tabHostId) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        const current = get().drafts[key];
        if (current === undefined) return;
        if (
          current.selection?.from === selection?.from &&
          current.selection?.to === selection?.to
        ) {
          return;
        }
        // Never dirty: a dirty row outranks the host's later documents and
        // deletes, so a caret click would bring back a draft deleted
        // elsewhere.
        const touched = composerDraftRowIsForeign(current, tabHostId)
          ? {}
          : { lastTouchedAt: Date.now() };
        set((state) => ({
          drafts: {
            ...state.drafts,
            [key]: { ...current, selection, ...touched },
          },
        }));
      },
      replaceDraft: (address, content, selection) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        replaceComposerRow(key, content, selection, false);
        // As typing does: after a send the desktop's main process keeps only
        // an edit announced to it, and its next record would empty the box.
        // A restore announces its own write.
        if (!isProjectingRoutedStore(COMPOSER_DRAFTS_KEY))
          recordComposerAuthoredEdit(address);
      },
      addBrowserAnnotation: (address, record) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        set((state) => {
          const current = ensureDraft(state.drafts, key);
          const next = mergeBrowserAnnotationRecords(
            current.browserAnnotations,
            [record],
          );
          if (next === current.browserAnnotations) return state;
          return {
            drafts: {
              ...state.drafts,
              [key]: {
                ...current,
                ...cardsEditedHere(current, next),
                browserAnnotations: next,
                revision: current.revision + 1,
              },
            },
          };
        });
      },
      removeBrowserAnnotation: (address, annotationId) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        set((state) => {
          const current = ensureDraft(state.drafts, key);
          const next = current.browserAnnotations.filter(
            (record) => record.annotationId !== annotationId,
          );
          if (next.length === current.browserAnnotations.length) return state;
          return {
            drafts: {
              ...state.drafts,
              [key]: {
                ...current,
                ...cardsEditedHere(current, next),
                browserAnnotations: next,
                revision: current.revision + 1,
              },
            },
          };
        });
      },
      restoreBrowserAnnotations: (address, records) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        set((state) => {
          const current = ensureDraft(state.drafts, key);
          const next = mergeBrowserAnnotationRecords(
            current.browserAnnotations,
            records,
          );
          if (next === current.browserAnnotations) return state;
          return {
            drafts: {
              ...state.drafts,
              [key]: {
                ...current,
                ...cardsEditedHere(current, next),
                browserAnnotations: next,
                revision: current.revision + 1,
              },
            },
          };
        });
      },
      clearDraft: (address) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        // A box that held only cards has no draft id, and clearing it gives it
        // none: the desktop's main process refuses a row whose id it never saw,
        // so its next record would drop a card added after the send.
        if (ensureDraft(get().drafts, key).draftId === null) {
          set((state) => ({
            drafts: {
              ...state.drafts,
              [key]: clearedSubmittedRow(ensureDraft(state.drafts, key)),
            },
          }));
          scheduleLandingImageReconcile();
          return;
        }
        // Sidecar first, document second: `replaceComposerRow` is the broadcast
        // (resetEpoch bump + host notify), and the sidecar wipe must already
        // be in the state that broadcast is observed against.
        set((state) => {
          const current = ensureDraft(state.drafts, key);
          if (current.browserAnnotations.length === 0) return state;
          return {
            drafts: {
              ...state.drafts,
              [key]: { ...current, browserAnnotations: [] },
            },
          };
        });
        replaceComposerRow(
          key,
          EMPTY_COMPOSER_CONTENT,
          EMPTY_COMPOSER_SELECTION,
          false,
        );
        scheduleLandingImageReconcile();
      },
      detachDraftIdentity: (address) => {
        const key = writableChatDraftKey(address);
        if (key === null) return null;
        // The replacement id is minted here, not on the next edit: the dirty
        // sweep skips a row with no id and the edit listener routes by id, so
        // a detach that left `draftId` null would keep the content local
        // until the user typed again.
        const previousId = ensureDraft(get().drafts, key).draftId;
        if (previousId === null) return null;
        const draftId = mintDraftId();
        set((state) => {
          const current = ensureDraft(state.drafts, key);
          return {
            drafts: {
              ...state.drafts,
              [key]: forkedDraft(current, draftId, previousId),
            },
          };
        });
        notifyDraftLocalEdit(draftId);
        return { previousId, draftId };
      },
      fenceAndDetachSubmittedDraft: (address, draftId, request) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        const clear =
          typeof request === "object" &&
          request !== null &&
          "clearAndRetire" in request;
        const target = clear ? request.clearAndRetire : request;
        const detach = () => {
          set((state) => {
            const current = ensureDraft(state.drafts, key);
            if (current.draftId !== draftId) return state;
            return {
              pendingSubmittedDraftDeletes: {
                ...submittedReceipts(current, target),
                ...state.pendingSubmittedDraftDeletes,
              },
              drafts: {
                ...state.drafts,
                [key]: clear
                  ? clearedSubmittedRow(current)
                  : detachedSubmittedRow(current),
              },
            };
          });
        };
        if (!clear) return detach();
        withPhoneComposerWrite({ clearAndRetire: draftId }, detach);
        scheduleLandingImageReconcile();
      },
      completeSubmittedDraftDelete: (result) => {
        const unsupported = typeof result !== "string";
        const draftId = unsupported ? result.unsupported : result;
        if (unsupported && composerDeleteAwaitingProof(draftId)) return;
        // `persist` serializes and writes the whole store after every `set`,
        // an unchanged state included, and a drafts listing calls this once
        // per tombstone: an id with nothing pending must not reach `set`.
        const pending = get().pendingSubmittedDraftDeletes;
        if (pending[draftId] === undefined) return;
        const receipt = pending[draftId];
        const finish = () => {
          const current = get().pendingSubmittedDraftDeletes;
          if (current[draftId] !== receipt) return;
          const pendingSubmittedDraftDeletes = { ...current };
          delete pendingSubmittedDraftDeletes[draftId];
          set({ pendingSubmittedDraftDeletes });
        };
        if (phoneStorage !== null) {
          phoneStorage.settle(draftId, { ...receipt, unsupported }, finish);
          return;
        }
        finish();
        const owner = currentDraftOwner();
        if (draftHome.kind === "desktop" && owner !== null) {
          sendDraftFieldEdits(COMPOSER_DRAFTS_KEY, [
            {
              kind: "delete",
              path: [
                "pendingSubmittedDraftDeletes",
                stampDraftKey(owner, draftId),
              ],
            },
          ]);
        }
      },
      setComposerDraftTitles: (address, chatTitle, epicTitle) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        set((state) => {
          const current = state.drafts[key];
          if (current === undefined) return state;
          // An unanswered projector must not blank a label the list already
          // has - see the interface doc. Each title is kept independently:
          // the epic title resolves through a different read than the chat's
          // and routinely arrives first.
          const nextChatTitle = chatTitle ?? current.chatTitle;
          const nextEpicTitle = epicTitle ?? current.epicTitle;
          if (
            current.chatTitle === nextChatTitle &&
            current.epicTitle === nextEpicTitle
          ) {
            return state;
          }
          return {
            drafts: {
              ...state.drafts,
              [key]: {
                ...current,
                chatTitle: nextChatTitle,
                epicTitle: nextEpicTitle,
              },
            },
          };
        });
      },
    }),
    {
      ...basePersistOptions(COMPOSER_DRAFTS_KEY),
      // On the desktop the main process keeps the drafts: the record is
      // routed, and Local Storage's drafts, the retired records folded in,
      // are taken in once (`importLegacyLocalStorage`). Elsewhere every
      // read of the saved drafts first moves this device's drafts from the
      // retired chat-id-keyed record, row by row (`adoptLegacyComposerDrafts`).
      // On the read, not at module load, so a rehydrate meets the same rule
      // as the first launch.
      // On the desktop the record is handed over as a value: a keystroke's
      // write and the read that follows it never serialize or parse every
      // stored draft.
      storage:
        draftHome.kind === "desktop"
          ? routedRecordStorage<PersistedComposerDrafts>({
              isEnabled: () => syncDraftOwnerFromAuth() !== null,
            })
          : createJSONStorage<PersistedComposerDrafts>(() => {
              phoneStorage = composerDraftStorage(window.localStorage);
              return phoneStorage;
            }),
      // Serialization boundary: a persisted chat draft NEVER carries base64.
      // The in-memory `drafts` map is canonical and DOES hold a paste's
      // still-pending b64 node - that node is the work token its background
      // prepare+hash+store job is keyed on, and the composer re-enters ingest
      // for it on every document change - so the strip lives only here, at the
      // localStorage seam. A hash-only node, whose bytes are durable in the
      // composer image store, always survives, and `blobHashes` on the draft
      // mirror's write is derived from those same hashes, which is what shrank
      // the debounced `drafts.upsert` bodies from megabytes to a few KB.
      //
      // `selection` travels WITH the strip, and is dropped when the strip
      // actually removes a node. The previous note here reasoned that the image
      // node "is still there in memory", which is true and answers the wrong
      // question: what the caret is applied to on the next launch is the
      // REHYDRATED document, and that is the stripped copy - one node shorter,
      // with every position after the removed image shifted. See
      // `stripBase64ImageNodesWithSelection` for why it is dropped rather than
      // rebased.
      partialize: (state): PersistedComposerDrafts => {
        const owner =
          phoneStorage === null
            ? currentDraftOwner()
            : phoneStorage.projectionOwner();
        if (owner === null) {
          return {
            pendingSubmittedDraftDeletes: {},
            drafts: {},
          };
        }
        // The shared drafts never carry canvas evidence: each window keeps
        // its own, including across reload. On the desktop that is this
        // window's entry under `canvasByWindow`, and no other window's.
        let canvasByWindow: PersistedComposerDrafts["canvasByWindow"];
        if (draftHome.kind === "local") {
          if (!isDraftOwnerResetting()) {
            persistWindowCanvasAnnotations(state.drafts);
          }
        } else if (draftHome.windowId !== null) {
          canvasByWindow = windowCanvasAnnotationsProjection(
            state.drafts,
            draftHome.windowId,
            owner,
          );
        }
        return {
          ...(canvasByWindow === undefined ? {} : { canvasByWindow }),
          pendingSubmittedDraftDeletes: stampRecordEntries(
            state.pendingSubmittedDraftDeletes,
            owner,
          ),
          drafts: savedComposerRows(state.drafts, owner),
        };
      },
      // Synchronous localStorage hydration can finish during `create(...)`,
      // before an `onFinishHydration` subscriber can be registered. Normalize
      // at the merge boundary so legacy revisions are safe on initial import.
      merge: (persistedState, currentState) => {
        unchangedByRead = null;
        const owner = currentDraftOwner();
        if (owner === null) {
          observedResetEpochs.clear();
          return {
            ...currentState,
            drafts: {},
            pendingSubmittedDraftDeletes: {},
          };
        }
        rememberResetEpochs(currentState.drafts);
        if (phoneStorage?.keepUnsaved()) return currentState;
        maybeClaimDesktopComposerDrafts(persistedState, owner);
        const scopedState = scopePersistedComposerState(persistedState, owner);
        const windowAnnotations = savedWindowAnnotations(persistedState, owner);
        if (
          !hasDraftMap(scopedState) &&
          Object.keys(windowAnnotations).length === 0
        )
          return currentState;
        // A row this window holds is kept before anything is decoded, so a
        // read decodes only the rows that are not this window's own.
        const { kept: held, restamped } = rowsServedAsHeld(
          scopedState,
          currentState.drafts,
        );
        const decoded = advanceProjectedResetEpochs(
          replacementRows(
            parsePersistedComposerDrafts(savedDraftRows(scopedState, held)),
            currentState.drafts,
          ),
          currentState.drafts,
        );
        rememberReadRows(scopedState, held, decoded);
        // In the record's order, as a read that decoded every row gave them:
        // a lookup by draft id takes the first row that matches.
        const drafts: Partial<Record<string, DraftState>> = {};
        for (const key of hasDraftMap(scopedState)
          ? Object.keys(scopedState.drafts)
          : []) {
          const draft = held[key] ?? decoded[key];
          if (draft !== undefined) drafts[key] = draft;
        }
        for (const key of phoneStorage?.heldBack() ?? []) {
          const draft = currentState.drafts[key];
          if (draft !== undefined) drafts[key] = draft;
        }
        mergeWindowAnnotationsIntoDrafts(drafts, windowAnnotations, held);
        Object.assign(
          drafts,
          rowsPreservedOverStaleOwnProjection(drafts, currentState.drafts),
        );
        keepDesktopPendingImagesAcrossDeletedSlots(drafts, currentState.drafts);
        keepPendingPastes(drafts, currentState.drafts, scopedState);
        const { pendingSubmittedDraftDeletes, movedFences } =
          savedFences(scopedState);
        keepUnchangedReceipts(pendingSubmittedDraftDeletes, currentState);
        if (phoneStorage !== null) {
          const detached = recoverInterruptedDetaches(
            drafts,
            pendingSubmittedDraftDeletes,
          );
          phoneStorage.hydrated(
            {
              drafts: savedComposerRows(drafts, owner),
              pendingSubmittedDraftDeletes: stampRecordEntries(
                pendingSubmittedDraftDeletes,
                owner,
              ),
            },
            { movedFences, detached },
            new Set(
              Object.keys(drafts).filter((key) => {
                const row = drafts[key];
                return (
                  row !== undefined &&
                  containsPendingInlineImageNode(row.content)
                );
              }),
            ),
          );
        }
        sendFenceMoves(movedFences, owner);
        if (
          readHoldsOnlyHeld(
            {
              drafts,
              pendingSubmittedDraftDeletes,
              restamped,
              fencesMoved: movedFences.length > 0,
            },
            currentState,
          )
        ) {
          unchangedByRead = currentState;
          return currentState;
        }
        return { ...currentState, drafts, pendingSubmittedDraftDeletes };
      },
    },
  ),
);

// Counted once the merged record is in the store, so a reader the count
// wakes sees the projection it counts.
useComposerDraftStore.persist.onFinishHydration((state) => {
  const unchanged = state === unchangedByRead && !refusedRestoreOutstanding;
  unchangedByRead = null;
  if (unchanged) return;
  refusedRestoreOutstanding = false;
  useComposerDraftProjection.setState((projection) => ({
    revision: projection.revision + 1,
  }));
});

/**
 * Whether a read of the record holds exactly what this window holds: every
 * row, its place and main's stamp on it, and every fence. Such a read
 * installs nothing and wakes no one.
 */
function readHoldsOnlyHeld(
  read: Pick<ComposerDraftStore, "drafts" | "pendingSubmittedDraftDeletes"> & {
    readonly restamped: boolean;
    readonly fencesMoved: boolean;
  },
  current: ComposerDraftStore,
): boolean {
  return (
    !read.restamped &&
    !read.fencesMoved &&
    sameRows(read.drafts, current.drafts) &&
    sameFences(
      read.pendingSubmittedDraftDeletes,
      current.pendingSubmittedDraftDeletes,
    )
  );
}

function sameRows(
  next: Partial<Record<string, DraftState>>,
  current: Partial<Record<string, DraftState>>,
): boolean {
  const keys = Object.keys(next);
  const currentKeys = Object.keys(current);
  return (
    keys.length === currentKeys.length &&
    keys.every((key, index) => {
      const row = next[key];
      return (
        key === currentKeys[index] && row !== undefined && row === current[key]
      );
    })
  );
}

function keepUnchangedReceipts(
  pendingSubmittedDraftDeletes: ComposerDraftStore["pendingSubmittedDraftDeletes"],
  currentState: ComposerDraftStore,
): void {
  // The same operation may be rehydrated while its issuer awaits
  // the host. Preserve that selection even if another row changed.
  for (const [id, receipt] of Object.entries(pendingSubmittedDraftDeletes)) {
    const prior = currentState.pendingSubmittedDraftDeletes[id];
    if (receipt && prior && sameReceipt(receipt, prior))
      pendingSubmittedDraftDeletes[id] = prior;
  }
}
function sameReceipt(
  a: PendingSubmittedDraftDelete,
  b: PendingSubmittedDraftDelete,
): boolean {
  return (
    a.hostId === b.hostId &&
    a.retract === b.retract &&
    a.receiptId === b.receiptId &&
    (a.checked === b.checked ||
      (a.checked !== undefined &&
        b.checked !== undefined &&
        sameCheckedDraftDelete(a.checked, b.checked)))
  );
}

function sameFences(
  next: Partial<Record<string, PendingSubmittedDraftDelete>>,
  current: Partial<Record<string, PendingSubmittedDraftDelete>>,
): boolean {
  const ids = Object.keys(next);
  return (
    ids.length === Object.keys(current).length &&
    ids.every((id) => {
      const fence = next[id];
      const held = current[id];
      return (
        fence !== undefined && held !== undefined && sameReceipt(fence, held)
      );
    })
  );
}

export function composerDraftTakeSourceForContent(
  address: ChatDraftAddress,
  submittedContent: JsonContent | undefined,
  displayedDraftId: string | null | undefined,
) {
  const draft = readComposerDraftSnapshot(address);
  const { returnedDraftDeliveries: _debts, ...row } = persistedDraftRow(draft);
  const staleDisplayedId =
    displayedDraftId !== undefined &&
    displayedDraftId !== null &&
    displayedDraftId !== draft.draftId;
  if (submittedContent !== undefined) {
    const stripped = stripBase64ImageNodesWithSelection(
      submittedContent,
      null,
    ).content;
    if (staleDisplayedId || !sameDraftHostContent(stripped, row.content)) {
      const targetDraftId = staleDisplayedId ? displayedDraftId : draft.draftId;
      return desktopDraftTakeSource(
        { kind: "chat-composer", key: chatDraftKey(address) },
        targetDraftId,
        {
          ...row,
          draftId: targetDraftId,
          content: stripped,
          selection: null,
          draftEditId: undefined,
          hostRevision: 0,
          ...(staleDisplayedId ? { desktopStaleDisplayedDraft: true } : {}),
        },
      );
    }
  }
  return desktopDraftTakeSource(
    { kind: "chat-composer", key: chatDraftKey(address) },
    draft.draftId,
    row,
  );
}

/**
 * A row as the record keeps it: browser annotations only (canvas evidence is
 * the window's own), and never a pasted image still pending, whose caret
 * goes with it.
 */
export function composerDraftTakeSource(address: ChatDraftAddress) {
  const draft = readComposerDraftSnapshot(address);
  const { returnedDraftDeliveries: _debts, ...row } = persistedDraftRow(draft);
  return desktopDraftTakeSource(
    { kind: "chat-composer", key: chatDraftKey(address) },
    draft.draftId,
    row,
  );
}

/** A same-document remap can land before the editor sees the new id. */
export function admittedComposerDraftId(
  row: DraftState,
  displayed: string,
  hostId: string | null,
  content: JsonContent | undefined,
): string | null {
  const edit = row[ADMITTED_EDIT];
  if (
    !edit ||
    edit.from !== displayed ||
    edit.to !== row.draftId ||
    hostId === null ||
    composerDraftRowIsForeign(row, hostId) ||
    !content ||
    !jsonValuesEqual(row.content, content)
  )
    return null;
  return edit.to;
}

export function recordComposerAuthoredEdit(address: ChatDraftAddress): void {
  recordComposerTransaction(address, () => undefined);
}

function admittedEdit(draft: DraftState, to: string | null) {
  // Only a provisional id minted by this edit can follow main's successor.
  // Another window may still be editing a retired id with identical text.
  const from = draft.draftId;
  if (!from || !to || from === to) return {};
  if (draft[TYPED_ON]?.draftId === from) return { [AWAITING_REPLACEMENT]: to };
  return draft[TYPED_ON]?.draftId === null
    ? { [ADMITTED_EDIT]: { from, to } }
    : {};
}

// React can have received a projection before the editor draws it. Use
// the editor transaction's document even on the next key before paint.
export function recordComposerTransaction(
  address: ChatDraftAddress,
  readBefore: () => JsonContent | undefined,
): void {
  if (!desktopLandingSends()) return;
  const key = chatDraftKey(address);
  const draft = readComposerDraftSnapshot(address);
  const { returnedDraftDeliveries: _debts, ...row } = persistedDraftRow(draft);
  const before = readBefore() ?? draft[TYPED_ON]?.content;
  const authored = authoredDesktopDraft(
    { kind: "chat-composer", key },
    draft.draftId,
    row,
    before && savedEditBase(before),
  );
  if (!authored) return;
  const parsedJoined =
    authored.joined &&
    parsePersistedComposerDrafts({
      [key]: parseMirroredDraftRow(authored.joined),
    })[key];
  const joined =
    parsedJoined && withPreservedPendingBase64Images(parsedJoined, draft);
  const sameDocument = joined && jsonValuesEqual(draft.content, joined.content);
  const next = {
    ...draft,
    ...(joined && {
      ...(sameDocument && admittedEdit(draft, joined.draftId)),
      ...editFrom(undefined),
      ...joined,
      generation: draft.generation,
      syncedGeneration: draft.syncedGeneration,
      browserAnnotations: draft.browserAnnotations,
      resetEpoch: draft.resetEpoch + Number(!sameDocument),
      revision: draft.revision + 1,
    }),
    draftEditId: authored.draftEditId,
    [TYPED_ON]: undefined,
    ...(isJsonContent(authored.saving, 0) && {
      [EDIT_START]: authored.saving,
      [PROJECTED_START]: undefined,
    }),
  };
  useComposerDraftStore.setState((state) => ({
    drafts: { ...state.drafts, [key]: next },
  }));
  // After Send, main can admit the edit under the successor's id. The
  // original notification scheduled a save for the provisional id.
  if (
    next.draftId &&
    next.draftId !== draft.draftId &&
    next.generation > next.syncedGeneration
  )
    notifyDraftLocalEdit(next.draftId);
}

/**
 * What became of a prompt put back into a composer's draft. `claimed`: an
 * earlier restore of the same claim was saved already; `unacknowledged`: one
 * was, and the host has not been told it landed.
 */
export type ComposerDraftRestore =
  | "restored"
  | "claimed"
  | "unacknowledged"
  | "refused";

// Receipt replay can be the first publication after interruption, or the
// user may already have consumed the restored row.
function publishRestoredComposerDraft(
  address: ChatDraftAddress,
  restoredId: string | null,
): void {
  const live = readComposerDraftSnapshot(address);
  if (
    restoredId !== null &&
    live.draftId === restoredId &&
    live.generation > live.syncedGeneration
  )
    notifyDraftLocalEdit(restoredId);
}

interface BrowserDraftRestoreOptions {
  readonly unsent?: {
    readonly messageId: string;
    readonly unconfirmedActionId?: string | undefined;
    readonly browserAnnotations: readonly BrowserAnnotationRecord[];
  };

  readonly current?: () => boolean;
  readonly ordinaryDeliveryCurrent?: () => boolean;
  readonly onRecovery?: () => void;
  readonly onCommitted?: () => void;
}

function isBrowserDraftRestoreCurrent(
  current: (() => boolean) | BrowserDraftRestoreOptions,
  claim: ChatDraftRestoreClaim,
): boolean {
  if (typeof current === "function") {
    return supportsExclusiveDraftWrites() && current();
  }
  if (current.unsent)
    return claim.kind === "refused-send" && current.current?.() === true;
  if (current.ordinaryDeliveryCurrent !== undefined) {
    return (
      claim.kind === "message-delivery" && current.ordinaryDeliveryCurrent()
    );
  }
  return supportsExclusiveDraftWrites() && current.current?.() === true;
}

/** The journal replays the merged row and its receipt before another
 * grant can consume, edit or restore the same delivery. */
export async function restoreBrowserComposerDraft(
  address: ChatDraftAddress,
  merge: (content: JsonContent) => JsonContent | null,
  claim: ChatDraftRestoreClaim | null,
  current: (() => boolean) | BrowserDraftRestoreOptions,
): Promise<ComposerDraftRestore> {
  const key = writableChatDraftKey(address);
  const storage = phoneStorage;
  const lifetime = captureDraftOwnerLifetime();
  if (
    !key ||
    !storage ||
    !claim ||
    !lifetime ||
    lifetime.owner !== claim.accountId ||
    address.epicId !== claim.epicId ||
    address.chatId !== claim.chatId
  )
    return "refused";
  const onRecovery =
    typeof current === "function" ? undefined : current.onRecovery;
  const active = () =>
    draftOwnerLifetimeCurrent(lifetime) &&
    isBrowserDraftRestoreCurrent(current, claim);
  if (!active()) return "refused";
  const scope = [
    claim.kind,
    claim.hostId,
    claim.epicId,
    claim.chatId,
    claim.id,
  ];
  const build = () => {
    const prior = readComposerDraftSnapshot(address);
    if (containsPendingInlineImageNode(prior.content)) return null;
    const content = merge(prior.content);
    if (!content || containsPendingInlineImageNode(content) || !active())
      return null;
    // A pre-restore tab still has the old identity. Its next keystroke
    // must become a conflict rather than overwrite an acknowledged return.
    const draftId = mintSendableComposerDraftId();
    const base =
      prior.draftId === null
        ? prior
        : forkedDraft(prior, draftId, prior.supersedes ?? prior.draftId);
    const unsent = typeof current === "function" ? undefined : current.unsent;
    const browserAnnotations = mergeBrowserAnnotationRecords(
      prior.browserAnnotations,
      unsent?.browserAnnotations ?? [],
    );
    const restored: DraftState = {
      ...base,
      ...editedHere(base),
      draftId,
      content,
      browserAnnotations,
      recoveredPrompts: retainedRecoveredPrompts(prior, content, true),
      selection: null,
      lastTouchedAt: Date.now(),
      generation: prior.generation + 1,
      revision: prior.revision + 1,
      resetEpoch: prior.resetEpoch + 1,
    };
    const row: unknown = persistedDraftRow(
      unsent?.unconfirmedActionId === undefined
        ? restored
        : {
            ...restored,
            recoveredPrompts: restoredPromptParts(prior, restored, {
              messageId: unsent.messageId,
              actionId: unsent.unconfirmedActionId,
            }),
          },
    );
    if (!isFieldRecord(row)) return null;
    const undo = browserAnnotations.some(
      (card) => card.source.kind === "canvas",
    )
      ? prepareCanvasPromotion(lifetime, key, draftId, {
          original: prior.browserAnnotations,
          current: browserAnnotations,
        })
      : undefined;
    return { row, undo };
  };
  const projection = useComposerDraftProjection.getState();
  const retry = () => {
    if (
      draftOwnerLifetimeCurrent(lifetime) &&
      useComposerDraftProjection.getState() === projection
    )
      useComposerDraftProjection.setState({
        revision: projection.revision + 1,
      });
  };
  try {
    const result = await requireAccountStorageLock((turn) =>
      turn("save", () =>
        storage.restore(key, scope, build, {
          current: active,
          retry,
          onRecovery,
          onCommitted:
            typeof current === "function" ? undefined : current.onCommitted,
        }),
      ),
    );
    if (result === "refused" || !draftOwnerLifetimeCurrent(lifetime))
      return "refused";
    publishRestoredComposerDraft(address, result.draftId);
    return active() ? result.status : "refused";
  } catch {
    return "refused";
  }
}

/** A row that keeps taking sibling edits leaves the restore for its next run. */
const RESTORE_ATTEMPTS = 3;

/**
 * Puts a prompt back into the draft at `address` from outside its editor.
 * `write` merges it into the draft as it stands, through the store's own
 * actions; where the window keeps its own drafts, that is the restore.
 *
 * On the desktop main admits the result only over the slot as it was read
 * before `write` ran ({@link observedDraftSlot}): the row's id and edit, or
 * no row. Only a sibling's later edit of that same row sends `write` round
 * again, over main's row; anything else - a row replaced or written into an
 * empty slot since, a clear - is `refused` and leaves the draft as it was, for
 * the restorer to resolve its target again when main's next projection
 * arrives. `claim` is saved with the row before main answers, once across
 * every window.
 */
export function restoreComposerDraft(
  address: ChatDraftAddress,
  write: () => void | boolean,
  claim: ChatDraftRestoreClaim | null,
): ComposerDraftRestore {
  const restored = admitComposerDraftRestore(address, write, claim);
  if (restored === "refused") refusedRestoreOutstanding = true;
  return restored;
}

function rowForDraftRestore(
  written: DraftState,
  claim: ChatDraftRestoreClaim | null,
) {
  const saved = persistedDraftRow(written);
  // A waiting Edit can lose both its reply and its read before quit.
  // Keep its outstanding deliveries with the document main commits.
  if (claim?.kind === "refused-send" && claim.id.startsWith(UNSENT_EDIT_PREFIX))
    return saved;
  const { returnedDraftDeliveries: _debts, ...row } = saved;
  return row;
}

function admitComposerDraftRestore(
  address: ChatDraftAddress,
  write: () => void | boolean,
  claim: ChatDraftRestoreClaim | null,
): ComposerDraftRestore {
  const key = writableChatDraftKey(address);
  if (key === null || syncDraftOwnerFromAuth() === null) return "refused";
  if (!desktopLandingSends()) {
    return write() === false ? "refused" : "restored";
  }
  let expected = observedDraftSlot(key);
  for (let attempt = 0; attempt < RESTORE_ATTEMPTS; attempt += 1) {
    const before = useComposerDraftStore.getState().drafts[key];
    const result = { refused: false };
    projectRoutedStore(COMPOSER_DRAFTS_KEY, () => {
      result.refused = write() === false;
    });
    if (result.refused) return "refused";
    const written = ensureDraft(useComposerDraftStore.getState().drafts, key);
    const row = rowForDraftRestore(written, claim);
    const answer =
      written.draftId === null
        ? null
        : restoredDesktopDraft(
            { kind: "chat-composer", key },
            { ...row, draftId: written.draftId },
            expected,
            claim,
          );
    // The editor took the written document; a new reset epoch hands it back
    // the row as it was, and the record's baseline returns to it.
    const resetEpoch = written.resetEpoch + 1;
    projectDraftRow(
      key,
      before === undefined ? undefined : { ...before, resetEpoch },
    );
    if (answer?.kind === "restored") {
      // Written as an ordinary edit, so the record saves the whole row over
      // that baseline: its returned deliveries and this window's canvas
      // evidence included.
      useComposerDraftStore.setState((state) => ({
        drafts: {
          ...state.drafts,
          [key]: {
            ...written,
            [TYPED_ON]: undefined,
            draftId: answer.draftId,
            draftEditId: answer.editId,
            resetEpoch,
          },
        },
      }));
      return "restored";
    }
    if (answer === null || answer.kind === "refused") return "refused";
    if (answer.kind === "claimed")
      return answer.acknowledged ? "claimed" : "unacknowledged";
    const base = sameRowConflictBase(key, expected, answer, before);
    if (base === null) return "refused";
    projectDraftRow(key, { ...base, resetEpoch });
    expected = { kind: "row", draftId: answer.draftId, editId: answer.editId };
  }
  return "refused";
}

/** The slot at `key` as a restore reads it before writing. */
function observedDraftSlot(key: string): DraftRestoreExpectation {
  const row = useComposerDraftStore.getState().drafts[key];
  return row === undefined || row.draftId === null
    ? { kind: "empty" }
    : { kind: "row", draftId: row.draftId, editId: row.draftEditId ?? null };
}

/**
 * Main's row after a sibling's later edit of the row the restore read, as
 * this store keeps it, with this window's canvas evidence carried over: the
 * record never holds that. `null` for any other answer.
 */
function sameRowConflictBase(
  key: string,
  expected: DraftRestoreExpectation,
  conflict: {
    readonly draftId: string;
    readonly row: string;
  },
  before: DraftState | undefined,
): DraftState | null {
  if (expected.kind !== "row" || conflict.draftId !== expected.draftId)
    return null;
  return draftFromSlot(key, conflict, before);
}

function draftFromSlot(
  key: string,
  slot: { readonly draftId: string; readonly row: string },
  before: DraftState | undefined,
): DraftState | null {
  let saved: unknown;
  try {
    saved = JSON.parse(slot.row);
  } catch {
    return null;
  }
  const parsed = parsePersistedComposerDrafts({ [key]: saved })[key];
  if (parsed === undefined || parsed.draftId !== slot.draftId) return null;
  const withPendingImages =
    before === undefined
      ? parsed
      : withPreservedPendingBase64Images(parsed, before);
  const canvas = (before?.browserAnnotations ?? []).filter(
    (record) => record.source.kind !== "browser",
  );
  return {
    ...withPendingImages,
    browserAnnotations: [...withPendingImages.browserAnnotations, ...canvas],
  };
}

/**
 * Whether the composer restoring into `address` shows the draft main handed
 * back: main still holds it at that slot and this window projects it there.
 * `pending` while main holds it there and the projection has not arrived.
 */
export function composerShowsHandBack(
  address: ChatDraftAddress,
  handBack: MainDraftHandBack,
): "shown" | "hidden" | "pending" {
  const to = handBack.returnedTo;
  const owner = currentDraftOwner();
  const key = chatDraftKey(address);
  if (
    to === null ||
    owner === null ||
    !handBack.holdsReturn ||
    to.address.kind !== "chat-composer" ||
    to.address.key !== stampDraftKey(owner, key)
  )
    return "hidden";
  return useComposerDraftStore.getState().drafts[key]?.draftId === to.draftId
    ? "shown"
    : "pending";
}

// A projection of the take (an empty slot) can arrive after Edit. Protect
// just the document on screen, and only while main still holds that slot.
const claimedDocuments = new WeakMap<JsonContent, DraftOwnerLifetime>();

function keepClaimedDocument(key: string, current: DraftState): boolean {
  const lifetime = claimedDocuments.get(current.content);
  if (!lifetime || !current.draftId || !draftOwnerLifetimeCurrent(lifetime))
    return false;
  const slot = pendingDesktopComposerSaves(
    lifetime.owner,
    key,
    current.draftId,
  );
  return slot === null || slot.row !== null;
}

export type ClaimedDraftExtras = Pick<
  DraftState,
  "browserAnnotations" | "returnedDraftDeliveries"
>;

// The desktop slot omits window-owned canvas cards and the deliveries the
// draft owes. Carry them from this Edit only, without reusing its old text.
function withClaimedExtras(
  row: DraftState,
  extras: ClaimedDraftExtras | null,
): DraftState {
  if (!extras) return row;
  const browserAnnotations = mergeBrowserAnnotationRecords(
    row.browserAnnotations,
    extras.browserAnnotations.filter((card) => card.source.kind !== "browser"),
  );
  const returnedDraftDeliveries =
    row.returnedDraftDeliveries ?? extras.returnedDraftDeliveries;
  return browserAnnotations === row.browserAnnotations &&
    returnedDraftDeliveries === row.returnedDraftDeliveries
    ? row
    : { ...row, browserAnnotations, returnedDraftDeliveries };
}

/** Save only this window's cards, independently of the slot read. */
export function persistClaimedCanvas(
  claim: ChatDraftRestoreClaim,
  extras: ClaimedDraftExtras | null,
): void {
  if (
    !extras ||
    draftHome.kind !== "desktop" ||
    draftHome.windowId === null ||
    currentDraftOwner() !== claim.accountId
  )
    return;
  const key = chatDraftKey(claim);
  const { windowId } = draftHome;
  const stamped = stampDraftKey(claim.accountId, key);
  const cards = windowCanvasAnnotationsProjection(
    { [key]: extras },
    windowId,
    claim.accountId,
  )[windowId];
  if (Object.hasOwn(cards, stamped)) {
    sendDraftFieldEdits(COMPOSER_DRAFTS_KEY, [
      {
        kind: "set",
        path: ["canvasByWindow", windowId, stamped],
        value: cards[stamped],
      },
    ]);
  }
}

/** A receipt proves the handoff, not that this window has drawn the draft. */
export function projectClaimedComposerDraft(
  claim: ChatDraftRestoreClaim,
  extras: ClaimedDraftExtras | null,
): "shown" | "taken" | "waiting" | "unread" | "saved" {
  const key = writableChatDraftKey(claim);
  const lifetime = captureDraftOwnerLifetime();
  if (!key || lifetime?.owner !== claim.accountId) return "unread";

  const original = readComposerDraftSnapshot(claim);
  if (original.draftId) claimedDocuments.set(original.content, lifetime);
  for (let attempt = 0; attempt < RESTORE_ATTEMPTS; attempt += 1) {
    const before = readComposerDraftSnapshot(claim);
    const slot = readClaimedDesktopDraft(claim);
    if (!slot || !draftOwnerLifetimeCurrent(lifetime)) return "unread";
    if (readComposerDraftSnapshot(claim) !== before) continue;
    if (slot.kind === "claimed-draft-taken") return "taken";
    if (slot.kind === "draft-take-waiting") return "waiting";
    const saved = draftFromSlot(key, slot, before);
    if (saved === null) return "saved";
    const row = claimedDraftToShow(key, original, before, saved);
    if (!row) return "saved";
    const next = withClaimedExtras(row, slot.acknowledged ? null : extras);
    claimedDocuments.set(next.content, lifetime);
    if (next !== before) {
      // The normal preference write also supersedes a pending empty take.
      useComposerDraftStore.setState((state) => ({
        drafts: { ...state.drafts, [key]: next },
      }));
      publishRestoredComposerDraft(claim, next.draftId);
    }
    return "shown";
  }
  return "unread";
}

function claimedDraftToShow(
  key: string,
  original: DraftState,
  before: DraftState,
  saved: DraftState,
): DraftState | null {
  if (!saved.draftEditId) return null;
  // If the editor advanced during the read, only verify its newer
  // document against main. Never install a read over that edit.
  if (
    before.draftId === saved.draftId &&
    before.draftEditId === saved.draftEditId
  )
    return jsonValuesEqual(before.content, saved.content) ? before : null;
  // An editor transaction whose admission failed can have a provisional
  // id unrelated to the slot. Keep that local work across later reads too.
  if (before[TYPED_ON] !== undefined) {
    noteUnansweredComposerSave(before);
    return null;
  }
  if (
    before !== original ||
    staleOwnDraftProjection({ kind: "chat-composer", key }, before, saved)
  )
    return null;
  return { ...saved, resetEpoch: before.resetEpoch + 1 };
}

/** Sets this window's projection of one row without writing it to main. */
function projectDraftRow(key: string, row: DraftState | undefined): void {
  projectRoutedStore(COMPOSER_DRAFTS_KEY, () => {
    useComposerDraftStore.setState((state) => {
      const { [key]: _replaced, ...rest } = state.drafts;
      return { drafts: row === undefined ? rest : { ...rest, [key]: row } };
    });
  });
}

function withPreservedPendingBase64Images(
  incoming: DraftState,
  local: DraftState,
): DraftState {
  const preserved = preservePendingBase64Images(
    local.content,
    local.selection,
    incoming.content,
    incoming.selection,
  );
  if (
    preserved.content === incoming.content &&
    preserved.selection === incoming.selection
  ) {
    return incoming;
  }
  return {
    ...incoming,
    content: preserved.content,
    selection: preserved.selection,
  };
}

function keepDesktopPendingImagesAcrossDeletedSlots(
  drafts: Partial<Record<string, DraftState>>,
  current: ComposerDraftStore["drafts"],
): void {
  if (draftHome.kind !== "desktop" || isDraftOwnerResetting()) return;
  for (const [key, heldDraft] of Object.entries(current)) {
    if (
      heldDraft === undefined ||
      heldDraft.draftId === null ||
      drafts[key] !== undefined ||
      !hasPendingBase64Images(heldDraft.content)
    ) {
      continue;
    }
    const preserved = preservePendingBase64Images(
      heldDraft.content,
      heldDraft.selection,
      EMPTY_COMPOSER_CONTENT,
      null,
    );
    drafts[key] = {
      ...detachedSubmittedRow(heldDraft),
      content: preserved.content,
      selection: preserved.selection,
      draftId: mintSendableComposerDraftId(),
      draftEditId: undefined,
      generation: 1,
      syncedGeneration: 0,
      resetEpoch:
        heldDraft.resetEpoch +
        Number(!jsonValuesEqual(heldDraft.content, preserved.content)),
      revision: heldDraft.revision + 1,
    };
  }
}

function persistedDraftRow(draft: DraftState): DraftState {
  const start = draft[EDIT_START] ?? draft[PROJECTED_START];
  return {
    ...draft,
    ...(draftHome.kind === "desktop" &&
      draft.generation > draft.syncedGeneration && {
        ...(draft[EDIT_BASE] && {
          desktopEditBase: savedEditBase(draft[EDIT_BASE]),
        }),
        ...(start &&
          start !== draft[EDIT_BASE] && {
            desktopEditStart: savedEditBase(start),
          }),
      }),
    browserAnnotations: draft.browserAnnotations.filter(
      (record) => record.source.kind === "browser",
    ),
    ...stripBase64ImageNodesWithSelection(draft.content, draft.selection),
  };
}

// Reapply a retired editor's joined draft once main has projected the
// very same row and edit. Until then its displayed id must keep refusing
// the take, even when the other window wrote exactly the same text.
function projectedEdit(draft: DraftState): DraftState {
  if (!draft.draftEditId || draft[AWAITING_REPLACEMENT] !== draft.draftId)
    return draft;
  return {
    ...draft,
    [AWAITING_REPLACEMENT]: undefined,
    [COMPOSER_HOST_REFRESH_EPOCH]: draft.resetEpoch + 1,
    resetEpoch: draft.resetEpoch + 1,
  };
}

/**
 * The rows this window holds whose saved copy is its own write of them, on
 * the desktop. A read that comes after this window started writing (the
 * record became known late: an open answered after the store loaded, or a
 * held ledger released) keeps those rows as held, since only memory has a
 * pasted image still pending and the caret around it. A row whose saved copy
 * is anything else is read from the record, except one the last read
 * decoded from the same string, which is already what it reads as.
 *
 * `restamped`: a row is kept whose saved copy main stamped with an edit
 * other than the one this window holds, so main's slot moved on although
 * the row reads the same. Counted once: the next read of the same string
 * finds it in `readRows`.
 */
function rowsServedAsHeld(
  persistedState: unknown,
  held: Partial<Record<string, DraftState>>,
): {
  readonly kept: Partial<Record<string, DraftState>>;
  readonly restamped: boolean;
} {
  const kept: Partial<Record<string, DraftState>> = {};
  let restamped = false;
  if (draftHome.kind !== "desktop" || !hasDraftMap(persistedState)) {
    return { kept, restamped };
  }
  for (const [key, draft] of Object.entries(held)) {
    if (draft === undefined) continue;
    const saved = persistedState.drafts[key];
    if (saved === undefined) continue;
    const read = readRows.get(key);
    if (read !== undefined && read.draft === draft && read.raw === saved) {
      kept[key] = draft;
      continue;
    }
    // The same string is this window's own write; only a different one is
    // decoded, to compare it without main's admission stamp.
    const own = savedRow(draft);
    if (saved === own) {
      kept[key] = projectedEdit(draft);
      continue;
    }
    if (
      serializeUnstampedMirroredDraft(saved) !==
      serializeUnstampedMirroredDraft(own)
    )
      continue;
    const sameEdit =
      parseMirroredDraftRow(saved)?.draftEditId === draft.draftEditId;
    kept[key] = sameEdit ? projectedEdit(draft) : draft;
    if (!sameEdit) restamped = true;
  }
  return { kept, restamped };
}

/**
 * The rows just read on the desktop, each with a reset epoch past the one this
 * window holds when its document differs. Emptying the box after a send moves
 * only this window's epoch, so the draft main puts back when the send is
 * refused reads with the epoch the box already applied, and would stay hidden.
 */
function replacementRows(
  read: Partial<Record<string, DraftState>>,
  held: Partial<Record<string, DraftState>>,
): Partial<Record<string, DraftState>> {
  if (isWebApp()) return rowsReadBesideOtherTabs(read, held);
  if (draftHome.kind !== "desktop") return read;
  const rows = { ...read };
  for (const [key, rawNext] of Object.entries(read)) {
    const current = held[key];
    if (rawNext === undefined || current === undefined) continue;
    const next =
      current.draftId !== null
        ? withPreservedPendingBase64Images(rawNext, current)
        : rawNext;
    rows[key] = next;
    if (
      next.draftId !== current.draftId &&
      next.resetEpoch > current.resetEpoch
    )
      continue;
    if (
      next.draftId === current.draftId &&
      next.draftEditId === current.draftEditId &&
      jsonValuesEqual(next.content, current.content)
    ) {
      rows[key] = { ...next, resetEpoch: projectedEdit(current).resetEpoch };
    } else if (
      next.resetEpoch <= current.resetEpoch &&
      !jsonValuesEqual(next.content, current.content)
    ) {
      rows[key] = { ...next, resetEpoch: current.resetEpoch + 1 };
    } else if (
      next !== rawNext &&
      jsonValuesEqual(next.content, current.content)
    ) {
      rows[key] = {
        ...next,
        selection: current.selection,
        resetEpoch: current.resetEpoch,
      };
    }
  }
  return rows;
}

/**
 * The rows just read on the website, where another browser tab can have
 * written them. A row with the text this tab holds leaves the box and its
 * caret alone. The edit counts go on from this tab's own: an acknowledgement
 * on its way names one of those.
 *
 * A browser can show a tab another one's save late, also under the storage
 * lock, so a row can bring back an older text. The edits say so, never a time.
 */
function rowsReadBesideOtherTabs(
  read: Partial<Record<string, DraftState>>,
  held: Partial<Record<string, DraftState>>,
): Partial<Record<string, DraftState>> {
  const rows = { ...read };
  for (const [key, next] of Object.entries(read)) {
    const current = held[key];
    if (next === undefined || current === undefined) continue;
    const sameDraft = next.draftId !== null && next.draftId === current.draftId;
    const same = next.draftId === current.draftId && holdsTextOf(next, current);
    if (sameDraft && !same && keepsOwnText(next, current)) {
      rows[key] = keptBeside(key, next, current);
      continue;
    }
    const generation = current.generation + (same ? 0 : 1);
    rows[key] = {
      ...next,
      ...editBaseBesideOtherTabs(next, current),
      ...(same
        ? {
            content: current.content,
            selection: current.selection,
            [EDIT_START]: current[EDIT_START],
          }
        : {}),
      resetEpoch: current.resetEpoch + (same ? 0 : 1),
      generation,
      syncedGeneration: staysUnsent(next, current, same)
        ? Math.min(current.syncedGeneration, generation - 1)
        : generation,
    };
  }
  return rows;
}

/**
 * The text that the unsent one in `next` started on. No row in the storage says
 * it, but `current` knows it while both stand on one version of the computer's.
 */
function editBaseBesideOtherTabs(
  next: DraftState,
  current: DraftState,
): Pick<DraftState, typeof EDIT_BASE> {
  if (
    next.draftId !== current.draftId ||
    next.hostRevision !== current.hostRevision ||
    !sameDraftNumbering(next, current)
  )
    return {};
  return {
    [EDIT_BASE]:
      current.generation === current.syncedGeneration
        ? current.content
        : current[EDIT_BASE],
  };
}

/**
 * Only a later version, or one the other of the computer and the cloud counted,
 * covers an edit this tab holds.
 */
function staysUnsent(
  next: DraftState,
  current: DraftState,
  same: boolean,
): boolean {
  return (
    next.generation > next.syncedGeneration ||
    (same &&
      current.generation > current.syncedGeneration &&
      sameDraftNumbering(next, current) &&
      next.hostRevision <= current.hostRevision)
  );
}

/**
 * Whether `next` is `current` as a row holds it: without a picture that is still
 * being stored.
 */
function holdsTextOf(next: DraftState, current: DraftState): boolean {
  const { content } = containsPendingInlineImageNode(current.content)
    ? persistedDraftRow(current)
    : current;
  return JSON.stringify(next.content) === JSON.stringify(content);
}

/** Whether the text of `current` stays when the row says `next`. */
function keepsOwnText(next: DraftState, current: DraftState): boolean {
  if (!hasEditsOf(next, current))
    // Both have edits: this tab gives up only what was not typed in it.
    return hasEditsOf(current, next) || current.editedBy === thisPage();
  // The computer's later version need not be in the row yet.
  return (
    hasEditsOf(current, next) &&
    sameDraftNumbering(next, current) &&
    next.hostRevision < current.hostRevision
  );
}

function keptBeside(
  key: string,
  next: DraftState,
  current: DraftState,
): DraftState {
  if (current.editedBy !== thisPage()) return current;
  if (hasEditsOf(current, next)) {
    queueMicrotask(() => saveRowAgain(key, current));
    return current;
  }
  // Somebody else types in it too. The computer gets one of the two texts, so
  // its answer must not replace this one.
  return {
    ...current,
    syncedGeneration: Math.min(
      current.syncedGeneration,
      current.generation - 1,
    ),
  };
}

/** Only a changed row is written, so its time moves on by the least. */
function saveRowAgain(key: string, row: DraftState): void {
  useComposerDraftStore.setState((state) =>
    state.drafts[key] === row
      ? {
          drafts: {
            ...state.drafts,
            [key]: { ...row, lastTouchedAt: row.lastTouchedAt + 1 },
          },
        }
      : state,
  );
}

// Only this window's failed edit needs protection. A caret move or a title
// update replaces the row object without changing the document it owns.
const unansweredSaves = new WeakMap<
  JsonContent,
  { readonly edit: DraftState; displaced: boolean }
>();

export function noteUnansweredComposerSave(edit: DraftState): void {
  if (
    (edit[EDIT_START] === undefined && edit[TYPED_ON] === undefined) ||
    !contentIsSubmittable(edit.content)
  )
    return;
  if (!unansweredSaves.has(edit.content))
    unansweredSaves.set(edit.content, {
      edit,
      displaced: edit[TYPED_ON] !== undefined,
    });
}

function keepUnansweredEdit(
  key: string,
  current: DraftState,
  incoming: DraftState | undefined,
): DraftState | null {
  const failed = unansweredSaves.get(current.content);
  if (
    failed === undefined ||
    failed.edit.draftId !== current.draftId ||
    failed.edit.draftEditId !== current.draftEditId ||
    failed.edit.revision !== current.revision ||
    current.generation <= current.syncedGeneration
  )
    return null;
  if (incoming !== undefined && incoming.draftId !== null) {
    if (
      incoming.draftId === current.draftId &&
      incoming.draftEditId === current.draftEditId &&
      jsonValuesEqual(incoming.content, current.content)
    )
      return null;
    failed.displaced = true;
    return current;
  }
  // The same edit can still have been sent by a second window. Only
  // recover a local-only edit or one displaced by a different draft.
  if (
    !failed.displaced &&
    current.draftId !== null &&
    desktopLandingDraftAdmission(current.draftId) === "retired"
  )
    return null;
  const successor = {
    ...detachedSubmittedRow(current),
    draftId: mintDraftId(),
    draftEditId: undefined,
    generation: 1,
    syncedGeneration: 0,
    ...editFrom(EMPTY_COMPOSER_CONTENT),
  };
  const { returnedDraftDeliveries: _debts, ...row } =
    persistedDraftRow(successor);
  const answer = restoredDesktopDraft(
    { kind: "chat-composer", key },
    { ...row, draftId: successor.draftId },
    { kind: "empty" },
    null,
  );
  if (answer.kind !== "restored") return current;
  unansweredSaves.delete(current.content);
  return { ...successor, draftId: answer.draftId, draftEditId: answer.editId };
}

// A pending projection with the same edit sequence cannot restart an acknowledged save.
function alreadyAcknowledgedEdit(
  current: DraftState,
  incoming: DraftState,
): boolean {
  return Boolean(
    current.draftEditId &&
    current.draftEditId === incoming.draftEditId &&
    current.draftId === incoming.draftId &&
    current.generation === current.syncedGeneration &&
    incoming.generation > incoming.syncedGeneration &&
    current.hostRevision >= incoming.hostRevision &&
    (incoming.ownerHostId === null ||
      current.ownerHostId === incoming.ownerHostId) &&
    sameDraftNumbering(current, incoming),
  );
}

function rowsPreservedOverStaleOwnProjection(
  persisted: Partial<Record<string, DraftState>>,
  held: Partial<Record<string, DraftState>>,
): Partial<Record<string, DraftState>> {
  const kept: Partial<Record<string, DraftState>> = {};
  if (draftHome.kind !== "desktop") return kept;
  for (const [key, current] of Object.entries(held)) {
    if (current === undefined) continue;
    const incoming = persisted[key];
    if (incoming === undefined && keepClaimedDocument(key, current)) {
      kept[key] = current;
      continue;
    }
    const local = keepUnansweredEdit(key, current, incoming);
    if (local !== null) {
      kept[key] = local;
      continue;
    }
    if (incoming === undefined) continue;
    if (alreadyAcknowledgedEdit(current, incoming)) {
      kept[key] = current;
      continue;
    }
    const stale = staleOwnDraftProjection(
      { kind: "chat-composer", key },
      current,
      incoming,
    );
    if (stale === null) continue;
    kept[key] =
      current.draftId === stale.draftId
        ? current
        : {
            ...current,
            draftId: stale.draftId,
            draftEditId: stale.draftEditId,
            ownerHostId: null,
            hostRevision: 0,
            syncedGeneration: 0,
            generation: Math.max(1, current.generation),
            origin: null,
            publication: null,
            supersedes: null,
          };
  }
  return kept;
}

/**
 * The saved submitted-draft fences, each under the id the host now holds.
 * On the desktop the record is written by key, never whole, so a fence this
 * read moves to another id is moved there by name (`movedFences`): the saved
 * key would otherwise outlive the fence's completion and come back on the
 * next read.
 */
function savedFences(persistedState: unknown): {
  readonly pendingSubmittedDraftDeletes: Partial<
    Record<string, PendingSubmittedDraftDelete>
  >;
  readonly movedFences: FenceMove[];
} {
  const pendingSubmittedDraftDeletes: Partial<
    Record<string, PendingSubmittedDraftDelete>
  > = {};
  const movedFences: FenceMove[] = [];
  if (
    !isRecord(persistedState) ||
    !isRecord(persistedState.pendingSubmittedDraftDeletes)
  ) {
    return { pendingSubmittedDraftDeletes, movedFences };
  }
  for (const [draftId, value] of Object.entries(
    persistedState.pendingSubmittedDraftDeletes,
  )) {
    if (!isRecord(value)) continue;
    const hostId = normalizedNullableId(value.hostId);
    if (draftId.length === 0 || hostId === null) continue;
    // A fence keyed by the retired prefixed id guards the same row the host
    // now holds under the derived id.
    const fencedId = migratedLegacyComposerDraftId(draftId);
    const checked =
      value.checked === undefined
        ? null
        : draftsDeleteCheckedRequestSchema.safeParse(value.checked);
    const fence = {
      hostId,
      retract: value.retract === true,
      ...(typeof value.receiptId === "string"
        ? { receiptId: value.receiptId }
        : {}),
      ...(checked?.success ? { checked: checked.data } : {}),
    };
    if (fencedId !== draftId) {
      movedFences.push({ from: draftId, to: fencedId, fence });
    }
    if (pendingSubmittedDraftDeletes[fencedId] !== undefined) continue;
    pendingSubmittedDraftDeletes[fencedId] = fence;
  }
  return { pendingSubmittedDraftDeletes, movedFences };
}

function parsePersistedComposerDrafts(
  savedDrafts: Record<string, unknown>,
): Partial<Record<string, DraftState>> {
  const drafts: Partial<Record<string, DraftState>> = {};
  for (const [key, value] of Object.entries(savedDrafts)) {
    const address = chatDraftAddressFromKey(key);
    if (address === null) continue;
    if (!isRecord(value)) continue;
    if (!isJsonContent(value.content, 0)) continue;
    if (value.selection !== null && !isDraftSelection(value.selection)) {
      continue;
    }
    const draftId = persistedComposerDraftId(value, address.chatId);
    const hostRevision = normalizedNonNegative(value.hostRevision);
    const savedGeneration = normalizedNonNegative(value.generation);
    const hostAcknowledged =
      hostRevision > 0 &&
      savedGeneration === value.generation &&
      savedGeneration === value.syncedGeneration;
    drafts[key] = {
      ...(draftHome.kind === "desktop" &&
        !hostAcknowledged && {
          ...(isJsonContent(value.desktopEditBase, 0) && {
            [EDIT_BASE]: value.desktopEditBase,
          }),
          ...(isJsonContent(value.desktopEditStart, 0) && {
            [PROJECTED_START]: value.desktopEditStart,
          }),
        }),
      content: value.content,
      selection: value.selection,
      browserAnnotations: parseBrowserAnnotationRecords(
        value.browserAnnotations,
      ).filter((record) => record.source.kind === "browser"),
      resetEpoch: normalizedLegacyResetEpoch(value) + 1,
      revision: normalizedLegacyRevision(value),
      ...savedEdits(value),
      draftId,
      draftEditId:
        typeof value.draftEditId === "string" ? value.draftEditId : undefined,
      hostRevision,
      ...parseDraftNumbering(value.numberedBy),
      lastTouchedAt: normalizedNonNegative(value.lastTouchedAt),
      generation: 1,
      // A cleared row owes no write. A saved, acknowledged row must take a
      // newer host copy or tombstone without replaying its old content.
      // Records without acknowledgement still retry their local changes.
      syncedGeneration: draftId === null || hostAcknowledged ? 1 : 0,
      ownerHostId: normalizedNullableId(value.ownerHostId),
      origin: normalizedOrigin(value.origin),
      supersedes: migratedNullableId(normalizedNullableId(value.supersedes)),
      ...parseSupersedesRevision(value.supersedesRevision),
      publication: null,
      chatTitle: normalizedTitle(value.chatTitle),
      epicTitle: normalizedTitle(value.epicTitle),
      recoveredPrompts: recoveredPrompts(value.recoveredPrompts),
      returnedDraftDeliveries: desktopDraftDeliverySchema
        .array()
        .safeParse(value.returnedDraftDeliveries).data,
    };
  }
  return drafts;
}

const editsSchema = z.object({
  editedBy: z.string().optional().catch(undefined),
  edits: z.record(z.string(), z.number()).optional().catch(undefined),
});

function savedEdits(value: unknown): Pick<DraftState, "editedBy" | "edits"> {
  return isWebApp() ? editsSchema.parse(value) : {};
}

/** What marks a row whose document this browser tab changes now. */
function editedHere({
  edits,
}: DraftState): Pick<DraftState, "editedBy" | "edits"> {
  if (!isWebApp()) return {};
  const tab = authorOfEditHere();
  return { editedBy: tab, edits: { ...edits, [tab]: editsOf(edits, tab) + 1 } };
}

/** A card on a canvas is this window's alone, and in no row. */
function cardsEditedHere(
  current: DraftState,
  next: DraftState["browserAnnotations"],
): Pick<DraftState, "editedBy" | "edits"> {
  const saved = (cards: DraftState["browserAnnotations"]) =>
    cards.filter((card) => card.source.kind === "browser").length;
  return saved(next) === saved(current.browserAnnotations)
    ? {}
    : editedHere(current);
}

function editsOf(edits: DraftState["edits"], tab: string): number {
  return edits !== undefined && Object.hasOwn(edits, tab) ? edits[tab] : 0;
}

/** Whether `row` was made on top of every edit that is in `other`. */
function hasEditsOf(row: DraftState, other: DraftState): boolean {
  return Object.keys(other.edits ?? {}).every(
    (tab) => editsOf(row.edits, tab) >= editsOf(other.edits, tab),
  );
}

function normalizedLegacyResetEpoch(rawDraft: Record<string, unknown>): number {
  const resetEpoch = rawDraft.resetEpoch;
  return typeof resetEpoch === "number" && Number.isFinite(resetEpoch)
    ? resetEpoch
    : 0;
}

/**
 * Storage written before `revision` existed lacks the field despite the
 * static `DraftState` type - JSON crossing the localStorage boundary is not
 * guaranteed to match it. `current.revision + 1` on an `undefined` value
 * produces `NaN`, which then never compares equal to itself
 * (`NaN !== NaN` is always `true`), permanently blocking any compare-and-swap
 * on this field from ever matching that draft again. Normalize once, here, at the one
 * place untrusted persisted data enters the store - everywhere else
 * (`ensureDraft`, `setSnapshot`, `replaceDraft`) only ever reads a value this
 * function already produced or `EMPTY_COMPOSER_DRAFT.revision`, both real
 * numbers, so `no-unnecessary-condition` correctly stays clean past this
 * boundary.
 */
function normalizedLegacyRevision(rawDraft: unknown): number {
  const revision = (rawDraft as { revision?: unknown } | null)?.revision;
  return typeof revision === "number" && Number.isFinite(revision)
    ? revision
    : 0;
}

function setRecoveredPrompts(
  address: ChatDraftAddress,
  parts: readonly RecoveredPrompt[],
): void {
  const key = chatDraftKey(address);
  useComposerDraftStore.setState((state) => {
    const row = state.drafts[key];
    if (!row) return state;
    return {
      drafts: {
        ...state.drafts,
        [key]: { ...row, recoveredPrompts: parts.length ? parts : undefined },
      },
    };
  });
}

// Restores prepend or append. Use the original block references to distinguish
// identical prompts, and verify persisted blocks again before removing them.
function retainedRecoveredPrompts(
  before: DraftState,
  content: JsonContent,
  merge: boolean,
) {
  if (!before.recoveredPrompts?.length) return undefined;
  const blocks = content.content ?? [];
  const prior = before.content.content ?? [];
  const offset = blocks.length - prior.length;
  const prepend =
    merge &&
    offset > 0 &&
    blocks[0] !== prior[0] &&
    sameDraftHostContent(before.content, {
      ...content,
      content: blocks.slice(offset),
    });
  const appended =
    merge &&
    blocks[0] === prior[0] &&
    blocks[prior.length - 1] !== prior.at(-1);
  function moved(part: RecoveredPrompt): RecoveredPrompt {
    if (prepend) return { ...part, start: part.start + offset };
    // appendBlocks consumes a final blank paragraph at the join.
    if (
      appended &&
      part.start + (part.blocks.content?.length ?? 0) === prior.length
    )
      return { ...part, blocks: appendBlocks(part.blocks, []) };
    return part;
  }
  const retained: RecoveredPrompt[] = [];
  for (const part of before.recoveredPrompts) {
    const candidate = moved(part);
    if (stillInDraft(candidate, content)) retained.push(candidate);
    else if (part.annotationIds.length) {
      // Cards belong to their message independently of the editor's empty paragraph.
      retained.push({
        ...part,
        start: 0,
        blocks: { type: "doc", content: [] },
      });
    }
  }
  return retained.length ? retained : undefined;
}

export function trackRecoveredPrompt(
  address: ChatDraftAddress,
  before: DraftState,
  ids: Pick<RecoveredPrompt, "messageId" | "actionId">,
): void {
  setRecoveredPrompts(
    address,
    restoredPromptParts(before, readComposerDraftSnapshot(address), ids),
  );
}

// Store the association with the receipt. Edit owns only what it added.
function restoredPromptParts(
  before: DraftState,
  restored: DraftState,
  { messageId, actionId }: Pick<RecoveredPrompt, "messageId" | "actionId">,
): readonly RecoveredPrompt[] {
  const suffixBlocks = contentIsSubmittable(before.content)
    ? (before.content.content?.length ?? 0)
    : 0;
  const blocks = restored.content.content ?? [];
  const added = {
    type: "doc",
    content: blocks.slice(0, blocks.length - suffixBlocks),
  };

  const part = {
    messageId,
    actionId,
    start: 0,
    blocks: contentIsSubmittable(added)
      ? stripBase64ImageNodes(added)
      : { type: "doc", content: [] },
    annotationIds: restored.browserAnnotations
      .filter(
        (record) =>
          !before.browserAnnotations.some(
            (existing) => existing.annotationId === record.annotationId,
          ),
      )
      .map((record) => record.annotationId),
  };
  return [part, ...(restored.recoveredPrompts ?? [])];
}

/** A real delivery can follow Edit. Re-run the comparison over main's
 * current row if a sibling wrote while this window was disconnected. */
export function removeConfirmedDraftPrompts(
  address: ChatDraftAddress,
  owner: string | null,
  confirmed: (messageId: string, actionId: string) => boolean,
): void {
  if (owner === null) return;
  const matches = (part: RecoveredPrompt) =>
    confirmed(part.messageId, part.actionId);
  if (
    !useComposerDraftStore
      .getState()
      .drafts[chatDraftKey(address)]?.recoveredPrompts?.some(matches) ||
    currentDraftOwner() !== owner
  )
    return;
  restoreComposerDraft(
    address,
    () => {
      const draft = readComposerDraftSnapshot(address);
      const parts = draft.recoveredPrompts ?? [];
      const blocks = [...(draft.content.content ?? [])];
      const keep: RecoveredPrompt[] = [];
      const drafts = useComposerDraftStore.getState();
      let removed = 0;
      let removedCard = false;
      for (const part of parts) {
        const start = Math.max(0, part.start - removed);
        if (!matches(part)) {
          keep.push({ ...part, start });
          continue;
        }
        if (stillInDraft(part, draft.content)) {
          const count = part.blocks.content?.length ?? 0;
          blocks.splice(start, count);
          removed += count;
        }
        for (const id of part.annotationIds) {
          if (
            !draft.browserAnnotations.some((card) => card.annotationId === id)
          )
            continue;
          drafts.removeBrowserAnnotation(address, id);
          removedCard = true;
        }
      }
      if (removed === 0 && !removedCard) return false;
      if (removed > 0)
        drafts.replaceDraft(
          address,
          blocks.length
            ? { ...draft.content, content: blocks }
            : EMPTY_COMPOSER_CONTENT,
          null,
        );
      setRecoveredPrompts(address, keep);
      return true;
    },
    null,
  );
}

export function readComposerDraftSnapshot(
  address: ChatDraftAddress | undefined,
): DraftState {
  if (address === undefined) return EMPTY_COMPOSER_DRAFT;
  // A quote can arrive before the storage event announcing another tab's Clear.
  if (phoneStorage !== null) syncDraftOwnerFromAuth();
  return ensureDraft(
    useComposerDraftStore.getState().drafts,
    chatDraftKey(address),
  );
}

/**
 * Puts a message that was not sent back in the box at `address` and answers
 * whether the box took it. Newer text there wins, a sibling window's that this
 * window has not heard of yet included.
 */
export function giveBackToComposer(
  address: ChatDraftAddress,
  content: JsonContent,
  annotations: readonly BrowserAnnotationRecord[],
): boolean {
  return (
    restoreComposerDraft(
      address,
      () => {
        if (contentIsSubmittable(readComposerDraftSnapshot(address).content))
          return false;
        const store = useComposerDraftStore.getState();
        store.replaceDraft(address, content, null);
        store.restoreBrowserAnnotations(address, annotations);
        return true;
      },
      null,
    ) === "restored"
  );
}

/** A mismatch is an edit, never a queued send. Leave an occupied slot alone,
 * including a sibling window's intervening write on a desktop restore. */
export function retainUnsentOpening(
  destination: ChatDraftAddress,
  content: JsonContent,
  annotations: readonly BrowserAnnotationRecord[],
): boolean {
  return (
    restoreComposerDraft(
      destination,
      () => {
        const prior = readComposerDraftSnapshot(destination);
        if (
          prior.draftId !== null ||
          prior.browserAnnotations.length > 0 ||
          !isEmptyLandingDraftContent(prior.content)
        )
          return false;
        const store = useComposerDraftStore.getState();
        store.replaceDraft(destination, content, null);
        store.restoreBrowserAnnotations(destination, annotations);
        return true;
      },
      null,
    ) === "restored"
  );
}

/**
 * {@link retainUnsentOpening}, which on the website also takes a box that
 * holds something: what it has stays, and `content` goes after it. Paragraphs
 * and files an earlier try put there are not added twice.
 */
export function addUnsentText(
  address: ChatDraftAddress,
  content: JsonContent,
  annotations: readonly BrowserAnnotationRecord[],
): boolean {
  if (!isWebApp()) return retainUnsentOpening(address, content, annotations);
  if (writableChatDraftKey(address) === null || currentDraftOwner() === null)
    return false;
  // Another tab can have written the box since this one read it.
  void useComposerDraftStore.persist.rehydrate();
  const prior = readComposerDraftSnapshot(address).content;
  const store = useComposerDraftStore.getState();
  if (isEmptyLandingDraftContent(prior))
    store.replaceDraft(address, content, null);
  else if (!startsOrEndsWithBlocks(prior, content))
    store.replaceDraft(
      address,
      {
        ...prior,
        content: [...(prior.content ?? []), ...(content.content ?? [])],
      },
      null,
    );
  store.restoreBrowserAnnotations(address, annotations);
  return true;
}

/**
 * The content of the draft at `address` as this device last stored it, or
 * null when none is stored. Every window of the app writes that copy on each
 * edit, while a window's store hears another window's edits only once the
 * host's draft mirror relays them.
 */
export function readStoredComposerDraftContent(
  address: ChatDraftAddress,
): JsonContent | null {
  return readStoredComposerDraft(address)?.content ?? null;
}

function readStoredComposerDraft(address: ChatDraftAddress): DraftState | null {
  const owner = syncDraftOwnerFromAuth();
  if (owner === null) return null;
  const { name, storage } = useComposerDraftStore.persist.getOptions();
  if (name === undefined || storage === undefined) return null;
  const stored = storage.getItem(name);
  if (stored === null || "then" in stored) return null;
  const persisted: unknown = stored.state;
  if (!hasDraftMap(persisted)) return null;
  const key = chatDraftKey(address);
  const stamped = stampDraftKey(owner, key);
  const raw = persisted.drafts[stamped];
  const rows =
    draftHome.kind === "desktop"
      ? deserializedEntries({ [key]: raw })
      : { [key]: raw };
  const drafts = parsePersistedComposerDrafts(rows);
  return drafts[key] ?? null;
}

/**
 * Before the website sends `draftId` to its computer, which takes any later
 * save: whether the saved row has edits this browser tab has not heard of.
 * Then the tab reads the row again, and its own copy must not be sent.
 */
export function catchUpWithStoredComposerDraft(draftId: string): boolean {
  const key = isWebApp() ? findComposerDraftKeyByDraftId(draftId) : null;
  const address = key === null ? null : chatDraftAddressFromKey(key);
  if (key === null || address === null) return false;
  const current = useComposerDraftStore.getState().drafts[key];
  const stored = phoneStorage?.onlyLooking(() =>
    readStoredComposerDraft(address),
  );
  if (!current || !stored) return false;
  const behind =
    stored.draftId === draftId
      ? !hasEditsOf(current, stored) && !keepsOwnText(stored, current)
      : // Sent or cleared in another tab.
        current.editedBy !== thisPage();
  if (!behind) return false;
  readOtherTabs();
  return true;
}

/**
 * The page that typed the text of `draftId`, when it is a chat's box on the
 * website and that is not this page. A text that names nobody is not ours.
 */
export function composerAuthorElsewhere(
  draftId: string,
): { readonly author: string | undefined } | null {
  const row = isWebApp() ? findComposerDraftById(draftId) : null;
  return row === null || row.editedBy === thisPage()
    ? null
    : { author: row.editedBy };
}

/**
 * The dispatch owns the editor projection. Main holds the shared draft
 * until delivery, so closing this editor cannot overwrite a sibling's edit.
 */
export function detachComposerDraftAfterDispatch(
  address: ChatDraftAddress,
): void {
  const key = writableChatDraftKey(address);
  if (key === null) return;
  projectRoutedStore(COMPOSER_DRAFTS_KEY, () => {
    useComposerDraftStore.setState((state) => {
      const current = ensureDraft(state.drafts, key);
      return {
        drafts: {
          ...state.drafts,
          [key]: {
            ...EMPTY_COMPOSER_DRAFT,
            resetEpoch: current.resetEpoch + 1,
            revision: current.revision + 1,
          },
        },
      };
    });
  });
  scheduleLandingImageReconcile();
}

/** Preserve both the parked prompts' deliveries and the newer draft's identity. */
export function mergeWaitingDraftDeliveries(
  address: ChatDraftAddress,
  owed: readonly DesktopDraftDelivery[],
): void {
  if (owed.length === 0) return;
  const key = writableChatDraftKey(address);
  if (key === null) return;
  useComposerDraftStore.setState((state) => {
    const draft = ensureDraft(state.drafts, key);
    const deliveries = new Map<string, DesktopDraftDelivery>();
    for (const entry of [...owed, ...(draft.returnedDraftDeliveries ?? [])])
      if (entry.draftId !== draft.draftId) deliveries.set(entry.draftId, entry);
    return {
      drafts: {
        ...state.drafts,
        [key]: { ...draft, returnedDraftDeliveries: [...deliveries.values()] },
      },
    };
  });
}

/** A refused send returns the same draft so a later send can retire its host row. */
export function restoreComposerDraftIdentity(
  address: ChatDraftAddress,
  restore: {
    readonly draftDeliveries?: readonly DesktopDraftDelivery[];
  } | null,
  accountId: string | null,
): void {
  const deliveries = restore?.draftDeliveries?.flatMap(
    ({ target, draftId, sourceChatId }) =>
      target.accountId === accountId ? [{ draftId, target, sourceChatId }] : [],
  );
  if (deliveries === undefined || deliveries.length === 0) return;
  const key = writableChatDraftKey(address);
  if (key === null) return;
  const original = deliveries.find(
    ({ sourceChatId, target }) =>
      sourceChatId === address.chatId && target.retract !== true,
  );
  if (
    original === undefined ||
    desktopLandingDraftAdmission(original.draftId) !== "allowed"
  ) {
    useComposerDraftStore.setState((state) => ({
      drafts: {
        ...state.drafts,
        [key]: {
          ...ensureDraft(state.drafts, key),
          returnedDraftDeliveries: deliveries,
        },
      },
    }));
    return;
  }
  useComposerDraftStore.setState((state) => ({
    drafts: {
      ...state.drafts,
      [key]: {
        ...ensureDraft(state.drafts, key),
        draftId: original.draftId,
        ownerHostId: original.target.hostId,
        returnedDraftDeliveries: deliveries.filter(
          ({ draftId }) => draftId !== original.draftId,
        ),
      },
    },
  }));
  notifyDraftLocalEdit(original.draftId);
}

/** Browser cards and text share one journal entry. Canvas cards stay out
 * of the editor until the journal confirms which draft took this slot. */
export function restorePhoneComposerDraft(
  address: ChatDraftAddress,
  draftId: string,
  content: JsonContent,
  browserAnnotations: readonly BrowserAnnotationRecord[],
): void {
  const key = writableChatDraftKey(address);
  if (key === null) return;
  useComposerDraftStore.setState(({ drafts }) => {
    const previous = ensureDraft(drafts, key);
    return {
      drafts: {
        ...drafts,
        [key]: {
          ...EMPTY_COMPOSER_DRAFT,
          ...editedHere(previous),
          content,
          browserAnnotations: browserAnnotations.filter(
            (record) => record.source.kind === "browser",
          ),
          draftId,
          revision: previous.revision + 1,
          resetEpoch: previous.resetEpoch + 1,
          generation: 1,
          lastTouchedAt: Date.now(),
          chatTitle: previous.chatTitle,
          epicTitle: previous.epicTitle,
        },
      },
    };
  });
  notifyDraftLocalEdit(draftId);
}

function forkedDraft(
  current: DraftState,
  draftId: string,
  previousId: string,
): DraftState {
  return {
    ...current,
    draftId,
    [TYPED_ON]:
      draftHome.kind === "desktop"
        ? { content: current.content, draftId: current.draftId }
        : undefined,
    draftEditId: undefined,
    hostRevision: 0,
    ownerHostId: null,
    origin: null,
    supersedes: previousId,
    supersedesRevision: heldCloudRevision(current),
    publication: null,
    generation: current.generation + 1,
  };
}

/** A follow-up on a foreign draft must install both the new identity and
 * the joined text before storage can refuse the write. */
export function replaceForeignComposerDraft(
  address: ChatDraftAddress,
  content: JsonContent,
  selection: DraftSelection | null,
): void {
  const key = writableChatDraftKey(address);
  if (key === null) return;
  replaceComposerRow(key, content, selection, true);
  recordComposerAuthoredEdit(address);
}

function replaceComposerRow(
  key: string,
  content: JsonContent,
  selection: DraftSelection | null,
  fork: boolean,
): void {
  const draftId = touchLocalComposerDraft(key, {
    content,
    selection,
    bumpRevision: true,
    bumpResetEpoch: true,
    fork,
  });
  notifyDraftLocalEdit(draftId);
}

function touchLocalComposerDraft(
  key: string,
  patch: {
    readonly content: JsonContent;
    readonly selection: DraftSelection | null;
    readonly bumpRevision: boolean;
    readonly bumpResetEpoch: boolean;
    readonly fork?: boolean;
  },
): string {
  const lifetime = phoneStorage === null ? null : captureDraftOwnerLifetime();
  const row = ensureDraft(useComposerDraftStore.getState().drafts, key);
  const held =
    patch.fork && row.draftId !== null
      ? forkedDraft(row, mintDraftId(), row.draftId)
      : row;
  const replacement =
    held.draftId === null
      ? null
      : (phoneStorage?.replacementIfRetired(held.draftId) ?? null);
  const current = replacement === null ? held : detachedSubmittedRow(held);
  const draftId =
    replacement ?? current.draftId ?? mintSendableComposerDraftId();
  const started =
    current.generation === current.syncedGeneration
      ? editFrom(current.content)
      : {
          [EDIT_START]: current[EDIT_START] ?? current.content,
          [PROJECTED_START]: undefined,
        };
  const edit = () =>
    useComposerDraftStore.setState((state) => {
      return {
        drafts: {
          ...state.drafts,
          [key]: {
            ...current,
            ...editedHere(current),
            ...started,
            [TYPED_ON]:
              draftHome.kind === "desktop"
                ? { content: current.content, draftId: current.draftId }
                : undefined,
            recoveredPrompts: retainedRecoveredPrompts(
              current,
              patch.content,
              patch.bumpResetEpoch,
            ),
            content: patch.content,
            selection: patch.selection,
            draftId,
            lastTouchedAt: Date.now(),
            generation: current.generation + 1,
            revision: patch.bumpRevision
              ? current.revision + 1
              : current.revision,
            resetEpoch: patch.bumpResetEpoch
              ? current.resetEpoch + 1
              : current.resetEpoch,
          },
        },
      };
    });
  const cards =
    held.draftId === null && lifetime !== null
      ? held.browserAnnotations.filter((card) => card.source.kind === "canvas")
      : [];
  if (lifetime === null || cards.length === 0) edit();
  else {
    promotePhoneDraft(
      draftId,
      () => {
        const live = useComposerDraftStore.getState().drafts[key];
        prepareCanvasPromotion(lifetime, key, draftId, {
          original: cards,
          current: live?.draftId === draftId ? live.browserAnnotations : cards,
        });
      },
      edit,
    );
  }
  return draftId;
}

/**
 * The unsaved edit of `draftId` was made on `content`: a join of that text with
 * the computer's is saved there, and must not bring it in a second time.
 */
export function composerEditGoesOnFrom(
  draftId: string,
  content: JsonContent,
): void {
  const { drafts } = useComposerDraftStore.getState();
  for (const [key, row] of Object.entries(drafts))
    if (row?.draftId === draftId)
      useComposerDraftStore.setState({
        drafts: withRowAt(drafts, key, { ...row, [EDIT_BASE]: content }),
      });
}

// A host revision after an outstanding save can already build on it.
// Wait for the acknowledged base, never for typing. A closed renderer
// has no further notices, so also check the claim's lifetime independently.
const delayedJoins = new Map<
  string,
  { candidate: ComposerCandidate; cancel: () => void }
>();
// A delayed echo is evidence about its own save, not a replacement
// for an already observed later revision on that same numbering line.
function newerWaiting(
  waiting: ComposerCandidate | undefined,
  incoming: ComposerCandidate,
) {
  if (!waiting || !incoming) return false;
  if ("deletedRevision" in waiting) {
    return "deletedRevision" in incoming
      ? waiting.hostId === incoming.hostId &&
          waiting.deletedRevision > incoming.deletedRevision
      : waiting.hostId === incoming.ownerHostId &&
          waiting.deletedRevision > incoming.revision;
  }
  if ("deletedRevision" in incoming)
    return (
      waiting.ownerHostId === incoming.hostId &&
      waiting.revision > incoming.deletedRevision
    );
  return (
    waiting.ownerHostId === incoming.ownerHostId &&
    sameDraftNumbering(waiting, incoming) &&
    waiting.revision > incoming.revision
  );
}
function deferComposerJoin(
  address: ChatDraftAddress,
  draftId: string,
  candidate: ComposerCandidate,
  revision: number,
) {
  let queued = false;
  const resume = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      if (delayedJoins.get(draftId)?.cancel !== cancel) return;
      cancel();
      applyComposerCandidate(address, draftId, candidate, true);
    });
  };
  const unsubscribe = useComposerDraftStore.subscribe(() => {
    const current = readComposerDraftSnapshot(address);
    if (current.draftId !== draftId || current.hostRevision !== revision)
      resume();
  });
  const timer = setTimeout(resume, 250);
  function cancel() {
    unsubscribe();
    clearTimeout(timer);
    delayedJoins.delete(draftId);
  }
  delayedJoins.set(draftId, { candidate, cancel });
}
type SavedComposer = Extract<DraftDocument, { kind: "chat-composer" }> &
  DraftNumbering;

type ComposerCandidate =
  | SavedComposer
  | { readonly deletedRevision: number; readonly hostId: string }
  | null;

function rowForReconciliation(
  key: string,
  visible: DraftState,
  serialized: string | null,
) {
  const rawShared =
    serialized &&
    parsePersistedComposerDrafts({ [key]: parseMirroredDraftRow(serialized) })[
      key
    ];
  const shared =
    rawShared && withPreservedPendingBase64Images(rawShared, visible);
  // A sibling may already have advanced the base without the projection
  // being delivered here. Never reconcile a stale view over that proof.
  return shared &&
    shared.draftId === visible.draftId &&
    shared.hostRevision > visible.hostRevision &&
    continuesComposerLine(visible, shared)
    ? {
        ...shared,
        resetEpoch: visible.resetEpoch,
        browserAnnotations: visible.browserAnnotations,
        ...editFrom(
          shared.generation === shared.syncedGeneration
            ? shared.content
            : shared[EDIT_BASE],
        ),
      }
    : visible;
}

function pendingJoin(
  row: DraftState,
  saved: SavedComposer | null,
  pending: readonly PendingComposerSave[],
) {
  const relevant = pending.filter(
    (save) =>
      save.revision >= row.hostRevision &&
      (saved
        ? save.hostId === saved.ownerHostId &&
          save.cloud === (saved.numberedBy === "cloud")
        : !row.ownerHostId || row.ownerHostId === save.hostId),
  );
  const echo =
    saved &&
    relevant.some(
      (save) =>
        save.revision + 1 === saved.revision &&
        isJsonContent(save.content, 0) &&
        sameDraftHostContent(save.content, saved.portable.content),
    );
  if (echo) return "echo";
  return relevant.some((save) => !saved || saved.revision > save.revision + 1)
    ? "wait"
    : "ready";
}

function outdatedCandidate(
  row: DraftState,
  candidate: ComposerCandidate,
): boolean {
  if (!candidate) return false;
  if ("deletedRevision" in candidate)
    return (
      (row.ownerHostId !== null && row.ownerHostId !== candidate.hostId) ||
      row.hostRevision >= candidate.deletedRevision
    );
  return (
    sameDraftNumbering(row, candidate) &&
    row.ownerHostId === candidate.ownerHostId &&
    row.hostRevision >= candidate.revision
  );
}

function reconcileWithSaves(
  key: string,
  address: ChatDraftAddress,
  visible: DraftState,
  candidate: ComposerCandidate,
) {
  const draftId = visible.draftId;
  const saved = candidate && "deletedRevision" in candidate ? null : candidate;
  if (!draftId) return null;
  const owner = desktopLandingSends() ? currentDraftOwner() : null;
  const status = owner
    ? pendingDesktopComposerSaves(owner, key, draftId)
    : null;
  const row = rowForReconciliation(key, visible, status?.row ?? null);
  if (outdatedCandidate(row, candidate)) return null;
  const waiting = delayedJoins.get(draftId);
  if (newerWaiting(waiting?.candidate, candidate)) return null;
  waiting?.cancel();
  const outcome = pendingJoin(row, saved, status?.saves ?? []);
  if (outcome === "wait") {
    deferComposerJoin(address, draftId, candidate, row.hostRevision);
    return null;
  }
  const joined = joinedComposerRow(row, saved, outcome === "echo");
  return { joined, row };
}

export function reconcileComposerDraft(
  address: ChatDraftAddress,
  draftId: string,
  candidate: ComposerCandidate,
): void {
  applyComposerCandidate(address, draftId, candidate, false);
}

function applyComposerCandidate(
  address: ChatDraftAddress,
  draftId: string,
  candidate: ComposerCandidate,
  deferred: boolean,
): void {
  const key = writableChatDraftKey(address);
  if (key === null || composerDraftWriteIsRetired(draftId)) return;
  const { drafts } = useComposerDraftStore.getState();
  const visible = drafts[key];
  if (
    visible?.draftId !== draftId ||
    (!deferred && visible.generation <= visible.syncedGeneration)
  )
    return;
  // An acknowledgement can make the row clean while a newer update is
  // queued. Its confirmed content is the base for that update.
  const result = reconcileWithSaves(key, address, visible, candidate);
  if (!result) return;
  const { row, joined } = result;
  const next =
    desktopLandingSends() && row.draftEditId
      ? shareJoinedComposer(key, row, joined, draftId)
      : joined;
  if (!next) return;
  useComposerDraftStore.setState({ drafts: withRowAt(drafts, key, next) });
  if (next.draftId && next.syncedGeneration < next.generation)
    notifyDraftLocalEdit(next.draftId);
}

// Both windows may receive the same host update before either has seen
// the other's join. Publish only over the edit that was actually joined.
// The loser can use the winning row immediately, even before its projection.
function shareJoinedComposer(
  key: string,
  row: DraftState,
  joined: DraftState,
  draftId: string,
): DraftState | null {
  if (joined.draftId === null) {
    // An empty join can release only the row it read. A sibling could
    // already have added more text under the same draft id.
    return releaseDeletedDraftSlot(
      {
        kind: "chat-composer",
        key,
        expectedEditId: row.draftEditId,
        expectedHostRevision: row.hostRevision,
      },
      draftId,
    )
      ? { ...joined, draftEditId: undefined }
      : null;
  }
  const expected = {
    kind: "row" as const,
    draftId,
    editId: row.draftEditId ?? null,
  };
  const { returnedDraftDeliveries: _debts, ...payload } =
    persistedDraftRow(joined);
  const answer = restoredDesktopDraft(
    { kind: "chat-composer", key },
    { ...payload, draftId: joined.draftId },
    joined.draftId !== draftId
      ? { ...expected, replaceDeleted: true }
      : expected,
    null,
  );
  if (answer.kind === "restored")
    return { ...joined, draftEditId: answer.editId, draftId: answer.draftId };
  if (answer.kind === "conflict") {
    const latest = sameRowConflictBase(key, expected, answer, row);
    if (latest) {
      projectDraftRow(key, {
        ...latest,
        draftEditId: answer.editId ?? undefined,
        resetEpoch: row.resetEpoch + 1,
      });
      if (latest.generation > latest.syncedGeneration)
        notifyDraftLocalEdit(draftId);
    }
  }
  return null;
}

function afterComposerDeletion(
  row: DraftState,
  content: JsonContent,
): DraftState {
  const detached = detachedSubmittedRow(row);
  if (!contentIsSubmittable(content) && row.browserAnnotations.length === 0)
    return detached;
  return {
    ...detached,
    draftId: mintSendableComposerDraftId(),
    draftEditId: undefined,
    numberedBy: undefined,
    supersedesRevision: undefined,
  };
}

function joinedComposerRow(
  row: DraftState,
  saved:
    | (Extract<DraftDocument, { kind: "chat-composer" }> & DraftNumbering)
    | null,
  echo: boolean,
): DraftState {
  const incoming = saved?.portable.content ?? EMPTY_COMPOSER_CONTENT;
  const start = row[EDIT_START] ?? row[PROJECTED_START];
  const startedOnSaved =
    saved !== null &&
    (echo ||
      (start !== undefined &&
        (draftHome.kind !== "desktop" ||
          (row.hostRevision + 1 === saved.revision &&
            continuesComposerLine(row, saved))) &&
        sameDraftHostContent(start, incoming)));
  const base = startedOnSaved ? incoming : row[EDIT_BASE];
  const joined = joinComposerEdits(
    row.generation === row.syncedGeneration ? row.content : base,
    row.content,
    row.selection,
    incoming,
  );
  const generation = row.generation + 1;
  const identity = saved ? row : afterComposerDeletion(row, joined.content);
  return {
    ...identity,
    ...joined,
    ...editFrom(incoming),
    ...(saved && {
      hostRevision: saved.revision,
      numberedBy: saved.numberedBy,
      ownerHostId: saved.ownerHostId,
      origin: saved.origin,
      publication: saved.publication,
    }),
    resetEpoch: row.resetEpoch + 1,
    revision: row.revision + 1,
    generation,
    syncedGeneration:
      identity.draftId === null ||
      sameDraftHostContent(incoming, joined.content)
        ? generation
        : row.syncedGeneration,
  };
}

export function composerDraftIsDirty(draftId: string): boolean {
  const draft = findComposerDraftById(draftId);
  if (draft === null) return false;
  return draft.generation > draft.syncedGeneration;
}

export function composerSubmittedDraftDeleteIsPending(
  draftId: string,
): boolean {
  return (
    useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId] !==
    undefined
  );
}

export function composerDraftWriteIsRetired(draftId: string): boolean {
  return (
    composerSubmittedDraftDeleteIsPending(draftId) ||
    phoneStorage?.blocked(draftId) === true
  );
}

export function pendingSubmittedDraftDeleteHostId(
  draftId: string,
): string | null {
  return (
    useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId]
      ?.hostId ?? null
  );
}

export function pendingSubmittedDraftDelete(
  draftId: string,
): PendingSubmittedDraftDelete | null {
  if (pendingPhoneDraftWrite(draftId)) return null;
  return (
    useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId] ??
    null
  );
}

/** A sibling can still hold the original draft when the deleting tab exits. */
export function settleComposerTombstone(draftId: string, hostId: string): void {
  const receipt = pendingSubmittedDraftDeleteHostId(draftId);
  if (receipt === hostId) {
    useComposerDraftStore.getState().completeSubmittedDraftDelete(draftId);
    return;
  }
  if (
    receipt !== null ||
    !phoneStorage ||
    !composerDeleteAwaitingProof(draftId)
  )
    return;
  // No in-memory receipt to remove. The journal checks the issuing host
  // again under the account grant before consuming the stored receipt.
  phoneStorage.settle(
    draftId,
    { hostId, retract: false, unsupported: false },
    () => undefined,
  );
}

function composerDeleteAwaitingProof(draftId: string): boolean {
  const owner = currentDraftOwner();
  return (
    phoneStorage !== null &&
    owner !== null &&
    phoneDeleteStatus(owner, draftId) === "issued"
  );
}

export async function dispatchComposerDelete(
  draftId: string,
  hostId: string,
  admitted: () => boolean,
  { send, sendChecked }: DraftDeleteDelivery,
): Promise<DraftDeleteOutcome | "conflict"> {
  if (!admitted()) return "failed";
  if (!phoneStorage) return send();
  const owner = currentDraftOwner();
  if (owner === null) return "failed";
  if (isMobileApp() && phoneDeleteStatus(owner, draftId) === "ordinary")
    return send();
  const pending = pendingSubmittedDraftDelete(draftId);
  if (!pending || pending.retract || pending.hostId !== hostId) return "failed";
  const lifetime = captureDraftOwnerLifetime();
  if (!lifetime) return "failed";
  const current = () =>
    draftOwnerLifetimeCurrent(lifetime) &&
    pendingSubmittedDraftDelete(draftId) === pending;
  let takeover: string | null;
  try {
    takeover = priorDeleteAttempt(owner, draftId);
    if (takeover !== null && (await checkedDeleteBusy(takeover)))
      return "failed";
  } catch {
    return "failed";
  }
  // Start the request in the same synchronous turn as the claim. Do not
  // hold the account grant across a network await. A crash while queued
  // leaves the original unclaimed receipt for the next bootstrap.
  const start = () => {
    if (!admitted() || !current()) return null;
    const claim = claimPhoneDraftDelete(lifetime.owner, draftId, hostId, {
      takeover,
      expectedOperation: pending.checked ?? null,
      receiptId: pending.receiptId,
    });
    if (claim === "held") return null;
    if (claim === "settled" || claim === "conflict")
      return {
        outcome: Promise.resolve<DraftDeleteOutcome | "conflict">(
          claim === "settled" ? "absent" : "conflict",
        ),
        finish: null,
      };
    if (claim === "legacy") return { outcome: send(), finish: null };
    const outcome = deliverChecked(claim.attempt, () =>
      sendChecked(claim.command),
    );
    return { outcome, finish: claim.finish };
  };
  // Only checked dispatch mutates a claim. Ordinary Send verifies its
  // existing durable receipt even in a browser without IndexedDB.
  const request = await requireAccountStorageLock((turn) =>
    pending.checked ? turn("delete", start) : start(),
  ).catch(() => null);
  if (!request) return "failed";
  return finishComposerDelete(draftId, request, () => admitted() && current());
}
async function finishComposerDelete(
  draftId: string,
  request: {
    outcome: Promise<DraftDeleteOutcome | "conflict" | ReplacedDraftStore>;
    finish:
      | ((
          result: "deleted" | "absent" | "conflict" | ReplacedDraftStore,
        ) => boolean)
      | null;
  },
  current: () => boolean,
): Promise<DraftDeleteOutcome | "conflict"> {
  const outcome = await request.outcome;
  if (outcome === "failed" || !current()) return "failed";
  if (request.finish !== null) {
    if (outcome === "unsupported") return "failed";
    const finish = request.finish;
    const saved = await requireAccountStorageLock((turn) =>
      turn("delete", () => current() && finish(outcome)),
    ).catch(() => false);
    if (!saved || !current()) return "failed";
  }
  if (outcome === "conflict" || typeof outcome === "object") {
    // Discard only the rejected selection. The journal keeps the draft.
    useComposerDraftStore.getState().completeSubmittedDraftDelete(draftId);
    return "conflict";
  }
  return outcome;
}

/** Every entry still pending a request through `hostId`, with its kind. */
export function pendingSubmittedDraftDeletesForHost(
  hostId: string,
): readonly PendingHostDelete[] {
  return submittedDraftReceiptsForHost(hostId).filter(
    ({ draftId }) => pendingPhoneDraftWrite(draftId) === null,
  );
}

/** Bootstrap also needs held IDs so it can resume them after a successful retry. */
export function submittedDraftReceiptsForHost(
  hostId: string,
): readonly PendingHostDelete[] {
  return Object.entries(
    useComposerDraftStore.getState().pendingSubmittedDraftDeletes,
  ).flatMap(([draftId, pending]) =>
    pending?.hostId === hostId ? [{ draftId, retract: pending.retract }] : [],
  );
}

/** One host acknowledgement of a composer draft, as `rememberSynced` takes it. */
interface ComposerDraftSync extends DraftNumberingLine {
  readonly savedEditId?: string | undefined;
  readonly savedContent?: JsonContent;
  readonly confirmedOwn?: boolean;
  readonly draftId: string;
  readonly hostRevision: number;
  readonly collectedGeneration: number;
}

export function composerDraftRememberSynced(
  draftId: string,
  hostRevision: number,
  collectedGeneration: number,
  { ownerHostId, numberedBy }: DraftNumberingLine,
): void {
  composerDraftsRememberSynced(
    [{ draftId, hostRevision, collectedGeneration, ownerHostId, numberedBy }],
    new Map(),
  );
}

/** Puts the draft into a place's numbering, with this device's text kept. */
export function renumberComposerDraft(
  draftId: string,
  renumbering: DraftRenumbering,
): void {
  const { drafts } = useComposerDraftStore.getState();
  const key = rowKeyIndex.find(drafts, draftId);
  const current = key === undefined ? undefined : drafts[key];
  if (key === undefined || current === undefined) return;
  writeAsHost(() =>
    useComposerDraftStore.setState({
      drafts: withRowAt(drafts, key, {
        ...current,
        ...renumberedDraftFields(renumbering),
        ...unsavedDraftFields(current, renumbering),
      }),
    }),
  );
}

/**
 * Records `syncs` in one store write, each as `composerDraftRememberSynced`
 * would in turn: a drafts listing acknowledges every row it installed, and
 * each write saves the whole store. `installedAt` names, by draft id, the row
 * each listed document was installed into (`applyComposerHostDocuments`); its
 * acknowledgement lands on that row, and only while the row has no unsent
 * edits.
 */
export function composerDraftsRememberSynced(
  syncs: ReadonlyArray<ComposerDraftSync>,
  installedAt: ReadonlyMap<string, string>,
): void {
  const before = useComposerDraftStore.getState().drafts;
  let drafts = before;
  for (const sync of syncs) {
    drafts = draftsWithSync(drafts, sync, installedAt.get(sync.draftId));
  }
  // An upsert can acknowledge an Undo before the restored draft has a
  // shared row. Keep this metadata on the same conditional recovery entry.
  if (drafts !== before)
    writeAsHost(() => useComposerDraftStore.setState({ drafts }));
}

// A local draft can receive its first positive ACK before any stream echo.
function syncedOrigin(
  current: DraftState,
  hostRevision: number,
  cleanOwnLine: boolean,
  confirmedOwn: boolean | undefined,
): DraftState["origin"] {
  return confirmedOwn &&
    cleanOwnLine &&
    current.origin === null &&
    current.hostRevision <= hostRevision
    ? "own"
    : current.origin;
}

function continuesComposerLine(
  current: DraftState,
  ack: DraftNumberingLine,
): boolean {
  return (
    continuesDraftNumbering(current, ack) &&
    (ack.ownerHostId === null ||
      current.ownerHostId === null ||
      current.ownerHostId === ack.ownerHostId)
  );
}

function editAfterSync(
  current: DraftState,
  sync: ComposerDraftSync,
  sameLine: boolean,
) {
  const { savedContent, savedEditId, hostRevision, collectedGeneration } = sync;
  if (!acknowledgesComposerEdit(current, savedContent, savedEditId)) {
    // An earlier save can establish a newer base. It cannot settle the
    // visible edit or tell us what its writer saw when they began typing.
    if (!sameLine || current.hostRevision >= hostRevision) return null;
    return { clearDirty: false, edit: { [EDIT_BASE]: savedContent } };
  }
  if (collectedGeneration >= current.generation)
    return { clearDirty: true, edit: editFrom(undefined) };
  const edit =
    savedContent === undefined ||
    (sameLine && current.hostRevision > hostRevision)
      ? {}
      : editFrom(savedContent);
  return { clearDirty: false, edit };
}

// A projection from another window starts its local generation at one.
// An older in-flight acknowledgement cannot settle that different edit.
function acknowledgesComposerEdit(
  row: DraftState,
  savedContent: JsonContent | undefined,
  savedEditId: string | undefined,
): boolean {
  if (savedEditId !== undefined) return row.draftEditId === savedEditId;
  return (
    draftHome.kind !== "desktop" ||
    !row.draftEditId ||
    !savedContent ||
    sameDraftHostContent(row.content, savedContent)
  );
}

function draftsWithSync(
  drafts: Partial<Record<string, DraftState>>,
  sync: ComposerDraftSync,
  installedAt: string | undefined,
): Partial<Record<string, DraftState>> {
  const { draftId, hostRevision, ownerHostId, confirmedOwn, numberedBy } = sync;
  const found = installedAt ?? rowKeyIndex.find(drafts, draftId);
  if (found === undefined) return drafts;
  const current = drafts[found];
  // A listed document is acknowledged on the row it was installed into, and
  // only while that row still holds its id: a later row of the same listing
  // can re-key it, and the id then finds a row that never took the document.
  if (current?.draftId !== draftId) return drafts;
  // The session acknowledges a listed document only while its id has no
  // unsent edits, and asks that of the first row holding the id. The row the
  // document went into answers for itself: its unsent edits stay unsent.
  if (
    installedAt !== undefined &&
    current.generation > current.syncedGeneration
  )
    return drafts;
  // The lookup above matched on `draftId`, so this row is the same draft
  // line the ACK names; clamping is safe within it and only within it. A
  // different owner is a different numbering and replaces rather than
  // clamps, exactly as landing does, and a null on either side is
  // "not known to be different" - which clamps, the safe half. So is the
  // cloud's count against the computer's own.
  const sameLine = continuesComposerLine(current, sync);
  const settled = editAfterSync(current, sync, sameLine);
  if (!settled) return drafts;
  const { clearDirty, edit } = settled;
  return withRowAt(drafts, found, {
    ...current,
    ...edit,
    origin: syncedOrigin(
      current,
      hostRevision,
      clearDirty && sameLine,
      confirmedOwn,
    ),
    // Never backward within a line. This field IS the frontier
    // `applyComposerHostDocument` fences on, so whatever lowers it
    // re-opens the door that fence closes - and the store cannot check
    // the ordering itself. Revisions arrive here from an upsert ACK, a
    // subscribe-frame acknowledgement and the bootstrap list, and the
    // session's held revision is not monotonic across a reconnect: a
    // stale `drafts.list` can reset it below what is already installed,
    // after which an acknowledgement carries that lower number through.
    // The session guards its OWN `held` map with `>` on the ACK path;
    // this is the store half of the same invariant, enforced where the
    // value is read rather than at each of the callers.
    hostRevision: sameLine
      ? Math.max(current.hostRevision, hostRevision)
      : hostRevision,
    numberedBy,
    // Record whose revision it is: this is the ONLY thing that ever
    // sets an owner on a draft that was published but never sent a
    // host document, and the fence is keyed on owner equality.
    ownerHostId:
      hostRevision > 0 && ownerHostId !== null
        ? ownerHostId
        : current.ownerHostId,
    syncedGeneration: clearDirty
      ? current.generation
      : current.syncedGeneration,
    // The host holds the row (and the retraction debt) from the first
    // ACK on: the one-shot pointer must not ride a later write.
    supersedes: hostRevision > 0 ? null : current.supersedes,
  });
}

/**
 * Applies a chat-composer document to the store. Returns whether the row
 * took it: an id the row no longer carries, or an id fenced by a submit, is
 * rejected without touching the row.
 */
export function applyComposerHostDocument(document: DraftDocument): boolean {
  return applyComposerHostDocuments([document])[0] !== null;
}

/**
 * Applies a chat-composer document only when `sessionOwner` matches the
 * currently bound account.
 */
export function applyComposerHostDocumentForOwner(
  document: DraftDocument,
  sessionOwner: string | null,
): boolean {
  return (
    applyComposerHostDocumentsForOwner([document], sessionOwner, null)[0] !==
    null
  );
}

/**
 * Applies chat-composer documents in one store write, each as
 * `applyComposerHostDocument` would in turn, and returns for each the key of
 * the row that took it, or `null`: a drafts listing installs every listed
 * row, and each write saves the whole store.
 */
export function applyComposerHostDocuments(
  documents: ReadonlyArray<DraftDocument>,
): ReadonlyArray<string | null> {
  return applyComposerHostDocumentsChecked(documents, undefined, null);
}

/**
 * Applies chat-composer documents in one store write only when `sessionOwner`
 * matches the currently bound account.
 */
export function applyComposerHostDocumentsForOwner(
  documents: ReadonlyArray<DraftDocument>,
  sessionOwner: string | null,
  storeId: string | null,
): ReadonlyArray<string | null> {
  return applyComposerHostDocumentsChecked(documents, sessionOwner, storeId);
}

function replicaCanInstall(
  owner: string,
  key: string,
  row: DraftState | undefined,
): boolean {
  try {
    return (
      row !== undefined &&
      !phoneReplicaHidden(
        window.localStorage,
        owner,
        stampDraftKey(owner, key),
        persistedDraftRow(row),
      )
    );
  } catch {
    // An unreadable local receipt cannot authorize a replica to reappear.
    return false;
  }
}

function applyComposerHostDocumentsChecked(
  documents: ReadonlyArray<DraftDocument>,
  sessionOwner: string | null | undefined,
  storeId: string | null,
): ReadonlyArray<string | null> {
  const owner = syncDraftOwnerFromAuth();
  if (owner === null) return documents.map(() => null);
  if (sessionOwner !== undefined && owner !== sessionOwner) {
    return documents.map(() => null);
  }
  const before = useComposerDraftStore.getState().drafts;
  let drafts = before;
  const allowed = desktopAllowedDraftIds(
    documents.flatMap((doc) =>
      doc.kind === "chat-composer" ? [doc.draftId] : [],
    ),
  );
  const takenBy = documents.map((document) => {
    if (document.kind !== "chat-composer") return null;
    if (
      !(
        allowed?.has(document.draftId) ??
        desktopLandingDraftAdmission(document.draftId) === "allowed"
      )
    )
      return null;
    const next = draftsWithHostDocument(drafts, document, { owner, storeId });
    if (next === null) return null;
    if (
      phoneStorage &&
      document.origin === "replica" &&
      !replicaCanInstall(owner, next.key, next.drafts[next.key])
    )
      return null;
    drafts = next.drafts;
    return next.key;
  });
  if (drafts !== before)
    writeAsHost(() => useComposerDraftStore.setState({ drafts }));
  return takenBy;
}

// When the replacement store confirms the very same revision and text,
// persistence can elide the write. Close its ordering exception before ACK.
export function pendingComposerInstall(
  key: string,
  document: DraftDocument,
  storeId: string | null,
  stillCurrent: () => boolean,
): Promise<boolean> | null {
  const saving = pendingPhoneDraftWrite(document.draftId);
  if (
    !phoneStorage ||
    !storeId ||
    document.kind !== "chat-composer" ||
    document.origin !== "own"
  )
    return saving;
  const row = useComposerDraftStore.getState().drafts[key];
  const owner = currentDraftOwner();
  if (
    !owner ||
    !row ||
    row.draftId !== document.draftId ||
    row.ownerHostId !== document.ownerHostId ||
    row.hostRevision !== document.revision ||
    !sameDraftHostContent(row.content, document.portable.content) ||
    !replacesSelectedRevision(row, key, { owner, storeId })
  )
    return saving;
  const lifetime = captureDraftOwnerLifetime();
  const current = () =>
    stillCurrent() &&
    lifetime?.owner === owner &&
    draftOwnerLifetimeCurrent(lifetime) &&
    useComposerDraftStore.getState().drafts[key] === row;
  const confirm = () =>
    requireAccountStorageLock((turn) =>
      turn(
        "delete",
        () =>
          current() &&
          confirmPhoneReplacement(
            owner,
            stampDraftKey(owner, key),
            storeId,
            document.draftId,
          ),
      ),
    );
  return saving === null
    ? confirm()
    : saving.then((saved) => saved && confirm());
}

interface ComposerSource {
  readonly owner: string;
  readonly storeId: string | null;
}

// A replacement's revision sequence starts over. Require durable evidence
// even if the first refresh was interrupted after releasing the delete.
function replacesSelectedRevision(
  current: DraftState,
  key: string,
  source: ComposerSource,
): boolean {
  if (
    !phoneStorage ||
    !source.storeId ||
    !current.draftId ||
    current.origin !== "own" ||
    current.generation !== current.syncedGeneration
  )
    return false;
  try {
    return phoneReplacedSelection(
      source.owner,
      stampDraftKey(source.owner, key),
      source.storeId,
      persistedDraftRow(current),
    );
  } catch {
    return false;
  }
}

/**
 * `drafts` with `document` applied and the key of the row that took it, or
 * `null` when its row does not take it.
 */
function draftsWithHostDocument(
  drafts: Partial<Record<string, DraftState>>,
  document: Extract<DraftDocument, { kind: "chat-composer" }> & DraftNumbering,
  source: ComposerSource,
): {
  readonly drafts: Partial<Record<string, DraftState>>;
  readonly key: string;
} | null {
  const { epicId, chatId } = document.target;
  // A row is its chat in its task: a document that names no task, or an
  // empty one, has no row to land on. A row saved under an empty task or chat
  // would not survive the next load, which skips such keys.
  if (epicId === null || chatId === null) return null;
  const key = writableChatDraftKey({ epicId, chatId });
  if (key === null) return null;
  // A row re-keyed by the fork rule (or fenced after a submit) must not be
  // pulled back to a retired identity by an echo for the old id that was
  // already in flight; the host only ever echoes ids this client minted.
  // The one echo allowed to move the row's id is a host re-mint that names
  // the id it replaces.
  const current = ensureDraft(drafts, key);
  if (
    current.draftId !== null &&
    !givesWayToDraft({ ...current, draftId: current.draftId }, document)
  ) {
    return null;
  }
  // An id fenced by a submit is on its way to a tombstone; its late echo
  // must not put the sent content back into the cleared composer.
  if (composerDraftWriteIsRetired(document.draftId)) return null;
  // Revision frontier, the same one `applyLandingHostDocument` keeps and for
  // the same reason: image reads finish OUT OF ORDER after subscribe-frame
  // admission. The stream handler admits a frame against the revision it
  // holds and records the new one synchronously, then awaits the blob
  // prefetch - so two upserts for this row can both be admitted, and the
  // slower one lands last. Without this the older continuation overwrites
  // the newer text, and nothing downstream can restore it.
  //
  // Only comparable revisions: the same draft line on the same host. A
  // re-mint (handled above) and a cloud head's synthetic revision 0 are
  // different numbering, not an older position in this one.
  if (
    current.draftId === document.draftId &&
    current.ownerHostId === document.ownerHostId &&
    sameDraftNumbering(current, document) &&
    document.revision > 0 &&
    current.hostRevision > document.revision &&
    !replacesSelectedRevision(current, key, source)
  ) {
    return null;
  }
  // A document can finish reading its images after typing started. Its
  // revision belongs to its content, never to the unsaved text in the box.
  if (composerEditWouldBeOverwritten(current, document)) return null;
  // Preserve a clean local caret only for an echo of the same draft.
  if (
    composerKeepsLocalContent(
      drafts[key],
      current,
      document.draftId,
      document.portable.content,
    )
  ) {
    return {
      key,
      drafts: withRowAt(drafts, key, {
        ...current,
        draftId: document.draftId,
        ...editFrom(document.portable.content),
        hostRevision: document.revision,
        numberedBy: document.numberedBy,
        ownerHostId: document.ownerHostId,
        origin: document.origin,
        publication: document.publication,
        lastTouchedAt: composerHostTouchedAt(current, document.lastTouchedAt),
      }),
    };
  }
  return {
    key,
    drafts: withRowAt(drafts, key, {
      ...current,
      editedBy: undefined,
      content: document.portable.content,
      selection: document.portable.selection,
      draftId: document.draftId,
      hostRevision: document.revision,
      numberedBy: document.numberedBy,
      lastTouchedAt: document.lastTouchedAt,
      resetEpoch: current.resetEpoch + 1,
      [COMPOSER_HOST_REFRESH_EPOCH]:
        current.draftId === document.draftId
          ? current.resetEpoch + 1
          : undefined,
      revision: current.revision + 1,
      generation: current.generation,
      syncedGeneration: current.generation,
      ownerHostId: document.ownerHostId,
      origin: document.origin,
      publication: document.publication,
    }),
  };
}

function composerEditWouldBeOverwritten(
  row: DraftState,
  document: Extract<DraftDocument, { kind: "chat-composer" }>,
): boolean {
  return (
    row.generation > row.syncedGeneration &&
    row.draftId === document.draftId &&
    !sameDraftHostContent(row.content, document.portable.content)
  );
}

/** A dirty row wins; an unchanged echo preserves the local caret. */
function composerKeepsLocalContent(
  existing: DraftState | undefined,
  current: DraftState,
  draftId: string,
  content: JsonContent,
): boolean {
  return (
    current.generation > current.syncedGeneration ||
    (existing !== undefined &&
      current.draftId === draftId &&
      sameDraftHostContent(current.content, content))
  );
}

/** A dirty draft retains its local edit time; a clean copy takes newer recency. */
function composerHostTouchedAt(current: DraftState, hostTime: number): number {
  return current.generation > current.syncedGeneration
    ? current.lastTouchedAt
    : Math.max(current.lastTouchedAt, hostTime);
}

/** Clears the row holding `draftId`, and returns whether a row held it. */
export function applyComposerHostDelete(draftId: string): boolean {
  const key = findComposerDraftKeyByDraftId(draftId);
  return key !== null && clearComposerDraftLine(key, draftId);
}

/** Clears the selected chat's copy of a deleted draft. */
export function applyComposerHostDeleteAtAddress(
  address: ChatDraftAddress,
  draftId: string,
): boolean {
  return clearComposerDraftLine(chatDraftKey(address), draftId);
}

function clearComposerDraftLine(key: string, draftId: string): boolean {
  const drafts = useComposerDraftStore.getState().drafts;
  const current = drafts[key];
  if (current?.draftId !== draftId) return false;
  if (phoneStorage !== null) {
    const lifetime = captureDraftOwnerLifetime();
    if (!lifetime) return false;
    const successor = conditionalComposerSuccessor(
      lifetime.owner,
      key,
      draftId,
      current,
    );
    if (
      successor === undefined ||
      !draftOwnerLifetimeCurrent(lifetime) ||
      useComposerDraftStore.getState().drafts[key] !== current
    )
      return false;
    if (successor !== null) {
      projectDraftRow(key, {
        ...current,
        draftId: successor,
        draftEditId: undefined,
        returnedDraftDeliveries: undefined,
        ownerHostId: null,
        origin: null,
        publication: null,
        supersedes: null,
        generation: 1,
        syncedGeneration: 0,
        hostRevision: 0,
      });
      notifyDraftLocalEdit(successor);
      return true;
    }
  }
  writeAsHost(() =>
    useComposerDraftStore.setState({
      drafts: withRowAt(drafts, key, {
        ...current,
        content: EMPTY_COMPOSER_CONTENT,
        selection: EMPTY_COMPOSER_SELECTION,
        resetEpoch: current.resetEpoch + 1,
        revision: current.revision + 1,
        generation: current.generation,
        syncedGeneration: current.generation,
        hostRevision: 0,
        // The row no longer holds the deleted draft's identity: the next edit
        // here mints a new draft instead of re-creating the deleted one, and
        // the host's tombstone, listed on every later connect, matches no row.
        draftId: null,
        ownerHostId: null,
        origin: null,
        supersedes: null,
        publication: null,
      }),
    }),
  );
  releaseDeletedDraftSlot({ kind: "chat-composer", key }, draftId);
  return true;
}

export function collectComposerDirtyWrites(): ReadonlyArray<{
  readonly address: ChatDraftAddress;
  readonly draft: DraftState;
}> {
  const out: Array<{
    readonly address: ChatDraftAddress;
    readonly draft: DraftState;
  }> = [];
  const drafts = useComposerDraftStore.getState().drafts;
  for (const [key, draft] of Object.entries(drafts)) {
    if (draft === undefined) continue;
    const address = chatDraftAddressFromKey(key);
    if (address === null) continue;
    if (draft.generation <= draft.syncedGeneration) continue;
    if (draft.draftId === null) continue;
    // A replica is never upserted under the owner's identity: an edit
    // re-keys it first (`detachDraftIdentity`), so a dirty replica is a row
    // whose content the fresh id already carries.
    if (draft.origin === "replica") continue;
    if (isNeverTypedEmptyComposerDraft(draft)) continue;
    // A pending inline image node means its hash rewrite has not landed yet.
    // Publishing NOW would put the whole base64 snapshot on the wire - the
    // upsert, the host row, every subscribe frame and the cloud head - which is
    // the exact payload this work exists to remove. The rewrite's own document
    // change bumps `generation` again and schedules the small write moments
    // later; a failed ingest removes the node and does the same. Either way
    // this draft is collectable on the next pass.
    if (containsPendingInlineImageNode(draft.content)) continue;
    out.push({ address, draft });
  }
  return out;
}

/**
 * A draft nobody has typed into has nothing to back up, and minting a row for
 * it is not free: an empty row with no content edit recorded is never
 * published, so an idle composer never becomes a cloud row or an "Untitled
 * draft" on the landing page.
 *
 * The condition is `revision === 0` - no content edit recorded on this chat's
 * composer yet - and deliberately not "has no host row yet". The two differ
 * exactly where it matters: type, have that first upsert commit with
 * its reply lost, then erase. A draft keyed on the missing host row would be
 * withheld from then on, and the cloud would go on serving content the user
 * deleted, because bootstrap suppresses the host's revision for a draft this
 * store still holds dirty. `revision` was bumped by the typing, so that draft
 * publishes its erasure.
 *
 * Nothing re-arms a withheld draft and nothing needs to: it stays dirty, and
 * the first real edit bumps `revision` and schedules it through the usual path.
 *
 * KNOWN LIMIT: `revision` counts the CHAT's composer lifetime, not one draft
 * id's. Accepted submissions bump it and standalone detaches preserve it,
 * so a fresh id minted after a send starts at `revision > 0` and
 * an empty row for it is still published. Closing that needs per-draft
 * bookkeeping (a "revision when this id was minted" stamp), NOT resetting
 * `revision` on detach: a compare-and-swap on `{address, revision}` compares
 * nothing else, so making revisions repeat across sends would let an
 * in-flight write match a LATER draft and erase it. Monotonic is what makes
 * that token safe.
 */
function isNeverTypedEmptyComposerDraft(draft: DraftState): boolean {
  return draft.revision === 0 && isEmptyLandingDraftContent(draft.content);
}

/** `boundHostByKey` is keyed by `chatDraftKey`, like the rows. */
export function dropComposerAbsentFromList(
  hostId: string,
  listedIds: ReadonlySet<string>,
  boundHostByKey: ReadonlyMap<string, string>,
): void {
  const drafts = useComposerDraftStore.getState().drafts;
  for (const [key, draft] of Object.entries(drafts)) {
    if (draft === undefined || draft.draftId === null) continue;
    const boundHostId = boundHostByKey.get(key);
    // Unbound or bound to another host: KEEP. Absence from *this* host's
    // list is not a delete.
    if (boundHostId === undefined || boundHostId !== hostId) continue;
    if (draft.generation > draft.syncedGeneration) continue;
    if (listedIds.has(draft.draftId)) continue;
    dropComposerLocalMirror(draft.draftId);
  }
}

/**
 * List-absence on the bound host drops the mirror bookkeeping, never the
 * typed content. Authoritative host deletes go through
 * `applyComposerHostDelete` (subscribe delete / `drafts.delete`).
 */
function dropComposerLocalMirror(draftId: string): void {
  const key = findComposerDraftKeyByDraftId(draftId);
  if (key === null) return;
  useComposerDraftStore.setState((state) => {
    const current = ensureDraft(state.drafts, key);
    if (current.hostRevision === 0) return state;
    return {
      drafts: withRowAt(state.drafts, key, { ...current, hostRevision: 0 }),
    };
  });
}

function findComposerDraftById(draftId: string): DraftState | null {
  const key = findComposerDraftKeyByDraftId(draftId);
  if (key === null) return null;
  return useComposerDraftStore.getState().drafts[key] ?? null;
}

/** Each draft id's row key in the current `drafts` record. */
const rowKeyIndex = new DraftIdIndex<
  Partial<Record<string, DraftState>>,
  string
>((drafts, add) => {
  for (const [key, draft] of Object.entries(drafts)) {
    if (draft !== undefined && draft.draftId !== null) add(draft.draftId, key);
  }
});
useComposerDraftStore.subscribe((state) => {
  rowKeyIndex.release(state.drafts);
});

/**
 * `drafts` with `row` at `key`, telling the id index which id the write moved
 * so a lookup after it builds nothing.
 */
function withRowAt(
  drafts: Partial<Record<string, DraftState>>,
  key: string,
  row: DraftState,
): Partial<Record<string, DraftState>> {
  const next = { ...drafts, [key]: row };
  const left = drafts[key]?.draftId ?? null;
  rowKeyIndex.carry(
    drafts,
    next,
    left === row.draftId
      ? { left: [], arrived: null, moved: [] }
      : {
          left: left === null ? [] : [left],
          arrived:
            row.draftId === null
              ? null
              : { draftId: row.draftId, location: key },
          moved: [],
        },
  );
  return next;
}

function findComposerDraftKeyByDraftId(draftId: string): string | null {
  return (
    rowKeyIndex.find(useComposerDraftStore.getState().drafts, draftId) ?? null
  );
}

/** The address of the row carrying `draftId`, or `null` when none does. */
export function findComposerDraftAddressByDraftId(
  draftId: string,
): ChatDraftAddress | null {
  const key = findComposerDraftKeyByDraftId(draftId);
  return key === null ? null : chatDraftAddressFromKey(key);
}

function normalizedNullableId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function migratedNullableId(value: string | null): string | null {
  return value === null ? null : migratedLegacyComposerDraftId(value);
}

/**
 * A display snapshot written before the field existed (or by a build that
 * stored something else there) is simply unknown - the list falls back to
 * `Chat` / `Epic` rather than rendering whatever the JSON held.
 */
function normalizedTitle(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function normalizedOrigin(value: unknown): "own" | "replica" | null {
  return value === "own" || value === "replica" ? value : null;
}

function normalizedNonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

registerDraftOwnerParticipant(COMPOSER_RECORD_KEY, {
  resetMemory: () => {
    projectRoutedStore(COMPOSER_DRAFTS_KEY, () => {
      readRows = new Map();
      unchangedByRead = null;
      refusedRestoreOutstanding = false;
      useComposerDraftStore.setState({
        drafts: {},
        pendingSubmittedDraftDeletes: {},
      });
    });
  },
  rehydrate: () => {
    void useComposerDraftStore.persist.rehydrate();
  },
});

function readOtherTabs(): void {
  const before = useComposerDraftStore.getState().drafts;
  phoneStorage?.onlyLooking(() => {
    void useComposerDraftStore.persist.rehydrate();
  });
  sendTakenInRows(before);
}

/**
 * The page that made an edit sends it to the computer. It can end before that,
 * so a tab that took the edit in offers it too, and the mirror session waits
 * until that page is gone.
 */
function sendTakenInRows(before: ComposerDraftStore["drafts"]): void {
  const { drafts } = useComposerDraftStore.getState();
  for (const [key, row] of Object.entries(drafts)) {
    if (
      !row?.draftId ||
      row.generation <= row.syncedGeneration ||
      row.editedBy === thisPage() ||
      // A read makes each row anew, and moves on only a changed one.
      (before[key]?.draftId === row.draftId &&
        before[key].generation === row.generation)
    )
      continue;
    notifyDraftLocalEdit(row.draftId);
  }
}

let readsAgain: "no" | "asked" | "heard more" = "no";

/**
 * A read that finds an edit of this tab waiting to be saved reads again after
 * it. One read is enough for all that other tabs save until then, and each one
 * asked for makes their next save wait. An edit made here meanwhile can put off
 * that read too, and then what was heard since asks for one more.
 */
function catchUpWithOtherTabs(): void {
  readOtherTabs();
  if (phoneStorage?.keepUnsaved() !== true) return;
  if (readsAgain !== "no") {
    readsAgain = "heard more";
    return;
  }
  readsAgain = "asked";
  void requireAccountStorageLock(() => {
    const heardMore = readsAgain === "heard more";
    readsAgain = "no";
    if (heardMore) catchUpWithOtherTabs();
    else readOtherTabs();
  }).catch(() => {
    readsAgain = "no";
  });
}

/** Writes what the computer said. A version of its own is saved later. */
function writeAsHost(write: () => void): void {
  withPhoneComposerWrite("host", write);
  saveHeldBackWhenQuiet();
}

const QUIET_BOX_MS = 5_000;
let quietBox: number | undefined;

/** Saves the computer's versions that wait for it, once no box has changed for a while. */
function saveHeldBackWhenQuiet(): void {
  clearTimeout(quietBox);
  if ((phoneStorage?.heldBack().size ?? 0) === 0) return;
  quietBox = window.setTimeout(() => {
    // The page that typed the text has mostly saved it itself by now.
    readOtherTabs();
    saveHeldBackNow();
  }, QUIET_BOX_MS);
}

function saveHeldBackNow(): void {
  if ((phoneStorage?.heldBack().size ?? 0) === 0) return;
  phoneStorage?.saveHeldBack(() => {
    useComposerDraftStore.setState(({ drafts }) => ({ drafts: { ...drafts } }));
  });
}

/**
 * Reads the boxes again when another browser tab saved one. Without it this
 * tab can take another's unsent text for its own edit, which refuses every
 * later one the computer has.
 */
function followOtherTabs(event: StorageEvent): void {
  const owner = isWebApp() ? currentDraftOwner() : null;
  if (
    owner === null ||
    event.key?.startsWith(
      recordMapStoragePrefix(recordMapStorageKey(COMPOSER_DRAFTS_KEY, owner)) +
        encodeURIComponent('["drafts",'),
    ) !== true
  )
    return;
  catchUpWithOtherTabs();
  saveHeldBackWhenQuiet();
}

if (draftHome.kind === "local") {
  window.addEventListener("storage", followOtherTabs);
  // A page the browser kept and shows again heard no `storage` event meanwhile.
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted || !isWebApp() || currentDraftOwner() === null) return;
    catchUpWithOtherTabs();
    // This page has a new name, so what it typed before is offered again.
    sendTakenInRows({});
  });
}

if (draftHome.kind === "desktop") {
  useComposerDraftStore.subscribe((next, previous) => {
    mirrorNewlyProjectedDrafts(
      COMPOSER_DRAFTS_KEY,
      previous.drafts,
      next.drafts,
    );
  });
  hydrateWhenDraftRecordServed(COMPOSER_DRAFTS_KEY, () => {
    void useComposerDraftStore.persist.rehydrate();
  });
}

registerExtraImageRootSource({
  hashes: () =>
    collectDraftAnnotationImageHashes(useComposerDraftStore.getState().drafts),
});

registerExtraImageRootSource({
  // A held index can hide saved annotations while this window has new ones.
  hashes: () =>
    draftHome.kind === "desktop"
      ? desktopCanvasAnnotationImageHashes(
          servedDraftRecord(COMPOSER_DRAFTS_KEY),
        )
      : persistedCanvasAnnotationImageHashes(),
});
