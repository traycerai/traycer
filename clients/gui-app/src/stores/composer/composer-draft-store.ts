import { authoredDraftEditId } from "@traycer-clients/shared/draft-take-operations";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { CURRENT_PERSIST_VERSION } from "@/lib/persist/persist-options";
import {
  authoredDesktopDraft,
  desktopDraftTakeSource,
  releaseDeletedDraftSlot,
  staleOwnDraftProjection,
} from "@/lib/persist/draft-take-source";
import {
  desktopDraftDeliverySchema,
  parseMirroredDraftRow,
  serializeUnstampedMirroredDraft,
} from "@traycer-clients/shared/landing-send-operations";
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import {
  persistRouted,
  projectRoutedStore,
  routedRecordStorage,
} from "@/lib/persist/routed-persist";
import {
  desktopLandingDraftAdmission,
  desktopAllowedDraftIds,
  type DesktopDraftDelivery,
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
import { currentDraftBlobOwnerId } from "@/lib/drafts/draft-blob-transport";
import type { PendingHostDelete } from "@/lib/drafts/draft-mirror-session";
import type { DraftDocument, DraftPublication } from "@traycer/protocol/host";
import { isJsonContent } from "@/lib/editor/prosemirror-json";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import {
  persistedComposerDraftId,
  migratedLegacyComposerDraftId,
  mintDraftId,
  mintSendableComposerDraftId,
} from "@/lib/drafts/draft-ids";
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
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { registerExtraImageRootSource } from "@/lib/composer/landing-image-budget";
import { containsPendingInlineImageNode } from "@/lib/composer/image-atoms";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import { DraftIdIndex } from "@/lib/drafts/draft-id-index";
import { stripBase64ImageNodesWithSelection } from "@/lib/composer/strip-base64-image-nodes";
import {
  type CanvasAnnotationsByDraft,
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

const hostClearSource = Symbol("hostClearSource");
const projectedClear = Symbol("projectedClear");

export interface DraftState {
  readonly [projectedClear]?:
    | { readonly token: symbol; readonly removed: string | null }
    | undefined;
  readonly [hostClearSource]?: {
    readonly draftId: string;
    readonly revision: number;
  };
  readonly [COMPOSER_HOST_REFRESH_EPOCH]?: number | undefined;
  readonly draftEditId?: string | undefined;
  readonly returnedDraftDeliveries?:
    | readonly DesktopDraftDelivery[]
    | undefined;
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
}

export interface PendingSubmittedDraftDelete {
  /** A desktop carry belongs to the account that submitted it. */
  readonly accountId?: string;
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
      moves: moves.map(({ from, to, fence }) => ({
        from,
        to,
        fence: { ...fence },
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
 * On the desktop, each saved row the last read decoded, by key, with the
 * draft it was read as. Reading a row depends on nothing but its saved
 * string and its key, so a row still saved as the same string, which this
 * window still holds as that draft, is the draft a new read would give.
 */
let readRows = new Map<string, ReadRow>();

// A mounted editor needs a reset even when the shared row disappears.
// Keep the empty snapshot in this window only, until the next local edit.
const projectedClears = new WeakMap<DraftState, DraftState>();

/** Keeps `readRows` to the rows of the record just read. */
function rememberReadRows(
  persistedState: unknown,
  held: Partial<Record<string, DraftState>>,
  decoded: Partial<Record<string, DraftState>>,
): void {
  if (draftHome.kind !== "desktop" || !hasDraftMap(persistedState)) return;
  const next = new Map<string, ReadRow>();
  for (const [key, raw] of Object.entries(persistedState.drafts)) {
    const draft = decoded[key];
    const read = readRows.get(key);
    if (draft !== undefined) next.set(key, { raw, draft });
    else if (read !== undefined && held[key] === read.draft)
      next.set(key, read);
  }
  readRows = next;
}

// Mark only this write. A later content edit may spread the same row.
function metadataUpdate(draft: DraftState): DraftState {
  if (draftHome.kind === "desktop" && draft.draftId !== null)
    savedRows.set(
      draft,
      JSON.stringify({
        ...persistedDraftRow(draft),
        composerMetadataOnly: true,
      }),
    );
  return draft;
}

// A host refresh is based on the clean document this window last saw.
// Another window can change that document without changing its typing stamp.
function hostRefresh(current: DraftState, next: DraftState): DraftState {
  if (draftHome.kind === "desktop" && current.draftId === next.draftId)
    savedRows.set(
      next,
      JSON.stringify({
        ...persistedDraftRow(next),
        composerMetadataOnly: true,
        hostRefreshBefore: persistedDraftRow(current).content,
      }),
    );
  return next;
}

function noteUpdate(
  current: DraftState,
  browserAnnotations: DraftState["browserAnnotations"],
  removed: string | null,
): DraftState {
  const clear = current[projectedClear];
  const next: DraftState = {
    ...current,
    ...(clear === undefined || removed === null
      ? {}
      : {
          [projectedClear]: { token: clear.token, removed },
        }),
    browserAnnotations,
    revision: current.revision + 1,
  };
  if (draftHome.kind === "desktop" && current.draftId !== null) {
    const before = new Set(
      current.browserAnnotations.map((note) => note.annotationId),
    );
    const row = persistedDraftRow(next);
    savedRows.set(
      next,
      JSON.stringify({
        ...row,
        composerNoteChange: {
          added: row.browserAnnotations.filter(
            (note) => !before.has(note.annotationId),
          ),
          removed,
        },
      }),
    );
  }
  return next;
}

/** `draft` as the record keeps it: a string on the desktop, a row elsewhere. */
function savedRow(draft: DraftState): DraftState | string {
  const saved = savedRows.get(draft);
  if (saved !== undefined) return saved;
  const row = persistedDraftRow(draft);
  // A note entered before main answers is a sidecar change only.
  // The optimistic empty text must never replace the actual source.
  if (
    draftHome.kind === "desktop" &&
    draft[projectedClear] !== undefined &&
    draft.draftId === null
  ) {
    const serialized = JSON.stringify({
      ...row,
      afterProjectedClear: { removed: draft[projectedClear].removed },
    });
    savedRows.set(draft, serialized);
    return serialized;
  }
  // An annotation added after a host clear is an edit of the empty row.
  const cleared = draft[hostClearSource];
  const next =
    draftHome.kind === "desktop"
      ? JSON.stringify(
          cleared !== undefined && draft.draftId === null
            ? {
                ...row,
                hostClearSource:
                  draft.revision === cleared.revision ? cleared.draftId : null,
              }
            : row,
        )
      : row;
  savedRows.set(draft, next);
  return next;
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
        // A projected clear has no shared row. The editor's caret report
        // must not become an independent write over a refused detach.
        if (current === undefined || projectedClears.has(current)) return;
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
            [key]: metadataUpdate({ ...current, selection, ...touched }),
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
              [key]: noteUpdate(current, next, null),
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
              [key]: noteUpdate(current, next, annotationId),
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
              [key]: noteUpdate(current, next, null),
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
              [key]: {
                ...current,
                draftId,
                draftEditId: undefined,
                hostRevision: 0,
                ownerHostId: null,
                origin: null,
                supersedes: previousId,
                publication: null,
                generation: current.generation + 1,
              },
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
              [key]: {
                ...current,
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
              },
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
        const receipt = pending[draftId];
        if (receipt === undefined || !canSettleReceipt(receipt)) return;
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
          if (current === undefined || projectedClears.has(current))
            return state;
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
              [key]: metadataUpdate({
                ...current,
                chatTitle: nextChatTitle,
                epicTitle: nextEpicTitle,
              }),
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
          ? routedRecordStorage<PersistedComposerDrafts>()
          : createJSONStorage<PersistedComposerDrafts>(() =>
              composerDraftStorage(window.localStorage),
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
        if (draftHome.kind === "local") {
          persistWindowCanvasAnnotations(state.drafts);
        } else if (draftHome.windowId !== null) {
          canvasByWindow = windowCanvasAnnotationsProjection(
            state.drafts,
            draftHome.windowId,
          );
        }
        const drafts: Record<string, DraftState | string> = {};
        for (const [key, draft] of Object.entries(state.drafts)) {
          if (draft !== undefined && !projectedClears.has(draft))
            drafts[key] = savedRow(draft);
        }
        return {
          ...(canvasByWindow === undefined ? {} : { canvasByWindow }),
          pendingSubmittedDraftDeletes: state.pendingSubmittedDraftDeletes,
          drafts,
        };
      },
      // Synchronous localStorage hydration can finish during `create(...)`,
      // before an `onFinishHydration` subscriber can be registered. Normalize
      // at the merge boundary so legacy revisions are safe on initial import.
      merge: (persistedState, currentState) => {
        const windowAnnotations = savedWindowAnnotations(persistedState);
        if (
          !hasDraftMap(persistedState) &&
          Object.keys(windowAnnotations).length === 0
        )
          return currentState;
        // A row this window holds is kept before anything is decoded, so a
        // read decodes only the rows that are not this window's own.
        const held = rowsServedAsHeld(persistedState, currentState.drafts);
        const decoded = parsePersistedComposerDrafts(
          savedDraftRows(persistedState, held),
        );
        advanceReplacementEpochs(decoded, currentState.drafts);
        rememberReadRows(persistedState, held, decoded);
        // In the record's order, as a read that decoded every row gave them:
        // a lookup by draft id takes the first row that matches.
        const drafts: Partial<Record<string, DraftState>> = {};
        for (const key of hasDraftMap(persistedState)
          ? Object.keys(persistedState.drafts)
          : []) {
          const draft = held[key] ?? decoded[key];
          if (draft !== undefined) drafts[key] = draft;
        }
        preserveProjectedClears(drafts, currentState.drafts);
        for (const [key, annotations] of Object.entries(windowAnnotations)) {
          if (annotations === undefined || annotations.length === 0) continue;
          if (held[key] !== undefined) continue;
          if (chatDraftAddressFromKey(key) === null) continue;
          const draft = drafts[key] ?? EMPTY_COMPOSER_DRAFT;
          const withCanvas = {
            ...draft,
            browserAnnotations: [...draft.browserAnnotations, ...annotations],
          };
          if (projectedClears.has(draft))
            projectedClears.set(withCanvas, draft);
          drafts[key] = withCanvas;
        }
        Object.assign(
          drafts,
          rowsPreservedOverStaleOwnProjection(drafts, currentState.drafts),
        );
        const { pendingSubmittedDraftDeletes, movedFences } =
          savedFences(persistedState);
        sendFenceMoves(movedFences);
        return { ...currentState, drafts, pendingSubmittedDraftDeletes };
      },
    },
  ),
);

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

// Local only. Suppress host echoes while main decides, without making the
// id eligible for remote deletion or blocking the sibling's own mirror.
const detachingComposerIds = new Set<string>();

function acceptedDetachId(
  record: unknown,
  inputId: string,
  pendingEditId: string | null,
): string | null {
  if (!isRecord(record) || !isRecord(record.state)) return null;
  const receipts = record.state.pendingSubmittedDraftDeletes;
  if (!isRecord(receipts)) return null;
  if (pendingEditId !== null) {
    for (const [id, receipt] of Object.entries(receipts)) {
      if (isRecord(receipt) && receipt.pendingEditId === pendingEditId)
        return id;
    }
  }
  return isRecord(receipts[inputId]) ? inputId : null;
}

// On refusal main keeps the shared record unchanged, so there may be no
// projection to undo the optimistic clear. Restore only that clear, leaving
// subsequent local typing and other chats alone.
function restoreDeclinedSource(
  key: string,
  cleared: DraftState,
  persisted: unknown,
): string | null {
  if (!hasDraftMap(persisted)) return null;
  const row = parsePersistedComposerDrafts(
    deserializedEntries({ [key]: persisted.drafts[key] }),
  )[key];
  if (row === undefined) return null;
  const canvas = savedWindowAnnotations(persisted)[key] ?? [];
  let restoredId: string | null = null;
  projectRoutedStore(COMPOSER_DRAFTS_KEY, () => {
    useComposerDraftStore.setState((state) => {
      const current = state.drafts[key];
      if (
        current === undefined ||
        current.draftId !== null ||
        cleared[projectedClear] === undefined ||
        current[projectedClear]?.token !== cleared[projectedClear].token
      )
        return state;
      restoredId = row.draftId;
      return {
        drafts: withRowAt(state.drafts, key, {
          ...row,
          browserAnnotations: mergeBrowserAnnotationRecords(
            [...row.browserAnnotations, ...canvas],
            current.browserAnnotations,
          ),
          resetEpoch: Math.max(row.resetEpoch, current.resetEpoch + 1),
        }),
      };
    });
  });
  return restoredId;
}

/** A clone can open immediately. Only main can authorize removal of the
 * original, since the editor may still be waiting for a sibling's change. */
export function detachDesktopComposerDraft(
  address: ChatDraftAddress,
  draftId: string | null,
  hostId: string | null,
  destination: ChatDraftAddress | null,
): Promise<string | null> | null {
  if (
    draftHome.kind !== "desktop" ||
    preferenceStorage.servesFromLocalStorage(COMPOSER_DRAFTS_KEY)
  )
    return null;
  const accountId = currentDraftBlobOwnerId();
  if (accountId === null) return Promise.resolve(null);
  const ancestor = readComposerDraftSnapshot(address).supersedes;
  const source = composerDraftTakeSource(address);
  const pending = source?.pendingEdit;
  const resolvedId = source?.draftId ?? draftId;
  const revision = preferenceStorage.editClearRevision();
  const operation = {
    kind: "composer-detach" as const,
    destination:
      destination === null
        ? null
        : {
            key: chatDraftKey(destination),
            draftId: readComposerDraftSnapshot(destination).draftId,
          },
    accountId,
    key: chatDraftKey(address),
    observed: JSON.stringify({
      ...persistedDraftRow(readComposerDraftSnapshot(address)),
      draftId: resolvedId,
      draftEditId: source?.observedEditId,
    }),
    pendingEditId: pending === undefined ? null : authoredDraftEditId(pending),
    hostId,
    windowId: draftHome.windowId,
  };
  if (resolvedId !== null) detachingComposerIds.add(resolvedId);
  detachComposerDraftAfterDispatch(address);
  const cleared = readComposerDraftSnapshot(address);
  let restoredId: string | null = null;
  return preferenceStorage
    .sendEdit(
      COMPOSER_DRAFTS_KEY,
      {
        version: CURRENT_PERSIST_VERSION,
        fields: [],
        operation,
      },
      revision,
    )
    .then(({ outcome, detachRecord }) => {
      if (preferenceStorage.editClearRevision() !== revision) return null;
      const record = detachRecord?.value;
      if (!isRecord(record)) return null;
      if (outcome !== "applied") {
        restoredId = restoreDeclinedSource(
          operation.key,
          cleared,
          record.state,
        );
        return null;
      }
      if (resolvedId === null || hostId === null) return null;
      const acceptedId = acceptedDetachId(
        record,
        resolvedId,
        operation.pendingEditId,
      );
      if (acceptedId === null) return null;
      const { pendingSubmittedDraftDeletes: receipts } = savedFences(
        record.state,
      );
      const primary = receipts[acceptedId];
      if (primary?.accountId !== accountId || primary.hostId !== hostId)
        return null;
      const accepted: Record<string, PendingSubmittedDraftDelete> = {
        [acceptedId]: primary,
      };
      if (ancestor !== null) {
        const retract = receipts[ancestor];
        if (retract?.accountId === accountId && retract.retract)
          accepted[ancestor] = retract;
      }
      // The reply can precede the record projection. Mirror only the accepted
      // receipt, without persisting a second write or clearing later typing.
      projectRoutedStore(COMPOSER_DRAFTS_KEY, () => {
        useComposerDraftStore.setState((state) => ({
          pendingSubmittedDraftDeletes: {
            ...state.pendingSubmittedDraftDeletes,
            ...accepted,
          },
        }));
      });
      return acceptedId;
    })
    .finally(() => {
      if (resolvedId !== null) detachingComposerIds.delete(resolvedId);
      // Restoration bypasses the usual draft projection. A connected mirror
      // can schedule it only after this window releases the temporary guard.
      if (restoredId !== null && composerDraftIsDirty(restoredId))
        notifyDraftLocalEdit(restoredId);
    });
}

export function recordComposerAuthoredEdit(address: ChatDraftAddress): void {
  const key = chatDraftKey(address);
  const draft = readComposerDraftSnapshot(address);
  const { returnedDraftDeliveries: _debts, ...row } = persistedDraftRow(draft);
  const draftEditId = authoredDesktopDraft(
    { kind: "chat-composer", key },
    draft.draftId,
    row,
  );
  if (draftEditId !== null)
    useComposerDraftStore.setState((state) => ({
      drafts: {
        ...state.drafts,
        [key]: { ...draft, draftEditId },
      },
    }));
}

function persistedDraftRow(draft: DraftState): DraftState {
  return {
    ...draft,
    browserAnnotations: draft.browserAnnotations.filter(
      (record) => record.source.kind === "browser",
    ),
    ...stripBase64ImageNodesWithSelection(draft.content, draft.selection),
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
 */
function rowsServedAsHeld(
  persistedState: unknown,
  held: Partial<Record<string, DraftState>>,
): Partial<Record<string, DraftState>> {
  const kept: Partial<Record<string, DraftState>> = {};
  if (draftHome.kind !== "desktop" || !hasDraftMap(persistedState)) {
    return kept;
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
      kept[key] = draft;
      continue;
    }
    if (
      serializeUnstampedMirroredDraft(saved) !==
      serializeUnstampedMirroredDraft(own)
    )
      continue;
    // Main may be confirming a lost authorship reply. Keep the live
    // document and caret, but use its admitted stamp on subsequent writes.
    const stamp = parseMirroredDraftRow(saved)?.draftEditId;
    kept[key] =
      typeof stamp === "string" && stamp === replacementEditId(key, draft)
        ? { ...draft, draftEditId: stamp }
        : draft;
  }
  return kept;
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
    const accountId = normalizedNullableId(value.accountId);
    const fence = {
      hostId,
      retract: value.retract === true,
      ...(accountId === null ? {} : { accountId }),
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
      returnedDraftDeliveries: desktopDraftDeliverySchema
        .array()
        .safeParse(value.returnedDraftDeliveries).data,
    };
  }
  return drafts;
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

/**
 * The content of the draft at `address` as this device last stored it, or
 * null when none is stored. Every window of the app writes that copy on each
 * edit, while a window's store hears another window's edits only once the
 * host's draft mirror relays them.
 */
export function readStoredComposerDraftContent(
  address: ChatDraftAddress,
): JsonContent | null {
  const { name, storage } = useComposerDraftStore.persist.getOptions();
  if (name === undefined || storage === undefined) return null;
  const stored = storage.getItem(name);
  if (stored === null || "then" in stored) return null;
  const persisted: unknown = stored.state;
  if (!hasDraftMap(persisted)) return null;
  const key = chatDraftKey(address);
  const drafts = parsePersistedComposerDrafts({
    [key]: persisted.drafts[key],
  });
  return drafts[key]?.content ?? null;
}

// Persisted epochs belong to the writing window. A new window can type
// from epoch zero while this editor still has a Send waiting for bytes.
function advanceReplacementEpochs(
  decoded: Partial<Record<string, DraftState>>,
  current: Partial<Record<string, DraftState>>,
): void {
  if (draftHome.kind !== "desktop") return;
  for (const [key, row] of Object.entries(decoded)) {
    const prior = current[key];
    if (row === undefined || prior === undefined) continue;
    // Uploads capture a window-local generation. A projection for another
    // chat can replace this document while its previous upload is in flight.
    let generation = row.generation;
    if (row.draftId !== null && row.draftId === prior.draftId) {
      const unchanged =
        row.draftEditId === prior.draftEditId &&
        row.revision === prior.revision &&
        sameDraftHostContent(row.content, prior.content);
      generation = Math.max(
        generation,
        unchanged ? prior.generation : prior.generation + 1,
      );
    }
    decoded[key] = {
      ...row,
      resetEpoch: Math.max(row.resetEpoch, prior.resetEpoch + 1),
      generation,
      syncedGeneration:
        row.syncedGeneration === row.generation ? generation : 0,
    };
  }
}

function preserveProjectedClears(
  drafts: Partial<Record<string, DraftState>>,
  held: Partial<Record<string, DraftState>>,
): void {
  if (draftHome.kind !== "desktop") return;
  for (const [key, current] of Object.entries(held)) {
    if (current === undefined || drafts[key] !== undefined) continue;
    // Canvas annotations are restored separately from the shared row.
    const cleared = projectedClears.get(current);
    if (cleared !== undefined) drafts[key] = cleared;
    else if (current.draftId !== null) drafts[key] = clearedProjection(current);
  }
}

function clearedProjection(current: DraftState): DraftState {
  const cleared = {
    ...EMPTY_COMPOSER_DRAFT,
    [projectedClear]: { token: Symbol(), removed: null },
    selection: EMPTY_COMPOSER_SELECTION,
    resetEpoch: current.resetEpoch + 1,
    revision: current.revision + 1,
  };
  projectedClears.set(cleared, cleared);
  return cleared;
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
          [key]: clearedProjection(current),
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

function replacementEditId(key: string, current: DraftState): string | null {
  const source = desktopDraftTakeSource(
    { kind: "chat-composer", key },
    current.draftId,
    { draftEditId: current.draftEditId },
  );
  if (source === undefined) return null;
  if (source.pendingEdit !== undefined)
    return authoredDraftEditId(source.pendingEdit);
  return source.draftId === current.draftId ? null : source.observedEditId;
}

function touchLocalComposerDraft(
  key: string,
  patch: {
    readonly content: JsonContent;
    readonly selection: DraftSelection | null;
    readonly bumpRevision: boolean;
    readonly bumpResetEpoch: boolean;
  },
): string {
  let draftId = "";
  useComposerDraftStore.setState((state) => {
    const current = ensureDraft(state.drafts, key);
    draftId = current.draftId ?? mintSendableComposerDraftId();
    const next: DraftState = {
      ...current,
      content: patch.content,
      selection: patch.selection,
      draftId,
      lastTouchedAt: Date.now(),
      generation: current.generation + 1,
      revision: patch.bumpRevision ? current.revision + 1 : current.revision,
      resetEpoch: patch.bumpResetEpoch
        ? current.resetEpoch + 1
        : current.resetEpoch,
    };
    // An external replacement (e.g. a quote) does not issue authorship.
    // Until projection the editor can still name the pre-remap ID, even
    // when main's answer arrived. Attach the edit that produced the text.
    if (patch.bumpResetEpoch && draftHome.kind === "desktop") {
      const editId = replacementEditId(key, current);
      if (editId !== null)
        savedRows.set(
          next,
          JSON.stringify({
            ...persistedDraftRow(next),
            pendingReplacement: {
              editId,
              before: persistedDraftRow(current).content,
            },
          }),
        );
    }
    return { drafts: { ...state.drafts, [key]: next } };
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
    detachingComposerIds.has(draftId) ||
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

function canSettleReceipt(receipt: PendingSubmittedDraftDelete): boolean {
  return (
    receipt.accountId === undefined ||
    receipt.accountId === currentDraftBlobOwnerId()
  );
}

/** Every entry still pending a request through `hostId`, with its kind. */
export function pendingSubmittedDraftDeletesForHost(
  hostId: string,
): readonly PendingHostDelete[] {
  return Object.entries(
    useComposerDraftStore.getState().pendingSubmittedDraftDeletes,
  ).flatMap(([draftId, pending]) =>
    pending?.hostId === hostId && canSettleReceipt(pending)
      ? [
          {
            draftId,
            retract: pending.retract,
            ...(pending.accountId === undefined
              ? {}
              : { accountId: pending.accountId }),
          },
        ]
      : [],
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
  const synced: DraftState = {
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
  };
  return withRowAt(drafts, found, metadataUpdate(synced));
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
  // Preserve a clean local caret only for an echo of the same draft.
  if (
    composerKeepsLocalContent(
      drafts[key],
      current,
      document.draftId,
      document.portable.content,
    )
  ) {
    const updated: DraftState = {
      ...current,
      draftId: document.draftId,
      hostRevision: document.revision,
      ownerHostId: document.ownerHostId,
      origin: document.origin,
      publication: document.publication,
      lastTouchedAt: composerHostTouchedAt(current, document.lastTouchedAt),
    };
    return {
      key,
      drafts: withRowAt(
        drafts,
        key,
        current.draftId === document.draftId
          ? metadataUpdate(updated)
          : updated,
      ),
    };
  }
  return {
    key,
    drafts: withRowAt(
      drafts,
      key,
      hostRefresh(current, {
        ...current,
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
      }),
    ),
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
  useComposerDraftStore.setState({
    drafts: withRowAt(drafts, key, {
      ...current,
      [projectedClear]: undefined,
      [hostClearSource]: { draftId, revision: current.revision + 1 },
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
  });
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
