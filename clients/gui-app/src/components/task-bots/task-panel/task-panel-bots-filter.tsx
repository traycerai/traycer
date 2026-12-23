import { AttentionContext, tones } from "./task-attention";
import { use, type ReactNode } from "react";
import { ListFilter } from "lucide-react";
import { CornerCountBadge } from "@/components/corner-count-badge";
import { useHeaderMenuPlacement } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useChatArchiveVisibility,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  useTaskPanelStore,
  useTaskThreadFilter,
} from "@/stores/task-bots/task-panel-store";

const FILTER_LABEL = "Filter bots";

/**
 * A row a finger can take: 44px on a coarse pointer, whatever the root font
 * size, where the menu's own rem floor comes out shorter.
 */
const TOUCH_ROW_CLASS = "pointer-coarse:min-h-[44px]";

/** Keeps the menu open, so the person can set more than one option. */
function keepMenuOpen(event: Event): void {
  event.preventDefault();
}

/**
 * The Bots panel's filter: which threads are listed under each bot, the
 * person's own or every one, and whether its archived bots are listed. A
 * stored "Archived only" reads as shown.
 */
function BotsFilterMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly trigger: ReactNode;
  readonly side: "top" | "right" | "bottom" | "left";
  readonly align: "start" | "end";
  readonly avoidCollisions: boolean;
}): ReactNode {
  const { epicId, tabId } = props;
  const showArchived =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  const threadFilter = useTaskThreadFilter(tabId);
  const { chats, counts, filter, setFilter } = use(AttentionContext);
  return (
    <DropdownMenu>
      {props.trigger}
      <DropdownMenuContent
        side={props.side}
        align={props.align}
        sideOffset={8}
        avoidCollisions={props.avoidCollisions}
        className="w-max max-w-64"
      >
        {chats.size > 0 && (
          <>
            <DropdownMenuRadioGroup
              value={filter ?? "any"}
              onValueChange={(value) =>
                setFilter(
                  value === "pending"
                    ? "pending"
                    : (tones.find((tone) => tone === value) ?? null),
                )
              }
            >
              <DropdownMenuRadioItem
                value="any"
                className={TOUCH_ROW_CLASS}
                onSelect={keepMenuOpen}
              >
                Any status
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem
                value="pending"
                className={TOUCH_ROW_CLASS}
                onSelect={keepMenuOpen}
              >
                All pending · {chats.size}
              </DropdownMenuRadioItem>
              {tones.map((tone) => {
                const count = counts[tone];
                return count === 0 ? null : (
                  <DropdownMenuRadioItem
                    value={tone}
                    key={tone}
                    className={TOUCH_ROW_CLASS}
                    onSelect={keepMenuOpen}
                  >
                    {
                      {
                        "needs-you": "Needs you",
                        failed: "Failed",
                        unread: "Unread",
                      }[tone]
                    }{" "}
                    · {count}
                  </DropdownMenuRadioItem>
                );
              })}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuRadioGroup
          value={threadFilter}
          onValueChange={(value) => {
            if (value === "mine" || value === "all") {
              useTaskPanelStore.getState().setThreadFilter(tabId, value);
            }
          }}
        >
          <DropdownMenuRadioItem
            value="mine"
            onSelect={keepMenuOpen}
            className={TOUCH_ROW_CLASS}
          >
            My threads
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem
            value="all"
            onSelect={keepMenuOpen}
            className={TOUCH_ROW_CLASS}
          >
            All threads
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          className={TOUCH_ROW_CLASS}
          checked={showArchived}
          onSelect={keepMenuOpen}
          onCheckedChange={(checked) => {
            useLeftPanelStore
              .getState()
              .setChatArchiveVisibility(
                epicId,
                checked
                  ? CHAT_ARCHIVE_VISIBILITY.All
                  : CHAT_ARCHIVE_VISIBILITY.Unarchived,
              );
          }}
        >
          Show archived
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * How many of the filter's options are off their default, for its trigger's
 * badge: All threads, and Show archived.
 */
function useBotsFilterCount(epicId: string, tabId: string): number {
  const showArchived =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  const allThreads = useTaskThreadFilter(tabId) === "all";
  return Number(showArchived) + Number(allThreads);
}

/** The filter in the Bots panel's header on the desktop rail. */
export function BotsRailFilter(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const placement = useHeaderMenuPlacement();
  const count = useBotsFilterCount(props.epicId, props.tabId);
  return (
    <BotsFilterMenu
      epicId={props.epicId}
      tabId={props.tabId}
      side={placement.side}
      align={placement.align}
      avoidCollisions={placement.avoidCollisions}
      trigger={
        <TooltipWrapper
          label={FILTER_LABEL}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="muted"
              size="icon-sm"
              aria-label={FILTER_LABEL}
              data-testid="task-panel-bots-filter"
              className="relative shrink-0"
            >
              <ListFilter className="size-4" />
              <CornerCountBadge count={count} />
            </Button>
          </DropdownMenuTrigger>
        </TooltipWrapper>
      }
    />
  );
}

/** The filter beside the Bots list's own heading, in the phone's drawer. */
export function BotsListFilter(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const phone = useIsMobileViewport();
  const count = useBotsFilterCount(props.epicId, props.tabId);
  return (
    <BotsFilterMenu
      epicId={props.epicId}
      tabId={props.tabId}
      side="bottom"
      align="start"
      avoidCollisions
      trigger={
        <TooltipWrapper
          label={FILTER_LABEL}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size={phone ? "icon-sm-touch" : "icon-xs"}
              aria-label={FILTER_LABEL}
              data-testid="task-panel-bots-filter"
              className="relative"
            >
              <ListFilter />
              <CornerCountBadge count={count} />
            </Button>
          </DropdownMenuTrigger>
        </TooltipWrapper>
      }
    />
  );
}
