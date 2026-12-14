import {
  memo,
  use,
  useId,
  useRef,
  type DragEventHandler,
  type PointerEvent,
  type ReactNode,
  type RefCallback,
  type RefObject,
} from "react";
import { ImageIcon } from "lucide-react";

import { FILE_DROP_OVERLAY_CONTENT } from "@/components/home/composer/composer-drop-overlay-content";
import { ComposerMenu } from "@/components/chat/composer/menu/composer-menu";
import type { ComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
import { ComposerFocusSurfaceContext } from "@/components/home/composer/composer-focus-surface-context";
import { ComposerTopJoinContext } from "@/components/home/composer/composer-top-join-context";
import { ComposerNarrowProvider } from "@/components/home/composer/composer-narrow-context";
import { useComposerNarrowObserver } from "@/components/home/composer/composer-narrow-hooks";
import { useComposerEditorOverflow } from "@/components/home/composer/use-composer-editor-overflow";
import { useComposerSheetPin } from "@/components/home/composer/use-composer-sheet-pin";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useVirtualKeyboardInset } from "@/hooks/ui/use-virtual-keyboard-inset";
import { mentionProviderRegistry } from "@/lib/composer/mentions";
import type { FileTransferDragOverlayVariant } from "@/lib/files/file-transfer-paths";
import { isMobileApp } from "@/lib/mobile-app";
import { cn } from "@/lib/utils";

/**
 * The phone composer's two sizes: in flow under the content, or a sheet over
 * it. The surface that owns the editor owns this too, so it can drop back to
 * the compact size the moment a message is sent.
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
 * carries it down to that line over the draft's side. An attachment's chips
 * sit at the row's top instead, so over them the zone ends at the card's
 * edge. It is hidden from assistive technology; `ComposerExpandButton` is its
 * accessible twin.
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

/**
 * The draft's column: the attachments above the editor, and the editor. On the
 * focus layout's one row it sits beside Send and carries `draftGrabber`; in
 * the sheet it takes the scroll, so the toolbar stays put.
 */
