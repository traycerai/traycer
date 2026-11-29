import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { create, type StateCreator, type StoreApi } from "zustand";
import { persist } from "zustand/middleware";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { PendingHostDelete } from "@/lib/drafts/draft-mirror-session";
import type { DraftDocument, DraftPublication } from "@traycer/protocol/host";
import { isJsonContent } from "@/lib/editor/prosemirror-json";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import {
  legacyComposerDraftId,
  migratedLegacyComposerDraftId,
  mintDraftId,
} from "@/lib/drafts/draft-ids";
import {
  composerDraftEditStamp,
  notifyDraftLocalEdit,
} from "@/lib/drafts/draft-local-edits";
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
import { stripBase64ImageNodesWithSelection } from "@/lib/composer/strip-base64-image-nodes";
import {
  admitsLocalPlane,
  useAuthStore,
  type AuthState,
} from "@/stores/auth/auth-store";
import { isMobileApp } from "@/lib/mobile-app";
import {
  pendingSandboxSendStillStored,
  type PendingReturnBoxWrite,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  persistWindowCanvasAnnotations,
  readWindowCanvasAnnotations,
  restoreReturnedCanvasAnnotations,
  persistedCanvasAnnotationImageHashes,
  type WindowCanvasAnnotations,
} from "./composer-canvas-persistence";

export interface DraftSelection {
  readonly from: number;
  readonly to: number;
}

export interface DraftState {
  readonly content: JsonContent;
  readonly selection: DraftSelection | null;
  readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord>;
  readonly returnedSendId?: string;
  readonly poolDraftAccountId?: string;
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
   * an asynchronous reader that captures it alongside the chatId and only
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
  /**
   * Required by the host whenever `targetChatId` is set. Bound from the
   * composer (the chat's epic); upserts are skipped until this is known.
   */
  readonly targetEpicId: string | null;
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
  readonly hostId: string;
  /**
   * The pending request is a `drafts.retract` of a cloud row `hostId` does
   * not own (a foreign chat row submitted unedited, or the ancestor of a
   * fork submitted before its first ack), not a `drafts.delete`. Entries
   * persisted before the field existed are deletes.
   */
  readonly retract: boolean;
}

type ComposerDraftRows = Partial<Record<string, DraftState>>;
type PoolDraftsByAccount = Readonly<Record<string, ComposerDraftRows>>;

interface ComposerDraftStore {
  readonly drafts: ComposerDraftRows;
  readonly parkedPoolDrafts: PoolDraftsByAccount;
  readonly pendingSubmittedDraftDeletes: Partial<
    Record<string, PendingSubmittedDraftDelete>
  >;
  /**
   * Records a real document mutation - callers must only invoke this from the
   * editor boundary's document-change signal (never a selection-only echo),
   * so every call unconditionally bumps `revision` without comparing content.
   */
  readonly setSnapshot: (
    chatId: string,
    content: JsonContent,
    selection: DraftSelection | null,
  ) => void;
  /**
   * Persists a caret move alone. Never touches `revision` - a selection-only
   * change is not a content edit - and never compares/serializes `content`.
   * `tabHostId` is the host the composer's tab is bound to: on a row that
   * host does not own (`composerDraftRowIsForeign`) the caret stays local,
   * since a caret move is not an edit and must neither fork the row nor
   * queue an upsert through the old identity.
   */
  readonly setSelection: (
    chatId: string,
    selection: DraftSelection | null,
    tabHostId: string,
  ) => void;
  readonly replaceDraft: (
    chatId: string,
    content: JsonContent,
    selection: DraftSelection | null,
  ) => void;
  readonly addBrowserAnnotation: (
    chatId: string,
    record: BrowserAnnotationRecord,
  ) => void;
  readonly removeBrowserAnnotation: (
    chatId: string,
    annotationId: string,
  ) => void;
  /**
   * Rejected-send restore: put records back without duplicating an id that
   * is already on the draft (the user may have re-attached while the send
   * was in flight).
   */
  readonly restoreBrowserAnnotations: (
    chatId: string,
    records: ReadonlyArray<BrowserAnnotationRecord>,
  ) => void;
  /**
   * Resets a chat's draft to empty in place - empty annotations, then the
   * same `replaceDraft` broadcast used by queue-edit restore / failed-send
   * handoff - instead of deleting the map entry. A delete can't reliably
   * notify every mounted composer for this `chatId` (split panes, keep-alive
   * tabs): a sibling's `resetEpoch` selector falls back to the same `?? 0`
   * whether the entry never existed or was just removed, so a delete after
   * routine (non-bumping) keystrokes produces no observable change and the
   * sibling's stale Tiptap document never clears. Bumping `resetEpoch` in
   * place is the only way every mounted `useChatComposerDraft` for this
   * `chatId` reliably observes the clear. The explicit empty-document caret
   * applies the reset without invoking `setContent(..., null)`'s focus-at-end
   * behavior in sibling composers. Going through `replaceDraft` is also what
   * routes the clear to the host mirror.
   */
  readonly clearDraft: (chatId: string) => void;
  /**
   * The fork rule for a chat draft another host owns (its row here is a
   * replica): re-mint the draft id and drop ownership while KEEPING the
   * content, with `supersedes` naming the old id, marked dirty and routed,
   * so the next flush upserts it under the fresh id as this host's own row.
   * Nothing is deleted from here: the host that takes the upsert retracts
   * the ancestor's cloud row, and the ancestor's owner tombstones (or
   * re-mints) its local row from there.
   */
  readonly detachDraftIdentity: (chatId: string) => void;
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
    chatId: string,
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
  readonly bindTarget: (chatId: string, epicId: string) => void;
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
    chatId: string,
    chatTitle: string | null,
    epicTitle: string | null,
  ) => void;
}
const EMPTY_COMPOSER_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};
const EMPTY_COMPOSER_SELECTION: DraftSelection = { from: 1, to: 1 };

