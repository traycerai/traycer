/**
 * Whether a key pressed on `target` is for the find bar's box, which answers it
 * itself: Escape there closes the bar and not the surface the bar is drawn in.
 */
export function isFindBox(target: EventTarget | null): boolean {
  return target instanceof Element && target.matches("search input");
}
