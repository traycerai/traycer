const NOTICE_BUTTON = "[data-comm-graph-notice] button";
/** The control of either canvas that is always there. */
const PRESSED_VIEW_MODE = '[data-comm-graph-view-modes] [aria-pressed="true"]';
const CLOSE_BUTTON = "[data-comm-graph-panel-close]";
/** What a graph without agents says, in the place of a canvas with controls. */
const EMPTY = "[data-comm-graph-empty]";

export function isHidden(element: Element): boolean {
  const { display, visibility } = getComputedStyle(element);
  return display === "none" || visibility === "hidden";
}

/**
 * The tile of the graph on whose canvas or in whose notice `element` stands. It
 * stays as the graph gets its first agent or loses its last one.
 */
export function graphTileOf(element: Element): Element | null {
  return element.closest("[data-comm-graph-tile]");
}

/**
 * Focuses the first control of a graph's tile that is there and in view: one of
 * `preferred`, or else the pressed view mode, or, where a detail panel covers
 * that, the panel's Close. A graph without agents has none of them.
 */
export function focusInGraph(
  tile: Element | null,
  preferred: ReadonlyArray<Element | null>,
): void {
  if (tile === null) return;
  const next = [
    ...preferred,
    tile.querySelector(PRESSED_VIEW_MODE),
    tile.querySelector(CLOSE_BUTTON),
    tile.querySelector(EMPTY),
  ].find(
    (control) => control !== null && control.isConnected && !isHidden(control),
  );
  if (next instanceof HTMLElement || next instanceof SVGElement) {
    next.focus({ preventScroll: true });
  }
}

/**
 * Where `opener` gets the focus back from a menu as it closes. A panel can cover
 * it by then: the focus then goes into the graph instead.
 */
export function passFocusOnIfHidden(
  closing: Event,
  opener: Element | null,
): void {
  if (opener === null || !isHidden(opener)) return;
  closing.preventDefault();
  focusInGraph(graphTileOf(opener), []);
}

/**
 * The ref of a button of the notice, which can go while it has the focus: the
 * focus then goes to the notice's other button, or else into the graph.
 */
export function passFocusOn(button: HTMLButtonElement): () => void {
  const tile = graphTileOf(button);
  return () => {
    if (tile === null || document.activeElement !== button) return;
    // What comes in its place is there once this change of the page is done.
    queueMicrotask(() => {
      if (document.activeElement !== document.body) return;
      focusInGraph(tile, [tile.querySelector(NOTICE_BUTTON)]);
    });
  };
}
