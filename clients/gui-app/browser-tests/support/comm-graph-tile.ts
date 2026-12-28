import { expect, type Page } from "@playwright/test";

/** The edges of a box, in the page's pixels. */
export interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface TileControl {
  /** Its accessible label, else its test id, else its words. */
  readonly name: string;
  readonly box: Edges;
  /** The canvas or the panel it stands in, else the tile. */
  readonly holder: Edges;
  readonly inNotice: boolean;
  /** The handle that resizes the panel, a few pixels wide on its edge. */
  readonly isResizeHandle: boolean;
  /** The panel's list, for a control of a message in it. */
  readonly list: Edges | null;
  /**
   * Its box with the list scrolled to it, as a person reads it there; `box` for
   * a control outside the list.
   */
  readonly reached: Edges;
  /** Whether a pointer at its centre hits it, the list scrolled to it. */
  readonly hitAtCentre: boolean;
  /**
   * Whether a pointer hits it near two opposite corners and at its middle, a
   * quarter in from each side: the corners are rounded.
   */
  readonly hitAcross: boolean;
  /** The size of its icon, where it shows one. */
  readonly icon: { readonly width: number; readonly height: number } | null;
}

export interface GraphTile {
  readonly tile: Edges;
  readonly notice: Edges | null;
  readonly panel: Edges | null;
  readonly controls: ReadonlyArray<TileControl>;
}

/**
 * The elements of `selector` that the graph's tile shows, leaving out what only
 * assistive technology reads and what is drawn on the canvas as its picture.
 */
export async function readGraphTile(
  page: Page,
  selector: string,
): Promise<GraphTile> {
  return page.getByTestId("tile").evaluate((tile, controls) => {
    const edges = (element: Element) => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return { left, top, right, bottom };
    };
    const area = tile.querySelector(
      '[data-testid="comm-graph-office-canvas"], [data-testid="comm-graph-canvas"]',
    );
    if (area === null) throw new Error("no canvas");
    const notice = tile.querySelector('[data-testid="comm-graph-notice"]');
    const panel = tile.querySelector("[data-comm-graph-detail-panel]");
    const list = panel?.querySelector('[data-testid$="-events"]') ?? null;
    const shown = [...tile.querySelectorAll(controls)].filter(
      (element) =>
        element.closest(
          '.sr-only, .react-flow__viewport, [data-testid^="comm-graph-office-hover-trigger-"]',
        ) === null && element.checkVisibility({ visibilityProperty: true }),
    );
    // Every box first: a scroll of the list moves what is in it.
    const placed = shown.map((element) => ({ element, box: edges(element) }));
    return {
      tile: edges(tile),
      notice: notice === null ? null : edges(notice),
      panel: panel === null ? null : edges(panel),
      controls: placed.map(({ element, box }) => {
        const holder = [area, panel].find((part) => part?.contains(element));
        const around = list?.contains(element) === true ? list : null;
        const scrolled = around?.scrollTop ?? 0;
        if (around !== null) element.scrollIntoView({ block: "center" });
        const reached = edges(element);
        const width = reached.right - reached.left;
        const height = reached.bottom - reached.top;
        // A disabled button takes no pointer: what is under it takes it then,
        // and that is around it where nothing lies over it.
        const isDisabled = element.matches(":disabled");
        const hit = (x: number, y: number): boolean => {
          const at = document.elementFromPoint(x, y);
          return (
            element.contains(at) ||
            (isDisabled && at !== null && at.contains(element))
          );
        };
        const icon = element.querySelector("svg")?.getBoundingClientRect();
        const control = {
          name:
            element.getAttribute("aria-label") ??
            element.getAttribute("data-testid") ??
            element.textContent.trim(),
          box,
          holder: edges(holder ?? tile),
          inNotice: notice?.contains(element) === true,
          isResizeHandle:
            element.getAttribute("data-testid") ===
            "comm-graph-detail-resize-handle",
          list: around === null ? null : edges(around),
          reached,
          hitAtCentre: hit(reached.left + width / 2, reached.top + height / 2),
          hitAcross: [
            [reached.left + width / 4, reached.top + 3],
            [reached.right - width / 4, reached.bottom - 3],
            [reached.left + width / 2, reached.top + height / 2],
          ].every(([x, y]) => hit(x, y)),
          icon:
            icon === undefined || icon.width === 0
              ? null
              : { width: icon.width, height: icon.height },
        };
        if (around !== null) around.scrollTop = scrolled;
        return control;
      }),
    };
  }, selector);
}

/** Whether any of `inner` lies outside `outer`. */
export function isCut(inner: Edges, outer: Edges): boolean {
  return (
    inner.left < outer.left - 0.5 ||
    inner.right > outer.right + 0.5 ||
    inner.top < outer.top - 0.5 ||
    inner.bottom > outer.bottom + 0.5
  );
}

/** Whether the two lie over one another by more than a pixel. */
export function meet(a: Edges, b: Edges): boolean {
  return (
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
  );
}

/**
 * The errors the window logs from here on. Chrome logs one where a size changes
 * too late for its frame.
 */
export async function windowErrors(
  page: Page,
): Promise<() => Promise<string[]>> {
  const errors = await page.evaluateHandle(() => {
    const said: string[] = [];
    window.addEventListener("error", ({ message }) => said.push(message));
    return said;
  });
  return () => errors.jsonValue();
}

interface TileChange {
  readonly size: { readonly width: number; readonly height: number } | null;
  /** The text size of the interface, in pixels. */
  readonly text: number | null;
}

/** Resizes the tile as a person does, and waits until its layout stands still. */
export async function resize(
  page: Page,
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await change(page, { size, text: null });
}

/** Changes the text size as the settings do, and waits as `resize` does. */
export async function setTextSize(page: Page, text: number): Promise<void> {
  await change(page, { size: null, text });
}

/** Fails where a size changes too late for its frame, as Chrome says it. */
async function change(page: Page, next: TileChange): Promise<void> {
  // Not through a locator, whose time limit would fail a page that is only slow.
  const errors = await page.evaluate(async (to) => {
    const tile = document.querySelector<HTMLElement>('[data-testid="tile"]');
    if (tile === null) throw new Error("no tile");
    const said: string[] = [];
    const listen = ({ message }: ErrorEvent): void => {
      said.push(message);
    };
    window.addEventListener("error", listen);
    if (to.size !== null) {
      tile.style.width = `${String(to.size.width)}px`;
      tile.style.height = `${String(to.size.height)}px`;
    }
    if (to.text !== null) {
      document.documentElement.style.fontSize = `${String(to.text)}px`;
    }
    // The canvas's nodes are its picture, which a camera may still be moving.
    const layout = (): string =>
      JSON.stringify(
        [...tile.querySelectorAll("*")]
          .filter((element) => !element.closest(".react-flow__viewport"))
          .map((element) => element.getBoundingClientRect()),
      );
    const isMoving = (): boolean =>
      document
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === "running" &&
            animation.effect?.getComputedTiming().iterations !== Infinity,
        );
    let previous = "";
    let still = 0;
    // A measured layout answers within a few frames; this many is a fault.
    for (let frame = 0; frame < 300; frame += 1) {
      await new Promise((done) => requestAnimationFrame(done));
      const current = layout();
      still = current === previous && !isMoving() ? still + 1 : 0;
      if (still === 3) {
        window.removeEventListener("error", listen);
        return said;
      }
      previous = current;
    }
    throw new Error("the tile's layout never stood still");
  }, next);
  expect(errors).toEqual([]);
}
