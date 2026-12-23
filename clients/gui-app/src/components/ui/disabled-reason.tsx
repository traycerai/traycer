import {
  useCallback,
  useState,
  type CSSProperties,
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
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useSurfaceOverlayContainerEl } from "@/providers/surface-overlay-container-context";

/**
 * Why a button is off, said without taking it from the keyboard: a `disabled`
 * button takes no pointer and no focus, so it cannot show a reason. A control
 * given a `disabledReason` is `aria-disabled` instead: still focusable, inert,
 * with the reason beside it on hover and focus.
 */
export function DisabledReasonTooltip(props: {
  readonly reason: string;
  readonly onShownChange: (shown: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <TooltipWrapper
      label={props.reason}
      side="top"
      sideOffset={undefined}
      align={undefined}
      onOpenChange={props.onShownChange}
    >
      {props.children}
    </TooltipWrapper>
  );
}

/**
 * Why a menu item is off, beside the item while it is the highlighted one: a
 * menu focuses the item under the pointer as it does the one the keys are on.
 * Not a tooltip, which would take the Escape meant for the menu.
 */
export function DisabledItemReason(props: {
  readonly reason: string;
  readonly children: ReactElement;
}) {
  const [shown, setShown] = useState(false);
  const container = useSurfaceOverlayContainerEl();
  const {
    refs: anchors,
    x,
    y,
  } = useFloating({
    open: shown,
    placement: "right",
    strategy: "fixed",
    middleware: [offset(8), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });
  // Bound here, not destructured: the setters are methods of the refs bag.
  const setReference = useCallback(
    (node: HTMLElement | null) => anchors.setReference(node),
    [anchors],
  );
  const setFloating = useCallback(
    (node: HTMLElement | null) => anchors.setFloating(node),
    [anchors],
  );
  return (
    <>
      <Slot.Root
        ref={setReference}
        onFocus={() => setShown(true)}
        onBlur={() => setShown(false)}
      >
        {props.children}
      </Slot.Root>
      {shown ? (
        <FloatingPortal root={container ?? undefined}>
          <span
            ref={setFloating}
            role="tooltip"
            style={
              { "--hint-x": `${x}px`, "--hint-y": `${y}px` } as CSSProperties
            }
            className="pointer-events-none fixed top-(--hint-y) left-(--hint-x) z-50 w-fit max-w-xs rounded-md bg-foreground px-3 py-1.5 text-ui-xs text-background [overflow-wrap:anywhere]"
          >
            {props.reason}
          </span>
        </FloatingPortal>
      ) : null}
    </>
  );
}

/**
 * The same reason inside the control, for its `aria-describedby` while the
 * tooltip is shut: Radix describes the control with the tooltip only while it
 * is open, and naming both then would read the reason out twice. `aria-hidden` keeps it out of the
 * control's accessible NAME; a node `aria-describedby` points at is still read
 * as the description while hidden.
 */
export function DisabledReasonText(props: {
  readonly id: string;
  readonly reason: string;
}) {
  return (
    <span id={props.id} className="sr-only" aria-hidden="true">
      {props.reason}
    </span>
  );
}
