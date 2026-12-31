import type { DraftDeleteSelection } from "./checked-draft-delete";
import { collectAnnotationImageHashes } from "@/lib/browser-view/annotation/browser-annotation-record";
import { fileHashesFromContent } from "@/lib/composer/file-attachments";
import { holdDraftFiles } from "@/lib/composer/landing-image-store";
import { draftPlace, type DraftPlace } from "./draft-place";
import { isWebApp } from "@/lib/mobile-app";
import {
  afterPhoneDraftSave,
  pendingPhoneDraftWrite,
} from "@/lib/persist/phone-draft-commits";
import {
  blobClientOnPress,
  sendOnPress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  draftMirrorWriteIsCurrent,
  draftMirrorWriteSignal,
  mirroredDraftWriteSignal,
} from "./draft-mirror-write-lifetime";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { v4 as uuidv4 } from "uuid";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import type { VersionedHostRequester } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { PoolDraftRow } from "@/lib/drafts/pool-drafts";
import type { HostRpcRegistry } from "@/lib/host";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  currentDraftBlobOwnerId,
  putDraftBlobsForWrite,
} from "@/lib/drafts/draft-blob-transport";
import {
  isDraftDeleteAbsent,
  isDraftsCapabilityMissing,
} from "@/lib/drafts/draft-capability";
import {
  accountWriteLifetimeCurrent,
  accountPreferencesServedByMainProcess,
  captureAccountWriteLifetime,
  currentDesktopClearRevision,
  preferenceStorage,
} from "@/lib/persist/preference-storage";
import { currentDraftOwner } from "@/lib/persist/draft-owner";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import {
  captureDraftMirrorApplyLifetime,
  composerBoundHostId,
  deleteLandingDraftThroughHost,
  hasDraftMirrorSession,
  newChatBoundHostId,
  retrySubmittedDraftDelete,
  upsertMirroredDraft,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  composerDraftWrite,
  newChatTarget,
  requiredChatTarget,
  runSettingsFromDraftEcho,
} from "@/lib/drafts/draft-write-codec";
import { dropLeftMarkedSendsForDraft } from "@/lib/sandboxes/pending-sandbox-send";
import { activateTabIntent } from "@/lib/tab-navigation";
import {
  openEpicTabIntent,
  resourceEpicTabIntent,
} from "@/lib/tab-navigation/intents";
import {
  applyComposerHostDeleteAtAddress,
  applyComposerHostDocumentForOwner,
  deleteListedComposerDraft,
  dispatchComposerDelete,
  undoListedComposerDraft,
  EMPTY_COMPOSER_DRAFT,
  pendingSubmittedDraftDelete,
  readComposerDraftSnapshot,
  useComposerDraftStore,
  type DraftState,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  applyNewChatHostDelete,
  applyNewChatHostDocumentForOwner,
  findNewChatByDraftId,
  putBackNewChatCopy,
  newChatDocumentWorkspace,
  recordNewChatAuthoredEdit,
  restoreNewChatFolders,
  useNewConversationModalStore,
  type NewConversationModalDraftPatch,
} from "@/stores/epics/new-conversation-modal-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { sameDraftHostContent } from "@/stores/home/landing-draft-content";
import {
  draftHasWorkInFlight,
  offerDesktopLandingUndo,
  sameLandingDraftWorkspace,
  sameNullableChatRunSettings,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

/**
 * Row actions for the composer Drafts control: Open, Copy, Delete and
 * Undo.
 *
 * Every host-reaching branch routes EXPLICITLY through the row's owner host
 * client, never through the mirror's implicit routing (`composerHostByDraftKey`,
 * `newChatHostByEpicId`). Those maps are written only by a MOUNTED composer or
 * modal, and this list exists precisely to act on rows whose surface is not
 * mounted - so the implicit route resolves nothing and the delete stops at the
 * local row while the host goes on listing it (C1, C2). It is the same
 * problem, and the same remedy, as `deleteLandingDraftThroughHost`.
 *
 * Deliberately React-free: navigation, clipboard, toasts and client resolution
 * live in `hooks/drafts/use-draft-inventory-actions.ts`, so the routing itself
 * is testable against the coordinator's fake-session harness.
 */

type NavigateFn = UseNavigateResult<string>;

type DraftClient = VersionedHostRequester<HostRpcRegistry> | null;

type DraftUndo = (press: WritePress) => boolean | Promise<boolean>;

/** An undo offered before a clear in any window restores nothing after it. */
function untilCleared(signal: AbortSignal, undo: DraftUndo): DraftUndo {
  const offeredAt = preferenceStorage.writeClearRevision();
  return (press) =>
    preferenceStorage.writeClearRevision() === offeredAt &&
    draftMirrorWriteIsCurrent(signal) &&
    undo(press);
}

/**
 * `deleted: false` means nothing was removed anywhere - the caller shows no
 * `Deleted` toast rather than claiming a delete that did not happen, and says
 * so when the draft was `busy` with work on its way in. `undo` is null for
 * a row this host does not own: a retract has no local snapshot to restore.
 * Undo returns whether it restored the local buffer.
 */
export type DraftRowDeleteOutcome =
  | {
      readonly deleted: false;
      /** Work is still on its way into the draft: nothing was deleted. */
      readonly busy?: true;
    }
  | {
      readonly deleted: true;
      readonly undo: DraftUndo | null;
      readonly expireUndo?: () => void;
    };

/**
 * An offered Undo that keeps the deleted draft's files on this device: no draft
 * names them until it is used, so a sweep would remove them. `release` ends
 * that, once the draft is back or the offer is over.
 */
function undoKeepingFiles(
  release: () => void,
  undo: DraftUndo,
  expireUndo: () => void,
): { readonly undo: DraftUndo; readonly expireUndo: () => void } {
  const settled = (restored: boolean): boolean => {
    if (restored) release();
    return restored;
  };
  return {
    undo: (press) => {
      const restored = undo(press);
      return restored instanceof Promise
        ? restored.then(settled)
        : settled(restored);
    },
    expireUndo: () => {
      release();
      expireUndo();
    },
  };
}

/**
 * Open a chat row: activate its epic's header tab and land the chat tile on
 * that canvas in one navigation.
 *
 * NOT `useEpicTileNavigation().openTile`. That path returns right after
 * `prepare()` whenever the router is not already on the target epic tab
 * (`navigateNestedFocusWithDomRestore`), which is every open this list makes
 * from the landing page or from another epic: the tile appears on a canvas
 * the user is not looking at. The tab-navigation intent resolves (or creates)
 * the tab FIRST, runs the tile open against it, and carries the resulting
 * nested focus in the same route write - the same seam the session-import
 * "open task" button uses for exactly this shape of open.
 *
 * `false` only for a row with no owner host, which is unaddressable: the read
 * model does not produce one. Whether the chat still EXISTS is not decided
 * here - the tile renders its own missing / unreachable state.
 */
export function openChatDraftRow(
  navigate: NavigateFn,
  row: {
    readonly chatId: string;
    readonly epicId: string;
    readonly epicTitle: string | null;
    readonly chatTitle: string | null;
    readonly ownerHostId: string | null;
  },
): boolean {
  if (row.ownerHostId === null) return false;
  activateTabIntent(
    navigate,
    resourceEpicTabIntent({
      epicId: row.epicId,
      tabId: null,
      name: row.epicTitle ?? undefined,
      focus: {
        focusedAt: undefined,
        focusArtifactId: undefined,
        focusAgentPublicId: undefined,
        focusThreadId: undefined,
        migrationSource: undefined,
      },
      preparation: {
        kind: "open-tile",
        gesture: "explicit",
        // The plain LIVE ref: `makeChatOpenTileRef`'s
        // published-copy branch needs `ownerUserId` / reachability from the
        // open-epic projector, which by construction does not exist for the
        // closed epics this list names. Consequence accepted in the plan: an
        // unreachable owner opens a live tile that reports its own
        // reachability, not the published copy.
        node: {
          id: row.chatId,
          instanceId: uuidv4(),
          type: "chat",
          name: row.chatTitle ?? "Agent",
          hostId: row.ownerHostId,
        },
      },
      includeNestedFocus: true,
    }),
    undefined,
  );
  return true;
}

/**
 * Open the epic and re-open its new-agent modal on the draft.
 *
 * The tab is resolved (or created) FIRST, then navigated to, then the request
 * is set. `NewConversationModalHost` reads `request` through a
 * selector, so a request set before that host mounts is consumed on its first
 * render; what it cannot do is invent the `tabId` the request must name, which
 * is why the create happens here rather than being left to the navigation.
 */
export function openNewChatDraftRow(
  navigate: NavigateFn,
  row: {
    readonly epicId: string;
    readonly epicTitle: string | null;
    /** `null` on the website: no computer has it, and the box finds its own. */
    readonly ownerHostId: string | null;
  },
): boolean {
  if (row.ownerHostId === null && !isWebApp()) return false;
  const tabId = useEpicCanvasStore
    .getState()
    .resolveTargetTabForEpic(row.epicId, row.epicTitle ?? undefined);
  activateTabIntent(
    navigate,
    openEpicTabIntent({ epicId: row.epicId, focus: undefined }),
    undefined,
  );
  useNewConversationModalOpenStore.getState().open({
    epicId: row.epicId,
    tabId,
    placement: null,
    parentId: null,
    // `ownerHostId` keeps the draft's copy, which says nothing about where its
    // bot goes: the draft's own host answers that, or the task's default.
    hostId: null,
  });
  return true;
}

export function canDeleteLandingDraft(
  foreign: boolean,
  hostId: string | null,
): boolean {
  return !foreign || hostId !== null;
}

/**
 * Delete a start-page row. An own row goes through the host that HOLDS it
 * (the landing placement can point elsewhere), an unadopted row retires
 * locally, and a foreign row goes through the store's own `deleteDraft`: the
 * local mirror (and its tab) is gone at once, and the coordinator retracts
 * the cloud row through the placement host on the user's authority, retried
 * from the retirement receipt until that host answers. History used to keep
 * the mirror until the retract came back, which on a remote host is a visible
 * lag between the `Deleted` toast and the tab closing.
 */
export function deleteLandingDraftRow(
  draft: LandingDraftTab,
  hostId: string | null,
  client: DraftClient,
): DraftRowDeleteOutcome {
  const draftId = draft.id;
  // A row with a cloud copy needs its host to delete or retract it.
  if (
    !canDeleteLandingDraft(
      draft.ownerHostId !== null || draft.origin === "replica",
      hostId,
    )
  )
    return { deleted: false };
  const lifetime = captureAccountWriteLifetime();
  const owner = currentDraftBlobOwnerId();
  const current = (): boolean =>
    owner === currentDraftBlobOwnerId() &&
    accountWriteLifetimeCurrent(lifetime);
  const desktop = accountPreferencesServedByMainProcess();
  const canRestore = (): boolean =>
    current() &&
    (!desktop ||
      (currentDesktopClearRevision() === lifetime.clearRevision && current()));
  // Undo restores what the person had: the edit the editor has not written
  // yet is written first, then the stored row is captured for Undo. A draft
  // with work still on its way into it (an upload, a dictation,
  // a send, one waiting for a sandbox to start) is not deleted, by the same
  // guard a close uses (`draftHasWorkInFlight`): that work would land in a
  // draft that is gone, or be dropped with it, and Undo could not bring it
  // back.
  draftRuntimeRegistry.flush(draftId);
  if (!current()) return { deleted: false };
  const stored = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === draftId);
  if (
    stored === undefined ||
    (stored.ownershipEpoch ?? null) !== (draft.ownershipEpoch ?? null) ||
    stored.origin !== draft.origin ||
    stored.ownerHostId !== draft.ownerHostId
  )
    return { deleted: false };
  if (draftHasWorkInFlight(stored)) {
    return { deleted: false, busy: true };
  }
  // A send this draft left must not give its message back once it is gone.
  // One this window cannot drop now does not hold up the delete.
  dropLeftMarkedSendsForDraft(draftId);
  const removeLocal = (): void =>
    useLandingDraftStore.getState().deleteDraft(draftId);
  if (hostId === null) {
    return deleteLandingDraftWithUndo(stored, removeLocal, current, canRestore);
  }
  if (stored.origin !== "replica" && stored.ownerHostId === hostId) {
    return deleteLandingDraftWithUndo(
      stored,
      () => deleteLandingDraftThroughHost(draftId, hostId, client),
      current,
      canRestore,
    );
  }
  if (stored.origin !== "replica" && stored.ownerHostId === null) {
    return deleteLandingDraftWithUndo(stored, removeLocal, current, canRestore);
  }
  removeLocal();
  return {
    deleted: !useLandingDraftStore
      .getState()
      .drafts.some(({ id }) => id === draftId),
    undo: null,
  };
}

