import {
  NEW_CONVERSATION_DRAFTS_KEY as NEW_CONVERSATION_RECORD_KEY,
  parseStampedDraftKey,
  stampDraftKey,
  stateHasUnstampedDrafts,
  stateOwnerlessClaim,
} from "@traycer-clients/shared/draft-entry-operations";
import type { WritePress } from "@/hooks/use-write-press";
import {
  authoredDesktopDraft,
  desktopDraftTakeSource,
  releaseDeletedDraftSlot,
  restoredDesktopDraft,
  staleOwnDraftProjection,
} from "@/lib/persist/draft-take-source";
import {
  claimOwnerlessDraftsOnDesktop,
  currentDraftOwner,
  ownerGatedStateStorage,
  ownerScopedEntries,
  phoneNewConversationDraftStorage,
  type PhoneDraftStorage,
  restoringPhoneDrafts,
  registerDraftOwnerParticipant,
  syncDraftOwnerFromAuth,
} from "@/lib/persist/draft-owner";
import {
  chatRunSettingsSchemaPreUltracode,
  type ChatRunSettingsPreUltracode,
} from "@traycer/protocol/persistence/epic/foundation";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { desktopLandingDraftAdmission } from "@/lib/persist/landing-sends-port";
import type { DraftDocument } from "@traycer/protocol/host";
import { serializeUnstampedMirroredDraft } from "@traycer-clients/shared/landing-send-operations";
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import {
  persistRouted,
  projectRoutedStore,
} from "@/lib/persist/routed-persist";
import {
  preferenceStorage,
  projectDraftRecord,
} from "@/lib/persist/preference-storage";
import {
  draftsServedByMainProcess,
  hydrateWhenDraftRecordServed,
  mirrorNewlyProjectedDrafts,
  sendDraftFieldEdits,
} from "@/lib/persist/desktop-drafts";
import { deserializedEntries } from "@/lib/persist/serialized-entries";
import {
  collectAnnotationImageHashes,
  parseBrowserAnnotationRecords,
  type BrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { appLogger, describeLogError } from "@/lib/logger";
import { isWebApp } from "@/lib/mobile-app";
import { pendingPhoneDraftWrite } from "@/lib/persist/phone-draft-commits";
import {
  phoneDraftRowKey,
  withPhoneComposerWrite,
} from "@/lib/persist/phone-draft-journal";
import {
  recordMapStorageKey,
  recordMapStoragePrefix,
} from "@/lib/persist/keys";
import { registerExtraImageRootSource } from "@/lib/composer/landing-image-budget";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import { useAuthStore } from "@/stores/auth/auth-store";

import { isJsonContent } from "@/lib/editor/prosemirror-json";
import { sameDraftHostContent } from "@/stores/home/landing-draft-content";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import {
  cloudCopyVersion,
  finishCloudDraftCopiesOf,
  isUntouchedCloudText,
  moveCloudDraftCopies,
  readCloudDraftCopies,
  type SavedNewChatDraft,
} from "@/lib/drafts/cloud-draft-copies";
import { mintSendableComposerDraftId } from "@/lib/drafts/draft-ids";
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
import { runSettingsFromDraftEcho } from "@/lib/drafts/draft-write-codec";
import { containsPendingInlineImageNode } from "@/lib/composer/image-atoms";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import {
  notifyDraftLocalDelete,
  notifyDraftLocalEdit,
} from "@/lib/drafts/draft-local-edits";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import { markDraftOnSandbox } from "@/stores/host/in-use-sandboxes";
import {
  mergeLandingDraftWorkspaceFolders,
  parseChatRunSettings,
  parseLandingDraftWorkspaceSnapshot,
  removeLandingDraftWorkspaceFolder,
  sameLandingDraftWorkspace,
  sameNullableChatRunSettings,
  setLandingDraftWorkspacePrimary,
} from "@/stores/home/landing-draft-store";
import { stripBase64ImageNodesWithSelection } from "@/lib/composer/strip-base64-image-nodes";
import {
  parseReturnedSandbox,
  sameStoredReturnedSandbox,
  storeReturnedSandbox,
  type ReturnedSandbox,
  type StoredReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
import type { WorkspaceFolderInfo } from "@/stores/workspace/workspace-folders-store";
import {
  parseNewBotDraftHost,
  type NewBotDraftHost,
} from "@/lib/composer/new-bot-draft-host";

export const createEmptyNewConversationContent = (): JsonContent => ({
  type: "doc",
  content: [{ type: "paragraph" }],
});

export interface NewConversationModalSeed {
  readonly content: JsonContent;
  readonly settings: ChatRunSettings | null;
  readonly workspace: LandingDraftWorkspaceSnapshot;
}

export interface NewConversationModalDraftPatch {
  /** Local capture records belong to their author even when the task is shared. */
  readonly captures?:
    | {
        readonly userId: string;
        readonly records: readonly BrowserAnnotationRecord[];
      }
    | undefined;
  readonly draftEditId?: string | undefined;
  readonly content: JsonContent | null;
  // The editor caret, persisted alongside `content` so a focus round-trip that
  // unmounts + remounts the composer body restores the selection, not just the
  // prompt bytes (the body reseeds `initialSelection` from here on mount).
  readonly selection: { readonly from: number; readonly to: number } | null;
  readonly settings: ChatRunSettings | null;
  readonly workspace: LandingDraftWorkspaceSnapshot | null;
  /**
   * Bumped on every real `setContent` change. A compare-and-swap token for an
   * asynchronous reader that captures it alongside the epicId and only acts on
   * this draft while the revision it captured still matches, so an edit made
   * while that read was in flight is kept.
   */
  readonly revision: number;
  readonly draftId: string | null;
  readonly hostRevision: number;
  /** Who counts `hostRevision` ({@link DraftNumbering}). */
  readonly numberedBy?: "cloud" | undefined;
  /** The draft this one is a copy of, until its first save is acknowledged. */
  readonly supersedes?: string | undefined;
  /** The cloud's revision of `supersedes` that was copied, if known. */
  readonly supersedesRevision?: number | undefined;
  readonly lastTouchedAt: number;
  readonly generation: number;
  readonly syncedGeneration: number;
  /**
   * Display snapshot for the drafts list, recorded by the mounted modal
   * (`setNewChatEpicTitle`). Not on the wire - the epic title comes from the
   * open-epic projector, which exists only for open epics, while the list
   * must name a draft whose epic is closed. `null` until a modal for this
   * epic has mounted.
   */
  readonly epicTitle: string | null;
  /**
   * Host that owns this row, echoed from the host document. `null` until one
   * applies - a modal typed in offline has no owner yet. The drafts list
   * falls back to the epic's bound mirror host (`newChatBoundHostId`) and
   * hides the row when neither answers, since every row action has to name a
   * host client to reach.
   */
  readonly ownerHostId: string | null;
  /**
   * The sandbox a message given back to this draft was going to: the
   * composer stages it again while it holds no pick of its own. Local to
   * this device, like the stage it restores; absent on any other draft.
   */
  readonly returnedSandbox?: StoredReturnedSandbox;
  /** Local to this device: the host this draft keeps; absent while it follows. */
  readonly placedHost?: NewBotDraftHost;
  /**
   * Local to this device: the computer's folders, set aside while the draft
   * is on a sandbox it was moved to by itself, which has none of them. `null`
   * once its document has none; absent when `workspace` is the computer's.
   */
  readonly keptWorkspace?: LandingDraftWorkspaceSnapshot | null;
  /** Local to this device: a draft without it whose settings are set counts as chosen and never moves. */
  readonly accountFollowsDefault?: true;
}

/**
 * Whether another draft has the box, so that a message can't go back into it.
 * Only text, an attachment or a card makes a draft: settings and folders are
 * kept beside a returned message, and a caret can come from autofocus.
 */
export function isNewConversationDraftOccupied(
  draft: NewConversationModalDraftPatch | undefined,
  userId: string | null,
): boolean {
  return (
    draft !== undefined &&
    ((draft.content !== null && !isEmptyLandingDraftContent(draft.content)) ||
      annotationsFor(draft, userId).length > 0)
  );
}

/** Whether the person put anything in the draft, so that it keeps its host. */
export function isNewConversationDraftBegun(
  draft: NewConversationModalDraftPatch | undefined,
  userId: string | null,
): boolean {
  return (
    draft !== undefined &&
    (draft.settings !== null ||
      draft.workspace !== null ||
      (draft.keptWorkspace ?? null) !== null ||
      isNewConversationDraftOccupied(draft, userId))
  );
}

interface NewConversationModalStore {
  readonly draftPatchesByEpicId: Readonly<
    Record<string, NewConversationModalDraftPatch | undefined>
  >;
  /**
   * Records a real document mutation - callers must only invoke this from the
   * editor boundary's document-change signal (never a selection-only echo),
   * so every call unconditionally bumps `revision` without comparing content.
   */
  readonly setContent: (epicId: string, content: JsonContent) => void;
  readonly setSelection: (
    epicId: string,
    selection: { readonly from: number; readonly to: number },
  ) => void;
  /**
   * Drops a remembered caret, for a writer that appended to the END of the
   * draft and wants the composer's `autofocus: "end"` to put the caret after
   * what it added rather than restoring wherever the user last was.
   */
  readonly clearSelection: (epicId: string) => void;
  readonly setSettings: (
    epicId: string,
    settings: ChatRunSettings | null,
  ) => void;
  /**
   * Record the drafts-list display snapshot for an EXISTING patch. Non-
   * dirtying by construction, like `setComposerDraftTitles`: it compares
   * first, writes only that field, and deliberately does NOT go through
   * `mergePatch` (which mints a draft identity and bumps `generation`, so a
   * title write would publish a modal the user never typed in). No-op when
   * this epic has no patch yet; there is nothing to label.
   */
  readonly setNewChatEpicTitle: (
    epicId: string,
    epicTitle: string | null,
  ) => void;
  /**
   * Record the host a write for this epic is being sent to. Non-dirtying for
   * the same reason as the title setter, and for a sharper one: it runs while
   * the mirror is COLLECTING dirty writes, so bumping `generation` there would
   * re-dirty the row the collector is about to mark clean and loop it forever.
   */
  readonly setNewChatOwnerHostId: (epicId: string, hostId: string) => void;
  /** Local and non-dirtying: nothing is published. */
  readonly setAccountFollowsDefault: (epicId: string, follows: boolean) => void;
  // Returns the paths EVICTED by the 50-folder cap (empty when nothing was
  // evicted) so callers can unstage any in-flight worktree intent for them.
  readonly addResolvedFolders: (
    epicId: string,
    seedWorkspace: LandingDraftWorkspaceSnapshot,
    folders: ReadonlyArray<WorkspaceFolderInfo>,
  ) => ReadonlyArray<string>;
  readonly removeFolder: (
    epicId: string,
    seedWorkspace: LandingDraftWorkspaceSnapshot,
    folderKey: string,
  ) => void;
  readonly setPrimaryFolder: (
    epicId: string,
    seedWorkspace: LandingDraftWorkspaceSnapshot,
    folderPath: string,
  ) => void;
  /** `null` drops the modal's own workspace: the draft reads its host's seed again. */
  readonly setWorkspace: (
    epicId: string,
    workspace: LandingDraftWorkspaceSnapshot | null,
  ) => void;
  readonly clearDraft: (epicId: string, press: WritePress | null) => void;
  /**
   * Records, under the signed-in account, or drops the draft's returned
   * sandbox. Not an edit: the draft stays as clean or dirty as it was, and no
   * draft is made for it.
   */
  readonly setReturnedSandbox: (
    epicId: string,
    returned: ReturnedSandbox | StoredReturnedSandbox | null,
  ) => void;
  /** Keeps `host` for the draft, or lets it follow again. Not an edit, and no draft is made for it. */
  readonly setPlacedHost: (
    epicId: string,
    host: NewBotDraftHost | null,
  ) => void;
  /** Sets a computer's folders aside while the draft is on a sandbox, also when it has none. */
  readonly keepWorkspaceAside: (epicId: string) => void;
  /** Puts the folders {@link keepWorkspaceAside} set aside back. */
  readonly restoreKeptWorkspace: (epicId: string) => void;
  readonly resetForTests: () => void;
}

const EMPTY_DRAFT_PATCH: NewConversationModalDraftPatch = {
  content: null,
  selection: null,
  settings: null,
  workspace: null,
  revision: 0,
  draftId: null,
  hostRevision: 0,
  lastTouchedAt: 0,
  generation: 0,
  syncedGeneration: 0,
  epicTitle: null,
  ownerHostId: null,
};

/**
 * Draft ids this window has deleted, so a document still in flight for one
 * cannot re-attach it. The landing store has retirement receipts and the
 * composer store has an identity check; this plane had neither, and a late
 * apply (an upsert or list entry that was awaiting blob reads) would either
 * resurrect a deleted row or - after Delete then Undo - clobber the fresh id
 * the restore minted, leaving the pending delete's ACK to mark the restored
 * content clean and never publish it.
 *
 * Insertion-ordered and capped: a fence only has to outlive the requests that
 * were already in the air.
 */
const RETIRED_NEW_CHAT_DRAFT_IDS_CAP = 256;
const retiredNewChatDraftIds = new Set<string>();

function retireNewChatDraftId(draftId: string): void {
  retiredNewChatDraftIds.delete(draftId);
  retiredNewChatDraftIds.add(draftId);
  for (const id of retiredNewChatDraftIds) {
    if (retiredNewChatDraftIds.size <= RETIRED_NEW_CHAT_DRAFT_IDS_CAP) break;
    retiredNewChatDraftIds.delete(id);
  }
}

// Merge a partial patch onto the epic's current draft (seeded from
// EMPTY_DRAFT_PATCH on first touch). Single writer behind every `set*` reducer.
const mergePatch = (
  prior: NewConversationModalDraftPatch,
  partial: Partial<NewConversationModalDraftPatch>,
  bumpRevision: boolean,
): {
  readonly patch: NewConversationModalDraftPatch;
  readonly draftId: string;
} => {
  // A recovery starts its own document. Carry the caret slot's revision,
  // but never a prior route, host frontier or sandbox.
  const current = partial.draftId
    ? {
        ...EMPTY_DRAFT_PATCH,
        revision: prior.revision,
        epicTitle: prior.epicTitle,
      }
    : prior;
  const draftId =
    partial.draftId ?? current.draftId ?? mintSendableComposerDraftId();
  return {
    draftId,
    patch: {
      ...current,
      ...partial,
      draftId,
      lastTouchedAt: Date.now(),
      generation: current.generation + 1,
      revision: bumpRevision ? current.revision + 1 : current.revision,
    },
  };
};

/** The drafts' record: in Local Storage, and on the desktop routed to the main process. */
export const NEW_CONVERSATION_DRAFTS_KEY = persistKey(
  STORE_KEYS.newConversationDraft,
);

/**
 * On the desktop the main process keeps the drafts, each epic's patch
 * serialized on its own so a draft is kept whatever its document's depth.
 * Decided once, before any store loads; the web and the phone keep Local
 * Storage.
 */
const draftsOnDesktop = draftsServedByMainProcess();

/**
 * Removes an epic's draft from the desktop record by name: a persist
 * write's diff never removes one, so a draft another read dropped from
 * memory stays saved.
 */
function sendDraftRemoval(epicId: string): void {
  if (!draftsOnDesktop) return;
  const owner = currentDraftOwner();
  if (owner === null) return;
  sendDraftFieldEdits(NEW_CONVERSATION_DRAFTS_KEY, [
    {
      kind: "delete",
      path: ["draftPatchesByEpicId", stampDraftKey(owner, epicId)],
    },
  ]);
}

let phoneStorage: PhoneDraftStorage | null = null;

function keepPendingModalEdits(
  current: NewConversationModalStore["draftPatchesByEpicId"],
  drafts: Record<string, NewConversationModalDraftPatch | undefined>,
  raw: Record<string, unknown>,
) {
  const pending = new Set<string>();
  if (draftsOnDesktop || !restoringPhoneDrafts()) return pending;
  // A conditional removal can lose to a newer journaled document.
  for (const row of Object.values(drafts)) {
    if (row?.draftId) retiredNewChatDraftIds.delete(row.draftId);
  }
  for (const [key, held] of Object.entries(current)) {
    if (held === undefined) continue;
    if (held.content !== null && containsPendingInlineImageNode(held.content))
      pending.add(key);
    else if (JSON.stringify(raw[key]) !== JSON.stringify(persistedPatch(held)))
      continue;
    drafts[key] = held;
  }
  return pending;
}

function savedNewChatRows(
  patches: NewConversationModalStore["draftPatchesByEpicId"],
  owner: string,
) {
  return {
    draftPatchesByEpicId: Object.fromEntries(
      Object.entries(patches).flatMap(([epicId, patch]) =>
        patch === undefined
          ? []
          : [
              [
                stampDraftKey(owner, epicId),
                serializedOnDesktop(persistedPatch(patch)),
              ],
            ],
      ),
    ),
  };
}

export const useNewConversationModalStore = create<NewConversationModalStore>()(
  persistRouted(
    (set, get) => ({
      draftPatchesByEpicId: {},
      setContent: (epicId, content) => {
        notifyDraftLocalEdit(applyNewChatLocalPatch(epicId, { content }, true));
      },
      setSelection: (epicId, selection) => {
        placeNewChatCaret(epicId, selection);
      },
      clearSelection: (epicId) => {
        placeNewChatCaret(epicId, null);
      },
      setSettings: (epicId, settings) => {
        const current = get().draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
        if (sameNullableChatRunSettings(current.settings, settings)) return;
        notifyDraftLocalEdit(
          applyNewChatLocalPatch(epicId, { settings }, false),
        );
      },
      setNewChatEpicTitle: (epicId, epicTitle) => {
        set((state) => {
          const current = state.draftPatchesByEpicId[epicId];
          if (current === undefined || current.epicTitle === epicTitle) {
            return state;
          }
          return {
            draftPatchesByEpicId: {
              ...state.draftPatchesByEpicId,
              [epicId]: { ...current, epicTitle },
            },
          };
        });
      },
      setAccountFollowsDefault: (epicId, follows) => {
        set((state) => {
          const current = state.draftPatchesByEpicId[epicId];
          if (
            current === undefined ||
            (current.accountFollowsDefault === true) === follows
          ) {
            return state;
          }
          const { accountFollowsDefault: _previous, ...rest } = current;
          return {
            draftPatchesByEpicId: {
              ...state.draftPatchesByEpicId,
              [epicId]: follows
                ? { ...rest, accountFollowsDefault: true }
                : rest,
            },
          };
        });
      },
      setNewChatOwnerHostId: (epicId, hostId) => {
        set((state) => {
          const current = state.draftPatchesByEpicId[epicId];
          if (current === undefined || current.ownerHostId === hostId) {
            return state;
          }
          return {
            draftPatchesByEpicId: {
              ...state.draftPatchesByEpicId,
              [epicId]: { ...current, ownerHostId: hostId },
            },
          };
        });
      },
      addResolvedFolders: (epicId, seedWorkspace, folders) => {
        const current = get().draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
        const beforeWorkspace = current.workspace ?? seedWorkspace;
        const workspace = mergeLandingDraftWorkspaceFolders(
          beforeWorkspace,
          folders,
        );
        // A merge that adds nothing (every folder already staged) evicts
        // nothing either, so there is no work and no patch - unless the draft
        // has no workspace of its own yet: the first workspace gesture writes
        // the seed through, so the mirror carries the folders the user is
        // looking at rather than `null`.
        if (
          current.workspace !== null &&
          sameLandingDraftWorkspace(beforeWorkspace, workspace)
        ) {
          return [];
        }
        notifyDraftLocalEdit(
          applyNewChatLocalPatch(epicId, { workspace }, false),
        );
        const afterSet = new Set(workspace.folders);
        return beforeWorkspace.folders.filter((path) => !afterSet.has(path));
      },
      removeFolder: (epicId, seedWorkspace, folderKey) => {
        const current = get().draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
        const before = current.workspace ?? seedWorkspace;
        const workspace = removeLandingDraftWorkspaceFolder(before, folderKey);
        if (
          current.workspace !== null &&
          sameLandingDraftWorkspace(before, workspace)
        ) {
          return;
        }
        notifyDraftLocalEdit(
          applyNewChatLocalPatch(epicId, { workspace }, false),
        );
      },
      setPrimaryFolder: (epicId, seedWorkspace, folderPath) => {
        const current = get().draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
        const before = current.workspace ?? seedWorkspace;
        const workspace = setLandingDraftWorkspacePrimary(before, folderPath);
        if (
          current.workspace !== null &&
          sameLandingDraftWorkspace(before, workspace)
        ) {
          return;
        }
        notifyDraftLocalEdit(
          applyNewChatLocalPatch(epicId, { workspace }, false),
        );
      },
      setWorkspace: (epicId, workspace) => {
        const current = get().draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
        if (current.workspace === workspace) return;
        notifyDraftLocalEdit(
          applyNewChatLocalPatch(epicId, { workspace }, false),
        );
      },
      clearDraft: (epicId, press) => {
        const removed = get().draftPatchesByEpicId[epicId];
        const id = removed?.draftId ?? null;
        if (id !== null) {
          retireNewChatDraftId(id);
          const owner = isWebApp() ? currentDraftOwner() : null;
          if (owner !== null) finishCloudDraftCopiesOf(owner, id);
        }
        set((state) => {
          const { [epicId]: _removed, ...draftPatchesByEpicId } =
            state.draftPatchesByEpicId;
          return { draftPatchesByEpicId };
        });
        markDraftOnSandbox(epicId, null);
        sendDraftRemoval(epicId);
        // Keep the route after removal so the host waits for local persistence.
        if (id !== null) notifyDraftLocalDelete({ draftId: id, epicId }, press);
      },
      setReturnedSandbox: (epicId, given) => {
        // Its stage names the sandbox; the draft keeps no host of its own.
        if (given !== null) markDraftOnSandbox(epicId, null);
        set((state) => {
          const current = state.draftPatchesByEpicId[epicId];
          const returned = given === null ? null : storeReturnedSandbox(given);
          if (
            current === undefined ||
            sameStoredReturnedSandbox(current.returnedSandbox ?? null, returned)
          )
            return state;
          const { returnedSandbox: _previous, placedHost, ...rest } = current;
          return {
            draftPatchesByEpicId: {
              ...state.draftPatchesByEpicId,
              [epicId]:
                returned === null
                  ? { ...rest, ...(placedHost && { placedHost }) }
                  : { ...rest, returnedSandbox: returned },
            },
          };
        });
      },
      setPlacedHost: (epicId, host) => {
        const current = get().draftPatchesByEpicId[epicId];
        if (
          current === undefined ||
          (current.placedHost?.hostId === host?.hostId &&
            current.placedHost?.chosenBy === host?.chosenBy)
        )
          return;
        const { placedHost: _previous, ...rest } = current;
        set((state) => ({
          draftPatchesByEpicId: {
            ...state.draftPatchesByEpicId,
            [epicId]: host === null ? rest : { ...rest, placedHost: host },
          },
        }));
        markDraftOnSandbox(epicId, host?.hostId ?? null);
      },
      keepWorkspaceAside: (epicId) => {
        const draft = get().draftPatchesByEpicId[epicId];
        if (draft === undefined || draft.keptWorkspace !== undefined) return;
        moveNewChatFolders(epicId, {
          ...draft,
          workspace: null,
          keptWorkspace: draft.workspace,
        });
      },
      restoreKeptWorkspace: (epicId) => {
        const draft = get().draftPatchesByEpicId[epicId];
        if (draft?.keptWorkspace === undefined) return;
        const { keptWorkspace, ...rest } = draft;
        moveNewChatFolders(epicId, { ...rest, workspace: keptWorkspace });
      },
      resetForTests: () => {
        retiredNewChatDraftIds.clear();
        set({ draftPatchesByEpicId: {} });
      },
    }),
    {
      ...basePersistOptions(NEW_CONVERSATION_DRAFTS_KEY),
      storage: createJSONStorage(() => {
        if (draftsOnDesktop) return ownerGatedStateStorage(preferenceStorage);
        phoneStorage = phoneNewConversationDraftStorage(window.localStorage);
        return phoneStorage;
      }),
      // Same serialization boundary as the landing store's: a paste's
      // still-pending base64 node never reaches localStorage, while a
      // hash-only node (whose bytes are durably stored) always survives.
      partialize: (state) => {
        const owner =
          phoneStorage === null
            ? currentDraftOwner()
            : phoneStorage.projectionOwner();
        if (owner === null) return { draftPatchesByEpicId: {} };
        return savedNewChatRows(state.draftPatchesByEpicId, owner);
      },
      // Rebuilt field by field, like the composer store's: the JSON crossing
      // this boundary is untrusted, and one malformed `content` would throw
      // wherever the drafts list flattens it to a preview.
      //
      // `hostRevision` / `generation` / `syncedGeneration` / `draftId` are
      // persisted AS WRITTEN rather than re-dirtied: a reload that marked
      // every clean row dirty would re-publish rows the host already holds.
      merge: (persistedState, currentState) => {
        const owner = currentDraftOwner();
        if (owner === null) {
          return { ...currentState, draftPatchesByEpicId: {} };
        }
        if (!isRecord(persistedState)) return currentState;
        if (phoneStorage?.keepUnsaved()) return currentState;
        maybeClaimDesktopNewChatDrafts(persistedState, owner);
        if (!isRecord(persistedState.draftPatchesByEpicId)) return currentState;
        const scopedRaw = ownerScopedEntries(
          persistedState.draftPatchesByEpicId,
          owner,
        );
        const rawPatches = draftsOnDesktop
          ? deserializedEntries(scopedRaw)
          : scopedRaw;
        if (!isRecord(rawPatches)) return currentState;
        const draftPatchesByEpicId: Record<
          string,
          NewConversationModalDraftPatch | undefined
        > = {};
        for (const [epicId, raw] of Object.entries(rawPatches)) {
          const parsed = parsePersistedNewChatPatch(raw);
          if (parsed !== null) draftPatchesByEpicId[epicId] = parsed;
        }
        const pending = keepPendingModalEdits(
          currentState.draftPatchesByEpicId,
          draftPatchesByEpicId,
          scopedRaw,
        );
        phoneStorage?.hydrated(
          savedNewChatRows(draftPatchesByEpicId, owner),
          null,
          pending,
        );
        return {
          ...currentState,
          draftPatchesByEpicId: {
            ...draftPatchesByEpicId,
            ...patchesServedAsHeld(
              { draftPatchesByEpicId: scopedRaw },
              currentState.draftPatchesByEpicId,
            ),
            ...patchesPreservedOverStaleOwnProjection(
              draftPatchesByEpicId,
              currentState.draftPatchesByEpicId,
            ),
          },
        };
      },
    },
  ),
);

const NO_ANNOTATIONS: readonly BrowserAnnotationRecord[] = [];

function annotationsFor(
  patch: NewConversationModalDraftPatch | undefined,
  userId: string | null,
): readonly BrowserAnnotationRecord[] {
  const captures = patch?.captures;
  return captures !== undefined && captures.userId === userId
    ? captures.records
    : NO_ANNOTATIONS;
}

export function readNewConversationAnnotations(epicId: string) {
  return annotationsFor(
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId],
    signedInUserId(),
  );
}

export function useNewConversationAnnotations(epicId: string) {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  return useNewConversationModalStore((state) =>
    annotationsFor(state.draftPatchesByEpicId[epicId], userId),
  );
}

/** Folders set aside are the draft's too, so the two go together. */
function pickedFolders(
  picked: NewConversationModalDraftPatch | undefined,
): Pick<NewConversationModalDraftPatch, "workspace" | "keptWorkspace"> {
  if (picked === undefined) return { workspace: null };
  const { workspace, keptWorkspace } = picked;
  return keptWorkspace === undefined
    ? { workspace }
    : { workspace, keptWorkspace };
}

/** Keep the prompt, captures and settings in one journal operation. A
 * restart must never mistake a partially restored message for a new draft. */
export function restorePhoneNewChat(
  epicId: string,
  message: {
    readonly draftId: string;
    readonly content: JsonContent;
    readonly settings: ChatRunSettings;
    readonly accountFollowsDefault?: true;
    /** What the person picked in the box since the Send: it stays. */
    readonly picked: NewConversationModalDraftPatch | undefined;
    readonly captures: NewConversationModalDraftPatch["captures"];
    readonly destination: ReturnedSandbox | null;
  },
): void {
  const { content, picked, captures, destination } = message;
  const pickedSettings = picked?.settings ?? null;
  const accountFollowsDefault =
    pickedSettings !== null
      ? picked?.accountFollowsDefault === true
      : message.accountFollowsDefault === true;
  const draftId = applyNewChatLocalPatch(
    epicId,
    {
      draftId: message.draftId,
      content,
      settings: pickedSettings ?? message.settings,
      ...(accountFollowsDefault
        ? { accountFollowsDefault: true as const }
        : {}),
      ...pickedFolders(picked),
      captures,
      selection: null,
      ...(destination === null
        ? picked?.placedHost && { placedHost: picked.placedHost }
        : { returnedSandbox: storeReturnedSandbox(destination) }),
    },
    true,
  );
  if (destination !== null) markDraftOnSandbox(epicId, null);
  notifyDraftLocalEdit(draftId);
  const pickedId = picked?.draftId ?? null;
  if (pickedId === null || pickedId === draftId) return;
  // The message has another id than the pick, which would stay on its computer.
  retireNewChatDraftId(pickedId);
  notifyDraftLocalDelete({ draftId: pickedId, epicId }, null);
}

export function setNewConversationAnnotations(
  epicId: string,
  userId: string,
  records: readonly BrowserAnnotationRecord[],
): void {
  if (signedInUserId() !== userId) return;
  const patch =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  if (records.length === 0 && annotationsFor(patch, userId).length === 0)
    return;
  notifyDraftLocalEdit(
    applyNewChatLocalPatch(
      epicId,
      {
        content: patch?.content ?? createEmptyNewConversationContent(),
        captures: records.length === 0 ? undefined : { userId, records },
      },
      true,
    ),
  );
  // Not when a send clears them: an announced empty draft would replace text
  // another window has typed since.
  if (records.length > 0) recordNewChatAuthoredEdit(epicId);
}

/**
 * Puts a message that was not sent back in the task's draft on the desktop and
 * answers whether the draft took it. Newer text there wins, a sibling window's
 * that this window has not heard of yet included.
 */
export function giveBackToNewChat(
  epicId: string,
  content: JsonContent,
  captures: NewConversationModalDraftPatch["captures"],
): boolean {
  const { draftPatchesByEpicId } = useNewConversationModalStore.getState();
  const before = draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
  const { draftId, patch } = mergePatch(
    before,
    { content, captures, selection: null },
    true,
  );
  const answer = restoredDesktopDraft(
    { kind: "new-chat", key: epicId },
    { ...persistedPatch(patch), draftId },
    before.draftId === null
      ? { kind: "empty" }
      : {
          kind: "row",
          draftId: before.draftId,
          editId: before.draftEditId ?? null,
        },
    null,
  );
  if (answer.kind !== "restored") return false;
  useNewConversationModalStore.setState((state) => ({
    draftPatchesByEpicId: {
      ...state.draftPatchesByEpicId,
      [epicId]: {
        ...patch,
        draftId: answer.draftId,
        draftEditId: answer.editId,
      },
    },
  }));
  notifyDraftLocalEdit(answer.draftId);
  return true;
}

registerExtraImageRootSource({
  hashes: () =>
    Object.values(
      useNewConversationModalStore.getState().draftPatchesByEpicId,
    ).flatMap((patch) =>
      collectAnnotationImageHashes(patch?.captures?.records ?? []),
    ),
});

/** A patch as the record keeps it: its settings in their stored shape. */
type PersistedDraftPatch = Omit<NewConversationModalDraftPatch, "settings"> & {
  readonly settings: ChatRunSettingsPreUltracode | null;
};

/**
 * A patch as the record keeps it. Same serialization boundary as the landing
 * store's: a paste's still-pending base64 node never reaches storage, while a
 * hash-only node (whose bytes are durably stored) always survives.
 */
export function newChatDraftTakeSource(
  epicId: string,
  patch: NewConversationModalDraftPatch,
) {
  return desktopDraftTakeSource(
    { kind: "new-chat", key: epicId },
    patch.draftId,
    { ...persistedPatch(patch) },
  );
}

export function recordNewChatAuthoredEdit(epicId: string): void {
  const patch =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  if (patch === undefined) return;
  const draftEditId =
    authoredDesktopDraft(
      { kind: "new-chat", key: epicId },
      patch.draftId,
      {
        ...persistedPatch(patch),
      },
      undefined,
    )?.draftEditId ?? null;
  if (draftEditId !== null)
    useNewConversationModalStore.setState((state) => ({
      draftPatchesByEpicId: {
        ...state.draftPatchesByEpicId,
        [epicId]: { ...patch, draftEditId },
      },
    }));
}

/**
 * The account's drafts in "new agent" boxes, as the website saved them: what
 * every tab agrees on. `null` while this tab does not hold `userId`'s.
 */
export function savedNewChatDrafts(
  userId: string,
): ReadonlyArray<SavedNewChatDraft> | null {
  if (
    !isWebApp() ||
    currentDraftOwner() !== userId ||
    !useNewConversationModalStore.persist.hasHydrated()
  )
    return null;
  const prefix = recordMapStoragePrefix(
    recordMapStorageKey(NEW_CONVERSATION_DRAFTS_KEY, userId),
  );
  const drafts: SavedNewChatDraft[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key?.startsWith(prefix) !== true) continue;
    for (const [stamped, raw] of savedNewChatEntries(key)) {
      const epicId = parseStampedDraftKey(stamped)?.key;
      const saved =
        epicId === undefined ? null : savedNewChatDraft(epicId, raw);
      if (saved !== null) drafts.push(saved);
    }
  }
  return drafts;
}

