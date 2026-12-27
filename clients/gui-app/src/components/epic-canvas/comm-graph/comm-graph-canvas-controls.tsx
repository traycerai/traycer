/**
 * What stands on a canvas: a row at its upper right, and below it the buttons
 * for the view, each in a corner of the room that row leaves (the container
 * `comm-graph-room`). Where the room is too small for those, they are in a menu
 * at the end of the row instead, so that each is there at any size.
 */
import {
  use,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";
import { MoreHorizontal, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { CommGraphCoveredContext } from "@/components/epic-canvas/comm-graph/comm-graph-covered-context";
import { passFocusOnIfHidden } from "@/components/epic-canvas/comm-graph/comm-graph-focus";
import { useIsDisplayed } from "@/components/epic-canvas/comm-graph/use-is-displayed";

/** What one of the buttons does, for the menu. */
export interface CommGraphCanvasAction {
  readonly label: string;
  readonly Icon: LucideIcon;
  readonly isDisabled: boolean;
  readonly onSelect: () => void;
}

/** A key to what the canvas draws, with a button of its own among the others. */
export interface CommGraphLegend {
  readonly label: string;
  readonly Icon: LucideIcon;
  readonly Legend: ComponentType<CommGraphLegendProps>;
}

export interface CommGraphLegendProps {
  readonly label: string;
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  /** Whether its own button is there. */
  readonly hasButton: boolean;
  /** The button of the menu that opens it where its own is not. */
  readonly moreRef: RefObject<HTMLButtonElement | null>;
}

export function CommGraphCanvasControls(props: {
  /** The upper row, before the menu. */
  readonly top: ReactNode;
  readonly actions: ReadonlyArray<CommGraphCanvasAction>;
  readonly legend: CommGraphLegend | null;
  /** The buttons that do what `actions` says. */
  readonly children: ReactNode;
}) {
  const { actions, children, legend, top } = props;
  const [roomRef, hasRoom] = useIsDisplayed();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isLegendOpen, setIsLegendOpen] = useState(false);
  const isCovered = use(CommGraphCoveredContext);
  if (isCovered && isMenuOpen) setIsMenuOpen(false);
  if (isCovered && isLegendOpen) setIsLegendOpen(false);
  // An open menu keeps its button, whatever room there is by then.
  const hasMenu = !hasRoom || isMenuOpen;

  const buttonsRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  // The button with the focus can go with the room it had. No blur is reported
  // for that, so the focus still counts as here. A disabled one takes none: at
  // the limit of the zoom the next one has it.
  const hasFocusRef = useRef(false);
  const isPassingFocusRef = useRef(false);
  useLayoutEffect(() => {
    if (!hasFocusRef.current || document.activeElement !== document.body) {
      return;
    }
    const button =
      moreRef.current ??
      buttonsRef.current?.querySelector<HTMLButtonElement>("button:enabled");
    isPassingFocusRef.current = true;
    button?.focus({ preventScroll: true });
    isPassingFocusRef.current = false;
  }, [hasMenu]);

  return (
    // Lets a press between the controls through to the canvas.
    <div
      className="pointer-events-none absolute inset-0 z-10 flex flex-col overflow-hidden"
      onFocus={() => {
        hasFocusRef.current = true;
      }}
      onBlur={() => {
        hasFocusRef.current = false;
      }}
    >
      <div className="flex min-w-0 shrink-0 items-center justify-end gap-1 p-2 pb-1 *:pointer-events-auto">
        {top}
        {!hasMenu ? null : (
          <CommGraphMoreMenu
            buttonRef={moreRef}
            isPassingFocusRef={isPassingFocusRef}
            actions={actions}
            legend={legend}
            isOpen={isMenuOpen}
            onOpenChange={setIsMenuOpen}
            onOpenLegend={() => setIsLegendOpen(true)}
          />
        )}
      </div>
      <div
        ref={buttonsRef}
        className="relative min-h-0 flex-1 [container:comm-graph-room/size] *:pointer-events-auto"
      >
        {/* Only there to be measured: the style sheet knows of the room. */}
        <span
          ref={roomRef}
          className="invisible absolute inset-0 comm-graph-room-none:hidden"
        />
        {hasRoom ? children : null}
        {legend === null ? null : (
          <legend.Legend
            label={legend.label}
            isOpen={isLegendOpen}
            onOpenChange={setIsLegendOpen}
            hasButton={hasRoom}
            moreRef={moreRef}
          />
        )}
      </div>
    </div>
  );
}

function CommGraphMoreMenu(props: {
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  /** Whether the focus comes to the button from one that went. */
  readonly isPassingFocusRef: RefObject<boolean>;
  readonly actions: ReadonlyArray<CommGraphCanvasAction>;
  readonly legend: CommGraphLegend | null;
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly onOpenLegend: () => void;
}) {
  const {
    actions,
    buttonRef,
    isOpen,
    isPassingFocusRef,
    legend,
    onOpenChange,
    onOpenLegend,
  } = props;
  const isLegendAskedRef = useRef(false);
  // The legend opens once the menu has given the focus up, which would close it.
  const handleClosed = (event: Event): void => {
    if (!isLegendAskedRef.current) {
      passFocusOnIfHidden(event, buttonRef.current);
      return;
    }
    isLegendAskedRef.current = false;
    event.preventDefault();
    onOpenLegend();
  };
  return (
    <div className="shrink-0 rounded-md border border-border bg-popover p-0.5 shadow-xs">
      <DropdownMenu open={isOpen} onOpenChange={onOpenChange}>
        <TooltipWrapper
          label="More"
          side="bottom"
          sideOffset={undefined}
          align={undefined}
        >
          <DropdownMenuTrigger asChild>
            <Button
              ref={buttonRef}
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="More"
              data-testid="comm-graph-more"
              onFocus={(event) => {
                // Opens no tooltip: nobody asked for one by resizing the tile,
                // and it would be placed while that is still being laid out.
                if (isPassingFocusRef.current) event.preventDefault();
              }}
            >
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
        </TooltipWrapper>
        <DropdownMenuContent
          align="end"
          className="w-fit"
          onCloseAutoFocus={handleClosed}
        >
          {actions.map(({ Icon, isDisabled, label, onSelect }) => (
            <DropdownMenuItem
              key={label}
              disabled={isDisabled}
              onSelect={onSelect}
            >
              <Icon aria-hidden />
              {label}
            </DropdownMenuItem>
          ))}
          {legend === null ? null : (
            <DropdownMenuItem
              onSelect={() => {
                isLegendAskedRef.current = true;
              }}
            >
              <legend.Icon aria-hidden />
              {legend.label}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