function deleteLandingDraftWithUndo(
  draft: LandingDraftTab,
  remove: () => void,
  current: () => boolean,
  canRestore: () => boolean,
): DraftRowDeleteOutcome {
  const key = accountPreferencesServedByMainProcess()
    ? (draft.runSettingsKey ?? draft.id)
    : undefined;
  const retirement =
    key === undefined ? undefined : offerDesktopLandingUndo(draft);
  const signal = draftMirrorWriteSignal();
  if (!current()) return { deleted: false };
  try {
    remove();
    if (
      useLandingDraftStore.getState().drafts.some(({ id }) => id === draft.id)
    ) {
      if (current()) retirement?.cancel();
      return { deleted: false };
    }
  } catch (error) {
    if (current()) retirement?.cancel();
    throw error;
  }
  let undoAvailable = true;
  return {
    deleted: true,
    ...undoKeepingFiles(
      holdDraftFiles(fileHashesFromContent(draft.content)),
      untilCleared(signal, () => {
        if (!undoAvailable || !canRestore()) return false;
        const restoredId = restoreLandingDraft(draft, key, canRestore);
        if (restoredId === null) return false;
        undoAvailable = false;
        retirement?.restore(restoredId);
        return true;
      }),
      () => {
        undoAvailable = false;
        retirement?.finish();
      },
    ),
  };
}

