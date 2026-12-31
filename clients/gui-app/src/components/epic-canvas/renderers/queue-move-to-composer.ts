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
import { appendBelow } from "@/components/chat/quote/append-quote-to-draft";

function deliver(address: ChatDraftAddress, moved: JsonContent): void {
  const store = useComposerDraftStore.getState();
  const draft = selectComposerDraft(store.drafts, address)?.content;
  const content =
    draft && contentHasInput(draft)
      ? appendBelow(moved, draft.content ?? [])
      : moved;
  const inherited = hostHeldImageHashes(address.chatId, null);
  const hashes = new Set(blobHashesFromContent(moved));
  for (const hash of blobHashesFromContent(content)) {
    if (inherited.has(hash)) hashes.add(hash);
  }
  setHostHeldImageHashes(address.chatId, null, [...hashes]);
  store.replaceDraft(address, content, null);
}

export function moveToComposer(
  address: ChatDraftAddress,
  content: JsonContent,
): QueueMove {
  return (id, discard) => {
    const holder = `queue-move:${id}`;
    const owner = readDraftOwnerLifetimeSnapshot();
    holdComposerContentImageRoots(holder, content);
    const stopOwner = subscribeDraftOwnerLifetime(discard);
    return (removed) => {
      stopOwner();
      try {
        if (removed && readDraftOwnerLifetimeSnapshot() === owner)
          deliver(address, content);
      } finally {
        releaseComposerContentImageRoots(holder);
      }
    };
  };
}
