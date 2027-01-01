import { useLayoutEffect, useRef, useState } from "react";
import type { CanvasPageError } from "@/lib/sandbox/canvas-bridge";
import type { CanvasFrameEvents } from "./canvas-frame";
import { CanvasErrorPill } from "./canvas-error-pill";
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import { ArtifactTileRow } from "@/components/artifacts/artifact-tile-row";
import { TileFindBarPlace } from "@/components/epic-canvas/tile-find/tile-find-bar-place";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  WINDOW_LEADING_INSET_CLASS,
  WINDOW_TRAILING_INSET_CLASS,
} from "@/components/layout/header/title-bar-drag";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { ownValue } from "@/lib/own-value";
import { useSystemBackClaim } from "@/lib/system-back-claims";
import { cn } from "@/lib/utils";
import {
  adjacentFullscreenBoard,
  fullscreenBoardSequence,
  preserveFocusOnCanvasMenuClose,
} from "./canvas-model";
import { OutsidePressCatcher, PhoneMoreMenu } from "./canvas-phone-controls";

export type CanvasFullscreenSizing = "fit" | "fill";
const SIZINGS = [
  { mode: "fit", label: "Fit" },
  { mode: "fill", label: "Fill width" },
] as const;

export function CanvasFullscreen({
  path,
  snapshot,
  errors,
  events,
  viewOnly,
  sizing,
  onSizing,
  onSelect,
  onClose,
  container,
}: {
  readonly path: string | null;
  readonly snapshot: CanvasLayoutSnapshot;
  readonly errors: Readonly<Record<string, CanvasPageError | null | undefined>>;
  readonly events: CanvasFrameEvents;
  readonly viewOnly: boolean;
  readonly sizing: CanvasFullscreenSizing;
  readonly onSizing: (mode: CanvasFullscreenSizing) => void;
  readonly onSelect: (path: string) => void;
  readonly onClose: () => void;
  readonly container: HTMLElement | null;
}) {
  const previousButton = useRef<HTMLButtonElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const chooseBoardButton = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [lastPath, setLastPath] = useState(path);
  if (lastPath !== path) {
    setLastPath(path);
    if (menuOpen) setMenuOpen(false);
  }
  // The step that reaches an end disables the button just pressed, which
  // would drop focus to the body and take the arrow keys away from the
  // surface. The other stepper takes the focus instead, once the new board
  // has rendered and that button is enabled.
  const handoff = useRef<-1 | 1 | null>(null);
  useLayoutEffect(() => {
    const direction = handoff.current;
    handoff.current = null;
    if (direction !== null)
      (direction === -1 ? nextButton : previousButton).current?.focus();
  }, [path]);
  // The board picker is non-modal so the rest of the window stays interactive,
  // which allows header tooltips (Expand, Comments) to open while the menu is
  // up. Radix routes Escape only to its newest dismissable layer, so a tooltip
  // opened after the menu would swallow Escape and leave the menu open. Take
  // Escape in window capture ahead of Radix while this menu is open.
  useLayoutEffect(() => {
    if (path === null || !menuOpen) return;
    const onEscape = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        (event.code !== "Escape" && event.key !== "Escape")
      )
        return;
      if (
        document.querySelector(
          '[data-slot="dialog-content"]:not([data-state="closed"])',
        ) !== null
      )
        return;
      event.preventDefault();
      setMenuOpen(false);
      chooseBoardButton.current?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [path, menuOpen]);
  const phone = useIsMobileViewport();
  // The phone's Back leaves full view before it leaves the canvas.
  useSystemBackClaim(path !== null, onClose);
  if (path === null) return null;
  const board = ownValue(snapshot.boards, path);
  const error = ownValue(errors, path) ?? null;
  const previous = adjacentFullscreenBoard(snapshot, path, -1);
  const next = adjacentFullscreenBoard(snapshot, path, 1);
  const step = (direction: -1 | 1): void => {
    const target = direction === -1 ? previous : next;
    if (target === null) return;
    if (adjacentFullscreenBoard(snapshot, target, direction) === null)
      handoff.current = direction;
    onSelect(target);
  };
  const steppers = (
    <div className="flex shrink-0 items-center">
      <Button
        ref={previousButton}
        variant="ghost"
        size="icon-sm"
        aria-label="Previous board"
        disabled={previous === null}
        onClick={() => step(-1)}
      >
        <ChevronLeft />
      </Button>
      <Button
        ref={nextButton}
        variant="ghost"
        size="icon-sm"
        aria-label="Next board"
        disabled={next === null}
        onClick={() => step(1)}
      >
        <ChevronRight />
      </Button>
    </div>
  );
  const chooser = (
    // Modal on the phone: where a canvas is drawn under the app's page, only a
    // modal menu hears a touch on it and closes.
    <DropdownMenu modal={phone} open={menuOpen} onOpenChange={setMenuOpen}>
      <OutsidePressCatcher open={menuOpen} />
      <DropdownMenuTrigger asChild>
        <Button
          ref={chooseBoardButton}
          variant="ghost"
          size="sm"
          className="min-w-0 max-w-full shrink"
          aria-label="Choose board"
        >
          <span className="truncate">{board?.title || path}</span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        onCloseAutoFocus={preserveFocusOnCanvasMenuClose}
        container={container}
      >
        {fullscreenBoardSequence(snapshot).map((item) => (
          <DropdownMenuItem key={item} onSelect={() => onSelect(item)}>
            {snapshot.boards[item].title || item}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const errorPill = (
    <CanvasErrorPill
      error={error}
      onAdd={
        viewOnly
          ? null
          : () => {
              if (error === null) return;
              onClose();
              events.onAddError?.(path, error);
            }
      }
    />
  );
  if (phone)
    return (
      <ArtifactTileRow label="Board controls">
        <Button
          data-canvas-exit
          variant="ghost"
          size="icon-sm"
          aria-label="Back to canvas"
          onClick={onClose}
        >
          <ArrowLeft />
        </Button>
        <div className="flex min-w-0 flex-1">{chooser}</div>
        {errorPill}
        {steppers}
        {events.renderToolbarControls?.(path)}
        <PhoneMoreMenu container={container}>
          <DropdownMenuRadioGroup value={sizing}>
            {SIZINGS.map(({ mode, label }) => (
              <DropdownMenuRadioItem
                key={mode}
                value={mode}
                onSelect={() => onSizing(mode)}
              >
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </PhoneMoreMenu>
      </ArtifactTileRow>
    );
  return (
    <div
      className={cn(
        "relative flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-background px-3 py-2",
        WINDOW_LEADING_INSET_CLASS,
        WINDOW_TRAILING_INSET_CLASS,
      )}
    >
      <Button data-canvas-exit variant="ghost" size="sm" onClick={onClose}>
        <ArrowLeft />
        Back to canvas
      </Button>
      {/* The steppers sit before the title so they keep their place while
          the title changes width from board to board. */}
      {steppers}
      {chooser}
      {errorPill}
      <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
        <div
          className="flex shrink-0 items-center gap-1"
          role="group"
          aria-label="Board sizing"
        >
          {SIZINGS.map(({ mode, label }) => (
            <Button
              key={mode}
              size="sm"
              variant={sizing === mode ? "secondary" : "ghost"}
              aria-pressed={sizing === mode}
              onClick={() => onSizing(mode)}
            >
              {label}
            </Button>
          ))}
        </div>
        {events.renderToolbarControls?.(path)}
        <ArtifactExpandButton />
      </div>
      <TileFindBarPlace top="100%" />
    </div>
  );
}