/**
 * Re-install a deleted start-page draft under a FRESH id, keeping its prior
 * `closed` state and its marker (`intro`). The old id carries a retirement receipt (`deleteDraft` ->
 * `retireLandingDraft`), so re-creating under it would silently no-op - a
 * constraint of the retirement plane, not a preference.
 */
function restoreLandingDraft(
  draft: LandingDraftTab,
  runSettingsKey: string | undefined,
  canRestore: () => boolean,
): string | null {
  const id = allocateLandingDraftId();
  if (!canRestore()) return null;
  const restored = useLandingDraftStore.getState().installLandingDraft({
    ...(runSettingsKey === undefined ? {} : { runSettingsKey }),
    ...(draft.workspaceSeedPending === undefined
      ? {}
      : { workspaceSeedPending: draft.workspaceSeedPending }),
    id,
    content: draft.content,
    selection: draft.selection,
    lastTouchedAt: draft.lastTouchedAt,
    settings: runSettingsKey === undefined ? draft.settings : null,
    workspace: draft.workspace,
    closed: draft.closed,
    // Stored: it keeps the account it was returned under.
    returnedSandbox: draft.returnedSandbox,
    // Undo restores the draft as it was, the machine it was opened for too.
    namedHostId: draft.namedHostId,
    ...(draft.ruleHostId === undefined ? {} : { ruleHostId: draft.ruleHostId }),
    ...(draft.keptWorkspace === undefined
      ? {}
      : { keptWorkspace: draft.keptWorkspace }),
    // And its marker: a New task comes back as one, so it stays on this
    // device.
    ...(draft.intro === undefined ? {} : { intro: draft.intro }),
    undoStillCurrent: canRestore,
    // The deleted row is gone: memory is the last copy of it.
    durability: "in-memory",
  });
  return restored ? id : null;
}

