import { useRef, type ReactNode } from "react";
import { SidebarDropdownMenuItems } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { tileChatIdentity } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import type { IdentityAvatarSize } from "@/components/task-bots/bot-mascot-frame";
import { chatRow } from "@/components/task-bots/chat-rows";
import { TaskChatTabIcon } from "@/components/task-bots/task-chat-mark-icon";
import type { TaskChatTabIdentity } from "@/components/task-bots/task-chat-mark";
import { BotSettingsMenuContent } from "@/components/task-bots/task-panel/bot-row-menu";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useOpenBotSkills } from "@/hooks/skill-store/use-open-bot-skills";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { displayTitle } from "@/lib/display-title";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

interface BotAvatarMenuProps {
  readonly epicId: string;
  /** The open tab of the bot's chat. */
  readonly tile: EpicCanvasTileRef;
  readonly size: IdentityAvatarSize;
  /** The edge of the avatar its menu lines up with. */
  readonly align: "start" | "center";
}

/**
 * The assistant's avatar over its chat, opening the Edit bot and Skills of a
 * bot's row menu: its task lists no Bots, so it has no row. A chat set aside
 * offers neither, as its row would not.
 */
export function BotAvatarMenu(props: BotAvatarMenuProps): ReactNode {
  const chat = tileChatIdentity(props.tile);
  return chat === null ? null : <ChatAvatarMenu {...props} chat={chat} />;
}

function ChatAvatarMenu(
  props: BotAvatarMenuProps & { readonly chat: TaskChatTabIdentity },
): ReactNode {
  const { epicId, tile, chat } = props;
  const { chatId, hostId } = chat;
  const trigger = useRef<HTMLButtonElement | null>(null);
  const skills = useOpenBotSkills();
  const setAside = useChatRowPowers(chatId, hostId) === "set-aside";
  const title = useMaybeEpicStore(
    (state) => chatRow(state.chats.byId, chatId)?.title ?? tile.name,
    tile.name,
  );
  const avatar = (
    <TaskChatTabIcon
      epicId={epicId}
      tab={chat}
      tile={tile}
      thread={null}
      worker={null}
      fallback={null}
      mascotSize={props.size}
    />
  );
  if (setAside) return avatar;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon-touch"
          aria-label={`Bot actions for ${displayTitle(title, "bot")}`}
          data-testid="bot-avatar-menu"
        >
          {avatar}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={props.align} className="w-max">
        <BotSettingsMenuContent
          target={{
            epicId,
            bot: { id: chatId },
            opener: () => trigger.current,
            holdAnchor: null,
            openSkills: () => {
              skills.open({ taskId: epicId, chatId, hostId });
            },
          }}
          render={(entries) => <SidebarDropdownMenuItems entries={entries} />}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