/** The boxes in one storage row. A row of the save queue has none. */
function savedNewChatEntries(key: string): ReadonlyArray<[string, unknown]> {
  try {
    const row: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    const state = isRecord(row) ? row.state : null;
    const patches = isRecord(state) ? state.draftPatchesByEpicId : null;
    return isRecord(patches) ? Object.entries(patches) : [];
  } catch (error) {
    appLogger.warn("[new-chat-draft] a stored draft could not be read", {
      error: describeLogError(error),
    });
    return [];
  }
}

function savedNewChatDraft(
  epicId: string,
  raw: unknown,
): SavedNewChatDraft | null {
  const patch = parsePersistedNewChatPatch(raw);
  if (patch === null || patch.draftId === null || patch.content === null)
    return null;
  return { epicId, draftId: patch.draftId, content: patch.content, patch };
}

export function newChatBoxHasWork(
  patch: NewConversationModalDraftPatch,
): boolean {
  return (
    (patch.content !== null && !isEmptyLandingDraftContent(patch.content)) ||
    (patch.captures?.records.length ?? 0) > 0
  );
}

/**
 * Whether this tab knows the saved row of task `epicId`. Nothing tells a tab
 * that another one wrote it, and a write over a row it does not know is put
 * aside as a second draft. `justRead`: a row without text is read, but not kept.
 */
