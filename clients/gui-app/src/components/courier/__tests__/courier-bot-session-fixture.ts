import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

export const EPIC_ID = "epic-bot-chat";
export const BOT_CHAT_ID = "bot-chat-1";
export const BOT_THREAD_ID = "bot-thread-1";
export const HOST_ID = "host-1";

/**
 * A task holding the bot's chat, for the bubble's actions to read. The caller
 * cools it with `coolAllEpics` once the test is done.
 */
export function openBotSession(botName: string): OpenEpicStoreHandle {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_CHAT_ID, {
      title: botName,
      userId: "owner-1",
      hostId: HOST_ID,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  return handle;
}

/** A bot and a thread held by the same open task session. */
export function openBotThreadSession(botName: string): OpenEpicStoreHandle {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_CHAT_ID, {
      title: botName,
      userId: "owner-1",
      hostId: HOST_ID,
      chatKind: "bot",
    }),
    chatProjection(BOT_THREAD_ID, {
      title: "A thread",
      userId: "owner-1",
      hostId: HOST_ID,
      threadOf: BOT_CHAT_ID,
      parentId: BOT_CHAT_ID,
      chatKind: "thread",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  return handle;
}
