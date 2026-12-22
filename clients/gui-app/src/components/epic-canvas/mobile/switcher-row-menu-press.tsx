import {
  useRef,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
  type TouchEvent,
} from "react";
import { useRowMenuPress } from "@/components/epic-canvas/sidebar/use-row-menu-press";

/** A row's menu, as the row's container opens it. */
export interface SwitcherRowMenuHandle {
  /** `byTouch`: the row's focus ring stays off when the menu gives focus back. */
  readonly open: (byTouch: boolean) => void;
}

/**
 * A switcher row whose long press opens its "…" menu, on a touch device: the
 * task drawer's rows' hold (`useRowMenuPress`), here for one finger only, so
 * two held rows never open two menus. `menuRef` is the row's
 * `SwitcherRowActions` `pressHandle`; a row with no actions leaves it empty and
 * a hold does nothing. `null` where the row draws its "…" instead: the
 * container then listens to nothing.
 *
 * The finger that opened the menu is still down and is the menu's until it
 * lifts: moving it does not drag the sheet away, and lifting it neither opens
 * the row nor takes focus out of the menu.
 */
export function SwitcherRowMenuPress(props: {
  readonly menuRef: RefObject<SwitcherRowMenuHandle | null> | null;
  readonly children: ReactNode;
}) {
  const { menuRef, children } = props;
  const spentRef = useRef(false);
  const press = useRowMenuPress({
    disabled: menuRef === null,
    oneFingerOnly: true,
    onPress: ({ pointerType }) => {
      const menu = menuRef?.current ?? null;
      if (menu === null) return;
      spentRef.current = pointerType === "touch" || pointerType === "pen";
      menu.open(spentRef.current);
    },
  });
  const handlePointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    // A second finger leaves the one that opened the menu to it.
    if (event.isPrimary) spentRef.current = false;
    press.onPointerDown(event);
  };
  const handlePointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    press.onPointerMove(event);
    if (spentRef.current) event.stopPropagation();
  };
  // The menu's own taps reach here through React's tree and are not the hold's.
  const fromSpentHold = (event: SyntheticEvent<HTMLDivElement>): boolean =>
    spentRef.current &&
    event.target instanceof Node &&
    event.currentTarget.contains(event.target);
  // Cancels the mouse events and the click a browser makes of the touch.
  const handleTouchEnd = (event: TouchEvent<HTMLDivElement>): void => {
    if (!fromSpentHold(event) || !event.cancelable) return;
    spentRef.current = false;
    event.preventDefault();
  };
  // The click of a pen that sends no touch events. A key or assistive
  // technology clicks with no pointer (`detail` 0).
  const handleClickCapture = (event: MouseEvent<HTMLDivElement>): void => {
    if (!fromSpentHold(event) || event.detail === 0) return;
    spentRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div
      className="relative min-w-0 rounded-md has-[[data-row-press-trigger=ring]:focus-visible]:ring-2 has-[[data-row-press-trigger=ring]:focus-visible]:ring-ring has-[[data-row-press-trigger=ring]:focus-visible]:ring-inset pointer-coarse:touch-chrome"
      {...press}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onTouchEnd={handleTouchEnd}
      onClickCapture={handleClickCapture}
    >
      {children}
    </div>
  );
}
