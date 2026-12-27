import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChangeToContent } from "@/components/chat-role-change/change-to";
import { useOfferedPlaces } from "@/components/chat-role-change/use-offered-places";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useMenuAnchorHold } from "@/components/ui/overlay-anchor-hold";
import { Popover, PopoverAnchor } from "@/components/ui/popover";
import { useEpicStore } from "@/hooks/use-epic-store";
import { changeChatRole } from "@/lib/chat-role-change/change-chat-role";
import { standingOf } from "@/lib/chat-role-change/role-change-store";
import { useComputerIsOff } from "@/lib/chat-role-change/supported-changes";
import { useRoleChangeWay } from "@/lib/chat-role-change/use-role-change-way";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

interface ListProps {
  readonly epicId: string;
  /** The row's "…" when the list was opened, where it stands. */
  readonly anchor: HTMLElement | null;
  readonly isOpen: boolean;
  /** The row's "…" as it is now, `null` when the row has gone. */
  readonly opener: () => HTMLElement | null;
  readonly onClose: () => void;
}

/** The list of what a bot can become, opened from the menu of its row. */
export function BotChangeList(
  props: ListProps & { readonly botId: string },
): ReactNode {
  const { botId, ...list } = props;
  const chat = useEpicStore((state) => chatRow(state.chats.byId, botId));
  return chat === null || chat.hostId === null ? null : (
    <List {...list} chat={chat} hostId={chat.hostId} />
  );
}

function List(
  props: ListProps & {
    readonly chat: ChatProjection;
    readonly hostId: string;
  },
): ReactNode {
  const { epicId, chat, hostId, anchor, isOpen, onClose, opener } = props;
  const offered = useOfferedPlaces(props);
  const isOff = useComputerIsOff(hostId);
  const wayTo = useRoleChangeWay();
  const letRowGo = useMenuAnchorHold(isOpen);
  const placement = useColumnOverlayPlacement("row");
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor]);
  // An open list closes when the bot moves or its computer goes off.
  const stands = JSON.stringify([standingOf(chat), isOff]);
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  if (isOpen !== (openedAt !== null)) setOpenedAt(isOpen ? stands : null);
  const isOver = openedAt !== null && (openedAt !== stands || offered === null);
  const isShown = isOpen && !isOver;
  useEffect(() => {
    if (isOver) onClose();
  }, [isOver, onClose]);
  const { id, chatKind } = chat;
  if (chatKind === undefined) return null;
  return (
    <Popover
      // Holds the focus against the menu, which gives it back as it goes.
      modal
      open={isShown}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <PopoverAnchor virtualRef={anchorRef} />
      <ChangeToContent
        epicId={epicId}
        chat={chat}
        offered={offered ?? []}
        onChoose={(place) => {
          onClose();
          const chats = [{ id, kind: chatKind }];
          void changeChatRole({ epicId, hostId, chats, place }, wayTo(hostId));
        }}
        side={placement?.side}
        align={placement?.align ?? "end"}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          letRowGo(event);
          opener()?.focus();
        }}
      />
    </Popover>
  );
}
