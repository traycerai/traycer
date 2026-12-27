import type { MouseEvent } from "react";
import { MessageSquare } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { displayTitle } from "@/lib/display-title";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import { listedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";

export interface ManagedCommandChatBacklinkProps {
  readonly tabId: string;
  /** The agent that created the command - the list record's `chatId`. */
  readonly chatId: string;
  readonly fallbackHostId: string;
  readonly testId: string;
  readonly className: string | undefined;
}

/**
 * The backlink every managed-command surface carries: from a
 * command back to the agent that created it. Renders nothing when that agent
 * is not in this epic's projection - another user's private chat, or one not
 * yet hydrated - because there would be nothing to open.
 */
export function ManagedCommandChatBacklink(
  props: ManagedCommandChatBacklinkProps,
) {
  const { chatId, tabId } = props;
  const chat = useEpicStore((state) =>
    Object.hasOwn(state.chats.byId, chatId) ? state.chats.byId[chatId] : null,
  );
  const titleKind = useChatTitleKind(chatId);
  const { epicId } = useOpenEpicHandle();
  const { openTile } = useEpicTileNavigation();

  if (chat === null) return null;
  const label = displayTitle(chat.title, titleKind);

  const open = (event: MouseEvent<HTMLButtonElement>) => {
    // The chat's OWN host when the projection knows it, else the surface's
    // bound host. `dedupe` matches on that pair, so a clone that holds two
    // tabs for one copied chat id activates the one this window actually
    // belongs to rather than whichever came first.
    const node = makeOpenableNodeRef({
      id: chatId,
      instanceId: uuidv4(),
      type: "chat",
      name: label,
      hostId: chat.hostId ?? props.fallbackHostId,
    });
    openTile(
      {
        node,
        chatOwnerUserId: listedChatOwner(epicId, node),
        target: { tabId },
        gesture: "explicit",
        modifiers: modifiersFromMouseEvent(event),
        placement: null,
        dedupe: true,
        source: "direct_ui",
      },
      "user",
    );
  };

  return (
    <TooltipWrapper
      label={`Open ${label}`}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        type="button"
        data-testid={props.testId}
        aria-label={`Open ${label}`}
        onClick={(event) => {
          event.stopPropagation();
          open(event);
        }}
        className={cn(
          "inline-flex min-w-0 items-center gap-1 text-ui-xs text-muted-foreground hover:text-foreground",
          props.className,
        )}
      >
        <TaskChatMark
          chat={{ chatId, ownerUserId: null, hostId: chat.hostId }}
          className="size-3"
          mascotSize={12}
          fallback={<MessageSquare className="size-3 shrink-0" aria-hidden />}
        />
        <span className="truncate">{label}</span>
      </button>
    </TooltipWrapper>
  );
}
