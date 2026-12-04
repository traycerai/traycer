import { useMemo } from "react";
import { AtSign } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { useStore } from "zustand";

import {
  appendMentionToDraft,
  appendMentionToNewConversationDraft,
} from "@/components/chat/quote/append-mention-to-draft";
import {
  chatTargetMeta,
  resolveQuoteChatTargets,
} from "@/components/epic-canvas/renderers/chat-target-menu/quote-chat-targets";
import { useSidebarChatOrder } from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import type { MentionAttachment } from "@/lib/composer/types";
import { displayTitle } from "@/lib/display-title";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useLastFocusedChatStore } from "@/stores/chat/last-focused-chat-store";
import { useOpenTileContentIds } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";

interface FileTreeRowMentionSubmenuProps {
  readonly epicId: string;
  readonly tabId: string;
  /** The host the row's file lives on; only its chats can resolve the chip. */
  readonly hostId: string;
  readonly mention: MentionAttachment;
}

/**
 * "Mention in Chat" for a file tree row: the roster every send-to-chat surface
 * offers, as a submenu. Picking a chat appends the row's mention chip to that
 * chat's draft and brings the chat forward; nothing is sent.
 *
 * A workspace path exists on one host, so a chat bound elsewhere is listed but
 * disabled, and a new chat is created on the row's host - the same rule a
 * terminal quote follows.
 */
export function FileTreeRowMentionSubmenu(
  props: FileTreeRowMentionSubmenuProps,
) {
  const { epicId, tabId, hostId, mention } = props;
  const handle = useOpenEpicHandle();
  const chats = useStore(handle.store, (state) => state.chats);
  const orderedChatIds = useSidebarChatOrder(epicId);
  const openChatIds = useOpenTileContentIds(tabId);
  const lastFocusedChatId = useLastFocusedChatStore(
    (state) => state.chatIdByEpicId[epicId] ?? null,
  );
  const openNewConversationModal = useNewConversationModalOpenStore(
    (state) => state.open,
  );
  const { openTile } = useEpicTileNavigation();
  const sessionHostId = useEpicSessionHostId();
  const targets = useMemo(
    () =>
      resolveQuoteChatTargets({
        orderedChatIds,
        chats,
        openChatIds,
        lastFocusedChatId,
        sourceHostId: hostId,
      }),
    [orderedChatIds, chats, openChatIds, lastFocusedChatId, hostId],
  );

  const mentionInChat = (chatId: string) => {
    if (!Object.hasOwn(chats.byId, chatId)) return;
    const chat = chats.byId[chatId];
    // Draft first: a composer that is not mounted yet reads this as its
    // initial content, and a mounted one syncs and focuses on the store bump.
    appendMentionToDraft({ epicId, chatId }, mention);
    openTile(
      tileIntent(
        {
          id: chat.id,
          instanceId: uuidv4(),
          type: "chat",
          name: displayTitle(chat.title, "agent"),
          // A legacy chat with no recorded host opens on the Task's own,
          // as it does from the chats list. The mention is content, not a
          // binding, so the row's host is only the last resort.
          hostId: chat.hostId ?? sessionHostId ?? hostId,
        },
        { tabId },
        "explicit",
        "direct_ui",
      ),
      "user",
    );
  };

  const mentionInNewChat = () => {
    appendMentionToNewConversationDraft(epicId, mention);
    openNewConversationModal({
      epicId,
      tabId,
      placement: null,
      parentId: null,
      hostId,
    });
  };

  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger data-testid="epic-file-tree-row-mention">
        <AtSign className="size-3.5" aria-hidden />
        <span>Mention in Chat</span>
      </ContextMenuSubTrigger>
      <ContextMenuSubContent data-testid="epic-file-tree-row-mention-menu">
        {targets.map((target) => {
          const meta = chatTargetMeta(target);
          return (
            <ContextMenuItem
              key={target.chatId}
              disabled={target.isOnOtherHost}
              onSelect={() => mentionInChat(target.chatId)}
            >
              <span className="min-w-0 flex-1 truncate">{target.title}</span>
              {meta === null ? null : (
                <span className="shrink-0 text-ui-xs text-muted-foreground">
                  {meta}
                </span>
              )}
            </ContextMenuItem>
          );
        })}
        {targets.length > 0 ? <ContextMenuSeparator /> : null}
        <ContextMenuItem
          data-testid="epic-file-tree-row-mention-new-chat"
          onSelect={mentionInNewChat}
        >
          New chat
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}