type OrdinaryDraftMirror = DraftState | NewConversationModalDraftPatch;

/**
 * Reconcile a confirmed ordinary pool delete against clean local content.
 * A new-chat head read started before the delete can still be in flight.
 */
export function capturePoolDraftMirrorDeletion(
  row: PoolDraftRow,
): (() => void) | null {
  const { ownerHostId } = row;
  if (
    row.kind === "landing" ||
    ownerHostId === null ||
    ownerHostId === POOL_HOST_ID
  )
    return null;
  const read =
    row.kind === "chat"
      ? () => readComposerDraftSnapshot(row)
      : () =>
          useNewConversationModalStore.getState().draftPatchesByEpicId[
            row.epicId
          ];
  const atPress = read();
  if (
    atPress?.draftId === row.id &&
    !poolDeleteMatchesMirror(row, atPress, undefined)
  ) {
    return null;
  }
  return () => {
    // The live mirror is responsible for its own tombstones and successors.
    if (hasDraftMirrorSession(ownerHostId)) return;
    const current = read();
    if (
      current?.draftId === row.id &&
      !poolDeleteMatchesMirror(row, current, atPress)
    ) {
      return;
    }
    if (row.kind === "chat") {
      if (current?.draftId === row.id) {
        applyComposerHostDeleteAtAddress(row, row.id);
      }
      return;
    }
    const held = findNewChatByDraftId(row.id);
    if (held === null || held.epicId === row.epicId) {
      applyNewChatHostDelete(row.id);
    }
  };
}

