import type { ChatTitleSearchRequest } from "@traycer/protocol/host/epic/chat-title-search";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { openListedTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import {
  useChatTitleSearch,
  type ChatTitleSearch,
} from "@/hooks/chats/use-chat-title-search";
import {
  cloudChatOpensLive,
  makeChatOpenTileRef,
} from "@/lib/chats/chat-open-tile-ref";
import { readChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { hostRefusesEpicStore } from "@/lib/chats/host-older-than-data-refusals";
import { openTileIntoTargetGroup } from "@/lib/commands/actions";
import { useActiveEpicHandle } from "@/lib/commands/sources/open/use-active-epic-projection";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import { displayTitle } from "@/lib/display-title";
import { useHostBinding } from "@/lib/host";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";

export const OPENER_TITLE_ROLES: ChatTitleSearchRequest["roles"] = [
  "bot",
  "thread",
];
export const BOT_TITLE_ROLES: ChatTitleSearchRequest["roles"] = ["bot"];
export const THREAD_TITLE_ROLES: ChatTitleSearchRequest["roles"] = ["thread"];

export interface ArchivedPaletteSearch extends ChatTitleSearch {
  readonly items: readonly CommandItem[];
}

export function useArchivedPaletteSearch(args: {
  readonly ctx: CommandContext;
  readonly text: string;
  readonly roles: ChatTitleSearchRequest["roles"];
}): ArchivedPaletteSearch {
  const { ctx, text, roles } = args;
  const handle = useActiveEpicHandle(ctx.activeEpicId);
  const directory = useHostBinding()?.directory ?? null;
  const search = useChatTitleSearch({
    handle,
    text,
    roles,
    archived: "only",
    limit: 25,
  });
  const items: CommandItem[] = search.hits.map((hit) => {
    const label = displayTitle(
      hit.title,
      hit.role === "artifact-chat" ? "chat" : (hit.role ?? "chat"),
    );
    return {
      id: `open:chats:archived:${hit.chatId}`,
      label,
      description: null,
      keywords: [],
      group: "open",
      scope: "bots",
      shortcut: null,
      actionId: null,
      subpage: null,
      run: () => {
        if (
          handle === null ||
          getOpenEpicRegistry().peek(handle.epicId) !== handle
        )
          return;
        const ownerHostId = hit.originHostId;
        if (ctx.targetGroupId === null) {
          openListedTaskChat(
            handle.epicId,
            {
              chatId: hit.chatId,
              name: label,
              ownerHostId,
              ownerUserId: hit.ownerUserId,
            },
            null,
          );
          return;
        }
        const sessionHostId =
          getEpicSessionHandleHostId(handle) ?? handle.hostId;
        const owner = readHostDirectoryEntry(ownerHostId);
        openTileIntoTargetGroup({
          tabId: ctx.activeTabId,
          groupId: ctx.targetGroupId,
          ref: makeChatOpenTileRef({
            taskId: handle.epicId,
            chatId: hit.chatId,
            name: label,
            ownerHostId,
            ownerUserId: hit.ownerUserId,
            sessionHostId,
            ownerIsUnreachable:
              ownerHostId !== sessionHostId && !cloudChatOpensLive(owner),
            ownerRefusesStore: hostRefusesEpicStore({
              hostId: ownerHostId,
              epicId: handle.epicId,
              hostVersion: owner?.version ?? null,
            }),
            ownerPoolState: readChatOwnerPoolState(ownerHostId, directory),
          }),
          dedupe: false,
          navigateNestedFocus: ctx.router.navigateNestedFocus,
        });
      },
    };
  });
  return { ...search, items };
}

export function showsArchivedSearch(
  search: ArchivedPaletteSearch | undefined,
): boolean {
  return (
    search !== undefined &&
    (search.status === "loading" ||
      search.status === "error" ||
      search.items.length > 0)
  );
}
