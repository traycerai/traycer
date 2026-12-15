import {
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { cn } from "@/lib/utils";
import { wheelDeltaToPixels } from "@/lib/wheel-delta-to-pixels";
import { BrowserViewportHandles } from "./browser-viewport-handles";
import { Button } from "@/components/ui/button";
import { OverGuestPage } from "./over-guest-page";
import { useVirtualKeyboardInset } from "@/hooks/ui/use-virtual-keyboard-inset";
import {
  readNativeKeyboardHeight,
  subscribeNativeKeyboardState,
} from "@/lib/native-keyboard";
import type {
  BrowserViewportOrigin,
  BrowserViewportPresentation,
} from "./use-browser-viewport";

interface PageRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A vertical extent in client pixels. */
interface Span {
  readonly top: number;
  readonly height: number;
}

/** Shared geometry keeps native guests and streamed previews in the same frame. */
export function BrowserViewportFrame({
  viewport,
  surfaceRef,
  children,
  focusRect,
  caretRect,
  keyboardInputRef,
  onPinchStart,
  registrationId,
}: {
  readonly viewport: BrowserViewportPresentation;
  readonly surfaceRef: RefObject<HTMLDivElement | null> | null;
  readonly children: ReactNode;
  readonly keyboardInputRef?: RefObject<HTMLElement | null>;
  readonly onPinchStart?: (pointerId: number, clientTimeMs: number) => void;
  readonly focusRect?: PageRect | null;
  /** The focused field's caret line, in the same page coordinates. */
  readonly caretRect?: PageRect | null;
  readonly registrationId?: string | null;
}) {
  const { areaRef, scrollRef, controller, paintedSize } = viewport;
  const { expanded, origin, width, height } = viewportFrameGeometry(viewport);
  const previousOrigin = useRef<BrowserViewportOrigin | null>(null);
  const takingPressRef = useRef<{
    readonly id: number;
    readonly x: number;
    readonly y: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{
    readonly distance: number;
    readonly scale: number;
  } | null>(null);
  const pinchedRef = useRef(false);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const lastTap = useRef<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (scroll === null) return;
    const hadOrigin = previousOrigin.current !== null;
    previousOrigin.current = origin;
    if (origin === null) {
      if (hadOrigin) {
        scroll.scrollLeft = 0;
        scroll.scrollTop = 0;
      }
      return;
    }
    scroll.scrollLeft =
      origin.scrollLeft + Math.max(0, width * origin.anchor - origin.x);
    scroll.scrollTop = origin.scrollTop;
  }, [scrollRef, origin, width, height]);
  const { keyboardPanInset, panToInput } = useKeyboardPan({
    viewport,
    focusRect,
    caretRect,
    keyboardInputRef,
    frameRef,
    lastTap,
    width,
    height,
  });
  return (
    <div
      ref={areaRef}
      onFocus={(event) => {
        // The keyboard can already be visible when the host confirms the tap.
        if (event.target === keyboardInputRef?.current) panToInput();
      }}
      onBlurCapture={(event) => {
        const input = keyboardInputRef?.current;
        const tap = lastTap.current;
        if (!input || event.target !== input || tap === null) return;
        if (event.relatedTarget !== null) {
          lastTap.current = null;
          return;
        }
        // Committing a composition can synchronously blur and refocus this
        // same input during a tap. Keep its point through that handoff.
        queueMicrotask(() => {
          if (
            lastTap.current === tap &&
            input.ownerDocument.activeElement !== input
          )
            lastTap.current = null;
        });
      }}
      onPointerDownCapture={(event) => {
        if (!viewport.nativeShape || event.pointerType !== "touch") return;
        // A new primary can arrive after capture was lost outside this frame.
        if (event.isPrimary) {
          fingers.current.clear();
          pinch.current = null;
          pinchedRef.current = false;
        }
        const frame = frameRef.current;
        const applied = controller?.state.applied;
        if (
          fingers.current.size === 0 &&
          frame !== null &&
          applied !== null &&
          applied !== undefined
        ) {
          const box = frame.getBoundingClientRect();
          if (box.width > 0 && box.height > 0)
            lastTap.current = {
              x: ((event.clientX - box.left) / box.width) * applied.width,
              y: ((event.clientY - box.top) / box.height) * applied.height,
            };
        }
        fingers.current.set(event.pointerId, {
          x: event.clientX,
          y: event.clientY,
        });
        if (fingers.current.size < 2 || controller === null) return;
        event.preventDefault();
        event.stopPropagation();
        if (fingers.current.size !== 2) return;
        const [[firstId, first], [, second]] = fingers.current;
        onPinchStart?.(firstId, event.timeStamp);
        // The page releases the first contact on cancellation. Keep the pinch
        // local even if either finger now drifts outside the painted picture.
        try {
          event.currentTarget.setPointerCapture(firstId);
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // A contact may already have ended outside the tile.
        }
        pinchedRef.current = true;
        takingPressRef.current = null;
        pinch.current = {
          distance: Math.hypot(first.x - second.x, first.y - second.y),
          scale: controller.previewScale,
        };
      }}
      onPointerMoveCapture={(event) => {
        if (!fingers.current.has(event.pointerId)) return;
        fingers.current.set(event.pointerId, {
          x: event.clientX,
          y: event.clientY,
        });
        const gesture = pinch.current;
        const points = [...fingers.current.values()];
        const [first, second] = points;
        if (
          gesture === null ||
          controller === null ||
          points.length < 2 ||
          gesture.distance === 0
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        const distance = Math.hypot(first.x - second.x, first.y - second.y);
        controller.setPreviewScale(
          Math.max(
            0.25,
            Math.min(4, (gesture.scale * distance) / gesture.distance),
          ),
        );
      }}
      onPointerUpCapture={(event) => {
        fingers.current.delete(event.pointerId);
        if (fingers.current.size < 2) pinch.current = null;
        if (fingers.current.size === 0) pinchedRef.current = false;
      }}
      onPointerCancelCapture={(event) => {
        fingers.current.delete(event.pointerId);
        if (fingers.current.size < 2) pinch.current = null;
        if (fingers.current.size === 0) pinchedRef.current = false;
      }}
      className={cn(
        "relative min-h-0 flex-1 overflow-hidden",
        expanded && "bg-foreground/8",
      )}
    >
      <div ref={scrollRef} className="relative h-full w-full overflow-auto">
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{ anchorName: "var(--browser-clip-size-anchor)" }}
        />
        <div
          className={cn(
            "flex",
            origin === null ? "justify-center" : "justify-start",
            expanded && "min-h-full w-max min-w-full items-start p-6",
            !expanded && viewport.nativeShape && "h-full w-max min-w-full",
            !expanded && !viewport.nativeShape && "h-full w-full",
          )}
        >
          <div
            ref={(element) => {
              frameRef.current = element;
              if (surfaceRef !== null) surfaceRef.current = element;
            }}
            className={cn(
              "relative min-h-0 shrink-0 bg-background",
              paintedSize === null && "h-full w-full",
              expanded && "ring-1 ring-border",
            )}
            style={frameStyle(paintedSize, origin)}
          >
            <BrowserViewportHandles
              controller={controller}
              scrollRef={scrollRef}
            />
            {children}
            <ViewportGate
              viewport={viewport}
              registrationId={registrationId ?? null}
              scrollRef={scrollRef}
              takingPressRef={takingPressRef}
              pinchedRef={pinchedRef}
            />
          </div>
        </div>
        <div aria-hidden="true" style={{ height: keyboardPanInset }} />
      </div>
    </div>
  );
}

