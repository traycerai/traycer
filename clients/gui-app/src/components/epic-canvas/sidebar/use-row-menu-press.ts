import {
  useEffect,
  useRef,
  type MouseEvent,
  type PointerEvent,
  type SyntheticEvent,
} from "react";

/** Radix `ContextMenuTrigger`'s touch and pen long-press delay. */
const LONG_PRESS_MS = 700;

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
 */
export function useRowMenuPress(args: {
  readonly disabled: boolean;
  readonly onPress: (press: RowMenuPress) => void;
}): RowMenuPressHandlers {
  const { disabled, onPress } = args;
  const longPressRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (longPressRef.current !== null) {
        window.clearTimeout(longPressRef.current);
      }
    },
    [],
  );
  const clearLongPress = (): void => {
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
  const handlePointerEnd = (event: PointerEvent<HTMLElement>): void => {
    if (event.pointerType !== "mouse") clearLongPress();
  };
  return {
    onContextMenu: (event) => {
      if (disabled || !fromRow(event)) return;
      clearLongPress();
      event.preventDefault();
      // Android's own long-press arrives here as a touch `contextmenu`.
      const pointerType =
        "pointerType" in event.nativeEvent &&
        typeof event.nativeEvent.pointerType === "string"
          ? event.nativeEvent.pointerType
          : null;
      onPress({
        row: event.currentTarget,
        pointerType,
        x: event.clientX,
        y: event.clientY,
      });
    },
    onPointerDown: (event) => {
      if (disabled || event.pointerType === "mouse" || !fromRow(event)) return;
      clearLongPress();
      const press: RowMenuPress = {
        row: event.currentTarget,
        pointerType: event.pointerType,
        x: event.clientX,
        y: event.clientY,
      };
      longPressRef.current = window.setTimeout(() => {
        longPressRef.current = null;
        onPress(press);
      }, LONG_PRESS_MS);
    },
    onPointerMove: handlePointerEnd,
    onPointerUp: handlePointerEnd,
    onPointerCancel: handlePointerEnd,
  };
}