function knowsNewChatRow(epicId: string, justRead: boolean): boolean {
  const owner = currentDraftOwner();
  if (owner === null) return false;
  const rows = savedNewChatEntries(
    phoneDraftRowKey(
      NEW_CONVERSATION_DRAFTS_KEY,
      owner,
      "draftPatchesByEpicId",
      stampDraftKey(owner, epicId),
    ),
  );
  const held =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  const saved = parsePersistedNewChatPatch(rows.at(0)?.[1]);
  const shown =
    held === undefined
      ? null
      : parsePersistedNewChatPatch(persistedPatch(held));
  return (
    JSON.stringify(saved) === JSON.stringify(shown) &&
    (justRead || (rows.length === 0) === (held === undefined))
  );
}

/**
 * Makes this tab show what is saved for the "new agent" box of task `epicId`.
 * False while it cannot: a box is open, or something here is not saved yet.
 */
export function catchUpNewChatBox(epicId: string): boolean {
  if (knowsNewChatRow(epicId, false)) return true;
  const { draftPatchesByEpicId } = useNewConversationModalStore.getState();
  if (
    useNewConversationModalOpenStore.getState().request !== null ||
    Object.values(draftPatchesByEpicId).some(
      (patch) =>
        patch !== undefined &&
        ((patch.draftId !== null &&
          pendingPhoneDraftWrite(patch.draftId) !== null) ||
          (patch.content !== null &&
            containsPendingInlineImageNode(patch.content))),
    )
  )
    return false;
  projectDraftRecord(NEW_CONVERSATION_DRAFTS_KEY, () => {
    void useNewConversationModalStore.persist.rehydrate();
  });
  return knowsNewChatRow(epicId, true);
}

