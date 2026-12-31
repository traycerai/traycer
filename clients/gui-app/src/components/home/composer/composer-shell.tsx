import {
  memo,
  use,
  useEffect,
  useId,
  useRef,
  type DragEventHandler,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefCallback,
  type RefObject,
} from "react";
import { ImageIcon, Maximize2, Minimize2 } from "lucide-react";

import { FILE_DROP_OVERLAY_CONTENT } from "@/components/home/composer/composer-drop-overlay-content";
import { ComposerMenu } from "@/components/chat/composer/menu/composer-menu";
import type { ComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
import { ComposerFocusSurfaceContext } from "@/components/home/composer/composer-focus-surface-context";
import { ComposerTopJoinContext } from "@/components/home/composer/composer-top-join-context";
import { ComposerNarrowProvider } from "@/components/home/composer/composer-narrow-context";
import { useComposerNarrowObserver } from "@/components/home/composer/composer-narrow-hooks";
import {
  useComposerEditorOverflow,
  type ComposerScrollFade,
} from "@/components/home/composer/use-composer-editor-overflow";
import { useComposerSheetPin } from "@/components/home/composer/use-composer-sheet-pin";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useVirtualKeyboardInset } from "@/hooks/ui/use-virtual-keyboard-inset";
import { mentionProviderRegistry } from "@/lib/composer/mentions";
import type { FileTransferDragOverlayVariant } from "@/lib/files/file-transfer-paths";
import { chordFromEventCtrlAware } from "@/lib/keybindings/chord";
import { isMac } from "@/lib/keybindings/platform";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { isMobileApp } from "@/lib/mobile-app";
import { cn } from "@/lib/utils";

/**
 * The composer's two sizes: in flow under the content, or a sheet over it.
 * The surface that owns the editor owns this too, so it can drop back to the
 * compact size the moment a message is sent.
 */
export interface ComposerExpansion {
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
}

export function ComposerDropOverlay({
  Icon,
  title,
  subtitle,
}: {
  readonly Icon: typeof ImageIcon;
  readonly title: string;
  readonly subtitle: string;
}) {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-primary bg-card/90"
    >
      <Icon className="size-6 text-primary" aria-hidden />
      <p className="text-ui-sm font-medium text-foreground">{title}</p>
      <p className="text-ui-xs text-muted-foreground">{subtitle}</p>
    </div>
  );
}

/**
 * Upward travel that opens the sheet on release. Long enough that a scroll
 * of the chat which starts on the card's top edge, or a thumb settling onto
 * it, does not open the sheet; that was how an empty composer kept opening
 * by accident.
 */
const OPEN_PULL_PX = 48;
/** Downward travel that closes the sheet on release. */
const CLOSE_PULL_PX = 24;
/**
 * Upward travel after which the card starts to follow the finger, so the
 * pull shows what it will do well before it commits. A tap or a wobble
 * under it does nothing.
 */
const FOLLOW_PULL_PX = 8;
/** How long a released sheet takes to settle: the sheet's `duration-200`. */
const SETTLE_MS = 200;
/** Where a pull holds the sheet's top, measured from the card's place in flow. */
const SHEET_TOP = "--composer-sheet-top";

interface Pull {
  readonly startY: number;
  /** How far below the card's top edge the press landed. */
  readonly grip: number;
  readonly wasOpen: boolean;
}

interface ComposerPull {
  /** On every zone: a press there starts the pull. */
  readonly start: {
    readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  };
  /** On the sheet, which holds the pull's pointer until it lifts. */
  readonly carry: {
    readonly onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
    readonly onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
    readonly onPointerCancel: (event: PointerEvent<HTMLDivElement>) => void;
  };
}

/**
 * The pull that opens the composer as a sheet and closes it again. The sheet
 * follows it: its top stays under the finger, and on release it settles open
 * or closed by how far the pull went: a short pull up lifts the card to show
 * the sheet and lets it settle back shut, so only a deliberate one opens it,
 * and a tap or a wobble does nothing. Every zone that starts one
 * shares this one pull, so the zones are one control: a press in any of them
 * starts the same pull, and the sheet captures its pointer, so it carries the
 * pull whatever the finger crosses and whichever zone the layout it opens
 * takes away. `preventDefault` on the press keeps the editor focused so the
 * keyboard does not dip mid-gesture.
 */
