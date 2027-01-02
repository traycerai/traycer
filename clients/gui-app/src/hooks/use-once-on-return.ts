import { useEffect, useEffectEvent } from "react";

/**
 * Runs `onReturn` once each time the person comes back to this window. One
 * return can show as both a focus and a visible page.
 */
export function useOnceOnReturn(active: boolean, onReturn: () => void): void {
  const returnedTo = useEffectEvent(onReturn);
  useEffect(() => {
    if (!active) return;
    let returned = false;
    function leave() {
      returned = false;
    }
    function resume() {
      if (document.visibilityState === "hidden") {
        leave();
        return;
      }
      if (returned) return;
      returned = true;
      returnedTo();
    }
    window.addEventListener("blur", leave);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume, true);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume, true);
    };
  }, [active]);
}