function poolDeleteStillMatchesPress(
  row: PoolDraftRow,
  atPress: OrdinaryDraftMirror,
  current: OrdinaryDraftMirror,
): boolean {
  // A caret change or a refreshed copy of the published head can land
  // while Delete is in flight without adding a local edit.
  return (
    current.generation === atPress.generation &&
    ((current.revision === atPress.revision &&
      current.hostRevision === atPress.hostRevision &&
      current.content === atPress.content) ||
      poolDraftMirrorHasPublishedContent(row, current))
  );
}

function poolDeleteMatchesMirror(
  row: PoolDraftRow,
  mirror: OrdinaryDraftMirror,
  atPress: OrdinaryDraftMirror | undefined,
): boolean {
  if (
    mirror.ownerHostId !== row.ownerHostId ||
    mirror.generation > mirror.syncedGeneration
  ) {
    return false;
  }
  if (atPress?.draftId === row.id) {
    return poolDeleteStillMatchesPress(row, atPress, mirror);
  }
  // A caret move also advances recency, without changing the draft.
  return (
    mirror.lastTouchedAt <= row.lastTouchedAt ||
    poolDraftMirrorHasPublishedContent(row, mirror)
  );
}

function poolDraftMirrorHasPublishedContent(
  row: PoolDraftRow,
  mirror: OrdinaryDraftMirror,
): boolean {
  if (
    mirror.content === null ||
    !sameDraftHostContent(mirror.content, row.poolDraft.portable.content)
  ) {
    return false;
  }
  if (!("settings" in mirror)) return true;
  const { workspace, portable } = row.poolDraft;
  const held = newChatDocumentWorkspace(mirror);
  return (
    sameNullableChatRunSettings(
      mirror.settings,
      runSettingsFromDraftEcho(portable.runSettings, mirror.settings),
    ) &&
    (held === workspace ||
      (held !== null &&
        workspace !== null &&
        sameLandingDraftWorkspace(held, workspace)))
  );
}

/** A list selection cannot retire an edit another tab saved in its place.
 * The writer compares the observed document under the account grant. */
export function deleteComposerDraftRow(
  row: {
    readonly deleteWitness?: DraftDeleteSelection | null;
    readonly epicId: string;
    readonly chatId: string;
    readonly draftId: string;
    readonly ownerHostId: string | null;
    readonly foreign: boolean;
  },
  client: DraftClient,
): DraftRowDeleteOutcome | Promise<DraftRowDeleteOutcome> {
  const address = { epicId: row.epicId, chatId: row.chatId };
  // A sibling Clear can precede its storage event. Synchronize before
  // taking the snapshot that Undo would restore.
  const signal = draftMirrorWriteSignal();
  if (currentDraftOwner() === null) return { deleted: false };
  const before = readComposerDraftSnapshot(address);
  if (before.draftId !== row.draftId || !draftMirrorWriteIsCurrent(signal))
    return { deleted: false };
  const releaseFiles = holdDraftFiles([
    ...fileHashesFromContent(before.content),
    ...collectAnnotationImageHashes(before.browserAnnotations),
  ]);
  const removed = deleteListedComposerDraft(
    address,
    before,
    row.foreign && row.ownerHostId !== null
      ? { hostId: row.ownerHostId, retract: true }
      : row.ownerHostId,
    row.deleteWitness ?? null,
  );
  const finish = (accepted: boolean): DraftRowDeleteOutcome => {
    if (!accepted || !draftMirrorWriteIsCurrent(signal)) {
      releaseFiles();
      return { deleted: false };
    }
    // Another tab may have detached a newer document while Retry waited.
    // Detach alone also leaves a null ID, but keeps the document intact.
    const cleared = readComposerDraftSnapshot(address);
    const offer =
      row.foreign ||
      cleared.draftId !== null ||
      cleared.revision !== before.revision + 1 ||
      !sameDraftHostContent(cleared.content, EMPTY_COMPOSER_DRAFT.content) ||
      cleared.browserAnnotations.length > 0
        ? null
        : undoKeepingFiles(
            releaseFiles,
            untilCleared(signal, (press) =>
              undoListedComposerDraft(address, cleared, () =>
                restoreComposerDraft(address, before, {
                  hostId: row.ownerHostId,
                  client,
                  press,
                }),
              ),
            ),
            () => undefined,
          );
    if (offer === null) releaseFiles();
    const outcome: DraftRowDeleteOutcome =
      offer === null
        ? { deleted: true, undo: null }
        : { deleted: true, ...offer };
    if (row.ownerHostId === null) return outcome;
    if (hasDraftMirrorSession(row.ownerHostId)) {
      // Serialize the receipt behind this host's in-flight writes.
      void retrySubmittedDraftDelete(row.draftId);
    } else {
      const place = draftPlace(row.ownerHostId, client);
      if (place !== null)
        settleComposerDelete(place, row.draftId, row.ownerHostId, signal);
    }
    return outcome;
  };
  return typeof removed === "boolean"
    ? finish(removed)
    : removed.then(finish, (error: unknown) => {
        releaseFiles();
        throw error;
      });
}