export const EMPTY_COMPOSER_DRAFT: DraftState = {
  content: EMPTY_COMPOSER_CONTENT,
  selection: null,
  browserAnnotations: [],
  resetEpoch: 0,
  revision: 0,
  draftId: null,
  hostRevision: 0,
  targetEpicId: null,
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
  chatId: string,
): DraftState {
  return drafts[chatId] ?? EMPTY_COMPOSER_DRAFT;
}

/**
 * A chat row the tab's host does not own: a replica, or an own row adopted
 * on another host. The one predicate behind every chat-side decision that
 * must not act under the row's current identity - the caret write, the
 * fork rule on the first edit, and submit's retract-not-delete.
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

function poolDraftAccount(state: AuthState): string | null {
  return admitsLocalPlane(state.status)
    ? (state.contextMetadata?.userId ?? null)
    : null;
}

function placeComposerPoolDrafts(
  drafts: ComposerDraftRows,
  parkedPoolDrafts: PoolDraftsByAccount,
  account: string | null,
): Pick<ComposerDraftStore, "drafts" | "parkedPoolDrafts"> {
  const ordinary: ComposerDraftRows = {};
  const byAccount = new Map(
    Object.entries(parkedPoolDrafts).map(([id, rows]) => [id, { ...rows }]),
  );
  for (const [chatId, draft] of Object.entries(drafts)) {
    const owner = draft?.poolDraftAccountId;
    if (owner === undefined) {
      ordinary[chatId] = draft;
      continue;
    }
    const owned = byAccount.get(owner) ?? {};
    owned[chatId] = draft;
    byAccount.set(owner, owned);
  }
  const admitted = account === null ? undefined : byAccount.get(account);
  if (account !== null) byAccount.delete(account);
  return {
    drafts: { ...ordinary, ...admitted },
    parkedPoolDrafts: Object.fromEntries(byAccount),
  };
}

function projectComposerDrafts(drafts: ComposerDraftRows, mobile: boolean) {
  return Object.fromEntries(
    Object.entries(drafts).flatMap(([chatId, draft]) =>
      draft === undefined
        ? []
        : [
            [
              chatId,
              {
                ...draft,
                browserAnnotations: mobile
                  ? draft.browserAnnotations
                  : draft.browserAnnotations.filter(
                      (record) => record.source.kind === "browser",
                    ),
                ...stripBase64ImageNodesWithSelection(
                  draft.content,
                  draft.selection,
                ),
              },
            ],
          ],
    ),
  );
}

function parseComposerPoolDrafts(
  raw: unknown,
  mobile: boolean,
): PoolDraftsByAccount {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([account, rows]) => {
      if (!isRecord(rows)) return [];
      const drafts = parsePersistedComposerDrafts(rows, mobile);
      return [
        [
          account,
          Object.fromEntries(
            Object.entries(drafts).filter(
              ([, draft]) => draft?.poolDraftAccountId === account,
            ),
          ),
        ],
      ];
    }),
  );
}

function mergeComposerCanvasAnnotations(
  drafts: ComposerDraftRows,
  pooled: PoolDraftsByAccount,
  windowAnnotations: WindowCanvasAnnotations,
): void {
  for (const [chatId, annotations] of Object.entries(
    windowAnnotations.drafts,
  )) {
    if (annotations === undefined || annotations.length === 0) continue;
    const draft = drafts[chatId] ?? EMPTY_COMPOSER_DRAFT;
    drafts[chatId] = {
      ...draft,
      browserAnnotations: [...draft.browserAnnotations, ...annotations],
    };
  }
  for (const [account, rows] of Object.entries(pooled)) {
    const sidecar = windowAnnotations.poolDraftsByAccount.get(account);
    if (sidecar === undefined) continue;
    for (const [chatId, draft] of Object.entries(rows)) {
      const annotations = sidecar[chatId];
      if (draft === undefined || annotations === undefined) continue;
      rows[chatId] = {
        ...draft,
        browserAnnotations: [...draft.browserAnnotations, ...annotations],
      };
    }
  }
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

let setComposerDraftMemory: StoreApi<ComposerDraftStore>["setState"];

function createComposerDraftStore<Persisted>(
  config: StateCreator<
    ComposerDraftStore,
    [],
    [["zustand/persist", Persisted]]
  >,
) {
  const initializer: StateCreator<
    ComposerDraftStore,
    [],
    [["zustand/persist", Persisted]]
  > = (set, get, api) => {
    setComposerDraftMemory = set;
    return config(set, get, api);
  };
  return create<ComposerDraftStore>()(initializer);
}

export const useComposerDraftStore = createComposerDraftStore(
  persist(
    (set, get) => ({
      drafts: {},
      parkedPoolDrafts: {},
      pendingSubmittedDraftDeletes: {},
      setSnapshot: (chatId, content, selection) => {
        const draftId = touchLocalComposerDraft(chatId, {
          content,
          selection,
          bumpRevision: true,
          bumpResetEpoch: false,
        });
        notifyDraftLocalEdit(draftId);
      },
      setSelection: (chatId, selection, tabHostId) => {
        const current = ensureDraft(get().drafts, chatId);
        if (
          current.selection?.from === selection?.from &&
          current.selection?.to === selection?.to
        ) {
          return;
        }
        // A caret move on a row the tab's host does not own stays local: it
        // is not an edit, must not fork, and must not queue an upsert through
        // the stale identity - the same predicate the fork rule reads, so an
        // own row adopted on another host is not bumped dirty and collected
        // under its old id before any edit forks it.
        if (composerDraftRowIsForeign(current, tabHostId)) {
          set((state) => ({
            drafts: { ...state.drafts, [chatId]: { ...current, selection } },
          }));
          return;
        }
        const draftId = touchLocalComposerDraft(chatId, {
          content: current.content,
          selection,
          bumpRevision: false,
          bumpResetEpoch: false,
        });
        notifyDraftLocalEdit(draftId);
      },
      replaceDraft: (chatId, content, selection) => {
        const draftId = touchLocalComposerDraft(chatId, {
          content,
          selection,
          bumpRevision: true,
          bumpResetEpoch: true,
        });
        notifyDraftLocalEdit(draftId);
      },
      addBrowserAnnotation: (chatId, record) => {
        set((state) => {
          const current = ensureDraft(state.drafts, chatId);
          const next = mergeBrowserAnnotationRecords(
            current.browserAnnotations,
            [record],
          );
          if (next === current.browserAnnotations) return state;
          return {
            drafts: {
              ...state.drafts,
              [chatId]: {
                ...current,
                browserAnnotations: next,
                revision: current.revision + 1,
              },
            },
          };
        });
      },
      removeBrowserAnnotation: (chatId, annotationId) => {
        const records = get().drafts[chatId]?.browserAnnotations;
        if (
          !isMobileApp() &&
          records?.some(
            (record) =>
              record.annotationId === annotationId &&
              record.source.kind === "canvas",
          ) &&
          composerReturnStillPending(chatId)
        )
          return;
        set((state) => {
          const current = ensureDraft(state.drafts, chatId);
          const next = current.browserAnnotations.filter(
            (record) => record.annotationId !== annotationId,
          );
          if (next.length === current.browserAnnotations.length) return state;
          return {
            drafts: {
              ...state.drafts,
              [chatId]: {
                ...current,
                browserAnnotations: next,
                revision: current.revision + 1,
              },
            },
          };
        });
      },
      restoreBrowserAnnotations: (chatId, records) => {
        set((state) => {
          const current = ensureDraft(state.drafts, chatId);
          const next = mergeBrowserAnnotationRecords(
            current.browserAnnotations,
            records,
          );
          if (next === current.browserAnnotations) return state;
          return {
            drafts: {
              ...state.drafts,
              [chatId]: {
                ...current,
                browserAnnotations: next,
                revision: current.revision + 1,
              },
            },
          };
        });
      },
      clearDraft: (chatId) => {
        if (composerReturnStillPending(chatId)) return;
        // Sidecar first, document second: `replaceDraft` is the broadcast
        // (resetEpoch bump + host notify), and the sidecar wipe must already
        // be in the state that broadcast is observed against.
        set((state) => {
          const current = ensureDraft(state.drafts, chatId);
          if (current.browserAnnotations.length === 0) return state;
          return {
            drafts: {
              ...state.drafts,
              [chatId]: { ...current, browserAnnotations: [] },
            },
          };
        });
        get().replaceDraft(
          chatId,
          EMPTY_COMPOSER_CONTENT,
          EMPTY_COMPOSER_SELECTION,
        );
        scheduleLandingImageReconcile();
      },
      detachDraftIdentity: (chatId) => {
        // The replacement id is minted here, not on the next edit: the dirty
        // sweep skips a row with no id and the edit listener routes by id, so
        // a detach that left `draftId` null would keep the content local
        // until the user typed again.
        const previousId = ensureDraft(get().drafts, chatId).draftId;
        if (previousId === null) return;
        const draftId = mintDraftId();
        set((state) => {
          const current = ensureDraft(state.drafts, chatId);
          return {
            drafts: {
              ...state.drafts,
              [chatId]: {
                ...current,
                draftId,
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
      fenceAndDetachSubmittedDraft: (chatId, draftId, hostId) => {
        set((state) => {
          const current = ensureDraft(state.drafts, chatId);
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
              [chatId]: {
                ...current,
                draftId: null,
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
        if (pending[draftId] === undefined) return;
        const pendingSubmittedDraftDeletes = { ...pending };
        delete pendingSubmittedDraftDeletes[draftId];
        set({ pendingSubmittedDraftDeletes });
      },
      bindTarget: (chatId, epicId) => {
        const current = ensureDraft(get().drafts, chatId);
        if (current.targetEpicId === epicId) return;
        const notifyId = current.draftId;
        const shouldNotify = current.generation > current.syncedGeneration;
        set((state) => {
          const existing = ensureDraft(state.drafts, chatId);
          if (existing.targetEpicId === epicId) return state;
          return {
            drafts: {
              ...state.drafts,
              [chatId]: { ...existing, targetEpicId: epicId },
            },
          };
        });
        if (shouldNotify && notifyId !== null) {
          notifyDraftLocalEdit(notifyId);
        }
      },
      setComposerDraftTitles: (chatId, chatTitle, epicTitle) => {
        set((state) => {
          const current = state.drafts[chatId];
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
              [chatId]: {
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
      ...basePersistOptions(persistKey(STORE_KEYS.composerDraft)),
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
      partialize: (state) => {
        const mobile = isMobileApp();
        const snapshot = placeComposerPoolDrafts(
          state.drafts,
          state.parkedPoolDrafts,
          null,
        );
        if (!mobile)
          persistWindowCanvasAnnotations(
            snapshot.drafts,
            snapshot.parkedPoolDrafts,
          );
        const pooled = Object.entries(snapshot.parkedPoolDrafts);
        return {
          ...(mobile ? { mobileCanvasInDraft: true } : {}),
          pendingSubmittedDraftDeletes: state.pendingSubmittedDraftDeletes,
          drafts: projectComposerDrafts(snapshot.drafts, mobile),
          ...(pooled.length === 0
            ? {}
            : {
                poolDraftsByAccount: Object.fromEntries(
                  pooled.map(([account, drafts]) => [
                    account,
                    projectComposerDrafts(drafts, mobile),
                  ]),
                ),
              }),
        };
      },
      // Synchronous localStorage hydration can finish during `create(...)`,
      // before an `onFinishHydration` subscriber can be registered. Normalize
      // at the merge boundary so legacy revisions are safe on initial import.
      merge: (persistedState, currentState) => {
        // Persist rehydrates before the native shell sets the product flag.
        const mobile =
          isRecord(persistedState) &&
          persistedState.mobileCanvasInDraft === true;
        const windowAnnotations = readWindowCanvasAnnotations(mobile);
        if (
          !hasDraftMap(persistedState) &&
          Object.keys(windowAnnotations.drafts).length === 0
        )
          return currentState;
        const savedDrafts = hasDraftMap(persistedState)
          ? persistedState.drafts
          : {};
        const drafts = parsePersistedComposerDrafts(savedDrafts, mobile);
        const pooled = parseComposerPoolDrafts(
          isRecord(persistedState)
            ? persistedState.poolDraftsByAccount
            : undefined,
          mobile,
        );
        mergeComposerCanvasAnnotations(drafts, pooled, windowAnnotations);
        const pendingSubmittedDraftDeletes: Partial<
          Record<string, PendingSubmittedDraftDelete>
        > = {};
        if (
          isRecord(persistedState) &&
          isRecord(persistedState.pendingSubmittedDraftDeletes)
        ) {
          for (const [draftId, value] of Object.entries(
            persistedState.pendingSubmittedDraftDeletes,
          )) {
            if (!isRecord(value)) continue;
            const hostId = normalizedNullableId(value.hostId);
            if (draftId.length === 0 || hostId === null) continue;
            // A fence keyed by the retired prefixed id guards the same row
            // the host now holds under the derived id.
            const fencedId = migratedLegacyComposerDraftId(draftId);
            if (pendingSubmittedDraftDeletes[fencedId] !== undefined) continue;
            pendingSubmittedDraftDeletes[fencedId] = {
              hostId,
              retract: value.retract === true,
            };
          }
        }
        return {
          ...currentState,
          ...placeComposerPoolDrafts(
            drafts,
            pooled,
            poolDraftAccount(useAuthStore.getState()),
          ),
          pendingSubmittedDraftDeletes,
        };
      },
    },
  ),
);

useAuthStore.subscribe((state, previous) => {
  const account = poolDraftAccount(state);
  if (account === poolDraftAccount(previous)) return;
  const { drafts, parkedPoolDrafts } = useComposerDraftStore.getState();
  if (
    Object.keys(parkedPoolDrafts).length === 0 &&
    !Object.values(drafts).some(
      (draft) => draft?.poolDraftAccountId !== undefined,
    )
  )
    return;
  useComposerDraftStore.setState(
    placeComposerPoolDrafts(drafts, parkedPoolDrafts, account),
  );
});

function parsePersistedComposerDrafts(
  savedDrafts: Record<string, unknown>,
  mobile: boolean,
): Partial<Record<string, DraftState>> {
  const drafts: Partial<Record<string, DraftState>> = {};
  for (const [taskId, value] of Object.entries(savedDrafts)) {
    const draft = parsePersistedComposerDraft(taskId, value, mobile);
    if (draft !== undefined) drafts[taskId] = draft;
  }
  return drafts;
}

function parsePersistedComposerDraft(
  taskId: string,
  value: unknown,
  mobile: boolean,
): DraftState | undefined {
  if (!isRecord(value)) return undefined;
  if (!isJsonContent(value.content, 0)) return undefined;
  if (value.selection !== null && !isDraftSelection(value.selection)) {
    return undefined;
  }
  const poolAccount =
    typeof value.poolDraftAccountId === "string"
      ? value.poolDraftAccountId
      : undefined;
  const generation =
    poolAccount === undefined ? 1 : normalizedNonNegative(value.generation);
  return {
    content: value.content,
    selection: value.selection,
    browserAnnotations: parseBrowserAnnotationRecords(
      value.browserAnnotations,
    ).filter((record) => mobile || record.source.kind === "browser"),
    ...(typeof value.returnedSendId === "string"
      ? { returnedSendId: value.returnedSendId }
      : {}),
    ...(poolAccount === undefined ? {} : { poolDraftAccountId: poolAccount }),
    resetEpoch: normalizedLegacyResetEpoch(value) + 1,
    revision: normalizedLegacyRevision(value),
    // Deterministic, not minted: this merged state is not persisted
    // back by the hydration itself, so a second window hydrating the
    // same legacy draft must arrive at the same id or both would
    // publish. Only an ABSENT field is legacy - an explicit null is
    // `detachSubmittedDraft`'s "mint fresh on the next edit", and
    // re-deriving the old id here would publish new content under a
    // row being tombstoned. An explicit id in the retired prefixed
    // form IS persisted (the next edit or ACK writes the whole row),
    // so it is mapped forward here to the id the host re-keyed its
    // row to; left as is, the row would reject that document as
    // foreign and re-send the long id.
    draftId:
      "draftId" in value
        ? migratedNullableId(normalizedDraftId(value))
        : legacyComposerDraftId(taskId),
    hostRevision: normalizedNonNegative(value.hostRevision),
    targetEpicId: normalizedNullableId(value.targetEpicId),
    lastTouchedAt: normalizedNonNegative(value.lastTouchedAt),
    generation,
    syncedGeneration:
      poolAccount === undefined
        ? 0
        : Math.min(generation, normalizedNonNegative(value.syncedGeneration)),
    ownerHostId: normalizedNullableId(value.ownerHostId),
    origin: normalizedOrigin(value.origin),
    supersedes: migratedNullableId(normalizedNullableId(value.supersedes)),
    publication: null,
    chatTitle: normalizedTitle(value.chatTitle),
    epicTitle: normalizedTitle(value.epicTitle),
  };
}

function composerBoxOccupied(draft: DraftState | undefined): boolean {
  return (
    draft !== undefined &&
    (contentIsSubmittable(draft.content) || draft.browserAnnotations.length > 0)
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

export function readComposerDraftSnapshot(
  chatId: string | undefined,
): DraftState {
  if (chatId === undefined) return EMPTY_COMPOSER_DRAFT;
  return ensureDraft(useComposerDraftStore.getState().drafts, chatId);
}

interface StoredComposerSnapshot extends Record<string, unknown> {
  readonly drafts: Record<string, unknown>;
}

function readStoredComposerSnapshot(): StoredComposerSnapshot | null {
  const value: unknown = JSON.parse(
    localStorage.getItem(persistKey(STORE_KEYS.composerDraft)) ?? "null",
  );
  if (value === null) return null;
  if (!isRecord(value) || !hasDraftMap(value.state))
    throw new Error("Invalid stored composer drafts");
  return value.state;
}

function storedComposerRow(
  state: StoredComposerSnapshot | null,
  chatId: string,
): unknown {
  const pool = state?.poolDraftsByAccount;
  if (pool !== undefined && !isRecord(pool))
    throw new Error("Invalid stored pool composer drafts");
  const account = poolDraftAccount(useAuthStore.getState());
  const accountRows =
    account !== null && isRecord(pool) ? pool[account] : undefined;
  if (accountRows !== undefined && !isRecord(accountRows))
    throw new Error("Invalid stored account composer drafts");
  return accountRows?.[chatId] ?? state?.drafts[chatId];
}

function readPersistedComposerBox(chatId: string): DraftState | undefined {
  const state = readStoredComposerSnapshot();
  const stored = storedComposerRow(state, chatId);
  const saved = parsePersistedComposerDraft(chatId, stored, true);
  if (stored !== undefined && saved === undefined)
    throw new Error("Invalid stored composer draft");
  if (saved !== undefined && !composerPoolDraftBelongsToCurrentAccount(saved))
    return undefined;
  const sidecar = readWindowCanvasAnnotations(
    state?.mobileCanvasInDraft === true,
  );
  const owner = saved?.poolDraftAccountId;
  const canvas =
    owner === undefined
      ? sidecar.drafts[chatId]
      : sidecar.poolDraftsByAccount.get(owner)?.[chatId];
  return canvas?.length
    ? {
        ...(saved ?? EMPTY_COMPOSER_DRAFT),
        browserAnnotations: [...(saved?.browserAnnotations ?? []), ...canvas],
      }
    : saved;
}

export function composerReturnStillPending(chatId: string): boolean {
  const current =
    useComposerDraftStore.getState().drafts[chatId]?.returnedSendId;
  if (current !== undefined && pendingSandboxSendStillStored(current))
    return true;
  try {
    const stored = readPersistedComposerBox(chatId)?.returnedSendId;
    return stored !== undefined && pendingSandboxSendStillStored(stored);
  } catch {
    return current !== undefined;
  }
}

interface ReturnedComposerDraft {
  readonly id: string;
  readonly records: ReadonlyArray<BrowserAnnotationRecord>;
  readonly admitsBox?: boolean;
  readonly write?: PendingReturnBoxWrite;
}

type ComposerReturnInstall =
  | { readonly kind: "applied"; readonly revision: number }
  | { readonly kind: "occupied" }
  | { readonly kind: "storage-failed" };

function hasReturnedComposerCards(
  saved: DraftState,
  records: ReadonlyArray<BrowserAnnotationRecord>,
): boolean {
  return records.every((record) =>
    saved.browserAnnotations.some(
      (stored) =>
        stored.annotationId === record.annotationId &&
        stored.imageHash === record.imageHash &&
        stored.source.kind === record.source.kind,
    ),
  );
}

/** The returned text, cards and receipt share the phone's composer write. */
export function installReturnedComposerDraft(
  chatId: string,
  content: JsonContent,
  returned: ReturnedComposerDraft,
  returnStillPending: (id: string) => boolean,
): ComposerReturnInstall {
  let saved: DraftState | undefined;
  try {
    saved = readPersistedComposerBox(chatId);
    if (saved?.returnedSendId === returned.id)
      return replayReturnedComposerDraft(chatId, saved, returned);
    if (returned.write?.replayOnly) return { kind: "storage-failed" };
    if (returned.admitsBox === false) return { kind: "occupied" };
    if (
      saved?.returnedSendId !== undefined &&
      returnStillPending(saved.returnedSendId)
    )
      return { kind: "storage-failed" };
    if (composerBoxOccupied(saved)) return { kind: "occupied" };
  } catch {
    return { kind: "storage-failed" };
  }
  if (composerBoxOccupied(useComposerDraftStore.getState().drafts[chatId]))
    return { kind: "occupied" };
  return commitReturnedComposerDraft(chatId, content, returned, saved);
}