/** The box holds a draft from the cloud that nobody has edited since. */
function newChatBoxShowsCopy(
  epicId: string,
  patch: NewConversationModalDraftPatch | undefined,
): boolean {
  const owner = isWebApp() ? currentDraftOwner() : null;
  if (owner === null || patch?.generation !== 1) return false;
  const saved = savedForm(epicId, patch);
  return (
    saved !== null &&
    readCloudDraftCopies(owner).some(
      (copy) =>
        copy.draftId === saved.draftId &&
        copy.savedVersion ===
          cloudCopyVersion({
            content: saved.content,
            settings: saved.patch.settings,
          }),
    )
  );
}

/**
 * Takes an unedited draft from the cloud out of the box again. Its copy then
 * waits for the box as before.
 */
export function putBackNewChatCopy(epicId: string): boolean {
  const { draftPatchesByEpicId } = useNewConversationModalStore.getState();
  if (!newChatBoxShowsCopy(epicId, draftPatchesByEpicId[epicId])) return false;
  useNewConversationModalStore.setState((state) => {
    const { [epicId]: _removed, ...rest } = state.draftPatchesByEpicId;
    return { draftPatchesByEpicId: rest };
  });
  return true;
}

/**
 * Whether the "new agent" box of task `epicId` can take another draft. Not
 * while it is open and the person has just erased what was in it.
 */