/**
 * Put a deleted chat draft back in its composer, and - when that composer is
 * not mounted - on its owner host.
 *
 * `replaceDraft` alone is not enough for an unmounted chat. The fence dropped
 * the row's identity, so the restore mints a fresh `draftId` with no owner,
 * and nothing routes it: `routeLocalEdit` and the dirty-write collector both
 * resolve a chat draft through `composerHostByDraftKey`, which only a mounted
 * composer writes. The row would then be invisible to the drafts list (it
 * requires an owner host) and would never reach the host at all. So the
 * replacement write goes out here, and the host's answer is what restores
 * `ownerHostId` / `origin` / `hostRevision`.
 */
function restoreComposerDraft(
  address: ChatDraftAddress,
  before: DraftState,
  owner: {
    readonly hostId: string | null;
    readonly client: DraftClient;
    readonly press: WritePress;
  },
): void {
  const { hostId: ownerHostId, client, press } = owner;
  const store = useComposerDraftStore.getState();
  store.replaceDraft(address, before.content, before.selection);
  store.restoreBrowserAnnotations(address, before.browserAnnotations);
  if (ownerHostId === null) return;
  const place = draftPlace(ownerHostId, client);
  if (place === null) return;
  // A mounted composer's own session already took the restore through
  // `notifyDraftLocalEdit`; a second upsert here would race its flush.
  if (composerBoundHostId(address) !== null) return;
  const after = readComposerDraftSnapshot(address);
  if (after.draftId === null) return;
  publishRestoredDraft(
    { hostId: ownerHostId, place, press },
    composerDraftWrite({
      draftId: after.draftId,
      kind: "chat-composer",
      target: requiredChatTarget({
        epicId: address.epicId,
        chatId: address.chatId,
        blockId: null,
      }),
      // A fresh id the host has never seen: revision 0, like any first write.
      revision: 0,
      lastTouchedAt: after.lastTouchedAt,
      content: after.content,
      selection: after.selection,
      runSettings: null,
      workspace: null,
      closed: false,
      supersedes: after.supersedes,
    }),
    applyComposerHostDocumentForOwner,
    () => {
      const live = readComposerDraftSnapshot(address);
      return (
        composerBoundHostId(address) === null &&
        live.draftId === after.draftId &&
        live.generation === after.generation &&
        live.supersedes === after.supersedes &&
        sameDraftHostContent(live.content, after.content)
      );
    },
  );
}

/**
 * Send a restored row's first write on the owner host's client and apply the
 * answer. Best-effort, like every other unmounted-surface write here: a
 * failure leaves a dirty local row for the next session that binds it.
 */
function publishRestoredDraft(
  owner: {
    readonly hostId: string;
    readonly place: DraftPlace;
    readonly press: WritePress;
  },
  write: DraftWrite,
  apply: (document: DraftDocument, sessionOwner: string | null) => void,
  ownsRestore: () => boolean,
): void {
  const { place, press } = owner;
  const accountOwner = currentDraftBlobOwnerId();
  const lifetime = captureDraftMirrorApplyLifetime();
  const sameOwner = (): boolean =>
    lifetime() && currentDraftBlobOwnerId() === accountOwner;
  const signal = draftMirrorWriteSignal();
  const ready = () =>
    sameOwner() &&
    draftMirrorWriteIsCurrent(signal) &&
    ownsRestore() &&
    !writePressEnded(press) &&
    pendingPhoneDraftWrite(write.draftId) === null;
  // Capture the original press and owner above. A refused grant keeps
  // this one continuation until the replacement is durable or cancelled.
  afterPhoneDraftSave(write.draftId, () => {
    void publish();
  });

  async function publish(): Promise<void> {
    try {
      if (!ready()) return;
      await place.admit();
      if (!ready()) return;
      await putDraftBlobsForWrite(
        place.hostId,
        blobClientOnPress(press, place.client),
        write,
        {
          ownerUserId: accountOwner,
          lifetime: mirroredDraftWriteSignal(signal, write.draftId, write.kind),
        },
      );
      // Blob upload yielded: a mounted session may now own this write.
      if (!ready()) return;
      const response = await sendOnPress(press, "drafts.upsert", null, () =>
        upsertMirroredDraft(owner, write, signal, null),
      );
      if (ready()) apply(response.draft, accountOwner);
    } catch (error: unknown) {
      if (
        !sameOwner() ||
        !draftMirrorWriteIsCurrent(signal) ||
        writePressEnded(press) ||
        isDraftsCapabilityMissing(error)
      )
        return;
      appLogger.warn("[drafts] restoring a draft on its owner host failed", {
        error: describeLogError(error),
      });
    }
  }
}

