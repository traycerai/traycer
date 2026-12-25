import { useEffect, useEffectEvent } from "react";
import { useComposerFocusSurfaceId } from "@/components/home/composer/composer-focus-surface-context";
import {
  isTextEntryFocused,
  isWithinTextEntryPopup,
  withinTextEntry,
} from "@/components/layout/shell/shell-gestures";
import { isMobileApp } from "@/lib/mobile-app";
import {
  getNativeKeyboardState,
  subscribeNativeKeyboardState,
} from "@/lib/native-keyboard";
import { useSystemBackClaim } from "@/lib/system-back-claims";

/**
 * Closes the open picker menu as Escape does on a computer, by what a phone
 * has instead: Back, or a tap outside the menu. A tap in the text the menu
 * belongs to is not one: it moves the caret, and the menu goes by itself when
 * the caret leaves its word.
 */
export function useDismissMenuOnPhone(dismiss: () => void): void {
  const composerId = useComposerFocusSurfaceId();
  useSystemBackClaim(true, dismiss);
  const dismissMenu = useEffectEvent(dismiss);
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    // `pointerup`, which a touch that turns into a scroll never sends.
    const handlePointerUp = (event: PointerEvent): void => {
      if (isWithinTextEntryPopup(event.target)) return;
      if (isWithinTextOf(composerId, event.target)) return;
      dismissMenu();
    };
    document.addEventListener("pointerup", handlePointerUp, true);
    // Android gives a Back pressed with the keyboard up to the keyboard, and
    // the app only learns that the keyboard went. The editor keeps the focus
    // then; it loses it when the keyboard goes because the menu's own filter
    // opened, and that has to leave the menu standing.
    const unsubscribeKeyboard = subscribeNativeKeyboardState(() => {
      if (!getNativeKeyboardState().open && isTextEntryFocused()) dismissMenu();
    });
    return () => {
      document.removeEventListener("pointerup", handlePointerUp, true);
      unsubscribeKeyboard();
    };
  }, [composerId]);
}

/** Whether `target` is in the text of the message box `composerId`. */
function isWithinTextOf(
  composerId: string | null,
  target: EventTarget | null,
): boolean {
  if (!(target instanceof Element) || !withinTextEntry(target)) return false;
  const composer = target.closest("[data-composer-shell]");
  return composer?.getAttribute("data-composer-shell") === composerId;
}