function replayReturnedComposerDraft(
  chatId: string,
  saved: DraftState,
  returned: ReturnedComposerDraft,
): ComposerReturnInstall {
  // The shared box commits independently of the desktop Canvas sidecar.
  const missing = isMobileApp()
    ? []
    : returned.records.filter(
        (record) =>
          record.source.kind === "canvas" &&
          !hasReturnedComposerCards(saved, [record]),
      );
  if (missing.length > 0) {
    restoreReturnedCanvasAnnotations(chatId, missing, saved.poolDraftAccountId);
    const restored = readPersistedComposerBox(chatId);
    if (
      restored?.returnedSendId !== returned.id ||
      !hasReturnedComposerCards(restored, missing)
    )
      return { kind: "storage-failed" };
    setComposerDraftMemory((state) => {
      const current = state.drafts[chatId];
      if (current?.returnedSendId !== returned.id) return state;
      const browserAnnotations = mergeBrowserAnnotationRecords(
        current.browserAnnotations,
        missing,
      );
      if (browserAnnotations === current.browserAnnotations) return state;
      return {
        drafts: {
          ...state.drafts,
          [chatId]: { ...current, browserAnnotations },
        },
      };
    });
    return { kind: "applied", revision: restored.revision };
  }
  return { kind: "applied", revision: saved.revision };
}