function ComposerEditorFrame(props: {
  readonly ref: RefCallback<HTMLDivElement>;
  readonly focusRow: boolean;
  readonly expanded: boolean;
  readonly attachmentsStrip: ReactNode;
  readonly editor: ReactNode;
  readonly draftGrabber: ReactNode;
}): ReactNode {
  const { focusRow, expanded, ref } = props;
  return (
    <div
      ref={ref}
      data-composer-editor-frame=""
      data-layout-passive
      className={cn(
        focusRow
          ? "relative min-w-0 flex-1 px-3 [&_[data-composer-editor]]:max-h-10 [&_[data-composer-editor]]:py-2 [&_[data-composer-editor]]:no-scrollbar"
          : "px-4 pt-4",
        expanded &&
          "min-h-0 flex-1 overflow-y-auto overscroll-y-contain [&_[data-composer-editor]]:max-h-none",
      )}
    >
      <div
        data-composer-attachment-rail=""
        className="peer flex min-w-0 items-start gap-2 pb-2 empty:hidden"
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
  /** The phone pull gesture and sheet state; `null` renders the card in flow only. */
  readonly expansion: ComposerExpansion | null;
}

/**
 * Where the open sheet sits. A BROWSER's keyboard (iOS Safari overlays it and
 * leaves `--keyboard-inset` at 0, so the surface still runs under it) lifts
 * the sheet's bottom by the measured cover. The installed app measures the
 * same cover but its shell already subtracts it, so there this stays out of
 * the way. Mounted only while the sheet is open: measuring the cover lays the
 * document out, and a closed composer has no use for it.
 */
function ComposerSheetSlot({
  slotRef,
}: {
  readonly slotRef: RefObject<HTMLDivElement | null>;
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
      className="absolute inset-x-4 top-2 bottom-[calc(max(0px,var(--safe-area-inset-bottom)-var(--keyboard-inset))+1rem)]"
    />
  );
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
  const expanded = expansion?.expanded === true;
  // One row, the editor beside Send. A draft pulled open as a sheet keeps the
  // sheet, which is how a long draft gets its room back. The same elements
  // restyle, so the editor keeps its focus.
  const focusRow = use(ComposerFocusLayoutContext) && !expanded;
  const topJoin = use(ComposerTopJoinContext);
  const { slotRef, sheetRef } = useComposerSheetPin(expanded);
  const pull = useComposerPull(expansion);
  const { ref: frameRef, overflows } = useComposerEditorOverflow(
    expansion !== null,
  );
  return (
    <ComposerFocusSurfaceContext value={composerSurfaceId}>
      <div className="relative">
        <ComposerMenu
          pickerStore={pickerStore}
          replyRow={focusRow ? sheetRef : null}
          menuCopy={mentionProviderRegistry.menuCopy}
          listboxId={null}
        />
        {/* The dim behind the sheet. A sibling rather than the sheet's own
          pseudo-element: a negative-z child paints above its parent's
          background. Same layer as the sheet, earlier in the DOM, so the
          sheet paints over it. */}
        {expanded ? (
          <div
            aria-hidden
            data-composer-sheet-backdrop=""
            className="fixed inset-0 z-40 bg-canvas/60"
          >
            <ComposerSheetSlot slotRef={slotRef} />
          </div>
        ) : null}
        <div
          ref={sheetRef}
          data-composer-shell=""
          data-composer-expanded={expanded ? "" : undefined}
          data-composer-focus-row={focusRow ? "" : undefined}
          {...pull.carry}
          className={cn(
            "group/composer-shell relative rounded-lg bg-foreground/3 ring-1 ring-border ring-inset focus-within:ring-ring/30",
            // Square where the dock stands on the card; the open sheet lifts
            // away from it and keeps every corner.
            !expanded && topJoin === "frame" && "rounded-t-none",
            !expanded && topJoin === "tab" && "rounded-se-none",
            focusRow && "flex items-center",
            // The sheet fills the SURFACE the card sits on, by taking the box
            // of the slot above (`useComposerSheetPin`). The slot is `fixed`, so
            // it does not depend on the positioned wrappers between it and
            // that surface, and both surfaces that mount it are layout roots -
            // the canvas tile host transforms its tile, the landing surface is
            // `contain-layout` - so "fixed" resolves against them, under the
            // app header, rather than against the viewport. The bottom clears
            // the home indicator only while the keyboard is down: with it up,
            // the surface already ends at the keyboard (the shell's
            // safe-height tokens subtract it), and the inset dwarfs the
            // indicator's, so the max is 0. The frame takes the scroll so the
            // toolbar stays put. The top eases to where a released pull sends
            // it, and keeps up with the finger while the pull lasts.
            expanded &&
              "absolute z-40 flex flex-col bg-card shadow-lg transition-[top] duration-200 data-composer-pulling:transition-none",
          )}
        >
          {overlay}
          {expansion === null ? null : (
            <>
              <ComposerGrabber
                pull={pull}
                focusRow={focusRow}
                expanded={expanded}
                overflows={overflows}
              />
              <ComposerExpandButton {...expansion} />
            </>
          )}
          <div
            data-composer-utility-overlay=""
            className={cn(
              "absolute right-3 top-0 z-40 -translate-y-1/2 empty:hidden",
              expanded && "hidden",
            )}
          >
            {utilityRail}
          </div>
          <ComposerEditorFrame
            ref={frameRef}
            focusRow={focusRow}
            expanded={expanded}
            attachmentsStrip={attachmentsStrip}
            editor={editor}
            draftGrabber={
              expansion === null ? null : <ComposerDraftGrabber pull={pull} />
            }
          />
          <ComposerFocusLayoutContext value={focusRow}>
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
   * Lets the phone layout open the composer as a sheet over the surface (a
   * pull on the card's top edge).
   * Honoured only in the phone layout;
   * a desktop window has room for the card to grow in place. `null` for a
   * composer that already sits in an overlay of its own.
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

  const phoneLayout = useIsMobileViewport();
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
          expansion={phoneLayout ? expansion : null}
        />
      </div>
    </ComposerNarrowProvider>
  );
}

export const ComposerShell = memo(ComposerShellImpl);
