import {
  useEffect,
  useRef,
  type MouseEvent,
  type PointerEvent,
  type SyntheticEvent,
  type TouchEvent,
} from "react";

/**
 * Radix `ContextMenuTrigger`'s touch and pen long-press delay. A task panel
 * row lifts for a drag at the same moment (`EpicCanvasTouchSensor`).
 */
export const LONG_PRESS_MS = 700;

/**
 * Sent once from the row, bubbling, as a touch's hold opens its menu
 * (`oneFingerOnly`). A gesture already following that finger lets go of it: the
 * finger is the menu's until it lifts.
 */
export const ROW_MENU_HOLD_EVENT = "traycer:row-menu-hold";

/** A gesture that asks for a row's menu: what made it, where, on which row. */
export interface RowMenuPress {
  readonly row: HTMLElement;
  /** `null` for a `contextmenu` that names no pointer. */
  readonly pointerType: string | null;
  readonly x: number;
  readonly y: number;
}

export interface RowMenuPressHandlers {
  readonly onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  readonly onTouchEnd: (event: TouchEvent<HTMLElement>) => void;
  readonly onClickCapture: (event: MouseEvent<HTMLElement>) => void;
}

/**
 * The gestures that open a list row's menu, for the row's container: every
 * `contextmenu` it gets (a right-click, the menu key, Shift+F10, Android's own
 * long press), and a touch or pen long press it times itself, the way Radix's
 * trigger does, since iOS fires no `contextmenu` for one. Any movement, lift or
 * cancel abandons the hold, so a scroll or a drag never opens a menu.
 *
 * One hold can run `onPress` twice, for the timer and then for Android's own
 * `contextmenu`, so opening the menu must be idempotent.
 *
 * `oneFingerOnly` makes the timer the only way a touch opens the menu, and only
 * for a lone finger: a second touch anywhere abandons the hold, and Android's
 * touch `contextmenu`, which can follow a hold already abandoned, is prevented
 * and opens nothing. The finger that opened the menu is still down and is the
 * menu's until it lifts: moving it does not drag the panel away, and lifting it
 * neither opens the row nor takes focus out of the menu.
 */
export function useRowMenuPress(args: {
  readonly disabled: boolean;
  readonly oneFingerOnly: boolean;
  /** Whether it opened a menu: a hold that opened none stays the row's. */
  readonly onPress: (press: RowMenuPress) => boolean;
}): RowMenuPressHandlers {
  const { disabled, oneFingerOnly, onPress } = args;
  const longPressRef = useRef<number | null>(null);
  // Listens for a second touch only while a hold is pending.
  const secondTouchRef = useRef<AbortController | null>(null);
  // The touch still down has opened the menu.
  const spentRef = useRef(false);
  useEffect(
    () => () => {
      if (longPressRef.current !== null) {
        window.clearTimeout(longPressRef.current);
      }
      secondTouchRef.current?.abort();
    },
    [],
  );
  const clearLongPress = (): void => {
    secondTouchRef.current?.abort();
    secondTouchRef.current = null;
    if (longPressRef.current === null) return;
    window.clearTimeout(longPressRef.current);
    longPressRef.current = null;
  };
  // Events from the menu's portal content bubble through the row in React's
  // tree; only events from the row's own DOM are the row's. And, as Radix's
  // trigger composes its handlers, an event a control inside the row has
  // already consumed - the more button's own pointerdown - is not the row's.
  const fromRow = (event: SyntheticEvent<HTMLElement>): boolean =>
    !event.defaultPrevented &&
    event.target instanceof Node &&
    event.currentTarget.contains(event.target);
  const openFor = (press: RowMenuPress): void => {
    const opened = onPress(press);
    spentRef.current =
      opened &&
      oneFingerOnly &&
      (press.pointerType === "touch" || press.pointerType === "pen");
    if (!spentRef.current) return;
    press.row.dispatchEvent(
      new CustomEvent(ROW_MENU_HOLD_EVENT, { bubbles: true }),
    );
  };
  // The menu's own taps reach here through React's tree and are not the hold's.
  const fromSpentHold = (event: SyntheticEvent<HTMLElement>): boolean =>
    spentRef.current &&
    event.target instanceof Node &&
    event.currentTarget.contains(event.target);
  const handlePointerEnd = (event: PointerEvent<HTMLElement>): void => {
    if (event.pointerType !== "mouse") clearLongPress();
  };
  return {
    onContextMenu: (event) => {
      if (disabled || !fromRow(event)) return;
      event.preventDefault();
      // Android's own long-press arrives here as a touch `contextmenu`.
      const pointerType =
        "pointerType" in event.nativeEvent &&
        typeof event.nativeEvent.pointerType === "string"
          ? event.nativeEvent.pointerType
          : null;
      if (oneFingerOnly && pointerType === "touch") return;
      clearLongPress();
      openFor({
        row: event.currentTarget,
        pointerType,
        x: event.clientX,
        y: event.clientY,
      });
    },
    onPointerDown: (event) => {
      // A second finger leaves the one that opened the menu to it.
      if (event.isPrimary) spentRef.current = false;
      if (disabled || event.pointerType === "mouse" || !fromRow(event)) return;
      clearLongPress();
      if (oneFingerOnly && !event.isPrimary) return;
      const press: RowMenuPress = {
        row: event.currentTarget,
        pointerType: event.pointerType,
        x: event.clientX,
        y: event.clientY,
      };
      longPressRef.current = window.setTimeout(() => {
        clearLongPress();
        openFor(press);
      }, LONG_PRESS_MS);
      if (!oneFingerOnly) return;
      const secondTouch = new AbortController();
      secondTouchRef.current = secondTouch;
      event.currentTarget.ownerDocument.addEventListener(
        "pointerdown",
        (other) => {
          if (other.pointerType !== "mouse") clearLongPress();
        },
        { capture: true, signal: secondTouch.signal },
      );
    },
    onPointerMove: (event) => {
      handlePointerEnd(event);
      // A mouse crossing the row is not the finger that opened the menu.
      if (spentRef.current && event.pointerType !== "mouse") {
        event.stopPropagation();
      }
    },
    onPointerUp: handlePointerEnd,
    // A cancelled touch sends no more moves and no click.
    onPointerCancel: (event) => {
      handlePointerEnd(event);
      if (event.isPrimary) spentRef.current = false;
    },
    // Cancels the mouse events and the click a browser makes of the touch. A
    // second finger lifting first leaves the hold spent: the one that opened
    // the menu may still be down.
    onTouchEnd: (event) => {
      if (!fromSpentHold(event) || !event.cancelable) return;
      if (event.touches.length === 0) spentRef.current = false;
      event.preventDefault();
    },
    // The click of a pen that sends no touch events. A key or assistive
    // technology clicks with no pointer (`detail` 0).
    onClickCapture: (event) => {
      if (!fromSpentHold(event) || event.detail === 0) return;
      spentRef.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
