/**
 * Runtime read of the safe-area insets `index.css` declares on `:root`.
 *
 * Prefer CSS unless a library needs a number. Radix needs numeric
 * `collisionPadding` because its viewport includes the strips the app avoids.
 *
 * Cached rather than read per call. `getComputedStyle` is a forced style
 * resolution, and the call sites are on interaction paths that run often (a
 * tooltip resolves its padding on every open). A resize or an orientation
 * change retires the cached value. So does a change to the insets alone: an
 * iPhone Duo turned from one side to the other keeps its size while its column
 * changes sides, and the events come before the new insets do.
 *
 * Notify subscribers when the cache expires so mounted surfaces reread their
 * geometry. Keep the same object when the insets are unchanged because
 * `useSyncExternalStore` compares by reference and a fresh object per read
 * would cause a render loop.
 *
 * Unparseable values fall back to zero so they reserve no space.
 */
export interface SafeAreaInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

const NO_INSETS: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };

let snapshot: SafeAreaInsets = NO_INSETS;
let current = false;
let watching = false;
const listeners = new Set<() => void>();

function readEdge(styles: CSSStyleDeclaration, edge: string): number {
  const parsed = Number.parseFloat(
    styles.getPropertyValue(`--safe-area-inset-${edge}`),
  );
  return Number.isFinite(parsed) ? parsed : 0;
}

function sameInsets(left: SafeAreaInsets, right: SafeAreaInsets): boolean {
  return (
    left.top === right.top &&
    left.right === right.right &&
    left.bottom === right.bottom &&
    left.left === right.left
  );
}

function retire(): void {
  current = false;
  for (const listener of listeners) listener();
}

/**
 * An event can carry insets that are not the screen's: iOS lays the page out at
 * other sizes for the app switcher while the app is away, and puts it back
 * without an event of its own. So they are read again at the next frame, which
 * a page that is away draws when it returns.
 */
function retireNowAndNextFrame(): void {
  retire();
  requestAnimationFrame(retire);
}

/**
 * Two boxes as large as the insets, so a change to any of them is a resize. The
 * left and right insets can swap with their sum unchanged, hence two.
 */
function watchInsets(): void {
  const observer = new ResizeObserver(retire);
  for (const [width, height] of [
    ["left", "top"],
    ["right", "bottom"],
  ]) {
    const box = document.createElement("div");
    box.setAttribute("aria-hidden", "true");
    box.style.cssText = `position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;width:var(--safe-area-inset-${width});height:var(--safe-area-inset-${height})`;
    document.documentElement.append(box);
    observer.observe(box);
  }
}

function watchViewport(): void {
  // Register once for the document's lifetime because the module cache outlives
  // subscribers. Watch on reads too so non-React callers see rotations without
  // subscribing. Repeated snapshot reads must not duplicate listeners.
  if (watching || typeof window === "undefined") return;
  window.addEventListener("resize", retireNowAndNextFrame);
  window.addEventListener("orientationchange", retireNowAndNextFrame);
  watchInsets();
  watching = true;
}

export function readSafeAreaInsets(): SafeAreaInsets {
  if (current) return snapshot;
  if (typeof window === "undefined") return NO_INSETS;
  watchViewport();
  const styles = window.getComputedStyle(document.documentElement);
  const next: SafeAreaInsets = {
    top: readEdge(styles, "top"),
    right: readEdge(styles, "right"),
    bottom: readEdge(styles, "bottom"),
    left: readEdge(styles, "left"),
  };
  if (!sameInsets(snapshot, next)) snapshot = next;
  current = true;
  return snapshot;
}

/** Android can update CSS insets without resizing the viewport. */
export function readFreshSafeAreaInsets(): SafeAreaInsets {
  if (typeof window === "undefined") return NO_INSETS;
  const styles = window.getComputedStyle(document.documentElement);
  return {
    top: readEdge(styles, "top"),
    right: readEdge(styles, "right"),
    bottom: readEdge(styles, "bottom"),
    left: readEdge(styles, "left"),
  };
}

/**
 * Server snapshot for `useSyncExternalStore`. A constant, so it is trivially
 * reference-stable.
 */
export function readSafeAreaInsetsServerSnapshot(): SafeAreaInsets {
  return NO_INSETS;
}

export function subscribeToSafeAreaInsets(listener: () => void): () => void {
  watchViewport();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
