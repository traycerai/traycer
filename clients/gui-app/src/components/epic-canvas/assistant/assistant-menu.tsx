import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Pencil, Sparkles } from "lucide-react";
import { CHAT_CORNER_PROPS } from "@/components/epic-canvas/assistant/chat-corner";
import { useTabPresented } from "@/components/epic-canvas/mobile/use-tab-presented";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { ContentMinimapButton } from "@/components/minimap/content-minimap-button";
import { openBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import { TaskPanelMoreMenu } from "@/components/task-bots/task-panel/task-panel";
import { TaskPanelDrawerFrontItemsContext } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useOpenBotSkills } from "@/hooks/skill-store/use-open-bot-skills";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { useTileFindStore } from "@/stores/tile-find";

interface AssistantMenuProps {
  readonly epicId: string;
  readonly tabId: string;
  /** The assistant's bot, or `null` until the task's records name it. */
  readonly botChatId: string | null;
  /** The tile its chat is in, or `null` while there is none. */
  readonly tileInstanceId: string | null;
}

/**
 * The assistant's one menu: its task's, headed by its bot's own entries. Over
 * the top right corner of the chat, where the chat's find bar takes its place
 * while that is open. On a phone, at the end of the app's header.
 */
export function AssistantMenu(props: AssistantMenuProps): ReactNode {
  const { tileInstanceId } = props;
  const onPhone = useIsMobileViewport();
  const finding = useTileFindStore(
    (state) =>
      tileInstanceId !== null &&
      state.uiByTileInstanceId[tileInstanceId]?.isOpen === true,
  );
  if (onPhone) return <HeaderMenu {...props} />;
  return (
    <div
      {...CHAT_CORNER_PROPS}
      hidden={finding}
      // An opaque plate: text scrolling under the menu does not show through.
      className="absolute top-1.5 right-1 z-20 flex items-center rounded-sm bg-canvas"
    >
      <MenuButton {...props} />
    </div>
  );
}

/** Drawn from inside the task, whose state it reads; the header places it. */
function HeaderMenu(props: AssistantMenuProps): ReactNode {
  const presented = useTabPresented(props.tabId);
  const slot = useMobileHeaderStore((state) => state.taskActionsSlot);
  if (!presented || slot === null) return null;
  return createPortal(
    <>
      {props.tileInstanceId === null ? null : (
        <ContentMinimapButton tileInstanceId={props.tileInstanceId} />
      )}
      <MenuButton {...props} />
    </>,
    slot,
  );
}

function MenuButton(props: AssistantMenuProps): ReactNode {
  const { epicId, tabId, botChatId } = props;
  const frame = useRef<HTMLSpanElement | null>(null);
  return (
    <span ref={frame} className="contents">
      {/* Not a column: the menu opens under its button. */}
      <ColumnEdgeContext value={null}>
        <TaskPanelDrawerFrontItemsContext
          value={
            botChatId === null ? null : (
              <BotItems
                epicId={epicId}
                botChatId={botChatId}
                opener={() =>
                  frame.current?.querySelector<HTMLElement>(
                    'button[aria-haspopup="menu"]',
                  ) ?? null
                }
              />
            )
          }
        >
          <TaskPanelMoreMenu epicId={epicId} tabId={tabId} titleRow={false} />
        </TaskPanelDrawerFrontItemsContext>
      </ColumnEdgeContext>
    </span>
  );
}

function BotItems(props: {
  readonly epicId: string;
  readonly botChatId: string;
  /** The menu's button, which has the focus back once the settings close. */
  readonly opener: () => HTMLElement | null;
}): ReactNode {
  const { epicId, botChatId, opener } = props;
  const hostId = useMaybeEpicStore<string | null>(
    (state) => state.chats.byId[botChatId]?.hostId ?? null,
    null,
  );
  const { open: openSkills } = useOpenBotSkills();
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onSelect={() => openBotSettings(epicId, botChatId, opener(), null)}
      >
        <Pencil aria-hidden />
        Edit bot
      </DropdownMenuItem>
      <DropdownMenuItem
        onSelect={() =>
          openSkills({ taskId: epicId, chatId: botChatId, hostId })
        }
      >
        <Sparkles aria-hidden />
        Skills
      </DropdownMenuItem>
    </>
  );
}