interface TakingPress {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  lastX: number;
  lastY: number;
  moved: boolean;
}

function ViewportGate({
  viewport,
  registrationId,
  scrollRef,
  takingPressRef,
  pinchedRef,
}: {
  readonly viewport: BrowserViewportPresentation;
  readonly registrationId: string | null;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly takingPressRef: RefObject<TakingPress | null>;
  readonly pinchedRef: RefObject<boolean>;
}): ReactNode {
  // Inline gates scroll natively. Only the desktop guest portal sits outside
  // the scroller and needs to redirect wheel input to the preview.
  const bindGuestWheel = useCallback(
    (gate: HTMLDivElement | null) => {
      if (gate === null || registrationId === null) return;
      const pan = (event: WheelEvent): void => {
        const scroll = scrollRef.current;
        if (scroll === null || scroll.contains(gate)) return;
        event.preventDefault();
        scroll.scrollLeft += wheelDeltaToPixels(
          event.deltaX,
          event.deltaMode,
          scroll.clientWidth,
          16,
        );
        scroll.scrollTop += wheelDeltaToPixels(
          event.deltaY,
          event.deltaMode,
          scroll.clientHeight,
          16,
        );
      };
      gate.addEventListener("wheel", pan, { passive: false });
      return () => gate.removeEventListener("wheel", pan);
    },
    [registrationId, scrollRef],
  );
  return (
    <ViewportGateLayer registrationId={registrationId}>
      {viewport.takeoverRequired || viewport.claimRequired ? (
        <div
          ref={viewport.takeoverRequired ? bindGuestWheel : undefined}
          className={cn(
            "absolute inset-0 z-30 flex items-center justify-center",
            viewport.claimRequired
              ? "pointer-events-none opacity-0 focus-within:opacity-100"
              : "pointer-events-auto",
          )}
        >
          <Button type="button" onClick={viewport.takeOver}>
            Take over
          </Button>
        </div>
      ) : null}
      {viewport.claimRequired ? (
        <div
          ref={bindGuestWheel}
          aria-hidden="true"
          className="pointer-events-auto absolute inset-0 z-30 touch-none"
          onPointerDown={(event) => {
            if (event.button !== 0 || pinchedRef.current) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            takingPressRef.current = {
              id: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              lastX: event.clientX,
              lastY: event.clientY,
              moved: false,
            };
          }}
          onPointerMove={(event) => {
            const press = takingPressRef.current;
            const scroll = scrollRef.current;
            if (
              press === null ||
              press.id !== event.pointerId ||
              scroll === null
            )
              return;
            press.moved =
              press.moved ||
              Math.abs(event.clientX - press.x) > 4 ||
              Math.abs(event.clientY - press.y) > 4;
            if (press.moved) {
              scroll.scrollLeft -= event.clientX - press.lastX;
              scroll.scrollTop -= event.clientY - press.lastY;
            }
            press.lastX = event.clientX;
            press.lastY = event.clientY;
          }}
          onPointerUp={(event) => {
            const press = takingPressRef.current;
            takingPressRef.current = null;
            if (
              press?.id === event.pointerId &&
              event.button === 0 &&
              !press.moved &&
              Math.abs(event.clientX - press.x) <= 4 &&
              Math.abs(event.clientY - press.y) <= 4
            )
              viewport.takeOver();
          }}
          onPointerCancel={() => {
            takingPressRef.current = null;
          }}
        />
      ) : null}
    </ViewportGateLayer>
  );
}

