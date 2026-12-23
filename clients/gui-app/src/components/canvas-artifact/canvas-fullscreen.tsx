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
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  WINDOW_LEADING_INSET_CLASS,
  WINDOW_TRAILING_INSET_CLASS,
} from "@/components/layout/header/title-bar-drag";
import { ownValue } from "@/lib/own-value";
import { cn } from "@/lib/utils";
import {
  adjacentFullscreenBoard,
  fullscreenBoardSequence,
} from "./canvas-model";

export type CanvasFullscreenSizing = "fit" | "fill";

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
  return (
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-background px-3 py-2",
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
      <DropdownMenu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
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
        <DropdownMenuContent container={container}>
          <DropdownMenuRadioGroup value={path}>
            {fullscreenBoardSequence(snapshot).map((item) => (
              <DropdownMenuRadioItem
                key={item}
                value={item}
                onSelect={() => onSelect(item)}
              >
                <span className="min-w-0 wrap-anywhere">
                  {snapshot.boards[item].title || item}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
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
      <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
        <div
          className="flex shrink-0 items-center gap-1"
          role="group"
          aria-label="Board sizing"
        >
          <Button
            size="sm"
            variant={sizing === "fit" ? "secondary" : "ghost"}
            aria-pressed={sizing === "fit"}
            onClick={() => onSizing("fit")}
          >
            Fit
          </Button>
          <Button
            size="sm"
            variant={sizing === "fill" ? "secondary" : "ghost"}
            aria-pressed={sizing === "fill"}
            onClick={() => onSizing("fill")}
          >
            Fill width
          </Button>
        </div>
        {events.renderToolbarControls?.(path)}
        <ArtifactExpandButton />
      </div>
    </div>
  );
}
