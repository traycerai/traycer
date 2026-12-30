import { useRef, type ReactNode } from "react";
import { Info } from "lucide-react";
import { AssistantMetaRow } from "@/components/chat/assistant-meta-row";
import { useHoldDetailedRow } from "@/components/chat/chat-scroll-to-block";
import {
  CourierFocusMenuRow,
  CourierFocusSlotPortal,
} from "@/components/courier/courier-focus-menu";
import {
  useCourierActionPopup,
  useCourierDotsMenu,
} from "@/components/courier/use-courier-action-room";
import { useDotsSubmenu } from "@/components/courier/use-dots-submenu";
import { useCourierFocusMenu } from "@/components/courier/use-courier-focus-menu";
import {
  actionTabIndex,
  ownHitArea,
  useCourierActionLine,
  useCourierTouchLine,
} from "@/components/courier/use-courier-touch-line";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  formatFullTimestamp,
  hasRenderableMessageTime,
} from "@/lib/relative-time";
import { cn } from "@/lib/utils";

const LABEL = "Message details";
const OPEN_LABEL = "Open in Detailed view";

/** Room kept between the card and the screen's edge, inside the device insets. */
const EDGE_GUTTER_PX = 8;

/** The chat tile the button sits in, and that tile's view switch. */
export const COURIER_CHAT_TILE_SELECTOR = '[data-testid="chat-tile"]';
const VIEW_SWITCH = '[data-testid="courier-detailed-view-toggle"]';

/**
 * What a bubble's details card says, all of it already on the row: nothing it
 * says is read or fetched when it opens.
 */
export interface CourierMessageDetails {
  /** When the bubble's message was sent. */
  readonly sentAt: number;
  /** Whether the person's message was steered into the bot's running turn. */
  readonly steered: boolean;
  /**
   * Whether an agent the bot started sent it rather than the bot itself: the
   * turn's agent rows then describe the bot's turn, not who wrote it.
   */
  readonly sentByStartedAgent: boolean;
  /**
   * The turn's own details card as the Detailed view draws it on the turn's
   * footer, for a bot's bubble; `null` on the person's. It describes the whole
   * turn - a turn that sent three bubbles shows its one cost on each - so it
   * is drawn under its own "Turn" heading, never as the message's.
   */
  readonly turn: ReactNode;
  /** Shows this bubble in the Detailed view, or `null` where it cannot. */
  readonly openInDetailedView: (() => void) | null;
  /** The transcript row `openInDetailedView` lands on. */
  readonly detailedRowId: string | null;
}

/**
 * The "i" on a bubble's line in a bot's conversation: a card with what the
 * Detailed view would say about the message, on the same surface as that
 * view's turn card so the two read alike. Text in it can be selected and
 * copied; Escape closes it and returns focus to the button. Behind the three
 * dots the card is a submenu, and its way into the Detailed view a row of it.
 */
