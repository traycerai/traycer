import {
  blobClientOnPress,
  sendOnPress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  draftMirrorRequestLifetime,
  draftMirrorWriteIsCurrent,
  draftMirrorWriteSignal,
  mirroredDraftWriteSignal,
} from "./draft-mirror-write-lifetime";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { v4 as uuidv4 } from "uuid";
import { toast } from "sonner";
import type { DraftOpening } from "@traycer/protocol/persistence/draft/opening";
import { displayTitle } from "@/lib/display-title";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { prefixedThreadTitle } from "@/lib/bots-in-tasks/thread-title";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { openChatDraftForOpening } from "@/stores/task-bots/chat-draft-store";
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
  isDraftsCapabilityMissing,
  RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
} from "@/lib/drafts/draft-capability";
import {
  accountWriteLifetimeCurrent,
  accountPreferencesServedByMainProcess,
  captureAccountWriteLifetime,
  currentDesktopClearRevision,
  preferenceStorage,
} from "@/lib/persist/preference-storage";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import {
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
import { returnedSandboxFor } from "@/lib/sandboxes/returned-sandbox";
import { activateTabIntent } from "@/lib/tab-navigation";
import {
  openEpicTabIntent,
  resourceEpicTabIntent,
} from "@/lib/tab-navigation/intents";
import {
  applyComposerHostDeleteAtAddress,
  applyComposerHostDocument,
  currentComposerAccountId,
  readComposerDraftSnapshot,
  persistComposerDraftDiscard,
  recordPendingSubmittedDraftDelete,
  restoreDeletedComposerDraft,
  useComposerDraftStore,
  type DraftState,
} from "@/stores/composer/composer-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  applyNewChatHostDelete,
  applyNewChatHostDocument,
  findNewChatByDraftId,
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

/**
 * `deleted: false` means nothing was removed anywhere - the caller shows no
 * `Deleted` toast rather than claiming a delete that did not happen, and says
 * so when the draft was `busy` with work on its way in. `undo` is null for
 * a row this host does not own: a retract has no local snapshot to restore.
 * Undo returns whether it restored the local buffer.
 */
/** An undo offered before a clear in any window restores nothing after it. */
function untilCleared(
  undo: (press: WritePress) => boolean,
): (press: WritePress) => boolean {
  const offeredAt = preferenceStorage.writeClearRevision();
  const offeredOwner = currentComposerAccountId();
  const offeredLifetime = captureAccountWriteLifetime();
  return (press) =>
    preferenceStorage.writeClearRevision() === offeredAt &&
    currentComposerAccountId() === offeredOwner &&
    accountWriteLifetimeCurrent(offeredLifetime) &&
    undo(press);
}

export type DraftRowDeleteOutcome =
  | {
      readonly deleted: false;
      /** Work is still on its way into the draft: nothing was deleted. */
      readonly busy?: true;
    }
  | {
      readonly deleted: true;
      readonly undo: ((press: WritePress) => boolean) | null;
      readonly expireUndo?: () => void;
    };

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
 * Open an unsent New bot or New thread from the list: its tab on this
 * device, with the ids its opening froze, so a Send here creates the same
 * chat any other device would. Once that chat exists in an open task, the
 * row is the chat's own draft and opens as the chat.
 */
export function openOpeningDraftRow(
  navigate: NavigateFn,
  row: {
    readonly chatId: string;
    readonly epicId: string;
    readonly epicTitle: string | null;
    readonly chatTitle: string | null;
    readonly ownerHostId: string | null;
    readonly opening: DraftOpening;
    readonly accountId: string | null | undefined;
  },
): void {
  const chats = getOpenEpicRegistry().peek(row.epicId)?.store.getState()
    .chats.byId;
  const userId = currentComposerAccountId();
  const hostId = row.ownerHostId;
  if (userId === null || row.accountId !== userId) return;
  if ((chats && Object.hasOwn(chats, row.chatId)) || !hostId) {
    openChatDraftRow(navigate, row);
    return;
  }
  const lifetime = captureAccountWriteLifetime();
  void openChatDraftForOpening(
    { userId, epicId: row.epicId, hostId },
    row.chatId,
    row.opening,
  )
    .then((draft) => {
      if (
        currentComposerAccountId() !== userId ||
        !accountWriteLifetimeCurrent(lifetime)
      ) {
        return;
      }
      const prefix = draft.fork?.titlePrefix ?? null;
      const title =
        prefix === null
          ? (draft.anchorTitle ?? "")
          : prefixedThreadTitle(
              prefix,
              extractPlainTextFromComposerJSONContent(
                readComposerDraftSnapshot({
                  epicId: draft.epicId,
                  chatId: draft.chatId,
                }).content,
              ),
            );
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
            node: {
              type: "chat-draft",
              id: draft.id,
              instanceId: uuidv4(),
              hostId,
              name: displayTitle(title, row.opening.thread ? "thread" : "bot"),
            },
          },
          includeNestedFocus: true,
        }),
        undefined,
      );
    })
    .catch(() =>
      toast.error("Couldn't open the draft on this device. Try again."),
    );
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
    readonly ownerHostId: string | null;
  },
): boolean {
  if (row.ownerHostId === null) return false;
  const tabId = useEpicCanvasStore
    .getState()
    .resolveTargetTabForEpic(row.epicId, row.epicTitle ?? undefined);
  activateTabIntent(
    navigate,
    openEpicTabIntent({ epicId: row.epicId, focus: undefined }),
    undefined,
  );
  // A message given back on a sandbox opens unnamed, as its give-back does:
  // the composer then stages that sandbox again, so Send goes there. Only
  // for the account it was returned under: another's is never restored.
  const returned = returnedSandboxFor(
    useNewConversationModalStore.getState().draftPatchesByEpicId[row.epicId]
      ?.returnedSandbox ?? null,
    useAuthStore.getState().contextMetadata?.userId ?? null,
  );
  useNewConversationModalOpenStore.getState().open({
    epicId: row.epicId,
    tabId,
    placement: null,
    parentId: null,
    hostId: returned === null ? row.ownerHostId : null,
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
    undo: untilCleared(() => {
      if (!undoAvailable || !canRestore()) return false;
      const restoredId = restoreLandingDraft(draft, key, canRestore);
      if (restoredId === null) return false;
      undoAvailable = false;
      retirement?.restore(restoredId);
      return true;
    }),
    ...(retirement === undefined
      ? {}
      : {
          expireUndo: () => {
            undoAvailable = false;
            retirement.finish();
          },
        }),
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
  if (row.kind === "landing" || row.ownerHostId === POOL_HOST_ID) return null;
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
    if (hasDraftMirrorSession(row.ownerHostId)) return;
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
  return (
    sameNullableChatRunSettings(
      mirror.settings,
      runSettingsFromDraftEcho(portable.runSettings, mirror.settings),
    ) &&
    (mirror.workspace === workspace ||
      (mirror.workspace !== null &&
        workspace !== null &&
        sameLandingDraftWorkspace(mirror.workspace, workspace)))
  );
}

/**
 * Delete a chat row: empty the local buffer, retire its draft identity, and
 * tombstone the host row through the owner host.
 *
 * `clearDraft` upserts an EMPTY row rather than deleting one (it routes through
 * `replaceDraft`), which the read model hides by filtering empties - so the
 * host tombstone below is what actually removes the row, and it has to be sent
 * here because the chat whose draft this is, is not mounted (C1).
 */
export function deleteComposerDraftRow(
  row: {
    readonly epicId: string;
    readonly chatId: string;
    readonly draftId: string;
    readonly ownerHostId: string | null;
    readonly foreign: boolean;
  },
  client: DraftClient,
): DraftRowDeleteOutcome {
  const address = { epicId: row.epicId, chatId: row.chatId };
  const before = readComposerDraftSnapshot(address);
  if (before.draftId !== row.draftId) return { deleted: false };
  if (!persistComposerDraftDiscard(address, before))
    return { deleted: false, busy: true };
  const live = readComposerDraftSnapshot(address);
  if (live.draftId !== null && live.draftId !== row.draftId)
    return { deleted: false };
  const store = useComposerDraftStore.getState();
  if (live.draftId === row.draftId) {
    store.clearDraft(address);
    // Retire the id before the host request so the next edit gets a new id.
    store.fenceAndDetachSubmittedDraft(
      address,
      row.draftId,
      row.foreign ? null : row.ownerHostId,
    );
  } else if (!row.foreign && row.ownerHostId !== null) {
    // Main may have projected the durable discard before this window cleared.
    recordPendingSubmittedDraftDelete(row.draftId, row.ownerHostId);
  }
  // Undo may restore only this cleared buffer, never a later edit.
  const cleared = readComposerDraftSnapshot(address);
  const undo = row.foreign
    ? null
    : untilCleared((press) => {
        const after = restoreDeletedComposerDraft(
          address,
          cleared,
          before,
          row.ownerHostId,
        );
        if (after === null) return false;
        publishRestoredComposer(address, after, {
          hostId: row.ownerHostId,
          client,
          press,
        });
        return true;
      });
  if (row.ownerHostId === null) return { deleted: true, undo };
  if (row.foreign) {
    store.recordPendingSubmittedDraftRetract(row.draftId, row.ownerHostId);
    if (client !== null) {
      settleComposerDelete(
        client.requestAsVersion(
          "drafts.retract",
          { draftId: row.draftId },
          {
            ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
            ...draftMirrorRequestLifetime(draftMirrorWriteSignal()),
          },
        ),
        row.draftId,
      );
    }
    return { deleted: true, undo };
  }
  if (hasDraftMirrorSession(row.ownerHostId)) {
    // A mounted session is preferred for the same reason a landing delete
    // prefers one: it serializes the tombstone behind this host's in-flight
    // upserts. The receipt this fence recorded is what it acts on.
    void retrySubmittedDraftDelete(row.draftId);
    return { deleted: true, undo };
  }
  if (client !== null) {
    settleComposerDelete(
      client.requestAsVersion(
        "drafts.delete",
        { draftId: row.draftId },
        {
          ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
          ...draftMirrorRequestLifetime(draftMirrorWriteSignal()),
        },
      ),
      row.draftId,
    );
  }
  return { deleted: true, undo };
}

/**
 * A restored draft has a durable route. If a live mirror cannot flush it,
 * try the direct host client and leave the row dirty on a failure.
 */
function publishRestoredComposer(
  address: ChatDraftAddress,
  after: DraftState,
  owner: {
    readonly hostId: string | null;
    readonly client: DraftClient;
    readonly press: WritePress;
  },
): void {
  const { hostId: ownerHostId, client, press } = owner;
  if (ownerHostId === null || client === null) return;
  if (
    hasDraftMirrorSession(ownerHostId) ||
    composerBoundHostId(address) !== null
  )
    return;
  if (after.draftId === null) return;
  void publishRestoredDraft(
    { hostId: ownerHostId, client, press },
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
      opening: after.opening ?? null,
    }),
    applyComposerHostDocument,
    () =>
      !hasDraftMirrorSession(ownerHostId) &&
      composerBoundHostId(address) === null &&
      readComposerDraftSnapshot(address).draftId === after.draftId,
  );
}