function viewportFrameGeometry(viewport: BrowserViewportPresentation): {
  readonly expanded: boolean;
  readonly origin: BrowserViewportOrigin | null;
  readonly width: number;
  readonly height: number;
} {
  return {
    expanded: viewport.controller?.expanded === true,
    origin: viewport.controller?.previewOrigin ?? null,
    width: viewport.paintedSize?.width ?? 0,
    height: viewport.paintedSize?.height ?? 0,
  };
}

function useKeyboardPan({
  viewport,
  focusRect,
  caretRect,
  keyboardInputRef,
  frameRef,
  lastTap,
  width,
  height,
}: {
  readonly viewport: BrowserViewportPresentation;
  readonly keyboardInputRef: RefObject<HTMLElement | null> | undefined;
  readonly focusRect: PageRect | null | undefined;
  readonly caretRect: PageRect | null | undefined;
  readonly frameRef: RefObject<HTMLDivElement | null>;
  readonly lastTap: RefObject<{ x: number; y: number } | null>;
  readonly width: number;
  readonly height: number;
}): { readonly keyboardPanInset: number; readonly panToInput: () => void } {
  const { scrollRef } = viewport;
  const nativeKeyboardHeight = useSyncExternalStore(
    subscribeNativeKeyboardState,
    readNativeKeyboardHeight,
    () => 0,
  );
  const browserKeyboardInset = useVirtualKeyboardInset();
  const applied = viewport.controller?.state.applied;
  const panToInput = useCallback(() => {
    const scroll = scrollRef.current;
    const frame = frameRef.current;
    if (
      !viewport.nativeShape ||
      scroll === null ||
      frame === null ||
      applied === null ||
      applied === undefined
    )
      return;
    if (nativeKeyboardHeight === 0 && browserKeyboardInset === 0) return;
    // The inset is shared by all editors. A remote field can stay focused
    // even when a different local editor owns the keyboard.
    if (
      keyboardInputRef &&
      (keyboardInputRef.current === null ||
        keyboardInputRef.current !== frame.ownerDocument.activeElement)
    )
      return;
    const frameBox = frame.getBoundingClientRect();
    const scale = frameBox.height / applied.height;
    const span = (y: number, extent: number): Span => ({
      top: frameBox.top + y * scale,
      height: extent * scale,
    });
    const field = focusRect ?? null;
    const typing = typingLine(field, caretRect ?? null, lastTap.current);
    panFieldIntoView(
      scroll,
      field === null ? null : span(field.y, field.height),
      typing === null ? null : span(typing.y, typing.height),
    );
  }, [
    applied,
    browserKeyboardInset,
    caretRect,
    focusRect,
    frameRef,
    keyboardInputRef,
    lastTap,
    nativeKeyboardHeight,
    scrollRef,
    viewport.nativeShape,
  ]);
  useLayoutEffect(panToInput, [panToInput, width, height]);
  return {
    keyboardPanInset: viewport.nativeShape ? browserKeyboardInset : 0,
    panToInput,
  };
}

