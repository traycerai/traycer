import { isDocumentVisible } from "@/lib/dom/document-visibility";
import type { FrameReuse } from "@traycer/protocol/host/frame-provenance";

export interface ReusableJpeg {
  readonly reuse: FrameReuse;
  readonly bytes: Uint8Array;
}

export type PaintedFrame = (
  image: ReusableJpeg | null,
  width: number,
  height: number,
) => void;

/** A load event alone can fire on a hidden element or a previous attachment. */
export function afterVisibleFrame(
  element: HTMLElement,
  current: () => boolean,
  receipt: (visible: boolean) => void,
): () => void {
  const visible = () => {
    if (!current() || !element.isConnected || !isDocumentVisible())
      return false;
    const rect = element.getBoundingClientRect();
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      rect.right <= 0 ||
      rect.bottom <= 0 ||
      rect.top >= window.innerHeight ||
      rect.left >= window.innerWidth
    )
      return false;
    if (typeof element.checkVisibility === "function") {
      return element.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true,
        contentVisibilityAuto: true,
      });
    }
    for (
      let node: HTMLElement | null = element;
      node !== null;
      node = node.parentElement
    ) {
      const style = getComputedStyle(node);
      if (
        style.visibility !== "visible" ||
        style.opacity === "0" ||
        style.display === "none"
      )
        return false;
    }
    return true;
  };
  let handle = requestAnimationFrame(() => {
    if (!visible()) return receipt(false);
    handle = requestAnimationFrame(() => {
      receipt(visible());
    });
  });
  return () => cancelAnimationFrame(handle);
}
