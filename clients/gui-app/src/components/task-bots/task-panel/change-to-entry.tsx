import { useState, type ReactNode } from "react";
import { BotMessageSquare } from "lucide-react";
import { useOfferedPlaces } from "@/components/chat-role-change/use-offered-places";
import { chatRow } from "@/components/task-bots/chat-rows";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEpicStore } from "@/hooks/use-epic-store";
import { refuseWhileOff } from "@/lib/chat-role-change/change-chat-role";
import { useChangeOnItsWay } from "@/lib/chat-role-change/change-on-its-way";
import { useComputerIsOff } from "@/lib/chat-role-change/supported-changes";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

interface EntryProps {
  readonly epicId: string;
  /** Opens the list of what the bot can become. */
  readonly openList: () => void;
  readonly surface: "dropdown" | "context";
}

/**
 * "Change to…" in the menu of a bot. It is mounted only while the menu is open,
 * so a long list of bots reads nothing for it.
 */
export function ChangeToEntry(
  props: EntryProps & { readonly botId: string },
): ReactNode {
  const { botId, ...entry } = props;
  const chat = useEpicStore((state) => chatRow(state.chats.byId, botId));
  return chat === null || chat.hostId === null ? null : (
    <Item {...entry} chat={chat} hostId={chat.hostId} />
  );
}

function Item(
  props: EntryProps & {
    readonly chat: ChatProjection;
    readonly hostId: string;
  },
): ReactNode {
  const { epicId, chat, hostId, openList, surface } = props;
  const isOffered = useOfferedPlaces(props) !== null;
  const isOff = useComputerIsOff(hostId);
  const isBeingChanged = useChangeOnItsWay(epicId, chat.id) !== null;
  // The entries under it stay where they are while the menu is open.
  const [isShown] = useState(isOffered || isBeingChanged);
  if (!isShown) return null;
  const isClosed = !isOffered || isBeingChanged;
  const MenuItem = surface === "dropdown" ? DropdownMenuItem : ContextMenuItem;
  return (
    <MenuItem
      aria-disabled={isClosed}
      onSelect={(event) => {
        if (isClosed) event.preventDefault();
        else if (isOff) refuseWhileOff(epicId, hostId, chat);
        else openList();
      }}
    >
      <BotMessageSquare className="size-3.5" />
      <span className="flex min-w-0 flex-col">
        <span>Change to…</span>
        {isBeingChanged ? (
          <span className="text-ui-xs">This chat is being changed</span>
        ) : null}
      </span>
    </MenuItem>
  );
}
