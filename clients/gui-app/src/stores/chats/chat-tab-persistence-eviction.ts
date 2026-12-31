import {
  evictChatTabStateForChat,
  evictChatTabStateForEpic,
  promoteChatTabStateToDurable,
} from "@/stores/chats/chat-tab-state-cache";
import {
  evictA2AOpenStoreForChat,
  evictA2AOpenStoresForEpic,
  promoteA2AOpenStoreToDurable,
} from "@/stores/chats/a2a-open-store-context";
import {
  evictActivityGroupOpenStoreForChat,
  evictActivityGroupOpenStoresForEpic,
  promoteActivityGroupOpenStoreToDurable,
} from "@/stores/chats/activity-group-open-store-core";
import {
  evictToolOpenStoreForChat,
  evictToolOpenStoresForEpic,
  promoteToolOpenToDurable,
} from "@/stores/chats/tool-open-store";
import {
  evictSubagentOpenStoreForChat,
  evictSubagentOpenStoresForEpic,
  promoteSubagentOpenToDurable,
} from "@/stores/chats/subagent-open-store";
import {
  evictTileFindUiForChat,
  evictTileFindUiForEpic,
  promoteTileFindUiToDurable,
} from "@/stores/tile-find/tile-find-store";
import {
  evictLastLiveChat,
  evictLastLiveChatsForEpic,
} from "@/stores/chats/last-live-chat";
import {
  chatTabPersistenceChatKey,
  type ChatTabPersistenceIdentity,
} from "@/stores/chats/chat-tab-persistence-key";
import {
  tombstoneChatKey,
  tombstoneEpicPrefixes,
} from "@/stores/chats/chat-tab-persistence-tombstone";
import { readingPositionIdentityForChat } from "@/lib/reading-position/chat-identity";
import {
  tombstoneReadingPositionContent,
  tombstoneReadingPositionEpics,
} from "@/lib/reading-position/service";

type ChatIdentity = Pick<ChatTabPersistenceIdentity, "epicId" | "chatId">;

/**
 * A deleted chat cannot reopen. Tombstone it before evicting its durable
 * state from every registry. Canvas close can promote on either side of
 * the delete response, so each durable write must check the tombstone.
 */
export function evictChatTabPersistenceForChat(identity: ChatIdentity): void {
  tombstoneChatKey(chatTabPersistenceChatKey(identity));
  tombstoneReadingPositionContent(
    readingPositionIdentityForChat({
      ...identity,
      tileInstanceId: `deleted-chat:${identity.chatId}`,
    }),
  );
  evictChatTabStateForChat(identity);
  evictA2AOpenStoreForChat(identity);
  evictActivityGroupOpenStoreForChat(identity);
  evictToolOpenStoreForChat(identity);
  evictSubagentOpenStoreForChat(identity);
  evictTileFindUiForChat(identity);
  evictLastLiveChat(identity);
}

/**
 * Drop durable state across registries on epic deletion or access loss.
 */
export function evictChatTabPersistenceForEpic(epicId: string): void {
  evictChatTabPersistenceForEpics([epicId]);
}

/**
 * Protect the whole batch before eviction. Even beyond the FIFO limit,
 * every prefix must survive until the subsequent canvas close sweep has
 * tried to promote any open tiles.
 */
export function evictChatTabPersistenceForEpics(
  epicIds: ReadonlyArray<string>,
): void {
  tombstoneEpicPrefixes(epicIds.map((epicId) => `${epicId}:`));
  tombstoneReadingPositionEpics(epicIds);
  for (const epicId of epicIds) {
    evictChatTabStateForEpic(epicId);
    evictA2AOpenStoresForEpic(epicId);
    evictActivityGroupOpenStoresForEpic(epicId);
    evictToolOpenStoresForEpic(epicId);
    evictSubagentOpenStoresForEpic(epicId);
    evictTileFindUiForEpic(epicId);
    evictLastLiveChatsForEpic(epicId);
  }
}

/**
 * On canvas close, promote live state before evicting the tab key when
 * the sweep can resolve the chat identity. Inactive tiles may never
 * mount, so component cleanup alone cannot save them. A later scroll
 * save from an active tile takes precedence.
 */
export function promoteChatTabPersistenceToDurable(
  identity: ChatTabPersistenceIdentity,
): void {
  promoteChatTabStateToDurable(identity);
  promoteA2AOpenStoreToDurable(identity);
  promoteActivityGroupOpenStoreToDurable(identity);
  promoteToolOpenToDurable(identity);
  promoteSubagentOpenToDurable(identity);
  promoteTileFindUiToDurable(identity);
}
