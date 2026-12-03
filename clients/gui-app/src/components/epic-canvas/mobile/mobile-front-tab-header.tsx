import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  LayoutList,
  Maximize2,
  MoreHorizontal,
  Plus,
} from "lucide-react";
import { DetailedViewMenuItem } from "@/components/epic-canvas/canvas/tab-strip";
import { MobileOpenTabsMenu } from "@/components/epic-canvas/mobile/mobile-open-tabs-menu";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import {
  tileChatId,
  tileChatIdentity,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useTabPresented } from "@/components/epic-canvas/mobile/use-tab-presented";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import { TaskChatTabMascot } from "@/components/task-bots/bot-mascot";
import { TaskChatTabIcon } from "@/components/task-bots/task-chat-tab-icon";
import type { TaskChatTabIdentity } from "@/components/task-bots/task-chat-tab-mark";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { createTaskBot } from "@/lib/bots-in-tasks/start-thread";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";

/**
 * The tab in front, named in the phone's header in place of the task's name,
 * and after the bell the button for the task's panel and the task's menu.
 * Drawn from inside the task, so all three read its state, and placed through
 * the header's two slots while this tab is the surface on screen. A tap on the
 * name opens the task's open tabs ({@link MobileOpenTabsMenu}); the panel is
 * a drawer ({@link MobileTaskPanelDrawer}).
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
  const presented = useTabPresented(tabId);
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
              epicId={epicId}
              tabId={tabId}
              chat={tileChatIdentity(tile)}
              icon={props.icon}
              title={props.title}
            />,
            titleSlot,
          )}
      {actionsSlot === null
        ? null
        : createPortal(
            <>
              <TaskPanelButton tabId={tabId} />
              <TaskMoreMenu
                epicId={epicId}
                tabId={tabId}
                activeChat={
                  chatId === null ? null : { chatId, hostId: tile.hostId }
                }
              />
            </>,
            actionsSlot,
          )}
      <MobileTaskPanelDrawer
        epicId={epicId}
        tabId={tabId}
        frontInstanceId={tile.instanceId}
      />
    </>
  );
}

function FrontTabButton(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly chat: TaskChatTabIdentity | null;
  readonly icon: ReactNode;
  readonly title: string;
}): ReactNode {
  const { title } = props;
  return (
    <MobileOpenTabsMenu
      epicId={props.epicId}
      tabId={props.tabId}
      trigger={
        <Button
          type="button"
          variant="ghost"
          aria-label={`${title}, switch tab`}
          data-testid="mobile-front-tab"
          className="min-w-0 flex-1 shrink justify-start"
        >
          {props.chat === null ? (
            props.icon
          ) : (
            <TaskChatTabIcon
              tab={props.chat}
              fallback={
                <FrontChatIcon chatId={props.chat.chatId} icon={props.icon} />
              }
            />
          )}
          <span className="min-w-0 truncate font-semibold text-foreground">
            {title}
          </span>
          <ChevronDown
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </Button>
      }
    />
  );
}

/**
 * A chat whose record states no kind and names no bot it is a thread of: a
 * bot's chat wears the bot's mascot, any other chat its icon.
 */
function FrontChatIcon(props: {
  readonly chatId: string;
  readonly icon: ReactNode;
}): ReactNode {
  const botOrThread = useIsCourierChat(props.chatId);
  return botOrThread ? <TaskChatTabMascot chatId={props.chatId} /> : props.icon;
}

/** Opens the task's panel. */
function TaskPanelButton(props: { readonly tabId: string }): ReactNode {
  const setOpen = useMobileTaskPanelStore((state) => state.setOpen);
  return (
    <Button
      type="button"
      variant="muted"
      size="icon-touch"
      aria-label="Show what is in this task"
      data-testid="mobile-task-panel-button"
      className="shrink-0"
      onClick={() => {
        setOpen(props.tabId, true);
      }}
    >
      <LayoutList className="size-4" />
    </Button>
  );
}

/**
 * The task's menu: the front chat's Detailed view, adding a bot, and the
 * task's panel.
 */
function TaskMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly activeChat: {
    readonly chatId: string;
    readonly hostId: string;
  } | null;
}): ReactNode {
  const setPanelOpen = useMobileTaskPanelStore((state) => state.setOpen);
  // The panel takes the focus the menu would give back to its button.
  const panelChosen = useRef(false);
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) panelChosen.current = false;
      }}
    >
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
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (panelChosen.current) event.preventDefault();
        }}
      >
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
        <DropdownMenuItem
          onSelect={() => {
            panelChosen.current = true;
            setPanelOpen(props.tabId, true);
          }}
        >
          <Maximize2 aria-hidden />
          Everything in this task
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