export function CourierMessageDetailsButton(props: {
  readonly details: CourierMessageDetails;
}): ReactNode {
  const { size, tooltipBoundary } = useCourierActionLine();
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Whether the pointer opened the card: closing it then hands no focus back
  // to the button, so nothing keeps the actions showing once the pointer has
  // gone. A card a key opened gives the button its focus back, as before, and
  // so does one a finger opened, whose actions focus holds open (`touch`).
  const touch = useCourierTouchLine();
  const openedByPointer = useRef(false);
  // A person's bubble sits at the right edge and a phone is narrow, so the
  // card is shifted to fit: it keeps a gutter there rather than touching it.
  const insets = useSafeAreaCollisionPadding();
  const collisionPadding = {
    top: insets.top + EDGE_GUTTER_PX,
    right: insets.right + EDGE_GUTTER_PX,
    bottom: insets.bottom + EDGE_GUTTER_PX,
    left: insets.left + EDGE_GUTTER_PX,
  };
  // In the focus overlay it is a row of the menu, and the overlay stays
  // while the card is open; closing the card closes the overlay too.
  const focusMenu = useCourierFocusMenu();
  const dotsMenu = useCourierDotsMenu();
  const [visible, setVisible] = useCourierActionPopup(size);
  const { rowRef, submenuRef, boundary } = useDotsSubmenu();
  const open = props.details.openInDetailedView;
  // The switch unmounts this button, so focus would fall to the page. It goes
  // to the tile's view eye, under the composer: it names the view the person
  // is now in and is the way back. Where the tile draws none, focus is left
  // alone. The focus overlay is drawn outside the tile: its message is in it.
  // So is the menu behind the three dots, whose line knows its tile.
  const openInDetailedView =
    open === null
      ? null
      : () => {
          const tile =
            (focusMenu?.bubble ?? buttonRef.current)?.closest(
              COURIER_CHAT_TILE_SELECTOR,
            ) ?? tooltipBoundary;
          open();
          requestAnimationFrame(() => {
            tile?.querySelector<HTMLElement>(VIEW_SWITCH)?.focus();
          });
        };
  if (dotsMenu !== null) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger ref={rowRef}>
          <Info className="size-3.5" aria-hidden />
          {LABEL}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent
          ref={submenuRef}
          collisionBoundary={boundary}
          layout="panel"
          appearance="tooltip"
          className="w-[min(90vw,18rem)]"
          collisionPadding={collisionPadding}
          aria-label={LABEL}
          data-testid="courier-message-details"
        >
          <CourierMessageDetailsCard
            details={props.details}
            openInDetailedView={openInDetailedView}
          />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }
  const card = (
    <Popover
      open={visible}
      onOpenChange={(next) => {
        setVisible(next);
        if (!next) focusMenu?.done();
      }}
    >
      {/* The popover's trigger outside the tooltip's, so the button carries
          the popover's `data-state`: the bubble's line stays open (and on a
          phone keeps its height) while the card is, by that attribute. */}
      <PopoverTrigger asChild>
        {focusMenu !== null ? (
          <CourierFocusMenuRow ref={buttonRef} label={LABEL}>
            <Info aria-hidden />
          </CourierFocusMenuRow>
        ) : (
          <TooltipWrapper
            label={LABEL}
            side="top"
            sideOffset={undefined}
            align={undefined}
            collisionBoundary={tooltipBoundary}
          >
            <Button
              ref={buttonRef}
              type="button"
              variant="ghost"
              size={size}
              aria-label={LABEL}
              onPointerDown={() => {
                openedByPointer.current = true;
              }}
              onKeyDown={() => {
                openedByPointer.current = false;
              }}
              data-own-hit-area={ownHitArea(size)}
              tabIndex={actionTabIndex(size)}
            >
              <Info className="size-3.5" aria-hidden />
            </Button>
          </TooltipWrapper>
        )}
      </PopoverTrigger>
      <PopoverContent
        appearance="tooltip"
        align="start"
        side="top"
        collisionPadding={collisionPadding}
        aria-label={LABEL}
        data-testid="courier-message-details"
        onCloseAutoFocus={(event) => {
          // Opened from the focus overlay, focus goes back to the message:
          // the row that opened the card went with the overlay.
          if (focusMenu !== null) {
            event.preventDefault();
            focusMenu.bubble.focus({ preventScroll: true });
          } else if (openedByPointer.current && !touch) {
            event.preventDefault();
          }
          openedByPointer.current = false;
        }}
      >
        <CourierMessageDetailsCard
          details={props.details}
          openInDetailedView={openInDetailedView}
        />
      </PopoverContent>
    </Popover>
  );
  if (focusMenu === null) return card;
  return (
    <CourierFocusSlotPortal menu={focusMenu} slot="details">
      {card}
    </CourierFocusSlotPortal>
  );
}

function CourierMessageDetailsCard(props: {
  readonly details: CourierMessageDetails;
  readonly openInDetailedView: (() => void) | null;
}): ReactNode {
  const { sentAt, steered, sentByStartedAgent, turn } = props.details;
  const { openInDetailedView } = props;
  useHoldDetailedRow(props.details.detailedRowId);
  const timed = hasRenderableMessageTime(sentAt);
  const message = timed || steered || sentByStartedAgent;
  return (
    // The rows scroll and "Open in Detailed view" stays put: on a short
    // screen the card is capped to the room beside its button, and the way
    // into the Detailed view must not scroll out of sight with the rows.
    <div className="flex min-h-0 flex-col gap-1.5 text-ui-xs select-text">
      <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto">
        {message ? (
          <div className="flex shrink-0 flex-col gap-1.5">
            <div className="border-b border-background/20 pb-1.5 font-medium">
              Message
            </div>
            {timed ? (
              <AssistantMetaRow
                label="Sent"
                value={formatFullTimestamp(sentAt)}
              />
            ) : null}
            {steered ? (
              <AssistantMetaRow
                label="Delivery"
                value="Steered into the running turn"
              />
            ) : null}
            {sentByStartedAgent ? (
              <div className="text-background/65">
                Sent by an agent this bot started
              </div>
            ) : null}
          </div>
        ) : null}
        {turn === null ? null : (
          // The turn's own card already heads its sections ("Agent", "Timing"),
          // so "Turn" sits over them as a rule, not as one more underlined title.
          <div
            className={cn(
              "flex shrink-0 flex-col gap-1.5",
              message && "border-t border-background/20 pt-1.5",
            )}
          >
            <div className="font-semibold">Turn</div>
            {turn}
          </div>
        )}
      </div>
      {openInDetailedView === null ? null : (
        <OpenInDetailedView open={openInDetailedView} />
      )}
    </div>
  );
}

/** The card's way into the Detailed view; a menu row behind the three dots. */
function OpenInDetailedView(props: { readonly open: () => void }): ReactNode {
  const dotsMenu = useCourierDotsMenu();
  if (dotsMenu !== null) {
    return (
      <DropdownMenuItem
        onSelect={() => {
          dotsMenu(props.open);
        }}
      >
        {OPEN_LABEL}
      </DropdownMenuItem>
    );
  }
  return (
    <button
      type="button"
      onClick={props.open}
      className="mt-0.5 -mx-1 rounded-sm px-1 py-0.5 text-left font-medium underline-offset-2 hover:underline focus-visible:ring-1 focus-visible:ring-background/60 focus-visible:outline-none"
    >
      {OPEN_LABEL}
    </button>
  );
}
