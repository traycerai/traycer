import {
  createContext,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  FloatingPortal,
  autoUpdate,
  flip,
  offset,
  shift,
  useFloating,
} from "@floating-ui/react";
import { Slot } from "radix-ui";
import { LabelledOnHoverContext } from "@/components/ui/labelled-on-hover-context";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import { useSurfaceOverlayContainerEl } from "@/providers/surface-overlay-container-context";

/**
 * True where an icon button's name shows as a `QuietHint` rather than a
 * tooltip: in a list that mounts no overlay per row, and beside a picker whose
 * Escape a tooltip would take.
 */
export const QuietHintsContext = createContext(false);

/** The app's tooltip delay (`ui/tooltip.tsx`). */
const HOVER_DELAY_MS = 500;
const VIEWPORT_GAP_PX = 8;

/**
 * A label beside a control, for the pointer and the keyboard. It is no Radix
 * layer, so it never takes the Escape meant for the menu or picker around it;
 * it mounts nothing until it shows; and the control stays the same node, with
 * its focus, as `text` comes and goes.
 */
export function QuietHint(props: {
  readonly text: string | null;
  readonly side: "right" | "top" | "bottom";
  /**
   * What shows it. A menu focuses the item the pointer is on, so there any
   * `focus` does; elsewhere a resting pointer does, and a focus that shows.
   */
  readonly shownOn: "focus" | "hover";
  readonly children: ReactElement;
}): ReactNode {
  const { text, side, shownOn, children, ...forwarded } = props;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const waiting = useRef<number | null>(null);
  const stopWaiting = (): void => {
    if (waiting.current !== null) window.clearTimeout(waiting.current);
    waiting.current = null;
  };
  const hide = (): void => {
    stopWaiting();
    setAnchor(null);
  };
  useEffect(
    () => () => {
      if (waiting.current !== null) window.clearTimeout(waiting.current);
    },
    [],
  );
  const hovers =
    shownOn === "focus"
      ? undefined
      : {
          onPointerMove: (event: PointerEvent<HTMLElement>) => {
            if (event.pointerType === "touch") return;
            if (waiting.current !== null || anchor !== null) return;
            const control = event.currentTarget;
            waiting.current = window.setTimeout(() => {
              waiting.current = null;
              setAnchor(control);
            }, HOVER_DELAY_MS);
          },
          onPointerLeave: hide,
          onPointerDown: hide,
        };
  return (
    <LabelledOnHoverContext value>
      {/* Two slots: what a trigger around this control gives it, then this
          hint's own handlers, each composed with the control's. */}
      <Slot.Root {...forwarded}>
        <Slot.Root
          onFocus={(event: FocusEvent<HTMLElement>) => {
            const control = event.currentTarget;
            if (shownOn === "focus" || control.matches(":focus-visible"))
              setAnchor(control);
          }}
          onBlur={hide}
          {...hovers}
        >
          {children}
        </Slot.Root>
      </Slot.Root>
      {anchor === null || text === null ? null : (
        <HintLabel anchor={anchor} side={side} text={text} />
      )}
    </LabelledOnHoverContext>
  );
}

function HintLabel(props: {
  readonly anchor: HTMLElement;
  readonly side: "right" | "top" | "bottom";
  readonly text: string;
}): ReactNode {
  const container = useSurfaceOverlayContainerEl();
  const insets = useSafeAreaCollisionPadding();
  const padding = {
    top: insets.top + VIEWPORT_GAP_PX,
    right: insets.right + VIEWPORT_GAP_PX,
    bottom: insets.bottom + VIEWPORT_GAP_PX,
    left: insets.left + VIEWPORT_GAP_PX,
  };
  const { refs, x, y } = useFloating({
    placement: props.side,
    strategy: "fixed",
    elements: { reference: props.anchor },
    middleware: [
      offset(VIEWPORT_GAP_PX),
      // Above or below where neither side has the room, as on a phone.
      flip({ padding, fallbackAxisSideDirection: "end" }),
      shift({ padding }),
    ],
    whileElementsMounted: autoUpdate,
  });
  // Bound here, not read in the markup: the setters are methods of the bag.
  const setFloating = useCallback(
    (node: HTMLElement | null) => refs.setFloating(node),
    [refs],
  );
  return (
    <FloatingPortal root={container ?? undefined}>
      <span
        ref={setFloating}
        role="tooltip"
        style={{ "--hint-x": `${x}px`, "--hint-y": `${y}px` } as CSSProperties}
        className="pointer-events-none fixed top-(--hint-y) left-(--hint-x) z-50 w-fit max-w-[min(20rem,calc(var(--safe-area-width)-1rem))] rounded-md bg-foreground px-3 py-1.5 text-ui-xs text-background [overflow-wrap:anywhere] pointer-coarse:hidden"
      >
        {props.text}
      </span>
    </FloatingPortal>
  );
}
