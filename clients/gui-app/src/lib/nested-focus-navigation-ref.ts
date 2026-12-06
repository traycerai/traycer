import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";

/**
 * The canvas's nested-focus navigator, published so a non-React opener can
 * commit a focus change through the same route write a click does.
 *
 * The last mounted navigator wins. They all close over the same router, and
 * a navigator is mounted for as long as a task canvas is on screen.
 */
let current: NavigateNestedFocus | null = null;

export function registerNestedFocusNavigation(
  navigate: NavigateNestedFocus,
): void {
  current = navigate;
}

export function readNestedFocusNavigation(): NavigateNestedFocus | null {
  return current;
}
