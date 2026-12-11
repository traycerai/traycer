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
