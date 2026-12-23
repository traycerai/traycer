import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type TouchEvent as ReactTouchEvent,
} from "react";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { containBox } from "@/components/epic-canvas/renderers/agent-cursor-contain-box";
import type {
  ScreencastClientPoint,
  ScreencastSelectionHandle,
  ScreencastTouchDrag,
  ScreencastTouchGestures,
  ScreencastTouchMenu,
  ScreencastTouchMenuAction,
  ScreencastTouchSelection,
} from "@/lib/browser-view/sessions/screencast-controller";
import type { ScreencastFrameSize } from "@/lib/browser-view/sessions/screencast-input-encoding";
import type { FrameRegion } from "@/lib/browser-view/tiles/frame-region-crop";
import { claimBackForTouchSelection } from "@/lib/browser-view/tiles/touch-selection-back";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { cn } from "@/lib/utils";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { FocusKeepingButton } from "./focus-keeping-button";
import { BrowserTouchMenu } from "./browser-touch-menu";
import {
  TOUCH_ACTION_LABELS,
  type ShownTouchAction,
  type TouchUiPlatform,
} from "./browser-touch-labels";
import {
  androidHandlePlacements,
  boxAt,
  floatPlacement,
  iosHandlePlacements,
  placeAt,
  regionInFrame,
  touchFloatCollisionPadding,
  visibleRegion,
  type AndroidHandlePlacement,
  type FloatPlacement,
  type IosHandlePlacement,
  type LayerSize,
} from "./browser-touch-placement";

/**
 * How long the selection must hold still before its bar shows again: the
 * phone hides the bar while the page scrolls or zooms under it.
 */
const SELECTION_REST_MS = 300;
/** The bar's height: Android's 44px Material pill, or iOS's 52px callout. */
const ANDROID_BAR_HEIGHT_PX = 44;
const IOS_BAR_HEIGHT_PX = 52;
/** Android's teardrops hang this far below the caret; a bar below clears them. */
const TEARDROP_PX = 24;
/** iOS's 14px knob stands this far past the start/end caret (`-top-3`/`-bottom-3`). */
const IOS_KNOB_PX = 12;

function selectionBarPlacement(input: {
  readonly anchor: FrameRegion;
  readonly frameSize: ScreencastFrameSize;
  readonly layer: LayerSize;
  readonly selection: ScreencastTouchSelection | null;
  readonly platform: TouchUiPlatform;
}): FloatPlacement {
  const { anchor, frameSize, layer, selection, platform } = input;
  const android = platform === "android";
  let clearBelow = 0;
  if (selection !== null) {
    clearBelow = android ? TEARDROP_PX : IOS_KNOB_PX;
  }
  return floatPlacement({
    anchor,
    frameSize,
    layer,
    floatHeight: android ? ANDROID_BAR_HEIGHT_PX : IOS_BAR_HEIGHT_PX,
    clearAbove: !android && selection !== null ? IOS_KNOB_PX : 0,
    clearBelow,
    startHandle: android && selection !== null ? selection.start : null,
    platform,
  });
}

/**
 * The selection bar's items, in the platform's order: Cut and Paste only
 * where the page can take text, Cut and Copy only with something selected.
 */
function selectionActions(
  editable: boolean,
  selected: boolean,
): readonly ShownTouchAction[] {
  return [
    ...(editable && selected ? (["cut"] as const) : []),
    ...(selected ? (["copy"] as const) : []),
    ...(editable ? (["paste"] as const) : []),
    "selectAll",
  ];
}

/**
 * A phone's long press drawn over the page: the selection's handles and its
 * bar (Android's floating toolbar, iOS's callout), the link and image menu,
 * and the shadow of a link or image being dragged. Everything sits in the
 * painted frame's own box, so the host's frame coordinates place it. It is a
 * sibling of the tile's overlay button, so a press on it never reaches the
 * page's touch path.
 *
 * Drawn only while the page takes this viewer's input: a control that
 * cannot act is not offered.
 */
