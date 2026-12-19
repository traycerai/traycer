import { moveComposerEntries } from "@traycer-clients/shared/draft-entry-operations";
import {
  authoredDesktopDraft,
  desktopDraftTakeSource,
  releaseDeletedDraftSlot,
  restoredDesktopDraft,
  staleOwnDraftProjection,
} from "@/lib/persist/draft-take-source";
import {
  desktopDraftDeliverySchema,
  parseMirroredDraftRow,
  serializeUnstampedMirroredDraft,
  type ChatDraftRestoreClaim,
  type DraftRestoreExpectation,
} from "@traycer-clients/shared/landing-send-operations";
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import {
  persistRouted,
  projectRoutedStore,
  routedComposerDraftStorage,
} from "@/lib/persist/routed-persist";
import {
  acknowledgeDesktopComposerTransfer,
  discardDesktopDraftRestore,
  readDesktopDraftRestoreClaim,
  readDesktopComposerRecoverySource,
  desktopLandingDraftAdmission,
  desktopAllowedDraftIds,
  desktopLandingSends,
  type DesktopDraftDelivery,
  type MainDraftHandBack,
} from "@/lib/persist/landing-sends-port";
import { deserializedEntries } from "@/lib/persist/serialized-entries";
import {
  preferenceStorage,
  desktopPreferenceWritePending,
  pendingDesktopPreferenceWrites,
  saveDurableDeviceEdit,
  sendLocalEdit,
  subscribeDraftsClear,
} from "@/lib/persist/preference-storage";
import {
  draftRecordKnown,
  draftsServedByMainProcess,
  hydrateWhenDraftRecordServed,
  mirrorNewlyProjectedDrafts,
  sendDraftEdit,
  sendDraftFieldEdits,
  servedDraftRecord,
  whenDraftRecordServed,
} from "@/lib/persist/desktop-drafts";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { PendingHostDelete } from "@/lib/drafts/draft-mirror-session";
import type { DraftDocument, DraftPublication } from "@traycer/protocol/host";
import {
  draftOpeningSchema,
  type DraftOpening,
} from "@traycer/protocol/persistence/draft/opening";
import { isJsonContent } from "@/lib/editor/prosemirror-json";
import {
  basePersistOptions,
  CURRENT_PERSIST_VERSION,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { useAuthStore, type AuthState } from "@/stores/auth/auth-store";
import {
  persistedComposerDraftId,
  migratedLegacyComposerDraftId,
  mintDraftId,
  mintSendableComposerDraftId,
} from "@/lib/drafts/draft-ids";
import { notifyDraftLocalEdit } from "@/lib/drafts/draft-local-edits";
import { sameDraftHostContent } from "@/stores/home/landing-draft-content";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  scopedComposerDraftKey,
  splitComposerDraftStorageKey,
  writableChatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  collectDraftAnnotationImageHashes,
  mergeBrowserAnnotationRecords,
  parseBrowserAnnotationRecords,
  type BrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { registerExtraImageRootSource } from "@/lib/composer/landing-image-budget";
import {
  collectImageAtoms,
  containsPendingInlineImageNode,
} from "@/lib/composer/image-atoms";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import { DraftIdIndex } from "@/lib/drafts/draft-id-index";
import { stripBase64ImageNodesWithSelection } from "@/lib/composer/strip-base64-image-nodes";
import {
  type CanvasAnnotationsByDraft,
  type CanvasDraftAnnotations,
  desktopCanvasAnnotationImageHashes,
  nativeWindowId,
  persistWindowCanvasAnnotations,
  readWindowCanvasAnnotations,
  persistedCanvasAnnotationImageHashes,
  windowCanvasAnnotationsOf,
  windowCanvasAnnotationsProjection,
} from "./composer-canvas-persistence";
import { composerDraftStorage } from "./composer-draft-legacy-migration";

export interface DraftSelection {
  readonly from: number;
  readonly to: number;
}

// Only this window needs to distinguish a mirror refresh from an explicit
// restore. A symbol keeps that distinction out of persisted and mirrored rows.
export const COMPOSER_HOST_REFRESH_EPOCH = Symbol("composerHostRefreshEpoch");

export interface OpeningSendTombstone {
  readonly revision: number;
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
  readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord>;
}

interface OpeningSendClaim {
  readonly draftId: string;
  readonly tombstone: OpeningSendTombstone | null;
}

export interface DraftState {
  readonly [COMPOSER_HOST_REFRESH_EPOCH]?: number | undefined;
  readonly draftEditId?: string | undefined;
  readonly returnedDraftDeliveries?:
    | readonly DesktopDraftDelivery[]
    | undefined;
  /** Account (`userId`) that owns this local buffer; omitted before sign-in. */
  readonly accountId?: string | null | undefined;
  /**
   * Target host remembered on this row until acknowledgement or retirement so
   * unmounting a tile before debounce or before a Send receipt keeps its route.
   */
  readonly routeHostId?: string | null | undefined;
  /** The send still awaiting a receipt can recover edits cleared by its tombstone. */
  readonly openingSendClaim?: OpeningSendClaim | undefined;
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
   * `setSnapshot` AND external replacements via `replaceDraft` (queue-edit
   * restore, failed-send handoff, `clearDraft`). A compare-and-swap token for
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
  /**
   * Frozen first-send facts for an unsent New bot or New thread. Null on an
   * ordinary composer draft. Set when the row is seeded and kept when a later
   * host document names none or a different value.
   */
  readonly opening: DraftOpening | null;
}

export interface PendingSubmittedDraftDelete {
  readonly hostId: string;
  /**
   * The pending request is a `drafts.retract` of a cloud row `hostId` does
   * not own (a foreign chat row submitted unedited, or the ancestor of a
   * fork submitted before its first ack), not a `drafts.delete`. Entries
   * persisted before the field existed are deletes.
   */
  readonly retract: boolean;
}

interface ComposerDraftStore {
  /**
   * Keyed by `chatDraftKey`: a row belongs to one chat in one task, and its
   * key is the only place its task is recorded.
   */
  readonly drafts: Partial<Record<string, DraftState>>;
  readonly localTransferReceipts: Readonly<Record<string, true>>;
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
   * same `replaceDraft` broadcast used by queue-edit restore / failed-send
   * handoff - instead of deleting the map entry. A delete can't reliably
   * notify every mounted composer for this address (split panes, keep-alive
   * tabs): a sibling's `resetEpoch` selector falls back to the same `?? 0`
   * whether the entry never existed or was just removed, so a delete after
   * routine (non-bumping) keystrokes produces no observable change and the
   * sibling's stale Tiptap document never clears. Bumping `resetEpoch` in
   * place is the only way every mounted `useChatComposerDraft` for this
   * address reliably observes the clear. The explicit empty-document caret
   * applies the reset without invoking `setContent(..., null)`'s focus-at-end
   * behavior in sibling composers. Going through `replaceDraft` is also what
   * routes the clear to the host mirror.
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
  readonly detachDraftIdentity: (address: ChatDraftAddress) => void;
  /**
   * Retire the submitted draft's host identity. `clearDraft` empties the
   * document but KEEPS `draftId`, so a keystroke landing while the submit
   * finalizer is still flushing and deleting that row would be published
   * under the very id about to be tombstoned - and the tombstone's
   * `rememberSynced(id, 0, ...)` would then mark that content clean, leaving
   * it local-only. Dropping the id here means the next edit mints a fresh
   * one and a fresh host row. The row is left CLEAN because it is empty and
   * its old id is on its way out; nothing is owed to the host.
   *
   * `hostId` names the host the pending delete is routed to; `null` records
   * no pending delete (a row the tab host does not own is retracted through
   * the cloud by the caller instead of deleted on a host). `supersedes` is
   * cleared with the id: an unacknowledged fork's ancestor is the caller's
   * to retract, never the next identity's.
   */
  readonly fenceAndDetachSubmittedDraft: (
    address: ChatDraftAddress,
    draftId: string,
    hostId: string | null,
  ) => void;
  /**
   * Record a pending `drafts.retract` of `draftId` through `hostId`, retried
   * by that host's session until it answers (`completeSubmittedDraftDelete`
   * clears it). An id already pending a request keeps its entry.
   */
  readonly recordPendingSubmittedDraftRetract: (
    draftId: string,
    hostId: string,
  ) => void;
  readonly completeSubmittedDraftDelete: (draftId: string) => void;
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
  opening: null,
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
interface PersistedPendingSubmittedDraftDelete extends PendingSubmittedDraftDelete {
  readonly accountId?: string | undefined;
}

interface PersistedComposerDrafts {
  readonly drafts: Partial<Record<string, DraftState | string>>;
  readonly localTransferReceipts?: Readonly<Record<string, true>>;
  readonly pendingSubmittedDraftDeletes: Partial<
    Record<string, PersistedPendingSubmittedDraftDelete>
  >;
  readonly canvasByWindow?: Record<string, Record<string, string>>;
}

export function composerAccountIdOf(
  state: Pick<AuthState, "contextMetadata" | "profile">,
): string | null {
  return state.contextMetadata?.userId ?? state.profile?.userId ?? null;
}

export function currentComposerAccountId(): string | null {
  return composerAccountIdOf(useAuthStore.getState());
}

let activeAccountId: string | null = currentComposerAccountId();
let inactiveDraftsByAccount = new Map<
  string,
  Partial<Record<string, DraftState>>
>();
let inactivePendingDeletesByAccount = new Map<
  string,
  Partial<Record<string, PendingSubmittedDraftDelete>>
>();
let boundComposerHostReader: (
  address: ChatDraftAddress,
) => string | null = () => null;

export function setComposerBoundHostReader(
  reader: (address: ChatDraftAddress) => string | null,
): void {
  boundComposerHostReader = reader;
}

function composerStorageKey(key: string): string {
  return activeAccountId === null
    ? key
    : scopedComposerDraftKey(activeAccountId, key);
}

function parsePersistedDraftEntryKey(rawKey: string): {
  readonly parkedOwner: string | null;
  readonly key: string;
  readonly address: ChatDraftAddress;
} | null {
  const { accountId, key } = splitComposerDraftStorageKey(rawKey);
  const address = chatDraftAddressFromKey(key);
  return address === null ? null : { parkedOwner: accountId, key, address };
}

function compactOptionalDraftFields(draft: DraftState): DraftState {
  const needsStrip =
    ("accountId" in draft && (draft.accountId ?? null) === null) ||
    ("routeHostId" in draft && (draft.routeHostId ?? null) === null) ||
    ("draftEditId" in draft && draft.draftEditId === undefined) ||
    ("returnedDraftDeliveries" in draft &&
      draft.returnedDraftDeliveries === undefined);
  if (!needsStrip) return draft;
  const {
    accountId,
    routeHostId,
    draftEditId,
    returnedDraftDeliveries,
    ...rest
  } = draft;
  return {
    ...rest,
    ...(typeof accountId === "string" ? { accountId } : {}),
    ...(typeof routeHostId === "string" ? { routeHostId } : {}),
    ...(draftEditId !== undefined ? { draftEditId } : {}),
    ...(returnedDraftDeliveries !== undefined
      ? { returnedDraftDeliveries }
      : {}),
  };
}

function withDraftAccount(
  draft: DraftState,
  accountId: string | null,
): DraftState {
  if ((draft.accountId ?? null) === accountId) {
    return compactOptionalDraftFields(draft);
  }
  return compactOptionalDraftFields({ ...draft, accountId });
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
  readonly fence: PersistedPendingSubmittedDraftDelete;
}

/**
 * This window's canvas annotations as saved: its own Local Storage on the
 * web, its entry in the record's `canvasByWindow` on the desktop.
 */
function savedWindowAnnotations(
  persistedState: unknown,
): CanvasAnnotationsByDraft {
  if (draftHome.kind === "local") return readWindowCanvasAnnotations();
  if (draftHome.windowId === null || !isRecord(persistedState)) return {};
  return windowCanvasAnnotationsOf(
    persistedState.canvasByWindow,
    draftHome.windowId,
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
function sendFenceMoves(moves: ReadonlyArray<FenceMove>): void {
  if (draftHome.kind !== "desktop" || moves.length === 0) return;
  sendDraftEdit(COMPOSER_DRAFTS_KEY, {
    fields: [],
    operation: {
      kind: "draft-fences-move",
      moves: [...moves],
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

function observedLegacyComposerRow(scopedKey: string): string | undefined {
  const { accountId, key } = splitComposerDraftStorageKey(scopedKey);
  if (accountId === null || readRows.has(scopedKey)) return undefined;
  const inherited = readRows.get(key);
  if (inherited === undefined || inherited.draft.accountId !== undefined)
    return undefined;
  if (typeof inherited.raw === "string") return inherited.raw;
  return isRecord(inherited.raw) ? JSON.stringify(inherited.raw) : undefined;
}

/** Keeps `readRows` to the rows of the record just read. */
function rememberReadRows(
  persistedState: unknown,
  held: Partial<Record<string, DraftState>>,
  decoded: Partial<Record<string, DraftState>>,
): void {
  if (!hasDraftMap(persistedState)) return;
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

function savedComposerRows(
  draftsForAccount: ComposerDraftStore["drafts"],
): PersistedComposerDrafts["drafts"] {
  const drafts: Record<string, DraftState | string> = {};
  for (const [key, draft] of Object.entries(draftsForAccount)) {
    if (draft !== undefined) {
      drafts[composerStorageKey(key)] = savedRow(
        withDraftAccount(draft, activeAccountId),
      );
    }
  }
  for (const [owner, bucket] of inactiveDraftsByAccount.entries()) {
    if (owner === activeAccountId) continue;
    for (const [key, draft] of Object.entries(bucket)) {
      if (draft === undefined) continue;
      drafts[scopedComposerDraftKey(owner, key)] = savedRow(
        withDraftAccount(draft, owner),
      );
    }
  }
  return drafts;
}

function canvasRowsForStorage(
  drafts: ComposerDraftStore["drafts"],
): ComposerDraftStore["drafts"] {
  const rows: ComposerDraftStore["drafts"] = {};
  for (const [key, draft] of Object.entries(drafts))
    rows[composerStorageKey(key)] = draft;
  for (const [owner, bucket] of inactiveDraftsByAccount) {
    for (const [key, draft] of Object.entries(bucket))
      rows[scopedComposerDraftKey(owner, key)] = draft;
  }
  return rows;
}

function withTombstoneCanvas(
  claim: DraftState["openingSendClaim"],
  saved: {
    readonly draftId: string;
    readonly revision: number;
    readonly annotations: readonly BrowserAnnotationRecord[];
  } | null,
): DraftState["openingSendClaim"] {
  if (claim === undefined || claim.tombstone === null || saved === null)
    return claim;
  const { tombstone } = claim;
  if (claim.draftId !== saved.draftId || tombstone.revision !== saved.revision)
    return claim;
  const browserAnnotations = mergeBrowserAnnotationRecords(
    tombstone.browserAnnotations,
    saved.annotations,
  );
  return browserAnnotations === tombstone.browserAnnotations
    ? claim
    : { ...claim, tombstone: { ...tombstone, browserAnnotations } };
}

function withWindowComposerCanvas(
  row: DraftState,
  canvas: CanvasDraftAnnotations,
): DraftState {
  const browserAnnotations = mergeBrowserAnnotationRecords(
    row.browserAnnotations,
    canvas.live,
  );
  const openingSendClaim = withTombstoneCanvas(
    row.openingSendClaim,
    canvas.tombstone,
  );
  return browserAnnotations === row.browserAnnotations &&
    openingSendClaim === row.openingSendClaim
    ? row
    : compactOptionalDraftFields({
        ...row,
        browserAnnotations,
        openingSendClaim,
      });
}

function scopedWindowComposerAnnotations(
  annotations: CanvasAnnotationsByDraft,
  held: ComposerDraftStore["drafts"],
  canonicalOwners: ReadonlyMap<string, string | null>,
): CanvasAnnotationsByDraft {
  const moves = new Map<string, string>();
  for (const [key, owner] of canonicalOwners) {
    if (owner !== null && held[key] === undefined)
      moves.set(key, scopedComposerDraftKey(owner, key));
  }
  return moves.size === 0
    ? annotations
    : moveComposerEntries(annotations, moves);
}

function mergeWindowComposerAnnotations(
  drafts: ComposerDraftStore["drafts"],
  annotationsByKey: CanvasAnnotationsByDraft,
  held: ComposerDraftStore["drafts"],
  canonicalOwners: ReadonlyMap<string, string | null>,
): void {
  const scoped = scopedWindowComposerAnnotations(
    annotationsByKey,
    held,
    canonicalOwners,
  );
  for (const [rawKey, canvas] of Object.entries(scoped)) {
    if (canvas === undefined || held[rawKey] !== undefined) continue;
    const parsed = parsePersistedDraftEntryKey(rawKey);
    if (parsed === null) continue;
    const { key, parkedOwner: owner } = parsed;
    if (owner === null && !canonicalOwners.has(key) && inactiveDraftAt(key))
      continue;
    if (owner !== null && owner !== activeAccountId) {
      const bucket = inactiveDraftsByAccount.get(owner);
      const row = bucket?.[key];
      if (bucket !== undefined && row !== undefined)
        bucket[key] = withWindowComposerCanvas(row, canvas);
      continue;
    }
    const row = drafts[key];
    if (row === undefined && canvas.live.length === 0) continue;
    drafts[key] = withWindowComposerCanvas(
      row ?? withDraftAccount(EMPTY_COMPOSER_DRAFT, activeAccountId),
      canvas,
    );
  }
}

function inactiveDraftAt(key: string): boolean {
  for (const bucket of inactiveDraftsByAccount.values()) {
    if (bucket[key] !== undefined) return true;
  }
  return false;
}

function savedComposerFences(
  fences: ComposerDraftStore["pendingSubmittedDraftDeletes"],
): PersistedComposerDrafts["pendingSubmittedDraftDeletes"] {
  const pendingSubmittedDraftDeletes: Record<
    string,
    PersistedPendingSubmittedDraftDelete
  > = {};
  for (const [draftId, fence] of Object.entries(fences)) {
    if (fence === undefined) continue;
    pendingSubmittedDraftDeletes[draftId] =
      activeAccountId === null
        ? fence
        : { ...fence, accountId: activeAccountId };
  }
  for (const [owner, bucket] of inactivePendingDeletesByAccount.entries()) {
    if (owner === activeAccountId) continue;
    for (const [draftId, fence] of Object.entries(bucket)) {
      if (
        fence === undefined ||
        Object.hasOwn(pendingSubmittedDraftDeletes, draftId)
      )
        continue;
      pendingSubmittedDraftDeletes[draftId] = {
        ...fence,
        accountId: owner,
      };
    }
  }
  return pendingSubmittedDraftDeletes;
}

interface ComposerRowsByAccount {
  readonly drafts: ComposerDraftStore["drafts"];
  readonly inactive: Map<string, ComposerDraftStore["drafts"]>;
  readonly canonicalOwners: Map<string, string | null>;
}

function placeComposerRow(
  rows: ComposerRowsByAccount,
  key: string,
  owner: string | null,
  draft: DraftState,
): void {
  if (owner === activeAccountId) {
    rows.drafts[key] = draft;
  } else if (owner === null) {
    rows.drafts[key] ??= withDraftAccount(draft, activeAccountId);
  } else {
    const bucket = rows.inactive.get(owner) ?? {};
    bucket[key] = draft;
    rows.inactive.set(owner, bucket);
  }
}

function partitionComposerRows(
  persistedState: unknown,
  held: ComposerDraftStore["drafts"],
) {
  const decodedEntries = parsePersistedComposerDraftEntries(
    savedDraftRows(persistedState, held),
  );
  const decodedForCache: Partial<Record<string, DraftState>> = {};
  const rows: ComposerRowsByAccount = {
    drafts: {},
    inactive: new Map(),
    canonicalOwners: new Map(),
  };
  let needsMigration = false;
  for (const rawKey of hasDraftMap(persistedState)
    ? Object.keys(persistedState.drafts)
    : []) {
    const parsedKey = parsePersistedDraftEntryKey(rawKey);
    if (parsedKey === null) continue;
    const { key } = parsedKey;
    const heldRow = held[rawKey];
    const draft = heldRow ?? decodedEntries[rawKey]?.draft;
    if (draft === undefined) continue;
    const rowOwner = draft.accountId ?? null;
    if (rawKey === key) rows.canonicalOwners.set(key, rowOwner);
    if (heldRow === undefined) decodedForCache[rawKey] = draft;
    if (rowOwner !== null) {
      const scoped = scopedComposerDraftKey(rowOwner, key);
      if (scoped !== rawKey) {
        needsMigration = true;
        if (decodedEntries[scoped] !== undefined || held[scoped] !== undefined)
          continue;
      }
    }
    placeComposerRow(rows, key, rowOwner, draft);
  }
  inactiveDraftsByAccount = rows.inactive;
  rememberReadRows(persistedState, held, decodedForCache);
  if (draftHome.kind === "desktop" && needsMigration) {
    queueMicrotask(() =>
      sendDraftEdit(COMPOSER_DRAFTS_KEY, {
        fields: [],
        operation: { kind: "composer-drafts-scope" },
      }),
    );
  }
  return rows;
}

export const useComposerDraftStore = create<ComposerDraftStore>()(
  persistRouted(
    (set, get) => ({
      drafts: {},
      localTransferReceipts: {},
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
        const draftId = touchLocalComposerDraft(key, {
          content,
          selection,
          bumpRevision: true,
          bumpResetEpoch: true,
        });
        notifyDraftLocalEdit(draftId);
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
              [key]: compactOptionalDraftFields({
                ...current,
                accountId: activeAccountId,
                routeHostId:
                  boundComposerHostReader(address) ??
                  current.routeHostId ??
                  null,
                browserAnnotations: next,
                revision: current.revision + 1,
              }),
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
              [key]: compactOptionalDraftFields({
                ...current,
                accountId: activeAccountId,
                routeHostId:
                  boundComposerHostReader(address) ??
                  current.routeHostId ??
                  null,
                browserAnnotations: next,
                revision: current.revision + 1,
              }),
            },
          };
        });
      },
      clearDraft: (address) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        // Sidecar first, document second: `replaceDraft` is the broadcast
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
        get().replaceDraft(
          address,
          EMPTY_COMPOSER_CONTENT,
          EMPTY_COMPOSER_SELECTION,
        );
        scheduleLandingImageReconcile();
      },
      detachDraftIdentity: (address) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        // The replacement id is minted here, not on the next edit: the dirty
        // sweep skips a row with no id and the edit listener routes by id, so
        // a detach that left `draftId` null would keep the content local
        // until the user typed again.
        const previousId = ensureDraft(get().drafts, key).draftId;
        if (previousId === null) return;
        const draftId = mintDraftId();
        set((state) => {
          const current = ensureDraft(state.drafts, key);
          return {
            drafts: {
              ...state.drafts,
              [key]: compactOptionalDraftFields({
                ...current,
                accountId: activeAccountId,
                routeHostId:
                  boundComposerHostReader(address) ??
                  current.routeHostId ??
                  null,
                draftId,
                draftEditId: undefined,
                hostRevision: 0,
                ownerHostId: null,
                origin: null,
                supersedes: previousId,
                publication: null,
                generation: current.generation + 1,
              }),
            },
          };
        });
        notifyDraftLocalEdit(draftId);
      },
      fenceAndDetachSubmittedDraft: (address, draftId, hostId) => {
        const key = writableChatDraftKey(address);
        if (key === null) return;
        set((state) => {
          const current = ensureDraft(state.drafts, key);
          if (current.draftId !== draftId) return state;
          return {
            pendingSubmittedDraftDeletes:
              hostId === null
                ? state.pendingSubmittedDraftDeletes
                : {
                    ...state.pendingSubmittedDraftDeletes,
                    [draftId]: { hostId, retract: false },
                  },
            drafts: {
              ...state.drafts,
              [key]: compactOptionalDraftFields({
                ...current,
                accountId: activeAccountId,
                routeHostId: null,
                opening: null,
                draftId: null,
                returnedDraftDeliveries: undefined,
                hostRevision: 0,
                ownerHostId: null,
                origin: null,
                // The one-shot pointer belonged to the id being retired;
                // the next minted id owes the ancestor nothing (the caller
                // retracts it alongside this fence).
                supersedes: null,
                publication: null,
                syncedGeneration: current.generation,
              }),
            },
          };
        });
      },
      recordPendingSubmittedDraftRetract: (draftId, hostId) => {
        set((state) => {
          if (state.pendingSubmittedDraftDeletes[draftId] !== undefined) {
            return state;
          }
          return {
            pendingSubmittedDraftDeletes: {
              ...state.pendingSubmittedDraftDeletes,
              [draftId]: { hostId, retract: true },
            },
          };
        });
      },
      completeSubmittedDraftDelete: (draftId) => {
        // `persist` serializes and writes the whole store after every `set`,
        // an unchanged state included, and a drafts listing calls this once
        // per tombstone: an id with nothing pending must not reach `set`.
        const pending = get().pendingSubmittedDraftDeletes;
        if (pending[draftId] === undefined) return;
        const pendingSubmittedDraftDeletes = { ...pending };
        delete pendingSubmittedDraftDeletes[draftId];
        set({ pendingSubmittedDraftDeletes });
        if (draftHome.kind === "desktop") {
          sendDraftFieldEdits(COMPOSER_DRAFTS_KEY, [
            { kind: "delete", path: ["pendingSubmittedDraftDeletes", draftId] },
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
          ? routedComposerDraftStorage<PersistedComposerDrafts>(
              observedLegacyComposerRow,
            )
          : createJSONStorage<PersistedComposerDrafts>(() =>
              composerDraftStorage(window.localStorage, {
                observed: observedLegacyComposerRow,
                claimed: (key) => readRows.delete(key),
                refresh: () =>
                  queueMicrotask(() => {
                    void useComposerDraftStore.persist.rehydrate();
                  }),
              }),
            ),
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
        // The shared drafts never carry canvas evidence: each window keeps
        // its own, including across reload. On the desktop that is this
        // window's entry under `canvasByWindow`, and no other window's.
        let canvasByWindow: PersistedComposerDrafts["canvasByWindow"];
        const canvasRows = canvasRowsForStorage(state.drafts);
        if (draftHome.kind === "local") {
          persistWindowCanvasAnnotations(canvasRows);
        } else if (draftHome.windowId !== null) {
          canvasByWindow = windowCanvasAnnotationsProjection(
            canvasRows,
            draftHome.windowId,
          );
        }
        return {
          ...(canvasByWindow === undefined ? {} : { canvasByWindow }),
          ...(draftHome.kind === "local"
            ? { localTransferReceipts: state.localTransferReceipts }
            : {}),
          pendingSubmittedDraftDeletes: savedComposerFences(
            state.pendingSubmittedDraftDeletes,
          ),
          drafts: savedComposerRows(state.drafts),
        };
      },
      // Synchronous localStorage hydration can finish during `create(...)`,
      // before an `onFinishHydration` subscriber can be registered. Normalize
      // at the merge boundary so legacy revisions are safe on initial import.
      merge: (persistedState, currentState) => {
        unchangedByRead = null;
        const windowAnnotations = savedWindowAnnotations(persistedState);
        const transfers = isRecord(persistedState)
          ? persistedState.localTransferReceipts
          : null;
        const localTransferReceipts = isRecord(transfers)
          ? Object.fromEntries<true>(
              Object.entries(transfers)
                .filter(([, value]) => value === true)
                .map(([key]) => [key, true] as const),
            )
          : {};
        if (
          !hasDraftMap(persistedState) &&
          Object.keys(windowAnnotations).length === 0
        )
          return currentState;
        // A row this window holds is kept before anything is decoded, so a
        // read decodes only the rows that are not this window's own.
        const { kept: held, restamped } = rowsServedAsHeld(
          persistedState,
          currentState.drafts,
        );
        const { drafts, canonicalOwners } = partitionComposerRows(
          persistedState,
          held,
        );
        mergeWindowComposerAnnotations(
          drafts,
          windowAnnotations,
          held,
          canonicalOwners,
        );
        Object.assign(
          drafts,
          rowsPreservedOverStaleOwnProjection(drafts, currentState.drafts),
        );
        const {
          pendingSubmittedDraftDeletes,
          inactivePendingDeletes,
          movedFences,
        } = savedFences(persistedState);
        inactivePendingDeletesByAccount = inactivePendingDeletes;
        sendFenceMoves(movedFences);
        if (
          Object.keys(localTransferReceipts).length ===
            Object.keys(currentState.localTransferReceipts).length &&
          Object.keys(localTransferReceipts).every((key) =>
            Object.hasOwn(currentState.localTransferReceipts, key),
          ) &&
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
        return {
          ...currentState,
          drafts,
          localTransferReceipts,
          pendingSubmittedDraftDeletes,
        };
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
        fence !== undefined &&
        held !== undefined &&
        fence.hostId === held.hostId &&
        fence.retract === held.retract
      );
    })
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
  const key = composerStorageKey(chatDraftKey(address));
  return desktopDraftTakeSource(
    { kind: "chat-composer", key },
    draft.draftId,
    row,
    observedLegacyComposerRow(key),
  );
}

export function recordComposerAuthoredEdit(address: ChatDraftAddress): void {
  const key = chatDraftKey(address);
  const draft = readComposerDraftSnapshot(address);
  const { returnedDraftDeliveries: _debts, ...row } = persistedDraftRow(draft);
  const storageKey = composerStorageKey(key);
  const draftEditId = authoredDesktopDraft(
    { kind: "chat-composer", key: storageKey },
    draft.draftId,
    row,
    observedLegacyComposerRow(storageKey),
  );
  if (draftEditId !== null)
    useComposerDraftStore.setState((state) => ({
      drafts: {
        ...state.drafts,
        [key]: { ...draft, draftEditId },
      },
    }));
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

function admitComposerDraftRestore(
  address: ChatDraftAddress,
  write: () => void | boolean,
  claim: ChatDraftRestoreClaim | null,
): ComposerDraftRestore {
  const key = writableChatDraftKey(address);
  if (key === null) return "refused";
  if (!desktopLandingSends()) {
    return write() === false ? "refused" : "restored";
  }
  const storageKey = composerStorageKey(key);
  let expected = observedDraftSlot(key);
  for (let attempt = 0; attempt < RESTORE_ATTEMPTS; attempt += 1) {
    const before = useComposerDraftStore.getState().drafts[key];
    const result = { refused: false };
    projectRoutedStore(COMPOSER_DRAFTS_KEY, () => {
      result.refused = write() === false;
    });
    if (result.refused) return "refused";
    const written = ensureDraft(useComposerDraftStore.getState().drafts, key);
    const { returnedDraftDeliveries: _debts, ...row } =
      persistedDraftRow(written);
    const answer =
      written.draftId === null
        ? null
        : restoredDesktopDraft(
            { kind: "chat-composer", key: storageKey },
            { ...row, draftId: written.draftId },
            {
              expected,
              legacyComposerRow: observedLegacyComposerRow(storageKey),
            },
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
  let saved: unknown;
  try {
    saved = JSON.parse(conflict.row);
  } catch {
    return null;
  }
  const parsed = parsePersistedComposerDrafts({ [key]: saved })[key];
  if (
    parsed === undefined ||
    parsed.draftId !== conflict.draftId ||
    (typeof parsed.accountId === "string" &&
      parsed.accountId !== activeAccountId)
  )
    return null;
  const canvas = (before?.browserAnnotations ?? []).filter(
    (record) => record.source.kind !== "browser",
  );
  return {
    ...parsed,
    browserAnnotations: [...parsed.browserAnnotations, ...canvas],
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
  const key = chatDraftKey(address);
  if (
    to === null ||
    !handBack.holdsReturn ||
    to.address.kind !== "chat-composer" ||
    to.address.key !== composerStorageKey(key)
  )
    return "hidden";
  return useComposerDraftStore.getState().drafts[key]?.draftId === to.draftId
    ? "shown"
    : "pending";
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

function persistedDraftRow(draft: DraftState): DraftState {
  const claim = draft.openingSendClaim;
  const tombstone = claim?.tombstone;
  return {
    ...draft,
    browserAnnotations: draft.browserAnnotations.filter(
      (record) => record.source.kind === "browser",
    ),
    ...stripBase64ImageNodesWithSelection(draft.content, draft.selection),
    ...(claim !== undefined && tombstone
      ? {
          openingSendClaim: {
            ...claim,
            tombstone: {
              ...tombstone,
              browserAnnotations: tombstone.browserAnnotations.filter(
                (record) => record.source.kind === "browser",
              ),
              ...stripBase64ImageNodesWithSelection(
                tombstone.content,
                tombstone.selection,
              ),
            },
          },
        }
      : {}),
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
  for (const [logicalKey, draft] of Object.entries(held)) {
    if (draft === undefined) continue;
    const key = composerStorageKey(logicalKey);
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
      kept[key] = draft;
      continue;
    }
    if (
      serializeUnstampedMirroredDraft(saved) !==
      serializeUnstampedMirroredDraft(own)
    )
      continue;
    kept[key] = draft;
    if (parseMirroredDraftRow(saved)?.draftEditId !== draft.draftEditId)
      restamped = true;
  }
  return { kept, restamped };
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
    if (incoming === undefined) continue;
    const stale = staleOwnDraftProjection(
      { kind: "chat-composer", key: composerStorageKey(key) },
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
  readonly inactivePendingDeletes: Map<
    string,
    Partial<Record<string, PendingSubmittedDraftDelete>>
  >;
  readonly movedFences: FenceMove[];
} {
  const pendingSubmittedDraftDeletes: Partial<
    Record<string, PendingSubmittedDraftDelete>
  > = {};
  const inactivePendingDeletes = new Map<
    string,
    Partial<Record<string, PendingSubmittedDraftDelete>>
  >();
  const movedFences: FenceMove[] = [];
  if (
    !isRecord(persistedState) ||
    !isRecord(persistedState.pendingSubmittedDraftDeletes)
  ) {
    return {
      pendingSubmittedDraftDeletes,
      inactivePendingDeletes,
      movedFences,
    };
  }
  for (const [draftId, value] of Object.entries(
    persistedState.pendingSubmittedDraftDeletes,
  )) {
    if (!isRecord(value)) continue;
    const hostId = normalizedNullableId(value.hostId);
    if (draftId.length === 0 || hostId === null) continue;
    const fenceOwner = normalizedNullableId(value.accountId);
    // A fence keyed by the retired prefixed id guards the same row the host
    // now holds under the derived id.
    const fencedId = migratedLegacyComposerDraftId(draftId);
    const fence = { hostId, retract: value.retract === true };
    if (fencedId !== draftId) {
      movedFences.push({
        from: draftId,
        to: fencedId,
        fence:
          fenceOwner === null ? fence : { ...fence, accountId: fenceOwner },
      });
    }
    if (fenceOwner === null || fenceOwner === activeAccountId) {
      pendingSubmittedDraftDeletes[fencedId] ??= fence;
    } else {
      const bucket = inactivePendingDeletes.get(fenceOwner) ?? {};
      if (bucket[fencedId] === undefined) {
        inactivePendingDeletes.set(fenceOwner, {
          ...bucket,
          [fencedId]: fence,
        });
      }
    }
  }
  return {
    pendingSubmittedDraftDeletes,
    inactivePendingDeletes,
    movedFences,
  };
}

interface ParsedPersistedDraftEntry {
  readonly accountId: string | null;
  readonly draft: DraftState;
}

function parsePersistedComposerDraftEntries(
  savedDrafts: Record<string, unknown>,
): Partial<Record<string, ParsedPersistedDraftEntry>> {
  const entries: Partial<Record<string, ParsedPersistedDraftEntry>> = {};
  for (const [rawKey, value] of Object.entries(savedDrafts)) {
    const parsedKey = parsePersistedDraftEntryKey(rawKey);
    if (parsedKey === null) continue;
    if (!isRecord(value)) continue;
    if (!isJsonContent(value.content, 0)) continue;
    if (value.selection !== null && !isDraftSelection(value.selection)) {
      continue;
    }
    const accountId =
      parsedKey.parkedOwner ?? normalizedNullableId(value.accountId);
    const openingSendClaim = parseOpeningSendClaim(value.openingSendClaim);
    const draftId = persistedComposerDraftId(value, parsedKey.address.chatId);
    const hostRevision = normalizedNonNegative(value.hostRevision);
    const savedGeneration = normalizedNonNegative(value.generation);
    const hostAcknowledged =
      hostRevision > 0 &&
      savedGeneration === value.generation &&
      savedGeneration === value.syncedGeneration;
    entries[rawKey] = {
      accountId,
      draft: compactOptionalDraftFields({
        accountId,
        ...(openingSendClaim === null ? {} : { openingSendClaim }),
        routeHostId: normalizedNullableId(value.routeHostId),
        content: value.content,
        selection: value.selection,
        browserAnnotations: parseBrowserAnnotationRecords(
          value.browserAnnotations,
        ).filter((record) => record.source.kind === "browser"),
        resetEpoch: normalizedLegacyResetEpoch(value) + 1,
        revision: normalizedLegacyRevision(value),
        draftId,
        draftEditId:
          typeof value.draftEditId === "string" ? value.draftEditId : undefined,
        hostRevision,
        lastTouchedAt: normalizedNonNegative(value.lastTouchedAt),
        generation: 1,
        // A cleared row owes no write. A saved, acknowledged row must take a
        // newer host copy or tombstone without replaying its old content.
        // Records without acknowledgement still retry their local changes.
        syncedGeneration: draftId === null || hostAcknowledged ? 1 : 0,
        ownerHostId: normalizedNullableId(value.ownerHostId),
        origin: normalizedOrigin(value.origin),
        supersedes: migratedNullableId(normalizedNullableId(value.supersedes)),
        publication: null,
        chatTitle: normalizedTitle(value.chatTitle),
        epicTitle: normalizedTitle(value.epicTitle),
        opening: parsedOpening(value.opening),
        returnedDraftDeliveries: desktopDraftDeliverySchema
          .array()
          .safeParse(value.returnedDraftDeliveries).data,
      }),
    };
  }
  return entries;
}

function parseOpeningSendClaim(value: unknown): OpeningSendClaim | null {
  if (!isRecord(value) || typeof value.draftId !== "string") return null;
  const body = value.tombstone;
  return {
    draftId: value.draftId,
    tombstone:
      isRecord(body) && isJsonContent(body.content, 0)
        ? {
            revision: normalizedNonNegative(body.revision),
            content: body.content,
            selection: isDraftSelection(body.selection) ? body.selection : null,
            browserAnnotations: parseBrowserAnnotationRecords(
              body.browserAnnotations,
            ),
          }
        : null,
  };
}

function parsePersistedComposerDrafts(
  savedDrafts: Record<string, unknown>,
): Partial<Record<string, DraftState>> {
  const entries = parsePersistedComposerDraftEntries(savedDrafts);
  const drafts: Partial<Record<string, DraftState>> = {};
  for (const [rawKey, entry] of Object.entries(entries)) {
    const parsedKey = parsePersistedDraftEntryKey(rawKey);
    if (parsedKey === null || entry === undefined) continue;
    drafts[parsedKey.key] = entry.draft;
  }
  return drafts;
}

function parsedOpening(value: unknown): DraftOpening | null {
  const parsed = draftOpeningSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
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

export function readComposerDraftSnapshot(
  address: ChatDraftAddress | undefined,
): DraftState {
  if (address === undefined) return EMPTY_COMPOSER_DRAFT;
  return ensureDraft(
    useComposerDraftStore.getState().drafts,
    chatDraftKey(address),
  );
}

export function markComposerOpeningSend(
  address: ChatDraftAddress,
  draftId: string | null | undefined,
): void {
  if (typeof draftId !== "string") return;
  const key = chatDraftKey(address);
  const { drafts } = useComposerDraftStore.getState();
  const row = drafts[key];
  if (row?.draftId !== draftId || row.openingSendClaim?.draftId === draftId)
    return;
  useComposerDraftStore.setState({
    drafts: withRowAt(drafts, key, {
      ...row,
      openingSendClaim: { draftId, tombstone: null },
    }),
  });
}

export function finishComposerOpeningSend(
  address: ChatDraftAddress,
  draftId: string | null | undefined,
): void {
  if (typeof draftId !== "string") return;
  const key = chatDraftKey(address);
  const { drafts } = useComposerDraftStore.getState();
  const row = drafts[key];
  if (row?.openingSendClaim?.draftId !== draftId) return;
  const { openingSendClaim: _settled, ...body } = row;
  useComposerDraftStore.setState({ drafts: withRowAt(drafts, key, body) });
}

/** Only an unserved desktop record needs to delay custody work. */
export function pendingComposerDraftRecord(): Promise<void> | undefined {
  return draftHome.kind === "desktop" && !draftRecordKnown(COMPOSER_DRAFTS_KEY)
    ? whenDraftRecordServed(COMPOSER_DRAFTS_KEY)
    : undefined;
}

export function persistComposerDraftDiscard(
  address: ChatDraftAddress,
  before: DraftState,
): boolean {
  if (!desktopLandingSends()) return true;
  if (activeAccountId === null || before.draftId === null) return false;
  return discardDesktopDraftRestore({
    address: {
      kind: "chat-composer",
      key: composerStorageKey(chatDraftKey(address)),
    },
    draftId: before.draftId,
    editId: before.draftEditId ?? null,
    clearRevision: preferenceStorage.editClearRevision(),
    accountId: activeAccountId,
  });
}

/** Undo replaces only the empty slot left by this delete, with a fresh line. */
export function restoreDeletedComposerDraft(
  address: ChatDraftAddress,
  cleared: DraftState,
  deleted: DraftState,
  hostId: string | null,
): DraftState | null {
  const key = writableChatDraftKey(address);
  if (key === null) return null;
  const restored = restoreComposerDraft(
    address,
    () => {
      const { drafts } = useComposerDraftStore.getState();
      if (drafts[key] !== cleared) return false;
      useComposerDraftStore.setState({
        drafts: withRowAt(drafts, key, {
          ...cleared,
          content: deleted.content,
          selection: deleted.selection,
          browserAnnotations: deleted.browserAnnotations,
          draftId: mintSendableComposerDraftId(),
          opening: deleted.opening,
          routeHostId: hostId ?? deleted.routeHostId,
          lastTouchedAt: Date.now(),
          generation: cleared.generation + 1,
          revision: cleared.revision + 1,
          resetEpoch: cleared.resetEpoch + 1,
        }),
      });
      return true;
    },
    null,
  );
  if (restored !== "restored") return null;
  const draft = readComposerDraftSnapshot(address);
  if (draft.draftId !== null) notifyDraftLocalEdit(draft.draftId);
  return draft;
}

/**
 * Local row for a New bot or New thread before any host write. It carries
 * `opening` and no `draftId`, so an empty "+" publishes nothing. The first
 * `setSnapshot` mints the id. A row that already has an opening keeps it.
 * Never grafts an opening onto an existing ordinary draft (`opening === null`
 * with a `draftId`, recorded edits, or annotations).
 */
export function seedOpeningComposerDraft(
  address: ChatDraftAddress,
  opening: DraftOpening,
  hostId: string | null | undefined,
): void {
  const key = writableChatDraftKey(address);
  if (key === null) return;
  const route = hostId ?? boundComposerHostReader(address) ?? null;
  const title = opening.thread === null ? "New bot" : "New thread";
  useComposerDraftStore.setState((state) => {
    const existing = state.drafts[key];
    if (existing !== undefined) {
      if (existing.opening !== null) {
        if (route === null || typeof existing.routeHostId === "string")
          return state;
        return {
          drafts: withRowAt(state.drafts, key, {
            ...existing,
            accountId: activeAccountId,
            routeHostId: route,
          }),
        };
      }
      if (
        existing.draftId !== null ||
        existing.revision > 0 ||
        existing.browserAnnotations.length > 0 ||
        !isEmptyLandingDraftContent(existing.content)
      ) {
        return state;
      }
    }
    const current = existing ?? EMPTY_COMPOSER_DRAFT;
    return {
      drafts: withRowAt(state.drafts, key, {
        ...current,
        accountId: activeAccountId,
        routeHostId: route ?? current.routeHostId ?? null,
        opening,
        chatTitle: current.chatTitle ?? title,
      }),
    };
  });
}

export function noteComposerDraftRouteHost(
  address: ChatDraftAddress,
  hostId: string,
): void {
  const key = writableChatDraftKey(address);
  if (key === null) return;
  const { drafts } = useComposerDraftStore.getState();
  const current = drafts[key];
  if (
    current === undefined ||
    current.origin === "replica" ||
    current.routeHostId === hostId
  ) {
    return;
  }
  useComposerDraftStore.setState({
    drafts: withRowAt(drafts, key, {
      ...current,
      accountId: activeAccountId,
      routeHostId: hostId,
    }),
  });
  if (
    current.generation > current.syncedGeneration &&
    current.draftId !== null
  ) {
    notifyDraftLocalEdit(current.draftId);
  }
}

export function recordPendingSubmittedDraftDelete(
  draftId: string,
  hostId: string,
): void {
  useComposerDraftStore.setState((state) => {
    if (state.pendingSubmittedDraftDeletes[draftId] !== undefined) {
      return state;
    }
    return {
      pendingSubmittedDraftDeletes: {
        ...state.pendingSubmittedDraftDeletes,
        [draftId]: { hostId, retract: false },
      },
    };
  });
}

/** Close of an empty, never-published New bot or New thread leaves no row. */
export function dropEmptyOpeningSeed(address: ChatDraftAddress): void {
  const key = writableChatDraftKey(address);
  if (key === null) return;
  useComposerDraftStore.setState((state) => {
    const current = state.drafts[key];
    if (
      current === undefined ||
      current.opening === null ||
      current.draftId !== null ||
      !isEmptyLandingDraftContent(current.content)
    ) {
      return state;
    }
    const { [key]: _dropped, ...rest } = state.drafts;
    return { drafts: rest };
  });
}

/**
 * After the first Send, this row is the new chat's own draft. Later text the
 * row gets is an ordinary draft, so it must not carry the opening.
 */
export function retireOpeningComposerDraft(address: ChatDraftAddress): void {
  const key = writableChatDraftKey(address);
  if (key === null) return;
  useComposerDraftStore.setState((state) => {
    const current = state.drafts[key];
    if (current === undefined || current.opening === null) return state;
    return {
      drafts: { ...state.drafts, [key]: { ...current, opening: null } },
    };
  });
}

function transferReceiptKey(claim: ChatDraftRestoreClaim): string {
  return JSON.stringify([
    claim.accountId,
    claim.hostId,
    claim.epicId,
    claim.chatId,
    claim.id,
  ]);
}

export function readComposerTransferReceipt(
  claim: ChatDraftRestoreClaim,
): "claimed" | "unclaimed" | "unavailable" {
  if (desktopLandingSends()) return readDesktopDraftRestoreClaim(claim);
  if (draftHome.kind === "desktop") return "unavailable";
  const { name, storage } = useComposerDraftStore.persist.getOptions();
  const stored = name === undefined ? null : storage?.getItem(name);
  if (stored === undefined || stored === null || "then" in stored)
    return "unclaimed";
  const state = stored.state;
  const receipts: unknown = isRecord(state)
    ? state.localTransferReceipts
    : null;
  return isRecord(receipts) && receipts[transferReceiptKey(claim)]
    ? "claimed"
    : "unclaimed";
}

export function acknowledgeComposerTransfer(
  claim: ChatDraftRestoreClaim,
): boolean {
  if (desktopLandingSends()) return acknowledgeDesktopComposerTransfer(claim);
  const key = transferReceiptKey(claim);
  const result = sendLocalEdit(COMPOSER_DRAFTS_KEY, {
    version: CURRENT_PERSIST_VERSION,
    fields: [{ kind: "delete", path: ["localTransferReceipts", key] }],
  });
  if (result.outcome === "refused") return false;
  projectRoutedStore(COMPOSER_DRAFTS_KEY, () => {
    useComposerDraftStore.setState((state) => {
      const { [key]: _finished, ...localTransferReceipts } =
        state.localTransferReceipts;
      return { localTransferReceipts };
    });
  });
  return readComposerTransferReceipt(claim) === "unclaimed";
}

/**
 * The custody record cannot forget an installed transfer while main still
 * has the original source. A no-op edit waits for prior writes of this record.
 */
export async function confirmComposerTransferCleanup(
  address: ChatDraftAddress,
  opening: DraftOpening,
  sourceDraftId: string | null,
  claimedDraftId: string | null | undefined,
): Promise<boolean> {
  const retainedSourceId = readComposerDraftSnapshot(address).draftId;
  const guards = { opening, sourceDraftId, claimedDraftId, retainedSourceId };
  if (draftHome.kind !== "desktop") {
    const row = readStoredComposerDraft(address);
    return row === null || sourceCleanupWasSaved(row, guards);
  }
  const key = composerStorageKey(chatDraftKey(address));
  const saved = await saveDurableDeviceEdit(
    COMPOSER_DRAFTS_KEY,
    { version: CURRENT_PERSIST_VERSION, fields: [] },
    preferenceStorage.editClearRevision(),
  );
  if (saved === null) return false;
  const value = saved.value;
  if (value === null) return true;
  if (!isRecord(value)) return false;
  const state = value.state;
  if (!hasDraftMap(state)) return true;
  const stored = state.drafts[key];
  if (stored === undefined) return true;
  const row = parseMirroredDraftRow(stored);
  if (row === null) return false;
  return sourceCleanupWasSaved(
    {
      draftId: row.draftId,
      opening: parsedOpening(row.opening),
      openingSendClaim:
        parseOpeningSendClaim(row.openingSendClaim) ?? undefined,
    },
    guards,
  );
}

function sourceCleanupWasSaved(
  row: {
    readonly draftId: unknown;
    readonly opening: DraftOpening | null;
    readonly openingSendClaim?: DraftState["openingSendClaim"];
  },
  {
    opening,
    sourceDraftId,
    claimedDraftId,
    retainedSourceId,
  }: {
    readonly opening: DraftOpening;
    readonly sourceDraftId: string | null;
    readonly claimedDraftId: string | null | undefined;
    readonly retainedSourceId: string | null;
  },
): boolean {
  return (
    (row.opening?.messageId !== opening.messageId ||
      row.opening.clientActionId !== opening.clientActionId) &&
    (typeof claimedDraftId !== "string" ||
      row.openingSendClaim?.draftId !== claimedDraftId) &&
    (retainedSourceId !== null ||
      sourceDraftId === null ||
      row.draftId !== sourceDraftId)
  );
}

/** Leave an occupied destination alone. Persist the claim with the edit so
 * consuming the edit does not let an interrupted transfer put it back. */
export function retainTransferredOpening(
  claim: ChatDraftRestoreClaim,
  content: JsonContent,
  annotations: readonly BrowserAnnotationRecord[],
): boolean {
  if (activeAccountId !== claim.accountId) return false;
  return retainOpeningAt(claim, content, annotations, claim);
}

export function retainUnsentOpening(
  address: ChatDraftAddress,
  content: JsonContent,
  annotations: readonly BrowserAnnotationRecord[],
): boolean {
  return retainOpeningAt(address, content, annotations, null);
}

function retainOpeningAt(
  address: ChatDraftAddress,
  content: JsonContent,
  annotations: readonly BrowserAnnotationRecord[],
  claim: ChatDraftRestoreClaim | null,
): boolean {
  const key = writableChatDraftKey(address);
  if (key === null) return false;
  const receipt =
    claim !== null && !desktopLandingSends() ? transferReceiptKey(claim) : null;
  const result = restoreComposerDraft(
    address,
    () => {
      const prior = readComposerDraftSnapshot(address);
      if (occupiedComposerRow(prior)) return false;
      if (
        receipt !== null &&
        occupiedComposerRow(readStoredComposerDraft(address))
      )
        return false;
      const draftId = touchLocalComposerDraft(key, {
        content,
        selection: null,
        bumpRevision: true,
        bumpResetEpoch: true,
        recovered: { annotations, receipt },
      });
      notifyDraftLocalEdit(draftId);
      return true;
    },
    claim,
  );
  return result === "restored" || (claim !== null && result !== "refused");
}

function occupiedComposerRow(row: DraftState | null): boolean {
  return (
    row !== null &&
    (row.draftId !== null ||
      row.browserAnnotations.length > 0 ||
      !isEmptyLandingDraftContent(row.content))
  );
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

export interface ComposerRecoveryBody {
  readonly content: JsonContent;
  readonly annotations: DraftState["browserAnnotations"];
  readonly opening: DraftState["opening"];
  readonly claim: DraftState["openingSendClaim"];
}

/** The parts of a source a transfer chose to move. Local images and notes
 * are included so a later edit cannot be cleared under an equal revision. */
export function composerRecoveryBody(source: DraftState): ComposerRecoveryBody {
  return {
    content: source.content,
    annotations: source.browserAnnotations,
    opening: source.opening,
    claim: source.openingSendClaim?.tombstone
      ? source.openingSendClaim
      : undefined,
  };
}

function readAuthoritativeComposerSource(
  address: ChatDraftAddress,
): DraftState | null | undefined {
  if (!desktopLandingSends()) return readStoredComposerDraft(address);
  if (activeAccountId === null) return undefined;
  const key = composerStorageKey(chatDraftKey(address));
  const raw = readDesktopComposerRecoverySource(
    key,
    activeAccountId,
    preferenceStorage.editClearRevision(),
  );
  if (raw === null || raw === undefined) return raw;
  return parsePersistedComposerDraftEntries({
    [key]: parseMirroredDraftRow(raw),
  })[key]?.draft;
}

export function pendingComposerRecoveryWrite(): Promise<void> | undefined {
  return desktopLandingSends()
    ? pendingDesktopPreferenceWrites(COMPOSER_DRAFTS_KEY)
    : undefined;
}

function matchesComposerRecoveryProjection(
  source: DraftState,
  stored: DraftState | null,
): boolean {
  return stored === null
    ? source.draftId === null &&
        source.openingSendClaim === undefined &&
        !occupiedComposerRow(source)
    : stored.draftId === source.draftId &&
        stored.revision === source.revision &&
        stored.draftEditId === source.draftEditId &&
        jsonValuesEqual(
          composerRecoveryBody(persistedDraftRow(source)),
          composerRecoveryBody(stored),
        );
}

export function composerRecoveryProjectionIsCurrent(
  address: ChatDraftAddress,
): boolean {
  const stored = readAuthoritativeComposerSource(address);
  return (
    stored !== undefined &&
    matchesComposerRecoveryProjection(
      readComposerDraftSnapshot(address),
      stored,
    )
  );
}

/** Compare the durable projection rather than dropping in-flight image bytes
 * or window-local canvas notes when the saved copy is our own row. */
export function refreshComposerRecoverySource(
  address: ChatDraftAddress,
): DraftState | null {
  const stored = readAuthoritativeComposerSource(address);
  if (stored === undefined) return null;
  const source = readComposerDraftSnapshot(address);
  if (matchesComposerRecoveryProjection(source, stored)) return source;
  if (
    desktopLandingSends() &&
    desktopPreferenceWritePending(COMPOSER_DRAFTS_KEY)
  )
    return null;
  const key = chatDraftKey(address);
  const sourceClaim = source.openingSendClaim;
  const sourceTombstone = sourceClaim?.tombstone ?? null;
  const row =
    stored === null
      ? undefined
      : {
          ...stored,
          openingSendClaim: withTombstoneCanvas(
            stored.openingSendClaim,
            sourceClaim !== undefined && sourceTombstone !== null
              ? {
                  draftId: sourceClaim.draftId,
                  revision: sourceTombstone.revision,
                  annotations: sourceTombstone.browserAnnotations.filter(
                    (record) => record.source.kind === "canvas",
                  ),
                }
              : null,
          ),
          browserAnnotations:
            source.draftId === stored.draftId
              ? mergeBrowserAnnotationRecords(
                  stored.browserAnnotations,
                  source.browserAnnotations.filter(
                    (record) => record.source.kind === "canvas",
                  ),
                )
              : stored.browserAnnotations,
          resetEpoch: Math.max(stored.resetEpoch, source.resetEpoch + 1),
        };
  projectDraftRow(key, row);
  return readComposerDraftSnapshot(address);
}

function readStoredComposerDraft(address: ChatDraftAddress): DraftState | null {
  const { name, storage } = useComposerDraftStore.persist.getOptions();
  if (name === undefined || storage === undefined) return null;
  const stored = storage.getItem(name);
  if (stored === null || "then" in stored) return null;
  const persisted: unknown = stored.state;
  if (!hasDraftMap(persisted)) return null;
  const key = chatDraftKey(address);
  const candidates: Record<string, unknown> = {};
  if (persisted.drafts[key] !== undefined) {
    candidates[key] = persisted.drafts[key];
  }
  if (activeAccountId !== null) {
    const parked = scopedComposerDraftKey(activeAccountId, key);
    if (persisted.drafts[parked] !== undefined) {
      candidates[parked] = persisted.drafts[parked];
    }
  }
  const entries = parsePersistedComposerDraftEntries(
    draftHome.kind === "desktop" ? deserializedEntries(candidates) : candidates,
  );
  for (const draft of Object.values(entries)) {
    if (draft?.accountId === activeAccountId) {
      return draft.draft;
    }
  }
  const legacy = entries[key];
  return legacy?.accountId === null ? legacy.draft : null;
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

function touchLocalComposerDraft(
  key: string,
  patch: {
    readonly content: JsonContent;
    readonly selection: DraftSelection | null;
    readonly bumpRevision: boolean;
    readonly bumpResetEpoch: boolean;
    readonly recovered?: {
      readonly annotations: readonly BrowserAnnotationRecord[];
      readonly receipt: string | null;
    };
  },
): string {
  let draftId = "";
  const address = chatDraftAddressFromKey(key);
  const boundHost = address === null ? null : boundComposerHostReader(address);
  useComposerDraftStore.setState((state) => {
    const current = ensureDraft(state.drafts, key);
    draftId = current.draftId ?? mintSendableComposerDraftId();
    const receipt = patch.recovered?.receipt;
    return {
      ...(typeof receipt === "string"
        ? {
            localTransferReceipts: {
              ...state.localTransferReceipts,
              [receipt]: true as const,
            },
          }
        : {}),
      drafts: withRowAt(state.drafts, key, {
        ...current,
        accountId: activeAccountId,
        routeHostId: boundHost ?? current.routeHostId ?? null,
        content: patch.content,
        browserAnnotations:
          patch.recovered?.annotations ?? current.browserAnnotations,
        selection: patch.selection,
        draftId,
        lastTouchedAt: Date.now(),
        generation: current.generation + 1,
        revision: patch.bumpRevision ? current.revision + 1 : current.revision,
        resetEpoch: patch.bumpResetEpoch
          ? current.resetEpoch + 1
          : current.resetEpoch,
      }),
    };
  });
  return draftId;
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
  return (
    useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId] ??
    null
  );
}

/** Every entry still pending a request through `hostId`, with its kind. */
export function pendingSubmittedDraftDeletesForHost(
  hostId: string,
): readonly PendingHostDelete[] {
  return Object.entries(
    useComposerDraftStore.getState().pendingSubmittedDraftDeletes,
  ).flatMap(([draftId, pending]) =>
    pending?.hostId === hostId ? [{ draftId, retract: pending.retract }] : [],
  );
}

/** One host acknowledgement of a composer draft, as `rememberSynced` takes it. */
interface ComposerDraftSync {
  readonly draftId: string;
  readonly hostRevision: number;
  readonly collectedGeneration: number;
  readonly ownerHostId: string | null;
}

export function composerDraftRememberSynced(
  draftId: string,
  hostRevision: number,
  collectedGeneration: number,
  ownerHostId: string | null,
): void {
  composerDraftsRememberSynced(
    [{ draftId, hostRevision, collectedGeneration, ownerHostId }],
    new Map(),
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
  if (drafts !== before) useComposerDraftStore.setState({ drafts });
}

function draftsWithSync(
  drafts: Partial<Record<string, DraftState>>,
  {
    draftId,
    hostRevision,
    collectedGeneration,
    ownerHostId,
  }: ComposerDraftSync,
  installedAt: string | undefined,
): Partial<Record<string, DraftState>> {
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
  const clearDirty = collectedGeneration >= current.generation;
  // The lookup above matched on `draftId`, so this row is the same draft
  // line the ACK names; clamping is safe within it and only within it. A
  // different owner is a different numbering and replaces rather than
  // clamps, exactly as landing does, and a null on either side is
  // "not known to be different" - which clamps, the safe half.
  const sameLine =
    ownerHostId === null ||
    current.ownerHostId === null ||
    current.ownerHostId === ownerHostId;
  const acknowledgedOwner = hostRevision > 0 ? ownerHostId : null;
  return withRowAt(drafts, found, {
    ...current,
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
    // Record whose revision it is: this is the ONLY thing that ever
    // sets an owner on a draft that was published but never sent a
    // host document, and the fence is keyed on owner equality.
    ownerHostId: acknowledgedOwner ?? current.ownerHostId,
    routeHostId: acknowledgedOwner ?? current.routeHostId,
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
 * Applies chat-composer documents in one store write, each as
 * `applyComposerHostDocument` would in turn, and returns for each the key of
 * the row that took it, or `null`: a drafts listing installs every listed
 * row, and each write saves the whole store.
 */
export function applyComposerHostDocuments(
  documents: ReadonlyArray<DraftDocument>,
): ReadonlyArray<string | null> {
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
    const next = draftsWithHostDocument(drafts, document);
    if (next === null) return null;
    drafts = next.drafts;
    return next.key;
  });
  if (drafts !== before) useComposerDraftStore.setState({ drafts });
  return takenBy;
}

/**
 * `drafts` with `document` applied and the key of the row that took it, or
 * `null` when its row does not take it.
 */
function draftsWithHostDocument(
  drafts: Partial<Record<string, DraftState>>,
  document: Extract<DraftDocument, { kind: "chat-composer" }>,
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
    current.draftId !== document.draftId &&
    document.supersedes !== current.draftId
  ) {
    return null;
  }
  // An id fenced by a submit is on its way to a tombstone; its late echo
  // must not put the sent content back into the cleared composer.
  if (composerSubmittedDraftDeleteIsPending(document.draftId)) return null;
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
    document.revision > 0 &&
    current.hostRevision > document.revision
  ) {
    return null;
  }
  const mergedOpening =
    current.draftId === document.draftId
      ? (current.opening ?? document.opening)
      : document.opening;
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
        accountId: activeAccountId,
        draftId: document.draftId,
        hostRevision: document.revision,
        ownerHostId: document.ownerHostId,
        origin: document.origin,
        publication: document.publication,
        lastTouchedAt: composerHostTouchedAt(current, document.lastTouchedAt),
        opening: mergedOpening,
      }),
    };
  }
  return {
    key,
    drafts: withRowAt(drafts, key, {
      ...current,
      accountId: activeAccountId,
      content: document.portable.content,
      selection: document.portable.selection,
      draftId: document.draftId,
      hostRevision: document.revision,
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
      opening: mergedOpening,
    }),
  };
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
  const openingSendClaim =
    current.openingSendClaim?.draftId === draftId
      ? {
          openingSendClaim: {
            draftId,
            tombstone: {
              revision: current.revision,
              content: current.content,
              selection: current.selection,
              browserAnnotations: current.browserAnnotations,
            },
          },
        }
      : {};
  useComposerDraftStore.setState({
    drafts: withRowAt(drafts, key, {
      ...current,
      ...openingSendClaim,
      content: EMPTY_COMPOSER_CONTENT,
      selection: EMPTY_COMPOSER_SELECTION,
      ...(current.openingSendClaim?.draftId === draftId
        ? { browserAnnotations: [] }
        : {}),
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
      routeHostId: null,
      origin: null,
      supersedes: null,
      publication: null,
      opening: null,
    }),
  });
  releaseDeletedDraftSlot(
    { kind: "chat-composer", key: composerStorageKey(key) },
    draftId,
  );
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
 * id's. `clearDraft` bumps it on submit and `fenceAndDetachSubmittedDraft`
 * preserves it, so a fresh id minted after a send starts at `revision > 0` and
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
  rawRow: DraftState,
): Partial<Record<string, DraftState>> {
  const row = compactOptionalDraftFields(rawRow);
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

function switchComposerDraftAccount(nextAccountId: string | null): void {
  const previousAccountId = activeAccountId;
  if (nextAccountId === previousAccountId) return;
  const current = useComposerDraftStore.getState();
  if (previousAccountId !== null) {
    const outgoingDrafts: Partial<Record<string, DraftState>> = {};
    for (const [key, draft] of Object.entries(current.drafts)) {
      if (draft !== undefined) {
        outgoingDrafts[key] = withDraftAccount(draft, previousAccountId);
      }
    }
    inactiveDraftsByAccount.set(previousAccountId, outgoingDrafts);
    inactivePendingDeletesByAccount.set(
      previousAccountId,
      current.pendingSubmittedDraftDeletes,
    );
  }
  let incomingDrafts: ComposerDraftStore["drafts"] = {};
  let incomingDeletes: ComposerDraftStore["pendingSubmittedDraftDeletes"] = {};
  if (nextAccountId !== null) {
    incomingDrafts = { ...inactiveDraftsByAccount.get(nextAccountId) };
    inactiveDraftsByAccount.delete(nextAccountId);
    // Initial sign-in (`null -> accountId`) adopts unattributed legacy rows once.
    if (previousAccountId === null) {
      for (const [key, draft] of Object.entries(current.drafts)) {
        if (
          draft !== undefined &&
          (draft.accountId ?? null) === null &&
          incomingDrafts[key] === undefined
        ) {
          incomingDrafts[key] = withDraftAccount(draft, nextAccountId);
        }
      }
    }
    incomingDeletes = {
      ...(previousAccountId === null
        ? current.pendingSubmittedDraftDeletes
        : {}),
      ...inactivePendingDeletesByAccount.get(nextAccountId),
    };
    inactivePendingDeletesByAccount.delete(nextAccountId);
  }
  activeAccountId = nextAccountId;
  useComposerDraftStore.setState({
    drafts: incomingDrafts,
    pendingSubmittedDraftDeletes: incomingDeletes,
  });
}

useAuthStore.subscribe((state) => {
  switchComposerDraftAccount(composerAccountIdOf(state));
});

subscribeDraftsClear(() => {
  readRows.clear();
  inactiveDraftsByAccount.clear();
  inactivePendingDeletesByAccount.clear();
});

registerExtraImageRootSource({
  hashes: () => {
    const hashes = new Set<string>();
    for (const bucket of [
      useComposerDraftStore.getState().drafts,
      ...inactiveDraftsByAccount.values(),
    ]) {
      for (const hash of collectDraftAnnotationImageHashes(bucket)) {
        hashes.add(hash);
      }
      for (const draft of Object.values(bucket)) {
        if (draft === undefined) continue;
        for (const atom of collectImageAtoms(draft.content)) {
          if (atom.hash !== null) hashes.add(atom.hash);
        }
        const tombstone = draft.openingSendClaim?.tombstone;
        if (!tombstone) continue;
        for (const atom of collectImageAtoms(tombstone.content)) {
          if (atom.hash !== null) hashes.add(atom.hash);
        }
        for (const hash of collectDraftAnnotationImageHashes({ tombstone }))
          hashes.add(hash);
      }
    }
    return [...hashes];
  },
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
