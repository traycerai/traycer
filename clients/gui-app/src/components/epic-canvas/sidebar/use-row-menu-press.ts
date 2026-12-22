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
 *
 * `oneFingerOnly` makes the timer the only way a touch opens the menu, and only
 * for a lone finger: a second touch anywhere abandons the hold, and Android's
 * touch `contextmenu`, which can follow a hold already abandoned, is prevented
 * and opens nothing.
 */
export function useRowMenuPress(args: {
  readonly disabled: boolean;
  readonly oneFingerOnly: boolean;
  readonly onPress: (press: RowMenuPress) => void;
}): RowMenuPressHandlers {
  const { disabled, oneFingerOnly, onPress } = args;
  const longPressRef = useRef<number | null>(null);
  // Listens for a second touch only while a hold is pending.
  const secondTouchRef = useRef<AbortController | null>(null);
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
      if (oneFingerOnly && !event.isPrimary) return;
      const press: RowMenuPress = {
        row: event.currentTarget,
        pointerType: event.pointerType,
        x: event.clientX,
        y: event.clientY,
      };
      longPressRef.current = window.setTimeout(() => {
        clearLongPress();
        onPress(press);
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
    onPointerMove: handlePointerEnd,
    onPointerUp: handlePointerEnd,
    onPointerCancel: handlePointerEnd,
  };
}