function useComposerPull(expansion: ComposerExpansion | null): ComposerPull {
  const pull = useRef<Pull | null>(null);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    const sheet = event.currentTarget.closest<HTMLElement>(
      "[data-composer-shell]",
    );
    // A sheet still holding its top is mid-pull or settling shut: not a
    // moment to start another pull from.
    if (
      expansion === null ||
      sheet === null ||
      sheet.style.getPropertyValue(SHEET_TOP) !== ""
    ) {
      return;
    }
    event.preventDefault();
    sheet.setPointerCapture(event.pointerId);
    pull.current = {
      startY: event.clientY,
      grip: event.clientY - sheet.getBoundingClientRect().top,
      wasOpen: expansion.expanded,
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const sheet = event.currentTarget;
    const origin = sheet.parentElement;
    if (expansion === null || pull.current === null || origin === null) {
      return;
    }
    const { startY, grip, wasOpen } = pull.current;
    if (sheet.style.getPropertyValue(SHEET_TOP) === "") {
      if (!wasOpen && event.clientY - startY > -FOLLOW_PULL_PX) return;
      sheet.dataset.composerPulling = "";
      if (!wasOpen) expansion.onExpandedChange(true);
    }
    const top = event.clientY - grip - origin.getBoundingClientRect().top;
    sheet.style.setProperty(SHEET_TOP, `${Math.min(0, top)}px`);
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>): void => {
    const sheet = event.currentTarget;
    if (expansion === null || pull.current === null) return;
    const { startY, wasOpen } = pull.current;
    pull.current = null;
    if (sheet.style.getPropertyValue(SHEET_TOP) === "") return;
    delete sheet.dataset.composerPulling;
    const travel = event.clientY - startY;
    if (wasOpen ? travel < CLOSE_PULL_PX : travel <= -OPEN_PULL_PX) {
      sheet.style.removeProperty(SHEET_TOP);
      return;
    }
    // Closing: the sheet settles onto the card's place, then becomes the card.
    sheet.style.setProperty(SHEET_TOP, "0px");
    window.setTimeout(() => {
      sheet.style.removeProperty(SHEET_TOP);
      expansion.onExpandedChange(false);
    }, SETTLE_MS);
  };

  return {
    start: { onPointerDown },
    carry: {
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
    },
  };
}

/**
 * The pull zone along the card's top edge. It covers the card's top padding
 * and stops there: never the first line of the draft, and nothing above the
 * card, where a scroll of the chat starts. On the focus layout's one row
 * there is no top padding to cover, so the zone is the gap under the
 * transcript's jump pill and the row's dead strip down to Send's top, which
 * sits higher in the row than the draft's first line; `ComposerDraftGrabber`
 * carries it down to that line over the draft's side. With attachments, whose
 * chips sit near the row's top, the zone ends at the card's edge. It is hidden
 * from assistive technology; `ComposerExpandButton` is its accessible twin.
 *
 * The bar is the handle: a pill on the edge, which says the card can be
 * pulled and, on the open sheet, is the only visible way back. The compact
 * card earns it once the draft has outgrown the box (`overflows`), so a short
 * draft shows no chrome; the row has no room for it.
 */
function ComposerGrabber({
  pull,
  focusRow,
  expanded,
  overflows,
}: {
  readonly pull: ComposerPull;
  readonly focusRow: boolean;
  readonly expanded: boolean;
  readonly overflows: boolean;
}): ReactNode {
  const bar = !focusRow && (expanded || overflows);
  return (
    <div
      aria-hidden
      data-composer-grabber=""
      className={cn(
        "absolute inset-x-0 z-30 flex touch-none justify-center",
        focusRow &&
          "-top-1.5 h-2.25 group-has-[[data-composer-attachment-rail]:not(:empty)]/composer-shell:h-1.5",
        !focusRow && (expanded ? "top-0 h-5 pt-2" : "top-0 h-4 pt-1.5"),
      )}
      {...pull.start}
    >
      {bar ? (
        <span
          data-composer-grabber-bar=""
          className="h-1 w-9 rounded-full bg-foreground/25"
        />
      ) : null}
    </div>
  );
}