export function newChatBoxIsFree(epicId: string): boolean {
  const held =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  return (
    held === undefined ||
    (!newChatBoxHasWork(held) &&
      (held.content === null ||
        useNewConversationModalOpenStore.getState().request?.epicId !== epicId))
  );
}

/**
 * Puts a draft from the cloud in the "new agent" box of task `epicId`: an empty
 * one, or one that still shows exactly `over`. `draftId` is a new one, so a tab
 * that still shows the text before cannot write over it. Answers what is saved,
 * or `null` when the box holds something else.
 */
export function fillNewChatBox(
  epicId: string,
  over: SavedNewChatDraft | null,
  draftId: string,
  cloud: Pick<
    NewConversationModalDraftPatch,
    "content" | "selection" | "settings"
  >,
): SavedNewChatDraft | null {
  const held =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  const free =
    over === null
      ? newChatBoxIsFree(epicId)
      : held !== undefined &&
        held.draftId === over.draftId &&
        pendingPhoneDraftWrite(over.draftId) === null &&
        JSON.stringify(savedForm(epicId, held)?.content) ===
          JSON.stringify(over.content);
  if (!free) return null;
  // The person erased the text of the draft that this one replaces.
  const owner = currentDraftOwner();
  if (over === null && owner !== null && typeof held?.draftId === "string")
    finishCloudDraftCopiesOf(owner, held.draftId);
  // As a projection, so that an open box shows it.
  projectDraftRecord(NEW_CONVERSATION_DRAFTS_KEY, () => {
    applyNewChatLocalPatch(
      epicId,
      {
        draftId,
        content: cloud.content,
        selection: cloud.selection,
        settings:
          over === null
            ? (held?.settings ?? cloud.settings)
            : (cloud.settings ?? over.patch.settings),
        workspace: held?.workspace ?? null,
        captures: held?.captures,
      },
      true,
    );
  });
  notifyDraftLocalEdit(draftId);
  const filled =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  return filled === undefined ? null : savedForm(epicId, filled);
}

function savedForm(
  epicId: string,
  patch: NewConversationModalDraftPatch,
): SavedNewChatDraft | null {
  return savedNewChatDraft(epicId, persistedPatch(patch));
}

/**
 * Call it before main is asked to put a message back: main decides by the
 * draft it holds, and the last keys and picks here may not be in it. This
 * window can still show the draft the message left in, `sentDraftId`, which
 * must not be saved again.
 */
export function recordNewChatEditsSinceSend(
  epicId: string,
  userId: string | null,
  sentDraftId: string | null,
): void {
  const draft =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  if (draft === undefined || draft.draftId === sentDraftId) return;
  if (
    isNewConversationDraftBegun(draft, userId) ||
    draft.keptWorkspace !== undefined ||
    draft.placedHost !== undefined
  )
    recordNewChatAuthoredEdit(epicId);
}

function persistedPatch(
  patch: NewConversationModalDraftPatch,
): PersistedDraftPatch {
  return {
    ...patch,
    settings:
      patch.settings === null
        ? null
        : chatRunSettingsSchemaPreUltracode.parse(patch.settings),
    // Fourth seam of the same class: the caret travels with the strip.
    // `selection` is persisted here so a focus round-trip can restore it, and
    // a removed pending image node shifts every position after it.
    ...(patch.content === null
      ? {}
      : stripBase64ImageNodesWithSelection(patch.content, patch.selection)),
  };
}

/**
 * The patches this window holds whose saved copy is its own write of them, on
 * the desktop. A read that comes after this window started writing (the
 * record became known late) keeps those as held, since only memory has a
 * pasted image still pending and the caret around it.
 */
function patchesServedAsHeld(
  persistedState: Record<string, unknown>,
  held: Partial<Record<string, NewConversationModalDraftPatch>>,
): Partial<Record<string, NewConversationModalDraftPatch>> {
  const kept: Partial<Record<string, NewConversationModalDraftPatch>> = {};
  const saved = persistedState.draftPatchesByEpicId;
  if (!draftsOnDesktop || !isRecord(saved)) return kept;
  for (const [epicId, patch] of Object.entries(held)) {
    if (patch === undefined) continue;
    if (
      serializeUnstampedMirroredDraft(saved[epicId]) ===
      serializeUnstampedMirroredDraft(JSON.stringify(persistedPatch(patch)))
    ) {
      kept[epicId] = patch;
    }
  }
  return kept;
}

