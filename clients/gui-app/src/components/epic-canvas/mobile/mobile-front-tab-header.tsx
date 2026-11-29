import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, MoreHorizontal, Plus } from "lucide-react";
import { DetailedViewMenuItem } from "@/components/epic-canvas/canvas/tab-strip";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import { TaskChatTabMascot } from "@/components/task-bots/bot-mascot";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { createTaskBot } from "@/lib/bots-in-tasks/start-thread";
import {
  isPublishedChatTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import {
  useIsMobileSwitcherMounted,
  useMobileSwitcherStore,
} from "@/stores/epics/mobile-switcher-store";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";

/**
 * The tab in front, named in the phone's header in place of the task's name,
 * and the task's menu after the bell. Drawn from inside the task, so both read
 * its state, and placed through the header's two slots while this tab is the
 * surface on screen. A tap on the name opens the task's open tabs.
 */
export function MobileFrontTabInHeader(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly tile: EpicCanvasTileRef;
  /** The tile's own icon, for a tile that is not a bot's chat or a thread. */
  readonly icon: ReactNode;
  readonly title: string;
}): ReactNode {
  const { epicId, tabId, tile } = props;
  const registerFrontTab = useMobileHeaderStore(
    (state) => state.registerFrontTab,
  );
  const unregisterFrontTab = useMobileHeaderStore(
    (state) => state.unregisterFrontTab,
  );
  useEffect(() => {
    registerFrontTab(tabId);
    return () => {
      unregisterFrontTab(tabId);
    };
  }, [registerFrontTab, tabId, unregisterFrontTab]);
  const presented = useTabsStore((state) => {
    const focused = selectHostFocusedRef(state);
    return focused !== null && focused.kind === "epic" && focused.id === tabId;
  });
  const titleSlot = useMobileHeaderStore((state) => state.frontTabSlot);
  const actionsSlot = useMobileHeaderStore((state) => state.taskActionsSlot);
  if (!presented) return null;
  const chatId = tileChatId(tile);
  return (
    <>
      {titleSlot === null
        ? null
        : createPortal(
            <FrontTabButton
              tabId={tabId}
              chatId={chatId}
              icon={props.icon}
              title={props.title}
            />,
            titleSlot,
          )}
      {actionsSlot === null
        ? null
        : createPortal(
            <TaskMoreMenu
              epicId={epicId}
              activeChat={
                chatId === null ? null : { chatId, hostId: tile.hostId }
              }
            />,
            actionsSlot,
          )}
    </>
  );
}

/** The chat a tile shows, live or as its published copy, or `null`. */
function tileChatId(tile: EpicCanvasTileRef): string | null {
  if (isPublishedChatTileRef(tile)) return tile.chatId;
  return tile.type === "chat" ? tile.id : null;
}

function FrontTabButton(props: {
  readonly tabId: string;
  readonly chatId: string | null;
  readonly icon: ReactNode;
  readonly title: string;
}): ReactNode {
  const { tabId, title } = props;
  const setOpen = useMobileSwitcherStore((state) => state.setOpen);
  // The task's open tabs mount with its loaded canvas; until then there is
  // nothing for the press to open.
  const mounted = useIsMobileSwitcherMounted(tabId);
  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={`${title}, switch tab`}
      data-testid="mobile-front-tab"
      disabled={!mounted}
      className="min-w-0 flex-1 shrink justify-start"
      onClick={() => {
        setOpen(tabId, true);
      }}
    >
      {props.chatId === null ? (
        props.icon
      ) : (
        <FrontChatIcon chatId={props.chatId} icon={props.icon} />
      )}
      <span className="min-w-0 truncate font-semibold text-foreground">
        {title}
      </span>
      <ChevronDown
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
    </Button>
  );
}

/** A bot's chat and its threads wear the bot's mascot; any other chat, its icon. */
function FrontChatIcon(props: {
  readonly chatId: string;
  readonly icon: ReactNode;
}): ReactNode {
  const botOrThread = useIsCourierChat(props.chatId);
  return botOrThread ? <TaskChatTabMascot chatId={props.chatId} /> : props.icon;
}

/** The task's menu: the front chat's Detailed view, and adding a bot. */
function TaskMoreMenu(props: {
  readonly epicId: string;
  readonly activeChat: {
    readonly chatId: string;
    readonly hostId: string;
  } | null;
}): ReactNode {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="muted"
          size="icon-touch"
          aria-label="More"
          data-testid="mobile-task-more"
          className="shrink-0"
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {props.activeChat === null ? null : (
          <DetailedViewMenuItem chat={props.activeChat} />
        )}
        <DropdownMenuItem
          onSelect={() => {
            createTaskBot(props.epicId);
          }}
        >
          <Plus aria-hidden />
          Add a bot
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
