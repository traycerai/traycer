import { subscribeChatDeletions } from "@/lib/chats/deleted-chat-tabs";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import type { QueryClient } from "@tanstack/react-query";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { composingChatTiles } from "@/components/chat/composer/composer-composition";
import { readCachedChatPublicationId } from "@/hooks/chats/use-chat-publication-targets";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  hasHeldComposerWriting,
  subscribeHeldComposerDrafts,
} from "@/stores/composer/held-composer-draft";
import { useInterviewDraftStore } from "@/stores/composer/interview-draft-store";
import {
  retireDeletedChatTiles,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { TILE_KIND_PUBLISHED_CHAT } from "@/stores/epics/canvas/tile-kinds";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { chatRetractionReason } from "@/stores/epics/open-epic/chat-retraction";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

export function deletedChatKey(
  cloudChatId: string,
  ownerUserId: string,
): string {
  return JSON.stringify([cloudChatId, ownerUserId]);
}

function hasWriting(address: ChatDraftAddress): boolean {
  const draft = selectComposerDraft(
    useComposerDraftStore.getState().drafts,
    address,
  );
  if (
    draft &&
    (draft.browserAnnotations.length ||
      !isEmptyLandingDraftContent(draft.content))
  )
    return true;
  const answers =
    useInterviewDraftStore.getState().draftsByAddress[chatDraftKey(address)];
  return (
    Object.values(answers ?? {}).some((row) =>
      row?.answers.some(
        (answer) =>
          answer.selected.length ||
          answer.selectedOptionIndices?.length ||
          answer.otherSelected ||
          answer.otherText.trim(),
      ),
    ) || hasHeldComposerWriting(address)
  );
}

/** Keep per-instance evidence through cloud answers, never across task sessions. */
export function deletionSession(handle: OpenEpicStoreHandle) {
  return { handle, owners: new WeakMap<EpicCanvasTileRef, string>() };
}

interface Observation extends ReturnType<typeof deletionSession> {
  readonly viewer: string;
  readonly client: QueryClient;
  readonly onDemand: (needed: boolean) => void;
  readonly deleted: ReadonlySet<string>;
}

/** Remember ownership for an untagged live instance only while its own
 * computer's row proves it. A restored id by itself is never an owner. */
export function observeDeletedChatTiles({
  handle,
  owners,
  viewer,
  client,
  deleted,
  onDemand,
}: Observation): () => void {
  const { epicId, store } = handle;
  let blocked = false;
  let pending = false;
  let disposed = false;

  function currentViewer() {
    const auth = useAuthStore.getState();
    return (
      handle.userId === viewer &&
      auth.profile?.userId === viewer &&
      auth.contextMetadata?.userId === viewer
    );
  }

  function holdsWriting(tile: EpicCanvasTileRef, chatId: string) {
    return (
      composingChatTiles.has(tile.instanceId) || hasWriting({ epicId, chatId })
    );
  }

  function retires(tile: EpicCanvasTileRef): boolean {
    if (disposed || !currentViewer()) return false;
    const published = tile.type === TILE_KIND_PUBLISHED_CHAT;
    if (!published && tile.type !== "chat") return false;
    if (published && tile.taskId !== epicId) return false;
    const chatId = published ? tile.chatId : tile.id;
    const hostId = published ? tile.ownerHostId : tile.hostId;
    const ownerUserId = tile.ownerUserId ?? owners.get(tile);
    if (!ownerUserId) return false;
    const removed = chatRetractionReason(store.getState(), {
      chatId,
      hostId,
      ownerUserId,
    });
    if (removed !== "deleted") {
      if (removed !== null || deleted.size === 0) return false;
      // Local ids can fork. A missing redirect is not a positive mapping.
      if (!cloudDeleted(published, chatId, hostId, ownerUserId)) return false;
    }
    if (holdsWriting(tile, chatId)) {
      blocked = true;
      return false;
    }
    return true;
  }

  function cloudDeleted(
    published: boolean,
    chatId: string,
    hostId: string,
    ownerUserId: string,
  ) {
    const publication = published
      ? chatId
      : readCachedChatPublicationId(client, hostId, epicId, {
          chatId,
          viewerUserId: viewer,
        });
    return (
      !!publication &&
      deleted.has(deletedChatKey(cloudChatIdOf(publication), ownerUserId))
    );
  }

  function needsAnswer(tile: EpicCanvasTileRef): boolean {
    if (tile.type === TILE_KIND_PUBLISHED_CHAT) return tile.taskId === epicId;
    if (tile.type !== "chat") return false;
    const rows = store.getState().chats.byId;
    const row = Object.hasOwn(rows, tile.id) ? rows[tile.id] : null;
    if (row && row.hostId === tile.hostId && row.userId) {
      owners.set(tile, row.userId);
      return false;
    }
    return (
      !!(tile.ownerUserId ?? owners.get(tile)) &&
      readCachedChatPublicationId(client, tile.hostId, epicId, {
        chatId: tile.id,
        viewerUserId: viewer,
      }) !== null
    );
  }

  function reconcile() {
    pending = false;
    if (disposed || !currentViewer()) return;
    const { chatRetractions } = store.getState();
    const { tabsById, canvasByTabId } = useEpicCanvasStore.getState();
    let demand = false;
    for (const [tabId, tab] of Object.entries(tabsById)) {
      if (tab?.epicId !== epicId) continue;
      for (const tile of Object.values(
        canvasByTabId[tabId]?.tilesByInstanceId ?? {},
      )) {
        if (tile && needsAnswer(tile)) demand = true;
      }
    }
    onDemand(demand);
    blocked = false;
    if (deleted.size || Object.keys(chatRetractions).length)
      retireDeletedChatTiles(epicId, retires);
  }

  // Read the settled store after all deltas and editor flushes in this turn.
  function schedule() {
    if (pending || disposed) return;
    pending = true;
    queueMicrotask(reconcile);
  }
  function draftChanged() {
    if (blocked) schedule();
  }
  const stop = [
    store.subscribe((next, prev) => {
      if (
        next.chatRetractions !== prev.chatRetractions ||
        next.chats !== prev.chats
      )
        schedule();
    }),
    useEpicCanvasStore.subscribe((next, prev) => {
      if (
        next.canvasByTabId === prev.canvasByTabId &&
        next.closedTilePayloadsByTabId === prev.closedTilePayloadsByTabId
      )
        return;
      for (const [id, tab] of Object.entries(next.tabsById)) {
        if (tab?.epicId !== epicId) continue;
        if (
          next.canvasByTabId[id]?.tilesByInstanceId !==
            prev.canvasByTabId[id]?.tilesByInstanceId ||
          next.closedTilePayloadsByTabId[id] !==
            prev.closedTilePayloadsByTabId[id]
        ) {
          schedule();
          return;
        }
      }
    }),
    client.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "success" &&
        hostQueryKeys.matchesTaskMethodOnAnyHost(
          event.query.queryKey as readonly unknown[],
          "epic.listChatPublicationTargets",
          epicId,
        )
      )
        schedule();
    }),
    useComposerDraftStore.subscribe(draftChanged),
    useInterviewDraftStore.subscribe(draftChanged),
    subscribeHeldComposerDrafts(draftChanged),
    composingChatTiles.subscribe(draftChanged),
  ];
  reconcile();
  return () => {
    disposed = true;
    for (const unsubscribe of stop) unsubscribe();
  };
}

export function listenForOwnChatDeletions() {
  return subscribeChatDeletions((gone) => {
    const { profile, contextMetadata } = useAuthStore.getState();
    if (
      profile?.userId !== gone.viewerUserId ||
      contextMetadata?.userId !== gone.viewerUserId
    )
      return;
    useEpicCanvasStore
      .getState()
      .closeConfirmedDeletedAgentTiles(gone.epicId, gone.chatId, gone.hostId, {
        ownerUserId: gone.ownerUserId,
        publicationChatId: gone.publicationChatId,
      });
  });
}
