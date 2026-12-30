import { reloadRendererWindow, useAuthStore } from "@traycer-clients/gui-app";
import {
  openPersonChannel,
  readWebSessionRecord,
} from "@traycer-clients/shared/auth/web-session/slot";

/**
 * A page the Back button brings back still shows what it showed when it left,
 * and the browser paints that before a page busy waking up hears of it. So the
 * page goes into the browser's cache already blank, and is uncovered only when
 * the person it shows is still the one signed in. Otherwise it is loaded again:
 * reading the sign-in the usual way would show it meanwhile.
 *
 * Compared with the person on screen, not with what was stored as the page
 * left: another tab can change the stored sign-in before this one has drawn it.
 *
 * Chrome can paint the old picture before either of these runs, so it is also
 * told to drop the page when the person changes (`openPersonChannel`). What is
 * here is for a browser that keeps it anyway.
 */
export function guardRestoredPage(): void {
  openPersonChannel();
  window.addEventListener("pagehide", (event) => {
    // See-through, not `hidden`: the page keeps its layout, which holds where
    // the person had scrolled to and what other listeners here read.
    if (event.persisted) document.body.style.opacity = "0";
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    const shown = useAuthStore.getState().profile?.userId ?? null;
    if (shown !== null && storedPerson() === shown) {
      document.body.style.opacity = "";
      return;
    }
    // Nothing in it may be pressed while the reload is on its way.
    document.body.hidden = true;
    reloadRendererWindow();
  });
}

function storedPerson(): string | null {
  try {
    return readWebSessionRecord().session?.user.id ?? null;
  } catch {
    // A newer build's sign-in: the reload says so.
    return null;
  }
}