function commitReturnedComposerDraft(
  chatId: string,
  content: JsonContent,
  returned: ReturnedComposerDraft,
  saved: DraftState | undefined,
): ComposerReturnInstall {
  if (returned.write?.begin() === false) return { kind: "storage-failed" };
  const { drafts } = useComposerDraftStore.getState();
  const current = ensureDraft(drafts, chatId);
  let draftId: string;
  try {
    draftId = touchLocalComposerDraft(chatId, {
      content,
      selection: null,
      bumpRevision: true,
      bumpResetEpoch: true,
      returned: {
        id: returned.id,
        records: mergeBrowserAnnotationRecords(
          current.browserAnnotations,
          returned.records,
        ),
      },
    });
  } catch {
    try {
      if (
        JSON.stringify(readPersistedComposerBox(chatId)) ===
        JSON.stringify(saved)
      ) {
        try {
          useComposerDraftStore.setState({ drafts });
        } catch {
          // The storage refusal can also refuse the unchanged snapshot.
        }
        returned.write?.refused();
      }
    } catch {
      // Keep the pending write evidence if either copy is uncertain.
    }
    return { kind: "storage-failed" };
  }
  try {
    const committed = readPersistedComposerBox(chatId);
    if (
      committed?.returnedSendId !== returned.id ||
      JSON.stringify(committed.content) !==
        JSON.stringify(
          stripBase64ImageNodesWithSelection(content, null).content,
        ) ||
      !hasReturnedComposerCards(committed, returned.records)
    )
      return { kind: "storage-failed" };
    notifyDraftLocalEdit(draftId);
    return { kind: "applied", revision: committed.revision };
  } catch {
    return { kind: "storage-failed" };
  }
}

