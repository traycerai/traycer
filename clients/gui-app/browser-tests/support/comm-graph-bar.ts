import { expect, type Page } from "@playwright/test";
import { resize } from "./comm-graph-tile.ts";

/**
 * The bar's texts and live button as a person sees them, and the tile widths at
 * which the button gives up its words.
 */

/** How much of a button's words, or of its icon, is drawn. */
export type Drawn = "whole" | "cut" | "none";

export interface BarTexts {
  /** The speed, inside its button. */
  readonly speed: Drawn;
  /** Whether all of the time's text is drawn, inside the bar. */
  readonly isTimeWhole: boolean;
  /** Whether the time's middle is level with the live button's. */
  readonly isOnButtonsLine: boolean;
  /** Whether the time lies over another control of the bar. */
  readonly meetsControl: boolean;
  /** The live button's words, and the icon it has in their place. */
  readonly words: Drawn;
  readonly icon: Drawn;
}

/**
 * Reads the bar as it stands. Not through a locator: there is nothing to wait
 * for, and its time limit would fail a page that is only slow.
 */
export async function readBarTexts(page: Page): Promise<BarTexts> {
  return page.evaluate(() => {
    const bar = document.querySelector('[data-testid="comm-graph-transport"]');
    if (bar === null) throw new Error("no bar");
    const time = bar.querySelector(
      '[data-testid="comm-graph-transport-cursor-time"]',
    );
    const live = bar.querySelector(
      '[data-testid="comm-graph-transport-follow-live"]',
    );
    const speed = bar.querySelector(
      '[data-testid="comm-graph-transport-speed"]',
    );
    if (time === null || live === null || speed === null) {
      throw new Error("no time or button");
    }
    /** What of `box` nothing from `element` outwards clips away. */
    const drawn = (element: Element, box: DOMRect): DOMRect => {
      let { left, top, right, bottom } = box;
      for (
        let around: Element | null = element;
        around !== null && around !== bar.parentElement;
        around = around.parentElement
      ) {
        if (getComputedStyle(around).overflow === "visible") continue;
        const clip = around.getBoundingClientRect();
        left = Math.max(left, clip.left);
        top = Math.max(top, clip.top);
        right = Math.min(right, clip.right);
        bottom = Math.min(bottom, clip.bottom);
      }
      return new DOMRect(
        left,
        top,
        Math.max(0, right - left),
        Math.max(0, bottom - top),
      );
    };
    /**
     * How much of `boxes` shows from `element`: whole only where each lies
     * inside what is left visible, but for a pixel of the font's own height.
     */
    const drawnOf = (
      element: Element,
      boxes: ReadonlyArray<DOMRect>,
    ): "whole" | "cut" | "none" => {
      const parts = boxes.map((box) => ({ box, seen: drawn(element, box) }));
      if (!parts.some(({ seen }) => seen.width > 1 && seen.height > 1)) {
        return "none";
      }
      return parts.every(
        ({ box, seen }) =>
          seen.width >= box.width - 0.5 && seen.height >= box.height - 1.5,
      )
        ? "whole"
        : "cut";
    };
    const rangeOf = (node: Node): Range => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range;
    };
    /** How much of the words of `button` that match shows, inside it. */
    const wordsOf = (
      button: Element,
      wanted: RegExp,
    ): "whole" | "cut" | "none" => {
      const texts = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      const around = button.getBoundingClientRect();
      for (
        let node = texts.nextNode();
        node !== null;
        node = texts.nextNode()
      ) {
        const holder = node.parentElement;
        if (holder === null || !wanted.test(node.textContent ?? "")) continue;
        if (!holder.checkVisibility({ visibilityProperty: true })) continue;
        const boxes = [...rangeOf(node).getClientRects()];
        const isInside = boxes.every(
          (box) =>
            box.left >= around.left - 0.5 &&
            box.right <= around.right + 0.5 &&
            box.top >= around.top - 1.5 &&
            box.bottom <= around.bottom + 1.5,
        );
        const shown = drawnOf(holder, boxes);
        return shown === "whole" && !isInside ? "cut" : shown;
      }
      return "none";
    };
    const timeBox = rangeOf(time).getBoundingClientRect();
    const seen = drawn(time, timeBox);
    const around = bar.getBoundingClientRect();
    const button = live.getBoundingClientRect();
    const icons = [...live.querySelectorAll("svg")]
      .filter((icon) => icon.checkVisibility({ visibilityProperty: true }))
      .map((icon) => drawnOf(icon, [icon.getBoundingClientRect()]))
      .filter((icon) => icon !== "none");
    return {
      speed: wordsOf(speed, /×$/u),
      isTimeWhole:
        time.checkVisibility({ visibilityProperty: true }) &&
        timeBox.width > 0 &&
        seen.width >= timeBox.width - 0.1 &&
        seen.height >= timeBox.height - 1 &&
        timeBox.left >= around.left - 0.1 &&
        timeBox.right <= around.right + 0.1 &&
        timeBox.top >= around.top - 0.5 &&
        timeBox.bottom <= around.bottom + 0.5,
      isOnButtonsLine:
        Math.abs(
          timeBox.top + timeBox.height / 2 - (button.top + button.height / 2),
        ) <= 2,
      meetsControl: [...bar.querySelectorAll('button, [role="slider"]')].some(
        (control) => {
          const box = control.getBoundingClientRect();
          return (
            Math.min(timeBox.right, box.right) -
              Math.max(timeBox.left, box.left) >
              0.5 &&
            Math.min(timeBox.bottom, box.bottom) -
              Math.max(timeBox.top, box.top) >
              0.5
          );
        },
      ),
      words: wordsOf(live, /^Follow live$/u),
      icon: icons.at(0) ?? "none",
    };
  });
}