function patchesPreservedOverStaleOwnProjection(
  persisted: Partial<Record<string, NewConversationModalDraftPatch>>,
  held: Partial<Record<string, NewConversationModalDraftPatch>>,
): Partial<Record<string, NewConversationModalDraftPatch>> {
  const kept: Partial<Record<string, NewConversationModalDraftPatch>> = {};
  if (!draftsOnDesktop) return kept;
  for (const [epicId, current] of Object.entries(held)) {
    if (current === undefined) continue;
    const incoming = persisted[epicId];
    if (incoming === undefined) continue;
    const stale = staleOwnDraftProjection(
      { kind: "new-chat", key: epicId },
      current,
      incoming,
    );
    if (stale === null) continue;
    kept[epicId] =
      current.draftId === stale.draftId
        ? current
        : {
            ...current,
            draftId: stale.draftId,
            draftEditId: stale.draftEditId,
            hostRevision: 0,
            syncedGeneration: 0,
            generation: Math.max(1, current.generation),
          };
  }
  return kept;
}

/** A patch as the record keeps it: serialized on the desktop (`draftsOnDesktop`). */
function serializedOnDesktop<T>(patch: T): T | string {
  return draftsOnDesktop ? JSON.stringify(patch) : patch;
}

// An account change projects the incoming account's rows on every runtime, so
// an open dialog takes the same reset a served record gives it.
registerDraftOwnerParticipant(NEW_CONVERSATION_RECORD_KEY, {
  resetMemory: () => {
    projectDraftRecord(NEW_CONVERSATION_DRAFTS_KEY, () => {
      projectRoutedStore(NEW_CONVERSATION_DRAFTS_KEY, () => {
        retiredNewChatDraftIds.clear();
        useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
      });
    });
  },
  rehydrate: () => {
    projectDraftRecord(NEW_CONVERSATION_DRAFTS_KEY, () => {
      void useNewConversationModalStore.persist.rehydrate();
    });
  },
});

