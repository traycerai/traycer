import { readHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import { DEFAULT_EPIC_NODE_NAMES } from "@/lib/artifacts/node-display";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import {
  botsForPane,
  censusOf,
  classifiableChat,
  type ClassifiableTaskChat,
} from "./classify-task-chat";

/**
 * Bot chats to open when a task has no saved layout.
 *
 * Most recently updated first, so the caller can make that tab active and
 * leftmost. Archived chats and every other role stay out. A chat whose owner
 * is known to refuse this task's store opens its published copy. Any other
 * opens live, because owner reachability is a mounted read: a live tile whose
 * owner turns out unreachable shows the published copy itself, taking the
 * owner from the same projection row.
 */
export function landingBotTiles(args: {
  readonly taskId: string;
  readonly chats: ChatsSlice;
  readonly terminalAgentIds: ReadonlyArray<string>;
  readonly sessionHostId: string;
}): ReadonlyArray<EpicCanvasTileRef> {
  const census = censusOf({
    chatIds: args.chats.allIds,
    terminalAgentIds: args.terminalAgentIds,
  });
  const records: ClassifiableTaskChat[] = [];
  for (const id of args.chats.allIds) {
    if (!Object.hasOwn(args.chats.byId, id)) continue;
    records.push(classifiableChat(args.chats.byId[id]));
  }
  const tiles: EpicCanvasTileRef[] = [];
  for (const bot of botsForPane(records, census)) {
    if (!Object.hasOwn(args.chats.byId, bot.id)) continue;
    const chat = args.chats.byId[bot.id];
    const name =
      chat.title.length === 0 ? DEFAULT_EPIC_NODE_NAMES.chat : chat.title;
    tiles.push(
      makeChatOpenTileRef({
        taskId: args.taskId,
        chatId: bot.id,
        name,
        ownerHostId: chat.hostId,
        ownerUserId: chat.userId,
        ownerIsUnreachable: false,
        ownerRefusesStore: readHostRefusesEpicStore(chat.hostId, args.taskId),
        sessionHostId: args.sessionHostId,
      }),
    );
  }
  return tiles;
}