function touchLocalComposerDraft(
  chatId: string,
  patch: {
    readonly content: JsonContent;
    readonly selection: DraftSelection | null;
    readonly bumpRevision: boolean;
    readonly bumpResetEpoch: boolean;
    readonly returned?: {
      readonly id: string;
      readonly records: ReadonlyArray<BrowserAnnotationRecord>;
    };
  },
): string {
  let draftId = "";
  useComposerDraftStore.setState((state) => {
    const current = ensureDraft(state.drafts, chatId);
    draftId = current.draftId ?? mintDraftId();
    return {
      drafts: {
        ...state.drafts,
        [chatId]: {
          ...current,
          ...(patch.returned === undefined
            ? {}
            : {
                returnedSendId: patch.returned.id,
                browserAnnotations: patch.returned.records,
              }),
          content: patch.content,
          selection: patch.selection,
          draftId,
          lastTouchedAt: composerDraftEditStamp(draftId, current.lastTouchedAt),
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
  return draftId;
}

function composerPoolDraftBelongsToCurrentAccount(draft: DraftState): boolean {
  if (draft.poolDraftAccountId === undefined) return true;
  return poolDraftAccount(useAuthStore.getState()) === draft.poolDraftAccountId;
}

export function composerDraftIsDirty(draftId: string): boolean {
  const draft = findComposerDraftById(draftId);
  if (draft === null || !composerPoolDraftBelongsToCurrentAccount(draft))
    return false;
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

export function composerDraftRememberSynced(
  draftId: string,
  hostRevision: number,
  collectedGeneration: number,
  ownerHostId: string | null,
): void {
  const found = findComposerChatIdByDraftId(draftId);
  if (found === null) return;
  useComposerDraftStore.setState((state) => {
    const current = state.drafts[found];
    if (
      current === undefined ||
      !composerPoolDraftBelongsToCurrentAccount(current)
    )
      return state;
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
    return {
      drafts: {
        ...state.drafts,
        [found]: {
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
        },
      },
    };
  });
}

/**
 * Applies a chat-composer document to the store. Returns whether the row
 * took it: an id the row no longer carries, or an id fenced by a submit, is
 * rejected without touching the row.
 */
export function applyComposerHostDocument(
  document: DraftDocument & { readonly poolDraftAccountId?: string },
): boolean {
  if (document.kind !== "chat-composer") return false;
  const chatId = document.target.chatId;
  if (chatId === null) return false;
  // A row re-keyed by the fork rule (or fenced after a submit) must not be
  // pulled back to a retired identity by an echo for the old id that was
  // already in flight; the host only ever echoes ids this client minted.
  // The one echo allowed to move the row's id is a host re-mint that names
  // the id it replaces.
  const held = ensureDraft(useComposerDraftStore.getState().drafts, chatId);
  const before = composerPoolDraftBelongsToCurrentAccount(held)
    ? held
    : {
        ...EMPTY_COMPOSER_DRAFT,
        resetEpoch: held.resetEpoch,
        revision: held.revision,
      };
  if (
    before.generation <= before.syncedGeneration &&
    composerReturnStillPending(chatId) &&
    JSON.stringify(before.content) !== JSON.stringify(document.portable.content)
  )
    return false;
  if (
    before.draftId !== null &&
    before.draftId !== document.draftId &&
    document.supersedes !== before.draftId
  ) {
    return false;
  }
  // An id fenced by a submit is on its way to a tombstone; its late echo
  // must not put the sent content back into the cleared composer.
  if (composerSubmittedDraftDeleteIsPending(document.draftId)) return false;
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
    before.draftId === document.draftId &&
    before.ownerHostId === document.ownerHostId &&
    document.revision > 0 &&
    before.hostRevision > document.revision
  ) {
    return false;
  }
  useComposerDraftStore.setState((state) => {
    const current = before;
    const hostRevision =
      document.revision === 0 &&
      current.draftId === document.draftId &&
      current.ownerHostId === document.ownerHostId
        ? current.hostRevision
        : document.revision;
    const poolDraftAccountId =
      document.poolDraftAccountId ??
      (current.draftId === document.draftId
        ? current.poolDraftAccountId
        : undefined);
    if (current.generation > current.syncedGeneration) {
      return {
        drafts: {
          ...state.drafts,
          [chatId]: {
            ...current,
            draftId: document.draftId,
            poolDraftAccountId,
            hostRevision,
            targetEpicId: document.target.epicId ?? current.targetEpicId,
            ownerHostId: document.ownerHostId,
            origin: document.origin,
            publication: document.publication,
          },
        },
      };
    }
    return {
      drafts: {
        ...state.drafts,
        [chatId]: {
          ...current,
          content: document.portable.content,
          selection: document.portable.selection,
          draftId: document.draftId,
          poolDraftAccountId,
          hostRevision,
          targetEpicId: document.target.epicId ?? current.targetEpicId,
          lastTouchedAt: document.lastTouchedAt,
          resetEpoch: current.resetEpoch + 1,
          revision: current.revision + 1,
          generation: current.generation,
          syncedGeneration: current.generation,
          ownerHostId: document.ownerHostId,
          origin: document.origin,
          publication: document.publication,
        },
      },
    };
  });
  return true;
}

export function applyComposerHostDelete(
  draftId: string,
  detach: boolean,
): void {
  const chatId = findComposerChatIdByDraftId(draftId);
  if (chatId === null || composerReturnStillPending(chatId)) return;
  useComposerDraftStore.setState((state) => {
    const current = ensureDraft(state.drafts, chatId);
    if (!composerPoolDraftBelongsToCurrentAccount(current)) return state;
    const keepEdit = detach && current.generation > current.syncedGeneration;
    return {
      drafts: {
        ...state.drafts,
        [chatId]: {
          ...current,
          content: keepEdit ? current.content : EMPTY_COMPOSER_CONTENT,
          selection: keepEdit ? current.selection : EMPTY_COMPOSER_SELECTION,
          resetEpoch: current.resetEpoch + 1,
          revision: current.revision + 1,
          generation: current.generation,
          syncedGeneration: current.generation,
          hostRevision: 0,
          ...(detach
            ? {
                draftId: null,
                ownerHostId: null,
                publication: null,
                origin: null,
              }
            : {}),
        },
      },
    };
  });
}

export function collectComposerDirtyWrites(
  writesReplica: ((draft: DraftState) => boolean) | undefined,
): ReadonlyArray<{
  readonly chatId: string;
  readonly draft: DraftState;
}> {
  const out: Array<{ readonly chatId: string; readonly draft: DraftState }> =
    [];
  const drafts = useComposerDraftStore.getState().drafts;
  for (const [chatId, draft] of Object.entries(drafts)) {
    if (draft === undefined || !composerPoolDraftBelongsToCurrentAccount(draft))
      continue;
    if (draft.generation <= draft.syncedGeneration) continue;
    if (draft.draftId === null) continue;
    // Chat tiles fork replica edits. An explicit edit in Drafts can update
    // the same row through the pool, which checks the bound computer's floor.
    if (draft.origin === "replica" && writesReplica?.(draft) !== true) continue;
    if (isNeverTypedEmptyComposerDraft(draft)) continue;
    // A pending inline image node means its hash rewrite has not landed yet.
    // Publishing NOW would put the whole base64 snapshot on the wire - the
    // upsert, the host row, every subscribe frame and the cloud head - which is
    // the exact payload this work exists to remove. The rewrite's own document
    // change bumps `generation` again and schedules the small write moments
    // later; a failed ingest removes the node and does the same. Either way
    // this draft is collectable on the next pass.
    if (containsPendingInlineImageNode(draft.content)) continue;
    out.push({ chatId, draft });
  }
  return out;
}

/**
 * A draft nobody has typed into has nothing to back up, and minting a row for
 * it is not free. `setSelection` - a CARET MOVE alone - mints a `draftId` and
 * bumps `generation`, so merely clicking into an empty composer makes it
 * dirty and publishable; submit then retires the id
 * (`fenceAndDetachSubmittedDraft`) and the next caret move mints another. That
 * is one cloud row per idle composer per host, and every one of them showed up
 * on the landing page as an "Untitled draft" row.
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
 * `revision` on detach: a compare-and-swap on `{chatId, revision}` compares
 * nothing else, so making revisions repeat across sends would let an
 * in-flight write match a LATER draft and erase it. Monotonic is what makes
 * that token safe.
 */
function isNeverTypedEmptyComposerDraft(draft: DraftState): boolean {
  return draft.revision === 0 && isEmptyLandingDraftContent(draft.content);
}

export function dropComposerAbsentFromList(
  hostId: string,
  listedIds: ReadonlySet<string>,
  boundHostByChatId: ReadonlyMap<string, string>,
): void {
  const drafts = useComposerDraftStore.getState().drafts;
  for (const [chatId, draft] of Object.entries(drafts)) {
    if (draft === undefined || draft.draftId === null) continue;
    const boundHostId = boundHostByChatId.get(chatId);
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
  const chatId = findComposerChatIdByDraftId(draftId);
  if (chatId === null) return;
  useComposerDraftStore.setState((state) => {
    const current = ensureDraft(state.drafts, chatId);
    if (current.hostRevision === 0) return state;
    return {
      drafts: {
        ...state.drafts,
        [chatId]: {
          ...current,
          hostRevision: 0,
        },
      },
    };
  });
}

function findComposerDraftById(draftId: string): DraftState | null {
  const chatId = findComposerChatIdByDraftId(draftId);
  if (chatId === null) return null;
  return useComposerDraftStore.getState().drafts[chatId] ?? null;
}

export function findComposerChatIdByDraftId(draftId: string): string | null {
  const drafts = useComposerDraftStore.getState().drafts;
  for (const [chatId, draft] of Object.entries(drafts)) {
    if (draft?.draftId === draftId) return chatId;
  }
  return null;
}

function normalizedDraftId(raw: Record<string, unknown>): string | null {
  return typeof raw.draftId === "string" && raw.draftId.length > 0
    ? raw.draftId
    : null;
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

registerExtraImageRootSource({
  hashes: () => [
    ...collectDraftAnnotationImageHashes(
      useComposerDraftStore.getState().drafts,
    ),
    ...persistedCanvasAnnotationImageHashes(),
  ],
});