/**
 * Clear the receipt once the host has answered. `absent` is as terminal as
 * `deleted` (ownership never moves), and a host too old for the method has
 * nothing to owe; anything else leaves the receipt pending, for whichever
 * session for that host mounts next to retry.
 */
function settleComposerDelete(
  place: DraftPlace,
  draftId: string,
  hostId: string,
  signal: AbortSignal,
): void {
  const accountOwner = currentDraftBlobOwnerId();
  const lifetime = captureDraftMirrorApplyLifetime();
  const sameOwner = (): boolean =>
    lifetime() &&
    currentDraftBlobOwnerId() === accountOwner &&
    draftMirrorWriteIsCurrent(signal);
  const selected =
    useComposerDraftStore.getState().pendingSubmittedDraftDeletes[draftId];
  afterPhoneDraftSave(draftId, () => {
    if (!sameOwner()) return;
    const receipt = pendingSubmittedDraftDelete(draftId);
    if (receipt?.hostId !== hostId || receipt !== selected) return;
    const answer = receipt.retract
      ? place.retract(draftId, signal)
      : dispatchComposerDelete(draftId, hostId, sameOwner, {
          send: async () => {
            try {
              const response = await place.delete(draftId, signal);
              return response.deleted ? "deleted" : "absent";
            } catch (error: unknown) {
              if (isDraftDeleteAbsent(error)) return "absent";
              throw error;
            }
          },
          sendChecked: (command) => place.deleteChecked(command, signal),
        });
    const ownsReceipt = () =>
      sameOwner() && pendingSubmittedDraftDelete(draftId) === receipt;
    void answer.then(
      (outcome) => {
        if (outcome === "failed" || outcome === "conflict" || !ownsReceipt())
          return;
        useComposerDraftStore.getState().completeSubmittedDraftDelete(draftId);
      },
      (error: unknown) => {
        if (!ownsReceipt()) return;
        if (isDraftsCapabilityMissing(error)) {
          useComposerDraftStore
            .getState()
            .completeSubmittedDraftDelete({ unsupported: draftId });
          return;
        }
        appLogger.warn("[drafts] direct chat draft delete failed", {
          error: describeLogError(error),
        });
      },
    );
  });
}

/**
 * Delete a new-agent row: remove the epic's patch and tombstone the host row.
 *
 * `clearDraft` notifies the coordinator before it removes the entry, but that
 * routed delete resolves its host through `newChatHostByEpicId`, which only a
 * MOUNTED modal writes - so for the rows this list is made of it reaches
 * nothing and the host goes on listing the draft (C2). Hence the
 * explicit request here, skipped only when the routed one has genuinely been
 * sent: the epic is bound AND that host's session is up. Deferring to the
 * session there is not just tidiness - a bare request cannot be ordered
 * against the upserts a mounted modal may still have in flight, and a delete
 * that overtakes one would be undone by it.
 *
 * Best-effort by design: a failed delete re-lists on the next `drafts.list`
 * and the user deletes again.
 */
