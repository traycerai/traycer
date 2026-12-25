import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
} from "react";
import { closeOpenTooltips } from "@/components/notifications/status-glyph-focus";
import { ROW_TARGET_SELECTOR } from "@/components/epics/use-history-list-keyboard-nav";

/**
 * Marks a row activation target that opens a tooltip of its own on focus (the
 * selection-mode toggle of a row that cannot be selected). A row does not hold
 * a status mark's tooltip open beside it - see `HistoryRowStatusSlot`.
 */
export const ROW_TARGET_OWN_TOOLTIP_ATTRIBUTE =
  "data-history-row-target-own-tooltip";

export interface HistoryRowFocusSession {
  /** A new number each time the keyboard reaches the row; null while it is away. */
  readonly session: number | null;
  readonly handlers: {
    readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
    readonly onFocus: (event: FocusEvent<HTMLDivElement>) => void;
    readonly onBlur: () => void;
  };
}

/** Tells a row when the keyboard, and not a press, put focus on its target. */
export function useHistoryRowFocusSession(): HistoryRowFocusSession {
  const pointerPressRef = useRef(false);
  const sessionRef = useRef(0);
  const [session, setSession] = useState<number | null>(null);
  const forgetPointerPressRef = useRef<(() => void) | null>(null);
  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    forgetPointerPressRef.current?.();
    pointerPressRef.current = true;
    const ownerDocument = event.currentTarget.ownerDocument;
    const forgetPointerPress = () => {
      pointerPressRef.current = false;
      forgetPointerPressRef.current = null;
      ownerDocument.removeEventListener("pointerup", forgetPointerPress);
      ownerDocument.removeEventListener("pointercancel", forgetPointerPress);
    };
    forgetPointerPressRef.current = forgetPointerPress;
    ownerDocument.addEventListener("pointerup", forgetPointerPress);
    ownerDocument.addEventListener("pointercancel", forgetPointerPress);
  }, []);
  useEffect(
    () => () => {
      forgetPointerPressRef.current?.();
    },
    [],
  );
  const onFocus = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const byPointer = pointerPressRef.current;
    pointerPressRef.current = false;
    const keyboardFocused =
      !byPointer &&
      event.target.matches(ROW_TARGET_SELECTOR) &&
      !event.target.hasAttribute(ROW_TARGET_OWN_TOOLTIP_ATTRIBUTE);
    sessionRef.current += 1;
    if (keyboardFocused) closeOpenTooltips(event.currentTarget.ownerDocument);
    setSession(keyboardFocused ? sessionRef.current : null);
  }, []);
  const onBlur = useCallback(() => {
    setSession(null);
  }, []);
  return { session, handlers: { onPointerDown, onFocus, onBlur } };
}
