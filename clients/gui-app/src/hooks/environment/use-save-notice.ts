import { useCallback, useEffect, useRef } from "react";
import type { SaveNotice } from "@/lib/environment/settings-save-follow";
import { useAuthStore } from "@/stores/auth/auth-store";

export function signedInViewer(): string {
  return useAuthStore.getState().contextMetadata?.userId ?? "";
}

interface NoticePage {
  open: boolean;
  readonly shown: Set<() => void>;
}

/**
 * A press's notice on this page: it shows while the page is open to the
 * account that pressed, and one shown ends when the page closes or its account
 * changes, so a sign-in screen or the next account never sees it. A press
 * made signed out shows to whoever has its page open.
 */
export function useSaveNotice(): () => SaveNotice {
  const viewerId = useAuthStore((state) => state.contextMetadata?.userId ?? "");
  const page = useRef<NoticePage>({ open: false, shown: new Set() });
  useEffect(() => {
    const current = page.current;
    current.open = true;
    return () => {
      current.open = false;
      for (const dismiss of current.shown) dismiss();
      current.shown.clear();
    };
  }, [viewerId]);
  return useCallback(() => {
    // A press made signed out told no account anything, so it says it was not
    // sent to whoever has its page open; the person presses again as them.
    const shows = (): boolean =>
      page.current.open &&
      (viewerId.length === 0 || signedInViewer() === viewerId);
    return {
      shows,
      hold: (dismiss) => {
        if (shows()) page.current.shown.add(dismiss);
        else dismiss();
      },
    };
  }, [viewerId]);
}