export function deleteNewChatDraftRow(
  row: {
    readonly epicId: string;
    readonly draftId: string;
    readonly ownerHostId: string | null;
  },
  client: DraftClient,
  press: WritePress,
): DraftRowDeleteOutcome {
  const signal = draftMirrorWriteSignal();
  if (currentDraftOwner() === null) return { deleted: false };
  const boundHostId = newChatBoundHostId(row.epicId);
  const routed = boundHostId !== null && hasDraftMirrorSession(boundHostId);
  const before =
    useNewConversationModalStore.getState().draftPatchesByEpicId[row.epicId] ??
    null;
  if (before?.draftId !== row.draftId || !draftMirrorWriteIsCurrent(signal))
    return { deleted: false };
  useNewConversationModalStore.getState().clearDraft(row.epicId, press);
  const cleared =
    useNewConversationModalStore.getState().draftPatchesByEpicId[row.epicId];
  const place =
    routed || row.ownerHostId === null
      ? null
      : draftPlace(row.ownerHostId, client);
  if (place !== null) {
    const current = captureDraftMirrorApplyLifetime();
    afterPhoneDraftSave(row.draftId, () => {
      if (!current() || findNewChatByDraftId(row.draftId) !== null) return;
      void place
        .delete(row.draftId, draftMirrorWriteSignal())
        .catch((error: unknown) => {
          if (isDraftsCapabilityMissing(error)) return;
          appLogger.warn("[drafts] direct new-chat draft delete failed", {
            error: describeLogError(error),
          });
        });
    });
  }
  const content = before.content;
  if (content === null) return { deleted: true, undo: null };
  return {
    deleted: true,
    ...undoKeepingFiles(
      holdDraftFiles(fileHashesFromContent(content)),
      untilCleared(signal, (press) => {
        if (
          useNewConversationModalStore.getState().draftPatchesByEpicId[
            row.epicId
          ] !== cleared &&
          // A copy that waited took the box meanwhile: it can wait again.
          !putBackNewChatCopy(row.epicId)
        ) {
          return false;
        }
        restoreNewChatDraft(row, before, content, { client, press });
        return true;
      }),
      () => undefined,
    ),
  };
}

/**
 * Put a deleted new-agent draft back. `setContent` mints a fresh identity (the
 * old entry is gone, receipts and all), and the remaining setters compare
 * before writing, so each one either restores its field or is a no-op.
 *
 * As for a chat row, a restore with no modal mounted is routed nowhere - the
 * collector skips an epic absent from `newChatBoundHostId` - so the write goes
 * out on the owner host's client and its answer re-establishes the owner.
 */
function restoreNewChatDraft(
  row: { readonly epicId: string; readonly ownerHostId: string | null },
  patch: NewConversationModalDraftPatch,
  content: JsonContent,
  delivery: { readonly client: DraftClient; readonly press: WritePress },
): void {
  const { client, press } = delivery;
  const { epicId, ownerHostId } = row;
  const store = useNewConversationModalStore.getState();
  store.setContent(epicId, content);
  if (patch.settings !== null) store.setSettings(epicId, patch.settings);
  store.setAccountFollowsDefault(epicId, patch.accountFollowsDefault === true);
  restoreNewChatFolders(epicId, patch);
  if (patch.selection !== null) store.setSelection(epicId, patch.selection);
  store.setReturnedSandbox(epicId, patch.returnedSandbox ?? null);
  store.setPlacedHost(epicId, patch.placedHost ?? null);
  recordNewChatAuthoredEdit(epicId);
  if (ownerHostId === null) return;
  const place = draftPlace(ownerHostId, client);
  if (place === null) return;
  if (newChatBoundHostId(epicId) !== null) return;
  const after =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  if (after === undefined || after.draftId === null || after.content === null) {
    return;
  }
  publishRestoredDraft(
    { hostId: ownerHostId, place, press },
    composerDraftWrite({
      draftId: after.draftId,
      kind: "new-chat",
      target: newChatTarget(epicId),
      revision: 0,
      lastTouchedAt: after.lastTouchedAt,
      content: after.content,
      selection: after.selection,
      runSettings: after.settings,
      workspace: newChatDocumentWorkspace(after),
      closed: false,
      supersedes: after.supersedes ?? null,
    }),
    applyNewChatHostDocumentForOwner,
    () => {
      // Recovery can preserve this edit under a different ID while the
      // original address remains occupied by another unsent document.
      const live =
        useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
      return (
        newChatBoundHostId(epicId) === null &&
        live !== undefined &&
        live.draftId === after.draftId &&
        live.generation === after.generation &&
        live.content !== null &&
        after.content !== null &&
        sameDraftHostContent(live.content, after.content) &&
        sameNullableChatRunSettings(live.settings, after.settings) &&
        (live.workspace === after.workspace ||
          (live.workspace !== null &&
            after.workspace !== null &&
            sameLandingDraftWorkspace(live.workspace, after.workspace)))
      );
    },
  );
}
