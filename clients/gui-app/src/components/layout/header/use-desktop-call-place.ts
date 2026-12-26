import { useSyncExternalStore } from "react";
import { useDesktopMenuBarActive } from "@/components/layout/header/use-desktop-menu-bar-active";
import { useCallOffScreen } from "@/stores/voice/call-bar-on-screen-store";

/**
 * Under this width the menu, the arrows, the window's buttons and the tabs'
 * floor leave too little for a call's name, state and buttons.
 */
const NARROW_MENU_WINDOW = "(width < 1152px)";

function subscribe(listener: () => void): () => void {
  const query = window.matchMedia(NARROW_MENU_WINDOW);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

/**
 * Where the desktop header draws a call whose bar is off screen; `null` with no
 * such call. On Windows and Linux the menu and the window's buttons leave no
 * room for it in a small or zoomed window, so it takes a row under the header.
 */
export function useDesktopCallPlace(): "header" | "row" | null {
  const offScreen = useCallOffScreen();
  const menuBar = useDesktopMenuBarActive();
  const narrow = useSyncExternalStore(
    subscribe,
    () => window.matchMedia(NARROW_MENU_WINDOW).matches,
    () => false,
  );
  if (!offScreen) return null;
  return menuBar && narrow ? "row" : "header";
}
