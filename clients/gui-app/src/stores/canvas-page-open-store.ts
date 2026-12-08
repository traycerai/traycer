import { create } from "zustand";

/**
 * Whether the canvas page is open (`lib/canvas-page.ts`), which is whether the
 * canvases on screen are drawn in it, for the phone's crash reports
 * (`usePublishVisibleCanvasCounts`). False where there is no canvas page, and
 * where it could not be opened.
 */
interface CanvasPageOpenState {
  readonly open: boolean;
}

export const useCanvasPageOpenStore = create<CanvasPageOpenState>(() => ({
  open: false,
}));
