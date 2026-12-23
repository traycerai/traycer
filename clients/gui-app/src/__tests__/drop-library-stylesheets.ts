/**
 * The selector each library's injected `<style>` sheet opens with: sonner's,
 * vaul's and react-zoom-pan-pinch's, which each inserts when it is evaluated.
 */
const LIBRARY_SHEET_OPENINGS = [
  "[data-sonner-toaster]",
  "[data-vaul-drawer]",
  ".transform-component-module_wrapper__",
] as const;

/**
 * Removes the sheets sonner, vaul and react-zoom-pan-pinch inserted, for a file
 * that renders no toast, drawer or zoom wrapper, so no element it renders
 * matches their rules. jsdom matches every rule of every sheet on each
 * `getComputedStyle`, which focus, floating-ui, Radix, user-event and role
 * queries call up the ancestor chain. Their presence already varies between
 * files in a worker:
 * `test-file-reset.ts` empties `<head>` after each file, and of the three only
 * sonner is evaluated again for the next.
 */
export function dropLibraryStylesheets(): void {
  for (const style of document.head.querySelectorAll("style")) {
    const text = style.textContent.trimStart();
    if (LIBRARY_SHEET_OPENINGS.some((opening) => text.startsWith(opening))) {
      style.remove();
    }
  }
}
