import type { JsonContent } from "@traycer/protocol/common/registry";
import type { QueueMove } from "@/stores/chats/pending-queue-moves";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { contentHasInput } from "@/lib/composer/composer-blocks";
import {
  holdComposerContentImageRoots,
  releaseComposerContentImageRoots,
} from "@/lib/composer/composer-content-image-roots";
import {
  hostHeldImageHashes,
  setHostHeldImageHashes,
} from "@/lib/composer/host-held-image-hashes";
import { blobHashesFromContent } from "@/lib/drafts/draft-write-codec";
import {
  readDraftOwnerLifetimeSnapshot,
  subscribeDraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { appendBelow } from "@/components/chat/quote/append-quote-to-draft";

type Join = (
  draft: JsonContent | undefined,
  inherited: Iterable<string>,
) => {
  readonly content: JsonContent;
  readonly inherited: string[];
};

// A pencil can open after the request left. Move belongs to the draft it
// put aside, never to the correction the person might now be submitting.
const editing = new Map<string, (join: Join) => boolean>();
export function registerQueueEditDraft(
  tile: string,
  receive: (join: Join) => boolean,
): () => void {
  editing.set(tile, receive);
  return () => {
    if (editing.get(tile) === receive) editing.delete(tile);
  };
}

function deliver(
  tile: string,
  address: ChatDraftAddress,
  moved: JsonContent,
): void {
  const join: Join = (draft, inherited) => {
    const content =
      draft && contentHasInput(draft)
        ? appendBelow(moved, draft.content ?? [])
        : moved;
    const prior = new Set(inherited);
    const hashes = new Set(blobHashesFromContent(moved));
    for (const hash of blobHashesFromContent(content)) {
      if (prior.has(hash)) hashes.add(hash);
    }
    return { content, inherited: [...hashes] };
  };
  if (editing.get(tile)?.(join)) return;
  const store = useComposerDraftStore.getState();
  const draft = selectComposerDraft(store.drafts, address);
  const next = join(draft?.content, hostHeldImageHashes(address.chatId, null));
  setHostHeldImageHashes(address.chatId, null, next.inherited);
  store.replaceDraft(address, next.content, null);
}

export function moveToComposer(
  tile: string,
  address: ChatDraftAddress,
  content: JsonContent,
): QueueMove {
  return (id, discard) => {
    const holder = `queue-move:${id}`;
    const owner = readDraftOwnerLifetimeSnapshot();
    holdComposerContentImageRoots(holder, content);
    const stopOwner = subscribeDraftOwnerLifetime(discard);
    // The canvas keeps a background tab's instance through an unmount.
    const stopCanvas = useEpicCanvasStore.subscribe((state, before) => {
      if (state.canvasByTabId === before.canvasByTabId) return;
      if (
        !Object.values(state.canvasByTabId).some(
          (canvas) => canvas?.tilesByInstanceId[tile] !== undefined,
        )
      )
        discard();
    });
    return (removed) => {
      stopCanvas();
      stopOwner();
      try {
        if (removed && readDraftOwnerLifetimeSnapshot() === owner)
          deliver(tile, address, content);
      } finally {
        releaseComposerContentImageRoots(holder);
      }
    };
  };
}