/**
 * The same pull's zone over the draft's side of the focus layout's one row:
 * the editor's top padding, down to its first line, where Send's column has
 * none to give. A thumb pulls from the middle of the card's top, which is
 * here. Only while no attachment sits above the editor, whose chips it would
 * cover.
 */
function ComposerDraftGrabber({
  pull,
}: {
  readonly pull: ComposerPull;
}): ReactNode {
  return (
    <div
      aria-hidden
      data-composer-draft-grabber=""
      className="absolute inset-x-0 top-0 z-30 hidden h-2 touch-none peer-empty:block"
      {...pull.start}
    />
  );
}

/**
 * The same toggle for a keyboard, a screen reader or a switch, which cannot
 * pull. Visually hidden until it takes keyboard focus, then shown in the
 * card's corner so the focus has a visible owner.
 */
function ComposerExpandButton({
  expanded,
  onExpandedChange,
}: ComposerExpansion): ReactNode {
  return (
    <button
      type="button"
      className="sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:right-3 focus-visible:top-2 focus-visible:z-30 focus-visible:rounded-md focus-visible:bg-card focus-visible:px-2 focus-visible:py-1 focus-visible:text-ui-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden"
      aria-expanded={expanded}
      onClick={() => onExpandedChange(!expanded)}
    >
      {expanded ? "Collapse composer" : "Expand composer"}
    </button>
  );
}

/** Keeps clicking the desktop expand/collapse controls from blurring the editor. */
function preventFocusLoss(event: MouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

/**
 * Whether an inner popover, menu or modal dialog is open above the sheet, so
 * Escape closes that layer first rather than collapsing the composer under it.
 */
function hasOpenFloatingLayer(): boolean {
  return (
    document.querySelector(
      "[data-radix-popper-content-wrapper] [data-state='open']:not([role='tooltip']), [role='dialog'][data-state='open']",
    ) !== null
  );
}

function isShellVisibleAndInteractive(shell: HTMLElement): boolean {
  if (!shell.isConnected) return false;
  if (
    shell.closest(
      "[hidden], [inert], [aria-hidden='true'], [data-visible='false']",
    ) !== null
  ) {
    return false;
  }
  const style = window.getComputedStyle(shell);
  return style.display !== "none" && style.visibility !== "hidden";
}

/**
 * Picks which expanded desktop composer owns an unhandled `Escape`:
 * 1. When focus sits inside a visible expanded composer, only that composer
 *    answers so another split pane cannot steal the keypress.
 * 2. When focus sits outside every expanded composer, the last visible
 *    expanded composer in DOM order answers, skipping mounted hidden tabs.
 */
function isEscapeTargetShell(shell: HTMLElement | null): boolean {
  if (shell === null || !isShellVisibleAndInteractive(shell)) return false;
  const active = document.activeElement;
  if (active instanceof Element) {
    const focusedExpanded = active.closest<HTMLElement>(
      "[data-composer-expanded]",
    );
    if (
      focusedExpanded !== null &&
      isShellVisibleAndInteractive(focusedExpanded)
    ) {
      return focusedExpanded === shell;
    }
  }
  const visibleExpanded = Array.from(
    document.querySelectorAll<HTMLElement>("[data-composer-expanded]"),
  ).filter(isShellVisibleAndInteractive);
  return visibleExpanded.at(-1) === shell;
}

function shouldCollapseOnShellEscapeCapture(
  event: globalThis.KeyboardEvent,
  shell: HTMLDivElement | null,
  pickerStore: ComposerPickerStore,
): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) {
    return false;
  }
  if (
    shell === null ||
    !isShellVisibleAndInteractive(shell) ||
    !(event.target instanceof Node) ||
    !shell.contains(event.target)
  ) {
    return false;
  }
  if (
    event.target instanceof Element &&
    event.target.closest("[data-attachment-list]") !== null
  ) {
    return false;
  }
  return !pickerStore.getState().open && !hasOpenFloatingLayer();
}

