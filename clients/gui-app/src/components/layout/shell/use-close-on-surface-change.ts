import { useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";

/** Closes the drawer whenever the surface the window presents changes. */
export function useCloseOnSurfaceChange(): void {
  const focusKey = useTabsStore(
    useShallow((state) => {
      const focused = selectHostFocusedRef(state);
      return focused === null ? null : `${focused.kind}:${focused.id}`;
    }),
  );
  const previous = useRef(focusKey);
  useEffect(() => {
    if (previous.current === focusKey) return;
    previous.current = focusKey;
    useMobileNavStore.getState().setOpen(false);
  }, [focusKey]);
}
