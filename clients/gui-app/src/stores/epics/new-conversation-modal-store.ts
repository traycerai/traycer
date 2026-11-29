import {
  pendingSandboxSendStillStored,
  type PendingReturnBoxWrite,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  parseBrowserAnnotationRecords,
  type BrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import { chatRunSettingsSchemaPreUltracode } from "@traycer/protocol/persistence/epic/foundation";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { DraftDocument } from "@traycer/protocol/host";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  isComposerMode,
  type ComposerMode,
} from "@/components/home/data/landing-options";
import { isJsonContent } from "@/lib/editor/prosemirror-json";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import { mintDraftId } from "@/lib/drafts/draft-ids";
import { runSettingsFromDraftEcho } from "@/lib/drafts/draft-write-codec";
import { containsPendingInlineImageNode } from "@/lib/composer/image-atoms";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import {
  notifyDraftLocalDelete,
  notifyDraftLocalEdit,
} from "@/lib/drafts/draft-local-edits";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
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

export const createEmptyNewConversationContent = (): JsonContent => ({
  type: "doc",
  content: [{ type: "paragraph" }],
});

export interface NewConversationModalSeed {
  readonly content: JsonContent;
  readonly settings: ChatRunSettings | null;
  readonly composerMode: ComposerMode;
  readonly workspace: LandingDraftWorkspaceSnapshot;
}

export interface NewConversationModalDraftPatch {
  readonly browserAnnotations?: ReadonlyArray<BrowserAnnotationRecord>;
  readonly returnedSendId?: string;
  readonly content: JsonContent | null;
  // The editor caret, persisted alongside `content` so a focus round-trip that
  // unmounts + remounts the composer body restores the selection, not just the
  // prompt bytes (the body reseeds `initialSelection` from here on mount).
  readonly selection: { readonly from: number; readonly to: number } | null;
  readonly settings: ChatRunSettings | null;
  readonly composerMode: ComposerMode | null;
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
  /** Local to this device: a draft without it whose settings are set counts as chosen and never moves. */
  readonly accountFollowsDefault?: true;
}

/**
 * A give-back must preserve text and any intervening settings or workspace choice.
 * A remembered caret alone can come from autofocus and does not occupy the draft.
 */
