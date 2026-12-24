import { autoUpdate } from "@floating-ui/dom";
import type { RefObject } from "react";

/** Watches both the anchor and its containing panel, including position-only moves. */
export function watchOverlayGeometry(
  trigger: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  boundarySelector: string,
  measure: () => void,
): () => void {
  let observer: MutationObserver | null = null;
  let stopAnchor: (() => void) | null = null;
  let stopBoundary: (() => void) | null = null;
  let stopMotion: (() => void) | null = null;
  const attach = (): boolean => {
    const anchor = trigger.current;
    const overlay = content.current;
    if (stopAnchor !== null) return true;
    if (anchor === null || overlay === null) return false;
    observer?.disconnect();
    const boundary = anchor.closest<HTMLElement>(boundarySelector);
    stopAnchor = autoUpdate(anchor, overlay, measure);
    if (boundary !== null && boundary !== anchor) {
      stopBoundary = autoUpdate(boundary, overlay, measure);
    }
    let frame = 0;
    const followMotion = (): void => {
      frame = 0;
      measure();
      if (
        typeof overlay.getAnimations === "function" &&
        overlay
          .getAnimations()
          .some((animation) => animation.playState === "running")
      ) {
        frame = requestAnimationFrame(followMotion);
      }
    };
    const startMotion = (event: Event): void => {
      if (event.target === overlay && frame === 0)
        frame = requestAnimationFrame(followMotion);
    };
    overlay.addEventListener("animationstart", startMotion);
    overlay.addEventListener("transitionrun", startMotion);
    if (
      typeof overlay.getAnimations === "function" &&
      overlay.getAnimations().length > 0
    ) {
      frame = requestAnimationFrame(followMotion);
    }
    stopMotion = () => {
      cancelAnimationFrame(frame);
      overlay.removeEventListener("animationstart", startMotion);
      overlay.removeEventListener("transitionrun", startMotion);
    };
    return true;
  };
  if (!attach()) {
    observer = new MutationObserver(() => {
      attach();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    attach();
  }
  return () => {
    observer?.disconnect();
    stopAnchor?.();
    stopBoundary?.();
    stopMotion?.();
  };
}
