import type { EdgeNavSwipeRelease } from "@/components/layout/shell/use-edge-nav-swipe";

/** A drawer that follows the finger while an edge swipe pulls it out. */
export interface NavDrawerOpenDrag {
  readonly begin: () => void;
  readonly move: (travelPx: number) => void;
  readonly end: (release: EdgeNavSwipeRelease) => void;
}

let current: NavDrawerOpenDrag | null = null;

/** The mounted drawer that takes the drag, or `null` where a swipe only asks for it to open. */
export function readNavDrawerOpenDrag(): NavDrawerOpenDrag | null {
  return current;
}

export function registerNavDrawerOpenDrag(drag: NavDrawerOpenDrag): () => void {
  current = drag;
  return () => {
    if (current === drag) current = null;
  };
}