/**
 * Where the person types, in page coordinates: the caret's line, else the tap
 * that placed the caret when it landed in the field. Neither known: `null`,
 * and a field too tall to show whole stays where the page put it.
 */
function typingLine(
  field: PageRect | null,
  caret: PageRect | null,
  tap: { readonly x: number; readonly y: number } | null,
): { readonly y: number; readonly height: number } | null {
  if (caret !== null) return caret;
  if (
    tap !== null &&
    (field === null ||
      (tap.x >= field.x &&
        tap.x <= field.x + field.width &&
        tap.y >= field.y &&
        tap.y <= field.y + field.height))
  )
    return { y: tap.y, height: 0 };
  return null;
}

/**
 * Shows the whole field when it fits above the keyboard, and otherwise the
 * line being typed on. Whatever is already in view stays where it is.
 */
function panFieldIntoView(
  scroll: HTMLDivElement,
  field: Span | null,
  caret: Span | null,
): void {
  const box = scroll.getBoundingClientRect();
  const visual = window.visualViewport ?? null;
  const top = Math.max(box.top, visual?.offsetTop ?? 0);
  const bottom =
    visual === null
      ? box.bottom
      : Math.min(box.bottom, visual.offsetTop + visual.height);
  if (bottom <= top) return;
  const target = field !== null && field.height <= bottom - top ? field : caret;
  if (target === null) return;
  const targetBottom = target.top + target.height;
  if (target.top >= top && targetBottom <= bottom) return;
  const margin = Math.min(16, Math.max(0, bottom - top - target.height));
  scroll.scrollTop +=
    target.top < top
      ? target.top - top - margin
      : targetBottom - bottom + margin;
}

function ViewportGateLayer(props: {
  readonly registrationId: string | null;
  readonly children: ReactNode;
}): ReactNode {
  return props.registrationId === null ? (
    props.children
  ) : (
    <OverGuestPage registrationId={props.registrationId}>
      {props.children}
    </OverGuestPage>
  );
}

export function BrowserReleaseButton(props: {
  readonly shown: boolean;
  readonly disabled?: boolean;
  readonly onRelease: () => void;
}): ReactNode {
  if (!props.shown) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      disabled={props.disabled}
      onClick={props.onRelease}
    >
      Release
    </Button>
  );
}

function frameStyle(
  size: BrowserViewportPresentation["paintedSize"],
  origin: BrowserViewportOrigin | null,
): CSSProperties | undefined {
  if (size === null) return undefined;
  if (origin === null) return size;
  const left = origin.x - size.width * origin.anchor;
  // These are visible margins on the real frame. They preserve the anchored
  // edge when shrinking would otherwise clamp the scroll offset and move it.
  return {
    ...size,
    marginLeft: Math.max(0, left),
    marginRight: Math.max(
      0,
      origin.scrollLeft + origin.availableWidth - left - size.width,
    ),
    marginBottom: Math.max(
      0,
      origin.scrollTop + origin.availableHeight - size.height,
    ),
  };
}