export function isNewConversationDraftOccupied(
  draft: NewConversationModalDraftPatch | undefined,
): boolean {
  return (
    draft !== undefined &&
    ((draft.content !== null && !isEmptyLandingDraftContent(draft.content)) ||
      Boolean(draft.browserAnnotations?.length) ||
      draft.settings !== null ||
      draft.workspace !== null ||
      draft.composerMode !== null)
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
  readonly setComposerMode: (epicId: string, mode: ComposerMode) => void;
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
  /**
   * Drops the modal's own workspace, so the draft reads its host's seed
   * again: a sandbox handoff, whose new host has none of the folders picked
   * on the old one.
   */
  readonly clearWorkspace: (epicId: string) => void;
  readonly clearDraft: (epicId: string) => void;
  /**
   * Records, under the signed-in account, or drops the draft's returned
   * sandbox. Not an edit: the draft stays as clean or dirty as it was, and no
   * draft is made for it.
   */
  readonly setReturnedSandbox: (
    epicId: string,
    returned: ReturnedSandbox | StoredReturnedSandbox | null,
  ) => void;
  readonly resetForTests: () => void;
}

const EMPTY_DRAFT_PATCH: NewConversationModalDraftPatch = {
  content: null,
  selection: null,
  settings: null,
  composerMode: null,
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
  draftPatchesByEpicId: Readonly<
    Record<string, NewConversationModalDraftPatch | undefined>
  >,
  epicId: string,
  partial: Partial<NewConversationModalDraftPatch>,
  change: boolean,
): {
  readonly next: Record<string, NewConversationModalDraftPatch | undefined>;
  readonly draftId: string;
} => {
  const current = draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
  const draftId = partial.draftId ?? current.draftId ?? mintDraftId();
  return {
    draftId,
    next: {
      ...draftPatchesByEpicId,
      [epicId]: {
        ...current,
        ...partial,
        draftId,
        lastTouchedAt: Date.now(),
        generation: current.generation + 1,
        revision: change ? current.revision + 1 : current.revision,
      },
    },
  };
};

let applyingCommittedTaskCards = false;

export const useNewConversationModalStore = create<NewConversationModalStore>()(
  persist(
    (set, get) => ({
      draftPatchesByEpicId: {},
      setContent: (epicId, content) => {
        notifyDraftLocalEdit(applyNewChatLocalPatch(epicId, { content }, true));
      },
      // Every reducer below compares before it writes. `mergePatch` mints a
      // draft identity and bumps `generation`, so an unchanged value applied
      // anyway makes a modal the user never touched dirty and publishes it.
      setSelection: (epicId, selection) => {
        const current = get().draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
        if (sameNewChatSelection(current.selection, selection)) return;
        notifyDraftLocalEdit(
          applyNewChatLocalPatch(epicId, { selection }, false),
        );
      },
      clearSelection: (epicId) => {
        const current = get().draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
        if (current.selection === null) return;
        notifyDraftLocalEdit(
          applyNewChatLocalPatch(epicId, { selection: null }, false),
        );
      },
      setSettings: (epicId, settings) => {
        const current = get().draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
        if (sameNullableChatRunSettings(current.settings, settings)) return;
        notifyDraftLocalEdit(
          applyNewChatLocalPatch(epicId, { settings }, false),
        );
      },
      setComposerMode: (epicId, mode) => {
        const current = get().draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
        if (current.composerMode === mode) return;
        notifyDraftLocalEdit(
          applyNewChatLocalPatch(epicId, { composerMode: mode }, false),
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
      clearWorkspace: (epicId) => {
        const current = get().draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
        if (current.workspace === null) return;
        notifyDraftLocalEdit(
          applyNewChatLocalPatch(epicId, { workspace: null }, false),
        );
      },
      clearDraft: (epicId) => {
        if (taskBoxReturnStillPending(epicId)) return;
        const removed = get().draftPatchesByEpicId[epicId];
        // Notify BEFORE removing: the coordinator resolves this draft's host
        // through `findNewChatByDraftId`, which reads this store. Removing
        // first left a modal the user is not looking at with no route for its
        // `drafts.delete` at all, and the host went on listing the row.
        if (removed?.draftId !== undefined && removed.draftId !== null) {
          retireNewChatDraftId(removed.draftId);
          notifyDraftLocalDelete(removed.draftId);
        }
        set((state) => {
          const { [epicId]: _removed, ...draftPatchesByEpicId } =
            state.draftPatchesByEpicId;
          return { draftPatchesByEpicId };
        });
      },
      setReturnedSandbox: (epicId, given) =>
        set((state) => {
          const current = state.draftPatchesByEpicId[epicId];
          const returned = given === null ? null : storeReturnedSandbox(given);
          if (
            current === undefined ||
            sameStoredReturnedSandbox(current.returnedSandbox ?? null, returned)
          )
            return state;
          const { returnedSandbox: _previous, ...rest } = current;
          return {
            draftPatchesByEpicId: {
              ...state.draftPatchesByEpicId,
              [epicId]:
                returned === null
                  ? rest
                  : { ...rest, returnedSandbox: returned },
            },
          };
        }),
      resetForTests: () => {
        retiredNewChatDraftIds.clear();
        set({ draftPatchesByEpicId: {} });
      },
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.newConversationDraft)),
      storage: createJSONStorage(() => ({
        getItem: (key) => localStorage.getItem(key),
        setItem: (key, value) => {
          if (!applyingCommittedTaskCards) localStorage.setItem(key, value);
        },
        removeItem: (key) => localStorage.removeItem(key),
      })),
      // Same serialization boundary as the landing store's: a paste's
      // still-pending base64 node never reaches localStorage, while a
      // hash-only node (whose bytes are durably stored) always survives.
      partialize: (state) => ({
        draftPatchesByEpicId: Object.fromEntries(
          Object.entries(state.draftPatchesByEpicId).flatMap(
            ([epicId, patch]) =>
              patch === undefined
                ? []
                : [
                    [
                      epicId,
                      {
                        ...patch,
                        settings:
                          patch.settings === null
                            ? null
                            : chatRunSettingsSchemaPreUltracode.parse(
                                patch.settings,
                              ),
                        // Fourth seam of the same class: the caret travels with
                        // the strip. `selection` is persisted here so a focus
                        // round-trip can restore it, and a removed pending image
                        // node shifts every position after it.
                        ...(patch.content === null
                          ? {}
                          : stripBase64ImageNodesWithSelection(
                              patch.content,
                              patch.selection,
                            )),
                      },
                    ],
                  ],
          ),
        ),
      }),
      // Rebuilt field by field, like the composer store's: the JSON crossing
      // this boundary is untrusted, and one malformed `content` would throw
      // wherever the drafts list flattens it to a preview.
      //
      // `hostRevision` / `generation` / `syncedGeneration` / `draftId` are
      // persisted AS WRITTEN rather than re-dirtied: a reload that marked
      // every clean row dirty would re-publish rows the host already holds.
      merge: (persistedState, currentState) => {
        if (!isRecord(persistedState)) return currentState;
        const rawPatches = persistedState.draftPatchesByEpicId;
        if (!isRecord(rawPatches)) return currentState;
        const draftPatchesByEpicId: Record<
          string,
          NewConversationModalDraftPatch | undefined
        > = {};
        for (const [epicId, raw] of Object.entries(rawPatches)) {
          const patch = parseStoredTaskBox(raw);
          if (
            patch !== undefined &&
            (patch.content !== null || patch.browserAnnotations?.length)
          )
            draftPatchesByEpicId[epicId] = patch;
        }
        return { ...currentState, draftPatchesByEpicId };
      },
    },
  ),
);

function parseStoredTaskBox(
  raw: unknown,
): NewConversationModalDraftPatch | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.content !== null && !isJsonContent(raw.content, 0)) return undefined;
  const browserAnnotations = parseBrowserAnnotationRecords(
    raw.browserAnnotations,
  );
  const patch: NewConversationModalDraftPatch = {
    content: raw.content,
    browserAnnotations,
    selection: parseNewChatSelection(raw.selection),
    settings: parseChatRunSettings(raw.settings),
    composerMode: parsePersistedComposerMode(raw.composerMode),
    workspace: parsePersistedWorkspace(raw.workspace),
    revision: nonNegativeNumber(raw.revision),
    draftId: parseNullableId(raw.draftId),
    hostRevision: nonNegativeNumber(raw.hostRevision),
    lastTouchedAt: nonNegativeNumber(raw.lastTouchedAt),
    generation: nonNegativeNumber(raw.generation),
    syncedGeneration: nonNegativeNumber(raw.syncedGeneration),
    epicTitle: typeof raw.epicTitle === "string" ? raw.epicTitle : null,
    ownerHostId: parseNullableId(raw.ownerHostId),
  };
  const withReturnIdentity =
    typeof raw.returnedSendId === "string"
      ? { ...patch, returnedSendId: raw.returnedSendId }
      : patch;
  const returnedSandbox = parseReturnedSandbox(raw.returnedSandbox);
  const withSandbox =
    returnedSandbox === null
      ? withReturnIdentity
      : { ...withReturnIdentity, returnedSandbox };
  return raw.accountFollowsDefault === true
    ? { ...withSandbox, accountFollowsDefault: true }
    : withSandbox;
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

// `null` is this patch's "the modal has not chosen a mode", so an absent or
// unrecognized value restores as null rather than as a default the user never
// picked (the body seeds its own).
function parsePersistedComposerMode(value: unknown): ComposerMode | null {
  return typeof value === "string" && isComposerMode(value) ? value : null;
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

function applyNewChatLocalPatch(
  epicId: string,
  partial: Partial<NewConversationModalDraftPatch>,
  change: boolean,
): string {
  let draftId = "";
  useNewConversationModalStore.setState((state) => {
    const merged = mergePatch(
      state.draftPatchesByEpicId,
      epicId,
      partial,
      change,
    );
    draftId = merged.draftId;
    return { draftPatchesByEpicId: merged.next };
  });
  return draftId;
}

type TaskBoxInstall = "applied" | "occupied" | "storage-failed";

function writeTaskBoxPatch(
  epicId: string,
  patch: Partial<NewConversationModalDraftPatch>,
): boolean {
  const { draftPatchesByEpicId } = useNewConversationModalStore.getState();
  try {
    applyNewChatLocalPatch(epicId, patch, true);
  } catch {
    try {
      useNewConversationModalStore.setState({ draftPatchesByEpicId });
    } catch {
      // The refused write did not replace the persisted patch.
    }
    return false;
  }
  return true;
}

export function updateTaskBoxAnnotations(
  epicId: string,
  update: (
    current: ReadonlyArray<BrowserAnnotationRecord>,
  ) => ReadonlyArray<BrowserAnnotationRecord> | null,
): void {
  const key = persistKey(STORE_KEYS.newConversationDraft);
  const current =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  try {
    const { snapshot, state, rows } = readStoredTaskBoxes();
    const stored = rows[epicId];
    const saved = parseStoredTaskBox(stored);
    if (
      (stored !== undefined && saved === undefined) ||
      current?.draftId !== saved?.draftId ||
      taskBoxReturnStillPending(epicId)
    )
      return;
    const cards = update(saved?.browserAnnotations ?? []);
    if (cards === null) return;
    const base = current ?? { ...EMPTY_DRAFT_PATCH, draftId: mintDraftId() };
    localStorage.setItem(
      key,
      JSON.stringify({
        ...snapshot,
        state: {
          ...state,
          draftPatchesByEpicId: {
            ...rows,
            [epicId]: {
              ...(isRecord(stored) ? stored : base),
              browserAnnotations: cards,
            },
          },
        },
      }),
    );
    applyingCommittedTaskCards = true;
    useNewConversationModalStore.setState((state) => ({
      draftPatchesByEpicId: {
        ...state.draftPatchesByEpicId,
        [epicId]: { ...base, browserAnnotations: cards },
      },
    }));
  } catch {
    // A refused write cannot install cards in the only live projection.
  } finally {
    applyingCommittedTaskCards = false;
  }
}

export function taskBoxReturnStillPending(epicId: string): boolean {
  const current =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
      ?.returnedSendId;
  if (current !== undefined && pendingSandboxSendStillStored(current))
    return true;
  try {
    const stored = readPersistedTaskBox(epicId)?.returnedSendId;
    return stored !== undefined && pendingSandboxSendStillStored(stored);
  } catch {
    return current !== undefined;
  }
}

function readStoredTaskBoxes() {
  const raw: unknown = JSON.parse(
    localStorage.getItem(persistKey(STORE_KEYS.newConversationDraft)) ?? "null",
  );
  const snapshot =
    raw === null ? { state: { draftPatchesByEpicId: {} }, version: 0 } : raw;
  if (
    !isRecord(snapshot) ||
    !isRecord(snapshot.state) ||
    !isRecord(snapshot.state.draftPatchesByEpicId)
  )
    throw new Error("Invalid stored task drafts");
  return {
    snapshot,
    state: snapshot.state,
    rows: snapshot.state.draftPatchesByEpicId,
  };
}

function readPersistedTaskBox(
  epicId: string,
): NewConversationModalDraftPatch | undefined {
  const value = readStoredTaskBoxes().rows[epicId];
  const patch = parseStoredTaskBox(value);
  if (value !== undefined && patch === undefined)
    throw new Error("Invalid stored task draft");
  return patch;
}

type ReturnedTaskPatch = Pick<
  NewConversationModalDraftPatch,
  "draftId" | "content" | "settings" | "browserAnnotations" | "returnedSandbox"
>;

function hasReturnedTaskContent(
  saved: NewConversationModalDraftPatch,
  patch: ReturnedTaskPatch,
): boolean {
  const content =
    patch.content === null
      ? null
      : stripBase64ImageNodesWithSelection(patch.content, null).content;
  return (
    JSON.stringify(saved.content) === JSON.stringify(content) &&
    (patch.browserAnnotations ?? []).every(
      (record) =>
        saved.browserAnnotations?.some(
          (stored) =>
            stored.annotationId === record.annotationId &&
            stored.imageHash === record.imageHash &&
            stored.source.kind === record.source.kind,
        ) === true,
    )
  );
}

export function installReturnedTaskBox(
  epicId: string,
  patch: ReturnedTaskPatch,
  box: {
    readonly returnStillPending: (id: string) => boolean;
    readonly admitsBox: boolean;
    readonly write: PendingReturnBoxWrite;
  },
): TaskBoxInstall {
  let saved: NewConversationModalDraftPatch | undefined;
  try {
    saved = readPersistedTaskBox(epicId);
    if (
      saved?.returnedSendId !== undefined &&
      saved.returnedSendId === patch.draftId
    )
      return "applied";
    if (
      saved !== undefined &&
      saved.returnedSendId === undefined &&
      saved.draftId === patch.draftId
    )
      return hasReturnedTaskContent(saved, patch)
        ? "applied"
        : "storage-failed";
    if (box.write.replayOnly) return "storage-failed";
    if (!box.admitsBox) return "occupied";
    if (
      saved?.returnedSendId !== undefined &&
      box.returnStillPending(saved.returnedSendId)
    )
      return "storage-failed";
    if (isNewConversationDraftOccupied(saved)) return "occupied";
  } catch {
    return "storage-failed";
  }
  if (
    isNewConversationDraftOccupied(
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId],
    )
  )
    return "occupied";
  return commitReturnedTaskBox(epicId, patch, saved, box.write);
}

function commitReturnedTaskBox(
  epicId: string,
  patch: ReturnedTaskPatch,
  saved: NewConversationModalDraftPatch | undefined,
  write: PendingReturnBoxWrite,
): TaskBoxInstall {
  if (!write.begin()) return "storage-failed";
  const written = writeTaskBoxPatch(epicId, {
    ...patch,
    selection: null,
    returnedSendId: patch.draftId ?? undefined,
  });
  try {
    const committed = readPersistedTaskBox(epicId);
    if (!written && JSON.stringify(committed) === JSON.stringify(saved))
      write.refused();
    return committed !== undefined &&
      committed.returnedSendId === patch.draftId &&
      hasReturnedTaskContent(committed, patch)
      ? "applied"
      : "storage-failed";
  } catch {
    return "storage-failed";
  }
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
): void {
  const found = findNewChatByDraftId(draftId);
  if (found === null) return;
  useNewConversationModalStore.setState((state) => {
    const current = state.draftPatchesByEpicId[found.epicId];
    if (current === undefined) return state;
    return {
      draftPatchesByEpicId: {
        ...state.draftPatchesByEpicId,
        [found.epicId]: {
          ...withoutOwnEchoProofWhenClamped(current, hostRevision),
          // Never backward. This field IS the frontier
          // `applyNewChatHostDocument` fences on, and the store cannot check
          // the ordering of what reaches it: the session's held revision is
          // not monotonic across a reconnect, so a stale `drafts.list` can
          // reset it below what is installed and an acknowledgement then
          // carries the lower number through. Scoped by draft id alone,
          // which is exactly how that fence identifies a line too - this
          // patch carries no owner. If new-chat ever gains cross-host
          // re-adoption, the fence and this clamp need the owner together.
          hostRevision: Math.max(current.hostRevision, hostRevision),
          syncedGeneration:
            collectedGeneration >= current.generation
              ? current.generation
              : current.syncedGeneration,
        },
      },
    };
  });
}

/** @returns whether the patch took this document; see `applyHostDocument`. */
export function applyNewChatHostDocument(document: DraftDocument): boolean {
  if (document.kind !== "new-chat") return false;
  // A document for an id this window already deleted is stale by
  // construction: applying it would re-attach the dead id to whatever patch
  // the epic holds now (see `retiredNewChatDraftIds`).
  if (retiredNewChatDraftIds.has(document.draftId)) return false;
  const epicId = document.target.epicId;
  if (epicId === null) return false;
  // Revision frontier, matching `applyLandingHostDocument` and the composer
  // store: image reads finish out of order after subscribe-frame admission,
  // so two upserts for this row can both be admitted and the slower one land
  // last. The older continuation would otherwise overwrite the newer text.
  // Only the same draft line is comparable - a re-mint is different
  // numbering - and a cloud head's synthetic revision 0 is not a position.
  const held =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  if (
    held !== undefined &&
    held.draftId === document.draftId &&
    document.revision > 0 &&
    held.hostRevision > document.revision
  ) {
    return false;
  }
  // Whether the document's CONTENT lands, which is the question a caller
  // writing bytes for it has to ask. A dirty row keeps the local text and
  // takes only the identity, so the document's hashes stay unrooted and
  // recovering them would leave bytes resident with nothing to release them.
  // Read before the updater so it is this decision, not a later one.
  const contentLands =
    held === undefined || held.generation <= held.syncedGeneration;
  if (!taskBoxAcceptsHostDocument(held, document, epicId, contentLands))
    return false;
  useNewConversationModalStore.setState((state) => {
    const current = state.draftPatchesByEpicId[epicId] ?? EMPTY_DRAFT_PATCH;
    if (current.generation > current.syncedGeneration) {
      return {
        draftPatchesByEpicId: {
          ...state.draftPatchesByEpicId,
          [epicId]: {
            ...current,
            draftId: document.draftId,
            hostRevision: document.revision,
            ownerHostId: document.ownerHostId,
          },
        },
      };
    }
    return {
      draftPatchesByEpicId: {
        ...state.draftPatchesByEpicId,
        [epicId]: {
          ...keptAccountProvenance(
            dropLocalFieldsOnNewLine(current, document),
            document,
          ),
          content: document.portable.content,
          selection: document.portable.selection,
          settings: runSettingsFromDraftEcho(
            document.portable.runSettings,
            current.draftId === document.draftId ? current.settings : null,
          ),
          composerMode: document.portable.composerMode,
          workspace: document.workspace,
          draftId: document.draftId,
          hostRevision: document.revision,
          ownerHostId: document.ownerHostId,
          lastTouchedAt: document.lastTouchedAt,
          revision: current.revision + 1,
          generation: current.generation,
          syncedGeneration: current.generation,
        },
      },
    };
  });
  return contentLands;
}

function taskBoxAcceptsHostDocument(
  held: NewConversationModalDraftPatch | undefined,
  document: Extract<DraftDocument, { kind: "new-chat" }>,
  epicId: string,
  contentLands: boolean,
): boolean {
  const sameDraft =
    held !== undefined &&
    (held.draftId === document.draftId ||
      (held.draftId !== null && held.draftId === document.supersedes));
  if (taskBoxReturnStillPending(epicId))
    return (
      sameDraft &&
      (!contentLands ||
        JSON.stringify(held.content) ===
          JSON.stringify(document.portable.content))
    );
  return contentLands || !held?.browserAnnotations?.length || sameDraft;
}

/** An acknowledgement older than the held revision means a newer write came first, so the provenance loses its proof. */
function withoutOwnEchoProofWhenClamped(
  current: NewConversationModalDraftPatch,
  hostRevision: number,
): NewConversationModalDraftPatch {
  if (
    current.accountFollowsDefault !== true ||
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
  document: DraftDocument,
): NewConversationModalDraftPatch {
  if (current.accountFollowsDefault !== true) return current;
  if (
    current.draftId === document.draftId &&
    document.revision > 0 &&
    current.hostRevision === document.revision
  ) {
    return current;
  }
  const { accountFollowsDefault: _dropped, ...rest } = current;
  return rest;
}

/** Another draft line's text does not inherit this line's destination or cards. */
function dropLocalFieldsOnNewLine(
  current: NewConversationModalDraftPatch,
  document: DraftDocument,
): NewConversationModalDraftPatch {
  if (current.draftId === document.draftId) return current;
  const {
    returnedSandbox: _destination,
    browserAnnotations,
    returnedSendId,
    ...rest
  } = current;
  return current.draftId !== null && current.draftId === document.supersedes
    ? { ...rest, browserAnnotations, returnedSendId }
    : rest;
}

export function applyNewChatHostDelete(draftId: string): void {
  // Retired whether or not a local entry still holds the id: the fence exists
  // for the documents already in flight, not for the row.
  const found = findNewChatByDraftId(draftId);
  if (found !== null && taskBoxReturnStillPending(found.epicId)) return;
  retireNewChatDraftId(draftId);
  if (found === null) return;
  useNewConversationModalStore.setState((state) => {
    const { [found.epicId]: _removed, ...draftPatchesByEpicId } =
      state.draftPatchesByEpicId;
    return { draftPatchesByEpicId };
  });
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