/**
 * What is wrong with the bar wherever it stands: the speed is whole, the time is
 * whole and clear of the controls, and the live button shows its whole words or
 * a whole icon, one of the two.
 */
export function barFaults(bar: BarTexts): string[] {
  const faults: string[] = [];
  if (bar.speed !== "whole") faults.push("speed not whole");
  if (!bar.isTimeWhole) faults.push("time not whole");
  if (bar.meetsControl) faults.push("time over a control");
  if (bar.words === "cut") faults.push("words cut");
  if (bar.icon === "cut") faults.push("icon cut");
  if (bar.words === "whole" && bar.icon === "whole") {
    faults.push("both the words and the icon");
  }
  if (bar.words === "none" && bar.icon === "none") {
    faults.push("neither the words nor the icon");
  }
  return faults;
}

/**
 * A width past the switch in every text size and font. A wider tile with 20px
 * text gives the words up again, as more comes into the row.
 */
const MOST_PX = 350;

/**
 * The tile width from which the live button shows its words, to 1/64px, found
 * by what the page shows.
 */
export async function wordsFrom(page: Page, height: number): Promise<number> {
  const showsWordsAt = async (width: number): Promise<boolean> => {
    await resize(page, { width, height });
    return (await readBarTexts(page)).words === "whole";
  };
  expect(await showsWordsAt(MOST_PX), "words at the most width").toBe(true);
  // Down to the icon, and no further: in a tile narrower still the time and the
  // button have a row of their own, with the words again.
  let without = MOST_PX - 8;
  while (await showsWordsAt(without)) {
    without -= 8;
    expect(without, "a width with the icon").toBeGreaterThan(160);
  }
  let withWords = without + 8;
  while (withWords - without > 1 / 64) {
    const middle = (without + withWords) / 2;
    if (await showsWordsAt(middle)) withWords = middle;
    else without = middle;
  }
  return withWords;
}

/** What is wrong with the bar in a tile of `width`, which should show `form`. */
export async function barFaultsAt(
  page: Page,
  size: { readonly width: number; readonly height: number },
  form: "icon" | "words" | "either",
): Promise<string[]> {
  await resize(page, size);
  const bar = await readBarTexts(page);
  const faults = barFaults(bar);
  if (!bar.isOnButtonsLine) faults.push("time off the button's line");
  if (form === "icon" && bar.icon !== "whole") faults.push("not the icon");
  if (form === "words" && bar.words !== "whole") faults.push("not the words");
  return faults.map((fault) => `${String(size.width)}px: ${fault}`);
}

/**
 * The bar a quarter pixel below and above the switch, and every 1/8px of the
 * pixel around it: the time stays whole on the button's line throughout.
 */
export async function switchFaults(
  page: Page,
  height: number,
): Promise<string[]> {
  const from = await wordsFrom(page, height);
  const faults = [
    ...(await barFaultsAt(page, { width: from - 0.25, height }, "icon")),
    ...(await barFaultsAt(page, { width: from + 0.25, height }, "words")),
  ];
  for (let eighth = -4; eighth <= 4; eighth += 1) {
    if (Math.abs(eighth) === 2) continue;
    faults.push(
      ...(await barFaultsAt(
        page,
        { width: from + eighth / 8, height },
        "either",
      )),
    );
  }
  return faults;
}
