import { useEffect } from "react";
import { nearestScroller } from "@/components/sandbox-setup/use-pinned-footer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

/**
 * Keeps all of a comment box in view on a phone while a person types in it,
 * its buttons included. A browser only brings the caret into view, and does it
 * as the box takes focus, before the keyboard has taken its height.
 */
export function useStayInViewWhileTyping(box: HTMLElement | null): void {
  const phone = useIsMobileViewport();
  useEffect(() => {
    const scroller = phone && box !== null ? nearestScroller(box) : null;
    if (box === null || scroller === null) return undefined;
    const bringIntoView = (): void => {
      if (box.contains(document.activeElement))
        box.scrollIntoView({ block: "nearest" });
    };
    const sizes = new ResizeObserver(bringIntoView);
    sizes.observe(box);
    sizes.observe(scroller);
    box.addEventListener("focusin", bringIntoView);
    return () => {
      sizes.disconnect();
      box.removeEventListener("focusin", bringIntoView);
    };
  }, [phone, box]);
}