export function BrowserTouchLayer(props: {
  readonly gestures: ScreencastTouchGestures;
  readonly frameSize: ScreencastFrameSize | null;
  readonly platform: TouchUiPlatform;
  readonly interactive: boolean;
  /** The focused field's caret, where a field's Paste bar is anchored. */
  readonly fieldCaret: FrameRegion | null;
  readonly onBeginHandle: (
    which: ScreencastSelectionHandle,
    pointerId: number,
    point: ScreencastClientPoint,
  ) => void;
  readonly onMoveHandle: (
    pointerId: number,
    point: ScreencastClientPoint,
  ) => void;
  /** Ends the hold where the finger last moved; a lift gives no sample. */
  readonly onEndHandle: (pointerId: number) => void;
  readonly onAction: (action: ScreencastTouchMenuAction) => void;
  readonly onDismissMenu: () => void;
  /** Clears the selection, on the page too: the phone's Back. */
  readonly onDismissSelection: () => void;
  /** The region of the picture on screen, as an image; never a fetch. */
  readonly cropShownFrame: (region: FrameRegion) => string | null;
}): ReactElement | null {
  const { frameSize, gestures, platform, interactive } = props;
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const size = useLayerSize(root);
  const held = useHeldHandle(props);
  const { hidden, putAway } = useBarVisibility(gestures);
  const isTouchOpen = useLastInputWasTouch();
  const presented = interactive && frameSize !== null;
  useLongPressTick(gestures, interactive);
  useSelectionBackClaim(
    presented && gestures.selection !== null,
    props.onDismissSelection,
  );
  const pressedImage = usePressedImage(gestures.menu);
  if (!presented) return null;
  const { selection, drag } = gestures;
  const pageMenu = pageMenuOf(gestures.menu);
  const bar =
    pageMenu !== null || held.active || hidden
      ? null
      : barOf(gestures, props.fieldCaret);
  return (
    <div
      ref={setRoot}
      className="pointer-events-none absolute inset-0 overflow-hidden [container-type:size] pointer-coarse:touch-chrome"
      data-touch-ui={platform}
    >
      <div className="absolute inset-0 m-auto" style={containBox(frameSize)}>
        {selection === null ? null : (
          <SelectionHandles
            selection={selection}
            frameSize={frameSize}
            layer={size}
            platform={platform}
            held={held}
          />
        )}
        {bar === null || size === null ? null : (
          <SelectionBar
            placement={selectionBarPlacement({
              anchor: visibleRegion(bar.anchor, frameSize),
              frameSize,
              layer: size,
              selection,
              platform,
            })}
            frameSize={frameSize}
            boundary={root}
            platform={platform}
            forSelection={selection !== null}
            actions={bar.actions}
            onAction={(action) => {
              chooseBarAction(action, platform, putAway, props);
            }}
            onEscape={putAway}
          />
        )}
        {drag === null ? null : (
          <DragShadow
            drag={drag}
            frameSize={frameSize}
            cropPicture={() =>
              drag.target === "image" &&
              pressedImage !== null &&
              pressedImage.src === drag.src
                ? props.cropShownFrame(pressedImage.rect)
                : null
            }
          />
        )}
        {pageMenu === null || size === null ? null : (
          <BrowserTouchMenu
            menu={pageMenu}
            frameSize={frameSize}
            layer={size}
            boundary={root}
            platform={platform}
            isTouchOpen={isTouchOpen}
            onAction={props.onAction}
            onDismiss={props.onDismissMenu}
          />
        )}
      </div>
    </div>
  );
}

/**
 * Tracks whether the latest user input was touch so a touch-opened sheet can
 * keep focus on its menu container (hiding the keyboard focus ring on row 0)
 * while keyboard users still land visibly on the first item.
 */