if (draftsOnDesktop) {
  useNewConversationModalStore.subscribe((next, previous) => {
    mirrorNewlyProjectedDrafts(
      NEW_CONVERSATION_DRAFTS_KEY,
      previous.draftPatchesByEpicId,
      next.draftPatchesByEpicId,
    );
  });
  hydrateWhenDraftRecordServed(NEW_CONVERSATION_DRAFTS_KEY, () => {
    void useNewConversationModalStore.persist.rehydrate();
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseNewChatSelection(
  value: unknown,
): NewConversationModalDraftPatch["selection"] {
  if (!isRecord(value)) return null;
  const { from, to } = value;
  if (
    typeof from !== "number" ||
    typeof to !== "number" ||
    !Number.isFinite(from) ||
    !Number.isFinite(to)
  ) {
    return null;
  }
  return { from, to };
}

// `null` is meaningful here - "this modal has no workspace of its own yet, use
// the seed" - so it must survive the round trip rather than collapsing to the
// empty snapshot the way an unparsable record does.
function parsePersistedWorkspace(
  value: unknown,
): LandingDraftWorkspaceSnapshot | null {
  if (value === null || value === undefined) return null;
  return parseLandingDraftWorkspaceSnapshot(value);
}

function parseNullableId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

function sameNewChatSelection(
  left: NewConversationModalDraftPatch["selection"],
  right: NewConversationModalDraftPatch["selection"],
): boolean {
  if (left === null || right === null) return left === right;
  return left.from === right.from && left.to === right.to;
}

/**
 * A caret move is not an edit: it mints no identity and never dirties the
 * draft, so it cannot outrank the host's later documents and deletes. The
 * caret reaches the host with the next content edit.
 */
function placeNewChatCaret(
  epicId: string,
  selection: NewConversationModalDraftPatch["selection"],
): void {
  const current =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId] ??
    EMPTY_DRAFT_PATCH;
  if (sameNewChatSelection(current.selection, selection)) return;
  useNewConversationModalStore.setState((state) => {
    return {
      draftPatchesByEpicId: {
        ...state.draftPatchesByEpicId,
        [epicId]: { ...current, selection, lastTouchedAt: Date.now() },
      },
    };
  });
}

function applyNewChatLocalPatch(
  epicId: string,
  partial: Partial<NewConversationModalDraftPatch>,
  bumpRevision: boolean,
): string {
  let draftId = "";
  useNewConversationModalStore.setState((state) => {
    const merged = mergePatch(
      state.draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH,
      partial,
      bumpRevision,
    );
    draftId = merged.draftId;
    return {
      draftPatchesByEpicId: {
        ...state.draftPatchesByEpicId,
        [epicId]: merged.patch,
      },
    };
  });
  return draftId;
}

/**
 * The folders a draft's host document carries: a computer's, also while they
 * are set aside. A sandbox's own stay on this device.
 */
export function newChatDocumentWorkspace(
  draft: Pick<NewConversationModalDraftPatch, "workspace" | "keptWorkspace">,
): LandingDraftWorkspaceSnapshot | null {
  return draft.keptWorkspace === undefined
    ? draft.workspace
    : draft.keptWorkspace;
}

/**
 * Not an edit: {@link newChatDocumentWorkspace} stays the same, and a draft
 * counted as edited here would win over newer text from its host.
 */
function moveNewChatFolders(
  epicId: string,
  draft: NewConversationModalDraftPatch,
): void {
  useNewConversationModalStore.setState((state) => ({
    draftPatchesByEpicId: { ...state.draftPatchesByEpicId, [epicId]: draft },
  }));
}

/** Undo: a deleted draft's folders as it had them, in use and set aside. */
export function restoreNewChatFolders(
  epicId: string,
  deleted: Pick<NewConversationModalDraftPatch, "workspace" | "keptWorkspace">,
): void {
  const { workspace, keptWorkspace } = deleted;
  if (workspace === null && keptWorkspace === undefined) return;
  notifyDraftLocalEdit(
    applyNewChatLocalPatch(
      epicId,
      {
        workspace,
        ...(keptWorkspace === undefined ? {} : { keptWorkspace }),
      },
      false,
    ),
  );
}

/** Where a host document's folders go: aside while the draft's own are. */
function foldersFromNewChatDocument(
  draft: NewConversationModalDraftPatch,
  workspace: LandingDraftWorkspaceSnapshot | null,
): Pick<NewConversationModalDraftPatch, "workspace" | "keptWorkspace"> {
  return draft.keptWorkspace === undefined
    ? { workspace }
    : { workspace: draft.workspace, keptWorkspace: workspace };
}

export function newChatDraftIsDirty(draftId: string): boolean {
  const found = findNewChatByDraftId(draftId);
  if (found === null) return false;
  return found.patch.generation > found.patch.syncedGeneration;
}

export function newChatDraftRememberSynced(
  draftId: string,
  hostRevision: number,
  collectedGeneration: number,
  numberedBy: DraftNumbering["numberedBy"],
): void {
  const found = findNewChatByDraftId(draftId);
  if (found === null) return;
  const { patch } = found;
  if (
    patch.hostRevision === hostRevision &&
    patch.numberedBy === numberedBy &&
    patch.syncedGeneration === patch.generation
  )
    return;
  useNewConversationModalStore.setState((state) => {
    const current = state.draftPatchesByEpicId[found.epicId];
    if (current === undefined) return state;
    return {
      draftPatchesByEpicId: {
        ...state.draftPatchesByEpicId,
        [found.epicId]: {
          ...withoutOwnEchoProofWhenClamped(current, hostRevision, numberedBy),
          // Never backward. This field IS the frontier
          // `applyNewChatHostDocument` fences on, and the store cannot check
          // the ordering of what reaches it: the session's held revision is
          // not monotonic across a reconnect, so a stale `drafts.list` can
          // reset it below what is installed and an acknowledgement then
          // carries the lower number through. Scoped by draft id alone,
          // which is exactly how that fence identifies a line too - this
          // patch carries no owner. If new-chat ever gains cross-host
          // re-adoption, the fence and this clamp need the owner together.
          hostRevision: continuesDraftNumbering(current, { numberedBy })
            ? Math.max(current.hostRevision, hostRevision)
            : hostRevision,
          numberedBy,
          supersedes: hostRevision > 0 ? undefined : current.supersedes,
          syncedGeneration:
            collectedGeneration >= current.generation
              ? current.generation
              : current.syncedGeneration,
        },
      },
    };
  });
}

/** Puts the draft into a place's numbering, with this device's text kept. */
export function renumberNewChatDraft(
  draftId: string,
  renumbering: DraftRenumbering,
): void {
  updateNewChatDraft(draftId, (current) => ({
    ...current,
    ...renumberedDraftFields(renumbering),
    ...unsavedDraftFields(current, renumbering),
  }));
}

/**
 * Gives the draft a new id, for one that can take no more saves. The first
 * save names the old draft, which it replaces. `null` when none is held.
 */
export function copyNewChatDraft(draftId: string): string | null {
  if (findNewChatByDraftId(draftId) === null) return null;
  const nextId = mintSendableComposerDraftId();
  updateNewChatDraft(draftId, (current) => ({
    ...current,
    draftId: nextId,
    draftEditId: undefined,
    supersedes: draftId,
    supersedesRevision: heldCloudRevision(current),
    hostRevision: 0,
    generation: current.generation + 1,
  }));
  return nextId;
}

function updateNewChatDraft(
  draftId: string,
  update: (
    current: NewConversationModalDraftPatch,
  ) => NewConversationModalDraftPatch,
): void {
  const found = findNewChatByDraftId(draftId);
  if (found === null) return;
  useNewConversationModalStore.setState((state) => ({
    draftPatchesByEpicId: {
      ...state.draftPatchesByEpicId,
      [found.epicId]: update(found.patch),
    },
  }));
}

function maybeClaimDesktopNewChatDrafts(
  persistedState: Record<string, unknown>,
  owner: string,
): void {
  if (
    !draftsOnDesktop ||
    !stateHasUnstampedDrafts(persistedState, NEW_CONVERSATION_RECORD_KEY)
  ) {
    return;
  }
  const claim = stateOwnerlessClaim(persistedState);
  if (claim === null || claim === owner) {
    claimOwnerlessDraftsOnDesktop(owner);
  }
}

function parsePersistedNewChatPatch(
  raw: unknown,
): NewConversationModalDraftPatch | null {
  if (!isRecord(raw)) return null;
  // A patch with no restorable document is not a draft: it lists nothing and
  // seeds nothing.
  if (!isJsonContent(raw.content, 0)) return null;
  const patch: NewConversationModalDraftPatch = {
    content: raw.content,
    selection: parseNewChatSelection(raw.selection),
    settings: parseChatRunSettings(raw.settings),
    workspace: parsePersistedWorkspace(raw.workspace),
    revision: nonNegativeNumber(raw.revision),
    draftId: parseNullableId(raw.draftId),
    draftEditId:
      typeof raw.draftEditId === "string" ? raw.draftEditId : undefined,
    hostRevision: nonNegativeNumber(raw.hostRevision),
    ...parseDraftNumbering(raw.numberedBy),
    supersedes: parseNullableId(raw.supersedes) ?? undefined,
    ...parseSupersedesRevision(raw.supersedesRevision),
    lastTouchedAt: nonNegativeNumber(raw.lastTouchedAt),
    generation: nonNegativeNumber(raw.generation),
    syncedGeneration: nonNegativeNumber(raw.syncedGeneration),
    epicTitle: typeof raw.epicTitle === "string" ? raw.epicTitle : null,
    ownerHostId: parseNullableId(raw.ownerHostId),
    captures:
      isRecord(raw.captures) && typeof raw.captures.userId === "string"
        ? {
            userId: raw.captures.userId,
            records: parseBrowserAnnotationRecords(raw.captures.records),
          }
        : undefined,
  };
  const returnedSandbox = parseReturnedSandbox(raw.returnedSandbox);
  const placedHost = parseNewBotDraftHost(raw.placedHost);
  const keptWorkspace = parsePersistedWorkspace(raw.keptWorkspace);
  return {
    ...patch,
    ...(returnedSandbox === null ? {} : { returnedSandbox }),
    ...(placedHost === null ? {} : { placedHost }),
    ...(keptWorkspace === null && raw.keptWorkspace !== null
      ? {}
      : { keptWorkspace }),
    ...(raw.accountFollowsDefault === true
      ? { accountFollowsDefault: true as const }
      : {}),
  };
}

function isOlderNewChatHostRevision(
  current: NewConversationModalDraftPatch,
  document: NewChatHostDocument,
): boolean {
  return (
    current.draftId === document.draftId &&
    sameDraftNumbering(current, document) &&
    document.revision > 0 &&
    current.hostRevision > document.revision
  );
}

/**
 * Another draft of the task that holds no text, such as a model picked in the
 * box while its message was away: it never takes the place of a message.
 */
function isEmptyBesideText(
  current: NewConversationModalDraftPatch,
  document: NewChatHostDocument,
): boolean {
  return (
    current.draftId !== document.draftId &&
    isEmptyLandingDraftContent(document.portable.content) &&
    isNewConversationDraftOccupied(current, signedInUserId())
  );
}

function canAcceptNewChatHostDocument(
  document: DraftDocument,
  sessionOwner: string | null | undefined,
): document is NewChatHostDocument {
  if (document.kind !== "new-chat") return false;
  const owner = syncDraftOwnerFromAuth();
  if (owner === null) return false;
  if (sessionOwner !== undefined && owner !== sessionOwner) return false;
  if (desktopLandingDraftAdmission(document.draftId) !== "allowed")
    return false;
  // A document for an id this window already deleted is stale by
  // construction: applying it would re-attach the dead id to whatever patch
  // the epic holds now (see `retiredNewChatDraftIds`).
  return !retiredNewChatDraftIds.has(document.draftId);
}

/** @returns whether the patch took this document; see `applyHostDocument`. */
export function applyNewChatHostDocument(document: DraftDocument): boolean {
  return applyNewChatHostDocumentChecked(document, undefined);
}

/**
 * Applies a new-chat document only when `sessionOwner` matches the currently
 * bound account.
 */
export function applyNewChatHostDocumentForOwner(
  document: DraftDocument,
  sessionOwner: string | null,
): boolean {
  return applyNewChatHostDocumentChecked(document, sessionOwner);
}

function applyNewChatHostDocumentChecked(
  document: DraftDocument,
  sessionOwner: string | null | undefined,
): boolean {
  if (!canAcceptNewChatHostDocument(document, sessionOwner)) return false;
  const epicId = document.target.epicId;
  if (epicId === null) return false;
  // Revision frontier, matching `applyLandingHostDocument` and the composer
  // store: image reads finish out of order after subscribe-frame admission,
  // so two upserts for this row can both be admitted and the slower one land
  // last. The older continuation would otherwise overwrite the newer text.
  // Only the same draft line is comparable - a re-mint is different
  // numbering - and a cloud head's synthetic revision 0 is not a position.
  const current =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId] ??
    EMPTY_DRAFT_PATCH;
  // The website's unedited draft from the cloud also gives way: its copy waits
  // in the cloud for the box, so no text is lost.
  if (
    current.draftId !== null &&
    !givesWayToDraft({ ...current, draftId: current.draftId }, document) &&
    !newChatBoxShowsCopy(epicId, current)
  )
    return false;
  if (isOlderNewChatHostRevision(current, document)) return false;
  if (isEmptyBesideText(current, document)) return false;
  // A dirty row keeps its text, so the incoming document's image hashes
  // stay unrooted. Report that only its identity was applied.
  const contentLands = newChatDocumentLands(epicId, current, document.draftId);
  const identity = newChatHostIdentity(current, document);
  const sameIdentity = sameNewChatHostIdentity(current, identity);
  if (!contentLands) {
    if (!sameIdentity) {
      moveWebsiteCloudCopy(current.draftId, document.draftId, epicId);
      setFromComputer((state) => ({
        draftPatchesByEpicId: {
          ...state.draftPatchesByEpicId,
          [epicId]: { ...current, ...identity },
        },
      }));
    }
    return false;
  }
  const settings = runSettingsFromDraftEcho(
    document.portable.runSettings,
    current.draftId === document.draftId ? current.settings : null,
  );
  const line = dropDestinationOnNewLine(current, document.draftId);
  if (line.placedHost !== current.placedHost) markDraftOnSandbox(epicId, null);
  const base = keptAccountProvenance(line, document);
  // A copy whose content equals the clean draft's keeps the local caret: it
  // reaches the host with the next content edit.
  const sameContent = sameNewChatHostContent(current, document, settings);
  if (
    sameContent &&
    unchangedNewChatHostCopy(current, base, sameIdentity, document)
  )
    return true;
  setFromComputer((state) => ({
    draftPatchesByEpicId: {
      ...state.draftPatchesByEpicId,
      [epicId]: {
        ...base,
        ...identity,
        content: document.portable.content,
        selection: sameContent
          ? current.selection
          : document.portable.selection,
        settings,
        ...foldersFromNewChatDocument(base, document.workspace),
        lastTouchedAt: sameContent
          ? Math.max(current.lastTouchedAt, document.lastTouchedAt)
          : document.lastTouchedAt,
        revision: sameContent ? current.revision : current.revision + 1,
        syncedGeneration: current.generation,
      },
    },
  }));
  return true;
}

/** Saved as the computer's, so it never counts as what the person typed here. */
function setFromComputer(
  update: (
    state: NewConversationModalStore,
  ) => Partial<NewConversationModalStore>,
): void {
  withPhoneComposerWrite("host", () =>
    useNewConversationModalStore.setState(update),
  );
}

/** The website's cloud copy follows its draft to the computer's id. */
function moveWebsiteCloudCopy(
  from: string | null,
  to: string,
  taskId: string,
): void {
  const owner = isWebApp() ? currentDraftOwner() : null;
  if (owner !== null && from !== null)
    moveCloudDraftCopies(owner, from, { draftId: to, taskId });
}

/** Not over text that is only here. */
function newChatDocumentLands(
  epicId: string,
  current: NewConversationModalDraftPatch,
  draftId: string,
): boolean {
  return (
    current.generation <= current.syncedGeneration ||
    // An unedited draft from the cloud makes way for the computer's own.
    (current.draftId !== draftId && newChatBoxShowsCopy(epicId, current))
  );
}

type NewChatHostDocument = Extract<DraftDocument, { kind: "new-chat" }> &
  DraftNumbering;
type NewChatHostIdentity = Pick<
  NewConversationModalDraftPatch,
  "draftId" | "hostRevision" | "numberedBy" | "ownerHostId"
>;

function sameNewChatHostIdentity(
  current: NewConversationModalDraftPatch,
  identity: NewChatHostIdentity,
): boolean {
  return (
    current.draftId === identity.draftId &&
    current.hostRevision === identity.hostRevision &&
    current.numberedBy === identity.numberedBy &&
    current.ownerHostId === identity.ownerHostId
  );
}

/** A cloud head has no revision, so it cannot erase a known host frontier. */
function newChatHostIdentity(
  current: NewConversationModalDraftPatch,
  document: NewChatHostDocument,
): NewChatHostIdentity {
  const { hostRevision, numberedBy } =
    document.revision === 0 &&
    current.draftId === document.draftId &&
    current.ownerHostId === document.ownerHostId
      ? current
      : { hostRevision: document.revision, numberedBy: document.numberedBy };
  return {
    draftId: document.draftId,
    hostRevision,
    numberedBy,
    ownerHostId: document.ownerHostId,
  };
}

/** Skip a host copy only when it changes neither provenance nor metadata. */
function unchangedNewChatHostCopy(
  current: NewConversationModalDraftPatch,
  base: NewConversationModalDraftPatch,
  sameIdentity: boolean,
  document: NewChatHostDocument,
): boolean {
  return (
    base === current &&
    sameIdentity &&
    current.lastTouchedAt >= document.lastTouchedAt
  );
}

/** A new-agent draft's content: its text with images, run settings and folders. */
function sameNewChatHostContent(
  current: NewConversationModalDraftPatch,
  { portable, workspace }: Extract<DraftDocument, { kind: "new-chat" }>,
  settings: ChatRunSettings | null,
): boolean {
  const held = newChatDocumentWorkspace(current);
  const sameWorkspace =
    held === workspace ||
    (held !== null &&
      workspace !== null &&
      sameLandingDraftWorkspace(held, workspace));
  return (
    current.content !== null &&
    sameDraftHostContent(current.content, portable.content) &&
    sameNullableChatRunSettings(current.settings, settings) &&
    sameWorkspace
  );
}

/** An acknowledgement older than the held revision means a newer write came first, so the provenance loses its proof. */
function withoutOwnEchoProofWhenClamped(
  current: NewConversationModalDraftPatch,
  hostRevision: number,
  numberedBy: DraftNumbering["numberedBy"],
): NewConversationModalDraftPatch {
  if (
    current.accountFollowsDefault !== true ||
    !continuesDraftNumbering(current, { numberedBy }) ||
    hostRevision >= current.hostRevision
  ) {
    return current;
  }
  const { accountFollowsDefault: _dropped, ...rest } = current;
  return rest;
}

/**
 * Only this window's own write echoing back keeps the provenance. A newer revision
 * is another writer's, and a cloud head (revision 0) proves nothing: equal values
 * are not an own echo.
 */
function keptAccountProvenance(
  current: NewConversationModalDraftPatch,
  document: DraftDocument & DraftNumbering,
): NewConversationModalDraftPatch {
  if (current.accountFollowsDefault !== true) return current;
  if (
    current.draftId === document.draftId &&
    document.revision > 0 &&
    sameDraftNumbering(current, document) &&
    current.hostRevision === document.revision
  ) {
    return current;
  }
  const { accountFollowsDefault: _dropped, ...rest } = current;
  return rest;
}

/** Another draft line's text does not inherit this line's destination. */
function dropDestinationOnNewLine(
  current: NewConversationModalDraftPatch,
  draftId: string,
): NewConversationModalDraftPatch {
  if (current.draftId === draftId) return current;
  const {
    returnedSandbox: _sandbox,
    placedHost: _host,
    keptWorkspace: _workspace,
    ...rest
  } = current;
  return rest;
}

export function applyNewChatHostDelete(draftId: string): void {
  // Retired whether or not a local entry still holds the id: the fence exists
  // for the documents already in flight, not for the row.
  retireNewChatDraftId(draftId);
  const found = findNewChatByDraftId(draftId);
  if (found === null) return;
  useNewConversationModalStore.setState((state) => {
    const { [found.epicId]: _removed, ...draftPatchesByEpicId } =
      state.draftPatchesByEpicId;
    return { draftPatchesByEpicId };
  });
  markDraftOnSandbox(found.epicId, null);
  releaseDeletedDraftSlot({ kind: "new-chat", key: found.epicId }, draftId);
  sendDraftRemoval(found.epicId);
}

function boxHoldsUntouchedCloudText({
  draftId,
  content,
  settings,
}: NewConversationModalDraftPatch): boolean {
  const owner = isWebApp() ? currentDraftOwner() : null;
  return (
    owner !== null &&
    draftId !== null &&
    content !== null &&
    isUntouchedCloudText(owner, { id: draftId, content, settings })
  );
}

export function collectNewChatDirtyWrites(): ReadonlyArray<{
  readonly epicId: string;
  readonly patch: NewConversationModalDraftPatch;
}> {
  const out: Array<{
    readonly epicId: string;
    readonly patch: NewConversationModalDraftPatch;
  }> = [];
  const patches = useNewConversationModalStore.getState().draftPatchesByEpicId;
  for (const [epicId, patch] of Object.entries(patches)) {
    if (patch === undefined) continue;
    if (patch.generation <= patch.syncedGeneration) continue;
    if (patch.draftId === null) continue;
    // Same rule as the chat composer's collect: a pending inline image node is
    // a hash rewrite still in flight, and publishing now would put the base64
    // snapshot on the wire that the rewrite is about to make small. The
    // rewrite's own document change re-dirties this patch moments later.
    if (
      patch.content !== null &&
      containsPendingInlineImageNode(patch.content)
    ) {
      continue;
    }
    if (boxHoldsUntouchedCloudText(patch)) continue;
    out.push({ epicId, patch });
  }
  return out;
}

export function dropNewChatAbsentFromList(
  hostId: string,
  listedIds: ReadonlySet<string>,
  boundHostByEpicId: ReadonlyMap<string, string>,
): void {
  const patches = useNewConversationModalStore.getState().draftPatchesByEpicId;
  for (const [epicId, patch] of Object.entries(patches)) {
    if (patch === undefined || patch.draftId === null) continue;
    const boundHostId = boundHostByEpicId.get(epicId);
    if (boundHostId === undefined || boundHostId !== hostId) continue;
    if (patch.generation > patch.syncedGeneration) continue;
    if (listedIds.has(patch.draftId)) continue;
    dropNewChatLocalMirror(patch.draftId);
  }
}

/**
 * List-absence is not a delete: keep the modal draft, drop only the host
 * revision so we do not pretend a missing row is still live.
 */
function dropNewChatLocalMirror(draftId: string): void {
  const found = findNewChatByDraftId(draftId);
  if (found === null) return;
  if (found.patch.hostRevision === 0) return;
  useNewConversationModalStore.setState((state) => {
    const current = state.draftPatchesByEpicId[found.epicId];
    if (current === undefined) return state;
    return {
      draftPatchesByEpicId: {
        ...state.draftPatchesByEpicId,
        [found.epicId]: {
          ...current,
          hostRevision: 0,
        },
      },
    };
  });
}

export function findNewChatByDraftId(draftId: string): {
  readonly epicId: string;
  readonly patch: NewConversationModalDraftPatch;
} | null {
  const patches = useNewConversationModalStore.getState().draftPatchesByEpicId;
  for (const [epicId, patch] of Object.entries(patches)) {
    if (patch?.draftId === draftId) return { epicId, patch };
  }
  return null;
}