/**
 * Send a restored row's first write on the owner host's client and apply the
 * answer. Best-effort, like every other unmounted-surface write here: a
 * failure leaves a dirty local row for the next session that binds it.
 */
async function publishRestoredDraft(
  owner: {
    readonly hostId: string;
    readonly client: VersionedHostRequester<HostRpcRegistry>;
    readonly press: WritePress;
  },
  write: DraftWrite,
  apply: (document: DraftDocument) => void,
  stillUnmounted: () => boolean,
): Promise<void> {
  const { hostId, client, press } = owner;
  const signal = draftMirrorWriteSignal();
  try {
    await putDraftBlobsForWrite(
      hostId,
      blobClientOnPress(press, client),
      write,
      {
        ownerUserId: currentDraftBlobOwnerId(),
        lifetime: mirroredDraftWriteSignal(signal, write.draftId, write.kind),
      },
    );
    // Blob upload yielded: a mounted session may now own this write.
    if (
      !draftMirrorWriteIsCurrent(signal) ||
      !stillUnmounted() ||
      writePressEnded(press)
    )
      return;
    const response = await sendOnPress(press, "drafts.upsert", null, () =>
      upsertMirroredDraft(owner, write, signal),
    );
    if (draftMirrorWriteIsCurrent(signal) && !writePressEnded(press))
      apply(response.draft);
  } catch (error: unknown) {
    if (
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

/**
 * Clear the receipt once the host has answered. `absent` is as terminal as
 * `deleted` (ownership never moves), and a host too old for the method has
 * nothing to owe; anything else leaves the receipt pending, for whichever
 * session for that host mounts next to retry.
 */
function settleComposerDelete(answer: Promise<unknown>, draftId: string): void {
  const lifetime = captureAccountWriteLifetime();
  const owner = currentComposerAccountId();
  const stillCurrent = (): boolean =>
    currentComposerAccountId() === owner &&
    accountWriteLifetimeCurrent(lifetime);
  void answer.then(
    () => {
      if (stillCurrent()) {
        useComposerDraftStore.getState().completeSubmittedDraftDelete(draftId);
      }
    },
    (error: unknown) => {
      if (isDraftsCapabilityMissing(error)) {
        if (stillCurrent()) {
          useComposerDraftStore
            .getState()
            .completeSubmittedDraftDelete(draftId);
        }
        return;
      }
      appLogger.warn("[drafts] direct chat draft delete failed", {
        error: describeLogError(error),
      });
    },
  );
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
  const boundHostId = newChatBoundHostId(row.epicId);
  const routed = boundHostId !== null && hasDraftMirrorSession(boundHostId);
  const before =
    useNewConversationModalStore.getState().draftPatchesByEpicId[row.epicId] ??
    null;
  useNewConversationModalStore.getState().clearDraft(row.epicId, press);
  const cleared =
    useNewConversationModalStore.getState().draftPatchesByEpicId[row.epicId];
  if (!routed && client !== null && row.ownerHostId !== null) {
    void client
      .requestAsVersion(
        "drafts.delete",
        { draftId: row.draftId },
        {
          ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
          ...draftMirrorRequestLifetime(draftMirrorWriteSignal()),
        },
      )
      .catch((error: unknown) => {
        if (isDraftsCapabilityMissing(error)) return;
        appLogger.warn("[drafts] direct new-chat draft delete failed", {
          error: describeLogError(error),
        });
      });
  }
  const content = before?.content ?? null;
  if (before === null || content === null) return { deleted: true, undo: null };
  return {
    deleted: true,
    undo: untilCleared((press) => {
      if (
        useNewConversationModalStore.getState().draftPatchesByEpicId[
          row.epicId
        ] !== cleared
      ) {
        return false;
      }
      restoreNewChatDraft(row, before, content, { client, press });
      return true;
    }),
  };
}

/**
 * Put a deleted new-agent draft back. `setContent` mints a fresh identity (the
 * old entry is gone, receipts and all), and the remaining setters compare
 * before writing, so each one either restores its field or is a no-op. The
 * workspace goes back through `addResolvedFolders` with NO folders: merging
 * nothing onto the snapshot yields the snapshot, and the entry's own workspace
 * is null at that point, so the seed is written through verbatim - primary
 * folder included.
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
  if (patch.workspace !== null) {
    store.addResolvedFolders(epicId, patch.workspace, []);
  }
  if (patch.selection !== null) store.setSelection(epicId, patch.selection);
  store.setReturnedSandbox(epicId, patch.returnedSandbox ?? null);
  if (ownerHostId === null || client === null) return;
  if (newChatBoundHostId(epicId) !== null) return;
  const after =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  if (after === undefined || after.draftId === null || after.content === null) {
    return;
  }
  void publishRestoredDraft(
    { hostId: ownerHostId, client, press },
    composerDraftWrite({
      draftId: after.draftId,
      kind: "new-chat",
      target: newChatTarget(epicId),
      revision: 0,
      lastTouchedAt: after.lastTouchedAt,
      content: after.content,
      selection: after.selection,
      runSettings: after.settings,
      workspace: after.workspace,
      closed: false,
      // New-chat drafts live on the epic's host and are never forked.
      supersedes: null,
      opening: null,
    }),
    applyNewChatHostDocument,
    () => newChatBoundHostId(epicId) === null,
  );
}