function useDesktopComposerExpansionKeys(params: {
  readonly enabled: boolean;
  readonly expanded: boolean;
  readonly overflows: boolean;
  readonly sheetRef: RefObject<HTMLDivElement | null>;
  readonly pickerStore: ComposerPickerStore;
  readonly onExpandedChange: ((expanded: boolean) => void) | null;
}): void {
  const {
    enabled,
    expanded,
    overflows,
    sheetRef,
    pickerStore,
    onExpandedChange,
  } = params;
  useEffect(() => {
    if (!enabled || onExpandedChange === null) return;
    if (!expanded && !overflows) return;
    // ProseMirror calls `preventDefault()` on Escape inside the editor before
    // window bubble listeners run; intercept Escape in capture phase only when
    // the event originates inside this expanded sheet (so outside controls
    // like queued-message edit or the turn minimap keep first claim on Escape).
    const onShellEscapeCapture = (event: globalThis.KeyboardEvent): void => {
      if (!expanded) return;
      if (
        !shouldCollapseOnShellEscapeCapture(
          event,
          sheetRef.current,
          pickerStore,
        )
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onExpandedChange(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape" && expanded) {
        if (
          !isEscapeTargetShell(sheetRef.current) ||
          pickerStore.getState().open ||
          hasOpenFloatingLayer()
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onExpandedChange(false);
        return;
      }
      if (chordFromEventCtrlAware(event) !== "mod+shift+e") return;
      const shell = sheetRef.current;
      const active = document.activeElement;
      if (shell === null || active === null || !shell.contains(active)) return;
      event.preventDefault();
      event.stopPropagation();
      onExpandedChange(!expanded);
    };
    window.addEventListener("keydown", onShellEscapeCapture, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onShellEscapeCapture, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [enabled, expanded, overflows, sheetRef, pickerStore, onExpandedChange]);
}

/**
 * Quiet corner trigger shown on desktop only once the draft overflows its
 * compact cap, keeping short prompts free of extra chrome.
 */
function DesktopComposerExpandButton({
  onExpandedChange,
}: {
  readonly onExpandedChange: (expanded: boolean) => void;
}): ReactNode {
  return (
    <TooltipWrapper
      label={
        <>
          <span>Expand composer</span>
          <ShortcutHint>
            <Kbd size="xs">{isMac() ? "⇧⌘E" : "Ctrl+Shift+E"}</Kbd>
          </ShortcutHint>
        </>
      }
      side="left"
      sideOffset={6}
      align="center"
    >
      <Button
        type="button"
        variant="muted"
        size="icon-xs"
        data-composer-expand-button=""
        aria-expanded={false}
        aria-label="Expand composer"
        onMouseDown={preventFocusLoss}
        onClick={() => onExpandedChange(true)}
        className="absolute right-2 top-2 z-30 group-has-[[data-composer-utility-overlay]:not(:empty)]/composer-shell:top-3.5"
      >
        <Maximize2 aria-hidden />
      </Button>
    </TooltipWrapper>
  );
}

/**
 * Top bar of the desktop expanded sheet: names the mode and holds the collapse
 * control so it stays fixed above the scrolling draft.
 */
function DesktopComposerSheetHeader({
  onExpandedChange,
}: {
  readonly onExpandedChange: (expanded: boolean) => void;
}): ReactNode {
  return (
    <div
      data-composer-sheet-header=""
      className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4 py-2"
    >
      <span className="text-ui-xs text-muted-foreground">Expanded draft</span>
      <TooltipWrapper
        label={
          <>
            <span>Collapse composer</span>
            <ShortcutHint>
              <Kbd size="xs">Esc</Kbd>
            </ShortcutHint>
          </>
        }
        side="left"
        sideOffset={6}
        align="center"
      >
        <Button
          type="button"
          variant="muted"
          size="xs"
          data-composer-expand-button=""
          aria-expanded
          aria-label="Collapse composer"
          onMouseDown={preventFocusLoss}
          onClick={() => onExpandedChange(false)}
        >
          <ShortcutHint>
            <Kbd size="xs">Esc</Kbd>
          </ShortcutHint>
          <Minimize2 aria-hidden />
        </Button>
      </TooltipWrapper>
    </div>
  );
}

/**
 * The draft's column: the attachments above the editor, and the editor. On the
 * focus layout's one row it sits between the toolbar's controls and carries
 * `draftGrabber`. A long model name is cut off there before the draft has less
 * than two fifths of the row, which still leaves the model its icon in the
 * narrowest pane of a phone on its side. In the sheet the column takes the
 * scroll, so the toolbar stays put.
 *
 * The row is one line tall until the draft needs more: it then grows to a
 * third of what the keyboard leaves, five lines at most, and scrolls past that.
 */
function ComposerEditorFrame(props: {
  readonly ref: RefCallback<HTMLDivElement>;
  readonly focusRow: boolean;
  readonly expanded: boolean;
  readonly scrollFade: ComposerScrollFade;
  readonly reserveCornerSpace: boolean;
  readonly attachmentsStrip: ReactNode;
  readonly editor: ReactNode;
  readonly draftGrabber: ReactNode;
}): ReactNode {
  const { focusRow, expanded, scrollFade, reserveCornerSpace, ref } = props;
  return (
    <div
      ref={ref}
      data-composer-editor-frame=""
      data-scroll-fade={scrollFade === "none" ? undefined : scrollFade}
      data-layout-passive
      className={cn(
        focusRow
          ? "relative min-w-2/5 flex-1 px-3 [&_[data-composer-editor]]:max-h-[max(2.5rem,min(calc(var(--spacing-safe-dvh)*0.35),8.5rem))] [&_[data-composer-editor]]:py-2 [&_[data-composer-editor]]:no-scrollbar"
          : "px-4 pt-4",
        !focusRow && reserveCornerSpace && "pr-10",
        expanded &&
          "min-h-0 flex-1 overflow-y-auto overscroll-y-contain [&_[data-composer-editor]]:max-h-none",
      )}
    >
      <div
        data-composer-attachment-rail=""
        className={cn(
          "peer flex min-w-0 flex-wrap items-start gap-2 pb-2 empty:hidden",
          focusRow && "pt-2",
        )}
      >
        {props.attachmentsStrip}
      </div>
      {props.editor}
      {focusRow ? props.draftGrabber : null}
    </div>
  );
}

let containerTrapsFixed: boolean | null = null;

/**
 * Whether this engine's size containers are containing blocks for `fixed` boxes,
 * which Chromium stopped doing after WebView 113 and an un-updated Android image
 * still does. The open sheet's slot would size against the card and collapse, so
 * there the card stops being a container while the sheet is open.
 */
function containerTrapsFixedBoxes(): boolean {
  if (containerTrapsFixed !== null) return containerTrapsFixed;
  const container = document.createElement("div");
  container.style.cssText =
    "container-type:inline-size;position:absolute;width:1px;height:1px;visibility:hidden";
  const fixed = document.createElement("div");
  fixed.style.cssText = "position:fixed;left:0;right:0";
  container.append(fixed);
  document.body.append(container);
  containerTrapsFixed = fixed.getBoundingClientRect().width === 1;
  container.remove();
  return containerTrapsFixed;
}

export interface ComposerAreaProps {
  readonly pickerStore: ComposerPickerStore;
  readonly overlay: ReactNode;
  readonly utilityRail: ReactNode;
  readonly attachmentsStrip: ReactNode;
  readonly editor: ReactNode;
  readonly toolbar: ReactNode | null;
  /** Sheet expansion state for chat and landing composers; `null` renders the card in flow only. */
  readonly expansion: ComposerExpansion | null;
}

/**
 * Where the open phone sheet sits. A BROWSER's keyboard (iOS Safari overlays it
 * and leaves `--keyboard-inset` at 0, so the surface still runs under it) lifts
 * the sheet's bottom by the measured cover. The installed app measures the same
 * cover but its shell already subtracts it, so there this stays out of the way.
 * Mounted only while the phone sheet is open: measuring the cover lays the
 * document out, and a closed or desktop composer has no use for it.
 */
function PhoneComposerSheetSlot({
  slotRef,
}: {
  readonly slotRef: RefCallback<HTMLDivElement>;
}): ReactNode {
  const browserKeyboardInset = useVirtualKeyboardInset();
  return (
    <div
      ref={slotRef}
      data-composer-sheet-slot=""
      style={
        !isMobileApp() && browserKeyboardInset > 0
          ? { bottom: `calc(${browserKeyboardInset}px + 1rem)` }
          : undefined
      }
      className="pointer-events-none absolute inset-x-4 top-2 bottom-[calc(max(0px,var(--safe-area-inset-bottom)-var(--keyboard-inset))+1rem)]"
    />
  );
}

/**
 * Where the open desktop sheet sits inside its tile or landing surface: centred
 * to the reading-width column (or `max-w-4xl` in comfortable mode) so wide
 * monitors keep a readable measure while split panes stay fluid.
 */
function DesktopComposerSheetSlot({
  slotRef,
}: {
  readonly slotRef: RefCallback<HTMLDivElement>;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  return (
    <div
      ref={slotRef}
      data-composer-sheet-slot=""
      style={{ maxWidth: readingWidth.maxWidth }}
      className={cn(
        "pointer-events-none absolute inset-x-4 top-3 bottom-4 mx-auto w-[calc(100%-2rem)]",
        readingWidth.maxWidth === undefined ? "max-w-4xl" : undefined,
      )}
    />
  );
}

function ComposerSheetBackdrop({
  slotRef,
  phoneLayout,
  onDismiss,
}: {
  readonly slotRef: RefCallback<HTMLDivElement>;
  readonly phoneLayout: boolean;
  readonly onDismiss: (() => void) | null;
}): ReactNode {
  return (
    <div
      aria-hidden
      data-composer-sheet-backdrop=""
      onPointerDown={
        onDismiss === null
          ? undefined
          : (event) => {
              if (event.target !== event.currentTarget) return;
              event.preventDefault();
              onDismiss();
            }
      }
      className={cn(
        "fixed inset-0 z-40",
        phoneLayout
          ? "bg-canvas/60"
          : "pointer-events-auto bg-canvas/70 backdrop-blur-xs",
      )}
    >
      {phoneLayout ? (
        <PhoneComposerSheetSlot slotRef={slotRef} />
      ) : (
        <DesktopComposerSheetSlot slotRef={slotRef} />
      )}
    </div>
  );
}

function ComposerExpansionChrome(props: {
  readonly phoneLayout: boolean;
  readonly expansion: ComposerExpansion | null;
  readonly pull: ComposerPull;
  readonly focusRow: boolean;
  readonly overflows: boolean;
}): ReactNode {
  const { phoneLayout, expansion, pull, focusRow, overflows } = props;
  if (expansion === null) return null;
  if (phoneLayout) {
    return (
      <>
        <ComposerGrabber
          pull={pull}
          focusRow={focusRow}
          expanded={expansion.expanded}
          overflows={overflows}
        />
        <ComposerExpandButton {...expansion} />
      </>
    );
  }
  if (expansion.expanded) {
    return (
      <DesktopComposerSheetHeader
        onExpandedChange={expansion.onExpandedChange}
      />
    );
  }
  if (!overflows) return null;
  return (
    <DesktopComposerExpandButton
      onExpandedChange={expansion.onExpandedChange}
    />
  );
}

function composerShellClassName(
  expanded: boolean,
  focusRow: boolean,
  topJoin: "frame" | "tab" | null,
): string {
  return cn(
    "group/composer-shell relative rounded-lg bg-foreground/3 ring-1 ring-border ring-inset focus-within:ring-ring/30",
    // Square where the dock stands on the card; the open sheet lifts away from
    // it and keeps every corner.
    !expanded && topJoin === "frame" && "rounded-t-none",
    !expanded && topJoin === "tab" && "rounded-se-none",
    focusRow && "flex items-center",
    // The sheet fills the SURFACE the card sits on, by taking the box of the
    // slot above (`useComposerSheetPin`). The slot is `fixed`, so it does not
    // depend on the positioned wrappers between it and that surface, and both
    // surfaces that mount it are layout roots - the canvas tile host transforms
    // its tile, the landing surface is `contain-layout` - so "fixed" resolves
    // against them, under the app header, rather than against the viewport. The
    // bottom clears the home indicator only while the keyboard is down: with it
    // up, the surface already ends at the keyboard (the shell's safe-height
    // tokens subtract it), and the inset dwarfs the indicator's, so the max is
    // 0. The frame takes the scroll so the toolbar stays put. The top eases to
    // where a released pull sends it, and keeps up with the finger while the
    // pull lasts.
    expanded &&
      "absolute z-40 flex flex-col bg-card shadow-lg transition-[top] duration-200 data-composer-pulling:transition-none",
  );
}

function resolveComposerExpansionMode(params: {
  readonly phoneLayout: boolean;
  readonly expansion: ComposerExpansion | null;
  readonly focusLayout: boolean;
  readonly overflows: boolean;
  readonly scrollFade: ComposerScrollFade;
}): {
  readonly expanded: boolean;
  readonly phoneExpandable: boolean;
  readonly desktopExpandable: boolean;
  readonly focusRow: boolean;
  readonly showDesktopExpandCorner: boolean;
  readonly frameScrollFade: ComposerScrollFade;
  readonly onExpandedChange: ((expanded: boolean) => void) | null;
} {
  const { phoneLayout, expansion, focusLayout, overflows, scrollFade } = params;
  const expanded = expansion?.expanded === true;
  const phoneExpandable = phoneLayout && expansion !== null;
  const desktopExpandable = !phoneLayout && expansion !== null;
  const focusRow = focusLayout && !expanded;
  return {
    expanded,
    phoneExpandable,
    desktopExpandable,
    focusRow,
    showDesktopExpandCorner: desktopExpandable && !expanded && overflows,
    frameScrollFade: !expanded && !focusRow ? scrollFade : "none",
    onExpandedChange: expansion?.onExpandedChange ?? null,
  };
}

function ComposerAreaImpl({
  pickerStore,
  overlay,
  utilityRail,
  attachmentsStrip,
  editor,
  toolbar,
  expansion,
}: ComposerAreaProps): ReactNode {
  const composerSurfaceId = useId();
  const phoneLayout = useIsMobileViewport();
  // One row, the editor between the toolbar's controls. A draft pulled open as
  // a sheet keeps the sheet, which is how a long draft gets its room back. The
  // same elements restyle, so the editor keeps its focus.
  const focusLayout = use(ComposerFocusLayoutContext);
  const topJoin = use(ComposerTopJoinContext);
  const {
    ref: frameRef,
    overflows,
    scrollFade,
  } = useComposerEditorOverflow(expansion !== null);
  const mode = resolveComposerExpansionMode({
    phoneLayout,
    expansion,
    focusLayout,
    overflows,
    scrollFade,
  });
  const { slotRef, sheetRef } = useComposerSheetPin(mode.expanded);
  const pull = useComposerPull(mode.phoneExpandable ? expansion : null);

  useDesktopComposerExpansionKeys({
    enabled: mode.desktopExpandable,
    expanded: mode.expanded,
    overflows,
    sheetRef,
    pickerStore,
    onExpandedChange: mode.onExpandedChange,
  });

  const dismissDesktopSheet =
    mode.desktopExpandable && mode.onExpandedChange !== null
      ? () => mode.onExpandedChange?.(false)
      : null;

  return (
    <ComposerFocusSurfaceContext value={composerSurfaceId}>
      <div className="relative">
        <ComposerMenu
          pickerStore={pickerStore}
          replyRow={mode.focusRow ? sheetRef : null}
          menuCopy={mentionProviderRegistry.menuCopy}
          listboxId={null}
        />
        {/* The dim behind the sheet. A sibling rather than the sheet's own
          pseudo-element: a negative-z child paints above its parent's
          background. Same layer as the sheet, earlier in the DOM, so the
          sheet paints over it. */}
        {mode.expanded ? (
          <ComposerSheetBackdrop
            slotRef={slotRef}
            phoneLayout={phoneLayout}
            onDismiss={dismissDesktopSheet}
          />
        ) : null}
        <div
          ref={sheetRef}
          data-composer-shell={composerSurfaceId}
          data-composer-expanded={mode.expanded ? "" : undefined}
          data-composer-focus-row={mode.focusRow ? "" : undefined}
          {...(mode.phoneExpandable ? pull.carry : undefined)}
          className={composerShellClassName(
            mode.expanded,
            mode.focusRow,
            topJoin,
          )}
        >
          {overlay}
          <ComposerExpansionChrome
            phoneLayout={phoneLayout}
            expansion={expansion}
            pull={pull}
            focusRow={mode.focusRow}
            overflows={overflows}
          />
          <div
            data-composer-utility-overlay=""
            className={cn(
              "absolute right-3 top-0 z-40 -translate-y-1/2 empty:hidden",
              mode.expanded && "hidden",
              // It stands on the edge the skills to review fold out over.
              "group-has-[[data-skill-review-card][data-state=open]]/composer-shell:invisible",
            )}
          >
            {utilityRail}
          </div>
          <ComposerEditorFrame
            ref={frameRef}
            focusRow={mode.focusRow}
            expanded={mode.expanded}
            scrollFade={mode.frameScrollFade}
            reserveCornerSpace={mode.showDesktopExpandCorner}
            attachmentsStrip={attachmentsStrip}
            editor={editor}
            draftGrabber={
              mode.phoneExpandable ? <ComposerDraftGrabber pull={pull} /> : null
            }
          />
          <ComposerFocusLayoutContext value={mode.focusRow}>
            {toolbar}
          </ComposerFocusLayoutContext>
        </div>
      </div>
    </ComposerFocusSurfaceContext>
  );
}

export const ComposerArea = memo(ComposerAreaImpl);

interface ComposerShellProps {
  readonly pickerStore: ComposerPickerStore;
  readonly onDragOver: DragEventHandler<HTMLElement>;
  readonly onDrop: DragEventHandler<HTMLElement>;
  readonly onDragEnter: DragEventHandler<HTMLElement>;
  readonly onDragLeave: DragEventHandler<HTMLElement>;
  readonly dragOverlayVariant: FileTransferDragOverlayVariant | null;
  /** Compact composer chrome anchored outside document flow. */
  readonly utilityRail: ReactNode;
  /** Slot rendered just above the editor (e.g. image-attachment chips). */
  readonly attachmentsStrip: ReactNode;
  /** Slot for the editor surface. */
  readonly editor: ReactNode;
  /** Slot for the bottom toolbar (model/reasoning/permission/send). */
  readonly toolbar: ReactNode;
  /**
   * Lets chat and landing composers open as a sheet over their surface: a pull
   * on the top edge on phone, or an overflow expand button + shortcut on
   * desktop. `null` for a composer that already sits in an overlay of its own.
   */
  readonly expansion: ComposerExpansion | null;
}

function ComposerShellImpl(props: ComposerShellProps) {
  const {
    pickerStore,
    onDragOver,
    onDrop,
    onDragEnter,
    onDragLeave,
    dragOverlayVariant,
    utilityRail,
    attachmentsStrip,
    editor,
    toolbar,
    expansion,
  } = props;

  const { ref: narrowRef, isNarrow } = useComposerNarrowObserver();
  const overlayContent =
    dragOverlayVariant === null
      ? null
      : FILE_DROP_OVERLAY_CONTENT[dragOverlayVariant];
  return (
    <ComposerNarrowProvider isNarrow={isNarrow}>
      <div
        ref={narrowRef}
        className={cn(
          "@container",
          containerTrapsFixedBoxes() &&
            "has-[[data-composer-expanded]]:[container-type:normal]",
        )}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
      >
        <ComposerArea
          pickerStore={pickerStore}
          overlay={
            overlayContent === null ? null : (
              <ComposerDropOverlay {...overlayContent} />
            )
          }
          utilityRail={utilityRail}
          attachmentsStrip={attachmentsStrip}
          editor={editor}
          toolbar={toolbar}
          expansion={expansion}
        />
      </div>
    </ComposerNarrowProvider>
  );
}

export const ComposerShell = memo(ComposerShellImpl);