function useLastInputWasTouch(): () => boolean {
  const touchRef = useRef(false);
  useEffect(() => {
    const onTouchStart = (): void => {
      touchRef.current = true;
    };
    const onPointerDown = (event: PointerEvent): void => {
      touchRef.current = event.pointerType === "touch";
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key === "Shift" ||
        event.key === "Control" ||
        event.key === "Alt" ||
        event.key === "Meta"
      ) {
        return;
      }
      touchRef.current = false;
    };
    window.addEventListener("touchstart", onTouchStart, {
      capture: true,
      passive: true,
    });
    window.addEventListener("pointerdown", onPointerDown, {
      capture: true,
      passive: true,
    });
    window.addEventListener("keydown", onKeyDown, {
      capture: true,
      passive: true,
    });
    return () => {
      window.removeEventListener("touchstart", onTouchStart, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);
  return useCallback(() => touchRef.current, []);
}

/** The layer's own size, for placing what floats over the page inside it. */
function useLayerSize(root: HTMLDivElement | null): LayerSize | null {
  const [size, setSize] = useState<LayerSize | null>(null);
  useLayoutEffect(() => {
    if (root === null) return undefined;
    const read = (): void => {
      setSize({ width: root.clientWidth, height: root.clientHeight });
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(root);
    return () => {
      observer.disconnect();
    };
  }, [root]);
  return size;
}

interface HeldHandle {
  readonly active: boolean;
  /** Takes the hold for `pointerId` on `which`; false while another holds it. */
  readonly begin: (
    which: ScreencastSelectionHandle,
    pointerId: number,
    point: ScreencastClientPoint,
  ) => boolean;
  readonly move: (pointerId: number, point: ScreencastClientPoint) => void;
  readonly end: (pointerId: number) => void;
  /** Ends the hold only if `which` owns it; a handle unmounting runs it. */
  readonly releaseFor: (which: ScreencastSelectionHandle) => void;
}

/**
 * One finger holds one handle at a time; any other press on a handle is
 * ignored. The hold ends where that finger last moved: a lift, a cancel or a
 * lost capture brings no sample of its own. A handle that unmounts mid-drag
 * (the selection goes, the page stops taking input, the frame is unknown for
 * a moment, or that endpoint scrolls offscreen) never sees its finger's lift,
 * so it releases the hold only if it owns it (`releaseFor`), leaving an
 * active drag on the opposite handle intact.
 */
function useHeldHandle(callbacks: {
  readonly onBeginHandle: (
    which: ScreencastSelectionHandle,
    pointerId: number,
    point: ScreencastClientPoint,
  ) => void;
  readonly onMoveHandle: (
    pointerId: number,
    point: ScreencastClientPoint,
  ) => void;
  readonly onEndHandle: (pointerId: number) => void;
}): HeldHandle {
  const [active, setActive] = useState(false);
  const holder = useRef<{
    readonly which: ScreencastSelectionHandle;
    readonly pointerId: number;
  } | null>(null);
  const latest = useRef(callbacks);
  useEffect(() => {
    latest.current = callbacks;
  });
  const release = useCallback(() => {
    const current = holder.current;
    if (current === null) return;
    holder.current = null;
    setActive(false);
    latest.current.onEndHandle(current.pointerId);
  }, []);
  const releaseFor = useCallback(
    (which: ScreencastSelectionHandle) => {
      if (holder.current?.which !== which) return;
      release();
    },
    [release],
  );
  return {
    active,
    begin: (which, pointerId, point) => {
      if (holder.current !== null) return false;
      holder.current = { which, pointerId };
      setActive(true);
      callbacks.onBeginHandle(which, pointerId, point);
      return true;
    },
    move: (pointerId, point) => {
      if (holder.current?.pointerId !== pointerId) return;
      callbacks.onMoveHandle(pointerId, point);
    },
    end: (pointerId) => {
      if (holder.current?.pointerId !== pointerId) return;
      release();
    },
    releaseFor,
  };
}

/**
 * The phone's feedback as a long press brings up its menu, selection or a
 * field's Paste: once per press (`gesture`), never for one the host only
 * resent (a rotation, a resize or a keyboard refit), never for a press
 * made before this tile mounted (a remount on a tab switch or pane move, or
 * `gesture` 0), and not for a long press on plain text that selected
 * nothing.
 */
function useLongPressTick(
  gestures: ScreencastTouchGestures,
  interactive: boolean,
): void {
  const haptics = useRunnerHostOrNull()?.haptics ?? null;
  const tickedFor = useRef(gestures.gesture);
  const shown =
    interactive &&
    (gestures.selection !== null ||
      pageMenuOf(gestures.menu) !== null ||
      gestures.menu?.target === "editable");
  const { gesture } = gestures;
  useEffect(() => {
    if (!shown || tickedFor.current === gesture) return;
    tickedFor.current = gesture;
    haptics?.longPress();
  }, [shown, gesture, haptics]);
}

/**
 * A press on the selection bar. The bar is put away after anything but
 * Select all. After Copy the phone's own browser decides what stays: Chrome
 * on Android ends the selection, Safari keeps it and its handles. The host
 * runs this viewer's actions in order, so the copy reads its text before the
 * clear.
 */
function chooseBarAction(
  action: ShownTouchAction,
  platform: TouchUiPlatform,
  putAway: () => void,
  session: {
    readonly onAction: (action: ScreencastTouchMenuAction) => void;
    readonly onDismissSelection: () => void;
  },
): void {
  if (action !== "selectAll") putAway();
  session.onAction(action);
  if (action === "copy" && platform === "android") session.onDismissSelection();
}

/**
 * While a selection is up in the pane in front, the phone's Back dismisses
 * it first. A task or pane behind stays mounted and keeps its selection, but
 * Back belongs to what the person is looking at, as the bar's own
 * presentation does (`usePaneAwareContentGuard`).
 */
function useSelectionBackClaim(
  selected: boolean,
  dismissSelection: () => void,
): void {
  const paneFocused = usePaneFocused();
  const claims = selected && paneFocused;
  useEffect(() => {
    if (!claims) return undefined;
    return claimBackForTouchSelection(dismissSelection);
  }, [claims, dismissSelection]);
}

/**
 * A new selection is at rest. Moving it hides the bar until it settles.
 * A dismissed bar stays away until the selection changes or a new press
 * brings it back. The host can resend identical caret boxes mid-scroll.
 */
function useBarVisibility({ selection, gesture }: ScreencastTouchGestures): {
  readonly hidden: boolean;
  readonly putAway: () => void;
} {
  const [shown, setShown] = useState(selection);
  const [moving, setMoving] = useState(false);
  const [awayFor, setAwayFor] = useState<number | null>(null);
  if (!jsonValuesEqual(selection, shown)) {
    setShown(selection);
    setMoving(selection !== null && shown !== null);
    setAwayFor(null);
  }
  useEffect(() => {
    if (!moving) return undefined;
    const timer = setTimeout(() => {
      setMoving(false);
    }, SELECTION_REST_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [moving, shown]);
  return {
    hidden: moving || awayFor === gesture,
    putAway: () => {
      setAwayFor(gesture);
    },
  };
}

/**
 * The image the last long press opened a menu on. The drag that follows
 * closes that menu in the same update that starts it, so its box is kept
 * here for the drag's picture.
 */
function usePressedImage(menu: ScreencastTouchMenu | null): {
  readonly src: string | null;
  readonly rect: FrameRegion;
} | null {
  const [pressed, setPressed] = useState<{
    readonly src: string | null;
    readonly rect: FrameRegion;
  } | null>(null);
  if (menu?.target === "image" && pressed?.rect !== menu.rect) {
    setPressed({ src: menu.src, rect: menu.rect });
  }
  return pressed;
}

/** A link's or image's menu; text and fields get the selection bar instead. */
function pageMenuOf(
  menu: ScreencastTouchMenu | null,
): (ScreencastTouchMenu & { readonly target: "link" | "image" }) | null {
  if (menu === null) return null;
  const { target } = menu;
  return target === "link" || target === "image" ? { ...menu, target } : null;
}

/**
 * The selection bar's anchor and items, or none. A selection anchors it; a
 * long press in a field with nothing selected anchors its Paste at the caret
 * (or the field, before its caret is known). Plain text with nothing
 * selected gets no bar.
 */
function barOf(
  gestures: ScreencastTouchGestures,
  fieldCaret: FrameRegion | null,
): {
  readonly anchor: FrameRegion;
  readonly actions: readonly ShownTouchAction[];
} | null {
  const { menu, selection } = gestures;
  if (selection !== null) {
    return {
      anchor: selectionBounds(selection),
      actions: selectionActions(selection.editable, true),
    };
  }
  if (menu?.target !== "editable") return null;
  return {
    anchor: fieldCaret ?? menu.rect,
    actions: selectionActions(true, false),
  };
}

/** The box around both ends of a selection, where its bar is anchored. */
function selectionBounds(selection: ScreencastTouchSelection): FrameRegion {
  const left = Math.min(selection.start.x, selection.end.x);
  const top = Math.min(selection.start.y, selection.end.y);
  const right = Math.max(
    selection.start.x + selection.start.width,
    selection.end.x + selection.end.width,
  );
  const bottom = Math.max(
    selection.start.y + selection.start.height,
    selection.end.y + selection.end.height,
  );
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** A compat mouse-down from a tap must not move focus out of a field. */
function keepFocus(event: ReactMouseEvent): void {
  event.preventDefault();
}

/**
 * Renders the selection's visible handles, omitting any endpoint scrolled
 * completely offscreen and partitioning overlapping handle hit boxes.
 */
function SelectionHandles(props: {
  readonly selection: ScreencastTouchSelection;
  readonly frameSize: ScreencastFrameSize;
  readonly layer: LayerSize | null;
  readonly platform: TouchUiPlatform;
  readonly held: HeldHandle;
}): ReactElement {
  const { selection, frameSize, layer, platform, held } = props;
  const startRect = regionInFrame(selection.start, frameSize)
    ? selection.start
    : null;
  const endRect = regionInFrame(selection.end, frameSize)
    ? selection.end
    : null;
  const placed =
    platform === "android"
      ? androidHandlePlacements({
          start: startRect,
          end: endRect,
          frameSize,
          layer,
        })
      : null;
  const iosPlaced =
    platform === "ios"
      ? iosHandlePlacements({
          start: startRect,
          end: endRect,
          frameSize,
          layer,
        })
      : null;
  return (
    <>
      {startRect === null ? null : (
        <SelectionHandle
          which="start"
          rect={startRect}
          frameSize={frameSize}
          androidPlaced={placed?.start ?? null}
          iosPlaced={iosPlaced?.start ?? null}
          platform={platform}
          held={held}
        />
      )}
      {endRect === null ? null : (
        <SelectionHandle
          which="end"
          rect={endRect}
          frameSize={frameSize}
          androidPlaced={placed?.end ?? null}
          iosPlaced={iosPlaced?.end ?? null}
          platform={platform}
          held={held}
        />
      )}
    </>
  );
}

/**
 * One end's handle. Android draws a teardrop hanging from the caret's foot,
 * pointing into the selection; iOS a lollipop along the caret, its knob above
 * the start and below the end, with a finger's reach on the knob's side
 * however small the page draws the caret. Neither takes focus from a field:
 * the keyboard stays up.
 */
function SelectionHandle(props: {
  readonly which: ScreencastSelectionHandle;
  readonly rect: FrameRegion;
  readonly frameSize: ScreencastFrameSize;
  readonly androidPlaced: AndroidHandlePlacement | null;
  readonly iosPlaced: IosHandlePlacement | null;
  readonly platform: TouchUiPlatform;
  readonly held: HeldHandle;
}): ReactElement {
  const { rect, frameSize, androidPlaced, iosPlaced, which, held } = props;
  const { releaseFor } = held;
  const start = which === "start";
  useEffect(
    () => () => {
      releaseFor(which);
    },
    [releaseFor, which],
  );
  const point = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): ScreencastClientPoint => ({
    clientX: event.clientX,
    clientY: event.clientY,
  });
  // iOS can take a held touch for its own text selection and send the handle
  // no more pointer events, not even a cancel. The handle's `touchend` still
  // comes, late: just before the next finger's press. After an ordinary lift
  // the hold is already over and this does nothing.
  const releaseOnLastLift = (event: ReactTouchEvent<HTMLDivElement>): void => {
    if (event.targetTouches.length === 0) releaseFor(which);
  };
  const handlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (!held.begin(which, event.pointerId, point(event))) return;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // The pointer is not active, so no lift or cancel will follow.
        held.releaseFor(which);
      }
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      held.move(event.pointerId, point(event));
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => {
      held.end(event.pointerId);
    },
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => {
      held.end(event.pointerId);
    },
    onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) => {
      held.end(event.pointerId);
    },
    onTouchEnd: releaseOnLastLift,
    onTouchCancel: releaseOnLastLift,
    onMouseDown: keepFocus,
  };
  if (props.platform === "ios") {
    if (iosPlaced !== null) {
      return (
        <div
          aria-hidden
          data-selection-handle={which}
          data-text-entry-popup=""
          className="pointer-events-auto absolute touch-none"
          style={{
            left: iosPlaced.box.left,
            top: iosPlaced.box.top,
            width: iosPlaced.box.width,
            height: iosPlaced.box.height,
            clipPath: iosPlaced.clipPath ?? undefined,
          }}
          {...handlers}
        >
          <div
            className="pointer-events-none absolute w-0.5 -translate-x-1/2 rounded-full bg-info"
            style={{
              left: iosPlaced.stem.left,
              top: iosPlaced.stem.top,
              height: iosPlaced.stem.height,
            }}
          >
            <div
              className={cn(
                "absolute left-1/2 size-3.5 -translate-x-1/2 rounded-full bg-info shadow-xs",
                start ? "-top-3" : "-bottom-3",
              )}
            />
          </div>
        </div>
      );
    }
    return (
      <div
        aria-hidden
        data-selection-handle={which}
        data-text-entry-popup=""
        className={cn(
          "pointer-events-auto absolute box-content flex w-11 -translate-x-1/2 touch-none justify-center",
          start ? "-mt-11 pt-11" : "-mb-11 pb-11",
        )}
        style={{
          ...placeAt(frameSize, rect.x + rect.width / 2, rect.y),
          height: `${String((100 * rect.height) / frameSize.height)}%`,
        }}
        {...handlers}
      >
        <div className="relative h-full w-0.5 rounded-full bg-info">
          <div
            className={cn(
              "absolute left-1/2 size-3.5 -translate-x-1/2 rounded-full bg-info shadow-xs",
              start ? "-top-3" : "-bottom-3",
            )}
          />
        </div>
      </div>
    );
  }
  if (androidPlaced !== null) {
    return (
      <div
        aria-hidden
        data-selection-handle={which}
        data-text-entry-popup=""
        className="pointer-events-auto absolute touch-none"
        style={{
          left: androidPlaced.box.left,
          top: androidPlaced.box.top,
          width: androidPlaced.box.width,
          height: androidPlaced.box.height,
        }}
        {...handlers}
      >
        <div
          className={cn(
            "pointer-events-none absolute size-5 rounded-full bg-info shadow-xs",
            androidPlaced.pointSide === "right"
              ? "rounded-tr-none"
              : "rounded-tl-none",
          )}
          style={{
            left: androidPlaced.drop.left,
            top: androidPlaced.drop.top,
          }}
        />
      </div>
    );
  }
  return (
    <div
      aria-hidden
      data-selection-handle={which}
      data-text-entry-popup=""
      className={cn(
        "pointer-events-auto absolute flex size-11 touch-none",
        start ? "-translate-x-full justify-end" : "justify-start",
      )}
      style={placeAt(
        frameSize,
        start ? rect.x : rect.x + rect.width,
        rect.y + rect.height,
      )}
      {...handlers}
    >
      <div
        className={cn(
          "size-5 rounded-full bg-info shadow-xs",
          start ? "rounded-tr-none" : "rounded-tl-none",
        )}
      />
    </div>
  );
}

/**
 * Android's floating toolbar or iOS's callout: above what it acts on, below
 * it when there is no room above, and over it when neither has room, always
 * within the tile. A press keeps the page's focus and the keyboard, as the
 * phone's own bar does.
 */
function SelectionBar(props: {
  readonly placement: FloatPlacement;
  readonly frameSize: ScreencastFrameSize;
  readonly boundary: HTMLDivElement | null;
  readonly platform: TouchUiPlatform;
  /** True when anchored to a selection (Back clears the selection, not just the bar). */
  readonly forSelection: boolean;
  readonly actions: readonly ShownTouchAction[];
  readonly onAction: (action: ShownTouchAction) => void;
  readonly onEscape: () => void;
}): ReactElement {
  const { placement } = props;
  const safeAreaInsets = useSafeAreaCollisionPadding();
  const ios = props.platform === "ios";
  return (
    <Popover open>
      <PopoverAnchor asChild>
        <div
          aria-hidden
          data-touch-bar-anchor=""
          className={cn(
            "pointer-events-none absolute",
            placement.clearAbove > 0 || placement.clearBelow > 0
              ? "box-content"
              : null,
          )}
          style={{
            ...boxAt(props.frameSize, placement.anchor),
            marginTop:
              placement.clearAbove > 0 ? -placement.clearAbove : undefined,
            paddingTop:
              placement.clearAbove > 0 ? placement.clearAbove : undefined,
            paddingBottom:
              placement.clearBelow > 0 ? placement.clearBelow : undefined,
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        role="toolbar"
        aria-label="Text selection"
        data-text-entry-popup=""
        data-touch-selection-bar={props.forSelection ? "" : undefined}
        layout={ios ? "strip" : "pill"}
        appearance={ios ? "callout" : "popover"}
        side={placement.side}
        sideOffset={placement.sideOffset}
        sticky="always"
        collisionBoundary={props.boundary}
        collisionPadding={touchFloatCollisionPadding(safeAreaInsets)}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
        }}
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
        onEscapeKeyDown={props.onEscape}
        onMouseDown={keepFocus}
      >
        {props.actions.map((action, index) => (
          <Fragment key={action}>
            {index > 0 && ios ? (
              <span
                aria-hidden
                className="h-5 w-px shrink-0 self-center bg-border"
              />
            ) : null}
            <FocusKeepingButton
              ref={undefined}
              variant="ghost"
              size={ios ? "touch-callout" : "touch-pill"}
              onClick={() => {
                props.onAction(action);
              }}
            >
              {TOUCH_ACTION_LABELS[props.platform][action]}
            </FocusKeepingButton>
          </Fragment>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A link's chip, or the dragged image as the person saw it: cut from the
 * picture on screen when the drag starts, never fetched. An image with no
 * picture to cut shows a chip like a link.
 */
function DragShadow(props: {
  readonly drag: ScreencastTouchDrag;
  readonly frameSize: ScreencastFrameSize;
  readonly cropPicture: () => string | null;
}): ReactElement {
  const { drag } = props;
  const [picture] = useState(props.cropPicture);
  return (
    <div
      data-drag-shadow={drag.target}
      className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
      style={placeAt(props.frameSize, drag.x, drag.y)}
    >
      {picture === null ? (
        <div className="max-w-1/2 truncate rounded-full border border-border bg-popover px-3 py-1 text-ui-sm text-popover-foreground shadow-lg">
          {drag.label ?? drag.src ?? ""}
        </div>
      ) : (
        <img
          src={picture}
          alt=""
          draggable={false}
          className="max-h-24 max-w-24 rounded-md opacity-80 shadow-lg"
        />
      )}
    </div>
  );
}
