import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { BotMessageSquare } from "lucide-react";
import { ChangeToContent } from "@/components/chat-role-change/change-to";
import { useOfferedPlaces } from "@/components/chat-role-change/use-offered-places";
import type { SidebarRowMenuEntry } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { chatRow } from "@/components/task-bots/chat-rows";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useMenuAnchorHold } from "@/components/ui/overlay-anchor-hold";
import { Popover, PopoverAnchor } from "@/components/ui/popover";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  changeChatRole,
  refuseWhileOff,
} from "@/lib/chat-role-change/change-chat-role";
import { useChangeOnItsWay } from "@/lib/chat-role-change/change-on-its-way";
import { standingOf } from "@/lib/chat-role-change/role-change-store";
import { useComputerIsOff } from "@/lib/chat-role-change/supported-changes";
import { useRoleChangeWay } from "@/lib/chat-role-change/use-role-change-way";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

interface ChangeToEntryTarget {
  readonly epicId: string;
  readonly botId: string;
  /** Opens the list of what the bot can become. */
  readonly openList: () => void;
}

/** "Change to…". It reads what it needs only while the menu is open. */
export function changeToMenuEntry(
  target: ChangeToEntryTarget,
): SidebarRowMenuEntry {
  return {
    kind: "submenu",
    id: "change-to",
    render: (surface) => <ChangeToEntry {...target} surface={surface} />,
  };
}

type EntrySurface = "dropdown" | "context";

function ChangeToEntry(
  props: ChangeToEntryTarget & { readonly surface: EntrySurface },
): ReactNode {
  const { epicId, botId, openList, surface } = props;
  const chat = useEpicStore((state) => chatRow(state.chats.byId, botId));
  return chat === null || chat.hostId === null ? null : (
    <ChangeToItem
      epicId={epicId}
      chat={chat}
      hostId={chat.hostId}
      openList={openList}
      surface={surface}
    />
  );
}

interface BotToChange {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
}

function ChangeToItem(
  props: BotToChange & {
    readonly openList: () => void;
    readonly surface: EntrySurface;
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
  const Item = surface === "dropdown" ? DropdownMenuItem : ContextMenuItem;
  return (
    <Item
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
    </Item>
  );
}

interface OpenedList {
  /** The row's "…", where the list stands. */
  readonly anchor: HTMLElement | null;
  readonly isOpen: boolean;
}

export interface BotChangeList {
  readonly open: () => void;
  readonly isOpen: boolean;
  readonly node: ReactNode;
}

/**
 * The list of what the bot can become, which its menu opens at the row's "…".
 * Nothing is read for it before it was opened once.
 */
export function useBotChangeList(
  epicId: string,
  botId: string,
  opener: () => HTMLElement | null,
): BotChangeList {
  const [list, setList] = useState<OpenedList | null>(null);
  const close = useCallback(() => {
    setList((opened) => opened && { ...opened, isOpen: false });
  }, []);
  return {
    open: () => {
      setList({ anchor: opener(), isOpen: true });
    },
    isOpen: list?.isOpen === true,
    node:
      list === null ? null : (
        <ListOfBot
          {...list}
          epicId={epicId}
          botId={botId}
          opener={opener}
          onClose={close}
        />
      ),
  };
}

interface ListProps extends OpenedList {
  /** The row's "…" as it is now, `null` when the row has gone. */
  readonly opener: () => HTMLElement | null;
  readonly onClose: () => void;
}

function ListOfBot(
  props: ListProps & { readonly epicId: string; readonly botId: string },
): ReactNode {
  const { epicId, botId, ...list } = props;
  const chat = useEpicStore((state) => chatRow(state.chats.byId, botId));
  return chat === null || chat.hostId === null ? null : (
    <ChangeList {...list} epicId={epicId} chat={chat} hostId={chat.hostId} />
  );
}

function ChangeList(props: BotToChange & ListProps): ReactNode {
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
  useEffect(() => {
    if (isOver) onClose();
  }, [isOver, onClose]);
  const { id, chatKind } = chat;
  if (chatKind === undefined) return null;
  return (
    <Popover
      // Holds the focus against the menu, which gives it back as it goes.
      modal
      open={isOpen && !isOver}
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
